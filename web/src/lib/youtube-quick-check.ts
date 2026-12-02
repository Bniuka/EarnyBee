import { parseYoutubeUrl } from "./youtube";

export interface YoutubeQuickCheckResult {
  videoId: string;
  canonicalUrl: string;
  title: string;
  channelName: string | null;
  thumbnailUrl: string;
  durationSeconds: number | null;
  durationMinutes: number;
}

/**
 * Free, zero-credit, zero-Apify quick check for a YouTube video (Workflow Step 2).
 * Fetches title, channel, thumbnail (via YouTube oEmbed) and durationSeconds
 * (from the public YouTube watch page `lengthSeconds` metadata).
 */
export async function quickCheckYoutubeVideo(
  rawUrl: string
): Promise<YoutubeQuickCheckResult> {
  const parsed = parseYoutubeUrl(rawUrl);
  if (!parsed) {
    throw new Error(
      "Please provide a valid YouTube video URL (youtube.com/watch?v=..., youtu.be/..., or youtube.com/shorts/...)."
    );
  }

  const { videoId, canonicalUrl } = parsed;
  const fallbackThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  let title = `YouTube Video (${videoId})`;
  let channelName: string | null = null;
  let thumbnailUrl = fallbackThumb;
  let durationSeconds: number | null = null;

  // 1. Free oEmbed call for reliable title, author, and thumbnail
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const oembedRes = await fetch(oembedUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });

    if (oembedRes.status === 401 || oembedRes.status === 403 || oembedRes.status === 404) {
      throw new Error(
        "This YouTube video is private, unavailable, or cannot be accessed."
      );
    }

    if (oembedRes.ok) {
      const data = (await oembedRes.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (data.title?.trim()) title = data.title.trim();
      if (data.author_name?.trim()) channelName = data.author_name.trim();
      if (data.thumbnail_url?.trim()) thumbnailUrl = data.thumbnail_url.trim();
    }
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes("private, unavailable")
    ) {
      throw err;
    }
    // Non-fatal fallback: continue to watch page metadata fetch
  }

  // 2. Fetch public watch page HTML strictly to extract `lengthSeconds` (duration)
  try {
    const pageRes = await fetch(canonicalUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (pageRes.ok) {
      const html = await pageRes.text();
      const lengthMatch =
        html.match(/"lengthSeconds":"(\d+)"/) ??
        html.match(/"approxDurationMs":"(\d+)"/);

      if (lengthMatch?.[1]) {
        const rawNum = Number.parseInt(lengthMatch[1], 10);
        if (Number.isFinite(rawNum) && rawNum > 0) {
          durationSeconds = lengthMatch[0].includes("approxDurationMs")
            ? Math.round(rawNum / 1000)
            : rawNum;
        }
      }

      if (title === `YouTube Video (${videoId})`) {
        const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch?.[1]) {
          title = titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, "").trim();
        }
      }
    }
  } catch {
    // Non-fatal: duration remains null if YouTube throttles the watch page
  }

  return {
    videoId,
    canonicalUrl,
    title,
    channelName,
    thumbnailUrl,
    durationSeconds,
    durationMinutes:
      durationSeconds && durationSeconds > 0
        ? Number((durationSeconds / 60).toFixed(2))
        : 0,
  };
}
