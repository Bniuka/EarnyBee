import { parseTwitchUrl, type TwitchContentKind } from "../twitch";
import { quickCheckTwitchVideo } from "../twitch-quick-check";
import {
  ApifyActorError,
  ApifyBudgetExceededError,
  TwitchAccessError,
  classifyTwitchAccessError,
} from "./errors";
import { assertWithinApifyBudget } from "./spend-guard";
import type { TranscriptSegment } from "./transcript";

export interface NormalizedTwitchIngest {
  kind: TwitchContentKind;
  videoId: string;
  canonicalUrl: string;
  title: string | null;
  duration: number | null;
  thumbnail: string | null;
  channel: string | null;
  game: string | null;
  language: string | null;
  segments: TranscriptSegment[];
  hasTranscript: boolean;
  truncated: boolean;
  actorUsed: string;
}

export interface FetchTwitchOptions {
  preferredLanguage?: string;
  /** Maximum total wall-clock seconds to wait for Apify transcription before falling back to worker Whisper. */
  waitForFinishSecs?: number;
  /** Optional known duration from free Quick Check (helps size Apify cost & timeout safely). */
  knownDurationSeconds?: number | null;
  /** Number of clips requested (10 / 20 / 50) — helps size hype windows on multi-hour VODs. */
  clipsRequested?: number;
}

export interface TwitchHypeWindow {
  startMinute: number;
  endMinute: number;
  score: number;
}

const TWITCH_PUBLIC_GQL_ENDPOINT = "https://gql.twitch.tv/gql";
const TWITCH_PUBLIC_WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

const HYPE_KEYWORDS = [
  "clip",
  "lol",
  "lmao",
  "omg",
  "wtf",
  "insane",
  "crazy",
  "clutch",
  "kekw",
  "lul",
  "no way",
  "holy",
  "dub",
  "win",
  "gg",
  "bro",
  "w ",
  "www",
  "pog",
  "goat",
];

/**
 * Pure helper: selects up to `windowCount` non-overlapping peak windows of `windowMinutes`
 * each from scored chat probe points (with evenly spaced fallback if chat is empty/disabled).
 */
export function selectTwitchHypeWindows(
  durationSeconds: number,
  probes: ReadonlyArray<{ offsetSec: number; score: number }>,
  windowCount: number,
  windowMinutes: number
): TwitchHypeWindow[] {
  const totalMinutes = Math.max(1, Math.ceil(durationSeconds / 60));
  const winLen = Math.max(5, Math.min(totalMinutes, Math.round(windowMinutes)));
  const count = Math.max(1, Math.min(4, Math.round(windowCount)));

  if (totalMinutes <= winLen) {
    return [{ startMinute: 0, endMinute: totalMinutes, score: 1 }];
  }

  const chosen: TwitchHypeWindow[] = [];
  const sortedProbes = [...probes]
    .filter((p) => Number.isFinite(p.offsetSec) && p.score > 0)
    .sort((a, b) => b.score - a.score);

  for (const probe of sortedProbes) {
    if (chosen.length >= count) break;
    const centerMin = Math.floor(probe.offsetSec / 60);
    let startMin = Math.max(0, centerMin - Math.floor(winLen / 2));
    let endMin = Math.min(totalMinutes, startMin + winLen);
    startMin = Math.max(0, endMin - winLen);

    const overlaps = chosen.some(
      (existing) => startMin < existing.endMinute && endMin > existing.startMinute
    );
    if (!overlaps) {
      chosen.push({ startMinute: startMin, endMinute: endMin, score: probe.score });
    }
  }

  // Fill any remaining slots with evenly spaced windows across the VOD (e.g. if chat is disabled)
  if (chosen.length < count) {
    const stride = totalMinutes / (count + 1);
    for (let i = 1; i <= count && chosen.length < count; i++) {
      const centerMin = Math.floor(stride * i);
      let startMin = Math.max(0, centerMin - Math.floor(winLen / 2));
      let endMin = Math.min(totalMinutes, startMin + winLen);
      startMin = Math.max(0, endMin - winLen);
      const overlaps = chosen.some(
        (existing) => startMin < existing.endMinute && endMin > existing.startMinute
      );
      if (!overlaps) {
        chosen.push({ startMinute: startMin, endMinute: endMin, score: 0.01 });
      }
    }
  }

  return chosen.sort((a, b) => a.startMinute - b.startMinute);
}

/**
 * Free (~1s, $0 Apify spend) batched Twitch GQL chat-replay probe across 24 points
 * of a long Twitch VOD to locate the highest chat-activity & hype-word windows.
 */
export async function detectTwitchHypeWindows(
  vodId: string,
  durationSeconds: number,
  windowCount: number,
  windowMinutes: number
): Promise<TwitchHypeWindow[]> {
  const probeCount = 24;
  const query =
    "query($id: ID!, $offset: Int) { video(id: $id) { comments(contentOffsetSeconds: $offset) { edges { node { contentOffsetSeconds message { fragments { text } } } } } } }";

  const batch = Array.from({ length: probeCount }, (_, idx) => ({
    query,
    variables: {
      id: vodId,
      offset: Math.max(
        30,
        Math.floor((durationSeconds * (idx + 0.5)) / probeCount)
      ),
    },
  }));

  const probes: Array<{ offsetSec: number; score: number }> = [];
  try {
    const res = await fetch(TWITCH_PUBLIC_GQL_ENDPOINT, {
      method: "POST",
      headers: {
        "Client-ID": TWITCH_PUBLIC_WEB_CLIENT_ID,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });

    if (res.ok) {
      const results = (await res.json()) as Array<{
        data?: {
          video?: {
            comments?: {
              edges?: Array<{
                node?: {
                  contentOffsetSeconds?: number;
                  message?: { fragments?: Array<{ text?: string }> };
                };
              }>;
            };
          };
        };
      }>;

      if (Array.isArray(results)) {
        for (const item of results) {
          const edges = item?.data?.video?.comments?.edges ?? [];
          if (edges.length < 2) continue;
          const firstOffset = Number(edges[0]?.node?.contentOffsetSeconds ?? NaN);
          const lastOffset = Number(
            edges[edges.length - 1]?.node?.contentOffsetSeconds ?? NaN
          );
          if (!Number.isFinite(firstOffset) || !Number.isFinite(lastOffset)) continue;

          const span = Math.max(1, lastOffset - firstOffset);
          const rate = edges.length / span;
          let hypeHits = 0;
          for (const edge of edges) {
            const txt = (edge?.node?.message?.fragments ?? [])
              .map((f) => f.text ?? "")
              .join(" ")
              .toLowerCase();
            if (HYPE_KEYWORDS.some((kw) => txt.includes(kw))) {
              hypeHits++;
            }
          }
          const score = rate * (1 + hypeHits / Math.max(1, edges.length));
          probes.push({
            offsetSec: Math.round((firstOffset + lastOffset) / 2),
            score,
          });
        }
      }
    }
  } catch {
    // Non-fatal: selectTwitchHypeWindows falls back cleanly to evenly spaced windows
  }

  return selectTwitchHypeWindows(
    durationSeconds,
    probes,
    windowCount,
    windowMinutes
  );
}

export const DEFAULT_TWITCH_TRANSCRIPT_ACTOR = "stackrelay/twitch-vod-transcript";
export const DEFAULT_TWITCH_METADATA_ACTOR = "khadinakbar/twitch-videos-scraper";
const DEFAULT_TWITCH_MAX_RUN_CHARGE_USD = 0.75;
const APIFY_POLL_SLICE_SECS = 60;

interface ParsedTwitchActorOutput {
  metadata: {
    title: string | null;
    duration: number | null;
    thumbnail: string | null;
    channel: string | null;
    game: string | null;
    language: string | null;
  };
  segments: TranscriptSegment[];
  truncated: boolean;
  accessError: TwitchAccessError | null;
  rawErrorMessage: string | null;
}

function toApifyApiActorId(actorId: string): string {
  return actorId.replace("/", "~");
}

function getTwitchApifyConfig() {
  const token = process.env.APIFY_API_TOKEN?.trim() || "";
  const transcriptActor =
    process.env.APIFY_TWITCH_TRANSCRIPT_ACTOR?.trim() ||
    DEFAULT_TWITCH_TRANSCRIPT_ACTOR;
  const metadataActor =
    process.env.APIFY_TWITCH_METADATA_ACTOR?.trim() ||
    DEFAULT_TWITCH_METADATA_ACTOR;

  const rawMaxCharge = process.env.APIFY_TWITCH_MAX_RUN_CHARGE_USD;
  const parsedMaxCharge = rawMaxCharge ? Number.parseFloat(rawMaxCharge) : NaN;
  const maxRunChargeUsd =
    Number.isFinite(parsedMaxCharge) && parsedMaxCharge > 0
      ? parsedMaxCharge
      : DEFAULT_TWITCH_MAX_RUN_CHARGE_USD;

  return { token, transcriptActor, metadataActor, maxRunChargeUsd };
}

function parseNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    return Math.round(val);
  }
  if (typeof val === "string" && val.trim()) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return null;
}

function extractIsoLanguage(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "auto" || trimmed === "unknown") return null;
  const match = trimmed.match(/^([a-z]{2})(?:[-_][a-z0-9]+)?$/);
  return match ? match[1] : trimmed.slice(0, 10);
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
      endVal =
        Number.isFinite(durVal) && durVal > 0 ? startVal + durVal : startVal + 0.5;
    }

    result.push({
      text,
      start: Number(startVal.toFixed(3)),
      end: Number(endVal.toFixed(3)),
    });
  }

  return result;
}

function normalizeThumb(val: unknown): string | null {
  if (typeof val !== "string" || !val.trim()) return null;
  return val
    .trim()
    .replace(/%\{width\}|\{width\}/gi, "640")
    .replace(/%\{height\}|\{height\}/gi, "360");
}

/**
 * Parses a single dataset item returned by `stackrelay/twitch-vod-transcript`
 * or `khadinakbar/twitch-videos-scraper` into normalized metadata + segments.
 */
export function parseTwitchActorItem(
  item: Record<string, unknown> | null
): ParsedTwitchActorOutput {
  if (!item) {
    return {
      metadata: {
        title: null,
        duration: null,
        thumbnail: null,
        channel: null,
        game: null,
        language: null,
      },
      segments: [],
      truncated: false,
      accessError: null,
      rawErrorMessage: "Actor returned empty dataset",
    };
  }

  const title =
    (typeof item.title === "string" && item.title.trim()) || null;

  const duration =
    parseNumber(item.duration_seconds) ??
    parseNumber(item.durationSeconds) ??
    parseNumber(item.lengthSeconds) ??
    parseNumber(item.transcribed_seconds);

  const thumbnail =
    normalizeThumb(item.thumbnail) ??
    normalizeThumb(item.thumbnailUrl) ??
    normalizeThumb(item.thumbnail_url) ??
    normalizeThumb(item.previewThumbnailURL);

  const channel =
    (typeof item.streamer === "string" && item.streamer.trim()) ||
    (typeof item.channelDisplayName === "string" && item.channelDisplayName.trim()) ||
    (typeof item.channelLogin === "string" && item.channelLogin.trim()) ||
    (typeof item.channel_name === "string" && item.channel_name.trim()) ||
    (typeof item.broadcaster === "string" && item.broadcaster.trim()) ||
    null;

  const game =
    (typeof item.game === "string" && item.game.trim()) ||
    (typeof item.gameName === "string" && item.gameName.trim()) ||
    null;

  const language =
    extractIsoLanguage(item.language) ??
    extractIsoLanguage(item.language_code);

  const segments = normalizeSegments(
    item.segments ?? item.timestamped ?? item.transcript ?? item.subtitles
  );

  const truncated = Boolean(item.truncated);

  const rawErrorType =
    (typeof item.error_type === "string" && item.error_type) ||
    (typeof item.errorCode === "string" && item.errorCode) ||
    (typeof item.status === "string" &&
    item.status !== "success" &&
    item.status !== "RECORDED" &&
    item.status !== "published"
      ? item.status
      : null);

  const rawErrorMessage =
    (typeof item.error_message === "string" && item.error_message) ||
    (typeof item.error === "string" && item.error) ||
    (item.status === "error" && typeof item.message === "string"
      ? item.message
      : null);

  const accessError =
    rawErrorType || rawErrorMessage
      ? classifyTwitchAccessError(rawErrorType, rawErrorMessage)
      : null;

  return {
    metadata: { title, duration, thumbnail, channel, game, language },
    segments,
    truncated,
    accessError,
    rawErrorMessage,
  };
}

/**
 * Builds the exact verified Apify input payload for supported Twitch actors.
 */
export function buildTwitchActorInput(
  actorId: string,
  canonicalUrl: string,
  options: {
    language?: string;
    startMinute?: number;
    endMinute?: number;
    maxDurationMinutes?: number;
  } = {}
): Record<string, unknown> {
  const lower = actorId.toLowerCase();

  // Primary actor: stackrelay/twitch-vod-transcript
  if (lower.includes("twitch-vod-transcript")) {
    const cleanLang =
      options.language && /^[a-z]{2}$/i.test(options.language.trim())
        ? options.language.trim().toLowerCase()
        : "auto";
    const startMin = Math.max(0, Math.floor(options.startMinute ?? 0));
    const endMin =
      typeof options.endMinute === "number" &&
      Number.isFinite(options.endMinute) &&
      options.endMinute > startMin
        ? Math.ceil(options.endMinute)
        : undefined;
    const windowSpan = endMin !== undefined ? endMin - startMin : undefined;
    return {
      videoUrls: [canonicalUrl],
      startMinute: startMin,
      ...(endMin !== undefined ? { endMinute: endMin } : {}),
      maxDurationMinutes: Math.max(
        1,
        Math.min(
          600,
          Math.round(options.maxDurationMinutes ?? windowSpan ?? 120)
        )
      ),
      language: cleanLang,
      proxyConfiguration: {
        useApifyProxy: true,
        apifyProxyGroups: [],
      },
    };
  }

  // Fallback metadata actor: khadinakbar/twitch-videos-scraper (VODs)
  if (lower.includes("twitch-videos-scraper")) {
    return {
      videoUrls: [canonicalUrl],
      maxTotalVideos: 1,
      includeChapters: false,
    };
  }

  // Generic Twitch actor payload
  return {
    videoUrls: [canonicalUrl],
    urls: [{ url: canonicalUrl }],
    url: canonicalUrl,
  };
}

interface ApifyRunData {
  id?: string;
  status?: string;
  defaultDatasetId?: string;
  statusMessage?: string;
}

async function runApifyTwitchActor(params: {
  token: string;
  actorId: string;
  input: Record<string, unknown>;
  maxRunChargeUsd: number;
  memoryMbytes?: number;
  waitForFinishSecs: number;
}): Promise<{ item: Record<string, unknown> | null; actorId: string }> {
  const { token, actorId, input, maxRunChargeUsd, memoryMbytes, waitForFinishSecs } =
    params;

  const spend = await assertWithinApifyBudget(token);
  const effectiveMaxCharge = Number(
    Math.min(maxRunChargeUsd, spend.remainingUsd).toFixed(4)
  );
  if (effectiveMaxCharge < 0.005) {
    throw new ApifyBudgetExceededError(spend.currentUsageUsd, spend.monthlyBudgetUsd);
  }

  const apiActorId = toApifyApiActorId(actorId);
  const firstSlice = Math.min(APIFY_POLL_SLICE_SECS, Math.max(10, waitForFinishSecs));
  const runUrl = new URL(`https://api.apify.com/v2/acts/${apiActorId}/runs`);
  runUrl.searchParams.set("waitForFinish", String(firstSlice));
  runUrl.searchParams.set("maxTotalChargeUsd", String(effectiveMaxCharge));
  if (memoryMbytes && memoryMbytes >= 256) {
    runUrl.searchParams.set("memory", String(memoryMbytes));
  }

  const startMs = Date.now();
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

  const runJson = (await runRes.json()) as { data?: ApifyRunData };
  let run = runJson.data;

  // Poll Apify run until completion if it is still RUNNING / READY after the first 60s wait slice
  while (
    run?.id &&
    (run.status === "RUNNING" || run.status === "READY") &&
    Date.now() - startMs < waitForFinishSecs * 1000
  ) {
    const remainingSecs = Math.max(
      5,
      Math.ceil((waitForFinishSecs * 1000 - (Date.now() - startMs)) / 1000)
    );
    const pollSlice = Math.min(APIFY_POLL_SLICE_SECS, remainingSecs);
    const pollRes = await fetch(
      `https://api.apify.com/v2/actor-runs/${run.id}?waitForFinish=${pollSlice}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      }
    );
    if (!pollRes.ok) {
      break;
    }
    const pollJson = (await pollRes.json()) as { data?: ApifyRunData };
    if (pollJson.data) {
      run = pollJson.data;
    }
  }

  if (!run?.defaultDatasetId) {
    throw new ApifyActorError(actorId, "Actor run response missing defaultDatasetId.");
  }

  if (run.status !== "SUCCEEDED") {
    throw new ApifyActorError(
      actorId,
      `Actor run did not succeed (status: ${run.status ?? "UNKNOWN"}${
        run.statusMessage ? ` — ${run.statusMessage}` : ""
      }).`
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
  primary: ParsedTwitchActorOutput["metadata"],
  fallback: ParsedTwitchActorOutput["metadata"]
): ParsedTwitchActorOutput["metadata"] {
  return {
    title: primary.title ?? fallback.title,
    duration: primary.duration ?? fallback.duration,
    thumbnail: primary.thumbnail ?? fallback.thumbnail,
    channel: primary.channel ?? fallback.channel,
    game: primary.game ?? fallback.game,
    language: primary.language ?? fallback.language,
  };
}

/**
 * Fetches Twitch VOD / Clip metadata + AI timestamped transcript via Apify:
 *  1. Primary: `stackrelay/twitch-vod-transcript` (Whisper large-v3, VOD-absolute timestamps,
 *     2048 MB memory, works on both public VODs & clips, $0 on failed videos).
 *  2. Fallback metadata: `khadinakbar/twitch-videos-scraper` (for VODs) + free Twitch GQL
 *     quick check -> hands off gracefully to Python worker Groq Whisper (`hasTranscript: false`)
 *     if Apify transcription times out, hits per-run cap, or returns empty segments.
 */
export async function fetchTwitchTranscriptAndMetadata(
  rawUrl: string,
  options: FetchTwitchOptions = {}
): Promise<NormalizedTwitchIngest> {
  const parsed = parseTwitchUrl(rawUrl);
  if (!parsed) {
    throw new TwitchAccessError(
      "TWITCH_UNAVAILABLE",
      "Please enter a valid Twitch VOD or Clip URL (twitch.tv/videos/... or clips.twitch.tv/...)."
    );
  }

  const { token, transcriptActor, metadataActor, maxRunChargeUsd } =
    getTwitchApifyConfig();
  const waitSecs = options.waitForFinishSecs ?? 180;

  let collectedMetadata: ParsedTwitchActorOutput["metadata"] = {
    title: null,
    duration: options.knownDurationSeconds ?? null,
    thumbnail: null,
    channel: parsed.channelHint,
    game: null,
    language: null,
  };

  let canonicalUrl = parsed.canonicalUrl;

  // Pre-seed free Twitch GQL metadata (fast ~50ms, 0 Apify spend) so we immediately catch
  // deleted/expired VODs/clips before spending a cent on Apify.
  try {
    const qc = await quickCheckTwitchVideo(parsed.canonicalUrl);
    canonicalUrl = qc.canonicalUrl;
    collectedMetadata = mergeMetadata(
      {
        title: qc.title,
        duration: qc.durationSeconds,
        thumbnail: qc.thumbnailUrl,
        channel: qc.channelName,
        game: qc.gameName,
        language: null,
      },
      collectedMetadata
    );
  } catch (err) {
    const classified = classifyTwitchAccessError(
      null,
      err instanceof Error ? err.message : String(err)
    );
    if (classified) throw classified;
  }

  // Compute safe maxDurationMinutes cap for stackrelay/twitch-vod-transcript based on per-run budget
  // ($0.005 base + $0.005/min on free plan)
  const budgetAffordableMinutes = Math.max(
    10,
    Math.min(600, Math.floor((Math.max(0.06, maxRunChargeUsd) - 0.005) / 0.005))
  );
  const videoMinutes =
    collectedMetadata.duration && collectedMetadata.duration > 0
      ? Math.ceil(collectedMetadata.duration / 60)
      : null;

  // Full VOD fits comfortably within budget AND fast wall-clock window (<= 90 min)
  const canTranscribeFullVodOnApify =
    videoMinutes === null ||
    videoMinutes <= Math.min(90, budgetAffordableMinutes);

  let primaryError: Error | null = null;

  // ---- 1. PRIMARY APIFY ACTOR: stackrelay/twitch-vod-transcript ----
  if (token && canTranscribeFullVodOnApify) {
    try {
      const input = buildTwitchActorInput(transcriptActor, canonicalUrl, {
        language: options.preferredLanguage,
        startMinute: 0,
        maxDurationMinutes: Math.min(
          budgetAffordableMinutes,
          videoMinutes ? Math.max(5, videoMinutes + 5) : 90
        ),
      });

      const run = await runApifyTwitchActor({
        token,
        actorId: transcriptActor,
        input,
        maxRunChargeUsd,
        memoryMbytes: 2048,
        waitForFinishSecs: waitSecs,
      });

      const parsedPrimary = parseTwitchActorItem(run.item);
      collectedMetadata = mergeMetadata(parsedPrimary.metadata, collectedMetadata);

      if (parsedPrimary.accessError) {
        throw parsedPrimary.accessError;
      }

      if (parsedPrimary.segments.length > 0) {
        return {
          kind: parsed.kind,
          videoId: parsed.videoId,
          canonicalUrl,
          title: collectedMetadata.title,
          duration: collectedMetadata.duration,
          thumbnail: collectedMetadata.thumbnail,
          channel: collectedMetadata.channel,
          game: collectedMetadata.game,
          language: collectedMetadata.language ?? options.preferredLanguage ?? "en",
          segments: parsedPrimary.segments,
          hasTranscript: true,
          truncated: parsedPrimary.truncated,
          actorUsed: transcriptActor,
        };
      }
    } catch (err) {
      if (err instanceof TwitchAccessError) {
        throw err;
      }
      primaryError = err instanceof Error ? err : new Error(String(err));
    }
  } else if (
    token &&
    parsed.kind === "vod" &&
    collectedMetadata.duration &&
    collectedMetadata.duration > 0 &&
    transcriptActor.toLowerCase().includes("twitch-vod-transcript")
  ) {
    // ---- 1B. LONG TWITCH VOD (>90 min, e.g. 3–12h stream): Chat-Hype Windowed Parallel Apify Runs ----
    // Scans Twitch's free chat replay in ~1s to pick the top 2–3 highest-hype windows across the
    // entire stream, then transcribes them in parallel with VOD-absolute timestamps (~35–55s total).
    try {
      const clipsReq = Math.max(10, Math.min(50, options.clipsRequested ?? 20));
      const windowCount = clipsReq >= 40 ? 3 : 2;
      const maxTotalMinutes = Math.min(
        Math.max(30, budgetAffordableMinutes - windowCount * 2),
        clipsReq >= 40 ? 75 : clipsReq >= 20 ? 50 : 36
      );
      const windowMinutes = Math.max(
        12,
        Math.min(30, Math.floor(maxTotalMinutes / windowCount))
      );

      const hypeWindows = await detectTwitchHypeWindows(
        parsed.videoId,
        collectedMetadata.duration,
        windowCount,
        windowMinutes
      );

      const perWindowChargeCap = Number(
        Math.max(
          0.08,
          Math.min(maxRunChargeUsd / Math.max(1, hypeWindows.length), 0.3)
        ).toFixed(4)
      );

      const windowResults = await Promise.allSettled(
        hypeWindows.map(async (win) => {
          const input = buildTwitchActorInput(transcriptActor, canonicalUrl, {
            language: options.preferredLanguage,
            startMinute: win.startMinute,
            endMinute: win.endMinute,
            maxDurationMinutes: win.endMinute - win.startMinute + 2,
          });
          const run = await runApifyTwitchActor({
            token,
            actorId: transcriptActor,
            input,
            maxRunChargeUsd: perWindowChargeCap,
            memoryMbytes: 2048,
            waitForFinishSecs: Math.min(150, waitSecs),
          });
          return parseTwitchActorItem(run.item);
        })
      );

      const mergedSegments: TranscriptSegment[] = [];
      let detectedLang: string | null = null;

      for (const settled of windowResults) {
        if (settled.status === "fulfilled") {
          const parsedWin = settled.value;
          collectedMetadata = mergeMetadata(parsedWin.metadata, collectedMetadata);
          if (parsedWin.accessError) {
            throw parsedWin.accessError;
          }
          if (parsedWin.metadata.language && !detectedLang) {
            detectedLang = parsedWin.metadata.language;
          }
          mergedSegments.push(...parsedWin.segments);
        } else if (settled.reason instanceof TwitchAccessError) {
          throw settled.reason;
        } else if (!primaryError) {
          primaryError =
            settled.reason instanceof Error
              ? settled.reason
              : new Error(String(settled.reason));
        }
      }

      if (mergedSegments.length > 0) {
        // Sort chronologically and remove any duplicate timestamps across windows
        mergedSegments.sort((a, b) => a.start - b.start || a.end - b.end);
        const deduped: TranscriptSegment[] = [];
        for (const seg of mergedSegments) {
          const prev = deduped[deduped.length - 1];
          if (prev && Math.abs(prev.start - seg.start) < 0.25 && prev.text === seg.text) {
            continue;
          }
          deduped.push(seg);
        }

        return {
          kind: parsed.kind,
          videoId: parsed.videoId,
          canonicalUrl,
          title: collectedMetadata.title,
          duration: collectedMetadata.duration,
          thumbnail: collectedMetadata.thumbnail,
          channel: collectedMetadata.channel,
          game: collectedMetadata.game,
          language: detectedLang ?? collectedMetadata.language ?? options.preferredLanguage ?? "en",
          segments: deduped,
          hasTranscript: true,
          truncated: true,
          actorUsed: `${transcriptActor} (${hypeWindows.length} hype windows)`,
        };
      }
    } catch (err) {
      if (err instanceof TwitchAccessError) {
        throw err;
      }
      primaryError = err instanceof Error ? err : new Error(String(err));
    }
  }

  // ---- 2. FALLBACK APIFY METADATA ACTOR (VODs only): khadinakbar/twitch-videos-scraper ----
  if (
    token &&
    parsed.kind === "vod" &&
    metadataActor &&
    metadataActor !== transcriptActor &&
    (!collectedMetadata.title || !collectedMetadata.duration)
  ) {
    try {
      const metaInput = buildTwitchActorInput(metadataActor, canonicalUrl);
      const metaRun = await runApifyTwitchActor({
        token,
        actorId: metadataActor,
        input: metaInput,
        maxRunChargeUsd: 0.05,
        memoryMbytes: 256,
        waitForFinishSecs: 45,
      });
      const parsedMeta = parseTwitchActorItem(metaRun.item);
      collectedMetadata = mergeMetadata(parsedMeta.metadata, collectedMetadata);

      if (parsedMeta.accessError) {
        throw parsedMeta.accessError;
      }

      return {
        kind: parsed.kind,
        videoId: parsed.videoId,
        canonicalUrl,
        title: collectedMetadata.title,
        duration: collectedMetadata.duration,
        thumbnail: collectedMetadata.thumbnail,
        channel: collectedMetadata.channel,
        game: collectedMetadata.game,
        language: collectedMetadata.language,
        segments: [],
        hasTranscript: false,
        truncated: false,
        actorUsed: `${transcriptActor} -> ${metadataActor}`,
      };
    } catch (fallbackErr) {
      if (fallbackErr instanceof TwitchAccessError) {
        throw fallbackErr;
      }
      // Non-fatal if we already have valid Twitch GQL metadata
    }
  }

  // ---- 3. GRACEFUL HANDOFF TO WORKER GROQ WHISPER ----
  if (collectedMetadata.title) {
    return {
      kind: parsed.kind,
      videoId: parsed.videoId,
      canonicalUrl,
      title: collectedMetadata.title,
      duration: collectedMetadata.duration,
      thumbnail: collectedMetadata.thumbnail,
      channel: collectedMetadata.channel,
      game: collectedMetadata.game,
      language: collectedMetadata.language,
      segments: [],
      hasTranscript: false,
      truncated: false,
      actorUsed: primaryError
        ? `${transcriptActor} (fallback: worker-whisper)`
        : !canTranscribeFullVodOnApify
          ? "worker-whisper (long-vod)"
          : "twitch-gql -> worker-whisper",
    };
  }

  if (primaryError instanceof ApifyBudgetExceededError) {
    throw primaryError;
  }

  throw (
    primaryError ??
    new ApifyActorError(
      transcriptActor,
      "Unable to retrieve Twitch video metadata or transcript."
    )
  );
}
