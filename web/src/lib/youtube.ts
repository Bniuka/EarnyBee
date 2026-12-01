export interface ParsedYoutubeUrl {
  videoId: string;
  canonicalUrl: string;
}

const YOUTUBE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const ALLOWED_YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

/**
 * Strictly validates a YouTube video URL and returns its 11-char videoId
 * and canonical watch URL. Rejects channels, playlists without video IDs,
 * and non-YouTube domains.
 */
export function parseYoutubeUrl(rawUrl: string): ParsedYoutubeUrl | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;

  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  let videoId: string | null = null;

  if (host === "youtu.be" || host === "www.youtu.be") {
    const firstSegment = url.pathname.split("/").filter(Boolean)[0] ?? null;
    videoId = firstSegment;
  } else {
    const segments = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/watch") {
      videoId = url.searchParams.get("v");
    } else if (
      segments.length >= 2 &&
      (segments[0] === "shorts" ||
        segments[0] === "embed" ||
        segments[0] === "v" ||
        segments[0] === "live")
    ) {
      videoId = segments[1];
    }
  }

  if (!videoId || !YOUTUBE_VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }

  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}
