import { NextResponse } from "next/server";
import { z } from "zod";
import { consumeCredits, refundCredits } from "@/lib/credits/service";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const settleSchema = z.object({
  action: z.enum(["consume", "refund"]),
  note: z.string().max(250).optional(),
});

/**
 * POST /api/clips/[clipId]/settle
 * Server/worker-only endpoint (requires `Authorization: Bearer <WORKER_API_SECRET>`)
 * to atomically consume credits when a clip finishes rendering or refund credits
 * (exactly once) when a clip fails rendering.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ clipId: string }> }
) {
  const { clipId } = await context.params;
  if (!UUID_REGEX.test(clipId)) {
    return NextResponse.json(
      { error: "INVALID_CLIP_ID", message: "clipId must be a valid UUID." },
      { status: 400 }
    );
  }

  const workerSecret = process.env.WORKER_API_SECRET?.trim();
  const authHeader = request.headers.get("authorization") ?? "";
  const token = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";

  if (!workerSecret || token !== workerSecret) {
    return NextResponse.json(
      { error: "FORBIDDEN", message: "Valid worker bearer secret is required." },
      { status: 403 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = settleSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "VALIDATION_ERROR", message: "action must be 'consume' or 'refund'." },
      { status: 400 }
    );
  }

  const adminSupabase = createServiceRoleSupabaseClient();

  const { data: clip, error: clipErr } = await adminSupabase
    .from("clips")
    .select("id, job_id, export_credits, credit_status")
    .eq("id", clipId)
    .single();

  if (clipErr || !clip) {
    return NextResponse.json(
      { error: "CLIP_NOT_FOUND", message: "Clip not found." },
      { status: 404 }
    );
  }

  const { data: job, error: jobErr } = await adminSupabase
    .from("jobs")
    .select("id, export_reservation_id")
    .eq("id", clip.job_id)
    .single();

  if (jobErr || !job || !job.export_reservation_id) {
    return NextResponse.json(
      {
        error: "NO_RESERVATION",
        message: "Parent job has no active export credit reservation.",
      },
      { status: 409 }
    );
  }

  const amount = Number(clip.export_credits);
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json(
      {
        ok: true,
        alreadyProcessed: true,
        message: "No export credits attached to this clip (e.g. free re-render).",
      },
      { status: 200 }
    );
  }

  if (parsed.data.action === "consume") {
    const res = await consumeCredits(adminSupabase, {
      reservationId: job.export_reservation_id,
      idempotencyKey: `clip_consume:${job.export_reservation_id}:${clipId}`,
      amount,
      clipId,
      note: parsed.data.note ?? `Clip ${clipId} exported successfully`,
    });

    if (res.ok) {
      const now = new Date();
      const freeUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      await adminSupabase
        .from("clips")
        .update({
          credit_status: "consumed",
          exported_at: now.toISOString(),
          free_rerender_until: freeUntil.toISOString(),
        })
        .eq("id", clipId);
    }

    return NextResponse.json(res, { status: res.ok ? 200 : 409 });
  }

  const res = await refundCredits(adminSupabase, {
    reservationId: job.export_reservation_id,
    idempotencyKey: `clip_refund:${job.export_reservation_id}:${clipId}`,
    amount,
    clipId,
    note: parsed.data.note ?? `Automatic refund: clip ${clipId} failed to render`,
  });

  if (res.ok) {
    await adminSupabase
      .from("clips")
      .update({ credit_status: "refunded" })
      .eq("id", clipId);
  }

  return NextResponse.json(res, { status: res.ok ? 200 : 409 });
}
