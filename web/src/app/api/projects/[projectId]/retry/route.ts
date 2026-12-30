import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { checkConcurrentFreeJobCap } from "@/lib/abuse/protection";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import {
  allocateClipExportCredits,
  getUserCreditBalance,
  refundCredits,
  reserveCredits,
} from "@/lib/credits/service";
import {
  calculatePrice,
  getEnvPricingDefaults,
  type ClipDurationSeconds,
  type ClipResolution,
  type ClipStyle,
} from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";
import {
  mapMontageDurationToPricingTier,
  type MontageDurationSeconds,
  type ViralMontageConfig,
} from "@/lib/viral-montage/types";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeResolution(value: unknown): ClipResolution {
  if (value === "480p" || value === "720p" || value === "1080p") {
    return value;
  }
  return "720p";
}

function normalizeClipStyle(value: unknown): ClipStyle {
  if (value === "normal") return "normal";
  if (value === "viral_pro") return "viral_pro";
  return "premium";
}

function normalizeClipDuration(value: unknown): ClipDurationSeconds {
  if (value === 20 || value === 40 || value === 60) {
    return value;
  }
  return 40;
}

function normalizeMontageDuration(value: unknown): MontageDurationSeconds {
  if (value === 15 || value === 20 || value === 30) {
    return value;
  }
  return 20;
}

/**
 * POST /api/projects/[projectId]/retry
 * Re-queues a project whose latest job failed to render:
 *  - Export / Viral Montage render failures: re-reserves credits for unrendered
 *    clips (or reuses an open reservation if credits were never refunded), resets
 *    failed clips to `queued`, and transitions the job back to `exporting`.
 *  - Preview render failures: resets preview statuses to `queued` and sets job
 *    status back to `rendering_previews` (0 credits).
 *  - Transcription failures (no clips yet): resets job status back to
 *    `transcribing` (0 extra credits).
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

  // 1. Load project owned by user
  const { data: project, error: projErr } = await adminSupabase
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .single();

  if (projErr || !project) {
    return NextResponse.json(
      { error: "PROJECT_NOT_FOUND", message: "Project not found." },
      { status: 404 }
    );
  }

  // 2. Load latest job for project
  const { data: job, error: jobErr } = await adminSupabase
    .from("jobs")
    .select("*")
    .eq("project_id", projectId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (jobErr || !job) {
    return NextResponse.json(
      { error: "JOB_NOT_FOUND", message: "No rendering job found for this project." },
      { status: 404 }
    );
  }

  if (job.status !== "failed") {
    return NextResponse.json(
      {
        error: "JOB_NOT_FAILED",
        message: `This project is currently "${job.status}" and does not need a retry.`,
      },
      { status: 409 }
    );
  }

  // 3. Load live pricing rules, user balance, and clips for this job
  const [pricingConfig, balance, { data: jobClips }, { data: latestTranscript }] =
    await Promise.all([
      loadPricingConfig(adminSupabase),
      getUserCreditBalance(adminSupabase, user.id, {
        emailVerified: Boolean(user.email_confirmed_at),
        triggerLazyReset: true,
      }),
      adminSupabase
        .from("clips")
        .select("*")
        .eq("job_id", job.id)
        .eq("user_id", user.id)
        .order("score", { ascending: false }),
      adminSupabase
        .from("transcripts")
        .select("segments")
        .eq("project_id", projectId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  // Enforce concurrent free job cap (excluding this failed job)
  const concurrentCheck = await checkConcurrentFreeJobCap(
    adminSupabase,
    user.id,
    balance.purchasedCredits > 0,
    job.id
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

  const clips = jobClips ?? [];
  const rawMontageConfig = (project as { montage_config?: ViralMontageConfig | null })
    .montage_config;
  let montageConfig: ViralMontageConfig | null =
    rawMontageConfig && rawMontageConfig.mode === "viral_montage"
      ? rawMontageConfig
      : null;

  if (!montageConfig && Array.isArray(latestTranscript?.segments)) {
    const firstSeg = latestTranscript.segments[0] as
      | { __viral_montage_config__?: ViralMontageConfig }
      | undefined;
    if (firstSeg?.__viral_montage_config__?.mode === "viral_montage") {
      montageConfig = firstSeg.__viral_montage_config__;
    }
  }

  const isViralMontage =
    (project as { project_mode?: string | null }).project_mode === "viral_montage" ||
    montageConfig !== null ||
    String(project.title ?? "").startsWith("[Viral Montage]");

  // Determine whether this failure was during final export/rendering, preview rendering, or transcription
  const selectedClips = clips.filter((c) => Boolean(c.selected_for_export));
  const hasFailedRenderClips = clips.some((c) => c.status === "failed");
  const isExportRetry =
    isViralMontage ||
    selectedClips.length > 0 ||
    Boolean(job.export_reservation_id) ||
    hasFailedRenderClips;

  // ------------------------------------------------------------------
  // MODE 1: Export / Final Rendering Retry (Viral Montage & Clipper)
  // ------------------------------------------------------------------
  if (isExportRetry) {
    const candidateClips = isViralMontage
      ? clips
      : selectedClips.length > 0
        ? selectedClips
        : clips;

    const targetClips = candidateClips.filter(
      (c) => !(c.status === "done" && Boolean(c.storage_path))
    );

    if (targetClips.length === 0) {
      return NextResponse.json(
        {
          error: "NO_FAILED_CLIPS",
          message: "No unrendered clips were found to retry for this project.",
        },
        { status: 409 }
      );
    }

    const effectiveStyle: ClipStyle = isViralMontage
      ? "premium"
      : normalizeClipStyle(job.clip_style ?? targetClips[0]?.clip_style);
    const effectiveResolution: ClipResolution = normalizeResolution(
      montageConfig?.resolution ?? job.resolution ?? targetClips[0]?.resolution
    );
    const effectiveDuration: ClipDurationSeconds = isViralMontage
      ? mapMontageDurationToPricingTier(
          normalizeMontageDuration(
            montageConfig?.clip_duration_seconds ?? job.clip_duration_seconds
          )
        )
      : normalizeClipDuration(job.clip_duration_seconds);

    // Check if an existing reservation is still open and covers all target clips
    let existingReservationOpen = false;
    if (job.export_reservation_id) {
      const { data: existingResv } = await adminSupabase
        .from("credit_reservations")
        .select("id, status")
        .eq("id", job.export_reservation_id)
        .eq("user_id", user.id)
        .maybeSingle();
      existingReservationOpen = existingResv?.status === "reserved";
    }

    const allTargetClipsStillReserved =
      existingReservationOpen &&
      targetClips.every((c) => c.credit_status === "reserved");

    if (allTargetClipsStillReserved) {
      // Credits are already safely reserved under `job.export_reservation_id` — re-queue without charging again
      await adminSupabase
        .from("clips")
        .update({
          status: "queued",
          selected_for_export: true,
        })
        .in(
          "id",
          targetClips.map((c) => c.id)
        )
        .eq("job_id", job.id)
        .eq("user_id", user.id);

      await adminSupabase
        .from("jobs")
        .update({
          status: "exporting",
          progress: 10,
          error_message: null,
        })
        .eq("id", job.id)
        .eq("user_id", user.id);

      return NextResponse.json(
        {
          ok: true,
          projectId,
          jobId: job.id,
          status: "exporting",
          progress: 10,
          clipsQueued: targetClips.length,
          creditsReserved: 0,
          reusedReservation: true,
          balance,
          message: `Retrying rendering for ${targetClips.length} clip${targetClips.length === 1 ? "" : "s"} (existing credit reservation reused).`,
        },
        { status: 202 }
      );
    }

    // Enforce 1080p unlock check before reserving new credits
    if (effectiveResolution === "1080p" && !balance.canUnlock1080p) {
      return NextResponse.json(
        {
          error: "RESOLUTION_LOCKED",
          message:
            "1080p Full HD exports require purchased credits. Buy a credit pack to retry in 1080p.",
          balance,
        },
        { status: 403 }
      );
    }

    // Safety net: if a previous reservation is still partially open, refund it cleanly
    // before opening a fresh reservation so all retried clips map to one reservation ID.
    if (existingReservationOpen && job.export_reservation_id) {
      await refundCredits(adminSupabase, {
        reservationId: job.export_reservation_id,
        idempotencyKey: `retry_clear_resv:${job.id}:${job.export_reservation_id}`,
        amount: null,
        clipId: null,
        note: "Automatic refund of stale reservation prior to render retry",
      });
    }

    const breakdown = calculatePrice(
      {
        duration: effectiveDuration,
        style: effectiveStyle,
        resolution: effectiveResolution,
        skipAnalysisFee: true,
      },
      targetClips.length,
      0,
      pricingConfig
    );

    const idempotencyKey = `retry:${job.id}:${crypto.randomUUID()}`;
    const reserveRes = await reserveCredits(adminSupabase, {
      userId: user.id,
      amount: breakdown.clipsTotal,
      idempotencyKey,
      projectId,
      jobId: job.id,
      note: `Retry rendering for ${targetClips.length} × ${effectiveDuration}s ${effectiveStyle} ${effectiveResolution} clip(s)`,
      requireVerifiedEmail: true,
    });

    if (!reserveRes.ok || !reserveRes.reservationId) {
      return NextResponse.json(
        {
          error: reserveRes.errorCode ?? "INSUFFICIENT_CREDITS",
          message: `You need ${breakdown.clipsTotal} credits to retry rendering ${targetClips.length} clip(s) (shortfall: ${reserveRes.shortfall} cr).`,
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

    const isWatermarked =
      reserveRes.freeSpent > 0 &&
      reserveRes.purchasedSpent === 0 &&
      balance.purchasedCredits === 0;

    const allocations = allocateClipExportCredits(
      targetClips.map((c) => c.id),
      breakdown.clipsTotal
    );

    await Promise.all(
      allocations.map((alloc) =>
        adminSupabase
          .from("clips")
          .update({
            selected_for_export: true,
            export_credits: alloc.credits,
            credit_status: "reserved",
            clip_style: effectiveStyle,
            resolution: effectiveResolution,
            watermarked: isWatermarked,
            status: "queued",
            storage_path: null,
            thumbnail_path: null,
          })
          .eq("id", alloc.clipId)
          .eq("job_id", job.id)
          .eq("user_id", user.id)
      )
    );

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
      .eq("id", job.id)
      .eq("user_id", user.id);

    return NextResponse.json(
      {
        ok: true,
        projectId,
        jobId: job.id,
        status: "exporting",
        progress: 10,
        clipsQueued: allocations.length,
        creditsReserved: breakdown.clipsTotal,
        reusedReservation: false,
        balance: {
          freeCredits: reserveRes.freeBalance,
          purchasedCredits: reserveRes.purchasedBalance,
          totalCredits: Number(
            (reserveRes.freeBalance + reserveRes.purchasedBalance).toFixed(2)
          ),
        },
        message: `Retry queued for ${allocations.length} clip${allocations.length === 1 ? "" : "s"}! Rendering has restarted.`,
      },
      { status: 202 }
    );
  }

  // ------------------------------------------------------------------
  // MODE 2: Preview Render Retry (clips discovered, previews failed)
  // ------------------------------------------------------------------
  if (clips.length > 0) {
    const { maxPreviewsPerJob } = getEnvPricingDefaults();
    const previewTargets = clips
      .filter((c) => c.preview_status !== "done")
      .slice(0, Math.max(1, maxPreviewsPerJob));

    if (previewTargets.length > 0) {
      await adminSupabase
        .from("clips")
        .update({ preview_status: "queued" })
        .in(
          "id",
          previewTargets.map((c) => c.id)
        )
        .eq("job_id", job.id)
        .eq("user_id", user.id);
    }

    await adminSupabase
      .from("jobs")
      .update({
        status: "rendering_previews",
        progress: 72,
        error_message: null,
      })
      .eq("id", job.id)
      .eq("user_id", user.id);

    return NextResponse.json(
      {
        ok: true,
        projectId,
        jobId: job.id,
        status: "rendering_previews",
        progress: 72,
        clipsQueued: previewTargets.length,
        creditsReserved: 0,
        balance,
        message: "Preview rendering restarted (0 extra credits charged).",
      },
      { status: 202 }
    );
  }

  // ------------------------------------------------------------------
  // MODE 3: Transcription Retry (failed before clips were generated)
  // ------------------------------------------------------------------
  await adminSupabase
    .from("jobs")
    .update({
      status: "transcribing",
      progress: 20,
      needs_whisper_transcription: true,
      error_message: null,
    })
    .eq("id", job.id)
    .eq("user_id", user.id);

  return NextResponse.json(
    {
      ok: true,
      projectId,
      jobId: job.id,
      status: "transcribing",
      progress: 20,
      clipsQueued: 0,
      creditsReserved: 0,
      balance,
      message: "Project processing restarted from transcription (0 extra credits charged).",
    },
    { status: 202 }
  );
}
