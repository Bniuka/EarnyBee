import { NextResponse } from "next/server";
import { z } from "zod";
import { evaluateFreeRerenderEligibility } from "@/lib/credits/service";
import { CLIP_STYLES } from "@/lib/pricing";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const rerenderSchema = z.object({
  caption_style: z
    .enum([
      "default",
      "bold_yellow",
      "neon_cyan",
      "electric_green",
      "minimal_white",
      "fire_punch",
      "cinematic_gold",
      "karaoke_box",
      "glitch_rgb",
      "word_by_word",
    ])
    .optional(),
  clip_style: z.enum(CLIP_STYLES).optional(),
  hook_title: z.string().trim().min(1).max(160).optional(),
  /** Optional echo to enforce Step 8 rule: start_time & end_time must NOT change. */
  start_time: z.number().min(0).optional(),
  end_time: z.number().positive().optional(),
});

/**
 * POST /api/clips/[clipId]/rerender
 * Workflow Step 8 — Free 24-hour re-render:
 * Allows editing captions or style and re-rendering for 0 credits within 24 hours
 * of export, strictly IF `start_time` and `end_time` do not change.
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

  let supabase;
  let adminSupabase;
  try {
    supabase = await createRequestSupabaseClient(request);
    adminSupabase = createServiceRoleSupabaseClient();
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "You must be signed in." },
      { status: 401 }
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

  const parsed = rerenderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid re-render payload.",
      },
      { status: 400 }
    );
  }

  const { data: clip, error: clipErr } = await supabase
    .from("clips")
    .select(
      "id, job_id, user_id, start_time, end_time, caption_style, clip_style, hook_title, exported_at, free_rerender_until, credit_status"
    )
    .eq("id", clipId)
    .eq("user_id", user.id)
    .single();

  if (clipErr || !clip) {
    return NextResponse.json(
      { error: "CLIP_NOT_FOUND", message: "Clip not found." },
      { status: 404 }
    );
  }

  const eligibility = evaluateFreeRerenderEligibility({
    exportedAt: clip.exported_at,
    freeRerenderUntil: clip.free_rerender_until,
    currentStartTime: Number(clip.start_time),
    currentEndTime: Number(clip.end_time),
    requestedStartTime: parsed.data.start_time,
    requestedEndTime: parsed.data.end_time,
  });

  if (!eligibility.eligible) {
    return NextResponse.json(
      {
        error: "FREE_RERENDER_NOT_ELIGIBLE",
        message: eligibility.reason,
        freeRerenderUntil: eligibility.expiresAt,
      },
      { status: 400 }
    );
  }

  // Update caption/style fields and re-queue clip without charging extra credits
  await adminSupabase
    .from("clips")
    .update({
      caption_style: parsed.data.caption_style ?? clip.caption_style,
      clip_style: parsed.data.clip_style ?? clip.clip_style,
      hook_title: parsed.data.hook_title ?? clip.hook_title,
      selected_for_export: true,
      export_credits: 0.0,
      status: "queued",
    })
    .eq("id", clipId)
    .eq("user_id", user.id);

  await adminSupabase
    .from("jobs")
    .update({
      status: "exporting",
      progress: 50,
      error_message: null,
    })
    .eq("id", clip.job_id)
    .eq("user_id", user.id);

  return NextResponse.json(
    {
      clipId,
      jobId: clip.job_id,
      status: "queued",
      creditsCharged: 0,
      freeRerenderUntil: eligibility.expiresAt,
      message: "Free re-render queued (0 credits charged).",
    },
    { status: 202 }
  );
}
