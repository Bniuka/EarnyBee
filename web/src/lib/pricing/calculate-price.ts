import {
  DEFAULT_PRICING_CONFIG,
  formatClipStyleLabel,
  type ClipDurationSeconds,
  type ClipResolution,
  type ClipStyle,
  type PricingConfig,
} from "./config";

export interface PriceCalculationOptions {
  /** Target clip duration in seconds (20, 40, or 60). */
  duration: ClipDurationSeconds;
  /** Render style: normal (video only) or premium (captions, banners, audio, effects). */
  style: ClipStyle;
  /** Output resolution: 720p (included) or 1080p (+1 credit/clip). Defaults to '720p'. */
  resolution?: ClipResolution;
  /** Optional extra add-on rule keys from `pricing_rules` (category = 'addon'). */
  extraAddons?: readonly string[];
  /**
   * Set true when reusing an existing saved transcript ("Make more clips from this video"),
   * waiving the analysis fee.
   */
  skipAnalysisFee?: boolean;
}

export interface PriceLineItem {
  key: string;
  label: string;
  detail?: string;
  /** Positive for charges, negative for discounts. Always exact to numeric(10,2). */
  credits: number;
  kind: "charge" | "discount" | "rounding" | "free";
}

export interface PriceBreakdown {
  clipCount: number;
  sourceMinutes: number;
  options: {
    duration: ClipDurationSeconds;
    style: ClipStyle;
    resolution: ClipResolution;
    extraAddons: string[];
    skipAnalysisFee: boolean;
  };

  // Per-clip cost components
  durationCost: number;
  styleCost: number;
  resolutionAddon: number;
  extraAddonsCost: number;
  perClipCost: number;

  // Clip totals & bulk discount
  clipsSubtotal: number;
  bulkDiscountPercent: number;
  bulkDiscountLabel: string | null;
  bulkDiscountAmount: number;
  clipsTotalBeforeRounding: number;
  clipsTotal: number;
  clipsRoundingAdjustment: number;
  /** Effective cost per clip after bulk discount and rounding (0 if clipCount === 0). */
  effectivePerClipCost: number;

  // Source video analysis fee
  analysisFreeMinutes: number;
  analysisBillableMinutes: number;
  analysisBillableBlocks: number;
  analysisBlockMinutes: number;
  analysisCreditsPer10Min: number;
  analysisFeeBeforeRounding: number;
  analysisFee: number;
  analysisRoundingAdjustment: number;
  analysisFeeWaived: boolean;

  // Grand total (always rounded UP to the nearest 0.5 credit)
  roundingIncrement: number;
  roundingAdjustment: number;
  total: number;

  // Structured invoice lines for UI price panels and audit logs
  lineItems: PriceLineItem[];
}

export interface CreditBalance {
  freeCredits: number;
  purchasedCredits: number;
}

export interface CreditCoverageSummary {
  requiredCredits: number;
  freeCreditsAvailable: number;
  purchasedCreditsAvailable: number;
  totalBalance: number;
  hasEnoughCredits: boolean;
  shortfall: number;
  /** Spend order: free credits first, then purchased credits. */
  freeCreditsToSpend: number;
  purchasedCreditsToSpend: number;
  remainingFreeCredits: number;
  remainingPurchasedCredits: number;
  usesFreeCredits: boolean;
  hasPurchasedCredits: boolean;
  canUnlock1080p: boolean;
}

/**
 * Rounds a number to 2 decimal places matching Postgres `numeric(10,2)`.
 */
export function roundToNumeric2(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected finite number, received: ${value}`);
  }
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Rounds a credit total UP to the nearest increment (default 0.5 credit).
 * Uses integer-scaled arithmetic to prevent IEEE-754 floating-point drift
 * (e.g. `108.00000000000001` stays `108`, not `108.5`).
 */
export function roundUpToIncrement(value: number, increment = 0.5): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Cannot round non-finite credit value: ${value}`);
  }
  if (!Number.isFinite(increment) || increment <= 0) {
    throw new RangeError(`Rounding increment must be positive: ${increment}`);
  }
  if (value <= 0) return 0;

  const SCALE = 1_000_000;
  const scaledValue = Math.round(value * SCALE);
  const scaledIncrement = Math.round(increment * SCALE);
  if (scaledValue <= 0) return 0;

  const steps = Math.ceil(scaledValue / scaledIncrement);
  return roundToNumeric2((steps * scaledIncrement) / SCALE);
}

/**
 * Convenience alias for rounding up to the nearest 0.5 credit.
 */
export function roundUpToHalf(value: number): number {
  return roundUpToIncrement(value, 0.5);
}

/**
 * Pure, deterministic, single-source-of-truth pricing calculator.
 *
 * Used identically in:
 *  - Client UI live price panel (Step 4 & Step 6)
 *  - Server API routes for analysis fee & clip export reservation (Step 3)
 *
 * The server ALWAYS calls this function directly and never trusts client totals.
 */
export function calculatePrice(
  options: PriceCalculationOptions,
  clipCount: number,
  sourceMinutes: number,
  config: PricingConfig = DEFAULT_PRICING_CONFIG
): PriceBreakdown {
  // 1. Validate inputs strictly
  if (!Number.isInteger(clipCount) || clipCount < 0) {
    throw new RangeError(`clipCount must be a non-negative integer, received: ${clipCount}`);
  }
  if (!Number.isFinite(sourceMinutes) || sourceMinutes < 0) {
    throw new RangeError(
      `sourceMinutes must be a non-negative finite number, received: ${sourceMinutes}`
    );
  }

  const durationCost = config.durationCosts[options.duration];
  if (durationCost === undefined) {
    throw new Error(`Unsupported clip duration: ${String(options.duration)}s`);
  }

  const styleCost = config.styleCosts[options.style];
  if (styleCost === undefined) {
    throw new Error(`Unsupported clip style: ${String(options.style)}`);
  }

  const resolution: ClipResolution = options.resolution ?? "720p";
  const resolutionAddon = config.resolutionAddons[resolution];
  if (resolutionAddon === undefined) {
    throw new Error(`Unsupported clip resolution: ${String(resolution)}`);
  }

  const extraAddonKeys = Array.from(new Set(options.extraAddons ?? []));
  let extraAddonsCost = 0;
  for (const key of extraAddonKeys) {
    const addon = config.extraAddons[key];
    if (!addon) {
      throw new Error(`Unknown pricing add-on rule: ${key}`);
    }
    extraAddonsCost = roundToNumeric2(extraAddonsCost + addon.creditsPerClip);
  }

  const skipAnalysisFee = Boolean(options.skipAnalysisFee);
  const roundingIncrement = config.roundingIncrement;

  // 2. Per-clip cost = duration cost + style cost + add-ons
  const perClipCost = roundToNumeric2(
    durationCost + styleCost + resolutionAddon + extraAddonsCost
  );

  // 3. Clip subtotal & bulk discount (applies to clip total only, not analysis fee)
  const clipsSubtotal = roundToNumeric2(perClipCost * clipCount);

  const matchedTier =
    clipCount > 0
      ? config.bulkDiscountTiers.find((tier) => clipCount >= tier.minClips) ?? null
      : null;

  const bulkDiscountPercent = matchedTier ? matchedTier.discountPercent : 0;
  const bulkDiscountLabel = matchedTier ? matchedTier.label : null;
  const bulkDiscountAmount = roundToNumeric2(
    (clipsSubtotal * bulkDiscountPercent) / 100
  );
  const clipsTotalBeforeRounding = roundToNumeric2(
    Math.max(0, clipsSubtotal - bulkDiscountAmount)
  );
  const clipsTotal = roundUpToIncrement(clipsTotalBeforeRounding, roundingIncrement);
  const clipsRoundingAdjustment = roundToNumeric2(
    clipsTotal - clipsTotalBeforeRounding
  );
  const effectivePerClipCost =
    clipCount > 0 ? roundToNumeric2(clipsTotal / clipCount) : 0;

  // 4. Analysis fee: first ANALYSIS_FREE_MINUTES free, then ANALYSIS_CREDITS_PER_10_MIN per 10-min block
  const analysisFreeMinutes = config.analysisFreeMinutes;
  const analysisBlockMinutes = config.analysisBlockMinutes;
  const analysisCreditsPer10Min = config.analysisCreditsPer10Min;

  let analysisBillableMinutes = 0;
  let analysisBillableBlocks = 0;
  let analysisFeeBeforeRounding = 0;
  let analysisFee = 0;

  if (!skipAnalysisFee) {
    const rawBillable = Math.max(0, sourceMinutes - analysisFreeMinutes);
    // Normalize to 4 decimal places so e.g. 1800/60 === 30 never leaks float noise
    analysisBillableMinutes = Math.round(rawBillable * 10_000) / 10_000;
    if (analysisBillableMinutes > 0) {
      analysisBillableBlocks = Math.ceil(
        analysisBillableMinutes / analysisBlockMinutes
      );
      analysisFeeBeforeRounding = roundToNumeric2(
        analysisBillableBlocks * analysisCreditsPer10Min
      );
      analysisFee = roundUpToIncrement(
        analysisFeeBeforeRounding,
        roundingIncrement
      );
    }
  }

  const analysisRoundingAdjustment = roundToNumeric2(
    analysisFee - analysisFeeBeforeRounding
  );

  // 5. Grand total
  // Both clipsTotal and analysisFee are already rounded up to roundingIncrement,
  // guaranteeing that Step 5 (analysis charge) + Step 7 (export charge) === Step 4 (total).
  const total = roundUpToIncrement(clipsTotal + analysisFee, roundingIncrement);
  const roundingAdjustment = roundToNumeric2(
    clipsRoundingAdjustment + analysisRoundingAdjustment
  );

  // 6. Build human-readable line items for the live price panel
  const lineItems: PriceLineItem[] = [];

  if (clipCount > 0) {
    const baseClipCost = roundToNumeric2(durationCost + styleCost);
    lineItems.push({
      key: "clips_base",
      label: `${clipCount} × ${options.duration}s ${formatClipStyleLabel(options.style)} clips`,
      detail: `${baseClipCost} cr/clip (${durationCost} duration + ${styleCost} style)`,
      credits: roundToNumeric2(baseClipCost * clipCount),
      kind: "charge",
    });

    if (resolutionAddon > 0) {
      lineItems.push({
        key: "resolution_addon",
        label: `${resolution} resolution add-on`,
        detail: `+${resolutionAddon} cr × ${clipCount} clips`,
        credits: roundToNumeric2(resolutionAddon * clipCount),
        kind: "charge",
      });
    }

    for (const key of extraAddonKeys) {
      const addon = config.extraAddons[key];
      if (addon && addon.creditsPerClip > 0) {
        lineItems.push({
          key: `addon_${key}`,
          label: addon.label,
          detail: `+${addon.creditsPerClip} cr × ${clipCount} clips`,
          credits: roundToNumeric2(addon.creditsPerClip * clipCount),
          kind: "charge",
        });
      }
    }

    if (bulkDiscountPercent > 0 && bulkDiscountAmount > 0) {
      lineItems.push({
        key: "bulk_discount",
        label: `Bulk discount (${bulkDiscountPercent}% off)`,
        detail: bulkDiscountLabel ?? `${clipCount}+ clips`,
        credits: -bulkDiscountAmount,
        kind: "discount",
      });
    }
  }

  if (skipAnalysisFee) {
    lineItems.push({
      key: "analysis_fee",
      label: "Video analysis fee",
      detail: "Free — reusing saved transcript",
      credits: 0,
      kind: "free",
    });
  } else if (analysisFee === 0) {
    lineItems.push({
      key: "analysis_fee",
      label: "Video analysis fee",
      detail: `First ${analysisFreeMinutes} min included`,
      credits: 0,
      kind: "free",
    });
  } else {
    lineItems.push({
      key: "analysis_fee",
      label: "Video analysis fee",
      detail: `${analysisBillableBlocks} × ${analysisBlockMinutes}-min block${analysisBillableBlocks === 1 ? "" : "s"} beyond ${analysisFreeMinutes} free min`,
      credits: analysisFeeBeforeRounding,
      kind: "charge",
    });
  }

  if (roundingAdjustment > 0) {
    lineItems.push({
      key: "rounding",
      label: `Round up to nearest ${roundingIncrement} cr`,
      credits: roundingAdjustment,
      kind: "rounding",
    });
  }

  return {
    clipCount,
    sourceMinutes,
    options: {
      duration: options.duration,
      style: options.style,
      resolution,
      extraAddons: extraAddonKeys,
      skipAnalysisFee,
    },
    durationCost,
    styleCost,
    resolutionAddon,
    extraAddonsCost,
    perClipCost,
    clipsSubtotal,
    bulkDiscountPercent,
    bulkDiscountLabel,
    bulkDiscountAmount,
    clipsTotalBeforeRounding,
    clipsTotal,
    clipsRoundingAdjustment,
    effectivePerClipCost,
    analysisFreeMinutes,
    analysisBillableMinutes,
    analysisBillableBlocks,
    analysisBlockMinutes,
    analysisCreditsPer10Min,
    analysisFeeBeforeRounding,
    analysisFee,
    analysisRoundingAdjustment,
    analysisFeeWaived: skipAnalysisFee,
    roundingIncrement,
    roundingAdjustment,
    total,
    lineItems,
  };
}

/**
 * Evaluates a user's free + purchased balance against a required credit total.
 * Enforces the spend order: free credits first, then purchased credits.
 */
export function evaluateCreditCoverage(
  requiredCredits: number,
  balance: CreditBalance
): CreditCoverageSummary {
  if (!Number.isFinite(requiredCredits) || requiredCredits < 0) {
    throw new RangeError(
      `requiredCredits must be a non-negative finite number, received: ${requiredCredits}`
    );
  }

  const required = roundToNumeric2(requiredCredits);
  const freeCreditsAvailable = Math.max(0, roundToNumeric2(balance.freeCredits));
  const purchasedCreditsAvailable = Math.max(
    0,
    roundToNumeric2(balance.purchasedCredits)
  );
  const totalBalance = roundToNumeric2(
    freeCreditsAvailable + purchasedCreditsAvailable
  );

  const hasEnoughCredits = totalBalance >= required;
  const shortfall = hasEnoughCredits
    ? 0
    : roundToNumeric2(required - totalBalance);

  const freeCreditsToSpend = roundToNumeric2(
    Math.min(freeCreditsAvailable, required)
  );
  const remainingAfterFree = roundToNumeric2(required - freeCreditsToSpend);
  const purchasedCreditsToSpend = roundToNumeric2(
    Math.min(purchasedCreditsAvailable, remainingAfterFree)
  );

  const remainingFreeCredits = roundToNumeric2(
    freeCreditsAvailable - freeCreditsToSpend
  );
  const remainingPurchasedCredits = roundToNumeric2(
    purchasedCreditsAvailable - purchasedCreditsToSpend
  );

  return {
    requiredCredits: required,
    freeCreditsAvailable,
    purchasedCreditsAvailable,
    totalBalance,
    hasEnoughCredits,
    shortfall,
    freeCreditsToSpend,
    purchasedCreditsToSpend,
    remainingFreeCredits,
    remainingPurchasedCredits,
    usesFreeCredits: freeCreditsToSpend > 0,
    hasPurchasedCredits: purchasedCreditsAvailable > 0,
    canUnlock1080p: purchasedCreditsAvailable > 0,
  };
}
