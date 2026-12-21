import { parseTwitchUrl, type TwitchContentKind } from "./twitch";

export interface TwitchQuickCheckResult {
  kind: TwitchContentKind;
  videoId: string;
  canonicalUrl: string;
  title: string;
  channelName: string | null;
  gameName: string | null;
  thumbnailUrl: string;
  durationSeconds: number | null;
  durationMinutes: number;
  status: string | null;
}

// Twitch's standard public web Client-ID (read-only public GQL metadata; no OAuth required)
const TWITCH_PUBLIC_GQL_ENDPOINT = "https://gql.twitch.tv/gql";
const TWITCH_PUBLIC_WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

const FALLBACK_TWITCH_THUMB =
  "https://static-cdn.jtvnw.net/ttv-static/404_preview-640x360.jpg";

function normalizeTwitchThumbnail(rawUrl?: string | null): string {
  if (!rawUrl || !rawUrl.trim()) return FALLBACK_TWITCH_THUMB;
  return rawUrl
    .trim()
    .replace(/%\{width\}|\{width\}/gi, "640")
    .replace(/%\{height\}|\{height\}/gi, "360");
}

/**
 * Free, zero-credit, zero-Apify quick check for a public Twitch VOD or Clip (Workflow Step 2).
 * Fetches exact title, streamer display name, thumbnail, game category, and durationSeconds
 * via Twitch's public GraphQL endpoint (~50ms), with OpenGraph HTML fallback.
 */
export async function quickCheckTwitchVideo(
  rawUrl: string
): Promise<TwitchQuickCheckResult> {
  const parsed = parseTwitchUrl(rawUrl);
  if (!parsed) {
    throw new Error(
      "Please provide a valid Twitch VOD or Clip URL (e.g. twitch.tv/videos/1234567890, twitch.tv/channel/clip/..., or clips.twitch.tv/...). Live channel links are not supported until the stream finishes."
    );
  }

  const { kind, videoId, canonicalUrl, channelHint } = parsed;

  let title =
    kind === "clip" ? `Twitch Clip (${videoId})` : `Twitch VOD (${videoId})`;
  let channelName: string | null = channelHint;
  let gameName: string | null = null;
  let thumbnailUrl = FALLBACK_TWITCH_THUMB;
  let durationSeconds: number | null = null;
  let status: string | null = null;

  // 1. Fast, free Twitch public GraphQL lookup for exact VOD/Clip metadata
  try {
    const gqlPayload =
      kind === "vod"
        ? {
            query:
              "query($id: ID!) { video(id: $id) { id title lengthSeconds previewThumbnailURL(width: 640, height: 360) publishedAt status owner { login displayName } game { name } } }",
            variables: { id: videoId },
          }
        : {
            query:
              "query($slug: ID!) { clip(slug: $slug) { id slug title durationSeconds thumbnailURL createdAt broadcaster { login displayName } game { name } } }",
            variables: { slug: videoId },
          };

    const gqlRes = await fetch(TWITCH_PUBLIC_GQL_ENDPOINT, {
      method: "POST",
      headers: {
        "Client-ID": TWITCH_PUBLIC_WEB_CLIENT_ID,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(gqlPayload),
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });

    if (gqlRes.ok) {
      const gqlJson = (await gqlRes.json()) as {
        data?: {
          video?: {
            id?: string;
            title?: string;
            lengthSeconds?: number;
            previewThumbnailURL?: string;
            status?: string;
            owner?: { login?: string; displayName?: string } | null;
            game?: { name?: string } | null;
          } | null;
          clip?: {
            id?: string;
            slug?: string;
            title?: string;
            durationSeconds?: number;
            thumbnailURL?: string;
            broadcaster?: { login?: string; displayName?: string } | null;
            game?: { name?: string } | null;
          } | null;
        };
      };

      if (kind === "vod") {
        const video = gqlJson?.data?.video;
        if (video === null) {
          throw new Error(
            "This Twitch VOD was not found, has expired, or is unavailable. Make sure the VOD is public and still archived on Twitch."
          );
        }
        if (video) {
          if (video.title?.trim()) title = video.title.trim();
          const ownerName =
            video.owner?.displayName?.trim() || video.owner?.login?.trim() || null;
          if (ownerName) channelName = ownerName;
          if (video.game?.name?.trim()) gameName = video.game.name.trim();
          if (video.previewThumbnailURL) {
            thumbnailUrl = normalizeTwitchThumbnail(video.previewThumbnailURL);
          }
          if (
            typeof video.lengthSeconds === "number" &&
            Number.isFinite(video.lengthSeconds) &&
            video.lengthSeconds > 0
          ) {
            durationSeconds = Math.round(video.lengthSeconds);
          }
          if (video.status) status = video.status;
        }
      } else {
        const clip = gqlJson?.data?.clip;
        if (clip === null) {
          throw new Error(
            "This Twitch clip was not found, has been deleted, or is unavailable. Please check the URL and try again."
          );
        }
        if (clip) {
          if (clip.title?.trim()) title = clip.title.trim();
          const broadcasterName =
            clip.broadcaster?.displayName?.trim() ||
            clip.broadcaster?.login?.trim() ||
            null;
          if (broadcasterName) channelName = broadcasterName;
          if (clip.game?.name?.trim()) gameName = clip.game.name.trim();
          if (clip.thumbnailURL) {
            thumbnailUrl = normalizeTwitchThumbnail(clip.thumbnailURL);
          }
          if (
            typeof clip.durationSeconds === "number" &&
            Number.isFinite(clip.durationSeconds) &&
            clip.durationSeconds > 0
          ) {
            durationSeconds = Math.round(clip.durationSeconds);
          }
        }
      }
    }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes("not found") || err.message.includes("expired"))
    ) {
      throw err;
    }
    // Non-fatal network hiccup: fall through to OpenGraph HTML check
  }

  // 2. Fallback: fetch public OpenGraph HTML meta tags if GQL didn't return title/thumb
  if (thumbnailUrl === FALLBACK_TWITCH_THUMB || durationSeconds === null) {
    try {
      const pageRes = await fetch(canonicalUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(8_000),
        cache: "no-store",
      });

      if (pageRes.ok) {
        const html = await pageRes.text();
        const ogTitle =
          html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
          html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)?.[1];
        if (ogTitle?.trim() && title.startsWith("Twitch ")) {
          title = ogTitle.trim().replace(/\s*-\s*Twitch\s*$/i, "");
        }

        const ogImage =
          html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
          html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1];
        if (ogImage?.trim() && thumbnailUrl === FALLBACK_TWITCH_THUMB) {
          thumbnailUrl = normalizeTwitchThumbnail(ogImage);
        }

        if (durationSeconds === null) {
          const durMatch = html.match(/"duration"\s*:\s*"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/i);
          if (durMatch) {
            const h = Number.parseInt(durMatch[1] ?? "0", 10) || 0;
            const m = Number.parseInt(durMatch[2] ?? "0", 10) || 0;
            const s = Number.parseInt(durMatch[3] ?? "0", 10) || 0;
            const total = h * 3600 + m * 60 + s;
            if (total > 0) durationSeconds = total;
          }
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  const normalizedCanonical =
    kind === "clip" && channelName && !canonicalUrl.includes("/clip/")
      ? `https://www.twitch.tv/${channelName.toLowerCase()}/clip/${videoId}`
      : canonicalUrl;

  return {
    kind,
    videoId,
    canonicalUrl: normalizedCanonical,
    title,
    channelName,
    gameName,
    thumbnailUrl,
    durationSeconds,
    durationMinutes:
      durationSeconds && durationSeconds > 0
        ? Number((durationSeconds / 60).toFixed(2))
        : 0,
    status,
  };
}
