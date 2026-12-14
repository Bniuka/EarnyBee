export type EditorialLayoutId = "A" | "B" | "C" | "D" | "E" | "F";
export type EditorialLayoutChoice = "auto" | EditorialLayoutId;
export type EditorialBlendMode = "difference" | "normal";
export type EditorialSide = "left" | "right";
export type EditorialScriptVariant = "C1" | "C2" | "C3" | "C4";

export type EditorialFontKey =
  | "cleanSans"
  | "flourishScript"
  | "displaySerif"
  | "boldScript"
  | "giantCondensed"
  | "outlineSans"
  | "leadInItalic"
  | "leftStackSans";

export interface EditorialFontSpec {
  family: string;
  file: string;
  weight: number;
  style: "normal" | "italic";
}

export interface EditorialScriptLineSpec {
  font: EditorialFontKey;
  sizeRatioW: number;
  color: string;
  blend: EditorialBlendMode;
  shadow: boolean;
  offsetXRatioW: number;
  dyRatioFont: number;
  titleCase: boolean;
}

export interface EditorialPreset {
  id: "editorial_mix";
  name: string;
  version: number;
  safeMarginRatio: number;
  aspectScale: {
    portraitAspectThreshold: number;
    portraitFontMultiplier: number;
    portraitMaxLineWidthRatio: number;
    landscapeMaxLineWidthRatio: number;
  };
  fonts: Record<EditorialFontKey, EditorialFontSpec>;
  colors: Record<string, string>;
  shadows: {
    accentSoft: {
      color: string;
      alpha: number;
      blurRatioW: number;
      offsetXRatioW: number;
      offsetYRatioW: number;
    };
  };
  timing: {
    minWordsPerPhrase: number;
    maxWordsPerPhrase: number;
    maxCharsPerPhrase: number;
    pauseSplitSec: number;
    shotCutSnapMarginSec: number;
    phraseTailHoldSec: number;
    fastSpeechMaxAvgWordSec: number;
  };
  layouts: {
    A: {
      label: string;
      description: string;
      font: EditorialFontKey;
      sizeRatioW: number;
      yMinRatioH: number;
      yMaxRatioH: number;
      defaultYRatioH: number;
      color: string;
      blend: EditorialBlendMode;
      lineHeightMultiplier: number;
    };
    B: {
      label: string;
      description: string;
      font: EditorialFontKey;
      emphasisFont: EditorialFontKey;
      sizeRatioW: number;
      emphasisSizeRatioW: number;
      yRatioH: number;
      color: string;
      blend: EditorialBlendMode;
    };
    C: {
      label: string;
      description: string;
      yStartRatioH: number;
      leftZoneCenterRatioW: number;
      rightZoneCenterRatioW: number;
      maxZoneWidthRatioW: number;
      variants: Record<EditorialScriptVariant, EditorialScriptLineSpec[]>;
    };
    D: {
      label: string;
      description: string;
      font: EditorialFontKey;
      targetWidthRatioW: number;
      targetHeightRatioH: number;
      centerYRatioH: number;
      portraitCenterYRatioH: number;
      color: string;
      blend: EditorialBlendMode;
      leadIn: {
        font: EditorialFontKey;
        sizeRatioW: number;
        color: string;
        blend: EditorialBlendMode;
        gapRatioH: number;
      };
      behindPerson: boolean;
      minMatteCoverageRatio: number;
      maxMatteOcclusionRatio: number;
    };
    E: {
      label: string;
      description: string;
      font: EditorialFontKey;
      targetWidthRatioW: number;
      maxHeightRatioH: number;
      centerYRatioH: number;
      portraitCenterYRatioH: number;
      strokeColor: string;
      strokeWidthPx720: number;
      blend: EditorialBlendMode;
      behindPerson: boolean;
      minMatteCoverageRatio: number;
      maxMatteOcclusionRatio: number;
    };
    F: {
      label: string;
      description: string;
      font: EditorialFontKey;
      sizeRatioW: number;
      xLeftRatioW: number;
      yStartRatioH: number;
      lineHeightMultiplier: number;
      color: string;
      accentColor: string;
      blend: EditorialBlendMode;
      maxCharsPerLine: number;
    };
  };
  rules: {
    defaultLayoutRatio: number;
    behindPersonCooldownSec: number;
    maxConsecutiveSameLayout: number;
    closingWindowSec: number;
    minSingleKeywordChars: number;
    strongKeywords: string[];
    emotionalWords: string[];
    stopwords: string[];
  };
}

export interface EditorialTimedWord {
  text: string;
  start: number;
  end: number;
}

export interface TranscriptSegmentInput {
  text?: string;
  start: number;
  end: number;
  words?: Array<{
    word?: string;
    text?: string;
    start: number;
    end: number;
  }>;
}

export interface NormalizedBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PhraseSceneHint {
  hasPerson?: boolean;
  hasReliableMatte?: boolean;
  /** Median face box in normalized [0..1] frame coordinates */
  faceBox?: NormalizedBox | null;
  /** Protected eyes-to-mouth vertical band in normalized [0..1] frame coordinates */
  eyesMouthBand?: { yTop: number; yBottom: number } | null;
  /** Preferred empty side opposite the speaker's face */
  emptySide?: EditorialSide;
  /** True when the face fills a close-up fraction of frame height */
  isCloseUp?: boolean;
  /** Fraction of the behind-person word band covered by foreground matte (0..1) */
  matteOcclusionRatio?: number | null;
}

export interface EditorialPhraseOverride {
  layout?: EditorialLayoutChoice;
  emphasisWordIndex?: number | null;
  scriptVariant?: EditorialScriptVariant | null;
  side?: EditorialSide | null;
}

export interface EditorialClipOverrides {
  phrases?: Record<string, EditorialPhraseOverride>;
}

export interface PlannedEditorialPhrase {
  index: number;
  words: EditorialTimedWord[];
  start: number;
  end: number;
  layout: EditorialLayoutId;
  autoLayout: EditorialLayoutId;
  emphasisWordIndex: number;
  scriptVariant: EditorialScriptVariant;
  side: EditorialSide;
  /** True when behind-person layout D/E was requested/auto-selected */
  behindPerson: boolean;
  scene: PhraseSceneHint;
}

export interface EditorialRenderPlan {
  presetId: "editorial_mix";
  clipDuration: number;
  shotCuts: number[];
  phrases: PlannedEditorialPhrase[];
}
