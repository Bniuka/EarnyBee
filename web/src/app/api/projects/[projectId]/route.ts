import { NextResponse } from "next/server";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/projects/[projectId]
 * Returns project metadata, latest job, and all clips with signed preview/download URLs
 * for the Project Detail Showpiece page (`/projects/[id]`).
 */
export async function GET(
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

  const { data: project, error: projErr } = await supabase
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

  const { data: latestJob } = await supabase
    .from("jobs")
    .select("*")
    .eq("project_id", projectId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: clips } = await supabase
    .from("clips")
    .select("*")
    .eq("project_id", projectId)
    .eq("user_id", user.id)
    .order("score", { ascending: false });

  const enrichedClips = await Promise.all(
    (clips ?? []).map(async (clip) => {
      let previewUrl: string | null = null;
      let downloadUrl: string | null = null;
      let thumbnailUrl: string | null = null;

      if (clip.preview_storage_path) {
        const { data } = await supabase.storage
          .from("clips")
          .createSignedUrl(clip.preview_storage_path, 3600);
        previewUrl = data?.signedUrl ?? null;
      }
      if (clip.storage_path) {
        const { data } = await supabase.storage
          .from("clips")
          .createSignedUrl(clip.storage_path, 3600);
        downloadUrl = data?.signedUrl ?? null;
      }
      if (clip.thumbnail_path) {
        const { data } = await supabase.storage
          .from("clips")
          .createSignedUrl(clip.thumbnail_path, 3600);
        thumbnailUrl = data?.signedUrl ?? null;
      }

      return {
        ...clip,
        preview_url: previewUrl,
        download_url: downloadUrl,
        signed_thumbnail_url: thumbnailUrl,
      };
    })
  );

  return NextResponse.json(
    {
      project,
      job: latestJob,
      clips: enrichedClips,
    },
    { status: 200 }
  );
}
