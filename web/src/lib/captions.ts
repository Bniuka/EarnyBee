export const CAPTION_STYLE_IDS = [
  "default",
  "bold_yellow",
  "word_by_word",
  "kinetic_editorial",
  "editorial_mix",
] as const;

export type CaptionStylePreset = (typeof CAPTION_STYLE_IDS)[number];

export const CAPTION_POSITIONS = ["bottom", "middle", "top"] as const;

export type CaptionPosition = (typeof CAPTION_POSITIONS)[number];

export const CAPTION_POSITION_OPTIONS: ReadonlyArray<{
  id: CaptionPosition;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    id: "top",
    label: "Top Center",
    shortLabel: "Top",
    hint: "Upper center of the 9:16 frame",
  },
  {
    id: "middle",
    label: "Middle Center",
    shortLabel: "Middle",
    hint: "Dead center of the 9:16 frame",
  },
  {
    id: "bottom",
    label: "Bottom Center",
    shortLabel: "Bottom",
    hint: "Classic lower-third center",
  },
];

export function isCaptionStylePreset(val: unknown): val is CaptionStylePreset {
  return (
    typeof val === "string" &&
    (CAPTION_STYLE_IDS as readonly string[]).includes(val)
  );
}

export function isCaptionPosition(val: unknown): val is CaptionPosition {
  return (
    typeof val === "string" &&
    (CAPTION_POSITIONS as readonly string[]).includes(val)
  );
}

/**
 * Parses `caption_style` and `caption_position`, supporting both the dedicated
 * `caption_position` DB column and fallback `<style>@<position>#v<vol>` tokens.
 */
export function parseCaptionStyleAndPosition(
  rawStyle?: string | null,
  rawPosition?: string | null
): { style: CaptionStylePreset; position: CaptionPosition } {
  let cleanStyleRaw = (rawStyle ?? "").trim();
  let embeddedPos: CaptionPosition | null = null;

  // Strip optional fallback music volume suffix (`#v50`)
  if (cleanStyleRaw.includes("#")) {
    cleanStyleRaw = (cleanStyleRaw.split("#", 1)[0] ?? "").trim();
  }

  if (cleanStyleRaw.includes("@")) {
    const [stylePart, posPart] = cleanStyleRaw.split("@", 2);
    cleanStyleRaw = (stylePart ?? "").trim();
    const candidatePos = (posPart ?? "").trim().toLowerCase();
    if (isCaptionPosition(candidatePos)) {
      embeddedPos = candidatePos;
    }
  }

  const style: CaptionStylePreset = isCaptionStylePreset(cleanStyleRaw)
    ? cleanStyleRaw
    : "default";

  const normalizedPos = (rawPosition ?? "").trim().toLowerCase();
  const position: CaptionPosition = isCaptionPosition(normalizedPos)
    ? normalizedPos
    : (embeddedPos ?? "bottom");

  return { style, position };
}

/**
 * Fallback encoding when writing to a database where `caption_position`,
 * `music_volume`, and/or `smart_tracking_enabled` migrations have not yet been applied.
 */
export function encodeCaptionStyleWithPosition(
  style: CaptionStylePreset,
  position: CaptionPosition,
  musicVolume?: number | null,
  smartTracking?: boolean | null
): string {
  let encoded = position === "bottom" ? style : `${style}@${position}`;
  if (typeof musicVolume === "number" && Number.isFinite(musicVolume)) {
    const clamped = Math.max(0, Math.min(100, Math.round(musicVolume)));
    encoded += `#v${clamped}`;
  }
  if (smartTracking === false) {
    encoded += "#st0";
  } else if (smartTracking === true) {
    encoded += "#st1";
  }
  return encoded;
}

export const DEFAULT_MUSIC_VOLUME = 25;

export function isMissingCaptionPositionColumnError(
  err: { message?: string | null; details?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const combined = `${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  return combined.includes("caption_position");
}

export function isMissingMusicVolumeColumnError(
  err: { message?: string | null; details?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const combined = `${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  return combined.includes("music_volume");
}

export function isMissingSmartTrackingColumnError(
  err: { message?: string | null; details?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const combined = `${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  return combined.includes("smart_tracking_enabled");
}

export function isMissingCaptionOverridesColumnError(
  err: { message?: string | null; details?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const combined = `${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  return combined.includes("caption_overrides");
}
