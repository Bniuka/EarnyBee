import { NextResponse } from "next/server";
import { z } from "zod";
import {
  checkConcurrentFreeJobCap,
  checkJobCreationRateLimit,
} from "@/lib/abuse/protection";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import {
  GeminiOverloadedError,
  GeminiQuotaExceededError,
  formatGeminiErrorMessage,
} from "@/lib/ai/clip-selector";
import { runClipSelectionForJob } from "@/lib/ai/run-clip-selection";
import { getUserCreditBalance } from "@/lib/credits/service";
import {
  CLIP_COUNTS,
  CLIP_DURATIONS,
  CLIP_RESOLUTIONS,
  CLIP_STYLES,
  MOMENT_TYPES,
  calculatePrice,
} from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const makeMoreSchema = z.object({
  clips_requested: z
    .union([
      z.literal(CLIP_COUNTS[0]),
      z.literal(CLIP_COUNTS[1]),
      z.literal(CLIP_COUNTS[2]),
    ])
    .default(10),
  clip_duration_seconds: z
    .union([
      z.literal(CLIP_DURATIONS[0]),
      z.literal(CLIP_DURATIONS[1]),
      z.literal(CLIP_DURATIONS[2]),
    ])
    .default(40),
  clip_style: z.enum(CLIP_STYLES).default("premium"),
  resolution: z.enum(CLIP_RESOLUTIONS).default("480p"),
  moment_type: z.enum(MOMENT_TYPES).default("all"),
  prioritize_best_moments: z.boolean().default(true),
  language: z.string().trim().min(2).max(12).default("auto"),
});

/**
 * POST /api/projects/[projectId]/make-more-clips
 * Workflow Step 8 — "Make more clips from this video":
 * Reuses the saved transcript for `projectId` and charges ZERO second analysis fee.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;
  if (!UUID_REGEX.test(projectId)) {
    return NextResponse.json(
      { error: "INVALID_PROJECT_ID", message: "projectId must be a valid UUID." },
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

  const restriction = getVideoGenerationRestriction(user.email);
  if (restriction.restricted) {
    return NextResponse.json(
      {
        error: "AI_USAGE_LIMIT_REACHED",
        message: restriction.message,
        resume_after: restriction.resumeAfter,
      },
      { status: 403 }
    );
  }

  const rl = checkJobCreationRateLimit(user.id);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: `Rate limit reached. Try again in ${rl.retryAfterSeconds}s.`,
      },
      { status: 429 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    rawBody = {};
  }

  const parsed = makeMoreSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid options.",
      },
      { status: 400 }
    );
  }

  // 1. Verify project & saved transcript exist
  const [{ data: project, error: projErr }, { data: transcript }] =
    await Promise.all([
      supabase
        .from("projects")
        .select("id, title, duration_seconds, rights_confirmed")
        .eq("id", projectId)
        .eq("user_id", user.id)
        .single(),
      supabase
        .from("transcripts")
        .select("id, segments")
        .eq("project_id", projectId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  if (projErr || !project) {
    return NextResponse.json(
      { error: "PROJECT_NOT_FOUND", message: "Project not found." },
      { status: 404 }
    );
  }

  if (
    !transcript ||
    !Array.isArray(transcript.segments) ||
    transcript.segments.length === 0
  ) {
    return NextResponse.json(
      {
        error: "NO_SAVED_TRANSCRIPT",
        message:
          "This project does not have a saved transcript yet. Run initial analysis first.",
      },
      { status: 400 }
    );
  }

  const [pricingConfig, balance] = await Promise.all([
    loadPricingConfig(adminSupabase),
    getUserCreditBalance(adminSupabase, user.id, {
      emailVerified: Boolean(user.email_confirmed_at),
      triggerLazyReset: true,
    }),
  ]);

  if (parsed.data.resolution === "1080p" && !balance.canUnlock1080p) {
    return NextResponse.json(
      {
        error: "RESOLUTION_LOCKED",
        message: "1080p Full HD exports require purchased credits.",
      },
      { status: 403 }
    );
  }

  const concurrentCheck = await checkConcurrentFreeJobCap(
    adminSupabase,
    user.id,
    balance.purchasedCredits > 0
  );
  if (!concurrentCheck.allowed) {
    return NextResponse.json(
      { error: "CONCURRENT_FREE_JOB_LIMIT", message: concurrentCheck.message },
      { status: 429 }
    );
  }

  const sourceMinutes = project.duration_seconds
    ? Number((project.duration_seconds / 60).toFixed(2))
    : 0;

  // Explicitly waive analysis fee because saved transcript is reused!
  const priceBreakdown = calculatePrice(
    {
      duration: parsed.data.clip_duration_seconds,
      style: parsed.data.clip_style,
      resolution: parsed.data.resolution,
      skipAnalysisFee: true,
    },
    parsed.data.clips_requested,
    sourceMinutes,
    pricingConfig
  );

  // Create new job with reused_transcript = true & analysis_fee_credits = 0.00
  const baseMoreJob = {
    project_id: projectId,
    user_id: user.id,
    status: "analyzing",
    progress: 35,
    clips_requested: parsed.data.clips_requested,
    clip_duration_seconds: parsed.data.clip_duration_seconds,
    clip_style: parsed.data.clip_style,
    resolution: parsed.data.resolution,
    moment_type: parsed.data.moment_type,
    language: parsed.data.language,
    analysis_fee_credits: 0.0,
    reused_transcript: true,
    uses_free_credits: balance.freeCredits > 0,
    watermarked: balance.purchasedCredits <= 0,
  };

  let { data: job, error: jobErr } = await supabase
    .from("jobs")
    .insert({
      ...baseMoreJob,
      prioritize_best_moments: parsed.data.prioritize_best_moments,
    })
    .select("id")
    .single();

  if (
    jobErr &&
    `${jobErr.message ?? ""} ${jobErr.details ?? ""}`
      .toLowerCase()
      .includes("prioritize_best_moments")
  ) {
    const retryMore = await supabase
      .from("jobs")
      .insert(baseMoreJob)
      .select("id")
      .single();
    job = retryMore.data;
    jobErr = retryMore.error;
  }

  if (jobErr || !job) {
    return NextResponse.json(
      {
        error: "JOB_CREATE_FAILED",
        message: jobErr?.message ?? "Failed to create follow-up job.",
      },
      { status: 500 }
    );
  }

  try {
    const selectionResult = await runClipSelectionForJob(
      supabase,
      job.id,
      user.id,
      {
        usePreviewWorkflow: true,
        prioritizeBestMoments: parsed.data.prioritize_best_moments,
      }
    );

    return NextResponse.json(
      {
        projectId,
        jobId: job.id,
        reusedTranscript: true,
        analysisFeeCharged: 0,
        status: selectionResult.status,
        clipsRequested: selectionResult.clipsRequested,
        clipsFound: selectionResult.clipsSaved,
        previewsQueued: selectionResult.previewsQueued,
        shortfallMessage: selectionResult.shortfallMessage,
        clips: selectionResult.clips,
        priceBreakdown,
        balance,
      },
      { status: 201 }
    );
  } catch (err) {
    const isRateLimit = err instanceof GeminiQuotaExceededError;
    const isOverloaded = err instanceof GeminiOverloadedError;
    return NextResponse.json(
      {
        error: isRateLimit
          ? "AI_RATE_LIMITED"
          : isOverloaded
            ? "AI_OVERLOADED"
            : "CLIP_SELECTION_FAILED",
        message: formatGeminiErrorMessage(err),
        retryAfterSeconds: isRateLimit
          ? err.retryAfterSeconds
          : isOverloaded
            ? err.retryAfterSeconds
            : undefined,
      },
      { status: isRateLimit ? 429 : isOverloaded ? 503 : 500 }
    );
  }
}
