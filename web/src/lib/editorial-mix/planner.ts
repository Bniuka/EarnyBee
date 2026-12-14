import presetData from "./preset.json";
import type {
  EditorialClipOverrides,
  EditorialLayoutId,
  EditorialPreset,
  EditorialRenderPlan,
  EditorialScriptVariant,
  EditorialSide,
  EditorialTimedWord,
  PhraseSceneHint,
  PlannedEditorialPhrase,
  TranscriptSegmentInput,
} from "./types";

export const EDITORIAL_MIX_PRESET: EditorialPreset =
  presetData as unknown as EditorialPreset;

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

export function cleanEditorialToken(text: string): string {
  return text
    .replace(/[^a-zA-Z0-9'-]+/g, "")
    .replace(/^['-]+|['-]+$/g, "")
    .toLowerCase();
}

/**
 * Extracts clip-relative timed words matching `worker/app/services/captions.py:extract_clip_words`.
 */
export function extractEditorialClipWords(
  segments: readonly TranscriptSegmentInput[],
  clipStart: number,
  clipEnd: number
): EditorialTimedWord[] {
  const clipDur = Math.max(0.1, clipEnd - clipStart);
  const words: EditorialTimedWord[] = [];

  for (const seg of segments) {
    const segStart = Number(seg.start ?? 0);
    const segEnd = Number(seg.end ?? segStart);
    if (segEnd <= clipStart || segStart >= clipEnd) continue;

    if (Array.isArray(seg.words) && seg.words.length > 0) {
      for (const w of seg.words) {
        const wText = String(w.word ?? w.text ?? "").trim();
        if (!wText) continue;
        const ws = Number(w.start ?? segStart);
        const we = Number(w.end ?? ws + 0.2);
        if (we <= clipStart || ws >= clipEnd) continue;
        const relS = Math.max(0, ws - clipStart);
        const relE = Math.min(clipDur, Math.max(relS + 0.08, we - clipStart));
        words.push({ text: wText, start: round3(relS), end: round3(relE) });
      }
      continue;
    }

    const segText = String(seg.text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const tokens = segText.split(" ").filter(Boolean);
    if (tokens.length === 0) continue;

    const effStart = Math.max(clipStart, segStart);
    const effEnd = Math.min(clipEnd, Math.max(effStart + 0.2, segEnd));
    const span = effEnd - effStart;
    const weights = tokens.map((tok) => tok.length + 2);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let cursor = effStart - clipStart;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      const wDur = span * (weights[i]! / totalWeight);
      const relS = Math.max(0, cursor);
      const relE = Math.min(clipDur, Math.max(relS + 0.08, cursor + wDur));
      words.push({ text: tok, start: round3(relS), end: round3(relE) });
      cursor += wDur;
    }
  }

  words.sort((a, b) => a.start - b.start);
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i]!.end > words[i + 1]!.start) {
      words[i]!.end = round3(
        Math.max(words[i]!.start + 0.05, words[i + 1]!.start)
      );
    }
  }

  return words;
}

function hasCutBetween(
  shotCuts: readonly number[],
  tA: number,
  tB: number,
  margin: number
): boolean {
  for (const cut of shotCuts) {
    if (cut > tA + margin && cut <= tB + margin) {
      return true;
    }
  }
  return false;
}

function firstCutAfter(
  shotCuts: readonly number[],
  tStart: number,
  tEnd: number,
  margin: number
): number | null {
  for (const cut of shotCuts) {
    if (cut > tStart + margin && cut < tEnd) {
      return cut;
    }
  }
  return null;
}

export function groupEditorialWords(
  words: readonly EditorialTimedWord[],
  preset: EditorialPreset = EDITORIAL_MIX_PRESET,
  shotCuts: readonly number[] = []
): EditorialTimedWord[][] {
  const strongSet = new Set(preset.rules.strongKeywords);
  const stopSet = new Set(preset.rules.stopwords);
  const maxWords = preset.timing.maxWordsPerPhrase;
  const maxChars = preset.timing.maxCharsPerPhrase;
  const pauseSplit = preset.timing.pauseSplitSec;
  const cutMargin = preset.timing.shotCutSnapMarginSec;
  const minKwChars = preset.rules.minSingleKeywordChars;

  const groups: EditorialTimedWord[][] = [];
  let current: EditorialTimedWord[] = [];
  let currentChars = 0;

  for (const w of words) {
    const wordLen = w.text.length;
    let startsNew = false;

    if (current.length > 0) {
      const prev = current[current.length - 1]!;
      const gap = w.start - prev.end;
      const prevSentenceEnd = /[.!?]$/.test(prev.text);
      const prevClauseEnd = /[,;:]$/.test(prev.text);
      const cutOccurred = hasCutBetween(shotCuts, prev.start, w.start, cutMargin);

      const cleanCurr = cleanEditorialToken(w.text);
      const isStrongCurr =
        strongSet.has(cleanCurr) && cleanCurr.length >= minKwChars;

      const prevClean0 = cleanEditorialToken(current[0]!.text);
      const prevWasStandaloneStrong =
        current.length === 1 &&
        strongSet.has(prevClean0) &&
        prevClean0.length >= minKwChars;

      // Check whether `current` is strictly short lead-in/stopwords (e.g. "who are always")
      const leadInExtra = new Set(["always", "never", "still", "only", "even"]);
      const currentHasContentWord = current.some((cw) => {
        const cc = cleanEditorialToken(cw.text);
        return cc.length > 4 && !stopSet.has(cc) && !leadInExtra.has(cc);
      });
      const currentAllLeadIn =
        current.length <= 3 &&
        !currentHasContentWord &&
        current.every((cw) => {
          const cc = cleanEditorialToken(cw.text);
          return stopSet.has(cc) || cc.length <= 6;
        });

      if (
        cutOccurred ||
        prevSentenceEnd ||
        gap > pauseSplit ||
        current.length >= maxWords ||
        currentChars + 1 + wordLen > maxChars ||
        (prevClauseEnd && current.length >= 2) ||
        prevWasStandaloneStrong ||
        (isStrongCurr && current.length >= 2 && !currentAllLeadIn)
      ) {
        startsNew = true;
      }
    }

    if (startsNew) {
      groups.push(current);
      current = [w];
      currentChars = wordLen;
    } else {
      current.push(w);
      currentChars += wordLen + (current.length > 1 ? 1 : 0);
    }
  }

  if (current.length > 0) {
    groups.push(current);
  }

  return groups;
}

export function pickEditorialEmphasisIndex(
  words: readonly EditorialTimedWord[],
  preset: EditorialPreset = EDITORIAL_MIX_PRESET
): number {
  const strongSet = new Set(preset.rules.strongKeywords);
  const emotionalSet = new Set(preset.rules.emotionalWords);
  const stopSet = new Set(preset.rules.stopwords);

  let bestIdx = Math.max(0, words.length - 1);
  let bestScore = -1;

  for (let idx = 0; idx < words.length; idx++) {
    const clean = cleanEditorialToken(words[idx]!.text);
    let score: number;
    if (strongSet.has(clean)) {
      score = 120 + clean.length;
    } else if (emotionalSet.has(clean)) {
      score = 95 + clean.length;
    } else if (clean && !stopSet.has(clean)) {
      score = 40 + Math.min(clean.length, 16);
    } else {
      score = clean.length;
    }
    if (score >= bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}

export interface PlanEditorialOptions {
  preset?: EditorialPreset;
  clipDuration?: number;
  shotCuts?: readonly number[];
  /** Optional per-phrase scene analysis hints (length === grouped phrases or sparse by index) */
  sceneHintsByPhrase?: readonly PhraseSceneHint[];
  /** Global default when per-phrase matte hints aren't supplied (e.g. preview without matte) */
  defaultHasPersonMatte?: boolean;
  overrides?: EditorialClipOverrides | null;
}

const VALID_LAYOUTS = new Set<EditorialLayoutId>(["A", "B", "C", "D", "E", "F"]);
const VALID_VARIANTS = new Set<EditorialScriptVariant>(["C1", "C2", "C3", "C4"]);

function isMatteReadableForLayout(
  layout: "D" | "E",
  scene: PhraseSceneHint,
  preset: EditorialPreset
): boolean {
  if (scene.hasReliableMatte === false || scene.hasPerson === false) {
    return false;
  }
  const occ = scene.matteOcclusionRatio;
  if (typeof occ === "number" && Number.isFinite(occ)) {
    const spec = preset.layouts[layout];
    if (occ < spec.minMatteCoverageRatio || occ > spec.maxMatteOcclusionRatio) {
      return false;
    }
  }
  return true;
}

/**
 * Deterministically plans phrases, auto-assigned layouts (A-F), emphasis words,
 * script variants, and applies per-phrase manual overrides.
 * Guaranteed to match `worker/app/services/editorial_mix/planner.py` identically.
 */
export function planEditorialMixPhrases(
  words: readonly EditorialTimedWord[],
  options: PlanEditorialOptions = {}
): EditorialRenderPlan {
  const preset = options.preset ?? EDITORIAL_MIX_PRESET;
  const shotCuts = [...(options.shotCuts ?? [])].sort((a, b) => a - b);
  const groups = groupEditorialWords(words, preset, shotCuts);

  const inferredDuration =
    words.length > 0 ? words[words.length - 1]!.end + preset.timing.phraseTailHoldSec : 0;
  const clipDuration = round3(
    Math.max(inferredDuration, Number(options.clipDuration ?? 0))
  );

  const strongSet = new Set(preset.rules.strongKeywords);
  const emotionalSet = new Set(preset.rules.emotionalWords);
  const stopSet = new Set(preset.rules.stopwords);

  const overridesMap = options.overrides?.phrases ?? {};
  const defaultHasMatte = options.defaultHasPersonMatte ?? false;

  const layoutCounts: Record<EditorialLayoutId, number> = {
    A: 0,
    B: 0,
    C: 0,
    D: 0,
    E: 0,
    F: 0,
  };
  let lastLayout: EditorialLayoutId | null = null;
  let consecutiveSame = 0;
  let lastBehindTime = -999.0;
  let nextBehindChoice: "E" | "D" = "E";
  let twoLineCIndex = 0;
  const twoLineVariants: readonly EditorialScriptVariant[] = ["C2", "C3", "C4"];

  const phrases: PlannedEditorialPhrase[] = [];
  const totalPhrases = groups.length;

  for (let i = 0; i < totalPhrases; i++) {
    const group = groups[i]!;
    const pStart = round3(group[0]!.start);
    let pEnd = group[group.length - 1]!.end + preset.timing.phraseTailHoldSec;

    if (i + 1 < totalPhrases) {
      const nextStart = groups[i + 1]![0]!.start;
      pEnd = Math.min(pEnd, nextStart);
    }

    const cutBeforeEnd = firstCutAfter(
      shotCuts,
      pStart,
      pEnd,
      preset.timing.shotCutSnapMarginSec
    );
    if (cutBeforeEnd !== null) {
      pEnd = Math.min(pEnd, cutBeforeEnd);
    }

    if (clipDuration > 0) {
      pEnd = Math.min(pEnd, clipDuration);
    }
    pEnd = round3(Math.max(group[group.length - 1]!.start + 0.08, pEnd));

    const rawHint = options.sceneHintsByPhrase?.[i] ?? {};
    const scene: PhraseSceneHint = {
      hasPerson: rawHint.hasPerson ?? defaultHasMatte,
      hasReliableMatte: rawHint.hasReliableMatte ?? defaultHasMatte,
      faceBox: rawHint.faceBox ?? null,
      eyesMouthBand: rawHint.eyesMouthBand ?? null,
      emptySide: rawHint.emptySide ?? "left",
      isCloseUp: rawHint.isCloseUp ?? false,
      matteOcclusionRatio: rawHint.matteOcclusionRatio ?? null,
    };

    const autoEmphasisIdx = pickEditorialEmphasisIndex(group, preset);
    const emphasisWordClean = cleanEditorialToken(group[autoEmphasisIdx]!.text);
    const hasStrongKeyword =
      strongSet.has(emphasisWordClean) ||
      (!stopSet.has(emphasisWordClean) && emphasisWordClean.length >= 8);
    const hasEmotionalWord = group.some((w) =>
      emotionalSet.has(cleanEditorialToken(w.text))
    );

    const avgWordDur =
      group.reduce((sum, w) => sum + Math.max(0.05, w.end - w.start), 0) /
      Math.max(1, group.length);
    const isFastPunchy =
      avgWordDur <= preset.timing.fastSpeechMaxAvgWordSec && group.length <= 3;

    const isClosingPhrase =
      layoutCounts.F === 0 &&
      totalPhrases >= 4 &&
      group.length >= 3 &&
      (i === totalPhrases - 1 ||
        (i === totalPhrases - 2 && groups[totalPhrases - 1]!.length <= 2)) &&
      (clipDuration <= 0 || clipDuration - pStart <= preset.rules.closingWindowSec);

    const canBehindNow =
      i > 0 &&
      pStart - lastBehindTime >= preset.rules.behindPersonCooldownSec &&
      hasStrongKeyword &&
      scene.hasReliableMatte === true &&
      scene.hasPerson === true;

    const canLeadInGiant =
      group.length >= 2 &&
      group.length <= 4 &&
      autoEmphasisIdx === group.length - 1;

    // Choose automatic layout following Section 4 rules
    let autoLayout: EditorialLayoutId = "A";

    if (i === 0) {
      autoLayout = "A";
    } else if (isClosingPhrase && lastLayout !== "F") {
      autoLayout = "F";
    } else if (
      canBehindNow &&
      group.length === 1 &&
      isMatteReadableForLayout(nextBehindChoice, scene, preset)
    ) {
      autoLayout = nextBehindChoice;
    } else if (
      canBehindNow &&
      canLeadInGiant &&
      isMatteReadableForLayout("D", scene, preset)
    ) {
      autoLayout = "D";
    } else {
      const assignedSoFar = Math.max(1, i);
      const ratioA = layoutCounts.A / assignedSoFar;
      const mustSwitchFromA =
        lastLayout === "A" && consecutiveSame >= preset.rules.maxConsecutiveSameLayout;
      const preferAnchorA =
        lastLayout !== "A" && ratioA < preset.rules.defaultLayoutRatio - 0.04;

      if (preferAnchorA && !hasEmotionalWord && !isFastPunchy) {
        autoLayout = "A";
      } else if (
        lastLayout !== "C" &&
        group.length >= 2 &&
        group.length <= 3 &&
        (hasEmotionalWord || scene.isCloseUp || mustSwitchFromA)
      ) {
        autoLayout = "C";
      } else if (
        lastLayout !== "B" &&
        group.length <= 3 &&
        (isFastPunchy || mustSwitchFromA || (group.length === 1 && hasEmotionalWord))
      ) {
        autoLayout = "B";
      } else if (mustSwitchFromA) {
        autoLayout = group.length >= 2 && group.length <= 3 ? "C" : "B";
      } else {
        autoLayout = "A";
      }
    }

    // Apply per-phrase manual override if supplied
    const ov = overridesMap[String(i)];
    let finalLayout: EditorialLayoutId = autoLayout;
    if (ov?.layout && ov.layout !== "auto" && VALID_LAYOUTS.has(ov.layout)) {
      finalLayout = ov.layout;
    }

    let finalEmphasisIdx = autoEmphasisIdx;
    if (
      typeof ov?.emphasisWordIndex === "number" &&
      Number.isInteger(ov.emphasisWordIndex) &&
      ov.emphasisWordIndex >= 0 &&
      ov.emphasisWordIndex < group.length
    ) {
      finalEmphasisIdx = ov.emphasisWordIndex;
    }

    let scriptVariant: EditorialScriptVariant;
    if (ov?.scriptVariant && VALID_VARIANTS.has(ov.scriptVariant)) {
      scriptVariant = ov.scriptVariant;
    } else if (group.length >= 3) {
      scriptVariant = "C1";
    } else {
      scriptVariant = twoLineVariants[twoLineCIndex % twoLineVariants.length]!;
      if (finalLayout === "C") {
        twoLineCIndex += 1;
      }
    }

    const side: EditorialSide =
      ov?.side === "left" || ov?.side === "right"
        ? ov.side
        : (scene.emptySide ?? "left");

    // Update layout rhythm trackers
    layoutCounts[finalLayout] += 1;
    if (finalLayout === lastLayout) {
      consecutiveSame += 1;
    } else {
      lastLayout = finalLayout;
      consecutiveSame = 1;
    }
    if (finalLayout === "D" || finalLayout === "E") {
      lastBehindTime = pStart;
      nextBehindChoice = finalLayout === "E" ? "D" : "E";
    }

    phrases.push({
      index: i,
      words: group,
      start: pStart,
      end: pEnd,
      layout: finalLayout,
      autoLayout,
      emphasisWordIndex: finalEmphasisIdx,
      scriptVariant,
      side,
      behindPerson: finalLayout === "D" || finalLayout === "E",
      scene,
    });
  }

  return {
    presetId: "editorial_mix",
    clipDuration,
    shotCuts: shotCuts.map(round3),
    phrases,
  };
}
