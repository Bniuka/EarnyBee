import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { checkConcurrentFreeJobCap } from "@/lib/abuse/protection";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import {
  CAPTION_POSITIONS,
  CAPTION_STYLE_IDS,
  REFRAME_LAYOUT_MODES,
  encodeCaptionStyleWithPosition,
  isMissingCaptionOverridesColumnError,
  isMissingCaptionPositionColumnError,
  isMissingLayoutModeColumnError,
  isMissingMusicVolumeColumnError,
  isMissingSmartTrackingColumnError,
  parseCaptionStyleAndPosition,
} from "@/lib/captions";
import {
  allocateClipExportCredits,
  getUserCreditBalance,
  reserveCredits,
} from "@/lib/credits/service";
import {
  CLIP_RESOLUTIONS,
  CLIP_STYLES,
  calculatePrice,
  isEnhancedClipStyle,
  type ClipDurationSeconds,
} from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const phraseOverrideSchema = z.object({
  layout: z.enum(["auto", "A", "B", "C", "D", "E", "F"]).optional(),
  emphasisWordIndex: z.number().int().min(0).max(12).nullable().optional(),
  scriptVariant: z.enum(["C1", "C2", "C3", "C4"]).nullable().optional(),
  side: z.enum(["left", "right"]).nullable().optional(),
});

const exportRequestSchema = z.object({
  clip_ids: z.array(z.string().uuid()).min(1, "Select at least one clip to export."),
  clip_style: z.enum(CLIP_STYLES).optional(),
  resolution: z.enum(CLIP_RESOLUTIONS).optional(),
  caption_style: z.enum(CAPTION_STYLE_IDS).optional(),
  caption_position: z.enum(CAPTION_POSITIONS).optional(),
  clip_caption_overrides: z
    .record(
      z.string(),
      z.object({ phrases: z.record(z.string(), phraseOverrideSchema).optional() }).nullable()
    )
    .optional(),
  music_enabled: z.boolean().optional(),
  music_volume: z.number().int().min(0).max(100).optional(),
  hook_banner_enabled: z.boolean().optional(),
  hook_voiceover_enabled: z.boolean().optional(),
  smart_tracking_enabled: z.boolean().optional(),
  layout_mode: z.enum(REFRAME_LAYOUT_MODES).optional(),
});

/**
 * POST /api/jobs/[jobId]/export
 * Workflow Steps 6 & 7 — Export:
 *  - Server recalculates exact export cost for ONLY the clips the user ticked
 *    using shared `calculatePrice()` + live `pricing_rules` (never trusts client totals).
 *  - Enforces 1080p unlock & watermark rules: free-credit exports carry a watermark
 *    and are limited to 720p; purchased credits remove watermarks and unlock 1080p.
 *  - Atomically reserves credits via `reserve_credits` ONLY at Export time.
 *  - Distributes `export_credits` per clip via `allocateClipExportCredits()` so per-clip
 *    consume / automatic refund on failure reconciles to the exact cent.
 */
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = exportRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid export payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const uniqueClipIds = Array.from(new Set(parsed.data.clip_ids));

  // 1. Load job owned by user
  const { data: job, error: jobErr } = await supabase
    .from("jobs")
    .select(
      "id, project_id, user_id, status, clip_duration_seconds, clip_style, resolution"
    )
    .eq("id", jobId)
    .eq("user_id", user.id)
    .single();

  if (jobErr || !job) {
    return NextResponse.json(
      { error: "JOB_NOT_FOUND", message: "Job not found." },
      { status: 404 }
    );
  }

  // 2. Verify every selected clip belongs to this user & job
  const { data: matchingClips, error: clipsErr } = await supabase
    .from("clips")
    .select("*")
    .eq("job_id", jobId)
    .eq("user_id", user.id)
    .in("id", uniqueClipIds);

  if (clipsErr || !matchingClips || matchingClips.length !== uniqueClipIds.length) {
    return NextResponse.json(
      {
        error: "INVALID_CLIPS",
        message: "One or more selected clips do not belong to this job.",
      },
      { status: 400 }
    );
  }

  // Filter out clips already exported & consumed to prevent accidental double charging
  const clipsToCharge = matchingClips.filter(
    (c) => c.credit_status !== "consumed" && c.credit_status !== "reserved"
  );

  if (clipsToCharge.length === 0) {
    return NextResponse.json(
      {
        error: "ALREADY_RESERVED_OR_EXPORTED",
        message: "All selected clips are already queued or exported.",
      },
      { status: 409 }
    );
  }

  const effectiveStyle = parsed.data.clip_style ?? job.clip_style ?? "premium";
  const effectiveResolution = parsed.data.resolution ?? job.resolution ?? "480p";
  const effectiveDuration = (
    job.clip_duration_seconds === 20 ||
    job.clip_duration_seconds === 40 ||
    job.clip_duration_seconds === 60
      ? job.clip_duration_seconds
      : 40
  ) as ClipDurationSeconds;

  // 3. Load live pricing rules & balance
  const [pricingConfig, balance] = await Promise.all([
    loadPricingConfig(adminSupabase),
    getUserCreditBalance(adminSupabase, user.id, {
      emailVerified: Boolean(user.email_confirmed_at),
      triggerLazyReset: true,
    }),
  ]);

  // Enforce 720p cap on free-only accounts
  if (effectiveResolution === "1080p" && !balance.canUnlock1080p) {
    return NextResponse.json(
      {
        error: "RESOLUTION_LOCKED",
        message:
          "1080p Full HD exports are unlocked once you purchase credits. Switch to 720p or buy a credit pack.",
        balance,
      },
      { status: 403 }
    );
  }

  // Enforce concurrent free job cap across exports too (excluding this job)
  const concurrentCheck = await checkConcurrentFreeJobCap(
    adminSupabase,
    user.id,
    balance.purchasedCredits > 0,
    jobId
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

  // 4. Recalculate exact clip export cost on the server (skipAnalysisFee = true since analysis was charged in Step 5)
  const breakdown = calculatePrice(
    {
      duration: effectiveDuration,
      style: effectiveStyle,
      resolution: effectiveResolution,
      skipAnalysisFee: true,
    },
    clipsToCharge.length,
    0,
    pricingConfig
  );

  // 5. Deterministic idempotency key for this job + clip selection
  const selectionHash = crypto
    .createHash("sha256")
    .update(
      clipsToCharge
        .map((c) => c.id)
        .sort()
        .join(",")
    )
    .digest("hex")
    .slice(0, 16);
  const idempotencyKey = `export:${jobId}:${selectionHash}`;

  const reserveRes = await reserveCredits(adminSupabase, {
    userId: user.id,
    amount: breakdown.clipsTotal,
    idempotencyKey,
    projectId: job.project_id,
    jobId,
    note: `Export reservation for ${clipsToCharge.length} × ${effectiveDuration}s ${effectiveStyle} ${effectiveResolution} clip(s)`,
    requireVerifiedEmail: true,
  });

  if (!reserveRes.ok || !reserveRes.reservationId) {
    return NextResponse.json(
      {
        error: reserveRes.errorCode ?? "INSUFFICIENT_CREDITS",
        message: `You need ${breakdown.clipsTotal} credits to export ${clipsToCharge.length} clip(s) (shortfall: ${reserveRes.shortfall} cr).`,
        shortfall: reserveRes.shortfall,
        breakdown,
        balance: {
          freeCredits: reserveRes.freeBalance,
          purchasedCredits: reserveRes.purchasedBalance,
        },
      },
      { status: 402 }
    );
  }

  // Watermark rule: free-credit-only exports carry a watermark; purchased credits remove it
  const isWatermarked =
    reserveRes.freeSpent > 0 && reserveRes.purchasedSpent === 0 && balance.purchasedCredits === 0;

  // 6. Allocate exact numeric(10,2) credits per clip so sum === breakdown.clipsTotal
  const allocations = allocateClipExportCredits(
    clipsToCharge.map((c) => c.id),
    breakdown.clipsTotal
  );

  const clipMap = new Map(clipsToCharge.map((c) => [c.id as string, c]));

  await Promise.all(
    allocations.map(async (alloc) => {
      const existingClip = clipMap.get(alloc.clipId);
      const parsedExisting = parseCaptionStyleAndPosition(
        existingClip?.caption_style,
        existingClip?.caption_position
      );
      const nextStyle = parsed.data.caption_style ?? parsedExisting.style;
      const nextPosition =
        parsed.data.caption_position ?? parsedExisting.position;

      const baseClipUpdate = {
        selected_for_export: true,
        export_credits: alloc.credits,
        credit_status: "reserved" as const,
        clip_style: effectiveStyle,
        resolution: effectiveResolution,
        watermarked: isWatermarked,
        status: "queued" as const,
      };

      const clipOverride = parsed.data.clip_caption_overrides?.[alloc.clipId];
      let includePosCol = true;
      let includeOverridesCol = clipOverride !== undefined;
      let includeClipLayoutCol = parsed.data.layout_mode !== undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        const needsFallbackClipLayout =
          parsed.data.layout_mode !== undefined && !includeClipLayoutCol;
        const clipUpdatePayload: Record<string, unknown> = {
          ...baseClipUpdate,
          caption_style:
            includePosCol && !needsFallbackClipLayout
              ? nextStyle
              : encodeCaptionStyleWithPosition(
                  nextStyle,
                  includePosCol ? "bottom" : nextPosition,
                  null,
                  null,
                  needsFallbackClipLayout ? parsed.data.layout_mode ?? null : null
                ),
          ...(includePosCol ? { caption_position: nextPosition } : {}),
          ...(includeOverridesCol ? { caption_overrides: clipOverride } : {}),
          ...(includeClipLayoutCol && parsed.data.layout_mode !== undefined
            ? { layout_mode: parsed.data.layout_mode }
            : {}),
        };
        const { error: updateErr } = await adminSupabase
          .from("clips")
          .update(clipUpdatePayload)
          .eq("id", alloc.clipId)
          .eq("job_id", jobId);
        if (!updateErr) break;
        if (includePosCol && isMissingCaptionPositionColumnError(updateErr)) {
          includePosCol = false;
          continue;
        }
        if (
          includeOverridesCol &&
          isMissingCaptionOverridesColumnError(updateErr)
        ) {
          includeOverridesCol = false;
          continue;
        }
        if (includeClipLayoutCol && isMissingLayoutModeColumnError(updateErr)) {
          includeClipLayoutCol = false;
          continue;
        }
        break;
      }
    })
  );

  // Persist optional intro hook, music, caption, smart tracking & layout preferences onto the parent project before worker render
  if (
    parsed.data.hook_banner_enabled !== undefined ||
    parsed.data.hook_voiceover_enabled !== undefined ||
    parsed.data.music_enabled !== undefined ||
    parsed.data.music_volume !== undefined ||
    parsed.data.caption_style !== undefined ||
    parsed.data.caption_position !== undefined ||
    parsed.data.smart_tracking_enabled !== undefined ||
    parsed.data.layout_mode !== undefined
  ) {
    const baseProjUpdate: Record<string, unknown> = {};
    if (parsed.data.hook_banner_enabled !== undefined) {
      baseProjUpdate.hook_banner_enabled = isEnhancedClipStyle(effectiveStyle)
        ? parsed.data.hook_banner_enabled
        : false;
    }
    if (parsed.data.hook_voiceover_enabled !== undefined) {
      baseProjUpdate.hook_voiceover_enabled = isEnhancedClipStyle(effectiveStyle)
        ? parsed.data.hook_voiceover_enabled
        : false;
    }
    if (parsed.data.music_enabled !== undefined) {
      baseProjUpdate.music_enabled = isEnhancedClipStyle(effectiveStyle)
        ? parsed.data.music_enabled
        : false;
    }
    if (effectiveStyle === "viral_pro") {
      baseProjUpdate.sfx_enabled = true;
    }
    if (parsed.data.caption_style !== undefined) {
      baseProjUpdate.caption_style = parsed.data.caption_style;
    }

    let includePosCol = parsed.data.caption_position !== undefined;
    let includeVolCol = parsed.data.music_volume !== undefined;
    let includeTrackCol = parsed.data.smart_tracking_enabled !== undefined;
    let includeLayoutCol = parsed.data.layout_mode !== undefined;
    let fallbackPos = false;
    let fallbackVol = false;
    let fallbackTrack = false;
    let fallbackLayout = false;

    for (let attempt = 0; attempt < 5; attempt++) {
      const projUpdate: Record<string, unknown> = {
        ...baseProjUpdate,
        ...(includePosCol && parsed.data.caption_position !== undefined
          ? { caption_position: parsed.data.caption_position }
          : {}),
        ...(includeVolCol && parsed.data.music_volume !== undefined
          ? { music_volume: parsed.data.music_volume }
          : {}),
        ...(includeTrackCol && parsed.data.smart_tracking_enabled !== undefined
          ? { smart_tracking_enabled: parsed.data.smart_tracking_enabled }
          : {}),
        ...(includeLayoutCol && parsed.data.layout_mode !== undefined
          ? { layout_mode: parsed.data.layout_mode }
          : {}),
      };
      if (fallbackPos || fallbackVol || fallbackTrack || fallbackLayout) {
        projUpdate.caption_style = encodeCaptionStyleWithPosition(
          parsed.data.caption_style ?? "default",
          fallbackPos && parsed.data.caption_position
            ? parsed.data.caption_position
            : "bottom",
          fallbackVol ? parsed.data.music_volume ?? null : null,
          fallbackTrack ? parsed.data.smart_tracking_enabled ?? null : null,
          fallbackLayout ? parsed.data.layout_mode ?? null : null
        );
      }
      if (Object.keys(projUpdate).length === 0) break;

      const { error: projUpdErr } = await adminSupabase
        .from("projects")
        .update(projUpdate)
        .eq("id", job.project_id)
        .eq("user_id", user.id);

      if (!projUpdErr) break;
      if (includePosCol && isMissingCaptionPositionColumnError(projUpdErr)) {
        includePosCol = false;
        fallbackPos = true;
        continue;
      }
      if (includeVolCol && isMissingMusicVolumeColumnError(projUpdErr)) {
        includeVolCol = false;
        fallbackVol = true;
        continue;
      }
      if (includeTrackCol && isMissingSmartTrackingColumnError(projUpdErr)) {
        includeTrackCol = false;
        fallbackTrack = true;
        continue;
      }
      if (includeLayoutCol && isMissingLayoutModeColumnError(projUpdErr)) {
        includeLayoutCol = false;
        fallbackLayout = true;
        continue;
      }
      break;
    }
  }

  // 7. Link reservation & transition job -> 'exporting' (picked up by Python worker)
  await adminSupabase
    .from("jobs")
    .update({
      status: "exporting",
      progress: 10,
      clip_style: effectiveStyle,
      resolution: effectiveResolution,
      export_reservation_id: reserveRes.reservationId,
      uses_free_credits: reserveRes.freeSpent > 0,
      watermarked: isWatermarked,
      error_message: null,
    })
    .eq("id", jobId);

  return NextResponse.json(
    {
      jobId,
      status: "exporting",
      reservationId: reserveRes.reservationId,
      alreadyReserved: reserveRes.alreadyProcessed,
      clipsQueued: allocations.length,
      allocations,
      creditsReserved: breakdown.clipsTotal,
      freeSpent: reserveRes.freeSpent,
      purchasedSpent: reserveRes.purchasedSpent,
      watermarked: isWatermarked,
      resolution: effectiveResolution,
      clipStyle: effectiveStyle,
      breakdown,
      balance: {
        freeCredits: reserveRes.freeBalance,
        purchasedCredits: reserveRes.purchasedBalance,
        totalCredits: Number(
          (reserveRes.freeBalance + reserveRes.purchasedBalance).toFixed(2)
        ),
      },
    },
    { status: 202 }
  );
}
