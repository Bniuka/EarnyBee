import { parseYoutubeUrl } from "../youtube";
import {
  ApifyActorError,
  YouTubeAccessError,
  classifyYoutubeAccessError,
} from "./errors";
import { assertWithinApifyBudget } from "./spend-guard";

export interface TranscriptSegment {
  text: string;
  start: number;
  end: number;
}

export interface NormalizedYoutubeIngest {
  videoId: string;
  title: string | null;
  duration: number | null;
  thumbnail: string | null;
  channel: string | null;
  language: string | null;
  segments: TranscriptSegment[];
  hasTranscript: boolean;
  actorUsed: string;
}

export interface FetchYoutubeOptions {
  preferredLanguage?: string;
  waitForFinishSecs?: number;
}

const DEFAULT_PRIMARY_ACTOR = "johnvc/YoutubeTranscripts";
const DEFAULT_FALLBACK_ACTOR = "starvibe/youtube-video-transcript";

interface RawActorRunResult {
  item: Record<string, unknown> | null;
  actorId: string;
}

interface ParsedActorOutput {
  metadata: {
    title: string | null;
    duration: number | null;
    thumbnail: string | null;
    channel: string | null;
    language: string | null;
  };
  segments: TranscriptSegment[];
  availableLanguages: Array<{ code: string; isGenerated: boolean }>;
  accessError: YouTubeAccessError | null;
  noCaptionsConfirmed: boolean;
  rawErrorMessage: string | null;
}

function getApifyConfig() {
  const token = process.env.APIFY_API_TOKEN?.trim();
  if (!token) {
    throw new Error("Missing APIFY_API_TOKEN environment variable.");
  }

  const primaryActor = (
    process.env.APIFY_PRIMARY_TRANSCRIPT_ACTOR?.trim() || DEFAULT_PRIMARY_ACTOR
  );
  const fallbackActor = (
    process.env.APIFY_FALLBACK_TRANSCRIPT_ACTOR?.trim() || DEFAULT_FALLBACK_ACTOR
  );

  // Safety guard: never allow video-downloading actors
  for (const id of [primaryActor, fallbackActor]) {
    if (id.toLowerCase().includes("download")) {
      throw new Error(
        `Configured Apify actor "${id}" is blocked: video-downloading actors are prohibited.`
      );
    }
  }

  return { token, primaryActor, fallbackActor };
}

function toApifyApiActorId(actorId: string): string {
  return actorId.replace("/", "~");
}

function buildActorInput(
  actorId: string,
  canonicalUrl: string,
  languages?: string[]
): Record<string, unknown> {
  const lower = actorId.toLowerCase();

  // Primary default: johnvc/YoutubeTranscripts
  if (lower.includes("johnvc")) {
    return {
      youtube_url: canonicalUrl,
      include_metadata: true,
      ...(languages && languages.length > 0 ? { languages } : {}),
    };
  }

  // Fallback default: starvibe/youtube-video-transcript
  if (lower.includes("starvibe")) {
    return {
      youtube_url: canonicalUrl,
      include_transcript_text: false,
      ...(languages && languages.length === 1 && /^[a-z]{2}$/.test(languages[0])
        ? { language: languages[0] }
        : {}),
    };
  }

  // Swappable alternative: supreme_coder/youtube-transcript-scraper
  if (lower.includes("supreme_coder")) {
    return {
      urls: [{ url: canonicalUrl }],
      outputFormat: "json",
      ...(languages && languages.length > 0 ? { languages } : {}),
    };
  }

  // Generic fallback for any custom YouTube transcript actor swapped via env
  return {
    youtube_url: canonicalUrl,
    videoUrl: canonicalUrl,
    urls: [{ url: canonicalUrl }],
    include_metadata: true,
    ...(languages && languages.length > 0 ? { languages } : {}),
  };
}

function normalizeSegments(rawList: unknown): TranscriptSegment[] {
  if (!Array.isArray(rawList)) return [];

  const result: TranscriptSegment[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;

    const rawText = typeof obj.text === "string" ? obj.text : "";
    const text = rawText.replace(/\s+/g, " ").trim();
    if (!text) continue;

    const startVal = Number(obj.start ?? obj.offset ?? obj.startTime ?? NaN);
    if (!Number.isFinite(startVal) || startVal < 0) continue;

    let endVal = Number(obj.end ?? obj.endTime ?? NaN);
    if (!Number.isFinite(endVal) || endVal <= startVal) {
      const durVal = Number(obj.duration ?? obj.dur ?? 0);
      endVal = Number.isFinite(durVal) && durVal > 0 ? startVal + durVal : startVal + 0.5;
    }

    result.push({
      text,
      start: Number(startVal.toFixed(3)),
      end: Number(endVal.toFixed(3)),
    });
  }

  return result;
}

function extractIsoLanguage(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim().toLowerCase();
  // Keep 2-letter ISO code if like "en-us" or "en"
  const match = trimmed.match(/^([a-z]{2})(?:[-_][a-z0-9]+)?$/);
  return match ? match[1] : trimmed.slice(0, 10);
}

function parseNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return Math.round(val);
  if (typeof val === "string" && val.trim()) {
    const n = Number(val);
    if (Number.isFinite(n)) return Math.round(n);
  }
  return null;
}

function pickThumbnail(item: Record<string, unknown>): string | null {
  if (typeof item.thumbnail_url === "string" && item.thumbnail_url) {
    return item.thumbnail_url;
  }
  if (typeof item.thumbnail === "string" && item.thumbnail) {
    return item.thumbnail;
  }
  const details = item.videoDetails as Record<string, unknown> | undefined;
  const thumbObj = details?.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;
  if (Array.isArray(thumbObj?.thumbnails) && thumbObj.thumbnails.length > 0) {
    const best = thumbObj.thumbnails[thumbObj.thumbnails.length - 1];
    if (typeof best?.url === "string") return best.url;
  }
  return null;
}

function parseActorItem(item: Record<string, unknown> | null): ParsedActorOutput {
  if (!item) {
    return {
      metadata: { title: null, duration: null, thumbnail: null, channel: null, language: null },
      segments: [],
      availableLanguages: [],
      accessError: null,
      noCaptionsConfirmed: false,
      rawErrorMessage: "Actor returned empty dataset",
    };
  }

  const videoDetails =
    item.videoDetails && typeof item.videoDetails === "object"
      ? (item.videoDetails as Record<string, unknown>)
      : null;

  const title =
    (typeof item.title === "string" && item.title) ||
    (typeof videoDetails?.title === "string" && videoDetails.title) ||
    null;

  const duration =
    parseNumber(item.video_duration_seconds) ??
    parseNumber(item.duration_seconds) ??
    parseNumber(videoDetails?.lengthSeconds) ??
    parseNumber(item.total_seconds);

  const thumbnail = pickThumbnail(item);

  const channel =
    (typeof item.channel_name === "string" && item.channel_name) ||
    (typeof videoDetails?.author === "string" && videoDetails.author) ||
    null;

  const language =
    extractIsoLanguage(item.language_code) ??
    extractIsoLanguage(item.languageCode) ??
    extractIsoLanguage(item.language);

  // Extract segments from known actor keys
  const rawSegments =
    item.timestamped ?? item.transcript ?? item.segments ?? item.subtitles ?? item.captions;
  const segments = normalizeSegments(rawSegments);

  // Parse available transcripts (johnvc returns structured objects)
  const availableLanguages: Array<{ code: string; isGenerated: boolean }> = [];
  if (Array.isArray(item.available_transcripts)) {
    for (const track of item.available_transcripts) {
      if (track && typeof track === "object") {
        const t = track as Record<string, unknown>;
        const code = extractIsoLanguage(t.language_code);
        if (code) {
          availableLanguages.push({
            code,
            isGenerated: Boolean(t.is_generated),
          });
        }
      }
    }
  }

  // Detect private / age-restricted / geo-blocked / unavailable errors
  const rawErrorType =
    (typeof item.error_type === "string" && item.error_type) ||
    (typeof item.errorCode === "string" && item.errorCode) ||
    (typeof item.status === "string" && item.status !== "success" ? item.status : null);

  const rawErrorMessage =
    (typeof item.error_message === "string" && item.error_message) ||
    (typeof item.error === "string" && item.error) ||
    (item.status === "error" && typeof item.message === "string" ? item.message : null);

  // Check explicit isPrivate flag on videoDetails
  let accessError: YouTubeAccessError | null = null;
  if (videoDetails?.isPrivate === true) {
    accessError = new YouTubeAccessError(
      "VIDEO_PRIVATE",
      "This YouTube video is private. Please set it to Public or Unlisted, or upload the video file directly."
    );
  } else if (rawErrorType || rawErrorMessage) {
    accessError = classifyYoutubeAccessError(
      rawErrorType,
      rawErrorMessage,
      item.geo_restrict
    );
  }

  // Check if actor explicitly confirmed no captions exist on this video
  const combinedErr = `${rawErrorType ?? ""} ${rawErrorMessage ?? ""}`.toLowerCase();
  const noCaptionsConfirmed =
    segments.length === 0 &&
    !accessError &&
    availableLanguages.length === 0 &&
    (combinedErr.includes("transcriptsdisabled") ||
      combinedErr.includes("subtitles are disabled") ||
      combinedErr.includes("no captions") ||
      combinedErr.includes("no transcript") ||
      combinedErr.includes("transcriptnotfound"));

  return {
    metadata: { title, duration, thumbnail, channel, language },
    segments,
    availableLanguages,
    accessError,
    noCaptionsConfirmed,
    rawErrorMessage,
  };
}

async function runApifyActor(
  token: string,
  actorId: string,
  input: Record<string, unknown>,
  waitForFinishSecs: number
): Promise<RawActorRunResult> {
  // Enforce monthly spend guard BEFORE every Apify run
  const spend = await assertWithinApifyBudget(token);

  const apiActorId = toApifyApiActorId(actorId);
  const runUrl = new URL(`https://api.apify.com/v2/acts/${apiActorId}/runs`);
  runUrl.searchParams.set("waitForFinish", String(waitForFinishSecs));
  runUrl.searchParams.set("maxTotalChargeUsd", String(spend.maxRunChargeUsd));

  const runRes = await fetch(runUrl.toString(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
    cache: "no-store",
  });

  if (!runRes.ok) {
    const errText = await runRes.text().catch(() => "");
    throw new ApifyActorError(
      actorId,
      `Failed to start actor run (HTTP ${runRes.status}): ${errText.slice(0, 300)}`
    );
  }

  const runJson = (await runRes.json()) as {
    data?: {
      id?: string;
      status?: string;
      defaultDatasetId?: string;
    };
  };

  const run = runJson.data;
  if (!run?.defaultDatasetId) {
    throw new ApifyActorError(actorId, "Actor run response missing defaultDatasetId.");
  }

  if (run.status !== "SUCCEEDED") {
    throw new ApifyActorError(
      actorId,
      `Actor run did not succeed (status: ${run.status ?? "UNKNOWN"}).`
    );
  }

  const dsRes = await fetch(
    `https://api.apify.com/v2/datasets/${run.defaultDatasetId}/items?clean=true&limit=5`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    }
  );

  if (!dsRes.ok) {
    throw new ApifyActorError(
      actorId,
      `Failed to read dataset ${run.defaultDatasetId} (HTTP ${dsRes.status}).`
    );
  }

  const items = (await dsRes.json()) as unknown;
  const firstItem =
    Array.isArray(items) && items.length > 0 && typeof items[0] === "object"
      ? (items[0] as Record<string, unknown>)
      : null;

  return { item: firstItem, actorId };
}

function mergeMetadata(
  a: ParsedActorOutput["metadata"],
  b: ParsedActorOutput["metadata"]
): ParsedActorOutput["metadata"] {
  return {
    title: a.title ?? b.title,
    duration: a.duration ?? b.duration,
    thumbnail: a.thumbnail ?? b.thumbnail,
    channel: a.channel ?? b.channel,
    language: a.language ?? b.language,
  };
}

/**
 * Fetches YouTube metadata + timestamped transcript via Apify.
 * - Uses APIFY_PRIMARY_TRANSCRIPT_ACTOR first (default: johnvc/YoutubeTranscripts).
 * - Auto-retries non-English tracks when primary reports available_transcripts.
 * - Automatically falls back to APIFY_FALLBACK_TRANSCRIPT_ACTOR (default: starvibe/youtube-video-transcript)
 *   if primary fails or returns no transcript.
 * - Enforces APIFY_MONTHLY_BUDGET_USD spend guard before every actor call.
 * - Returns a normalized shape ready for saving into projects + transcripts.
 */
export async function fetchYoutubeTranscriptAndMetadata(
  rawUrl: string,
  options: FetchYoutubeOptions = {}
): Promise<NormalizedYoutubeIngest> {
  const parsed = parseYoutubeUrl(rawUrl);
  if (!parsed) {
    throw new YouTubeAccessError(
      "VIDEO_UNAVAILABLE",
      "Please enter a valid YouTube video URL (youtube.com/watch?v=... or youtu.be/...)."
    );
  }

  const { token, primaryActor, fallbackActor } = getApifyConfig();
  const waitSecs = options.waitForFinishSecs ?? 90;
  const preferredLangs = options.preferredLanguage
    ? [options.preferredLanguage.toLowerCase(), "en"]
    : undefined;

  let collectedMetadata: ParsedActorOutput["metadata"] = {
    title: null,
    duration: null,
    thumbnail: null,
    channel: null,
    language: null,
  };

  let primaryError: Error | null = null;

  // ---- 1. PRIMARY ACTOR ----
  try {
    const primaryInput = buildActorInput(
      primaryActor,
      parsed.canonicalUrl,
      preferredLangs
    );
    const primaryRun = await runApifyActor(token, primaryActor, primaryInput, waitSecs);
    let parsedPrimary = parseActorItem(primaryRun.item);
    collectedMetadata = mergeMetadata(parsedPrimary.metadata, collectedMetadata);

    if (parsedPrimary.accessError) {
      throw parsedPrimary.accessError;
    }

    // If primary returned no segments for default language, but listed available native languages
    // (e.g. a non-English video), retry primary once with the best available track (failed attempt was $0).
    if (
      parsedPrimary.segments.length === 0 &&
      parsedPrimary.availableLanguages.length > 0
    ) {
      const manualTrack = parsedPrimary.availableLanguages.find((t) => !t.isGenerated);
      const chosenLang = (manualTrack ?? parsedPrimary.availableLanguages[0]).code;

      const retryInput = buildActorInput(primaryActor, parsed.canonicalUrl, [chosenLang]);
      const retryRun = await runApifyActor(token, primaryActor, retryInput, waitSecs);
      parsedPrimary = parseActorItem(retryRun.item);
      collectedMetadata = mergeMetadata(parsedPrimary.metadata, collectedMetadata);

      if (parsedPrimary.accessError) {
        throw parsedPrimary.accessError;
      }
    }

    if (parsedPrimary.segments.length > 0) {
      return {
        videoId: parsed.videoId,
        title: collectedMetadata.title,
        duration: collectedMetadata.duration,
        thumbnail: collectedMetadata.thumbnail,
        channel: collectedMetadata.channel,
        language: collectedMetadata.language ?? "en",
        segments: parsedPrimary.segments,
        hasTranscript: true,
        actorUsed: primaryActor,
      };
    }
  } catch (err) {
    // Re-throw hard user-actionable errors & budget guard immediately (do not burn fallback credits)
    if (err instanceof YouTubeAccessError || err?.constructor?.name === "ApifyBudgetExceededError") {
      throw err;
    }
    primaryError = err instanceof Error ? err : new Error(String(err));
  }

  // ---- 2. FALLBACK ACTOR ----
  if (fallbackActor && fallbackActor !== primaryActor) {
    try {
      const fallbackInput = buildActorInput(
        fallbackActor,
        parsed.canonicalUrl,
        options.preferredLanguage ? [options.preferredLanguage.toLowerCase()] : undefined
      );
      const fallbackRun = await runApifyActor(token, fallbackActor, fallbackInput, waitSecs);
      const parsedFallback = parseActorItem(fallbackRun.item);
      collectedMetadata = mergeMetadata(parsedFallback.metadata, collectedMetadata);

      if (parsedFallback.accessError) {
        throw parsedFallback.accessError;
      }

      if (parsedFallback.segments.length > 0) {
        return {
          videoId: parsed.videoId,
          title: collectedMetadata.title,
          duration: collectedMetadata.duration,
          thumbnail: collectedMetadata.thumbnail,
          channel: collectedMetadata.channel,
          language: collectedMetadata.language ?? "en",
          segments: parsedFallback.segments,
          hasTranscript: true,
          actorUsed: fallbackActor,
        };
      }

      // Both actors ran cleanly without access errors, and neither found captions:
      // Return metadata with empty segments so caller marks job for Whisper/Groq transcription!
      return {
        videoId: parsed.videoId,
        title: collectedMetadata.title,
        duration: collectedMetadata.duration,
        thumbnail: collectedMetadata.thumbnail,
        channel: collectedMetadata.channel,
        language: collectedMetadata.language,
        segments: [],
        hasTranscript: false,
        actorUsed: `${primaryActor} -> ${fallbackActor}`,
      };
    } catch (fallbackErr) {
      if (
        fallbackErr instanceof YouTubeAccessError ||
        fallbackErr?.constructor?.name === "ApifyBudgetExceededError"
      ) {
        throw fallbackErr;
      }

      // If we already retrieved valid video metadata from primary, degrade gracefully to Whisper/Groq
      if (collectedMetadata.title) {
        return {
          videoId: parsed.videoId,
          title: collectedMetadata.title,
          duration: collectedMetadata.duration,
          thumbnail: collectedMetadata.thumbnail,
          channel: collectedMetadata.channel,
          language: collectedMetadata.language,
          segments: [],
          hasTranscript: false,
          actorUsed: primaryActor,
        };
      }

      throw new ApifyActorError(
        `${primaryActor} | ${fallbackActor}`,
        `Primary error: ${primaryError?.message ?? "no transcript"}; Fallback error: ${
          fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
        }`
      );
    }
  }

  // No fallback configured: return metadata for Whisper/Groq handoff if available
  if (collectedMetadata.title) {
    return {
      videoId: parsed.videoId,
      title: collectedMetadata.title,
      duration: collectedMetadata.duration,
      thumbnail: collectedMetadata.thumbnail,
      channel: collectedMetadata.channel,
      language: collectedMetadata.language,
      segments: [],
      hasTranscript: false,
      actorUsed: primaryActor,
    };
  }

  throw (
    primaryError ??
    new ApifyActorError(primaryActor, "Unable to retrieve video metadata or transcript.")
  );
}
