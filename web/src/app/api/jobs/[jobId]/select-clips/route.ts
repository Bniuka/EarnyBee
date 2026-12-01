import { NextResponse } from "next/server";
import { runClipSelectionForJob } from "@/lib/ai/run-clip-selection";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  try {
    const result = await runClipSelectionForJob(supabase, jobId, user.id);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Clip selection failed.";
    const status = message.includes("not found") ? 404 : 500;
    return NextResponse.json(
      { error: "CLIP_SELECTION_FAILED", message },
      { status }
    );
  }
}
