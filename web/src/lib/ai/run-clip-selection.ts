import type { SupabaseClient } from "@supabase/supabase-js";
import {
  selectClips,
  type SelectedClip,
  type TranscriptSegmentInput,
} from "./clip-selector";

export interface RunJobClipSelectionResult {
  jobId: string;
  projectId: string;
  status: "rendering";
  clipsSaved: number;
  clips: Array<SelectedClip & { id: string }>;
  meta: {
    model: string;
    clipsRequested: number;
    pass1CandidateCount: number;
    pass2Retries: number;
    videoDurationSeconds: number;
  };
}

/**
 * Orchestrates Phase 4 clip selection for a job:
 *  1. Updates job status -> 'analyzing' (progress 35)
 *  2. Loads project metadata & transcript segments (RLS-enforced)
 *  3. Runs two-pass Gemini selectClips()
 *  4. Saves selected clips into public.clips (with category, moral_summary, hook_line, virality_reasons)
 *  5. Updates job status -> 'rendering' (progress 60)
 */
export async function runClipSelectionForJob(
  supabase: SupabaseClient,
  jobId: string,
  userId: string
): Promise<RunJobClipSelectionResult> {
  // 1. Load job owned by this user
  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .select("id, project_id, user_id, clips_requested, status")
    .eq("id", jobId)
    .eq("user_id", userId)
    .single();

  if (jobError || !job) {
    throw new Error(`Job not found or not accessible: ${jobError?.message ?? jobId}`);
  }

  // 2. Load parent project metadata
  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("id, title, duration_seconds, language")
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

  if (transcriptError || !transcript || !Array.isArray(transcript.segments) || transcript.segments.length === 0) {
    throw new Error(
      "No transcript found for this project. Complete ingest or Whisper transcription before selecting clips."
    );
  }

  // 4. Transition job to 'analyzing'
  await supabase
    .from("jobs")
    .update({ status: "analyzing", progress: 35, error_message: null })
    .eq("id", job.id);

  try {
    const segments = transcript.segments as TranscriptSegmentInput[];
    const selection = await selectClips(segments, job.clips_requested, {
      durationSeconds: project.duration_seconds,
      videoTitle: project.title,
      language: project.language,
    });

    if (selection.clips.length === 0) {
      throw new Error(
        "No qualifying standalone clips (20-60s) could be identified in this transcript."
      );
    }

    // Remove any prior clips from an earlier retry of the same job before inserting
    await supabase.from("clips").delete().eq("job_id", job.id).eq("user_id", userId);

    const rowsToInsert = selection.clips.map((clip) => ({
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
      caption_style: "default",
      status: "queued",
    }));

    const { data: insertedClips, error: insertError } = await supabase
      .from("clips")
      .insert(rowsToInsert)
      .select(
        "id, start_time, end_time, score, category, hook_line, hook_title, moral_summary, reason, virality_reasons"
      );

    if (insertError || !insertedClips) {
      throw new Error(
        `Failed to save selected clips to database: ${insertError?.message ?? "unknown error"}`
      );
    }

    // 5. Transition job to 'rendering' (ready for Python FFmpeg worker)
    await supabase
      .from("jobs")
      .update({
        status: "rendering",
        progress: 60,
        error_message: null,
      })
      .eq("id", job.id);

    return {
      jobId: job.id,
      projectId: job.project_id,
      status: "rendering",
      clipsSaved: insertedClips.length,
      clips: insertedClips as Array<SelectedClip & { id: string }>,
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
