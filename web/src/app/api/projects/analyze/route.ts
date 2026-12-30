import { NextResponse } from "next/server";
import { z } from "zod";
import {
  checkConcurrentFreeJobCap,
  checkJobCreationRateLimit,
  validateMaxSourceDuration,
} from "@/lib/abuse/protection";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import { qualifyCreditReferralOnProjectCreated } from "@/lib/affiliate/service";
import {
  GeminiOverloadedError,
  GeminiQuotaExceededError,
  formatGeminiErrorMessage,
} from "@/lib/ai/clip-selector";
import { runClipSelectionForJob } from "@/lib/ai/run-clip-selection";
import {
  ApifyActorError,
  ApifyBudgetExceededError,
  TwitchAccessError,
  YouTubeAccessError,
} from "@/lib/apify/errors";
import { fetchYoutubeTranscriptAndMetadata } from "@/lib/apify/transcript";
import { fetchTwitchTranscriptAndMetadata } from "@/lib/apify/twitch";
import {
  consumeCredits,
  getUserCreditBalance,
  refundCredits,
  reserveCredits,
} from "@/lib/credits/service";
import {
  CAPTION_POSITIONS,
  CAPTION_STYLE_IDS,
  DEFAULT_MUSIC_VOLUME,
  REFRAME_LAYOUT_MODES,
  encodeCaptionStyleWithPosition,
  isMissingCaptionPositionColumnError,
  isMissingLayoutModeColumnError,
  isMissingMusicVolumeColumnError,
  isMissingSmartTrackingColumnError,
} from "@/lib/captions";
import {
  CLIP_COUNTS,
  CLIP_DURATIONS,
  CLIP_RESOLUTIONS,
  CLIP_STYLES,
  MOMENT_TYPES,
  calculatePrice,
  isEnhancedClipStyle,
} from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";
import { parseTwitchUrl } from "@/lib/twitch";
import { quickCheckTwitchVideo } from "@/lib/twitch-quick-check";
import { parseYoutubeUrl } from "@/lib/youtube";
import { quickCheckYoutubeVideo } from "@/lib/youtube-quick-check";

export const maxDuration = 300;

const analyzeRequestSchema = z.object({
  // Either provide a YouTube URL (new project) or an existing uploaded/Drive project_id
  source_url: z.string().trim().optional(),
  project_id: z.string().uuid().optional(),
  rights_confirmed: z.literal(true, {
    errorMap: () => ({
      message:
        'You must check "I own this content or have permission to use it" before continuing.',
    }),
  }),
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
  caption_style: z.enum(CAPTION_STYLE_IDS).default("default"),
  caption_position: z.enum(CAPTION_POSITIONS).default("bottom"),
  language: z.string().trim().min(2).max(12).default("auto"),
  music_enabled: z.boolean().default(true),
  music_volume: z.number().int().min(0).max(100).default(DEFAULT_MUSIC_VOLUME),
  hook_banner_enabled: z.boolean().default(true),
  hook_voiceover_enabled: z.boolean().default(false),
  smart_tracking_enabled: z.boolean().default(true),
  layout_mode: z.enum(REFRAME_LAYOUT_MODES).default("auto"),
});

/**
 * POST /api/projects/analyze
 * Workflow Step 5 — Analysis:
 *  - Recalculates analysis fee on the server (never trusts client price)
 *  - Charges ONLY the analysis fee now (clip credits are NOT reserved until Step 7 Export)
 *  - Runs ingest + transcript + Phase 4 Gemini clip selection with chosen duration, count & moment_type
 *  - Automatically refunds the analysis fee if ingest or clip selection fails
 */
export async function POST(request: Request) {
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

  // 1. Rate-limit job creation (Section 7)
  const rl = checkJobCreationRateLimit(user.id);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: `You've reached the hourly analysis limit. Try again in ${rl.retryAfterSeconds}s.`,
        retryAfterSeconds: rl.retryAfterSeconds,
      },
      { status: 429 }
    );
  }

  // 2. Validate payload
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = analyzeRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid request parameters.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const input = parsed.data;
  if (!input.source_url && !input.project_id) {
    return NextResponse.json(
      {
        error: "MISSING_SOURCE",
        message: "Provide either a YouTube source_url or an uploaded project_id.",
      },
      { status: 400 }
    );
  }

  const emailVerified = Boolean(user.email_confirmed_at);

  // 3. Load live pricing rules & user credit balance (with lazy monthly reset)
  const [pricingConfig, balance] = await Promise.all([
    loadPricingConfig(adminSupabase),
    getUserCreditBalance(adminSupabase, user.id, {
      emailVerified,
      triggerLazyReset: true,
    }),
  ]);

  // 4. Enforce 1080p unlock rule (free-only accounts are limited to 720p)
  if (input.resolution === "1080p" && !balance.canUnlock1080p) {
    return NextResponse.json(
      {
        error: "RESOLUTION_LOCKED",
        message:
          "1080p Full HD exports require purchased credits. Buy a credit pack to unlock 1080p and remove watermarks.",
        balance,
      },
      { status: 403 }
    );
  }

  // 5. Enforce concurrent free job cap (Section 7)
  const concurrentCheck = await checkConcurrentFreeJobCap(
    adminSupabase,
    user.id,
    balance.purchasedCredits > 0
  );
  if (!concurrentCheck.allowed) {
    return NextResponse.json(
      {
        error: "CONCURRENT_FREE_JOB_LIMIT",
        message: concurrentCheck.message,
        activeJobs: concurrentCheck.activeJobs,
        maxConcurrentFreeJobs: concurrentCheck.maxConcurrentFreeJobs,
      },
      { status: 429 }
    );
  }

  // 6. Resolve source metadata & duration BEFORE reserving the analysis fee
  let projectId: string;
  let durationSeconds: number | null = null;
  let youtubeParsed: { videoId: string; canonicalUrl: string } | null = null;
  let youtubeMeta: {
    title: string;
    channelName: string | null;
    thumbnailUrl: string;
    durationSeconds: number | null;
  } | null = null;
  let twitchParsed: { videoId: string; canonicalUrl: string } | null = null;
  let twitchMeta: {
    title: string;
    channelName: string | null;
    thumbnailUrl: string;
    durationSeconds: number | null;
  } | null = null;

  if (input.project_id) {
    const { data: existingProject, error: projErr } = await supabase
      .from("projects")
      .select("id, duration_seconds, rights_confirmed, source_type, storage_path")
      .eq("id", input.project_id)
      .eq("user_id", user.id)
      .single();

    if (projErr || !existingProject) {
      return NextResponse.json(
        { error: "PROJECT_NOT_FOUND", message: "Uploaded project not found." },
        { status: 404 }
      );
    }

    projectId = existingProject.id;
    durationSeconds = existingProject.duration_seconds;

    const baseProjectUpdate = {
      rights_confirmed: true,
      music_enabled: isEnhancedClipStyle(input.clip_style) ? input.music_enabled : false,
      sfx_enabled: input.clip_style === "viral_pro",
      hook_banner_enabled: isEnhancedClipStyle(input.clip_style)
        ? input.hook_banner_enabled
        : false,
      hook_voiceover_enabled: isEnhancedClipStyle(input.clip_style)
        ? input.hook_voiceover_enabled
        : false,
      language: input.language === "auto" ? "en" : input.language,
    };

    let includePosCol = true;
    let includeVolCol = true;
    let includeTrackCol = true;
    let includeLayoutCol = true;
    for (let attempt = 0; attempt < 5; attempt++) {
      const encodedStyle =
        includePosCol && includeVolCol && includeTrackCol && includeLayoutCol
          ? input.caption_style
          : encodeCaptionStyleWithPosition(
              input.caption_style,
              includePosCol ? "bottom" : input.caption_position,
              includeVolCol ? null : input.music_volume,
              includeTrackCol ? null : input.smart_tracking_enabled,
              includeLayoutCol ? null : input.layout_mode
            );
      const { error: projUpdateErr } = await supabase
        .from("projects")
        .update({
          ...baseProjectUpdate,
          caption_style: encodedStyle,
          ...(includePosCol ? { caption_position: input.caption_position } : {}),
          ...(includeVolCol ? { music_volume: input.music_volume } : {}),
          ...(includeTrackCol
            ? { smart_tracking_enabled: input.smart_tracking_enabled }
            : {}),
          ...(includeLayoutCol ? { layout_mode: input.layout_mode } : {}),
        })
        .eq("id", projectId)
        .eq("user_id", user.id);

      if (!projUpdateErr) break;
      if (includePosCol && isMissingCaptionPositionColumnError(projUpdateErr)) {
        includePosCol = false;
        continue;
      }
      if (includeVolCol && isMissingMusicVolumeColumnError(projUpdateErr)) {
        includeVolCol = false;
        continue;
      }
      if (includeTrackCol && isMissingSmartTrackingColumnError(projUpdateErr)) {
        includeTrackCol = false;
        continue;
      }
      if (includeLayoutCol && isMissingLayoutModeColumnError(projUpdateErr)) {
        includeLayoutCol = false;
        continue;
      }
      break;
    }
  } else {
    youtubeParsed = parseYoutubeUrl(input.source_url!);
    twitchParsed = youtubeParsed ? null : parseTwitchUrl(input.source_url!);

    if (!youtubeParsed && !twitchParsed) {
      return NextResponse.json(
        {
          error: "INVALID_SOURCE_URL",
          message:
            "Please provide a valid YouTube video URL or Twitch VOD/Clip URL.",
        },
        { status: 400 }
      );
    }

    if (youtubeParsed) {
      try {
        youtubeMeta = await quickCheckYoutubeVideo(youtubeParsed.canonicalUrl);
        durationSeconds = youtubeMeta.durationSeconds;
      } catch (err) {
        return NextResponse.json(
          {
            error: "YOUTUBE_ACCESS_ERROR",
            message:
              err instanceof Error
                ? err.message
                : "Could not access YouTube video metadata.",
          },
          { status: 400 }
        );
      }
    } else if (twitchParsed) {
      try {
        const tw = await quickCheckTwitchVideo(twitchParsed.canonicalUrl);
        twitchParsed = { videoId: tw.videoId, canonicalUrl: tw.canonicalUrl };
        twitchMeta = {
          title: tw.title,
          channelName: tw.channelName,
          thumbnailUrl: tw.thumbnailUrl,
          durationSeconds: tw.durationSeconds,
        };
        durationSeconds = tw.durationSeconds;
      } catch (err) {
        return NextResponse.json(
          {
            error: "TWITCH_ACCESS_ERROR",
            message:
              err instanceof Error
                ? err.message
                : "Could not access Twitch VOD or clip metadata.",
          },
          { status: 400 }
        );
      }
    }

    projectId = ""; // created after credit check passes
  }

  // 7. Compute source video duration in minutes (no YouTube max-duration cap)
  const durationCheck = validateMaxSourceDuration(durationSeconds);

  // 8. Server-side price calculation (ONLY analysisFee is charged now!)
  const priceBreakdown = calculatePrice(
    {
      duration: input.clip_duration_seconds,
      style: input.clip_style,
      resolution: input.resolution,
    },
    input.clips_requested,
    durationCheck.durationMinutes,
    pricingConfig
  );

  // Verify user can afford at least the analysis fee right now
  if (priceBreakdown.analysisFee > balance.totalCredits) {
    return NextResponse.json(
      {
        error: "INSUFFICIENT_CREDITS",
        message: `You need ${priceBreakdown.analysisFee} credits to analyze this video, but your balance is ${balance.totalCredits} credits.`,
        analysisFee: priceBreakdown.analysisFee,
        shortfall: Number((priceBreakdown.analysisFee - balance.totalCredits).toFixed(2)),
        balance,
        priceBreakdown,
      },
      { status: 402 }
    );
  }

  // 9. Create project (for YouTube or Twitch) & job row
  const remoteSourceType = youtubeParsed ? "youtube" : twitchParsed ? "twitch" : null;
  const remoteParsed = youtubeParsed ?? twitchParsed;
  const remoteMeta = youtubeMeta ?? twitchMeta;

  if (!projectId && remoteSourceType && remoteParsed && remoteMeta) {
    const baseProjectInsert = {
      user_id: user.id,
      source_type: remoteSourceType,
      source_url: remoteParsed.canonicalUrl,
      video_id: remoteParsed.videoId,
      title: remoteMeta.title,
      thumbnail_url: remoteMeta.thumbnailUrl,
      channel_name: remoteMeta.channelName,
      duration_seconds: remoteMeta.durationSeconds,
      language: input.language === "auto" ? "en" : input.language,
      rights_confirmed: true,
      music_enabled: isEnhancedClipStyle(input.clip_style) ? input.music_enabled : false,
      sfx_enabled: input.clip_style === "viral_pro",
      hook_banner_enabled: isEnhancedClipStyle(input.clip_style)
        ? input.hook_banner_enabled
        : false,
      hook_voiceover_enabled: isEnhancedClipStyle(input.clip_style)
        ? input.hook_voiceover_enabled
        : false,
    };

    let createdProject: { id: string } | null = null;
    let projectCreateErr: { message?: string | null; details?: string | null } | null = null;
    let includePosCol = true;
    let includeVolCol = true;
    let includeTrackCol = true;
    let includeLayoutCol = true;
    for (let attempt = 0; attempt < 5; attempt++) {
      const encodedStyle =
        includePosCol && includeVolCol && includeTrackCol && includeLayoutCol
          ? input.caption_style
          : encodeCaptionStyleWithPosition(
              input.caption_style,
              includePosCol ? "bottom" : input.caption_position,
              includeVolCol ? null : input.music_volume,
              includeTrackCol ? null : input.smart_tracking_enabled,
              includeLayoutCol ? null : input.layout_mode
            );
      const res = await supabase
        .from("projects")
        .insert({
          ...baseProjectInsert,
          caption_style: encodedStyle,
          ...(includePosCol ? { caption_position: input.caption_position } : {}),
          ...(includeVolCol ? { music_volume: input.music_volume } : {}),
          ...(includeTrackCol
            ? { smart_tracking_enabled: input.smart_tracking_enabled }
            : {}),
          ...(includeLayoutCol ? { layout_mode: input.layout_mode } : {}),
        })
        .select("id")
        .single();
      createdProject = res.data;
      projectCreateErr = res.error;
      if (!projectCreateErr) break;
      if (includePosCol && isMissingCaptionPositionColumnError(projectCreateErr)) {
        includePosCol = false;
        continue;
      }
      if (includeVolCol && isMissingMusicVolumeColumnError(projectCreateErr)) {
        includeVolCol = false;
        continue;
      }
      if (includeTrackCol && isMissingSmartTrackingColumnError(projectCreateErr)) {
        includeTrackCol = false;
        continue;
      }
      if (includeLayoutCol && isMissingLayoutModeColumnError(projectCreateErr)) {
        includeLayoutCol = false;
        continue;
      }
      break;
    }

    if (projectCreateErr || !createdProject) {
      return NextResponse.json(
        {
          error: "PROJECT_CREATE_FAILED",
          message: projectCreateErr?.message ?? "Failed to create project.",
        },
        { status: 500 }
      );
    }
    projectId = createdProject.id;
  }

  const usesFreeCredits = balance.freeCredits > 0;
  const watermarked = balance.purchasedCredits <= 0;

  const baseJobInsert = {
    project_id: projectId,
    user_id: user.id,
    status: "fetching",
    progress: 10,
    clips_requested: input.clips_requested,
    clip_duration_seconds: input.clip_duration_seconds,
    clip_style: input.clip_style,
    resolution: input.resolution,
    moment_type: input.moment_type,
    language: input.language,
    analysis_fee_credits: priceBreakdown.analysisFee,
    reused_transcript: false,
    uses_free_credits: usesFreeCredits,
    watermarked,
  };

  let { data: job, error: jobCreateErr } = await supabase
    .from("jobs")
    .insert({
      ...baseJobInsert,
      prioritize_best_moments: input.prioritize_best_moments,
    })
    .select("id")
    .single();

  if (
    jobCreateErr &&
    `${jobCreateErr.message ?? ""} ${jobCreateErr.details ?? ""}`
      .toLowerCase()
      .includes("prioritize_best_moments")
  ) {
    const retryJob = await supabase
      .from("jobs")
      .insert(baseJobInsert)
      .select("id")
      .single();
    job = retryJob.data;
    jobCreateErr = retryJob.error;
  }

  if (jobCreateErr || !job) {
    return NextResponse.json(
      {
        error: "JOB_CREATE_FAILED",
        message: jobCreateErr?.message ?? "Failed to create analysis job.",
      },
      { status: 500 }
    );
  }

  // Trigger Affiliate-for-Credits qualification (email verified + first project created)
  void qualifyCreditReferralOnProjectCreated(adminSupabase, {
    userId: user.id,
    emailVerified,
  });

  // 10. Reserve ONLY the analysis fee (atomic, idempotent)
  let analysisReservationId: string | null = null;
  if (priceBreakdown.analysisFee > 0) {
    const reserveRes = await reserveCredits(adminSupabase, {
      userId: user.id,
      amount: priceBreakdown.analysisFee,
      idempotencyKey: `analysis:${job.id}`,
      projectId,
      jobId: job.id,
      note: `Analysis fee (${durationCheck.durationMinutes.toFixed(1)}m source video)`,
      requireVerifiedEmail: true,
    });

    if (!reserveRes.ok || !reserveRes.reservationId) {
      await adminSupabase
        .from("jobs")
        .update({
          status: "failed",
          error_message: "Insufficient credits for video analysis.",
        })
        .eq("id", job.id);

      return NextResponse.json(
        {
          error: reserveRes.errorCode ?? "INSUFFICIENT_CREDITS",
          message: `Insufficient credits to analyze this video (shortfall: ${reserveRes.shortfall} cr).`,
          shortfall: reserveRes.shortfall,
          analysisFee: priceBreakdown.analysisFee,
          balance: {
            freeCredits: reserveRes.freeBalance,
            purchasedCredits: reserveRes.purchasedBalance,
          },
        },
        { status: 402 }
      );
    }

    analysisReservationId = reserveRes.reservationId;
    await adminSupabase
      .from("jobs")
      .update({ analysis_reservation_id: analysisReservationId })
      .eq("id", job.id);
  }

  // Helper to automatically refund the analysis fee if anything fails
  const refundAnalysisOnFailure = async (reason: string) => {
    if (analysisReservationId) {
      try {
        await refundCredits(adminSupabase, {
          reservationId: analysisReservationId,
          idempotencyKey: `analysis_refund:${job.id}`,
          note: `Automatic analysis fee refund: ${reason.slice(0, 140)}`,
        });
      } catch {
        // Logged/recoverable via reservation status
      }
    }
    await adminSupabase
      .from("jobs")
      .update({ status: "failed", error_message: reason.slice(0, 500) })
      .eq("id", job.id);
  };

  // 11. Fetch transcript (for YouTube) OR check existing transcript / handoff to Whisper
  try {
    let hasTranscript = false;

    if (youtubeParsed) {
      const ingestResult = await fetchYoutubeTranscriptAndMetadata(
        youtubeParsed.canonicalUrl,
        {
          preferredLanguage:
            input.language && input.language !== "auto" ? input.language : undefined,
        }
      );

      await supabase
        .from("projects")
        .update({
          title: ingestResult.title ?? youtubeMeta?.title,
          thumbnail_url:
            ingestResult.thumbnail ?? youtubeMeta?.thumbnailUrl,
          channel_name:
            ingestResult.channel ?? youtubeMeta?.channelName,
          duration_seconds:
            ingestResult.duration ?? youtubeMeta?.durationSeconds,
          language: ingestResult.language ?? input.language,
        })
        .eq("id", projectId)
        .eq("user_id", user.id);

      if (ingestResult.hasTranscript && ingestResult.segments.length > 0) {
        const { error: txErr } = await supabase.from("transcripts").insert({
          project_id: projectId,
          segments: ingestResult.segments,
        });
        if (txErr) throw new Error(`Failed to save transcript: ${txErr.message}`);
        hasTranscript = true;
      } else {
        // Needs Whisper transcription by Python worker
        await adminSupabase
          .from("jobs")
          .update({
            status: "transcribing",
            progress: 25,
            needs_whisper_transcription: true,
            apify_actor_used: ingestResult.actorUsed,
          })
          .eq("id", job.id);

        const updatedBalance = await getUserCreditBalance(adminSupabase, user.id, {
          emailVerified,
          triggerLazyReset: false,
        });

        return NextResponse.json(
          {
            projectId,
            jobId: job.id,
            status: "transcribing",
            needsWhisperTranscription: true,
            analysisFeeCharged: priceBreakdown.analysisFee,
            priceBreakdown,
            balance: updatedBalance,
            clips: [],
          },
          { status: 202 }
        );
      }
    } else if (twitchParsed) {
      const ingestResult = await fetchTwitchTranscriptAndMetadata(
        twitchParsed.canonicalUrl,
        {
          preferredLanguage:
            input.language && input.language !== "auto" ? input.language : undefined,
          knownDurationSeconds: twitchMeta?.durationSeconds ?? null,
          clipsRequested: input.clips_requested,
        }
      );

      await supabase
        .from("projects")
        .update({
          title: ingestResult.title ?? twitchMeta?.title,
          thumbnail_url: ingestResult.thumbnail ?? twitchMeta?.thumbnailUrl,
          channel_name: ingestResult.channel ?? twitchMeta?.channelName,
          duration_seconds:
            ingestResult.duration ?? twitchMeta?.durationSeconds,
          language: ingestResult.language ?? input.language,
        })
        .eq("id", projectId)
        .eq("user_id", user.id);

      if (ingestResult.hasTranscript && ingestResult.segments.length > 0) {
        const { error: txErr } = await supabase.from("transcripts").insert({
          project_id: projectId,
          segments: ingestResult.segments,
        });
        if (txErr) throw new Error(`Failed to save transcript: ${txErr.message}`);
        hasTranscript = true;
      } else {
        // Hand off to Python worker (Groq Whisper transcription)
        await adminSupabase
          .from("jobs")
          .update({
            status: "transcribing",
            progress: 25,
            needs_whisper_transcription: true,
            apify_actor_used: ingestResult.actorUsed,
          })
          .eq("id", job.id);

        const updatedBalance = await getUserCreditBalance(adminSupabase, user.id, {
          emailVerified,
          triggerLazyReset: false,
        });

        return NextResponse.json(
          {
            projectId,
            jobId: job.id,
            status: "transcribing",
            needsWhisperTranscription: true,
            analysisFeeCharged: priceBreakdown.analysisFee,
            priceBreakdown,
            balance: updatedBalance,
            clips: [],
          },
          { status: 202 }
        );
      }
    } else {
      // Uploaded or Drive project: check if transcript already exists; else queue Whisper
      const { data: existingTx } = await supabase
        .from("transcripts")
        .select("id, segments")
        .eq("project_id", projectId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (
        existingTx &&
        Array.isArray(existingTx.segments) &&
        existingTx.segments.length > 0
      ) {
        hasTranscript = true;
      } else {
        await adminSupabase
          .from("jobs")
          .update({
            status: "transcribing",
            progress: 25,
            needs_whisper_transcription: true,
          })
          .eq("id", job.id);

        const updatedBalance = await getUserCreditBalance(adminSupabase, user.id, {
          emailVerified,
          triggerLazyReset: false,
        });

        return NextResponse.json(
          {
            projectId,
            jobId: job.id,
            status: "transcribing",
            needsWhisperTranscription: true,
            analysisFeeCharged: priceBreakdown.analysisFee,
            priceBreakdown,
            balance: updatedBalance,
            clips: [],
          },
          { status: 202 }
        );
      }
    }

    // 12. Run Phase 4 Gemini clip selection with duration, count, mode & moment_type filter
    if (hasTranscript) {
      const selectionResult = await runClipSelectionForJob(
        supabase,
        job.id,
        user.id,
        {
          usePreviewWorkflow: true,
          prioritizeBestMoments: input.prioritize_best_moments,
        }
      );

      // Consume the analysis fee now that analysis succeeded
      if (analysisReservationId) {
        await consumeCredits(adminSupabase, {
          reservationId: analysisReservationId,
          idempotencyKey: `analysis_consume:${job.id}`,
          note: `Analysis completed (${selectionResult.clipsSaved} moments found)`,
        });
      }

      const updatedBalance = await getUserCreditBalance(adminSupabase, user.id, {
        emailVerified,
        triggerLazyReset: false,
      });

      return NextResponse.json(
        {
          projectId,
          jobId: job.id,
          status: selectionResult.status,
          clipsRequested: selectionResult.clipsRequested,
          clipsFound: selectionResult.clipsSaved,
          previewsQueued: selectionResult.previewsQueued,
          shortfallMessage: selectionResult.shortfallMessage,
          clips: selectionResult.clips,
          analysisFeeCharged: priceBreakdown.analysisFee,
          priceBreakdown,
          balance: updatedBalance,
          meta: selectionResult.meta,
        },
        { status: 201 }
      );
    }

    throw new Error("Transcript state could not be resolved.");
  } catch (err) {
    const isRateLimit = err instanceof GeminiQuotaExceededError;
    const isOverloaded = err instanceof GeminiOverloadedError;
    const message =
      isRateLimit || isOverloaded
        ? err.message
        : err instanceof ApifyBudgetExceededError ||
            err instanceof YouTubeAccessError ||
            err instanceof TwitchAccessError ||
            err instanceof ApifyActorError
          ? err.message
          : formatGeminiErrorMessage(err);

    await refundAnalysisOnFailure(message);

    const status =
      isRateLimit || err instanceof ApifyBudgetExceededError
        ? 429
        : isOverloaded
          ? 503
          : err instanceof YouTubeAccessError || err instanceof TwitchAccessError
            ? 400
            : 500;

    return NextResponse.json(
      {
        error: isRateLimit
          ? "AI_RATE_LIMITED"
          : isOverloaded
            ? "AI_OVERLOADED"
            : "ANALYSIS_FAILED",
        message,
        retryAfterSeconds: isRateLimit
          ? err.retryAfterSeconds
          : isOverloaded
            ? err.retryAfterSeconds
            : undefined,
        analysisFeeRefunded: Boolean(analysisReservationId),
      },
      { status }
    );
  }
}
