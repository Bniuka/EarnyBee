import { z } from "zod";
import {
  CLIP_RESOLUTIONS,
  type ClipDurationSeconds,
  type ClipResolution,
} from "@/lib/pricing";

export const VIRAL_VIBES = [
  "luxury_money",
  "calm_environment",
  "happy_vibes",
  "hustle_grind",
  "aesthetic_mix",
] as const;
export type ViralVibe = (typeof VIRAL_VIBES)[number];

export const MONTAGE_ASPECT_RATIOS = ["9:16", "16:9"] as const;
export type MontageAspectRatio = (typeof MONTAGE_ASPECT_RATIOS)[number];

export const MONTAGE_PACING_MODES = ["fast", "balanced", "calm"] as const;
export type MontagePacingMode = (typeof MONTAGE_PACING_MODES)[number];

export const MONTAGE_TEXT_STYLES = [
  "classic_viral",
  "editorial_bold",
  "kinetic_flash",
  "none",
] as const;
export type MontageTextStyle = (typeof MONTAGE_TEXT_STYLES)[number];

export const MONTAGE_CLIP_COUNTS = [1, 3, 5, 10] as const;
export type MontageClipCount = (typeof MONTAGE_CLIP_COUNTS)[number];

export const MONTAGE_DURATIONS = [15, 20, 30] as const;
export type MontageDurationSeconds = (typeof MONTAGE_DURATIONS)[number];

export const MAX_MONTAGE_SOURCE_VIDEOS = 12;
export const MAX_SINGLE_VIDEO_DURATION_SECONDS = 3600; // 60 min per YouTube video
export const MAX_TOTAL_POOL_DURATION_SECONDS = 14400; // 4 hours combined YouTube footage

export interface ViralVibeMeta {
  id: ViralVibe;
  label: string;
  tagline: string;
  captures: string;
  sampleQuote: string;
  defaultPacing: MontagePacingMode;
  defaultTextStyle: MontageTextStyle;
  musicCategory: string;
  gradient: string;
  ring: string;
  badgeText: string;
}

export const VIRAL_VIBE_OPTIONS: readonly ViralVibeMeta[] = [
  {
    id: "luxury_money",
    label: "Luxury & Money",
    tagline: "Supercars, watches, cash, jets & main-character wealth energy",
    captures: "Cars, luxury interiors, cash, jewelry, penthouses, bold confidence shots",
    sampleQuote: "Trust me bro, 2027 is personal.",
    defaultPacing: "fast",
    defaultTextStyle: "classic_viral",
    musicCategory: "hard_life_lesson",
    gradient: "from-amber-500/20 via-orange-500/10 to-transparent",
    ring: "border-amber-400/50",
    badgeText: "Most Viral",
  },
  {
    id: "calm_environment",
    label: "Calm & Environment",
    tagline: "Peaceful scenery, sunsets, ocean waves, rain & serene golden hour",
    captures: "Nature, skies, water, trees, cozy coffee moments, slow cinematic views",
    sampleQuote: "Peace hits different when you stop rushing.",
    defaultPacing: "calm",
    defaultTextStyle: "editorial_bold",
    musicCategory: "emotional",
    gradient: "from-cyan-500/20 via-teal-500/10 to-transparent",
    ring: "border-cyan-400/50",
    badgeText: "Aesthetic",
  },
  {
    id: "happy_vibes",
    label: "Happy & Good Vibes",
    tagline: "Smiles, friends, sunshine, travel joy & feel-good celebrations",
    captures: "Laughter, smiling faces, friends together, sunny adventures, warm energy",
    sampleQuote: "Collect moments that feel like sunlight.",
    defaultPacing: "balanced",
    defaultTextStyle: "classic_viral",
    musicCategory: "happy",
    gradient: "from-pink-500/20 via-rose-500/10 to-transparent",
    ring: "border-pink-400/50",
    badgeText: "Feel Good",
  },
  {
    id: "hustle_grind",
    label: "Hustle & Grind",
    tagline: "Late-night coding, workouts, running, discipline & dark focus",
    captures: "Workspaces, running/gym, neon monitors, focused eyes, relentless motion",
    sampleQuote: "Man to man. Let them party, we have our own path.",
    defaultPacing: "fast",
    defaultTextStyle: "editorial_bold",
    musicCategory: "hard_life_lesson",
    gradient: "from-violet-500/20 via-indigo-500/10 to-transparent",
    ring: "border-violet-400/50",
    badgeText: "Discipline",
  },
  {
    id: "aesthetic_mix",
    label: "Cinematic Auto-Mix",
    tagline: "AI picks the visually sharpest, cleanest hero frames across all clips",
    captures: "Best lighting, sharpest subjects, dynamic movement & scenic highlights",
    sampleQuote: "One day you'll realize every small step mattered.",
    defaultPacing: "balanced",
    defaultTextStyle: "kinetic_flash",
    musicCategory: "emotional_life_lesson",
    gradient: "from-emerald-500/20 via-cyan-500/10 to-transparent",
    ring: "border-emerald-400/50",
    badgeText: "Smart Mix",
  },
];

export const MONTAGE_TEXT_STYLE_OPTIONS: ReadonlyArray<{
  id: MontageTextStyle;
  label: string;
  hint: string;
  sample: string;
}> = [
  {
    id: "classic_viral",
    label: "Classic Viral Hook",
    hint: "Full quote shown all at once in crisp bold white with dark outline (Reels/TikTok luxury style).",
    sample: "Trust me bro, 2027 is personal.",
  },
  {
    id: "editorial_bold",
    label: "Editorial Condensed",
    hint: "Full quote shown all at once in tall condensed type with cinematic drop shadow.",
    sample: "Man to man.\nLet them party, we have our own path.",
  },
  {
    id: "kinetic_flash",
    label: "Bold Impact Pop",
    hint: "Full quote shown all at once in large bold center type with a crisp opening pop-in.",
    sample: "One day you'll realize every small step mattered.",
  },
  {
    id: "none",
    label: "No Text Overlay",
    hint: "Pure aesthetic footage + music with zero text on screen.",
    sample: "Clean visual edit",
  },
];

export const MONTAGE_PACING_OPTIONS: ReadonlyArray<{
  id: MontagePacingMode;
  label: string;
  shotRange: string;
  hint: string;
}> = [
  {
    id: "fast",
    label: "Fast Viral Cuts",
    shotRange: "1.2s – 1.8s / shot",
    hint: "High-retention rapid cuts (11–14 shots per 20s) for luxury & hustle.",
  },
  {
    id: "balanced",
    label: "Balanced Rhythm",
    shotRange: "1.8s – 2.5s / shot",
    hint: "Smooth rhythmic flow (8–11 shots per 20s) for lifestyle & happy vibes.",
  },
  {
    id: "calm",
    label: "Calm & Dreamy",
    shotRange: "2.5s – 3.5s / shot",
    hint: "Longer scenic holds with subtle crossfades for calm nature & atmosphere.",
  },
];

export const uploadedMontageVideoSchema = z
  .object({
    source_type: z.enum(["youtube", "twitch", "upload"]).default("youtube"),
    source_url: z.string().trim().url().optional(),
    video_id: z.string().trim().min(6).max(120).optional(),
    storage_path: z.string().trim().min(3).max(400).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    filename: z.string().trim().min(1).max(200).optional(),
    channel_name: z.string().trim().max(160).nullable().optional(),
    thumbnail_url: z.string().trim().url().nullable().optional(),
    duration_seconds: z
      .number()
      .min(1)
      .max(MAX_SINGLE_VIDEO_DURATION_SECONDS)
      .optional()
      .default(60),
    size_bytes: z.number().int().min(0).optional(),
    width: z.number().int().min(0).optional(),
    height: z.number().int().min(0).optional(),
  })
  .refine(
    (v) =>
      ((v.source_type === "youtube" || v.source_type === "twitch") &&
        Boolean(v.source_url)) ||
      (v.source_type === "upload" && Boolean(v.storage_path)),
    {
      message: "Each video must provide a valid YouTube or Twitch link.",
    }
  );

export type UploadedMontageVideo = z.infer<typeof uploadedMontageVideoSchema>;

export const createViralMontageSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  source_videos: z
    .array(uploadedMontageVideoSchema)
    .min(1, "Add at least 1 YouTube link (2+ links recommended for best montages).")
    .max(
      MAX_MONTAGE_SOURCE_VIDEOS,
      `You can add up to ${MAX_MONTAGE_SOURCE_VIDEOS} YouTube links per viral montage batch.`
    ),
  rights_confirmed: z.literal(true, {
    errorMap: () => ({
      message:
        'You must check "I own these videos or have permission to use them" before continuing.',
    }),
  }),
  vibe: z.enum(VIRAL_VIBES).default("luxury_money"),
  custom_prompt: z.string().trim().max(300).optional().default(""),
  clips_requested: z
    .union([z.literal(1), z.literal(3), z.literal(5), z.literal(10)])
    .default(3),
  clip_duration_seconds: z
    .union([z.literal(15), z.literal(20), z.literal(30)])
    .default(20),
  aspect_ratio: z.enum(MONTAGE_ASPECT_RATIOS).default("9:16"),
  pacing: z.enum(MONTAGE_PACING_MODES).default("fast"),
  text_style: z.enum(MONTAGE_TEXT_STYLES).default("classic_viral"),
  custom_quotes: z.array(z.string().trim().max(140)).max(10).optional().default([]),
  resolution: z.enum(CLIP_RESOLUTIONS).default("720p"),
  music_enabled: z.boolean().default(true),
  music_volume: z.number().int().min(0).max(100).default(85),
  keep_original_audio: z.boolean().default(false),
});

export type CreateViralMontageInput = z.infer<typeof createViralMontageSchema>;

export interface ViralMontageConfig {
  mode: "viral_montage";
  vibe: ViralVibe;
  custom_prompt: string;
  clips_requested: MontageClipCount;
  clip_duration_seconds: MontageDurationSeconds;
  aspect_ratio: MontageAspectRatio;
  pacing: MontagePacingMode;
  text_style: MontageTextStyle;
  custom_quotes: string[];
  resolution: ClipResolution;
  music_enabled: boolean;
  music_volume: number;
  keep_original_audio: boolean;
  source_videos: UploadedMontageVideo[];
}

export interface MontageShotPlanItem {
  source_index: number;
  source_filename: string;
  start_time: number;
  end_time: number;
  duration: number;
  label?: string;
}

export interface MontageClipPlan {
  vibe: ViralVibe;
  aspect_ratio: MontageAspectRatio;
  pacing: MontagePacingMode;
  text_style: MontageTextStyle;
  overlay_quote: string;
  total_duration: number;
  source_video_count: number;
  shots: MontageShotPlanItem[];
}

/**
 * Maps montage clip duration (15s / 20s / 30s) to the pricing engine's
 * nearest standard clip duration tier (20s for 15s/20s, 40s for 30s).
 */
export function mapMontageDurationToPricingTier(
  duration: MontageDurationSeconds
): ClipDurationSeconds {
  return duration <= 20 ? 20 : 40;
}

/**
 * Maps a ViralVibe to a valid `clips.category` CHECK value so existing
 * clip cards, filters, and music resolution work seamlessly.
 */
export function mapVibeToClipCategory(vibe: ViralVibe): string {
  switch (vibe) {
    case "luxury_money":
      return "hard_life_lesson";
    case "calm_environment":
      return "emotional";
    case "happy_vibes":
      return "funny";
    case "hustle_grind":
      return "hard_life_lesson";
    case "aesthetic_mix":
    default:
      return "emotional_life_lesson";
  }
}

export function getViralVibeMeta(vibe: string | null | undefined): ViralVibeMeta {
  return (
    VIRAL_VIBE_OPTIONS.find((item) => item.id === vibe) ?? VIRAL_VIBE_OPTIONS[0]
  );
}
