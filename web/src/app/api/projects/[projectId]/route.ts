import { NextResponse } from "next/server";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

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

  const [{ data: latestJob }, { data: clips }, { data: latestTranscript }] =
    await Promise.all([
      supabase
        .from("jobs")
        .select("*")
        .eq("project_id", projectId)
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from("clips")
        .select("*")
        .eq("project_id", projectId)
        .eq("user_id", user.id)
        .order("score", { ascending: false }),
      supabase
        .from("transcripts")
        .select("segments")
        .eq("project_id", projectId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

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
          .createSignedUrl(clip.storage_path, 3600, {
            download: getClipDownloadFilename(clip.hook_title),
          });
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
      transcriptSegments: Array.isArray(latestTranscript?.segments)
        ? latestTranscript.segments
        : [],
    },
    { status: 200 }
  );
}

/**
 * DELETE /api/projects/[projectId]
 * Permanently deletes a project owned by the signed-in user:
 *  1. Removes uploaded source video from the `sources` Storage bucket (if any)
 *  2. Removes all rendered clips, previews, and thumbnails from the `clips` Storage bucket
 *  3. Deletes the `projects` row (cascading to `jobs`, `clips`, `transcripts`, etc.)
 */
export async function DELETE(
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

  // Verify ownership first
  const { data: project, error: projErr } = await adminSupabase
    .from("projects")
    .select("id, user_id, storage_path")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .single();

  if (projErr || !project) {
    return NextResponse.json(
      { error: "PROJECT_NOT_FOUND", message: "Project not found." },
      { status: 404 }
    );
  }

  // Collect all Storage paths from clips + directory listings
  const { data: clips } = await adminSupabase
    .from("clips")
    .select("storage_path, preview_storage_path, thumbnail_path")
    .eq("project_id", projectId)
    .eq("user_id", user.id);

  const clipBucketPaths = new Set<string>();
  for (const c of clips ?? []) {
    if (c.storage_path) clipBucketPaths.add(String(c.storage_path));
    if (c.preview_storage_path) clipBucketPaths.add(String(c.preview_storage_path));
    if (c.thumbnail_path) clipBucketPaths.add(String(c.thumbnail_path));
  }

  // Also list project folders inside `clips` bucket to catch any leftover files
  const folderPrefix = `${user.id}/${projectId}`;
  for (const prefix of [folderPrefix, `${folderPrefix}/previews`]) {
    try {
      const { data: listed } = await adminSupabase.storage
        .from("clips")
        .list(prefix, { limit: 500 });
      for (const item of listed ?? []) {
        if (item.name && item.id) {
          clipBucketPaths.add(`${prefix}/${item.name}`);
        }
      }
    } catch {
      // Non-fatal: continue with known paths
    }
  }

  let storageFilesRemoved = 0;

  if (clipBucketPaths.size > 0) {
    const paths = Array.from(clipBucketPaths);
    // Remove in batches of 100
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const { data: removed } = await adminSupabase.storage
        .from("clips")
        .remove(batch);
      storageFilesRemoved += removed?.length ?? batch.length;
    }
  }

  if (project.storage_path) {
    const { data: removedSrc } = await adminSupabase.storage
      .from("sources")
      .remove([String(project.storage_path)]);
    storageFilesRemoved += removedSrc?.length ?? 1;
  }

  // Delete project row (ON DELETE CASCADE clears jobs, clips, transcripts)
  const { error: deleteErr } = await adminSupabase
    .from("projects")
    .delete()
    .eq("id", projectId)
    .eq("user_id", user.id);

  if (deleteErr) {
    return NextResponse.json(
      {
        error: "DELETE_FAILED",
        message: deleteErr.message || "Could not delete project.",
      },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      deletedProjectId: projectId,
      storageFilesRemoved,
    },
    { status: 200 }
  );
}
