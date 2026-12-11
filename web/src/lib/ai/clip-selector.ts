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

const MIN_CLIP_SECONDS = 20;
const MAX_CLIP_SECONDS = 60;
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_FALLBACK_GEMINI_MODEL = "gemini-3.6-flash";
const GEMINI_REQUEST_TIMEOUT_MS = 35_000;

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

const RANKING_CRITERIA_AND_HARD_RULES = `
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
- Length MUST be between 20 and 60 seconds (ideal: 30 to 45 seconds).
- NO overlapping clips (start_time of any clip must be >= end_time of any earlier clip) and NO near-duplicate ideas.
- SKIP intros, outros, "welcome back", sponsor reads, ad breaks, small talk, and filler.
- Return fewer clips rather than padding with weak moments if not enough strong material exists.
- Mix categories where possible, but quality ALWAYS comes before variety.
- Write every hook_title like a top viral clipping creator (5-11 words, plain concrete action/payoff with instant curiosity gap, e.g. "Streamer Gets Punched In The Face" or "Watch This Millionaire Give A 9-5 Worker The Deal Of A Lifetime"). Make it sound natural both as an on-screen headline and spoken aloud by a narrator; avoid hashtags, quotes, or emojis.
`.trim();

function formatTranscriptForPrompt(segments: TranscriptSegmentInput[]): string {
  return segments
    .map((seg) => {
      const s = Number(seg.start.toFixed(2));
      const e = Number(seg.end.toFixed(2));
      const cleanText = seg.text.replace(/\s+/g, " ").trim();
      return `[${s} - ${e}] ${cleanText}`;
    })
    .join("\n");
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
  enforceNoOverlap: boolean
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
    } else if (dur < MIN_CLIP_SECONDS - 0.5 || dur > MAX_CLIP_SECONDS + 0.5) {
      errors.push(
        `Clip #${idx + 1} ("${clip.hook_title}"): duration is ${dur.toFixed(1)}s, outside allowed ${MIN_CLIP_SECONDS}-${MAX_CLIP_SECONDS}s range.`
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
  maxDuration: number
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

    // If end_time falls inside a segment, prefer finishing that sentence (segment.end) if still <= 60s
    const containingEnd = transcript.find(
      (s) => clip.end_time > s.start && clip.end_time < s.end
    );
    let snappedEnd: number;
    if (containingEnd) {
      const finishSentenceDur = containingEnd.end - snappedStart;
      snappedEnd =
        finishSentenceDur <= MAX_CLIP_SECONDS && containingEnd.end <= maxDuration
          ? containingEnd.end
          : containingEnd.start;
    } else {
      snappedEnd = findNearest(clip.end_time, ends);
    }

    const snappedDur = snappedEnd - snappedStart;
    if (
      snappedStart >= 0 &&
      snappedEnd <= maxDuration + 0.5 &&
      snappedDur >= MIN_CLIP_SECONDS &&
      snappedDur <= MAX_CLIP_SECONDS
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
  clipsRequested: number
): SelectedClip[] {
  const validBounds = clips
    .filter((c) => {
      const dur = c.end_time - c.start_time;
      return (
        c.start_time >= 0 &&
        c.end_time <= maxDuration + 0.5 &&
        dur >= MIN_CLIP_SECONDS - 0.5 &&
        dur <= MAX_CLIP_SECONDS + 0.5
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

function isRetryableGeminiError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name ?? "";
  if (name === "AbortError" || name === "TimeoutError") {
    return true;
  }
  const status = (err as { status?: number }).status;
  if (status === 429 || status === 500 || status === 503 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("504") ||
    msg.includes("429") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("deadline") ||
    msg.includes("aborted") ||
    msg.includes("timeout") ||
    msg.includes("resource_exhausted")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callGeminiStructured(
  ai: GoogleGenAI,
  model: string,
  systemInstruction: string,
  prompt: string
): Promise<{ text: string | undefined; modelUsed: string }> {
  const fallbackModel =
    process.env.GEMINI_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_GEMINI_MODEL;
  const modelsToTry = Array.from(
    new Set([model, fallbackModel, "gemini-3.1-flash-lite"].filter(Boolean))
  );

  let lastError: unknown;

  for (const activeModel of modelsToTry) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: activeModel,
          contents: prompt,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseJsonSchema: GEMINI_CLIPS_JSON_SCHEMA,
            temperature: 0.3,
            httpOptions: { timeout: GEMINI_REQUEST_TIMEOUT_MS },
          },
        });
        return { text: response.text, modelUsed: activeModel };
      } catch (err) {
        lastError = err;
        if (!isRetryableGeminiError(err)) {
          throw err;
        }
        if (attempt < 1) {
          await sleep(1000);
        }
      }
    }
  }

  throw lastError;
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

  const videoDuration = getEffectiveVideoDuration(
    transcript,
    options.durationSeconds
  );
  if (videoDuration < MIN_CLIP_SECONDS) {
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

  const { ai, defaultModel } = getGeminiClient();
  const model = options.model?.trim() || defaultModel;
  const formattedTranscript = formatTranscriptForPrompt(transcript);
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

  const buildTargetDurationGuidance = (targetSeconds?: ClipDurationSeconds): string => {
    switch (targetSeconds) {
      case 20:
        return "TARGET CLIP LENGTH: Aim for punchy ~20-second clips (ideal 20–28s; hard bounds 20–60s) ending cleanly on a sentence boundary.";
      case 60:
        return "TARGET CLIP LENGTH: Aim for deeper ~50–60-second storytelling clips (ideal 48–60s; hard bounds 20–60s) ending cleanly on a sentence boundary.";
      case 40:
      default:
        return "TARGET CLIP LENGTH: Aim for ~35–45-second clips (ideal 32–48s; hard bounds 20–60s) ending cleanly on a sentence boundary.";
    }
  };

  const momentFocusGuidance = buildMomentTypeGuidance(options.momentType);
  const durationGuidance = buildTargetDurationGuidance(options.targetDurationSeconds);

  const videoContext = [
    options.videoTitle ? `Video Title: ${options.videoTitle}` : null,
    options.language && options.language !== "auto"
      ? `Language: ${options.language}`
      : null,
    `Total Video Duration: ${videoDuration.toFixed(2)} seconds`,
    durationGuidance,
    momentFocusGuidance,
  ]
    .filter(Boolean)
    .join("\n");

  const systemInstruction = `You are a world-class short-form viral video editor and producer for TikTok, YouTube Shorts, and Instagram Reels.
You analyze timestamped video transcripts and extract high-retention, standalone vertical clips.
Return ONLY valid JSON matching the required schema — never include extra prose or markdown.`;

  // ==========================================================================
  // PASS 1: Candidate Discovery (2x requested)
  // ==========================================================================
  const pass1Prompt = `
${videoContext}

TASK (PASS 1 — CANDIDATE EXTRACTION):
Read the entire timestamped transcript below and find up to ${candidateTarget} strong candidate clips (2x the final target of ${clipsRequested}).
If the video is short or does not have ${candidateTarget} genuinely strong moments, return only the truly strong candidates — NEVER pad with weak filler, intros, outros, or sponsors.

${RANKING_CRITERIA_AND_HARD_RULES}

TIMESTAMPED TRANSCRIPT (format: [start_sec - end_sec] text):
${formattedTranscript}
`.trim();

  const pass1Call = await callGeminiStructured(
    ai,
    model,
    systemInstruction,
    pass1Prompt
  );
  let activeModelUsed = pass1Call.modelUsed;

  // Relax overlap check on Pass 1 since Pass 2 specifically deduplicates & resolves overlaps
  let pass1Check = parseAndValidateClips(
    pass1Call.text,
    videoDuration,
    candidateTarget,
    false
  );

  // If Pass 1 returned invalid JSON completely, retry Pass 1 once
  if (!pass1Check.valid && pass1Check.clips.length === 0) {
    const pass1RetryPrompt = `${pass1Prompt}

PREVIOUS OUTPUT FAILED VALIDATION WITH THESE ERRORS:
${pass1Check.errors.map((e) => `- ${e}`).join("\n")}

Fix ALL issues above and return strictly valid JSON with timestamps inside [0, ${videoDuration.toFixed(2)}] and durations between ${MIN_CLIP_SECONDS}s and ${MAX_CLIP_SECONDS}s.`;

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
      candidateTarget,
      false
    );
  }

  const pass1Candidates = pass1Check.clips;
  if (pass1Candidates.length === 0) {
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
  // ==========================================================================
  const buildPass2Prompt = (validationFeedback?: string[]) => `
${videoContext}

TASK (PASS 2 — CRITIQUE, FILTER & FINAL RANKING):
You are given ${pass1Candidates.length} candidate clips from Pass 1 alongside the original timestamped transcript.
Critically evaluate EVERY candidate and return the final top ${clipsRequested} clips (sorted by score descending).

CRITICAL CHECKLIST FOR PASS 2:
1. Eliminate any candidate that starts weak (no hook in first 3 seconds), needs missing prior context, cuts mid-sentence, or includes sponsor/intro/outro fluff.
2. Eliminate ALL overlapping clips (every clip's start_time MUST be >= the previous clip's end_time) and remove near-duplicate ideas.
3. Verify every start_time and end_time aligns with a clean sentence boundary in the transcript, falls strictly within [0, ${videoDuration.toFixed(2)}], and has length between ${MIN_CLIP_SECONDS} and ${MAX_CLIP_SECONDS} seconds (${durationGuidance}).
4. ${momentFocusGuidance ?? "Prefer mixing categories where quality allows, "}NEVER include a weak clip just to hit ${clipsRequested}. Return up to ${clipsRequested} clips (fewer if needed).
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

ORIGINAL TIMESTAMPED TRANSCRIPT:
${formattedTranscript}
`.trim();

  let pass2Retries = 0;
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
    true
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
      true
    );
  }

  let finalClips = snapToTranscriptBoundaries(
    pass2Check.clips,
    transcript,
    videoDuration
  );

  // Enforce non-overlap & strict bounds after boundary snapping
  finalClips = sanitizeClipsFallback(
    finalClips.length > 0 ? finalClips : pass1Candidates,
    videoDuration,
    clipsRequested
  );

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
