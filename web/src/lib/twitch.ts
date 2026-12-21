export type TwitchContentKind = "vod" | "clip";

export interface ParsedTwitchUrl {
  kind: TwitchContentKind;
  /** Numeric VOD ID (e.g. "2964358650") or Clip slug (e.g. "ShinyShortJayAMPTropPunch-fBBwcBMKLJAaNZJt") */
  videoId: string;
  /** Optional broadcaster login extracted from clip/video URL path */
  channelHint: string | null;
  canonicalUrl: string;
}

const TWITCH_VOD_ID_REGEX = /^\d{6,16}$/;
const TWITCH_CLIP_SLUG_REGEX = /^[A-Za-z0-9_-]{6,120}$/;
const TWITCH_LOGIN_REGEX = /^[a-zA-Z0-9_]{2,32}$/;

const ALLOWED_TWITCH_HOSTS = new Set([
  "twitch.tv",
  "www.twitch.tv",
  "m.twitch.tv",
  "clips.twitch.tv",
]);

/**
 * Strictly validates a Twitch VOD or Clip URL and returns its normalized ID,
 * content kind ("vod" | "clip"), optional channel hint, and canonical URL.
 *
 * Supported formats:
 *  - https://www.twitch.tv/videos/2964358650
 *  - https://m.twitch.tv/videos/2964358650?t=01h12m00s
 *  - https://www.twitch.tv/<channel>/video/2964358650
 *  - https://clips.twitch.tv/<ClipSlug>
 *  - https://www.twitch.tv/<channel>/clip/<ClipSlug>
 *  - https://m.twitch.tv/<channel>/clip/<ClipSlug>
 *
 * Rejects live channel homepages (e.g. twitch.tv/kaicenat) and non-Twitch URLs.
 */
export function parseTwitchUrl(rawUrl: string): ParsedTwitchUrl | null {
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
  if (!ALLOWED_TWITCH_HOSTS.has(host)) {
    return null;
  }

  const segments = url.pathname.split("/").filter(Boolean);

  // Case 1: clips.twitch.tv/<slug> or clips.twitch.tv/embed?clip=<slug>
  if (host === "clips.twitch.tv") {
    const slugFromQuery =
      segments[0]?.toLowerCase() === "embed" ? url.searchParams.get("clip") : null;
    const slug = (slugFromQuery ?? segments[0] ?? "").trim();
    if (!slug || slug.toLowerCase() === "embed" || !TWITCH_CLIP_SLUG_REGEX.test(slug)) {
      return null;
    }
    return {
      kind: "clip",
      videoId: slug,
      channelHint: null,
      canonicalUrl: `https://clips.twitch.tv/${slug}`,
    };
  }

  // Case 2: twitch.tv/videos/<vodId>
  if (segments.length >= 2 && segments[0]?.toLowerCase() === "videos") {
    const vodId = segments[1]!.replace(/^v/i, "").trim();
    if (!TWITCH_VOD_ID_REGEX.test(vodId)) {
      return null;
    }
    return {
      kind: "vod",
      videoId: vodId,
      channelHint: null,
      canonicalUrl: `https://www.twitch.tv/videos/${vodId}`,
    };
  }

  // Case 3: twitch.tv/<channel>/video/<vodId> or twitch.tv/<channel>/videos/<vodId>
  if (
    segments.length >= 3 &&
    TWITCH_LOGIN_REGEX.test(segments[0]!) &&
    (segments[1]?.toLowerCase() === "video" || segments[1]?.toLowerCase() === "videos")
  ) {
    const vodId = segments[2]!.replace(/^v/i, "").trim();
    if (!TWITCH_VOD_ID_REGEX.test(vodId)) {
      return null;
    }
    return {
      kind: "vod",
      videoId: vodId,
      channelHint: segments[0]!.toLowerCase(),
      canonicalUrl: `https://www.twitch.tv/videos/${vodId}`,
    };
  }

  // Case 4: twitch.tv/<channel>/clip/<slug>
  if (
    segments.length >= 3 &&
    TWITCH_LOGIN_REGEX.test(segments[0]!) &&
    segments[1]?.toLowerCase() === "clip"
  ) {
    const channel = segments[0]!.toLowerCase();
    const slug = segments[2]!.trim();
    if (!TWITCH_CLIP_SLUG_REGEX.test(slug)) {
      return null;
    }
    return {
      kind: "clip",
      videoId: slug,
      channelHint: channel,
      canonicalUrl: `https://www.twitch.tv/${channel}/clip/${slug}`,
    };
  }

  return null;
}

/**
 * Quick heuristic check used in UI helpers (e.g. landing page URL handoff)
 * to tell whether a pasted link looks like a Twitch URL.
 */
export function isTwitchUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const u = new URL(rawUrl.trim());
    const h = u.hostname.toLowerCase();
    return ALLOWED_TWITCH_HOSTS.has(h) || h.endsWith(".twitch.tv");
  } catch {
    return false;
  }
}
