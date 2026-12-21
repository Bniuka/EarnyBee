import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import type { ClipDurationSeconds, MomentType } from "@/lib/pricing";

export const CLIP_CATEGORIES = [
  "exciting",
  "emotional_life_lesson",
  "hard_life_lesson",
  "emotional",
  "funny",
  "surprising",
  "story",
  "insight",
  "normal",
] as const;

export type ClipCategory = (typeof CLIP_CATEGORIES)[number];

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptSegmentInput {
  text: string;
  start: number;
  end: number;
  words?: TranscriptWord[];
}

export interface SelectedClip {
  start_time: number;
  end_time: number;
  score: number;
  category: ClipCategory;
  hook_line: string;
  hook_title: string;
  moral_summary: string | null;
  reason: string;
  virality_reasons: string[];
}

export interface SelectClipsOptions {
  /** Total video duration in seconds (derived from transcript end if omitted). */
  durationSeconds?: number | null;
  videoTitle?: string | null;
  language?: string | null;
  /** Target clip duration chosen by user (20s / 40s / 60s). */
  targetDurationSeconds?: ClipDurationSeconds;
  /** Moment focus filter — modifies ONLY the Gemini selection prompt. */
  momentType?: MomentType;
  /**
   * When true (default): Prioritize Best Moments (flexible length around target, skips weak filler).
   * When false: Strict Count & Length mode (tight window around target duration & fills exact requested count).
   */
  prioritizeBestMoments?: boolean;
  /** Override GEMINI_MODEL env variable. */
  model?: string;
}

export interface SelectClipsResult {
  clips: SelectedClip[];
  meta: {
    model: string;
    clipsRequested: number;
    pass1CandidateCount: number;
    pass2Retries: number;
    videoDurationSeconds: number;
  };
}

export interface DurationBounds {
  target: number;
  idealMin: number;
  idealMax: number;
  min: number;
  max: number;
}

export function getClipDurationBounds(
  targetSeconds: ClipDurationSeconds = 40,
  prioritizeBestMoments = true
): DurationBounds {
  if (prioritizeBestMoments) {
    switch (targetSeconds) {
      case 20:
        return { target: 20, idealMin: 18, idealMax: 28, min: 15, max: 35 };
      case 60:
        return { target: 60, idealMin: 48, idealMax: 64, min: 38, max: 70 };
      case 40:
      default:
        return { target: 40, idealMin: 32, idealMax: 48, min: 24, max: 56 };
    }
  }
  // Strict mode: tight window centered directly around the user's chosen length
  switch (targetSeconds) {
    case 20:
      return { target: 20, idealMin: 17, idealMax: 24, min: 15, max: 26 };
    case 60:
      return { target: 60, idealMin: 52, idealMax: 64, min: 48, max: 68 };
    case 40:
    default:
      return { target: 40, idealMin: 35, idealMax: 45, min: 32, max: 48 };
  }
}

const MIN_CLIP_SECONDS = 15;
const MAX_CLIP_SECONDS = 70;
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_FALLBACK_GEMINI_MODEL = "gemini-3.6-flash";
const GEMINI_REQUEST_TIMEOUT_MS = 45_000;
const MAX_PASS1_CHUNK_CHARS = 180_000; // ~45k-50k tokens max per Pass 1 call (well below 250k TPM Free Tier cap)
const PASS2_FULL_TRANSCRIPT_CHAR_LIMIT = 40_000; // Above this, Pass 2 sends only focused excerpts around Pass 1 candidates
const CHUNK_OVERLAP_SECONDS = 60;
const SAFE_MODEL_TPM_BUDGET = 175_000;
const MAX_RATE_LIMIT_WAIT_MS = 25_000;

export class GeminiQuotaExceededError extends Error {
  readonly retryAfterSeconds: number | null;

  constructor(message: string, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = "GeminiQuotaExceededError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class GeminiOverloadedError extends Error {
  readonly retryAfterSeconds: number | null;

  constructor(message: string, retryAfterSeconds: number | null = 10) {
    super(message);
    this.name = "GeminiOverloadedError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const selectedClipSchema = z.object({
  start_time: z.number().min(0),
  end_time: z.number().positive(),
  score: z.number().min(0).max(100),
  category: z.enum(CLIP_CATEGORIES),
  hook_line: z.string().trim().min(1),
  hook_title: z.string().trim().min(1),
  moral_summary: z.string().trim().min(1).nullable(),
  reason: z.string().trim().min(1),
  virality_reasons: z.array(z.string().trim().min(1)).min(1).max(6),
});

const clipsResponseSchema = z.object({
  clips: z.array(selectedClipSchema),
});

/**
 * JSON Schema passed to Gemini's `responseJsonSchema` to guarantee
 * strict structured JSON output matching SelectedClip[].
 */
const GEMINI_CLIPS_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["clips"],
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "start_time",
          "end_time",
          "score",
          "category",
          "hook_line",
          "hook_title",
          "moral_summary",
          "reason",
          "virality_reasons",
        ],
        properties: {
          start_time: {
            type: "number",
            description: "Clip start timestamp in seconds, aligned to a sentence start.",
          },
          end_time: {
            type: "number",
            description:
              "Clip end timestamp in seconds, aligned to a sentence end (20 to 60 seconds after start_time).",
          },
          score: {
            type: "number",
            minimum: 0,
            maximum: 100,
            description: "Virality and quality score from 0 to 100.",
          },
          category: {
            type: "string",
            enum: [...CLIP_CATEGORIES],
            description: "Primary category of the moment.",
          },
          hook_line: {
            type: "string",
            description:
              "Exact opening line from the first 3 seconds of the clip that grabs viewer attention.",
          },
          hook_title: {
            type: "string",
            description:
              "Viral short-form headline (5-11 words) describing the exact dramatic, funny, or high-stakes moment in concrete language so it works both as a top video headline AND when read aloud by an AI narrator (e.g. 'Streamer Gets Punched In The Face' or 'Millionaire Gives 9-5 Worker The Deal of a Lifetime'). No emojis or hashtags.",
          },
          moral_summary: {
            type: ["string", "null"],
            description:
              "One-line lesson or takeaway of the moment, or null if purely comedic/entertainment.",
          },
          reason: {
            type: "string",
            description: "Concise explanation of why this moment stands alone and performs well.",
          },
          virality_reasons: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: 5,
            description: "Short bullet points explaining why viewers will watch, share, or comment.",
          },
        },
      },
    },
  },
};

function buildHardRules(
  bounds: DurationBounds,
  prioritizeBestMoments: boolean,
  achievableCount: number
): string {
  const countRule = prioritizeBestMoments
    ? "- Return fewer clips rather than padding with weak moments if not enough strong material exists."
    : `- STRICT COUNT MODE: Return EXACTLY ${achievableCount} non-overlapping clips covering the strongest moments across the video. Do NOT stop early when ${achievableCount} non-overlapping clips fit in the video.`;

  const lengthRule = prioritizeBestMoments
    ? `- Length MUST be between ${bounds.min} and ${bounds.max} seconds (ideal: ${bounds.idealMin} to ${bounds.idealMax} seconds, centered around the user's ${bounds.target}s choice).`
    : `- STRICT LENGTH MODE: Every clip MUST be tightly around ${bounds.target}s — strictly between ${bounds.min} and ${bounds.max} seconds (ideal: ${bounds.idealMin} to ${bounds.idealMax} seconds).`;

  return `
WHAT COUNTS AS A BEST MOMENT (rank by these):
1. exciting: high energy, a big reveal, a dramatic turn, conflict, a shocking fact
2. emotional_life_lesson: a life lesson about humanity, life, relationships, family, empathy, healing, or heart-centered wisdom
3. hard_life_lesson: a life lesson about business, psychology, biology, science, technical mastery, discipline, money, strategy, or hard truths
4. emotional: vulnerable, inspiring, or powerful personal stories
5. surprising: a bold claim, myth-busting, contrarian or unexpected opinion
6. story: a mini story with setup, tension, and payoff
7. funny: strong punchlines and memorable jokes
8. insight: a specific tip or how-to that gives instant practical value
9. normal: fallback category when a strong clip does not clearly fit any of the specialized categories above

HARD RULES (STRICTLY ENFORCED):
- Each clip must make complete sense on its own, with zero missing context.
- Start right where the hook is: the first 3 seconds MUST grab attention (a question, a bold statement, or a cliffhanger).
- End on a finished thought or payoff — NEVER mid-sentence.
- Cut ONLY at sentence boundaries using the exact timestamps provided in the transcript.
${lengthRule}
- NO overlapping clips (start_time of any clip must be >= end_time of any earlier clip) and NO near-duplicate ideas.
- SKIP intros, outros, "welcome back", sponsor reads, ad breaks, small talk, and filler.
${countRule}
- Mix categories where possible, but quality ALWAYS comes before variety.
- Write every hook_title like a top viral clipping creator (5-11 words, plain concrete action/payoff with instant curiosity gap, e.g. "Streamer Gets Punched In The Face" or "Watch This Millionaire Give A 9-5 Worker The Deal Of A Lifetime"). Make it sound natural both as an on-screen headline and spoken aloud by a narrator; avoid hashtags, quotes, or emojis.
`.trim();
}

function formatCompactSec(sec: number): string {
  const rounded = Number(sec.toFixed(1));
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Formats transcript segments cleanly for Gemini prompts.
 * For long videos (>60 segments), merges consecutive micro-segments into ~12-16s
 * sentence-grouped blocks to cut timestamp token overhead by ~45-55% without losing
 * a single spoken word (exact boundaries are still snapped against raw segments).
 */
export function formatTranscriptForPrompt(
  segments: TranscriptSegmentInput[]
): string {
  if (segments.length <= 60) {
    return segments
      .map((seg) => {
        const cleanText = seg.text.replace(/\s+/g, " ").trim();
        if (!cleanText) return "";
        return `[${formatCompactSec(seg.start)}-${formatCompactSec(seg.end)}] ${cleanText}`;
      })
      .filter(Boolean)
      .join("\n");
  }

  const lines: string[] = [];
  let blockStart = 0;
  let blockEnd = 0;
  let blockText = "";

  const flush = () => {
    if (blockText) {
      lines.push(`[${formatCompactSec(blockStart)}-${formatCompactSec(blockEnd)}] ${blockText}`);
      blockText = "";
    }
  };

  for (const seg of segments) {
    const cleanText = seg.text.replace(/\s+/g, " ").trim();
    if (!cleanText) continue;

    if (!blockText) {
      blockStart = seg.start;
      blockEnd = seg.end;
      blockText = cleanText;
      continue;
    }

    const gap = seg.start - blockEnd;
    const nextDuration = seg.end - blockStart;
    const nextLen = blockText.length + 1 + cleanText.length;
    const endsSentence = /[.!?]["')\]]*$/.test(blockText);

    if (
      gap > 2.0 ||
      nextDuration > 16 ||
      nextLen > 280 ||
      (endsSentence && blockEnd - blockStart >= 6)
    ) {
      flush();
      blockStart = seg.start;
      blockEnd = seg.end;
      blockText = cleanText;
    } else {
      blockEnd = Math.max(blockEnd, seg.end);
      blockText = `${blockText} ${cleanText}`;
    }
  }
  flush();

  return lines.join("\n");
}

export interface TranscriptChunk {
  index: number;
  startSec: number;
  endSec: number;
  formattedText: string;
}

/**
 * Splits a long transcript into time-contiguous chunks that each stay safely below
 * `maxChunkChars` (default 180k chars ≈ ~45k-50k tokens) with a 60s overlap between
 * adjacent chunks so no viral clip sitting on a chunk boundary is ever missed.
 */
export function splitTranscriptIntoChunks(
  segments: TranscriptSegmentInput[],
  maxChunkChars = MAX_PASS1_CHUNK_CHARS,
  overlapSeconds = CHUNK_OVERLAP_SECONDS
): TranscriptChunk[] {
  const fullFormatted = formatTranscriptForPrompt(segments);
  const firstStart = segments[0]?.start ?? 0;
  const lastEnd = segments[segments.length - 1]?.end ?? 0;

  if (fullFormatted.length <= maxChunkChars || segments.length <= 2) {
    return [
      {
        index: 0,
        startSec: firstStart,
        endSec: lastEnd,
        formattedText: fullFormatted,
      },
    ];
  }

  // Group into compact lines with start/end metadata so chunk splits respect char budgets accurately
  const blocks: Array<{ start: number; end: number; line: string }> = [];
  let curStart = 0;
  let curEnd = 0;
  let curText = "";

  const flushBlock = () => {
    if (curText) {
      blocks.push({
        start: curStart,
        end: curEnd,
        line: `[${formatCompactSec(curStart)}-${formatCompactSec(curEnd)}] ${curText}`,
      });
      curText = "";
    }
  };

  for (const seg of segments) {
    const cleanText = seg.text.replace(/\s+/g, " ").trim();
    if (!cleanText) continue;
    if (!curText) {
      curStart = seg.start;
      curEnd = seg.end;
      curText = cleanText;
      continue;
    }
    const gap = seg.start - curEnd;
    const nextDuration = seg.end - curStart;
    const nextLen = curText.length + 1 + cleanText.length;
    const endsSentence = /[.!?]["')\]]*$/.test(curText);
    if (
      gap > 2.0 ||
      nextDuration > 16 ||
      nextLen > 280 ||
      (endsSentence && curEnd - curStart >= 6)
    ) {
      flushBlock();
      curStart = seg.start;
      curEnd = seg.end;
      curText = cleanText;
    } else {
      curEnd = Math.max(curEnd, seg.end);
      curText = `${curText} ${cleanText}`;
    }
  }
  flushBlock();

  const chunks: TranscriptChunk[] = [];
  let startIdx = 0;

  while (startIdx < blocks.length) {
    let charCount = 0;
    let endIdx = startIdx;

    while (endIdx < blocks.length) {
      const nextLineLen = blocks[endIdx]!.line.length + (endIdx > startIdx ? 1 : 0);
      if (endIdx > startIdx && charCount + nextLineLen > maxChunkChars) {
        break;
      }
      charCount += nextLineLen;
      endIdx++;
    }

    const slice = blocks.slice(startIdx, endIdx);
    const chunkStartSec = slice[0]?.start ?? firstStart;
    const chunkEndSec = slice[slice.length - 1]?.end ?? lastEnd;

    chunks.push({
      index: chunks.length,
      startSec: chunkStartSec,
      endSec: chunkEndSec,
      formattedText: slice.map((b) => b.line).join("\n"),
    });

    if (endIdx >= blocks.length) {
      break;
    }

    // Back up slightly to include `overlapSeconds` of context at the start of the next chunk
    const overlapTargetSec = Math.max(chunkStartSec, chunkEndSec - overlapSeconds);
    let nextStartIdx = endIdx;
    while (
      nextStartIdx > startIdx + 1 &&
      blocks[nextStartIdx - 1]!.start >= overlapTargetSec
    ) {
      nextStartIdx--;
    }
    // Always guarantee forward progress even on pathological single-segment inputs
    startIdx = nextStartIdx > startIdx ? nextStartIdx : endIdx;
  }

  return chunks;
}

/**
 * Builds a compact Pass 2 transcript context containing ONLY the transcript windows
 * surrounding Pass 1 candidates (`[start - pad, end + pad]`, merged when overlapping).
 * Cuts Pass 2 input tokens by 90-95% on long videos so Pass 1 + Pass 2 never double-blow
 * Gemini's 250k tokens-per-minute quota.
 */
export function formatCandidateContextForPrompt(
  segments: TranscriptSegmentInput[],
  candidates: SelectedClip[],
  padSeconds = 20,
  maxChars = MAX_PASS1_CHUNK_CHARS
): string {
  if (candidates.length === 0) {
    return formatTranscriptForPrompt(segments).slice(0, maxChars);
  }

  const rawIntervals = candidates
    .map((c) => ({
      start: Math.max(0, c.start_time - padSeconds),
      end: c.end_time + padSeconds,
    }))
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const iv of rawIntervals) {
    const prev = merged[merged.length - 1];
    if (prev && iv.start <= prev.end + 5) {
      prev.end = Math.max(prev.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }

  const sections: string[] = [];
  let totalChars = 0;

  for (const iv of merged) {
    const windowSegments = segments.filter(
      (s) => s.end >= iv.start && s.start <= iv.end
    );
    if (windowSegments.length === 0) continue;
    const formatted = formatTranscriptForPrompt(windowSegments);
    if (!formatted) continue;
    if (sections.length > 0 && totalChars + formatted.length + 12 > maxChars) {
      break;
    }
    sections.push(formatted);
    totalChars += formatted.length + 12;
  }

  return sections.join("\n...\n");
}

function getEffectiveVideoDuration(
  segments: TranscriptSegmentInput[],
  durationSeconds?: number | null
): number {
  const maxSegmentEnd = segments.reduce((max, s) => Math.max(max, s.end), 0);
  if (
    typeof durationSeconds === "number" &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0
  ) {
    return Math.max(durationSeconds, maxSegmentEnd);
  }
  return maxSegmentEnd;
}

function getGeminiClient(): { ai: GoogleGenAI; defaultModel: string } {
  const apiKey =
    process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "Missing GEMINI_API_KEY environment variable. Add it to .env / web/.env.local."
    );
  }
  const defaultModel =
    process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  return {
    ai: new GoogleGenAI({ apiKey }),
    defaultModel,
  };
}

interface ValidationOutcome {
  valid: boolean;
  clips: SelectedClip[];
  errors: string[];
}

function parseAndValidateClips(
  rawText: string | undefined,
  maxDuration: number,
  maxCount: number,
  enforceNoOverlap: boolean,
  bounds: DurationBounds = { target: 40, idealMin: 32, idealMax: 48, min: MIN_CLIP_SECONDS, max: MAX_CLIP_SECONDS }
): ValidationOutcome {
  if (!rawText || !rawText.trim()) {
    return { valid: false, clips: [], errors: ["Gemini returned an empty response."] };
  }

  // Strip accidental markdown fences if any slip through
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (err) {
    return {
      valid: false,
      clips: [],
      errors: [
        `Response is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  // Support either { clips: [...] } or raw [...] just in case
  const normalizedRoot = Array.isArray(parsedJson)
    ? { clips: parsedJson }
    : parsedJson;

  const zodResult = clipsResponseSchema.safeParse(normalizedRoot);
  if (!zodResult.success) {
    return {
      valid: false,
      clips: [],
      errors: zodResult.error.issues.map(
        (i) => `Schema error at ${i.path.join(".")}: ${i.message}`
      ),
    };
  }

  const errors: string[] = [];
  const rawClips = zodResult.data.clips;

  if (rawClips.length > maxCount) {
    errors.push(
      `Returned ${rawClips.length} clips, which exceeds maximum requested (${maxCount}).`
    );
  }

  // Validate timestamps & durations
  for (let idx = 0; idx < rawClips.length; idx++) {
    const clip = rawClips[idx];
    const dur = clip.end_time - clip.start_time;

    if (clip.start_time < 0) {
      errors.push(`Clip #${idx + 1}: start_time (${clip.start_time}) cannot be negative.`);
    }
    if (clip.end_time > maxDuration + 0.5) {
      errors.push(
        `Clip #${idx + 1}: end_time (${clip.end_time}s) exceeds video duration (${maxDuration.toFixed(2)}s).`
      );
    }
    if (clip.end_time <= clip.start_time) {
      errors.push(
        `Clip #${idx + 1}: end_time (${clip.end_time}s) must be greater than start_time (${clip.start_time}s).`
      );
    } else if (dur < bounds.min - 0.5 || dur > bounds.max + 0.5) {
      errors.push(
        `Clip #${idx + 1} ("${clip.hook_title}"): duration is ${dur.toFixed(1)}s, outside allowed ${bounds.min}-${bounds.max}s range for ${bounds.target}s target.`
      );
    }
  }

  // Validate non-overlapping intervals
  if (enforceNoOverlap && rawClips.length > 1) {
    const byStart = [...rawClips].sort((a, b) => a.start_time - b.start_time);
    for (let i = 1; i < byStart.length; i++) {
      const prev = byStart[i - 1];
      const curr = byStart[i];
      if (curr.start_time < prev.end_time - 0.25) {
        errors.push(
          `Overlap detected between "${prev.hook_title}" [${prev.start_time}-${prev.end_time}] and "${curr.hook_title}" [${curr.start_time}-${curr.end_time}].`
        );
      }
    }
  }

  const normalizedClips: SelectedClip[] = rawClips
    .map((c) => ({
      ...c,
      start_time: Number(Math.max(0, c.start_time).toFixed(3)),
      end_time: Number(Math.min(maxDuration, c.end_time).toFixed(3)),
      score: Number(c.score.toFixed(2)),
    }))
    .sort((a, b) => b.score - a.score);

  return {
    valid: errors.length === 0,
    clips: normalizedClips,
    errors,
  };
}

/**
 * Deterministic safety net used ONLY if Gemini's retry still contains minor
 * out-of-bounds or overlapping clips: filters invalid clips and greedily keeps
 * the highest-scoring non-overlapping subset up to clipsRequested.
 */
/**
 * Snaps clip start_time / end_time to exact sentence/segment boundaries
 * in the transcript so cuts NEVER land mid-sentence, while preserving
 * the 20-60s duration constraint.
 */
function snapToTranscriptBoundaries(
  clips: SelectedClip[],
  transcript: TranscriptSegmentInput[],
  maxDuration: number,
  bounds: DurationBounds
): SelectedClip[] {
  const starts = transcript.map((s) => s.start);
  const ends = transcript.map((s) => s.end);

  const findNearest = (val: number, candidates: number[]): number => {
    let best = candidates[0];
    let bestDiff = Math.abs(candidates[0] - val);
    for (const c of candidates) {
      const diff = Math.abs(c - val);
      if (diff < bestDiff) {
        best = c;
        bestDiff = diff;
      }
    }
    return best;
  };

  return clips.map((clip) => {
    // If start_time falls inside a segment, snap to that segment's start so we don't chop the first words
    const containingStart = transcript.find(
      (s) => clip.start_time > s.start && clip.start_time < s.end
    );
    const snappedStart = containingStart
      ? containingStart.start
      : findNearest(clip.start_time, starts);

    // If end_time falls inside a segment, prefer finishing that sentence (segment.end) if still <= bounds.max
    const containingEnd = transcript.find(
      (s) => clip.end_time > s.start && clip.end_time < s.end
    );
    let snappedEnd: number;
    if (containingEnd) {
      const finishSentenceDur = containingEnd.end - snappedStart;
      snappedEnd =
        finishSentenceDur <= bounds.max && containingEnd.end <= maxDuration
          ? containingEnd.end
          : containingEnd.start;
    } else {
      snappedEnd = findNearest(clip.end_time, ends);
    }

    // If snapped duration still overshoots bounds.max or undershoots bounds.min,
    // pick the transcript segment ending closest to bounds.target inside [bounds.min, bounds.max].
    let snappedDur = snappedEnd - snappedStart;
    if (snappedDur > bounds.max || snappedDur < bounds.min) {
      const idealTargetEnd = snappedStart + bounds.target;
      const inBandEnds = ends.filter(
        (e) =>
          e <= maxDuration + 0.5 &&
          e - snappedStart >= bounds.min &&
          e - snappedStart <= bounds.max
      );
      if (inBandEnds.length > 0) {
        snappedEnd = findNearest(idealTargetEnd, inBandEnds);
        snappedDur = snappedEnd - snappedStart;
      }
    }

    if (
      snappedStart >= 0 &&
      snappedEnd <= maxDuration + 0.5 &&
      snappedDur >= bounds.min &&
      snappedDur <= bounds.max
    ) {
      return {
        ...clip,
        start_time: Number(snappedStart.toFixed(3)),
        end_time: Number(snappedEnd.toFixed(3)),
      };
    }

    return clip;
  });
}

function sanitizeClipsFallback(
  clips: SelectedClip[],
  maxDuration: number,
  clipsRequested: number,
  bounds: DurationBounds
): SelectedClip[] {
  const validBounds = clips
    .filter((c) => {
      const dur = c.end_time - c.start_time;
      return (
        c.start_time >= 0 &&
        c.end_time <= maxDuration + 0.5 &&
        dur >= bounds.min - 0.5 &&
        dur <= bounds.max + 0.5
      );
    })
    .sort((a, b) => b.score - a.score);

  const selected: SelectedClip[] = [];
  for (const candidate of validBounds) {
    if (selected.length >= clipsRequested) break;
    const overlaps = selected.some(
      (kept) =>
        candidate.start_time < kept.end_time - 0.25 &&
        candidate.end_time > kept.start_time + 0.25
    );
    if (!overlaps) {
      selected.push(candidate);
    }
  }

  return selected;
}

function buildHeadlineFromText(rawText: string): string {
  const clean = rawText
    .replace(/[\r\n]+/g, " ")
    .replace(/[#*_`~"“”]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Must-Watch Moment From This Video";
  const words = clean.split(" ").filter(Boolean).slice(0, 9);
  const title = words.join(" ").replace(/[,:;\-]+$/, "");
  return title.length >= 6 ? title : "Key Highlight From This Video";
}

/**
 * Deterministic strict-mode safety net: when the user turns OFF "Prioritize best moments"
 * (strict count & length mode) and Gemini returns fewer clips than physically fit in the video,
 * slices clean sentence-aligned non-overlapping clips tightly around `bounds.target` from
 * the remaining transcript gaps up to `targetCount`.
 */
export function fillRemainingStrictClips(
  existingClips: SelectedClip[],
  transcript: TranscriptSegmentInput[],
  maxDuration: number,
  targetCount: number,
  bounds: DurationBounds,
  fallbackCategory: ClipCategory = "normal"
): SelectedClip[] {
  if (existingClips.length >= targetCount || transcript.length === 0) {
    return existingClips.slice(0, targetCount);
  }

  const ordered = [...existingClips].sort((a, b) => a.start_time - b.start_time);
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = 0;

  for (const clip of ordered) {
    if (clip.start_time - cursor >= bounds.min) {
      gaps.push({ start: cursor, end: clip.start_time });
    }
    cursor = Math.max(cursor, clip.end_time);
  }
  if (maxDuration - cursor >= bounds.min) {
    gaps.push({ start: cursor, end: maxDuration });
  }

  const added: SelectedClip[] = [];
  const needed = targetCount - existingClips.length;

  // Pick clean sentence-aligned windows across available gaps (largest gaps first for variety)
  gaps.sort((a, b) => (b.end - b.start) - (a.end - a.start));

  for (const gap of gaps) {
    if (added.length >= needed) break;
    const gapSegments = transcript.filter(
      (s) => s.start >= gap.start - 0.15 && s.end <= gap.end + 0.15
    );
    if (gapSegments.length === 0) continue;

    let segIdx = 0;
    while (segIdx < gapSegments.length && added.length < needed) {
      const startSeg = gapSegments[segIdx];
      const clipStart = Math.max(gap.start, startSeg.start);

      // Find the segment ending closest to clipStart + bounds.target inside [bounds.min, bounds.max]
      let bestIdx = -1;
      let bestDiff = Number.POSITIVE_INFINITY;

      for (let j = segIdx; j < gapSegments.length; j++) {
        const endVal = Math.min(gap.end, gapSegments[j].end);
        const dur = endVal - clipStart;
        if (dur > bounds.max) break;
        if (dur >= bounds.min) {
          const diff = Math.abs(dur - bounds.target);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = j;
          }
        }
      }

      if (bestIdx === -1) {
        // Fallback if a single transcript segment spans wider than bounds.max
        const hardEnd = Math.min(gap.end, clipStart + bounds.target);
        if (hardEnd - clipStart >= bounds.min) {
          const opening = startSeg.text.trim();
          added.push({
            start_time: Number(clipStart.toFixed(3)),
            end_time: Number(hardEnd.toFixed(3)),
            score: 68,
            category: fallbackCategory,
            hook_line: opening.slice(0, 140) || "Watch this moment closely.",
            hook_title: buildHeadlineFromText(opening),
            moral_summary: null,
            reason: `Selected in strict ${bounds.target}s mode to deliver your requested clip count cleanly.`,
            virality_reasons: [
              `Matched your strict ~${bounds.target}s duration target`,
              "Clean non-overlapping segment across the full video",
            ],
          });
          // Advance past hardEnd
          while (segIdx < gapSegments.length && gapSegments[segIdx].start < hardEnd) {
            segIdx++;
          }
          continue;
        }
        segIdx++;
        continue;
      }

      const endSeg = gapSegments[bestIdx];
      const clipEnd = Math.min(gap.end, endSeg.end);
      const opening = gapSegments
        .slice(segIdx, Math.min(bestIdx + 1, segIdx + 2))
        .map((s) => s.text.trim())
        .join(" ")
        .trim();

      added.push({
        start_time: Number(clipStart.toFixed(3)),
        end_time: Number(clipEnd.toFixed(3)),
        score: 70,
        category: fallbackCategory,
        hook_line: opening.slice(0, 140) || "Watch this moment closely.",
        hook_title: buildHeadlineFromText(opening),
        moral_summary: null,
        reason: `Sentence-aligned ~${Math.round(clipEnd - clipStart)}s clip selected in strict count & length mode.`,
        virality_reasons: [
          `Aligned to sentence boundaries within ~${bounds.target}s`,
          "Clean standalone highlight to fulfill your requested clip count",
        ],
      });

      segIdx = bestIdx + 1;
    }
  }

  return [...existingClips, ...added]
    .sort((a, b) => b.score - a.score)
    .slice(0, targetCount);
}

export function isGeminiRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  if (status === 429) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota exceeded") ||
    msg.includes("rate limit") ||
    msg.includes("rate-limit")
  );
}

export function parseGeminiRetryDelaySeconds(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (!msg) return null;

  // Match `"retryDelay":"15s"` or `"retryDelay": "15.4s"`
  const retryDelayJson = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayJson?.[1]) {
    const val = Number.parseFloat(retryDelayJson[1]);
    if (Number.isFinite(val) && val > 0) return Math.ceil(val);
  }

  // Match `Please retry in 15.436656045s`
  const retryInProse = msg.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (retryInProse?.[1]) {
    const val = Number.parseFloat(retryInProse[1]);
    if (Number.isFinite(val) && val > 0) return Math.ceil(val);
  }

  return null;
}

export function isGeminiOverloadedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (err instanceof GeminiOverloadedError) return true;
  const status = (err as { status?: number }).status;
  if (status === 503) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("temporarily unavailable")
  );
}

function isGeminiModelAccessError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  if (status === 403 || status === 404) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("404") ||
    msg.includes("not found") ||
    msg.includes("is not supported for generatecontent") ||
    msg.includes("permission_denied") ||
    msg.includes("403")
  );
}

export function formatGeminiErrorMessage(err: unknown): string {
  if (err instanceof GeminiQuotaExceededError) {
    return err.message;
  }
  if (err instanceof GeminiOverloadedError) {
    return err.message;
  }
  if (isGeminiRateLimitError(err)) {
    const retrySec = parseGeminiRetryDelaySeconds(err);
    return retrySec
      ? `AI clip analysis hit the Gemini API rate limit (please retry in ~${retrySec}s). No credits were charged.`
      : "AI clip analysis temporarily hit the Gemini API rate limit. Please wait a few seconds and try again — no credits were charged.";
  }
  if (isGeminiOverloadedError(err)) {
    return "Google Gemini AI is temporarily experiencing high demand. Please wait a few seconds and try again — no credits were charged.";
  }

  const raw = err instanceof Error ? err.message : String(err ?? "AI clip analysis failed.");
  // Unwrap nested Google JSON error payloads cleanly if present
  try {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        return parsed.error.message.split("\n")[0] ?? raw;
      }
    }
  } catch {
    // Not raw JSON
  }
  return raw;
}

function isRetryableGeminiError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (isGeminiRateLimitError(err) || isGeminiOverloadedError(err) || isGeminiModelAccessError(err)) {
    return true;
  }
  const name = (err as { name?: string }).name ?? "";
  if (name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  const status = (err as { status?: number }).status;
  if (status === 500 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("504") ||
    msg.includes("500") ||
    msg.includes("deadline") ||
    msg.includes("aborted") ||
    msg.includes("timeout")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function estimatePromptTokens(systemInstruction: string, prompt: string): number {
  return Math.ceil((systemInstruction.length + prompt.length) / 3.5);
}

// Per-model rolling 60-second token & 429/503 cooldown tracker to stay safely under 250k TPM
const modelCooldownUntil = new Map<string, number>();
const modelTokenWindow = new Map<string, Array<{ ts: number; tokens: number }>>();

function getRecentModelTokens(modelName: string, nowMs = Date.now()): number {
  const cutoff = nowMs - 60_000;
  const entries = (modelTokenWindow.get(modelName) ?? []).filter((e) => e.ts > cutoff);
  modelTokenWindow.set(modelName, entries);
  return entries.reduce((sum, e) => sum + e.tokens, 0);
}

function recordModelTokens(modelName: string, tokens: number, nowMs = Date.now()): void {
  const cutoff = nowMs - 60_000;
  const entries = (modelTokenWindow.get(modelName) ?? []).filter((e) => e.ts > cutoff);
  entries.push({ ts: nowMs, tokens });
  modelTokenWindow.set(modelName, entries);
}

async function callGeminiStructured(
  ai: GoogleGenAI,
  model: string,
  systemInstruction: string,
  prompt: string
): Promise<{ text: string | undefined; modelUsed: string }> {
  const fallbackModel =
    process.env.GEMINI_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_GEMINI_MODEL;
  const baseModels = Array.from(
    new Set(
      [
        model,
        fallbackModel,
        DEFAULT_GEMINI_MODEL,
        DEFAULT_FALLBACK_GEMINI_MODEL,
        "gemini-3.8-flash",
        "gemini-3.1-flash-lite",
        "gemini-2.5-flash-lite",
      ].filter(Boolean)
    )
  );

  const estimatedTokens = estimatePromptTokens(systemInstruction, prompt);
  const unavailableModels = new Set<string>();

  // Order models so any model with fresh quota and no active 429/503 cooldown goes first
  const pickOrderedModels = (): string[] => {
    const now = Date.now();
    return baseModels
      .filter((m) => !unavailableModels.has(m))
      .sort((a, b) => {
        const aCooling = (modelCooldownUntil.get(a) ?? 0) > now ? 1 : 0;
        const bCooling = (modelCooldownUntil.get(b) ?? 0) > now ? 1 : 0;
        if (aCooling !== bCooling) return aCooling - bCooling;

        const aNearCap =
          getRecentModelTokens(a, now) + estimatedTokens > SAFE_MODEL_TPM_BUDGET ? 1 : 0;
        const bNearCap =
          getRecentModelTokens(b, now) + estimatedTokens > SAFE_MODEL_TPM_BUDGET ? 1 : 0;
        if (aNearCap !== bNearCap) return aNearCap - bNearCap;

        return baseModels.indexOf(a) - baseModels.indexOf(b);
      });
  };

  let lastError: unknown;
  let lastTransientError: unknown;
  let sawRateLimit = false;
  let sawOverload = false;
  let minRetryDelaySec: number | null = null;

  for (let round = 0; round < 3; round++) {
    const orderedModels = pickOrderedModels();
    if (orderedModels.length === 0) break;

    for (const activeModel of orderedModels) {
      const maxAttempts = 2;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          recordModelTokens(activeModel, estimatedTokens);
          const response = await ai.models.generateContent({
            model: activeModel,
            contents: prompt,
            config: {
              systemInstruction,
              responseMimeType: "application/json",
              responseJsonSchema: GEMINI_CLIPS_JSON_SCHEMA,
              httpOptions: { timeout: GEMINI_REQUEST_TIMEOUT_MS },
            },
          });
          modelCooldownUntil.delete(activeModel);
          return { text: response.text, modelUsed: activeModel };
        } catch (err) {
          lastError = err;
          if (isGeminiRateLimitError(err)) {
            sawRateLimit = true;
            lastTransientError = err;
            const retrySec = parseGeminiRetryDelaySeconds(err);
            const cooldownSec = retrySec ?? 20;
            modelCooldownUntil.set(activeModel, Date.now() + cooldownSec * 1000);
            if (retrySec !== null) {
              minRetryDelaySec =
                minRetryDelaySec === null
                  ? retrySec
                  : Math.min(minRetryDelaySec, retrySec);
            }
            // Immediately rotate to next model (separate per-model TPM bucket) instead of hammering same model
            break;
          }
          if (isGeminiOverloadedError(err)) {
            sawOverload = true;
            lastTransientError = err;
            // Cool down the overloaded model for 30s and rotate immediately to the next healthy model
            modelCooldownUntil.set(activeModel, Date.now() + 30_000);
            break;
          }
          if (isGeminiModelAccessError(err)) {
            // Skip unavailable / restricted fallback model for this call without masking real 429/503 errors
            unavailableModels.add(activeModel);
            break;
          }
          if (!isRetryableGeminiError(err)) {
            throw new Error(formatGeminiErrorMessage(err));
          }
          if (attempt < maxAttempts - 1) {
            await sleep(1200);
          }
        }
      }
    }

    // If every available model hit 503 overload, wait briefly with exponential backoff and retry
    if (sawOverload && round < 2) {
      const backoffMs = round === 0 ? 3_500 : 7_000;
      await sleep(backoffMs);
      continue;
    }

    // If every model hit 429 with a short retryDelay, wait once and retry a single recovery round
    if (round === 0 && sawRateLimit) {
      const waitSec = Math.min(
        Math.ceil(MAX_RATE_LIMIT_WAIT_MS / 1000),
        Math.max(2, (minRetryDelaySec ?? 12) + 1)
      );
      if (waitSec * 1000 <= MAX_RATE_LIMIT_WAIT_MS) {
        await sleep(waitSec * 1000);
        continue;
      }
    }
    break;
  }

  const primaryError = lastTransientError ?? lastError;
  if (isGeminiRateLimitError(primaryError)) {
    throw new GeminiQuotaExceededError(
      formatGeminiErrorMessage(primaryError),
      minRetryDelaySec ?? parseGeminiRetryDelaySeconds(primaryError)
    );
  }
  if (sawOverload || isGeminiOverloadedError(primaryError)) {
    throw new GeminiOverloadedError(formatGeminiErrorMessage(primaryError), 10);
  }
  if (sawRateLimit) {
    throw new GeminiQuotaExceededError(
      formatGeminiErrorMessage(primaryError),
      minRetryDelaySec ?? parseGeminiRetryDelaySeconds(primaryError)
    );
  }
  throw new Error(formatGeminiErrorMessage(primaryError));
}

/**
 * Two-pass intelligent clip selection using Gemini:
 *  - Pass 1: Generates up to 2x `clipsRequested` strong candidate moments from the full timestamped transcript.
 *  - Pass 2: Critiques, deduplicates, tightens boundaries, ranks, and returns the final top `N` (<= `clipsRequested`).
 *  - Validates strict JSON schema, video duration bounds, 20-60s length, and non-overlap — retrying once on error.
 */
export async function selectClips(
  transcript: TranscriptSegmentInput[],
  clipsRequested: number,
  options: SelectClipsOptions = {}
): Promise<SelectClipsResult> {
  if (!Array.isArray(transcript) || transcript.length === 0) {
    throw new Error("Transcript must contain at least one timestamped segment.");
  }
  if (!Number.isInteger(clipsRequested) || clipsRequested < 1 || clipsRequested > 100) {
    throw new Error("clipsRequested must be an integer between 1 and 100.");
  }

  const targetDurationSeconds: ClipDurationSeconds =
    options.targetDurationSeconds === 20 ||
    options.targetDurationSeconds === 40 ||
    options.targetDurationSeconds === 60
      ? options.targetDurationSeconds
      : 40;
  const prioritizeBestMoments = options.prioritizeBestMoments ?? true;
  const bounds = getClipDurationBounds(targetDurationSeconds, prioritizeBestMoments);

  const videoDuration = getEffectiveVideoDuration(
    transcript,
    options.durationSeconds
  );
  if (videoDuration < bounds.min) {
    return {
      clips: [],
      meta: {
        model: options.model ?? process.env.GEMINI_MODEL ?? DEFAULT_GEMINI_MODEL,
        clipsRequested,
        pass1CandidateCount: 0,
        pass2Retries: 0,
        videoDurationSeconds: Number(videoDuration.toFixed(2)),
      },
    };
  }

  const achievableCount = Math.min(
    clipsRequested,
    Math.max(1, Math.floor(videoDuration / bounds.min))
  );
  const { ai, defaultModel } = getGeminiClient();
  const model = options.model?.trim() || defaultModel;
  const transcriptChunks = splitTranscriptIntoChunks(transcript);
  const candidateTarget = Math.min(clipsRequested * 2, 100);

  const buildMomentTypeGuidance = (momentType?: MomentType): string | null => {
    switch (momentType) {
      case "exciting":
        return "MOMENT FOCUS: Strongly prioritize high-energy, exciting, shocking, bold-claim, or dramatic reveal moments (`exciting` / `surprising`).";
      case "emotional_life_lesson":
        return "MOMENT FOCUS: Strongly prioritize life lessons about humanity, relationships, family, empathy, and heart-centered wisdom (`emotional_life_lesson`).";
      case "hard_life_lesson":
        return "MOMENT FOCUS: Strongly prioritize hard life lessons about business, psychology, biology, science, technical mastery, discipline, and strategy (`hard_life_lesson`).";
      case "life_lessons":
        return "MOMENT FOCUS: Strongly prioritize wisdom and life lessons (`emotional_life_lesson` and `hard_life_lesson`).";
      case "emotional":
        return "MOMENT FOCUS: Strongly prioritize heartfelt, vulnerable, inspiring, and deeply moving personal stories (`emotional` / `story`).";
      case "funny":
        return "MOMENT FOCUS: Strongly prioritize comedic stories, witty banter, sharp punchlines, and genuinely laugh-out-loud moments (`funny`).";
      case "normal":
        return "MOMENT FOCUS: Select clean, natural, well-paced standalone highlights (`normal`) even if they are not overly dramatic.";
      default:
        return null;
    }
  };

  const durationGuidance = prioritizeBestMoments
    ? `TARGET CLIP LENGTH (Flexible Best Moments): Aim for ~${bounds.target}s clips (ideal ${bounds.idealMin}–${bounds.idealMax}s; hard bounds ${bounds.min}–${bounds.max}s) ending cleanly on a sentence boundary.`
    : `TARGET CLIP LENGTH (STRICT MODE): Every clip MUST closely match ${bounds.target}s (ideal ${bounds.idealMin}–${bounds.idealMax}s; hard bounds ${bounds.min}–${bounds.max}s), aligned to sentence boundaries.`;

  const momentFocusGuidance = buildMomentTypeGuidance(options.momentType);
  const hardRules = buildHardRules(bounds, prioritizeBestMoments, achievableCount);

  const videoContext = [
    options.videoTitle ? `Video Title: ${options.videoTitle}` : null,
    options.language && options.language !== "auto"
      ? `Language: ${options.language}`
      : null,
    `Total Video Duration: ${videoDuration.toFixed(2)} seconds`,
    `Selection Mode: ${
      prioritizeBestMoments
        ? "Prioritize Best Moments (quality-first, flexible length & count)"
        : `Strict Count & Length (must deliver ${achievableCount} clips around ~${bounds.target}s each)`
    }`,
    durationGuidance,
    momentFocusGuidance,
  ]
    .filter(Boolean)
    .join("\n");

  const systemInstruction = `You are a world-class short-form viral video editor and producer for TikTok, YouTube Shorts, and Instagram Reels.
You analyze timestamped video transcripts and extract high-retention, standalone vertical clips.
Return ONLY valid JSON matching the required schema — never include extra prose or markdown.`;

  // ==========================================================================
  // PASS 1: Candidate Discovery (automatically chunked for long videos to stay well under 250k TPM)
  // ==========================================================================
  let activeModelUsed = model;
  const collectedPass1Clips: SelectedClip[] = [];
  const totalChunks = transcriptChunks.length;
  const perChunkTarget =
    totalChunks === 1
      ? candidateTarget
      : Math.min(
          candidateTarget,
          Math.max(4, Math.ceil(candidateTarget / totalChunks) + 2)
        );

  for (const chunk of transcriptChunks) {
    const chunkScopeNote =
      totalChunks > 1
        ? `This is section ${chunk.index + 1} of ${totalChunks} (covering ${formatCompactSec(chunk.startSec)}s to ${formatCompactSec(chunk.endSec)}s of the full video). Extract up to ${perChunkTarget} strongest candidate clips from THIS section only using the exact timestamps shown.`
        : `Read the entire timestamped transcript below and find up to ${candidateTarget} strong candidate clips (2x the final target of ${achievableCount}).`;

    const pass1Prompt = `
${videoContext}

TASK (PASS 1 — CANDIDATE EXTRACTION):
${chunkScopeNote}
${
  prioritizeBestMoments
    ? `If this section does not have ${perChunkTarget} genuinely strong moments, return only the truly strong candidates — NEVER pad with weak filler, intros, outros, or sponsors.`
    : `STRICT MODE: Ensure you extract clean, non-overlapping ~${bounds.target}s candidates spanning this section so Pass 2 can deliver all ${achievableCount} requested clips.`
}

${hardRules}

TIMESTAMPED TRANSCRIPT (format: [start_sec-end_sec] text):
${chunk.formattedText}
`.trim();

    const pass1Call = await callGeminiStructured(
      ai,
      activeModelUsed,
      systemInstruction,
      pass1Prompt
    );
    activeModelUsed = pass1Call.modelUsed;

    // Relax overlap check on Pass 1 since Pass 2 specifically deduplicates & resolves overlaps
    let pass1Check = parseAndValidateClips(
      pass1Call.text,
      videoDuration,
      perChunkTarget,
      false,
      bounds
    );

    // If Pass 1 returned invalid JSON completely on a single-chunk video, retry once
    if (!pass1Check.valid && pass1Check.clips.length === 0 && totalChunks === 1) {
      const pass1RetryPrompt = `${pass1Prompt}

PREVIOUS OUTPUT FAILED VALIDATION WITH THESE ERRORS:
${pass1Check.errors.map((e) => `- ${e}`).join("\n")}

Fix ALL issues above and return strictly valid JSON with timestamps inside [0, ${videoDuration.toFixed(2)}] and durations between ${bounds.min}s and ${bounds.max}s.`;

      const pass1RetryCall = await callGeminiStructured(
        ai,
        activeModelUsed,
        systemInstruction,
        pass1RetryPrompt
      );
      activeModelUsed = pass1RetryCall.modelUsed;
      pass1Check = parseAndValidateClips(
        pass1RetryCall.text,
        videoDuration,
        perChunkTarget,
        false,
        bounds
      );
    }

    collectedPass1Clips.push(...pass1Check.clips);
  }

  // Deduplicate near-identical candidates from chunk overlap windows & keep top candidateTarget
  const pass1Candidates: SelectedClip[] = [];
  for (const clip of [...collectedPass1Clips].sort((a, b) => b.score - a.score)) {
    const isNearDuplicate = pass1Candidates.some((existing) => {
      const overlap =
        Math.min(existing.end_time, clip.end_time) -
        Math.max(existing.start_time, clip.start_time);
      const minDur = Math.min(
        existing.end_time - existing.start_time,
        clip.end_time - clip.start_time
      );
      return overlap > 0 && overlap >= minDur * 0.6;
    });
    if (!isNearDuplicate) {
      pass1Candidates.push(clip);
      if (pass1Candidates.length >= candidateTarget) break;
    }
  }

  if (pass1Candidates.length === 0 && prioritizeBestMoments) {
    return {
      clips: [],
      meta: {
        model: activeModelUsed,
        clipsRequested,
        pass1CandidateCount: 0,
        pass2Retries: 0,
        videoDurationSeconds: Number(videoDuration.toFixed(2)),
      },
    };
  }

  // ==========================================================================
  // PASS 2: Critique, Deduplicate, Tighten Boundaries & Rank Top N
  // Uses focused candidate transcript excerpts for long videos (cuts Pass 2 tokens by ~95%)
  // ==========================================================================
  const singleChunkText =
    totalChunks === 1 ? transcriptChunks[0]?.formattedText ?? "" : "";
  const pass2TranscriptContext =
    totalChunks === 1 && singleChunkText.length <= PASS2_FULL_TRANSCRIPT_CHAR_LIMIT
      ? singleChunkText
      : formatCandidateContextForPrompt(transcript, pass1Candidates, 20);

  const buildPass2Prompt = (validationFeedback?: string[]) => `
${videoContext}

TASK (PASS 2 — CRITIQUE, FILTER & FINAL RANKING):
You are given ${pass1Candidates.length} candidate clips from Pass 1 alongside the matching timestamped transcript excerpts.
Critically evaluate EVERY candidate and return the final top ${achievableCount} clips (sorted by score descending).

CRITICAL CHECKLIST FOR PASS 2:
1. Eliminate any candidate that starts weak (no hook in first 3 seconds), needs missing prior context, cuts mid-sentence, or includes sponsor/intro/outro fluff.
2. Eliminate ALL overlapping clips (every clip's start_time MUST be >= the previous clip's end_time) and remove near-duplicate ideas.
3. Verify every start_time and end_time aligns with a clean sentence boundary in the transcript, falls strictly within [0, ${videoDuration.toFixed(2)}], and has length strictly between ${bounds.min} and ${bounds.max} seconds (${durationGuidance}).
4. ${momentFocusGuidance ?? "Prefer mixing categories where quality allows. "}${
    prioritizeBestMoments
      ? `NEVER include a weak clip just to hit ${clipsRequested}. Return up to ${clipsRequested} clips (fewer if needed).`
      : `STRICT COUNT MODE: Return EXACTLY ${achievableCount} non-overlapping clips tightly around ${bounds.target}s each. If Pass 1 had fewer than ${achievableCount} non-overlapping clips, pull additional clean sentence-aligned ~${bounds.target}s highlights directly from unused parts of the transcript below.`
  }
5. Ensure hook_line matches the actual opening line of the clip, hook_title is punchy, moral_summary is a crisp one-line lesson (or null if purely comedic), and virality_reasons has 2-4 specific reasons.

${
  validationFeedback && validationFeedback.length > 0
    ? `IMPORTANT — YOUR PREVIOUS PASS 2 OUTPUT HAD VALIDATION ERRORS THAT MUST BE FIXED:\n${validationFeedback
        .map((e) => `- ${e}`)
        .join("\n")}\n`
    : ""
}
PASS 1 CANDIDATES (JSON):
${JSON.stringify({ clips: pass1Candidates }, null, 2)}

MATCHING TRANSCRIPT EXCERPTS:
${pass2TranscriptContext}
`.trim();

  let pass2Retries = 0;
  let pass2Clips: SelectedClip[] = [];
  if (pass1Candidates.length > 0) {
    const pass2Call = await callGeminiStructured(
      ai,
      activeModelUsed,
      systemInstruction,
      buildPass2Prompt()
    );
    activeModelUsed = pass2Call.modelUsed;
    let pass2Check = parseAndValidateClips(
      pass2Call.text,
      videoDuration,
      clipsRequested,
      true,
      bounds
    );

    // Retry Pass 2 ONCE if JSON, bounds, durations, or overlap validation failed
    if (!pass2Check.valid) {
      pass2Retries = 1;
      const retryCall = await callGeminiStructured(
        ai,
        activeModelUsed,
        systemInstruction,
        buildPass2Prompt(pass2Check.errors)
      );
      activeModelUsed = retryCall.modelUsed;
      pass2Check = parseAndValidateClips(
        retryCall.text,
        videoDuration,
        clipsRequested,
        true,
        bounds
      );
    }
    pass2Clips = pass2Check.clips;
  }

  let finalClips = snapToTranscriptBoundaries(
    pass2Clips,
    transcript,
    videoDuration,
    bounds
  );

  // Enforce non-overlap & strict bounds after boundary snapping
  finalClips = sanitizeClipsFallback(
    finalClips.length > 0
      ? finalClips
      : snapToTranscriptBoundaries(pass1Candidates, transcript, videoDuration, bounds),
    videoDuration,
    clipsRequested,
    bounds
  );

  // In Strict Count & Length mode (prioritizeBestMoments === false), deterministically fill
  // any remaining non-overlapping slots with clean sentence-aligned ~targetDuration clips.
  if (!prioritizeBestMoments && finalClips.length < achievableCount) {
    const fallbackCat: ClipCategory =
      options.momentType &&
      options.momentType !== "all" &&
      options.momentType !== "life_lessons" &&
      (CLIP_CATEGORIES as readonly string[]).includes(options.momentType)
        ? (options.momentType as ClipCategory)
        : "normal";
    finalClips = fillRemainingStrictClips(
      finalClips,
      transcript,
      videoDuration,
      achievableCount,
      bounds,
      fallbackCat
    );
  }

  return {
    clips: finalClips.slice(0, clipsRequested),
    meta: {
      model: activeModelUsed,
      clipsRequested,
      pass1CandidateCount: pass1Candidates.length,
      pass2Retries,
      videoDurationSeconds: Number(videoDuration.toFixed(2)),
    },
  };
}
