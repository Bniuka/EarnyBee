import { NextResponse } from "next/server";
import { z } from "zod";
import { getVideoGenerationRestriction } from "@/lib/abuse/video-generation-restriction";
import {
  CAPTION_POSITIONS,
  CAPTION_STYLE_IDS,
  REFRAME_LAYOUT_MODES,
  encodeCaptionStyleWithPosition,
  isMissingCaptionOverridesColumnError,
  isMissingCaptionPositionColumnError,
  isMissingLayoutModeColumnError,
  parseCaptionStyleAndPosition,
  parseLayoutMode,
} from "@/lib/captions";
import { evaluateFreeRerenderEligibility } from "@/lib/credits/service";
import { CLIP_STYLES } from "@/lib/pricing";
import { MONTAGE_TEXT_STYLES } from "@/lib/viral-montage/types";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const phraseOverrideSchema = z.object({
  layout: z.enum(["auto", "A", "B", "C", "D", "E", "F"]).optional(),
  emphasisWordIndex: z.number().int().min(0).max(12).nullable().optional(),
  scriptVariant: z.enum(["C1", "C2", "C3", "C4"]).nullable().optional(),
  side: z.enum(["left", "right"]).nullable().optional(),
});

const captionOverridesSchema = z
  .object({
    phrases: z.record(z.string(), phraseOverrideSchema).optional(),
  })
  .nullable();

const rerenderSchema = z.object({
  caption_style: z.enum(CAPTION_STYLE_IDS).optional(),
  montage_text_style: z.enum(MONTAGE_TEXT_STYLES).optional(),
  caption_position: z.enum(CAPTION_POSITIONS).optional(),
  caption_overrides: captionOverridesSchema.optional(),
  layout_mode: z.enum(REFRAME_LAYOUT_MODES).optional(),
  clip_style: z.enum(CLIP_STYLES).optional(),
  hook_title: z.string().trim().min(1).max(160).optional(),
  /** Optional echo to enforce Step 8 rule: start_time & end_time must NOT change. */
  start_time: z.number().min(0).optional(),
  end_time: z.number().positive().optional(),
});

/**
 * POST /api/clips/[clipId]/rerender
 * Workflow Step 8 — Free 24-hour re-render:
 * Allows editing captions or style and re-rendering for 0 credits within 24 hours
 * of export, strictly IF `start_time` and `end_time` do not change.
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = rerenderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid re-render payload.",
      },
      { status: 400 }
    );
  }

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

  const eligibility = evaluateFreeRerenderEligibility({
    exportedAt: clip.exported_at,
    freeRerenderUntil: clip.free_rerender_until,
    currentStartTime: Number(clip.start_time),
    currentEndTime: Number(clip.end_time),
    requestedStartTime: parsed.data.start_time,
    requestedEndTime: parsed.data.end_time,
  });

  if (!eligibility.eligible) {
    return NextResponse.json(
      {
        error: "FREE_RERENDER_NOT_ELIGIBLE",
        message: eligibility.reason,
        freeRerenderUntil: eligibility.expiresAt,
      },
      { status: 400 }
    );
  }

  const existingCaption = parseCaptionStyleAndPosition(
    clip.caption_style,
    (clip as { caption_position?: string | null }).caption_position
  );
  const nextStyle = parsed.data.caption_style ?? existingCaption.style;
  const nextPosition = parsed.data.caption_position ?? existingCaption.position;
  const nextLayoutMode =
    parsed.data.layout_mode ??
    parseLayoutMode(
      (clip as { layout_mode?: string | null }).layout_mode,
      clip.caption_style
    );

  const isMontageRerender =
    Boolean(parsed.data.montage_text_style) ||
    Boolean((clip as { montage_plan?: unknown }).montage_plan);

  const baseRerenderUpdate = {
    clip_style: parsed.data.clip_style ?? clip.clip_style,
    hook_title: parsed.data.hook_title ?? clip.hook_title,
    selected_for_export: true,
    export_credits: 0.0,
    status: "queued" as const,
  };

  if (isMontageRerender) {
    const montageUpdate: Record<string, unknown> = {
      ...baseRerenderUpdate,
      ...(parsed.data.montage_text_style
        ? { caption_style: parsed.data.montage_text_style }
        : {}),
      ...(parsed.data.hook_title ? { hook_line: parsed.data.hook_title } : {}),
    };
    await adminSupabase
      .from("clips")
      .update(montageUpdate)
      .eq("id", clipId)
      .eq("user_id", user.id);
  } else {
    // Update caption/style/position/overrides/layout fields and re-queue clip without charging extra credits
    let includePos = true;
    let includeOverrides = parsed.data.caption_overrides !== undefined;
    let includeLayout = parsed.data.layout_mode !== undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      const needsFallbackLayout =
        parsed.data.layout_mode !== undefined && !includeLayout;
      const updatePayload: Record<string, unknown> = {
        ...baseRerenderUpdate,
        caption_style:
          includePos && !needsFallbackLayout
            ? nextStyle
            : encodeCaptionStyleWithPosition(
                nextStyle,
                includePos ? "bottom" : nextPosition,
                null,
                null,
                needsFallbackLayout ? nextLayoutMode : null
              ),
        ...(includePos ? { caption_position: nextPosition } : {}),
        ...(includeOverrides
          ? { caption_overrides: parsed.data.caption_overrides }
          : {}),
        ...(includeLayout ? { layout_mode: nextLayoutMode } : {}),
      };
      const { error: clipUpdateErr } = await adminSupabase
        .from("clips")
        .update(updatePayload)
        .eq("id", clipId)
        .eq("user_id", user.id);

      if (!clipUpdateErr) break;
      if (includePos && isMissingCaptionPositionColumnError(clipUpdateErr)) {
        includePos = false;
        continue;
      }
      if (
        includeOverrides &&
        isMissingCaptionOverridesColumnError(clipUpdateErr)
      ) {
        includeOverrides = false;
        continue;
      }
      if (includeLayout && isMissingLayoutModeColumnError(clipUpdateErr)) {
        includeLayout = false;
        continue;
      }
      break;
    }
  }

  if (parsed.data.clip_style === "viral_pro") {
    await adminSupabase
      .from("projects")
      .update({ sfx_enabled: true })
      .eq("id", clip.project_id)
      .eq("user_id", user.id);
  }

  await adminSupabase
    .from("jobs")
    .update({
      status: "exporting",
      progress: 50,
      error_message: null,
    })
    .eq("id", clip.job_id)
    .eq("user_id", user.id);

  return NextResponse.json(
    {
      clipId,
      jobId: clip.job_id,
      status: "queued",
      creditsCharged: 0,
      freeRerenderUntil: eligibility.expiresAt,
      message: "Free re-render queued (0 credits charged).",
    },
    { status: 202 }
  );
}
