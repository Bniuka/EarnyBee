import { NextResponse } from "next/server";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import { signClipMediaUrl } from "@/lib/storage/media-url";
import {
  deleteProjectFilesFromR2,
  isR2StoragePath,
} from "@/lib/storage/r2";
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

  // Verify ownership first (gracefully handle pre-migration DBs without source_videos column)
  type OwnedProjectRecord = {
    id: string;
    user_id: string;
    storage_path: string | null;
    source_videos?: Array<{ storage_path?: string }> | null;
  };
  let project: OwnedProjectRecord | null = null;

  const fullProjRes = await adminSupabase
    .from("projects")
    .select("id, user_id, storage_path, source_videos")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .single();

  if (!fullProjRes.error && fullProjRes.data) {
    project = fullProjRes.data as unknown as OwnedProjectRecord;
  } else {
    const basicProjRes = await adminSupabase
      .from("projects")
      .select("id, user_id, storage_path")
      .eq("id", projectId)
      .eq("user_id", user.id)
      .single();
    if (!basicProjRes.error && basicProjRes.data) {
      project = basicProjRes.data as unknown as OwnedProjectRecord;
    }
  }

  if (!project) {
    return NextResponse.json(
      { error: "PROJECT_NOT_FOUND", message: "Project not found." },
      { status: 404 }
    );
  }

  // 1. Immediately mark any in-flight worker jobs as cancelled so active rendering aborts ASAP
  try {
    await adminSupabase
      .from("jobs")
      .update({
        status: "failed",
        error_message: "Project deleted by user",
      })
      .eq("project_id", projectId)
      .eq("user_id", user.id)
      .in("status", [
        "queued",
        "fetching",
        "transcribing",
        "analyzing",
        "rendering_previews",
        "exporting",
        "rendering",
      ]);
  } catch {
    // Non-fatal: row deletion cascade below will also remove jobs
  }

  // 1b. Refund any still-open reserved credits if the user deleted a project mid-export
  try {
    const { data: openReservations } = await adminSupabase
      .from("credit_reservations")
      .select("id")
      .eq("project_id", projectId)
      .eq("user_id", user.id)
      .eq("status", "reserved");

    for (const resv of openReservations ?? []) {
      await adminSupabase.rpc("refund_credits", {
        p_reservation_id: resv.id,
        p_idempotency_key: `project_delete_refund:${projectId}:${resv.id}`,
        p_amount: null,
        p_clip_id: null,
        p_note: "Automatic refund: project deleted before export completed",
      });
    }
  } catch {
    // Non-fatal: continue deleting storage and project
  }

  // 2. Collect ALL storage paths from project + clips (both R2 and legacy Supabase)
  const { data: clips } = await adminSupabase
    .from("clips")
    .select("storage_path, preview_storage_path, thumbnail_path")
    .eq("project_id", projectId)
    .eq("user_id", user.id);

  const supabaseClipBucketPaths = new Set<string>();
  const supabaseSourceBucketPaths = new Set<string>();
  const r2ExtraPaths: string[] = [];

  if (project.storage_path) {
    const srcPath = String(project.storage_path);
    if (isR2StoragePath(srcPath)) {
      r2ExtraPaths.push(srcPath);
    } else {
      supabaseSourceBucketPaths.add(srcPath);
    }
  }

  if (Array.isArray(project.source_videos)) {
    for (const item of project.source_videos) {
      if (!item || typeof item.storage_path !== "string" || !item.storage_path) continue;
      const srcPath = String(item.storage_path);
      if (isR2StoragePath(srcPath)) {
        r2ExtraPaths.push(srcPath);
      } else {
        supabaseSourceBucketPaths.add(srcPath);
      }
    }
  }

  for (const c of clips ?? []) {
    for (const raw of [c.storage_path, c.preview_storage_path, c.thumbnail_path]) {
      if (!raw) continue;
      const p = String(raw);
      if (isR2StoragePath(p)) {
        r2ExtraPaths.push(p);
      } else {
        supabaseClipBucketPaths.add(p);
      }
    }
  }

  // Also list legacy Supabase Storage folders to catch any orphaned files
  const folderPrefix = `${user.id}/${projectId}`;
  for (const prefix of [folderPrefix, `${folderPrefix}/previews`]) {
    try {
      const { data: listed } = await adminSupabase.storage
        .from("clips")
        .list(prefix, { limit: 500 });
      for (const item of listed ?? []) {
        if (item.name && item.id) {
          supabaseClipBucketPaths.add(`${prefix}/${item.name}`);
        }
      }
    } catch {
      // Non-fatal: continue with known paths
    }
  }

  try {
    const { data: listedSources } = await adminSupabase.storage
      .from("sources")
      .list(folderPrefix, { limit: 200 });
    for (const item of listedSources ?? []) {
      if (item.name && item.id) {
        supabaseSourceBucketPaths.add(`${folderPrefix}/${item.name}`);
      }
    }
  } catch {
    // Non-fatal
  }

  let storageFilesRemoved = 0;

  // 3. Delete ALL project files from Cloudflare R2 (recursive prefix sweep + explicit keys)
  try {
    storageFilesRemoved += await deleteProjectFilesFromR2({
      userId: user.id,
      projectId,
      extraPaths: r2ExtraPaths,
    });
  } catch {
    // Non-fatal: still remove Supabase storage & DB rows
  }

  // 4. Delete ALL legacy project files from Supabase Storage (`clips` + `sources`)
  if (supabaseClipBucketPaths.size > 0) {
    const paths = Array.from(supabaseClipBucketPaths);
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const { data: removed } = await adminSupabase.storage
        .from("clips")
        .remove(batch);
      storageFilesRemoved += removed?.length ?? batch.length;
    }
  }

  if (supabaseSourceBucketPaths.size > 0) {
    const srcPaths = Array.from(supabaseSourceBucketPaths);
    for (let i = 0; i < srcPaths.length; i += 100) {
      const batch = srcPaths.slice(i, i + 100);
      const { data: removedSrc } = await adminSupabase.storage
        .from("sources")
        .remove(batch);
      storageFilesRemoved += removedSrc?.length ?? batch.length;
    }
  }

  // 5. Delete project row (ON DELETE CASCADE clears jobs, clips, transcripts, social drafts)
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
