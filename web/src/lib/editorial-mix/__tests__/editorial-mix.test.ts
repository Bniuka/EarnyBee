import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  EDITORIAL_MIX_PRESET,
  extractEditorialClipWords,
  planEditorialMixPhrases,
} from "../planner";
import type { TranscriptSegmentInput } from "../types";

const SAMPLE_SEGMENTS: TranscriptSegmentInput[] = [
  {
    start: 0.0,
    end: 4.5,
    text: "What are small behaviors that people are unconsciously doing",
    words: [
      { word: "What", start: 0.05, end: 0.3 },
      { word: "are", start: 0.3, end: 0.5 },
      { word: "small", start: 0.5, end: 0.85 },
      { word: "behaviors", start: 0.9, end: 1.6 },
      { word: "that", start: 1.7, end: 1.95 },
      { word: "people", start: 1.95, end: 2.35 },
      { word: "are", start: 2.45, end: 2.7 },
      { word: "unconsciously", start: 2.7, end: 3.4 },
      { word: "doing", start: 3.4, end: 3.9 },
    ],
  },
  {
    start: 4.5,
    end: 19.5,
    text: "and it's making them appear weak insecure and desperate people who talk right who are always themselves blathering their feelings That makes you look weak",
    words: [
      { word: "and", start: 4.6, end: 4.85 },
      { word: "it's", start: 4.85, end: 5.1 },
      { word: "making", start: 5.1, end: 5.45 },
      { word: "them", start: 5.45, end: 5.75 },
      { word: "appear", start: 5.95, end: 6.35 },
      { word: "weak", start: 6.35, end: 6.85 },
      { word: "insecure", start: 7.1, end: 7.6 },
      { word: "and", start: 7.6, end: 7.8 },
      { word: "desperate.", start: 7.8, end: 8.4 },
      { word: "people", start: 8.6, end: 8.8 },
      { word: "who", start: 8.8, end: 8.95 },
      { word: "talk", start: 8.95, end: 9.15 },
      { word: "right,", start: 9.2, end: 9.55 },
      { word: "who", start: 10.6, end: 10.8 },
      { word: "are", start: 10.8, end: 11.0 },
      { word: "always", start: 11.0, end: 11.35 },
      { word: "themselves", start: 11.35, end: 12.1 },
      { word: "blathering", start: 12.4, end: 13.0 },
      { word: "their", start: 15.2, end: 15.55 },
      { word: "feelings", start: 15.55, end: 16.3 },
      { word: "That", start: 17.0, end: 17.3 },
      { word: "makes", start: 17.3, end: 17.75 },
      { word: "you", start: 17.75, end: 18.0 },
      { word: "look", start: 18.0, end: 18.3 },
      { word: "weak", start: 18.3, end: 18.9 },
    ],
  },
];

const SAMPLE_CUTS = [1.65, 2.4, 4.5, 5.85, 8.5, 12.25, 15.0, 16.8];

test("Editorial Mix preset JSON is byte-identical between web and worker", () => {
  const repoRoot = path.resolve(process.cwd(), "..");
  const webPresetPath = path.join(
    repoRoot,
    "web",
    "src",
    "lib",
    "editorial-mix",
    "preset.json"
  );
  const workerPresetPath = path.join(
    repoRoot,
    "worker",
    "assets",
    "presets",
    "editorial_mix_preset.json"
  );
  assert.equal(
    fs.readFileSync(webPresetPath, "utf-8"),
    fs.readFileSync(workerPresetPath, "utf-8")
  );

  // Every bundled font declared in preset exists in both web/public and worker/assets
  for (const fontSpec of Object.values(EDITORIAL_MIX_PRESET.fonts)) {
    assert.ok(
      fs.existsSync(
        path.join(repoRoot, "web", "public", "fonts", "editorial-mix", fontSpec.file)
      ),
      `Missing web font ${fontSpec.file}`
    );
    assert.ok(
      fs.existsSync(
        path.join(repoRoot, "worker", "assets", "fonts", "editorial-mix", fontSpec.file)
      ),
      `Missing worker font ${fontSpec.file}`
    );
  }
});

test("Editorial Mix planner produces varied layouts, respects D/E cooldown, shot cuts, and overrides", () => {
  const words = extractEditorialClipWords(SAMPLE_SEGMENTS, 0, 19.5);
  const plan = planEditorialMixPhrases(words, {
    clipDuration: 19.5,
    shotCuts: SAMPLE_CUTS,
    defaultHasPersonMatte: true,
    overrides: {
      phrases: {
        "7": { layout: "B", emphasisWordIndex: 2 },
      },
    },
  });

  assert.ok(plan.phrases.length >= 10);
  // Every phrase has 1-4 words
  for (const p of plan.phrases) {
    assert.ok(p.words.length >= 1 && p.words.length <= 4);
  }
  // Phrase 0 starts with clean line A
  assert.equal(plan.phrases[0]!.layout, "A");
  // "behaviors" stands alone and gets behind-person E
  const behaviorsPhrase = plan.phrases.find(
    (p) => p.words.map((w) => w.text).join(" ") === "behaviors"
  );
  assert.ok(behaviorsPhrase);
  assert.equal(behaviorsPhrase.layout, "E");
  // "who are always themselves" gets behind-person D after >=8.5s cooldown
  const themselvesPhrase = plan.phrases.find((p) =>
    p.words.some((w) => w.text === "themselves")
  );
  assert.ok(themselvesPhrase);
  assert.equal(themselvesPhrase.layout, "D");
  assert.ok(themselvesPhrase.start - behaviorsPhrase.start >= 8.5);
  // Closing statement gets left stack F
  const hasClosingF = plan.phrases.slice(-2).some((p) => p.layout === "F");
  assert.ok(hasClosingF, "Expected a closing phrase to use layout F");
  // Manual override respected
  assert.equal(plan.phrases[7]!.layout, "B");
  assert.equal(plan.phrases[7]!.emphasisWordIndex, 2);

  // Without reliable matte, behind-person D/E never triggers automatically
  const noMattePlan = planEditorialMixPhrases(words, {
    clipDuration: 19.5,
    shotCuts: SAMPLE_CUTS,
    defaultHasPersonMatte: false,
  });
  for (const p of noMattePlan.phrases) {
    assert.notEqual(p.layout, "D");
    assert.notEqual(p.layout, "E");
  }
});

test("Editorial Mix TypeScript and Python planners produce identical JSON plans", () => {
  const repoRoot = path.resolve(process.cwd(), "..");
  const venvPy = path.join(repoRoot, "worker", ".venv", "Scripts", "python.exe");
  const pyBin = fs.existsSync(venvPy) ? venvPy : "python";

  const overrides = {
    phrases: {
      "2": { layout: "A" as const },
      "7": { layout: "B" as const, emphasisWordIndex: 2 },
    },
  };
  const words = extractEditorialClipWords(SAMPLE_SEGMENTS, 0, 19.5);
  const tsPlan = planEditorialMixPhrases(words, {
    clipDuration: 19.5,
    shotCuts: SAMPLE_CUTS,
    defaultHasPersonMatte: true,
    overrides,
  });

  const pyScript = `
import json, sys
sys.path.insert(0, sys.argv[1])
from app.services.editorial_mix.planner import extract_editorial_clip_words, plan_editorial_mix_phrases
payload = json.loads(sys.stdin.read())
words = extract_editorial_clip_words(payload["segments"], 0.0, 19.5)
plan = plan_editorial_mix_phrases(
    words,
    clip_duration=19.5,
    shot_cuts=payload["cuts"],
    default_has_person_matte=True,
    overrides=payload["overrides"],
).to_dict()
print(json.dumps(plan))
`;

  const stdout = execFileSync(
    pyBin,
    ["-c", pyScript, path.join(repoRoot, "worker")],
    {
      input: JSON.stringify({
        segments: SAMPLE_SEGMENTS,
        cuts: SAMPLE_CUTS,
        overrides,
      }),
      encoding: "utf-8",
    }
  );
  const pyPlan = JSON.parse(stdout);
  assert.deepEqual(pyPlan, tsPlan);
});
