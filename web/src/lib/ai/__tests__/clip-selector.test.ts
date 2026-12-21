import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GeminiOverloadedError,
  formatCandidateContextForPrompt,
  formatGeminiErrorMessage,
  formatTranscriptForPrompt,
  isGeminiOverloadedError,
  isGeminiRateLimitError,
  parseGeminiRetryDelaySeconds,
  splitTranscriptIntoChunks,
  type SelectedClip,
  type TranscriptSegmentInput,
} from "../clip-selector";

function makeSyntheticTranscript(count: number, stepSec = 3): TranscriptSegmentInput[] {
  const segments: TranscriptSegmentInput[] = [];
  for (let i = 0; i < count; i++) {
    const start = i * stepSec;
    const end = start + stepSec;
    segments.push({
      start,
      end,
      text: `This is spoken segment number ${i + 1} with meaningful words for testing transcript compression.`,
    });
  }
  return segments;
}

describe("Gemini clip-selector — compact formatting, chunking & Pass 2 context", () => {
  it("merges consecutive micro-segments on long transcripts to significantly cut token overhead", () => {
    const segments = makeSyntheticTranscript(240, 2.5);
    const compact = formatTranscriptForPrompt(segments);
    const compactLines = compact.split("\n");

    assert.ok(compactLines.length < segments.length / 2, "Expected at least 2x fewer timestamped lines");
    assert.ok(compact.includes("segment number 1 "), "Preserves beginning speech");
    assert.ok(compact.includes("segment number 240 "), "Preserves ending speech");
  });

  it("splits very long transcripts into overlapping chunks staying within the char budget", () => {
    // ~1,200 segments (~1 hour) with a tight 8,000-char chunk cap for deterministic testing
    const segments = makeSyntheticTranscript(1200, 3);
    const chunks = splitTranscriptIntoChunks(segments, 8_000, 60);

    assert.ok(chunks.length >= 3, `Expected multiple chunks, got ${chunks.length}`);
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i]!;
      assert.ok(
        ch.formattedText.length <= 8_000,
        `Chunk ${i} exceeded budget (${ch.formattedText.length} > 8000)`
      );
      if (i > 0) {
        const prev = chunks[i - 1]!;
        assert.ok(
          ch.startSec < prev.endSec,
          `Expected overlap between chunk ${i - 1} (end=${prev.endSec}) and chunk ${i} (start=${ch.startSec})`
        );
        assert.ok(
          ch.endSec > prev.endSec,
          "Expected each chunk to advance strictly forward"
        );
      }
    }
    assert.equal(chunks[0]!.startSec, 0);
    assert.ok(chunks[chunks.length - 1]!.endSec >= 3590);
  });

  it("extracts only focused surrounding transcript windows for Pass 2 instead of resending full transcript", () => {
    const segments = makeSyntheticTranscript(1000, 3); // 3000s total
    const candidates: SelectedClip[] = [
      {
        start_time: 120,
        end_time: 160,
        score: 92,
        category: "exciting",
        hook_line: "Hook 1",
        hook_title: "Title 1",
        moral_summary: null,
        reason: "Strong hook",
        virality_reasons: ["Strong hook"],
      },
      {
        start_time: 2400,
        end_time: 2440,
        score: 88,
        category: "insight",
        hook_line: "Hook 2",
        hook_title: "Title 2",
        moral_summary: "Lesson",
        reason: "Actionable insight",
        virality_reasons: ["Actionable"],
      },
    ];

    const fullText = formatTranscriptForPrompt(segments);
    const focusedText = formatCandidateContextForPrompt(segments, candidates, 20);

    assert.ok(
      focusedText.length < fullText.length * 0.25,
      `Expected focused Pass 2 context (${focusedText.length}) to be <25% of full transcript (${fullText.length})`
    );
    assert.ok(focusedText.includes("..."), "Disjoint windows should be separated cleanly");
    assert.ok(focusedText.includes("segment number 45 "), "Includes first candidate window");
    assert.ok(focusedText.includes("segment number 805 "), "Includes second candidate window");
    assert.ok(!focusedText.includes("segment number 400 "), "Excludes unrelated middle transcript");
  });
});

describe("Gemini clip-selector — 429 rate-limit parsing & friendly errors", () => {
  const sample429Payload = JSON.stringify({
    error: {
      code: 429,
      message:
        "You exceeded your current quota, please check your plan and billing details.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 250000, model: gemini-3.6-flash.\nPlease retry in 15.436656045s.",
      status: "RESOURCE_EXHAUSTED",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "15s" }],
    },
  });

  it("detects Gemini 429 RESOURCE_EXHAUSTED errors and extracts retry delay seconds", () => {
    const err = new Error(sample429Payload);
    assert.equal(isGeminiRateLimitError(err), true);
    assert.equal(parseGeminiRetryDelaySeconds(err), 15);

    const proseErr = new Error("Quota exceeded. Please retry in 22.4s.");
    assert.equal(isGeminiRateLimitError(proseErr), true);
    assert.equal(parseGeminiRetryDelaySeconds(proseErr), 23);
  });

  it("formats raw Gemini 429 JSON into a clean user-facing message", () => {
    const formatted = formatGeminiErrorMessage(new Error(sample429Payload));
    assert.ok(!formatted.includes('{"error"'), "Must not expose raw JSON blob");
    assert.ok(formatted.includes("rate limit"), "Explains rate limit clearly");
    assert.ok(formatted.includes("~15s"), "Includes parsed retry delay");
    assert.ok(formatted.includes("No credits were charged"), "Reassures user about credits");
  });

  it("detects Gemini 503 high-demand UNAVAILABLE errors and formats a friendly message", () => {
    const sample503Payload = JSON.stringify({
      error: {
        code: 503,
        message:
          "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.",
        status: "UNAVAILABLE",
      },
    });
    const err = new Error(sample503Payload);
    assert.equal(isGeminiOverloadedError(err), true);
    assert.equal(isGeminiRateLimitError(err), false);

    const formatted = formatGeminiErrorMessage(err);
    assert.ok(!formatted.includes('{"error"'), "Must not expose raw JSON blob");
    assert.ok(formatted.includes("high demand"), "Explains high demand clearly");
    assert.ok(formatted.includes("no credits were charged"), "Reassures user about credits");

    const overloadErr = new GeminiOverloadedError(formatted, 10);
    assert.equal(isGeminiOverloadedError(overloadErr), true);
    assert.equal(formatGeminiErrorMessage(overloadErr), formatted);
  });
});
