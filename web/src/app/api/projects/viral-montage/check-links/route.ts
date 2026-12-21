import { NextResponse } from "next/server";
import { z } from "zod";
import { parseTwitchUrl } from "@/lib/twitch";
import { quickCheckTwitchVideo } from "@/lib/twitch-quick-check";
import { quickCheckYoutubeVideo } from "@/lib/youtube-quick-check";
import { parseYoutubeUrl } from "@/lib/youtube";
import {
  MAX_MONTAGE_SOURCE_VIDEOS,
  MAX_SINGLE_VIDEO_DURATION_SECONDS,
} from "@/lib/viral-montage/types";

const checkLinksSchema = z.object({
  urls: z
    .array(z.string().trim().min(1))
    .min(1, "Paste at least one YouTube or Twitch link.")
    .max(
      MAX_MONTAGE_SOURCE_VIDEOS,
      `You can check up to ${MAX_MONTAGE_SOURCE_VIDEOS} links at once.`
    ),
});

/**
 * POST /api/projects/viral-montage/check-links
 * Free (0 credits) batch quick-check for multiple YouTube or Twitch VOD/Clip links.
 * Returns normalized metadata (sourceType, videoId, canonicalUrl, title, channelName,
 * thumbnailUrl, durationSeconds) for every valid link.
 */
export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = checkLinksSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid video links.",
      },
      { status: 400 }
    );
  }

  // Deduplicate by parsed sourceType + videoId while preserving input order
  const seenKeys = new Set<string>();
  const uniqueSources: Array<{ sourceType: "youtube" | "twitch"; url: string }> = [];
  const errors: Array<{ url: string; message: string }> = [];

  for (const rawUrl of parsed.data.urls) {
    const yt = parseYoutubeUrl(rawUrl);
    if (yt) {
      const key = `youtube:${yt.videoId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      uniqueSources.push({ sourceType: "youtube", url: yt.canonicalUrl });
      continue;
    }

    const tw = parseTwitchUrl(rawUrl);
    if (tw) {
      const key = `twitch:${tw.videoId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      uniqueSources.push({ sourceType: "twitch", url: tw.canonicalUrl });
      continue;
    }

    errors.push({
      url: rawUrl,
      message:
        "Not a valid YouTube (watch, youtu.be, shorts) or Twitch (VOD / clip) URL.",
    });
  }

  const settled = await Promise.allSettled(
    uniqueSources.map(async (src) => {
      if (src.sourceType === "twitch") {
        const tw = await quickCheckTwitchVideo(src.url);
        return { sourceType: "twitch" as const, ...tw };
      }
      const yt = await quickCheckYoutubeVideo(src.url);
      return { sourceType: "youtube" as const, ...yt };
    })
  );

  const videos: Array<{
    sourceType: "youtube" | "twitch";
    videoId: string;
    canonicalUrl: string;
    title: string;
    channelName: string | null;
    thumbnailUrl: string;
    durationSeconds: number;
  }> = [];

  settled.forEach((result, idx) => {
    const src = uniqueSources[idx];
    if (result.status === "fulfilled") {
      const item = result.value;
      if (
        item.durationSeconds &&
        item.durationSeconds > MAX_SINGLE_VIDEO_DURATION_SECONDS
      ) {
        errors.push({
          url: src.url,
          message: `"${item.title}" is longer than ${Math.round(
            MAX_SINGLE_VIDEO_DURATION_SECONDS / 60
          )} minutes.`,
        });
        return;
      }
      videos.push({
        sourceType: item.sourceType,
        videoId: item.videoId,
        canonicalUrl: item.canonicalUrl,
        title: item.title,
        channelName: item.channelName,
        thumbnailUrl: item.thumbnailUrl,
        durationSeconds: Math.max(10, Math.round(item.durationSeconds ?? 120)),
      });
    } else {
      errors.push({
        url: src.url,
        message:
          result.reason instanceof Error
            ? result.reason.message
            : `Could not access this ${src.sourceType === "twitch" ? "Twitch" : "YouTube"} video.`,
      });
    }
  });

  return NextResponse.json({ videos, errors }, { status: 200 });
}
