import { NextResponse } from "next/server";
import { z } from "zod";
import {
  checkQuickCheckRateLimit,
  getClientIp,
  validateMaxSourceDuration,
} from "@/lib/abuse/protection";
import { getUserCreditBalance } from "@/lib/credits/service";
import { calculatePrice } from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";
import { quickCheckTwitchVideo } from "@/lib/twitch-quick-check";
import { quickCheckYoutubeVideo } from "@/lib/youtube-quick-check";

const quickCheckSchema = z.discriminatedUnion("source_type", [
  z.object({
    source_type: z.literal("youtube"),
    source_url: z.string().trim().min(1, "YouTube URL is required."),
  }),
  z.object({
    source_type: z.literal("twitch"),
    source_url: z.string().trim().min(1, "Twitch VOD or Clip URL is required."),
  }),
  z.object({
    source_type: z.literal("upload"),
    title: z.string().trim().min(1).max(200),
    duration_seconds: z.number().positive(),
    thumbnail_url: z.string().url().optional().nullable(),
  }),
  z.object({
    source_type: z.literal("google_drive"),
    title: z.string().trim().min(1).max(200),
    duration_seconds: z.number().positive().optional().nullable(),
    google_drive_file_id: z.string().trim().min(1),
    thumbnail_url: z.string().url().optional().nullable(),
  }),
]);

/**
 * POST /api/projects/quick-check
 * Workflow Step 2 — FREE quick check (0 credits spent, 0 Apify spend).
 * Fetches title, thumbnail, and duration, computes the exact server-side
 * analysis fee, and returns the user's current free + purchased credit balance.
 */
export async function POST(request: Request) {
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

  const rateLimit = checkQuickCheckRateLimit(user.id || getClientIp(request));
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        error: "RATE_LIMITED",
        message: `Too many quick checks. Please retry in ${rateLimit.retryAfterSeconds}s.`,
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      },
      { status: 429 }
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

  const parsed = quickCheckSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid quick-check payload.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  try {
    let title: string;
    let channelName: string | null = null;
    let thumbnailUrl: string | null = null;
    let durationSeconds: number | null = null;
    let videoId: string | null = null;
    let canonicalUrl: string | null = null;

    if (parsed.data.source_type === "youtube") {
      const yt = await quickCheckYoutubeVideo(parsed.data.source_url);
      title = yt.title;
      channelName = yt.channelName;
      thumbnailUrl = yt.thumbnailUrl;
      durationSeconds = yt.durationSeconds;
      videoId = yt.videoId;
      canonicalUrl = yt.canonicalUrl;
    } else if (parsed.data.source_type === "twitch") {
      const tw = await quickCheckTwitchVideo(parsed.data.source_url);
      title = tw.title;
      channelName = tw.channelName;
      thumbnailUrl = tw.thumbnailUrl;
      durationSeconds = tw.durationSeconds;
      videoId = tw.videoId;
      canonicalUrl = tw.canonicalUrl;
    } else if (parsed.data.source_type === "upload") {
      if (parsed.data.duration_seconds > 600) {
        return NextResponse.json(
          {
            error: "UPLOAD_DURATION_EXCEEDED",
            message:
              "Direct video uploads are limited to 10 minutes maximum. For longer videos, paste a YouTube link or pick from Google Drive.",
          },
          { status: 400 }
        );
      }
      title = parsed.data.title;
      durationSeconds = Math.round(parsed.data.duration_seconds);
      thumbnailUrl = parsed.data.thumbnail_url ?? null;
    } else {
      title = parsed.data.title;
      durationSeconds = parsed.data.duration_seconds
        ? Math.round(parsed.data.duration_seconds)
        : null;
      thumbnailUrl = parsed.data.thumbnail_url ?? null;
    }

    const durationCheck = validateMaxSourceDuration(durationSeconds);
    const [pricingConfig, balance] = await Promise.all([
      loadPricingConfig(adminSupabase),
      getUserCreditBalance(adminSupabase, user.id, {
        emailVerified: Boolean(user.email_confirmed_at),
        triggerLazyReset: true,
      }),
    ]);

    const analysisBreakdown = calculatePrice(
      { duration: 40, style: "normal", resolution: "720p" },
      0,
      durationCheck.durationMinutes,
      pricingConfig
    );

    return NextResponse.json(
      {
        sourceType: parsed.data.source_type,
        videoId,
        canonicalUrl,
        title,
        channelName,
        thumbnailUrl,
        durationSeconds,
        durationMinutes: durationCheck.durationMinutes,
        maxSourceMinutes: durationCheck.maxMinutes,
        exceedsMaxDuration: !durationCheck.allowed,
        durationErrorMessage: durationCheck.message,
        analysisFee: analysisBreakdown.analysisFee,
        analysisFreeMinutes: analysisBreakdown.analysisFreeMinutes,
        analysisBillableBlocks: analysisBreakdown.analysisBillableBlocks,
        creditsSpent: 0,
        balance,
        pricingConfig,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "QUICK_CHECK_FAILED",
        message: err instanceof Error ? err.message : "Could not inspect video.",
      },
      { status: 400 }
    );
  }
}
