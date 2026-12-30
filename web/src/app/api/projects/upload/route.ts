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
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_NORMAL_UPLOAD_DURATION_SECONDS,
  copyGoogleDriveVideoToSourcesBucket,
  fetchGoogleDriveVideoMetadata,
  parseGoogleDriveFileId,
} from "@/lib/google-drive";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const commonFields = {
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
    .regex(
      /^(auto|[a-zA-Z]{2})$/i,
      'preferred_language must be "auto" or a 2-letter ISO 639-1 code.'
    )
    .optional(),
  music_enabled: z.boolean().default(true),
  music_volume: z.number().int().min(0).max(100).default(DEFAULT_MUSIC_VOLUME),
  sfx_enabled: z.boolean().default(false),
  hook_banner_enabled: z.boolean().default(true),
  hook_voiceover_enabled: z.boolean().default(false),
  caption_style: z.enum(CAPTION_STYLE_IDS).default("default"),
  caption_position: z.enum(CAPTION_POSITIONS).default("bottom"),
  create_job: z.boolean().default(true),
};

const uploadRequestSchema = z.discriminatedUnion("source_type", [
  // Option A: Normal direct video upload (strictly capped at 10 minutes = 600s)
  z.object({
    source_type: z.literal("upload"),
    storage_path: z.string().trim().min(1, "Uploaded storage_path is required."),
    title: z.string().trim().min(1).max(200),
    mime_type: z.enum(ALLOWED_VIDEO_MIME_TYPES, {
      errorMap: () => ({
        message:
          "Only MP4, MOV, WebM, and MKV video files are supported for direct uploads.",
      }),
    }),
    duration_seconds: z
      .number()
      .positive("Video duration must be positive.")
      .max(
        MAX_NORMAL_UPLOAD_DURATION_SECONDS,
        "Normal video uploads are limited to 10 minutes maximum. For longer videos, please use a YouTube link or pick from Google Drive."
      ),
    ...commonFields,
  }),
  // Option B: Google Drive Picker video (no 10-min upload cap; supports long videos)
  z.object({
    source_type: z.literal("google_drive"),
    google_drive_file_id: z.string().trim().min(1, "Google Drive file ID is required."),
    google_drive_access_token: z
      .string()
      .trim()
      .min(1, "Google Drive OAuth access token from Picker is required."),
    title: z.string().trim().max(200).optional(),
    ...commonFields,
  }),
]);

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
      { error: "UNAUTHORIZED", message: "You must be signed in to submit a video." },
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

  // 2. Parse & validate payload
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = uploadRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isDurationLimit = firstIssue?.path.includes("duration_seconds");
    return NextResponse.json(
      {
        error: isDurationLimit ? "UPLOAD_DURATION_EXCEEDED" : "VALIDATION_ERROR",
        message: firstIssue?.message ?? "Invalid upload request.",
        issues: parsed.error.issues,
      },
      { status: isDurationLimit ? 422 : 400 }
    );
  }

  const body = parsed.data;

  // 3. Check legacy user credits only when creating a job directly here
  //    (when `create_job: false`, `/api/projects/analyze` enforces the credit ledger).
  if (body.create_job) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("credits_minutes")
      .eq("id", user.id)
      .single();

    if (profile && profile.credits_minutes <= 0) {
      return NextResponse.json(
        {
          error: "INSUFFICIENT_CREDITS",
          message:
            "You have 0 processing minutes remaining. Please upgrade your plan to continue.",
        },
        { status: 402 }
      );
    }
  }

  const normalizedLanguage =
    body.preferred_language && body.preferred_language.toLowerCase() !== "auto"
      ? body.preferred_language.toLowerCase()
      : "en";

  // ==========================================================================
  // CASE 1: NORMAL DIRECT VIDEO UPLOAD (<= 10 minutes max)
  // ==========================================================================
  if (body.source_type === "upload") {
    // Enforce that storage_path lives inside the authenticated user's private folder (R2 or Supabase)
    const isValidUserPath =
      body.storage_path.startsWith(`${user.id}/`) ||
      body.storage_path.startsWith(`r2:sources/${user.id}/`);
    if (!isValidUserPath || body.storage_path.includes("..")) {
      return NextResponse.json(
        {
          error: "INVALID_STORAGE_PATH",
          message: "Uploaded file path must be inside your private user folder.",
        },
        { status: 403 }
      );
    }

    const baseUploadProject = {
      user_id: user.id,
      source_type: "upload" as const,
      storage_path: body.storage_path,
      title: body.title,
      duration_seconds: Math.round(body.duration_seconds),
      language: normalizedLanguage,
      rights_confirmed: body.rights_confirmed,
      music_enabled: body.music_enabled,
      sfx_enabled: body.sfx_enabled,
      hook_banner_enabled: body.hook_banner_enabled,
      hook_voiceover_enabled: body.hook_voiceover_enabled,
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let project: any = null;
    let projectError: { message?: string | null; details?: string | null } | null = null;
    let includePosCol = true;
    let includeVolCol = true;
    for (let attempt = 0; attempt < 3; attempt++) {
      const encodedStyle =
        includePosCol && includeVolCol
          ? body.caption_style
          : encodeCaptionStyleWithPosition(
              body.caption_style,
              includePosCol ? "bottom" : body.caption_position,
              includeVolCol ? null : body.music_volume
            );
      const res = await supabase
        .from("projects")
        .insert({
          ...baseUploadProject,
          caption_style: encodedStyle,
          ...(includePosCol ? { caption_position: body.caption_position } : {}),
          ...(includeVolCol ? { music_volume: body.music_volume } : {}),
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
          message: "Failed to create upload project.",
          detail: projectError?.message,
        },
        { status: 500 }
      );
    }

    // Optionally queue directly for Python worker Groq/Whisper word-level transcription
    // (skipped when `/api/projects/analyze` will create the authoritative job immediately after)
    let job: Record<string, unknown> | null = null;
    if (body.create_job) {
      const { data: createdJob, error: jobError } = await supabase
        .from("jobs")
        .insert({
          project_id: project.id,
          user_id: user.id,
          status: "transcribing",
          progress: 15,
          clips_requested: body.clips_requested,
          needs_whisper_transcription: true,
        })
        .select()
        .single();

      if (jobError || !createdJob) {
        return NextResponse.json(
          {
            error: "JOB_CREATE_FAILED",
            message: "Project created, but failed to queue transcription job.",
            detail: jobError?.message,
          },
          { status: 500 }
        );
      }
      job = createdJob;
    }

    try {
      const adminSupabase = createServiceRoleSupabaseClient();
      void qualifyCreditReferralOnProjectCreated(adminSupabase, {
        userId: user.id,
        emailVerified: Boolean(user.email_confirmed_at),
      });
    } catch {
      // Non-fatal
    }

    return NextResponse.json(
      {
        project,
        projectId: project.id,
        job,
        needsWhisperTranscription: true,
        message: body.create_job
          ? "Video uploaded and queued for AI transcription & clipping."
          : "Video uploaded and ready for AI analysis.",
      },
      { status: 201 }
    );
  }

  // ==========================================================================
  // CASE 2: GOOGLE DRIVE PICKER VIDEO
  // ==========================================================================
  const fileId = parseGoogleDriveFileId(body.google_drive_file_id);
  if (!fileId) {
    return NextResponse.json(
      {
        error: "INVALID_GOOGLE_DRIVE_FILE",
        message: "Please select a valid video file from Google Drive.",
      },
      { status: 400 }
    );
  }

  let driveMeta;
  try {
    driveMeta = await fetchGoogleDriveVideoMetadata(
      fileId,
      body.google_drive_access_token
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "GOOGLE_DRIVE_ERROR",
        message:
          err instanceof Error
            ? err.message
            : "Could not access the selected Google Drive video.",
      },
      { status: 422 }
    );
  }

  // Create project row first so we have project.id for storage path
  const baseDriveProject = {
    user_id: user.id,
    source_type: "google_drive" as const,
    google_drive_file_id: driveMeta.fileId,
    source_url: `https://drive.google.com/file/d/${driveMeta.fileId}/view`,
    title: body.title || driveMeta.name,
    duration_seconds: driveMeta.durationSeconds,
    language: normalizedLanguage,
    rights_confirmed: body.rights_confirmed,
    music_enabled: body.music_enabled,
    sfx_enabled: body.sfx_enabled,
    hook_banner_enabled: body.hook_banner_enabled,
    hook_voiceover_enabled: body.hook_voiceover_enabled,
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let project: any = null;
  let projectError: { message?: string | null; details?: string | null } | null = null;
  let includePosCol = true;
  let includeVolCol = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const encodedStyle =
      includePosCol && includeVolCol
        ? body.caption_style
        : encodeCaptionStyleWithPosition(
            body.caption_style,
            includePosCol ? "bottom" : body.caption_position,
            includeVolCol ? null : body.music_volume
          );
    const res = await supabase
      .from("projects")
      .insert({
        ...baseDriveProject,
        caption_style: encodedStyle,
        ...(includePosCol ? { caption_position: body.caption_position } : {}),
        ...(includeVolCol ? { music_volume: body.music_volume } : {}),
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
        message: "Failed to create Google Drive project.",
        detail: projectError?.message,
      },
      { status: 500 }
    );
  }

  let job: { id: string } | null = null;
  if (body.create_job) {
    const { data: createdJob, error: jobError } = await supabase
      .from("jobs")
      .insert({
        project_id: project.id,
        user_id: user.id,
        status: "fetching",
        progress: 10,
        clips_requested: body.clips_requested,
        needs_whisper_transcription: true,
      })
      .select()
      .single();

    if (jobError || !createdJob) {
      return NextResponse.json(
        {
          error: "JOB_CREATE_FAILED",
          message: "Failed to create processing job.",
          detail: jobError?.message,
        },
        { status: 500 }
      );
    }
    job = createdJob;
  }

  // Copy selected Google Drive video into user's private `sources` bucket (token is never persisted)
  try {
    const storagePath = await copyGoogleDriveVideoToSourcesBucket(supabase, {
      userId: user.id,
      projectId: project.id,
      fileId: driveMeta.fileId,
      mimeType: driveMeta.mimeType,
      accessToken: body.google_drive_access_token,
    });

    const { data: updatedProject } = await supabase
      .from("projects")
      .update({ storage_path: storagePath })
      .eq("id", project.id)
      .select()
      .single();

    let updatedJob: Record<string, unknown> | null = job;
    if (job) {
      const { data: nextJob } = await supabase
        .from("jobs")
        .update({ status: "transcribing", progress: 20 })
        .eq("id", job.id)
        .select()
        .single();
      updatedJob = nextJob ?? job;
    }

    try {
      const adminSupabase = createServiceRoleSupabaseClient();
      void qualifyCreditReferralOnProjectCreated(adminSupabase, {
        userId: user.id,
        emailVerified: Boolean(user.email_confirmed_at),
      });
    } catch {
      // Non-fatal
    }

    return NextResponse.json(
      {
        project: updatedProject ?? { ...project, storage_path: storagePath },
        projectId: project.id,
        job: updatedJob,
        needsWhisperTranscription: true,
        message:
          "Google Drive video imported and queued for AI transcription & clipping.",
      },
      { status: 201 }
    );
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : "Failed to import video from Google Drive.";
    if (job) {
      await supabase
        .from("jobs")
        .update({ status: "failed", error_message: msg })
        .eq("id", job.id);
    }

    return NextResponse.json(
      { error: "GOOGLE_DRIVE_IMPORT_FAILED", message: msg, jobId: job?.id ?? null },
      { status: 502 }
    );
  }
}
