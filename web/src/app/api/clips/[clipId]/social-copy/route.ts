import { NextResponse } from "next/server";
import { z } from "zod";
import { generateSocialCopyForClip } from "@/lib/social/copy-generator";
import { SOCIAL_PLATFORMS } from "@/lib/social/types";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const copyRequestSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  skip_live_apify: z.boolean().optional(),
});

interface RawTranscriptSegment {
  text?: string;
  start?: number;
  end?: number;
}

/**
 * POST /api/clips/[clipId]/social-copy
 * Generates a platform-tailored AI title and 25 real, working hashtags for a clip,
 * automatically detecting YouTube people, celebrities, podcast hosts/guests, and company names,
 * enriched with Apify live Instagram/TikTok hashtag research.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ clipId: string }> }
) {
  const { clipId } = await context.params;
  if (!UUID_REGEX.test(clipId)) {
    return NextResponse.json(
      { error: "INVALID_CLIP_ID", message: "clipId must be a valid UUID." },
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
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = copyRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: "platform must be 'instagram', 'youtube', or 'tiktok'.",
      },
      { status: 400 }
    );
  }

  // 1. Load clip owned by this user
  const { data: clip, error: clipErr } = await supabase
    .from("clips")
    .select("*")
    .eq("id", clipId)
    .eq("user_id", user.id)
    .single();

  if (clipErr || !clip) {
    return NextResponse.json(
      { error: "CLIP_NOT_FOUND", message: "Clip not found." },
      { status: 404 }
    );
  }

  // 2. Load parent project metadata (YouTube title, source_url, channel_name, language)
  const { data: project } = await supabase
    .from("projects")
    .select("*")
    .eq("id", clip.project_id)
    .eq("user_id", user.id)
    .maybeSingle();

  // 3. Load transcript segments to extract both the clip dialogue AND intro context (guest/host names)
  const { data: transcriptRow } = await supabase
    .from("transcripts")
    .select("segments")
    .eq("project_id", clip.project_id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const segments: RawTranscriptSegment[] = Array.isArray(transcriptRow?.segments)
    ? (transcriptRow.segments as RawTranscriptSegment[])
    : [];

  const startSec = Number(clip.start_time ?? 0);
  const endSec = Number(clip.end_time ?? 0);

  const clipTranscript = segments
    .filter((s) => {
      const sStart = Number(s.start ?? 0);
      const sEnd = Number(s.end ?? sStart);
      return sEnd >= startSec - 1 && sStart <= endSec + 1;
    })
    .map((s) => String(s.text ?? "").trim())
    .filter(Boolean)
    .join(" ");

  const introTranscript = segments
    .filter((s) => Number(s.start ?? 0) <= 95)
    .map((s) => String(s.text ?? "").trim())
    .filter(Boolean)
    .join(" ");

  // Use service role client for shared Apify hashtag cache table if configured
  let cacheClient = supabase;
  try {
    cacheClient = createServiceRoleSupabaseClient();
  } catch {
    cacheClient = supabase;
  }

  try {
    const copy = await generateSocialCopyForClip({
      platform: parsed.data.platform,
      clipTitle: clip.hook_title ?? null,
      clipHookLine: clip.hook_line ?? null,
      clipMoralSummary: clip.moral_summary ?? null,
      clipCategory: clip.category ?? null,
      clipTranscript,
      introTranscript,
      sourceType: project?.source_type ?? null,
      sourceUrl: project?.source_url ?? null,
      sourceTitle: project?.title ?? null,
      sourceChannelName:
        (project as { channel_name?: string | null } | null)?.channel_name ??
        null,
      language: project?.language ?? "en",
      supabase: cacheClient,
      skipLiveApify: parsed.data.skip_live_apify,
    });

    return NextResponse.json(copy, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: "SOCIAL_COPY_FAILED",
        message:
          err instanceof Error
            ? err.message
            : "Could not generate social title and hashtags.",
      },
      { status: 500 }
    );
  }
}
