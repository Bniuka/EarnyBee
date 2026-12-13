import type { SupabaseClient } from "@supabase/supabase-js";
import { assignPreviewStatuses } from "@/lib/abuse/protection";
import {
  encodeCaptionStyleWithPosition,
  isMissingCaptionPositionColumnError,
  parseCaptionStyleAndPosition,
} from "@/lib/captions";
import {
  getEnvPricingDefaults,
  type ClipDurationSeconds,
  type MomentType,
} from "@/lib/pricing";
import {
  selectClips,
  type SelectedClip,
  type TranscriptSegmentInput,
} from "./clip-selector";

export interface RunJobClipSelectionResult {
  jobId: string;
  projectId: string;
  status: "rendering_previews" | "awaiting_selection" | "rendering";
  clipsRequested: number;
  clipsSaved: number;
  previewsQueued: number;
  shortfallMessage: string | null;
  clips: Array<SelectedClip & { id: string; preview_status: string }>;
  meta: {
    model: string;
    clipsRequested: number;
    pass1CandidateCount: number;
    pass2Retries: number;
    videoDurationSeconds: number;
  };
}

export interface RunClipSelectionOptions {
  /**
   * When true (Phase 6 default), caps preview rendering to MAX_PREVIEWS_PER_JOB and
   * transitions the job to 'rendering_previews' (when a source file exists) or
   * 'awaiting_selection' so the user selects clips before paying for export.
   */
  usePreviewWorkflow?: boolean;
  /**
   * Explicit override for Prioritize Best Moments (true = flexible, false = strict count & length).
   * Falls back to `jobs.prioritize_best_moments` (or true if column isn't migrated yet).
   */
  prioritizeBestMoments?: boolean;
}

/**
 * Orchestrates Phase 4 / Phase 6 Step 5-6 clip selection for a job:
 *  1. Updates job status -> 'analyzing' (progress 35)
 *  2. Loads project metadata & transcript segments (RLS-enforced)
 *  3. Runs two-pass Gemini selectClips() using job duration, count, and moment-type filter
 *  4. Saves selected clips into public.clips with preview cap (`MAX_PREVIEWS_PER_JOB`)
 *  5. Transitions job to 'rendering_previews' or 'awaiting_selection' (or legacy 'rendering')
 */
export async function runClipSelectionForJob(
  supabase: SupabaseClient,
  jobId: string,
  userId: string,
  options: RunClipSelectionOptions = {}
): Promise<RunJobClipSelectionResult> {
  const usePreviewWorkflow = options.usePreviewWorkflow ?? true;

  // 1. Load job owned by this user
  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .select("*")
    .eq("id", jobId)
    .eq("user_id", userId)
    .single();

  if (jobError || !job) {
    throw new Error(`Job not found or not accessible: ${jobError?.message ?? jobId}`);
  }

  // 2. Load parent project metadata
  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("*")
    .eq("id", job.project_id)
    .eq("user_id", userId)
    .single();

  if (projectError || !project) {
    throw new Error(
      `Parent project not found: ${projectError?.message ?? job.project_id}`
    );
  }

  // 3. Load latest transcript for the project
  const { data: transcript, error: transcriptError } = await supabase
    .from("transcripts")
    .select("id, segments")
    .eq("project_id", job.project_id)
    .order("created_at", { ascending: false })
    .limit(1)
    .single();

  if (
    transcriptError ||
    !transcript ||
    !Array.isArray(transcript.segments) ||
    transcript.segments.length === 0
  ) {
    throw new Error(
      "No transcript found for this project. Complete ingest or Whisper transcription before selecting clips."
    );
  }

  // 4. Transition job to 'analyzing'
  await supabase
    .from("jobs")
    .update({ status: "analyzing", progress: 45, error_message: null })
    .eq("id", job.id);

  try {
    const segments = transcript.segments as TranscriptSegmentInput[];
    const targetDuration = (
      job.clip_duration_seconds === 20 ||
      job.clip_duration_seconds === 40 ||
      job.clip_duration_seconds === 60
        ? job.clip_duration_seconds
        : 40
    ) as ClipDurationSeconds;
    const momentType = (job.moment_type ?? "all") as MomentType;
    const preferredLanguage =
      job.language && job.language !== "auto" ? job.language : project.language;

    const prioritizeBestMoments =
      options.prioritizeBestMoments ??
      ((job as { prioritize_best_moments?: boolean | null })
        .prioritize_best_moments ??
        true);

    const selection = await selectClips(segments, job.clips_requested, {
      durationSeconds: project.duration_seconds,
      videoTitle: project.title,
      language: preferredLanguage,
      targetDurationSeconds: targetDuration,
      momentType,
      prioritizeBestMoments,
    });

    if (selection.clips.length === 0) {
      throw new Error(
        "No qualifying standalone clips (20-60s) could be identified in this transcript."
      );
    }

    // Remove any prior clips from an earlier retry of the same job before inserting
    await supabase
      .from("clips")
      .delete()
      .eq("job_id", job.id)
      .eq("user_id", userId);

    const { maxPreviewsPerJob } = getEnvPricingDefaults();
    const clipsWithPreviewStatus = usePreviewWorkflow
      ? assignPreviewStatuses(selection.clips, maxPreviewsPerJob)
      : selection.clips.map((c) => ({ ...c, preview_status: "none" as const }));

    const { style: projectCaptionStyle, position: projectCaptionPosition } =
      parseCaptionStyleAndPosition(
        project.caption_style,
        (project as { caption_position?: string | null }).caption_position
      );

    const buildRowsToInsert = (includePositionColumn: boolean) =>
      clipsWithPreviewStatus.map((clip) => ({
        job_id: job.id,
        project_id: job.project_id,
        user_id: userId,
        start_time: clip.start_time,
        end_time: clip.end_time,
        score: clip.score,
        category: clip.category,
        hook_line: clip.hook_line,
        hook_title: clip.hook_title,
        moral_summary: clip.moral_summary,
        reason: clip.reason,
        virality_reasons: clip.virality_reasons,
        caption_style: includePositionColumn
          ? projectCaptionStyle
          : encodeCaptionStyleWithPosition(
              projectCaptionStyle,
              projectCaptionPosition
            ),
        ...(includePositionColumn
          ? { caption_position: projectCaptionPosition }
          : {}),
        clip_style: job.clip_style ?? "premium",
        resolution: job.resolution ?? "480p",
        preview_status: clip.preview_status,
        selected_for_export: !usePreviewWorkflow,
        status: "queued",
      }));

    let { data: insertedClips, error: insertError } = await supabase
      .from("clips")
      .insert(buildRowsToInsert(true))
      .select(
        "id, start_time, end_time, score, category, hook_line, hook_title, moral_summary, reason, virality_reasons, caption_style, preview_status"
      );

    if (isMissingCaptionPositionColumnError(insertError)) {
      const retryInsert = await supabase
        .from("clips")
        .insert(buildRowsToInsert(false))
        .select(
          "id, start_time, end_time, score, category, hook_line, hook_title, moral_summary, reason, virality_reasons, caption_style, preview_status"
        );
      insertedClips = retryInsert.data;
      insertError = retryInsert.error;
    }

    if (insertError || !insertedClips) {
      throw new Error(
        `Failed to save selected clips to database: ${insertError?.message ?? "unknown error"}`
      );
    }

    const previewsQueued = insertedClips.filter(
      (c) => c.preview_status === "queued"
    ).length;

    // 5. Transition job status
    const hasUploadedSourceFile = Boolean(project.storage_path);
    const nextStatus: "rendering_previews" | "awaiting_selection" | "rendering" =
      !usePreviewWorkflow
        ? "rendering"
        : hasUploadedSourceFile && previewsQueued > 0
          ? "rendering_previews"
          : "awaiting_selection";

    const nextProgress =
      nextStatus === "awaiting_selection"
        ? 100
        : nextStatus === "rendering_previews"
          ? 70
          : 60;

    await supabase
      .from("jobs")
      .update({
        status: nextStatus,
        progress: nextProgress,
        error_message: null,
      })
      .eq("id", job.id);

    const shortfallMessage =
      insertedClips.length < job.clips_requested
        ? `Found ${insertedClips.length} strong moments (you asked for ${job.clips_requested})`
        : null;

    return {
      jobId: job.id,
      projectId: job.project_id,
      status: nextStatus,
      clipsRequested: job.clips_requested,
      clipsSaved: insertedClips.length,
      previewsQueued,
      shortfallMessage,
      clips: insertedClips as Array<
        SelectedClip & { id: string; preview_status: string }
      >,
      meta: selection.meta,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Clip selection failed unexpectedly.";
    await supabase
      .from("jobs")
      .update({
        status: "failed",
        error_message: message,
      })
      .eq("id", job.id);
    throw err;
  }
}
