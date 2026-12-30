import { NextResponse } from "next/server";
import { z } from "zod";
import { checkJobCreationRateLimit } from "@/lib/abuse/protection";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import { qualifyCreditReferralOnProjectCreated } from "@/lib/affiliate/service";
import {
  CAPTION_POSITIONS,
  CAPTION_STYLE_IDS,
  DEFAULT_MUSIC_VOLUME,
  encodeCaptionStyleWithPosition,
  isMissingCaptionPositionColumnError,
  isMissingMusicVolumeColumnError,
} from "@/lib/captions";
import {
  ApifyActorError,
  ApifyBudgetExceededError,
  TwitchAccessError,
  YouTubeAccessError,
} from "@/lib/apify/errors";
import { fetchYoutubeTranscriptAndMetadata } from "@/lib/apify/transcript";
import { fetchTwitchTranscriptAndMetadata } from "@/lib/apify/twitch";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";
import { parseTwitchUrl } from "@/lib/twitch";
import { parseYoutubeUrl } from "@/lib/youtube";

export const maxDuration = 300;

const ingestRequestSchema = z.object({
  source_url: z.string().trim().min(1, "YouTube or Twitch URL is required."),
  clips_requested: z
    .union([z.literal(10), z.literal(20), z.literal(50)])
    .default(10),
  rights_confirmed: z.literal(true, {
    errorMap: () => ({
      message:
        'You must check "I own this content or have permission to use it" before submitting.',
    }),
  }),
  preferred_language: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2}$/, "preferred_language must be a 2-letter ISO 639-1 code.")
    .optional(),
  music_enabled: z.boolean().default(true),
  music_volume: z.number().int().min(0).max(100).default(DEFAULT_MUSIC_VOLUME),
  sfx_enabled: z.boolean().default(false),
  hook_banner_enabled: z.boolean().default(true),
  hook_voiceover_enabled: z.boolean().default(false),
  caption_style: z.enum(CAPTION_STYLE_IDS).default("default"),
  caption_position: z.enum(CAPTION_POSITIONS).default("bottom"),
});

export async function POST(request: Request) {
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

  // 1. Authenticate user (RLS-enforced)
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      {
        error: "UNAUTHORIZED",
        message: "You must be signed in to submit a video.",
      },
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

  const rl = checkJobCreationRateLimit(user.id);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: `You've reached the hourly job creation limit. Please retry in ${rl.retryAfterSeconds}s.`,
        retryAfterSeconds: rl.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds) },
      }
    );
  }

  // 2. Parse & validate request body
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsedBody = ingestRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    const firstIssue = parsedBody.error.issues[0];
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: firstIssue?.message ?? "Invalid request parameters.",
        issues: parsedBody.error.issues,
      },
      { status: 400 }
    );
  }

  const {
    source_url,
    clips_requested,
    rights_confirmed,
    preferred_language,
    music_enabled,
    music_volume,
    sfx_enabled,
    hook_banner_enabled,
    hook_voiceover_enabled,
    caption_style,
    caption_position,
  } = parsedBody.data;

  // 3. Validate YouTube or Twitch video URL strictly
  const parsedYoutube = parseYoutubeUrl(source_url);
  const parsedTwitch = parsedYoutube ? null : parseTwitchUrl(source_url);
  if (!parsedYoutube && !parsedTwitch) {
    return NextResponse.json(
      {
        error: "INVALID_SOURCE_URL",
        message:
          "Please provide a valid YouTube video URL (youtube.com/watch?v=..., youtu.be/...) or Twitch VOD/Clip URL (twitch.tv/videos/..., clips.twitch.tv/...).",
      },
      { status: 400 }
    );
  }

  // 4. Optional credit check on user's profile
  const { data: profile } = await supabase
    .from("profiles")
    .select("credits_minutes, plan")
    .eq("id", user.id)
    .single();

  if (profile && profile.credits_minutes <= 0) {
    return NextResponse.json(
      {
        error: "INSUFFICIENT_CREDITS",
        message: "You have 0 processing minutes remaining. Please upgrade your plan to continue.",
      },
      { status: 402 }
    );
  }

  // 5. Create project row (stores rights_confirmed = true)
  const baseIngestProject = {
    user_id: user.id,
    source_type: (parsedYoutube ? "youtube" : "twitch") as "youtube" | "twitch",
    source_url: parsedYoutube ? parsedYoutube.canonicalUrl : parsedTwitch!.canonicalUrl,
    video_id: parsedYoutube ? parsedYoutube.videoId : parsedTwitch!.videoId,
    rights_confirmed,
    language: preferred_language ?? "en",
    music_enabled,
    sfx_enabled,
    hook_banner_enabled,
    hook_voiceover_enabled,
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let project: any = null;
  let projectError: { message?: string | null; details?: string | null } | null = null;
  let includePosCol = true;
  let includeVolCol = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const encodedStyle =
      includePosCol && includeVolCol
        ? caption_style
        : encodeCaptionStyleWithPosition(
            caption_style,
            includePosCol ? "bottom" : caption_position,
            includeVolCol ? null : music_volume
          );
    const res = await supabase
      .from("projects")
      .insert({
        ...baseIngestProject,
        caption_style: encodedStyle,
        ...(includePosCol ? { caption_position } : {}),
        ...(includeVolCol ? { music_volume } : {}),
      })
      .select()
      .single();
    project = res.data;
    projectError = res.error;
    if (!projectError) break;
    if (includePosCol && isMissingCaptionPositionColumnError(projectError)) {
      includePosCol = false;
      continue;
    }
    if (includeVolCol && isMissingMusicVolumeColumnError(projectError)) {
      includeVolCol = false;
      continue;
    }
    break;
  }

  if (projectError || !project) {
    return NextResponse.json(
      {
        error: "PROJECT_CREATE_FAILED",
        message: "Failed to create project record.",
        detail: projectError?.message,
      },
      { status: 500 }
    );
  }

  // 6. Create job row with initial status = 'queued'
  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .insert({
      project_id: project.id,
      user_id: user.id,
      status: "queued",
      progress: 0,
      clips_requested,
      needs_whisper_transcription: false,
    })
    .select()
    .single();

  if (jobError || !job) {
    return NextResponse.json(
      {
        error: "JOB_CREATE_FAILED",
        message: "Project was created, but failed to queue processing job.",
        detail: jobError?.message,
      },
      { status: 500 }
    );
  }

  // 7. Transition job to 'fetching' and run Apify ingest (primary + fallback + spend guard)
  try {
    const adminSupabase = createServiceRoleSupabaseClient();
    void qualifyCreditReferralOnProjectCreated(adminSupabase, {
      userId: user.id,
      emailVerified: Boolean(user.email_confirmed_at),
    });
  } catch {
    // Non-fatal
  }

  await supabase
    .from("jobs")
    .update({ status: "fetching", progress: 10 })
    .eq("id", job.id);

  try {
    const ingestResult = parsedYoutube
      ? await fetchYoutubeTranscriptAndMetadata(parsedYoutube.canonicalUrl, {
          preferredLanguage: preferred_language,
        })
      : await fetchTwitchTranscriptAndMetadata(parsedTwitch!.canonicalUrl, {
          preferredLanguage: preferred_language,
        });

    // Update project with fetched YouTube metadata
    const { data: updatedProject } = await supabase
      .from("projects")
      .update({
        title: ingestResult.title,
        duration_seconds: ingestResult.duration,
        thumbnail_url: ingestResult.thumbnail,
        channel_name: ingestResult.channel,
        language: ingestResult.language ?? preferred_language ?? "en",
      })
      .eq("id", project.id)
      .select()
      .single();

    if (ingestResult.hasTranscript && ingestResult.segments.length > 0) {
      // Save normalized sentence-level transcript segments to transcripts table
      const { data: transcriptRow, error: transcriptError } = await supabase
        .from("transcripts")
        .insert({
          project_id: project.id,
          segments: ingestResult.segments,
        })
        .select("id, created_at")
        .single();

      if (transcriptError) {
        throw new Error(`Failed to save transcript: ${transcriptError.message}`);
      }

      // Transcript ready -> advance job to 'analyzing' (ready for Gemini clip selection)
      const { data: updatedJob } = await supabase
        .from("jobs")
        .update({
          status: "analyzing",
          progress: 30,
          needs_whisper_transcription: false,
          apify_actor_used: ingestResult.actorUsed,
        })
        .eq("id", job.id)
        .select()
        .single();

      return NextResponse.json(
        {
          project: updatedProject ?? project,
          job: updatedJob ?? job,
          transcript: {
            id: transcriptRow.id,
            segmentCount: ingestResult.segments.length,
            language: ingestResult.language,
          },
          needsWhisperTranscription: false,
          actorUsed: ingestResult.actorUsed,
        },
        { status: 201 }
      );
    }

    // No YouTube captions available -> hand off job to Python worker (Whisper/Groq)
    const { data: whisperJob } = await supabase
      .from("jobs")
      .update({
        status: "transcribing",
        progress: 20,
        needs_whisper_transcription: true,
        apify_actor_used: ingestResult.actorUsed,
      })
      .eq("id", job.id)
      .select()
      .single();

    return NextResponse.json(
      {
        project: updatedProject ?? project,
        job: whisperJob ?? job,
        transcript: null,
        needsWhisperTranscription: true,
        actorUsed: ingestResult.actorUsed,
        message:
          "No YouTube captions were found for this video. Job has been queued for AI transcription (Whisper/Groq) with word-level timestamps.",
      },
      { status: 201 }
    );
  } catch (err) {
    let statusCode = 500;
    let errorCode = "INGEST_FAILED";
    let userMessage =
      "We couldn't fetch metadata or captions for this video right now. Please try again.";

    if (err instanceof YouTubeAccessError || err instanceof TwitchAccessError) {
      statusCode = err.statusCode;
      errorCode = err.code;
      userMessage = err.userMessage;
    } else if (err instanceof ApifyBudgetExceededError) {
      statusCode = err.statusCode;
      errorCode = err.code;
      userMessage = err.userMessage;
    } else if (err instanceof ApifyActorError) {
      statusCode = err.statusCode;
      errorCode = err.code;
      userMessage = parsedTwitch
        ? "Our Twitch transcript provider encountered a temporary issue. Please try again in a moment."
        : "Our YouTube transcript provider encountered a temporary issue. Please try again in a moment.";
    }

    await supabase
      .from("jobs")
      .update({
        status: "failed",
        error_message: userMessage,
      })
      .eq("id", job.id);

    return NextResponse.json(
      {
        error: errorCode,
        message: userMessage,
        projectId: project.id,
        jobId: job.id,
      },
      { status: statusCode }
    );
  }
}
