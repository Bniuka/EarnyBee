import { NextResponse } from "next/server";
import {
  GeminiOverloadedError,
  GeminiQuotaExceededError,
  formatGeminiErrorMessage,
} from "@/lib/ai/clip-selector";
import { runClipSelectionForJob } from "@/lib/ai/run-clip-selection";
import { consumeCredits, refundCredits } from "@/lib/credits/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
  if (!UUID_REGEX.test(jobId)) {
    return NextResponse.json(
      { error: "INVALID_JOB_ID", message: "jobId must be a valid UUID." },
      { status: 400 }
    );
  }

  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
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

  // Load any pending analysis_reservation_id so we settle/refund cleanly after Whisper handoff
  const { data: jobRow } = await supabase
    .from("jobs")
    .select("analysis_reservation_id")
    .eq("id", jobId)
    .eq("user_id", user.id)
    .maybeSingle();
  const analysisReservationId =
    (jobRow as { analysis_reservation_id?: string | null } | null)
      ?.analysis_reservation_id ?? null;

  try {
    const result = await runClipSelectionForJob(supabase, jobId, user.id);

    if (analysisReservationId) {
      try {
        const adminSupabase = createServiceRoleSupabaseClient();
        await consumeCredits(adminSupabase, {
          reservationId: analysisReservationId,
          idempotencyKey: `analysis_consume:${jobId}`,
          note: `Analysis completed (${result.clipsSaved} moments found)`,
        });
      } catch {
        // Already consumed or non-fatal
      }
    }

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const isRateLimit = err instanceof GeminiQuotaExceededError;
    const isOverloaded = err instanceof GeminiOverloadedError;
    const message = formatGeminiErrorMessage(err);

    if (analysisReservationId) {
      try {
        const adminSupabase = createServiceRoleSupabaseClient();
        await refundCredits(adminSupabase, {
          reservationId: analysisReservationId,
          idempotencyKey: `analysis_refund:${jobId}`,
          note: `Automatic analysis fee refund: ${message.slice(0, 140)}`,
        });
      } catch {
        // Already refunded or non-fatal
      }
    }

    const status = isRateLimit
      ? 429
      : isOverloaded
        ? 503
        : message.includes("not found")
          ? 404
          : 500;
    return NextResponse.json(
      {
        error: isRateLimit
          ? "AI_RATE_LIMITED"
          : isOverloaded
            ? "AI_OVERLOADED"
            : "CLIP_SELECTION_FAILED",
        message,
        retryAfterSeconds: isRateLimit
          ? err.retryAfterSeconds
          : isOverloaded
            ? err.retryAfterSeconds
            : undefined,
      },
      { status }
    );
  }
}
