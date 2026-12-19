import { NextResponse } from "next/server";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

/**
 * GET /api/projects
 * Returns the authenticated user's projects with latest job status, clip counts,
 * and studio dashboard stats (total clips created & total minutes processed).
 */
export async function GET(request: Request) {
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

  let projectsRes = await supabase
    .from("projects")
    .select(
      "id, title, source_type, source_url, thumbnail_url, channel_name, duration_seconds, language, project_mode, created_at"
    )
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(40);

  if (projectsRes.error) {
    projectsRes = (await supabase
      .from("projects")
      .select(
        "id, title, source_type, source_url, thumbnail_url, channel_name, duration_seconds, language, created_at"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(40)) as typeof projectsRes;
  }

  const [{ data: jobs }, { data: clips }] = await Promise.all([
    supabase
      .from("jobs")
      .select(
        "id, project_id, status, progress, clips_requested, clip_style, resolution, error_message, created_at"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("clips")
      .select("id, project_id, status")
      .eq("user_id", user.id),
  ]);

  const projects = projectsRes.data;
  const projErr = projectsRes.error;

  if (projErr) {
    return NextResponse.json(
      { error: "FETCH_FAILED", message: projErr.message },
      { status: 500 }
    );
  }

  const latestJobByProject = new Map<string, NonNullable<typeof jobs>[number]>();
  for (const job of jobs ?? []) {
    if (!latestJobByProject.has(job.project_id)) {
      latestJobByProject.set(job.project_id, job);
    }
  }

  const clipCountByProject = new Map<string, number>();
  for (const clip of clips ?? []) {
    clipCountByProject.set(
      clip.project_id,
      (clipCountByProject.get(clip.project_id) ?? 0) + 1
    );
  }

  const enriched = (projects ?? []).map((p) => {
    const latestJob = latestJobByProject.get(p.id) ?? null;
    return {
      ...p,
      latestJob,
      clipsCount: clipCountByProject.get(p.id) ?? 0,
    };
  });

  const totalClipsMade = (clips ?? []).length;
  const totalMinutesProcessed = Math.round(
    (projects ?? []).reduce(
      (sum, p) => sum + Number(p.duration_seconds ?? 0),
      0
    ) / 60
  );

  return NextResponse.json(
    {
      projects: enriched,
      stats: {
        totalProjects: enriched.length,
        totalClipsMade,
        totalMinutesProcessed,
      },
    },
    { status: 200 }
  );
}
