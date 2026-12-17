import { NextResponse } from "next/server";
import { z } from "zod";
import { quickCheckYoutubeVideo } from "@/lib/youtube-quick-check";
import { parseYoutubeUrl } from "@/lib/youtube";
import {
  MAX_MONTAGE_SOURCE_VIDEOS,
  MAX_SINGLE_VIDEO_DURATION_SECONDS,
} from "@/lib/viral-montage/types";

const checkLinksSchema = z.object({
  urls: z
    .array(z.string().trim().min(1))
    .min(1, "Paste at least one YouTube link.")
    .max(
      MAX_MONTAGE_SOURCE_VIDEOS,
      `You can check up to ${MAX_MONTAGE_SOURCE_VIDEOS} YouTube links at once.`
    ),
});

/**
 * POST /api/projects/viral-montage/check-links
 * Free (0 credits) batch quick-check for multiple YouTube links.
 * Returns normalized metadata (videoId, canonicalUrl, title, channelName,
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
        message: parsed.error.issues[0]?.message ?? "Invalid YouTube links.",
      },
      { status: 400 }
    );
  }

  // Deduplicate by parsed YouTube video ID while preserving input order
  const seenIds = new Set<string>();
  const uniqueUrls: string[] = [];
  const errors: Array<{ url: string; message: string }> = [];

  for (const rawUrl of parsed.data.urls) {
    const yt = parseYoutubeUrl(rawUrl);
    if (!yt) {
      errors.push({
        url: rawUrl,
        message: "Not a valid YouTube video URL (watch, youtu.be, or shorts).",
      });
      continue;
    }
    if (seenIds.has(yt.videoId)) continue;
    seenIds.add(yt.videoId);
    uniqueUrls.push(yt.canonicalUrl);
  }

  const settled = await Promise.allSettled(
    uniqueUrls.map((url) => quickCheckYoutubeVideo(url))
  );

  const videos: Array<{
    videoId: string;
    canonicalUrl: string;
    title: string;
    channelName: string | null;
    thumbnailUrl: string;
    durationSeconds: number;
  }> = [];

  settled.forEach((result, idx) => {
    const url = uniqueUrls[idx];
    if (result.status === "fulfilled") {
      const item = result.value;
      if (
        item.durationSeconds &&
        item.durationSeconds > MAX_SINGLE_VIDEO_DURATION_SECONDS
      ) {
        errors.push({
          url,
          message: `"${item.title}" is longer than ${Math.round(
            MAX_SINGLE_VIDEO_DURATION_SECONDS / 60
          )} minutes.`,
        });
        return;
      }
      videos.push({
        videoId: item.videoId,
        canonicalUrl: item.canonicalUrl,
        title: item.title,
        channelName: item.channelName,
        thumbnailUrl: item.thumbnailUrl,
        durationSeconds: Math.max(10, Math.round(item.durationSeconds ?? 120)),
      });
    } else {
      errors.push({
        url,
        message:
          result.reason instanceof Error
            ? result.reason.message
            : "Could not access this YouTube video.",
      });
    }
  });

  return NextResponse.json({ videos, errors }, { status: 200 });
}
