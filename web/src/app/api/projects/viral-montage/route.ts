import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  checkConcurrentFreeJobCap,
  checkJobCreationRateLimit,
} from "@/lib/abuse/protection";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import { qualifyCreditReferralOnProjectCreated } from "@/lib/affiliate/service";
import {
  allocateClipExportCredits,
  getUserCreditBalance,
  refundCredits,
  reserveCredits,
} from "@/lib/credits/service";
import { calculatePrice } from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";
import { parseTwitchUrl } from "@/lib/twitch";
import { parseYoutubeUrl } from "@/lib/youtube";
import {
  MAX_TOTAL_POOL_DURATION_SECONDS,
  createViralMontageSchema,
  getViralVibeMeta,
  mapMontageDurationToPricingTier,
  mapVibeToClipCategory,
  type UploadedMontageVideo,
  type ViralMontageConfig,
} from "@/lib/viral-montage/types";

function isOwnedSourcePath(storagePath: string, userId: string): boolean {
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  if (trimmed.startsWith("r2:sources/")) {
    const rel = trimmed.slice("r2:sources/".length).replace(/^\/+/, "");
    return rel.startsWith(`${userId}/`);
  }
  const cleanRel = trimmed.replace(/^\/+/, "");
  return cleanRel.startsWith(`${userId}/`);
}

function isMissingColumnError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const msg = `${err.code ?? ""} ${err.message ?? ""}`.toLowerCase();
  return (
    msg.includes("42703") ||
    msg.includes("pgrst204") ||
    msg.includes("does not exist") ||
    msg.includes("could not find the")
  );
}

function isCheckConstraintError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const msg = `${err.code ?? ""} ${err.message ?? ""}`.toLowerCase();
  return msg.includes("23514") || msg.includes("check constraint");
}

/**
 * POST /api/projects/viral-montage
 * Creates a multi-video Viral Montage project + exporting job + reserved clips:
 *  - Verifies every uploaded source video path belongs to the authenticated user
 *  - Server-recalculates exact credit cost using shared `calculatePrice()`
 *  - Atomically reserves credits via `reserveCredits()` (refunded per-clip on failure)
 *  - Queues the job (`status = 'exporting'`) so the Python worker immediately analyzes
 *    all uploaded videos, crops the best vibe-matching moments, stitches 20s viral edits,
 *    overlays viral hook quotes & music, and uploads finished MP4s + thumbnails.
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
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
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

  // 1. Rate-limit job creation
  const rl = checkJobCreationRateLimit(user.id);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: `You've reached the hourly project limit. Try again in ${rl.retryAfterSeconds}s.`,
        retryAfterSeconds: rl.retryAfterSeconds,
      },
      { status: 429 }
    );
  }

  // 2. Parse & validate request body
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = createViralMontageSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid viral montage request.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const input = parsed.data;

  // 3. Validate & normalize every source video (YouTube/Twitch link or legacy uploaded storage path)
  const normalizedSources: UploadedMontageVideo[] = [];
  const seenRemoteKeys = new Set<string>();

  for (const vid of input.source_videos) {
    if (vid.source_type === "youtube") {
      const yt = parseYoutubeUrl(vid.source_url ?? "");
      if (!yt) {
        return NextResponse.json(
          {
            error: "INVALID_YOUTUBE_URL",
            message: `Invalid YouTube link: ${vid.source_url ?? "(empty)"}`,
          },
          { status: 400 }
        );
      }
      const key = `youtube:${yt.videoId}`;
      if (seenRemoteKeys.has(key)) continue;
      seenRemoteKeys.add(key);
      const cleanTitle = vid.title?.trim() || vid.filename?.trim() || `YouTube (${yt.videoId})`;
      normalizedSources.push({
        source_type: "youtube",
        source_url: yt.canonicalUrl,
        video_id: yt.videoId,
        title: cleanTitle,
        filename: cleanTitle,
        channel_name: vid.channel_name ?? null,
        thumbnail_url:
          vid.thumbnail_url ?? `https://i.ytimg.com/vi/${yt.videoId}/hqdefault.jpg`,
        duration_seconds: Math.max(1, Math.round(vid.duration_seconds ?? 120)),
      });
    } else if (vid.source_type === "twitch") {
      const tw = parseTwitchUrl(vid.source_url ?? "");
      if (!tw) {
        return NextResponse.json(
          {
            error: "INVALID_TWITCH_URL",
            message: `Invalid Twitch VOD/Clip link: ${vid.source_url ?? "(empty)"}`,
          },
          { status: 400 }
        );
      }
      const key = `twitch:${tw.videoId}`;
      if (seenRemoteKeys.has(key)) continue;
      seenRemoteKeys.add(key);
      const cleanTitle = vid.title?.trim() || vid.filename?.trim() || `Twitch (${tw.videoId})`;
      normalizedSources.push({
        source_type: "twitch",
        source_url: tw.canonicalUrl,
        video_id: tw.videoId,
        title: cleanTitle,
        filename: cleanTitle,
        channel_name: vid.channel_name ?? tw.channelHint ?? null,
        thumbnail_url: vid.thumbnail_url ?? null,
        duration_seconds: Math.max(1, Math.round(vid.duration_seconds ?? 120)),
      });
    } else {
      if (!vid.storage_path || !isOwnedSourcePath(vid.storage_path, user.id)) {
        return NextResponse.json(
          {
            error: "INVALID_STORAGE_PATH",
            message: "One or more uploaded video paths are outside your private folder.",
          },
          { status: 403 }
        );
      }
      normalizedSources.push({
        ...vid,
        source_type: "upload",
        filename: vid.filename?.trim() || vid.title?.trim() || "video.mp4",
        duration_seconds: Math.max(1, Math.round(vid.duration_seconds ?? 30)),
      });
    }
  }

  if (normalizedSources.length === 0) {
    return NextResponse.json(
      {
        error: "NO_VALID_SOURCES",
        message: "Provide at least one valid YouTube link.",
      },
      { status: 400 }
    );
  }

  const totalPoolDurationSeconds = Math.round(
    normalizedSources.reduce((sum, v) => sum + Math.max(1, v.duration_seconds ?? 60), 0)
  );
  if (totalPoolDurationSeconds > MAX_TOTAL_POOL_DURATION_SECONDS) {
    return NextResponse.json(
      {
        error: "POOL_TOO_LONG",
        message: `Combined footage exceeds the ${Math.round(
          MAX_TOTAL_POOL_DURATION_SECONDS / 60
        )}-minute maximum per montage batch.`,
      },
      { status: 400 }
    );
  }

  // 4. Load live pricing config & user balance
  const emailVerified = Boolean(user.email_confirmed_at);
  const [pricingConfig, balance] = await Promise.all([
    loadPricingConfig(adminSupabase),
    getUserCreditBalance(adminSupabase, user.id, {
      emailVerified,
      triggerLazyReset: true,
    }),
  ]);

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

  // 5. Server-recalculate exact credit cost
  const pricingDurationTier = mapMontageDurationToPricingTier(
    input.clip_duration_seconds
  );
  const priceBreakdown = calculatePrice(
    {
      duration: pricingDurationTier,
      style: "premium",
      resolution: input.resolution,
      skipAnalysisFee: true,
    },
    input.clips_requested,
    0,
    pricingConfig
  );

  const creditsRequired = priceBreakdown.clipsTotal;
  const usesFreeCredits =
    balance.freeCredits > 0 && balance.purchasedCredits < creditsRequired;
  const watermarked = balance.purchasedCredits === 0 || usesFreeCredits;

  const vibeMeta = getViralVibeMeta(input.vibe);
  const projectTitle =
    input.title?.trim() ||
    `${vibeMeta.label} Montage (${normalizedSources.length} video${
      normalizedSources.length === 1 ? "" : "s"
    })`;

  const cleanedQuotes = input.custom_quotes
    .map((q) => q.trim())
    .filter((q) => q.length > 0);

  const montageConfig: ViralMontageConfig = {
    mode: "viral_montage",
    vibe: input.vibe,
    custom_prompt: input.custom_prompt.trim(),
    clips_requested: input.clips_requested,
    clip_duration_seconds: input.clip_duration_seconds,
    aspect_ratio: input.aspect_ratio,
    pacing: input.pacing,
    text_style: input.text_style,
    custom_quotes: cleanedQuotes,
    resolution: input.resolution,
    music_enabled: input.music_enabled,
    music_volume: input.music_volume,
    keep_original_audio: input.keep_original_audio,
    source_videos: normalizedSources,
  };

  // 6. Insert project row (graceful fallback if 20261217000001 migration is not pushed yet)
  const primarySource = normalizedSources[0];
  const isRemoteBatch =
    primarySource.source_type === "youtube" || primarySource.source_type === "twitch";
  const primarySourceType =
    primarySource.source_type === "twitch"
      ? "twitch"
      : primarySource.source_type === "youtube"
        ? "youtube"
        : "upload";
  const primaryStoragePath = isRemoteBatch ? null : (primarySource.storage_path ?? null);
  const primarySourceUrl = isRemoteBatch ? (primarySource.source_url ?? null) : null;
  let projectId: string | null = null;
  let usedLegacySchemaFallback = false;

  const fullProjectPayload = {
    user_id: user.id,
    source_type: primarySourceType,
    source_url: primarySourceUrl,
    storage_path: primaryStoragePath,
    thumbnail_url: primarySource.thumbnail_url ?? null,
    channel_name:
      normalizedSources.length > 1
        ? `${normalizedSources.length} Source Videos`
        : (primarySource.channel_name ?? null),
    title: projectTitle,
    duration_seconds: totalPoolDurationSeconds,
    language: "en",
    rights_confirmed: true,
    music_enabled: input.music_enabled,
    music_volume: input.music_volume,
    sfx_enabled: false,
    hook_banner_enabled: false,
    hook_voiceover_enabled: false,
    caption_style: input.text_style,
    project_mode: "viral_montage",
    source_videos: normalizedSources,
    montage_config: montageConfig,
  };

  const primaryInsert = await supabase
    .from("projects")
    .insert(fullProjectPayload)
    .select("id")
    .single();

  if (!primaryInsert.error && primaryInsert.data?.id) {
    projectId = primaryInsert.data.id;
  } else if (
    isMissingColumnError(primaryInsert.error) ||
    isCheckConstraintError(primaryInsert.error)
  ) {
    usedLegacySchemaFallback = true;
    const legacyInsert = await supabase
      .from("projects")
      .insert({
        user_id: user.id,
        source_type: primarySourceType,
        source_url: primarySourceUrl,
        storage_path: primaryStoragePath,
        thumbnail_url: primarySource.thumbnail_url ?? null,
        title: `[Viral Montage] ${projectTitle}`,
        duration_seconds: isRemoteBatch
          ? totalPoolDurationSeconds
          : Math.min(600, Math.max(1, totalPoolDurationSeconds)),
        language: "en",
        rights_confirmed: true,
        music_enabled: input.music_enabled,
        sfx_enabled: false,
        hook_banner_enabled: false,
        caption_style: "default",
      })
      .select("id")
      .single();

    if (legacyInsert.error || !legacyInsert.data?.id) {
      return NextResponse.json(
        {
          error: "PROJECT_CREATE_FAILED",
          message:
            legacyInsert.error?.message ?? "Failed to create viral montage project.",
        },
        { status: 500 }
      );
    }
    projectId = legacyInsert.data.id;
  } else {
    return NextResponse.json(
      {
        error: "PROJECT_CREATE_FAILED",
        message:
          primaryInsert.error?.message ?? "Failed to create viral montage project.",
      },
      { status: 500 }
    );
  }

  // Always persist montage config snapshot in transcripts as a fallback channel so the
  // worker can process the job even before SQL migrations are applied.
  if (usedLegacySchemaFallback) {
    await adminSupabase.from("transcripts").insert({
      project_id: projectId,
      segments: [{ __viral_montage_config__: montageConfig }],
    });
  }

  // 7. Atomically reserve credits
  const idempotencyKey = `viral_montage:${projectId}:${crypto.randomUUID()}`;
  const reservation = await reserveCredits(adminSupabase, {
    userId: user.id,
    amount: creditsRequired,
    idempotencyKey,
    projectId,
    note: `Viral Montage (${input.clips_requested}× ${input.clip_duration_seconds}s ${vibeMeta.label}, ${input.resolution})`,
  });

  if (!reservation.ok || !reservation.reservationId) {
    // Clean up project row if insufficient credits
    await adminSupabase.from("projects").delete().eq("id", projectId);
    const latestBalance = await getUserCreditBalance(adminSupabase, user.id, {
      emailVerified,
      triggerLazyReset: false,
    });
    const shortfall = Math.max(0, creditsRequired - latestBalance.totalCredits);
    return NextResponse.json(
      {
        error: "INSUFFICIENT_CREDITS",
        message:
          reservation.errorCode === "email_not_verified"
            ? "Please verify your email address first to unlock your free monthly credits."
            : `Not enough credits. You need ${creditsRequired} cr (short by ${shortfall.toFixed(
                1
              )} cr).`,
        creditsRequired,
        shortfall,
        balance: latestBalance,
      },
      { status: 402 }
    );
  }

  const reservationId = reservation.reservationId;

  // 8. Create job row (`status = 'exporting'` so worker picks it up immediately)
  let jobId: string | null = null;
  const fullJobInsert = await adminSupabase
    .from("jobs")
    .insert({
      project_id: projectId,
      user_id: user.id,
      status: "exporting",
      progress: 5,
      clips_requested: input.clips_requested,
      clip_duration_seconds: input.clip_duration_seconds,
      clip_style: "premium",
      resolution: input.resolution,
      moment_type: "all",
      language: "en",
      analysis_fee_credits: 0,
      export_reservation_id: reservationId,
      uses_free_credits: usesFreeCredits,
      watermarked,
    })
    .select("id")
    .single();

  if (!fullJobInsert.error && fullJobInsert.data?.id) {
    jobId = fullJobInsert.data.id;
  } else if (isCheckConstraintError(fullJobInsert.error)) {
    // Fallback for databases where jobs_clips_requested_check still requires (10,20,50)
    const fallbackJobInsert = await adminSupabase
      .from("jobs")
      .insert({
        project_id: projectId,
        user_id: user.id,
        status: "exporting",
        progress: 5,
        clips_requested: 10,
        clip_duration_seconds: pricingDurationTier,
        clip_style: "premium",
        resolution: input.resolution,
        moment_type: "all",
        language: "en",
        analysis_fee_credits: 0,
        export_reservation_id: reservationId,
        uses_free_credits: usesFreeCredits,
        watermarked,
      })
      .select("id")
      .single();

    if (!fallbackJobInsert.error && fallbackJobInsert.data?.id) {
      jobId = fallbackJobInsert.data.id;
    }
  }

  if (!jobId) {
    await refundCredits(adminSupabase, {
      reservationId,
      idempotencyKey: `viral_montage_job_err:${projectId}`,
      note: "Automatic refund: failed to create viral montage job",
    });
    await adminSupabase.from("projects").delete().eq("id", projectId);
    return NextResponse.json(
      {
        error: "JOB_CREATE_FAILED",
        message:
          fullJobInsert.error?.message ?? "Failed to queue viral montage job.",
      },
      { status: 500 }
    );
  }

  // 9. Pre-create N queued clip rows with exact per-clip reserved credit allocations
  const slotIds = Array.from({ length: input.clips_requested }, (_, i) => `slot_${i}`);
  const perClipAllocations = allocateClipExportCredits(slotIds, creditsRequired);
  const clipCategory = mapVibeToClipCategory(input.vibe);

  const clipRows = Array.from({ length: input.clips_requested }, (_, idx) => ({
    job_id: jobId,
    project_id: projectId,
    user_id: user.id,
    start_time: 0,
    end_time: input.clip_duration_seconds,
    score: 92 - idx,
    category: clipCategory,
    hook_title:
      cleanedQuotes[idx] ||
      `${vibeMeta.label} Edit #${idx + 1}`,
    hook_line: cleanedQuotes[idx] || vibeMeta.sampleQuote,
    reason: `AI capturing ${vibeMeta.label.toLowerCase()} moments across ${normalizedSources.length} YouTube video(s)...`,
    caption_style: input.text_style,
    clip_style: "premium",
    resolution: input.resolution,
    selected_for_export: true,
    status: "queued",
    preview_status: "skipped",
    export_credits: perClipAllocations[idx]?.credits ?? 0,
    credit_status: "reserved",
    watermarked,
  }));

  const { data: createdClips, error: clipsErr } = await adminSupabase
    .from("clips")
    .insert(clipRows)
    .select("*");

  if (clipsErr || !createdClips) {
    await refundCredits(adminSupabase, {
      reservationId,
      idempotencyKey: `viral_montage_clips_err:${jobId}`,
      note: "Automatic refund: failed to initialize montage clips",
    });
    await adminSupabase.from("projects").delete().eq("id", projectId);
    return NextResponse.json(
      {
        error: "CLIPS_CREATE_FAILED",
        message: clipsErr?.message ?? "Failed to initialize montage clips.",
      },
      { status: 500 }
    );
  }

  // Qualify credit referral non-blocking (same as /api/projects/analyze)
  void qualifyCreditReferralOnProjectCreated(adminSupabase, {
    userId: user.id,
    emailVerified,
  }).catch(() => undefined);

  const updatedBalance = await getUserCreditBalance(adminSupabase, user.id, {
    emailVerified,
    triggerLazyReset: false,
  });

  return NextResponse.json(
    {
      projectId,
      jobId,
      clips: createdClips,
      creditsReserved: creditsRequired,
      clipsQueued: createdClips.length,
      watermarked,
      balance: updatedBalance,
    },
    { status: 201 }
  );
}
