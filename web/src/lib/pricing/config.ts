/**
 * Single source of truth for Clipper pricing rules, credit limits, and credit packs.
 *
 * Runtime precedence:
 *   1. Active rows loaded from Postgres `public.pricing_rules` (editable without code deploys)
 *   2. Environment defaults (`ANALYSIS_FREE_MINUTES`, `ANALYSIS_CREDITS_PER_10_MIN`, etc.)
 *   3. Typed seed defaults defined in `PRICING_RULES_SEED`
 *
 * All credit amounts use exact decimal arithmetic compatible with Postgres `numeric(10,2)`.
 */

export const CLIP_DURATIONS = [20, 40, 60] as const;
export type ClipDurationSeconds = (typeof CLIP_DURATIONS)[number];

export const CLIP_COUNTS = [10, 20, 50] as const;
export type PresetClipCount = (typeof CLIP_COUNTS)[number];

export const CLIP_STYLES = ["normal", "premium", "viral_pro"] as const;
export type ClipStyle = (typeof CLIP_STYLES)[number];

export const CLIP_STYLE_LABELS: Record<ClipStyle, string> = {
  normal: "Normal",
  premium: "Premium",
  viral_pro: "Viral Pro",
};

export function formatClipStyleLabel(style: string | null | undefined): string {
  if (style === "viral_pro") return "Viral Pro";
  if (style === "normal") return "Normal";
  return "Premium";
}

export function isEnhancedClipStyle(style: string | null | undefined): boolean {
  return style === "premium" || style === "viral_pro";
}

export const CLIP_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
export type ClipResolution = (typeof CLIP_RESOLUTIONS)[number];

export const MOMENT_TYPES = [
  "all",
  "exciting",
  "emotional_life_lesson",
  "hard_life_lesson",
  "life_lessons",
  "emotional",
  "funny",
  "normal",
] as const;
export type MomentType = (typeof MOMENT_TYPES)[number];

export type PricingRuleCategory =
  | "duration"
  | "style"
  | "resolution"
  | "addon"
  | "analysis"
  | "bulk_discount"
  | "rounding";

export type PricingRuleUnit =
  | "credits"
  | "credits_per_clip"
  | "credits_per_10_min"
  | "minutes"
  | "percent";

/**
 * Mirrors a row in `public.pricing_rules` (all credit/numeric values stored as numeric(10,2)).
 * Supabase JS may return `numeric` columns as either `number` or `string`.
 */
export interface PricingRuleRow {
  rule_key: string;
  category: PricingRuleCategory;
  label: string;
  description: string | null;
  numeric_value: number | string;
  unit: PricingRuleUnit;
  metadata: Record<string, unknown>;
  is_active: boolean;
}

export interface BulkDiscountTier {
  ruleKey: string;
  minClips: number;
  discountPercent: number;
  label: string;
}

export interface ExtraAddonRule {
  ruleKey: string;
  label: string;
  creditsPerClip: number;
}

export interface PricingConfig {
  durationCosts: Record<ClipDurationSeconds, number>;
  styleCosts: Record<ClipStyle, number>;
  resolutionAddons: Record<ClipResolution, number>;
  extraAddons: Record<string, ExtraAddonRule>;
  analysisFreeMinutes: number;
  analysisCreditsPer10Min: number;
  analysisBlockMinutes: number;
  /** Sorted descending by `minClips` so the highest matching tier always wins. */
  bulkDiscountTiers: BulkDiscountTier[];
  /** Totals are always rounded UP to the nearest increment (default 0.5 credit). */
  roundingIncrement: number;
}

export interface PricingEnvDefaults {
  freeMonthlyCredits: number;
  analysisFreeMinutes: number;
  analysisCreditsPer10Min: number;
  maxSourceVideoMinutes: number | null;
  maxPreviewsPerJob: number;
  maxConcurrentFreeJobs: number;
}

export interface CreditPack {
  id: "starter" | "creator" | "pro";
  name: string;
  tagline: string;
  credits: number;
  /** Placeholder USD price in cents until final pricing is confirmed. */
  priceCents: number;
  currency: "USD";
  isBestValue?: boolean;
  /** Name of the env var storing the payment provider's sandbox price/variant ID. */
  providerPriceEnvVar: string;
  features: readonly string[];
}

/**
 * Canonical seed data for `public.pricing_rules`.
 * Step 2's SQL migration seeds these exact keys and numeric(10,2) values.
 */
export const PRICING_RULES_SEED: readonly PricingRuleRow[] = [
  {
    rule_key: "duration.20",
    category: "duration",
    label: "20s clip duration",
    description: "Base per-clip cost for 20-second clips",
    numeric_value: 2.5,
    unit: "credits_per_clip",
    metadata: { seconds: 20 },
    is_active: true,
  },
  {
    rule_key: "duration.40",
    category: "duration",
    label: "40s clip duration",
    description: "Base per-clip cost for 40-second clips",
    numeric_value: 5.0,
    unit: "credits_per_clip",
    metadata: { seconds: 40 },
    is_active: true,
  },
  {
    rule_key: "duration.60",
    category: "duration",
    label: "60s clip duration",
    description: "Base per-clip cost for 60-second clips",
    numeric_value: 7.5,
    unit: "credits_per_clip",
    metadata: { seconds: 60 },
    is_active: true,
  },
  {
    rule_key: "style.normal",
    category: "style",
    label: "Normal style",
    description: "Clean vertical video clip only (no animated captions, no sound design)",
    numeric_value: 2.5,
    unit: "credits_per_clip",
    metadata: { style: "normal" },
    is_active: true,
  },
  {
    rule_key: "style.premium",
    category: "style",
    label: "Premium style",
    description: "Animated captions, hook text banner, sound design, and viral effects",
    numeric_value: 5.0,
    unit: "credits_per_clip",
    metadata: { style: "premium" },
    is_active: true,
  },
  {
    rule_key: "style.viral_pro",
    category: "style",
    label: "Viral Pro style",
    description:
      "Hyper-viral Shorts editing: glowing multi-color neon captions, AI *ACTION TAGS*, emojis, color gradient flashes, zooms, viral SFX & beat-drop outro",
    numeric_value: 8.0,
    unit: "credits_per_clip",
    metadata: { style: "viral_pro" },
    is_active: true,
  },
  {
    rule_key: "resolution.480p",
    category: "resolution",
    label: "480p Fast resolution",
    description: "Fast 480p export (2-3x quicker download & render)",
    numeric_value: 0.0,
    unit: "credits_per_clip",
    metadata: { resolution: "480p" },
    is_active: true,
  },
  {
    rule_key: "resolution.720p",
    category: "resolution",
    label: "720p HD resolution",
    description: "Standard 720p export (included)",
    numeric_value: 0.0,
    unit: "credits_per_clip",
    metadata: { resolution: "720p" },
    is_active: true,
  },
  {
    rule_key: "resolution.1080p",
    category: "resolution",
    label: "1080p Full HD resolution",
    description: "Crisp 1080p export (+1 credit per clip, unlocked with purchased credits)",
    numeric_value: 1.0,
    unit: "credits_per_clip",
    metadata: { resolution: "1080p" },
    is_active: true,
  },
  {
    rule_key: "analysis.free_minutes",
    category: "analysis",
    label: "Free analysis threshold",
    description: "First N minutes of source video scanned for free",
    numeric_value: 30.0,
    unit: "minutes",
    metadata: {},
    is_active: true,
  },
  {
    rule_key: "analysis.credits_per_10_min",
    category: "analysis",
    label: "Analysis fee per 10 minutes",
    description: "Credits charged per started 10-minute block beyond the free analysis threshold",
    numeric_value: 1.0,
    unit: "credits_per_10_min",
    metadata: { block_minutes: 10 },
    is_active: true,
  },
  {
    rule_key: "bulk_discount.20",
    category: "bulk_discount",
    label: "20+ clips bulk discount",
    description: "10% off the clip subtotal when exporting 20 or more clips",
    numeric_value: 10.0,
    unit: "percent",
    metadata: { min_clips: 20 },
    is_active: true,
  },
  {
    rule_key: "bulk_discount.50",
    category: "bulk_discount",
    label: "50+ clips bulk discount",
    description: "20% off the clip subtotal when exporting 50 or more clips",
    numeric_value: 20.0,
    unit: "percent",
    metadata: { min_clips: 50 },
    is_active: true,
  },
  {
    rule_key: "rounding.increment",
    category: "rounding",
    label: "Credit rounding increment",
    description: "All credit totals round up to the nearest 0.5 credit",
    numeric_value: 0.5,
    unit: "credits",
    metadata: {},
    is_active: true,
  },
] as const;

/**
 * Placeholder credit packs (Sandbox mode until final prices are provided).
 * Purchased credits never expire, remove watermarks, and unlock 1080p exports.
 */
export const CREDIT_PACKS: readonly CreditPack[] = [
  {
    id: "starter",
    name: "Starter",
    tagline: "Great for trying watermark-free 1080p exports",
    credits: 1000,
    priceCents: 900,
    currency: "USD",
    providerPriceEnvVar: "PADDLE_PRICE_ID_STARTER",
    features: [
      "1,000 never-expiring credits",
      "No watermark on paid exports",
      "Unlocks 1080p Full HD exports",
      "Stacks with your 400 free monthly credits",
    ],
  },
  {
    id: "creator",
    name: "Creator",
    tagline: "Best value for weekly podcasts & long-form creators",
    credits: 2500,
    priceCents: 1900,
    currency: "USD",
    isBestValue: true,
    providerPriceEnvVar: "PADDLE_PRICE_ID_CREATOR",
    features: [
      "2,500 never-expiring credits",
      "No watermark on paid exports",
      "Unlocks 1080p Full HD exports",
      "Up to 20% bulk clip discounts",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    tagline: "Built for agencies & daily short-form studios",
    credits: 5000,
    priceCents: 2900,
    currency: "USD",
    providerPriceEnvVar: "PADDLE_PRICE_ID_PRO",
    features: [
      "5,000 never-expiring credits",
      "No watermark on paid exports",
      "Unlocks 1080p Full HD exports",
      "Lowest effective cost per credit",
    ],
  },
] as const;

export function parseNumericRuleValue(value: number | string, ruleKey: string): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric_value for pricing rule "${ruleKey}": ${String(value)}`);
  }
  return parsed;
}

function parsePositiveEnvNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseFloat(raw.trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parsePositiveEnvInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Reads pricing & abuse-protection defaults from environment variables.
 * Safe to call on the server (or client, where server-only env vars fall back to defaults).
 */
export function getEnvPricingDefaults(
  env: Record<string, string | undefined> = typeof process !== "undefined"
    ? process.env
    : {}
): PricingEnvDefaults {
  return {
    freeMonthlyCredits: parsePositiveEnvNumber(env.FREE_MONTHLY_CREDITS, 400),
    analysisFreeMinutes: parsePositiveEnvNumber(env.ANALYSIS_FREE_MINUTES, 30),
    analysisCreditsPer10Min: parsePositiveEnvNumber(env.ANALYSIS_CREDITS_PER_10_MIN, 1),
    maxSourceVideoMinutes: null,
    maxPreviewsPerJob: parsePositiveEnvInt(env.MAX_PREVIEWS_PER_JOB, 5),
    maxConcurrentFreeJobs: parsePositiveEnvInt(env.MAX_CONCURRENT_FREE_JOBS, 1),
  };
}

export interface BuildPricingConfigOptions {
  /**
   * Optional env overrides for analysis thresholds.
   * Applied as defaults before DB rows are merged (unless `envOverridesDb` is true).
   */
  envDefaults?: Partial<Pick<PricingEnvDefaults, "analysisFreeMinutes" | "analysisCreditsPer10Min">>;
  /**
   * When true, explicit `envDefaults` win over DB rows (useful for local testing).
   * Defaults to false so editing `pricing_rules` in Postgres immediately takes effect.
   */
  envOverridesDb?: boolean;
}

/**
 * Builds a typed `PricingConfig` from `pricing_rules` rows (falling back to `PRICING_RULES_SEED`).
 */
export function buildPricingConfigFromRules(
  rows: readonly PricingRuleRow[],
  options?: BuildPricingConfigOptions
): PricingConfig {
  const durationCosts: Record<ClipDurationSeconds, number> = {
    20: 2.5,
    40: 5.0,
    60: 7.5,
  };

  const styleCosts: Record<ClipStyle, number> = {
    normal: 2.5,
    premium: 5.0,
    viral_pro: 8.0,
  };

  const resolutionAddons: Record<ClipResolution, number> = {
    "480p": 0.0,
    "720p": 0.0,
    "1080p": 1.0,
  };

  const extraAddons: Record<string, ExtraAddonRule> = {};
  let analysisFreeMinutes = options?.envDefaults?.analysisFreeMinutes ?? 30;
  let analysisCreditsPer10Min = options?.envDefaults?.analysisCreditsPer10Min ?? 1;
  let analysisBlockMinutes = 10;
  let roundingIncrement = 0.5;

  const bulkTiersByKey = new Map<string, BulkDiscountTier>();
  let sawAnyBulkRule = false;

  for (const row of rows) {
    if (!row.is_active) continue;
    const value = parseNumericRuleValue(row.numeric_value, row.rule_key);
    const meta = row.metadata ?? {};

    switch (row.category) {
      case "duration": {
        const seconds = Number(meta.seconds ?? row.rule_key.split(".")[1]);
        if (seconds === 20 || seconds === 40 || seconds === 60) {
          durationCosts[seconds] = value;
        }
        break;
      }
      case "style": {
        const style = String(meta.style ?? row.rule_key.split(".")[1]);
        if (style === "normal" || style === "premium" || style === "viral_pro") {
          styleCosts[style] = value;
        }
        break;
      }
      case "resolution": {
        const resolution = String(meta.resolution ?? row.rule_key.split(".")[1]);
        if (
          resolution === "480p" ||
          resolution === "720p" ||
          resolution === "1080p"
        ) {
          resolutionAddons[resolution] = value;
        }
        break;
      }
      case "addon": {
        extraAddons[row.rule_key] = {
          ruleKey: row.rule_key,
          label: row.label,
          creditsPerClip: value,
        };
        break;
      }
      case "analysis": {
        if (row.rule_key === "analysis.free_minutes") {
          analysisFreeMinutes = value;
        } else if (row.rule_key === "analysis.credits_per_10_min") {
          analysisCreditsPer10Min = value;
          const block = Number(meta.block_minutes);
          if (Number.isFinite(block) && block > 0) {
            analysisBlockMinutes = block;
          }
        }
        break;
      }
      case "bulk_discount": {
        sawAnyBulkRule = true;
        const minClips = Number(meta.min_clips ?? row.rule_key.split(".")[1]);
        if (Number.isInteger(minClips) && minClips > 0 && value >= 0 && value <= 100) {
          bulkTiersByKey.set(row.rule_key, {
            ruleKey: row.rule_key,
            minClips,
            discountPercent: value,
            label: row.label,
          });
        }
        break;
      }
      case "rounding": {
        if (row.rule_key === "rounding.increment" && value > 0) {
          roundingIncrement = value;
        }
        break;
      }
    }
  }

  if (options?.envOverridesDb && options.envDefaults) {
    if (options.envDefaults.analysisFreeMinutes !== undefined) {
      analysisFreeMinutes = options.envDefaults.analysisFreeMinutes;
    }
    if (options.envDefaults.analysisCreditsPer10Min !== undefined) {
      analysisCreditsPer10Min = options.envDefaults.analysisCreditsPer10Min;
    }
  }

  const bulkDiscountTiers = sawAnyBulkRule
    ? Array.from(bulkTiersByKey.values()).sort((a, b) => b.minClips - a.minClips)
    : [
        {
          ruleKey: "bulk_discount.50",
          minClips: 50,
          discountPercent: 20,
          label: "50+ clips bulk discount",
        },
        {
          ruleKey: "bulk_discount.20",
          minClips: 20,
          discountPercent: 10,
          label: "20+ clips bulk discount",
        },
      ];

  return {
    durationCosts,
    styleCosts,
    resolutionAddons,
    extraAddons,
    analysisFreeMinutes,
    analysisCreditsPer10Min,
    analysisBlockMinutes,
    bulkDiscountTiers,
    roundingIncrement,
  };
}

/**
 * Default typed pricing config built directly from `PRICING_RULES_SEED`.
 */
export const DEFAULT_PRICING_CONFIG: PricingConfig =
  buildPricingConfigFromRules(PRICING_RULES_SEED);
