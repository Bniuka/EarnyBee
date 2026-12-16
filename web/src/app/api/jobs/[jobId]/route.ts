import { NextResponse } from "next/server";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import { signClipMediaUrl } from "@/lib/storage/media-url";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/jobs/[jobId]
 * Returns full job progress, parent project metadata, discovered clips (with
 * category, score, hook_title, moral_summary, preview/export status, signed URLs),
 * and any partial-moment shortfall message (e.g. "Found 14 strong moments (you asked for 20)").
 */
export async function GET(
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

  const { data: job, error: jobErr } = await supabase
    .from("jobs")
    .select("*")
    .eq("id", jobId)
    .eq("user_id", user.id)
    .single();

  if (jobErr || !job) {
    return NextResponse.json(
      { error: "JOB_NOT_FOUND", message: "Job not found." },
      { status: 404 }
    );
  }

  // Only fetch heavy transcript JSON when explicitly requested or when job reached
  // interactive selection/completion (avoids burning MBs of Supabase DB egress on 3.5s polls)
  const url = new URL(request.url);
  const includeTranscript =
    url.searchParams.get("includeTranscript") === "1" ||
    job.status === "awaiting_selection" ||
    job.status === "done";

  const [{ data: project }, { data: clips }, transcriptRes] =
    await Promise.all([
      supabase
        .from("projects")
        .select("*")
        .eq("id", job.project_id)
        .eq("user_id", user.id)
        .single(),
      supabase
        .from("clips")
        .select("*")
        .eq("job_id", jobId)
        .eq("user_id", user.id)
        .order("score", { ascending: false }),
      includeTranscript
        ? supabase
            .from("transcripts")
            .select("segments")
            .eq("project_id", job.project_id)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

  const latestTranscript = transcriptRes.data;
  const clipList = clips ?? [];

  // Attach short-lived signed URLs for preview & exported videos/thumbnails (R2 $0 egress or legacy Supabase)
  const enrichedClips = await Promise.all(
    clipList.map(async (clip) => {
      const [previewUrl, downloadUrl, thumbnailUrl] = await Promise.all([
        signClipMediaUrl(supabase, clip.preview_storage_path, {
          expiresInSeconds: 3600,
        }),
        signClipMediaUrl(supabase, clip.storage_path, {
          expiresInSeconds: 3600,
          downloadFilename: getClipDownloadFilename(clip.hook_title),
        }),
        signClipMediaUrl(supabase, clip.thumbnail_path, {
          expiresInSeconds: 3600,
        }),
      ]);

      return {
        ...clip,
        preview_url: previewUrl,
        download_url: downloadUrl,
        signed_thumbnail_url: thumbnailUrl,
      };
    })
  );

  const shortfallMessage =
    clipList.length > 0 && clipList.length < job.clips_requested
      ? `Found ${clipList.length} strong moments (you asked for ${job.clips_requested})`
      : null;

  return NextResponse.json(
    {
      job,
      project,
      clips: enrichedClips,
      transcriptSegments: Array.isArray(latestTranscript?.segments)
        ? latestTranscript.segments
        : [],
      clipsFound: clipList.length,
      clipsRequested: job.clips_requested,
      shortfallMessage,
    },
    { status: 200 }
  );
}
