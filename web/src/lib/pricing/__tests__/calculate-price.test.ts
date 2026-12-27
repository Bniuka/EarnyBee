import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLIP_DURATIONS,
  CLIP_RESOLUTIONS,
  CLIP_STYLES,
  CREDIT_PACKS,
  DEFAULT_PRICING_CONFIG,
  PRICING_RULES_SEED,
  buildPricingConfigFromRules,
  calculatePrice,
  evaluateCreditCoverage,
  getEnvPricingDefaults,
  roundToNumeric2,
  roundUpToHalf,
  roundUpToIncrement,
  type ClipDurationSeconds,
  type ClipResolution,
  type ClipStyle,
  type PricingRuleRow,
} from "../index";

describe("roundUpToHalf / roundUpToIncrement", () => {
  it("preserves 0 and exact 0.5 multiples without drift", () => {
    assert.equal(roundUpToHalf(0), 0);
    assert.equal(roundUpToHalf(0.5), 0.5);
    assert.equal(roundUpToHalf(1), 1);
    assert.equal(roundUpToHalf(2.5), 2.5);
    assert.equal(roundUpToHalf(108), 108);
    assert.equal(roundUpToHalf(108.00000000000001), 108);
    assert.equal(roundUpToHalf(0.50000000000001), 0.5);
  });

  it("rounds any fractional value strictly up to the next 0.5 credit", () => {
    assert.equal(roundUpToHalf(0.01), 0.5);
    assert.equal(roundUpToHalf(0.25), 0.5);
    assert.equal(roundUpToHalf(0.49), 0.5);
    assert.equal(roundUpToHalf(0.51), 1);
    assert.equal(roundUpToHalf(0.75), 1);
    assert.equal(roundUpToHalf(0.99), 1);
    assert.equal(roundUpToHalf(24.75), 25);
    assert.equal(roundUpToHalf(48.6), 49);
    assert.equal(roundUpToHalf(141.75), 142);
    assert.equal(roundUpToHalf(112.51), 113);
  });

  it("supports custom rounding increments without floating-point errors", () => {
    assert.equal(roundUpToIncrement(0.3, 0.1), 0.3);
    assert.equal(roundUpToIncrement(0.31, 0.25), 0.5);
    assert.equal(roundUpToIncrement(1.01, 1), 2);
  });

  it("returns 0 for negative values and throws on invalid inputs", () => {
    assert.equal(roundUpToHalf(-5), 0);
    assert.throws(() => roundUpToHalf(Number.NaN), RangeError);
    assert.throws(() => roundUpToHalf(Number.POSITIVE_INFINITY), RangeError);
    assert.throws(() => roundUpToIncrement(10, 0), RangeError);
    assert.throws(() => roundUpToIncrement(10, -0.5), RangeError);
  });
});

describe("calculatePrice — all 27 duration × style × resolution combinations", () => {
  const EXPECTED_PER_CLIP: Record<
    `${ClipDurationSeconds}-${ClipStyle}-${ClipResolution}`,
    number
  > = {
    "20-normal-480p": 5.0,
    "20-normal-720p": 5.0,
    "20-normal-1080p": 6.0,
    "20-premium-480p": 7.5,
    "20-premium-720p": 7.5,
    "20-premium-1080p": 8.5,
    "20-viral_pro-480p": 10.5,
    "20-viral_pro-720p": 10.5,
    "20-viral_pro-1080p": 11.5,
    "40-normal-480p": 7.5,
    "40-normal-720p": 7.5,
    "40-normal-1080p": 8.5,
    "40-premium-480p": 10.0,
    "40-premium-720p": 10.0,
    "40-premium-1080p": 11.0,
    "40-viral_pro-480p": 13.0,
    "40-viral_pro-720p": 13.0,
    "40-viral_pro-1080p": 14.0,
    "60-normal-480p": 10.0,
    "60-normal-720p": 10.0,
    "60-normal-1080p": 11.0,
    "60-premium-480p": 12.5,
    "60-premium-720p": 12.5,
    "60-premium-1080p": 13.5,
    "60-viral_pro-480p": 15.5,
    "60-viral_pro-720p": 15.5,
    "60-viral_pro-1080p": 16.5,
  };

  it("computes exact per-clip costs and 10 / 20 / 50 clip totals for every combination", () => {
    for (const duration of CLIP_DURATIONS) {
      for (const style of CLIP_STYLES) {
        for (const resolution of CLIP_RESOLUTIONS) {
          const key = `${duration}-${style}-${resolution}` as const;
          const expectedPerClip = EXPECTED_PER_CLIP[key];

          // 10 clips (0% discount), 20 min source (free analysis)
          const r10 = calculatePrice({ duration, style, resolution }, 10, 20);
          assert.equal(r10.perClipCost, expectedPerClip, `${key} perClipCost`);
          assert.equal(r10.bulkDiscountPercent, 0, `${key} 10 clips discount`);
          assert.equal(r10.clipsSubtotal, expectedPerClip * 10, `${key} 10 subtotal`);
          assert.equal(r10.clipsTotal, expectedPerClip * 10, `${key} 10 total`);
          assert.equal(r10.analysisFee, 0, `${key} 20min analysis fee`);
          assert.equal(r10.total, expectedPerClip * 10, `${key} 10 grand total`);

          // 20 clips (10% discount), 20 min source
          const r20 = calculatePrice({ duration, style, resolution }, 20, 20);
          assert.equal(r20.bulkDiscountPercent, 10, `${key} 20 clips discount`);
          assert.equal(r20.clipsSubtotal, expectedPerClip * 20);
          assert.equal(
            r20.clipsTotal,
            roundUpToHalf(expectedPerClip * 20 * 0.9),
            `${key} 20 clips total`
          );
          assert.equal(r20.total, r20.clipsTotal);

          // 50 clips (20% discount), 20 min source
          const r50 = calculatePrice({ duration, style, resolution }, 50, 20);
          assert.equal(r50.bulkDiscountPercent, 20, `${key} 50 clips discount`);
          assert.equal(r50.clipsSubtotal, expectedPerClip * 50);
          assert.equal(
            r50.clipsTotal,
            roundUpToHalf(expectedPerClip * 50 * 0.8),
            `${key} 50 clips total`
          );
          assert.equal(r50.total, r50.clipsTotal);
        }
      }
    }
  });

  it("defaults resolution to 720p when omitted", () => {
    const res = calculatePrice({ duration: 40, style: "normal" }, 10, 15);
    assert.equal(res.options.resolution, "720p");
    assert.equal(res.resolutionAddon, 0);
    assert.equal(res.perClipCost, 7.5);
    assert.equal(res.total, 75);
  });
});

describe("calculatePrice — bulk discount boundaries and partial exports", () => {
  it("applies 0% below 20 clips, 10% for 20..49 clips, and 20% for 50+ clips", () => {
    const opts = { duration: 40 as const, style: "premium" as const, resolution: "720p" as const }; // 10 cr/clip

    assert.equal(calculatePrice(opts, 0, 10).bulkDiscountPercent, 0);
    assert.equal(calculatePrice(opts, 1, 10).bulkDiscountPercent, 0);
    assert.equal(calculatePrice(opts, 14, 10).bulkDiscountPercent, 0);
    assert.equal(calculatePrice(opts, 19, 10).bulkDiscountPercent, 0);
    assert.equal(calculatePrice(opts, 20, 10).bulkDiscountPercent, 10);
    assert.equal(calculatePrice(opts, 49, 10).bulkDiscountPercent, 10);
    assert.equal(calculatePrice(opts, 50, 10).bulkDiscountPercent, 20);
    assert.equal(calculatePrice(opts, 75, 10).bulkDiscountPercent, 20);
  });

  it("handles Step 6 partial exports (e.g. 14 found out of 20 requested) without bulk discount", () => {
    const res = calculatePrice(
      { duration: 40, style: "premium", resolution: "1080p" },
      14,
      45
    );
    // perClip = 5 + 5 + 1 = 11; 14 * 11 = 154; 0% discount; analysis 45m -> 15 billable -> 2 blocks = 2 cr
    assert.equal(res.perClipCost, 11);
    assert.equal(res.clipsSubtotal, 154);
    assert.equal(res.bulkDiscountPercent, 0);
    assert.equal(res.clipsTotal, 154);
    assert.equal(res.analysisFee, 2);
    assert.equal(res.total, 156);
  });

  it("rounds discounted partial clip totals UP to nearest 0.5 credit and tracks rounding adjustment", () => {
    // 21 clips × 7.5 cr = 157.5; 10% discount = 15.75; before rounding = 141.75 -> rounds up to 142.0 (+0.25)
    const res = calculatePrice(
      { duration: 40, style: "normal", resolution: "720p" },
      21,
      20
    );
    assert.equal(res.clipsSubtotal, 157.5);
    assert.equal(res.bulkDiscountPercent, 10);
    assert.equal(res.bulkDiscountAmount, 15.75);
    assert.equal(res.clipsTotalBeforeRounding, 141.75);
    assert.equal(res.clipsTotal, 142);
    assert.equal(res.clipsRoundingAdjustment, 0.25);
    assert.equal(res.roundingAdjustment, 0.25);
    assert.equal(res.total, 142);

    // 23 clips × 8.5 cr = 195.5; 10% = 19.55; before rounding = 175.95 -> rounds up to 176.0 (+0.05)
    const res23 = calculatePrice(
      { duration: 40, style: "normal", resolution: "1080p" },
      23,
      30
    );
    assert.equal(res23.clipsSubtotal, 195.5);
    assert.equal(res23.bulkDiscountAmount, 19.55);
    assert.equal(res23.clipsTotalBeforeRounding, 175.95);
    assert.equal(res23.clipsTotal, 176);
    assert.equal(res23.clipsRoundingAdjustment, 0.05);

    // 51 clips × 13.5 cr = 688.5; 20% = 137.7; before rounding = 550.8 -> rounds up to 551.0 (+0.20)
    const res51 = calculatePrice(
      { duration: 60, style: "premium", resolution: "1080p" },
      51,
      30
    );
    assert.equal(res51.clipsSubtotal, 688.5);
    assert.equal(res51.bulkDiscountPercent, 20);
    assert.equal(res51.bulkDiscountAmount, 137.7);
    assert.equal(res51.clipsTotalBeforeRounding, 550.8);
    assert.equal(res51.clipsTotal, 551);
    assert.equal(res51.clipsRoundingAdjustment, 0.2);
  });
});

describe("calculatePrice — analysis fee & transcript reuse", () => {
  const baseOpts = {
    duration: 20 as const,
    style: "normal" as const,
    resolution: "720p" as const,
  };

  it("charges 0 credits for videos up to and including 30 minutes", () => {
    for (const mins of [0, 0.5, 10, 29.99, 30, 1800 / 60]) {
      const res = calculatePrice(baseOpts, 0, mins);
      assert.equal(res.analysisBillableMinutes, 0, `mins=${mins}`);
      assert.equal(res.analysisBillableBlocks, 0, `mins=${mins}`);
      assert.equal(res.analysisFee, 0, `mins=${mins}`);
      assert.equal(res.total, 0, `mins=${mins}`);
    }
  });

  it("charges 1 credit per started 10-minute block beyond 30 minutes", () => {
    const cases: Array<[number, number, number]> = [
      // [sourceMinutes, expectedBlocks, expectedFee]
      [30.01, 1, 1],
      [1801 / 60, 1, 1],
      [35, 1, 1],
      [40, 1, 1],
      [40.01, 2, 2],
      [50, 2, 2],
      [60, 3, 3],
      [61, 4, 4],
      [90, 6, 6],
      [120, 9, 9],
      [180, 15, 15],
    ];

    for (const [mins, expectedBlocks, expectedFee] of cases) {
      const res = calculatePrice(baseOpts, 0, mins);
      assert.equal(res.analysisBillableBlocks, expectedBlocks, `blocks for ${mins}m`);
      assert.equal(res.analysisFee, expectedFee, `fee for ${mins}m`);
      assert.equal(res.total, expectedFee, `total for ${mins}m`);
    }
  });

  it("does NOT apply bulk discount to the analysis fee", () => {
    // 50 clips × 5 cr = 250; 20% off clips = 200; 90m video -> 6 cr analysis fee; total = 206
    const res = calculatePrice(baseOpts, 50, 90);
    assert.equal(res.clipsTotal, 200);
    assert.equal(res.analysisFee, 6);
    assert.equal(res.total, 206);
  });

  it("waives the analysis fee when skipAnalysisFee is true (reusing saved transcript)", () => {
    const res = calculatePrice({ ...baseOpts, skipAnalysisFee: true }, 10, 120);
    assert.equal(res.analysisFeeWaived, true);
    assert.equal(res.analysisBillableMinutes, 0);
    assert.equal(res.analysisBillableBlocks, 0);
    assert.equal(res.analysisFee, 0);
    assert.equal(res.total, 50);
  });
});

describe("calculatePrice — accounting reconciliation invariants", () => {
  it("reconciles lineItems sum, clipsTotal + analysisFee === total, and 0.5 increments across a wide matrix", () => {
    const clipCounts = [0, 1, 7, 10, 14, 19, 20, 21, 23, 49, 50, 51];
    const sourceMinutesList = [0, 15, 30, 31, 40, 65, 120];

    for (const duration of CLIP_DURATIONS) {
      for (const style of CLIP_STYLES) {
        for (const resolution of CLIP_RESOLUTIONS) {
          for (const count of clipCounts) {
            for (const mins of sourceMinutesList) {
              const res = calculatePrice({ duration, style, resolution }, count, mins);

              // Total must equal clipsTotal + analysisFee (Step 5 + Step 7 === Step 4)
              assert.equal(
                roundToNumeric2(res.clipsTotal + res.analysisFee),
                res.total,
                `Step5+Step7 mismatch for ${duration}/${style}/${resolution} x${count} @${mins}m`
              );

              // Every total must be a multiple of 0.5
              assert.equal(
                Math.round(res.total * 100) % 50,
                0,
                `total ${res.total} not a 0.5 multiple`
              );
              assert.equal(
                Math.round(res.clipsTotal * 100) % 50,
                0,
                `clipsTotal ${res.clipsTotal} not a 0.5 multiple`
              );
              assert.equal(
                Math.round(res.analysisFee * 100) % 50,
                0,
                `analysisFee ${res.analysisFee} not a 0.5 multiple`
              );

              // Line items must sum exactly to total
              const lineSum = roundToNumeric2(
                res.lineItems.reduce((acc, item) => acc + item.credits, 0)
              );
              assert.equal(
                lineSum,
                res.total,
                `lineItems sum (${lineSum}) !== total (${res.total})`
              );
            }
          }
        }
      }
    }
  });
});

describe("buildPricingConfigFromRules & dynamic DB pricing overrides", () => {
  it("matches DEFAULT_PRICING_CONFIG from PRICING_RULES_SEED", () => {
    const rebuilt = buildPricingConfigFromRules(PRICING_RULES_SEED);
    assert.deepEqual(rebuilt, DEFAULT_PRICING_CONFIG);
  });

  it("accepts Postgres string numeric(10,2) values and updates prices without code changes", () => {
    const customRows: PricingRuleRow[] = PRICING_RULES_SEED.map((row) => {
      if (row.rule_key === "style.premium") {
        return { ...row, numeric_value: "6.00" };
      }
      if (row.rule_key === "analysis.free_minutes") {
        return { ...row, numeric_value: "20.00" };
      }
      if (row.rule_key === "analysis.credits_per_10_min") {
        return { ...row, numeric_value: "0.75" };
      }
      return { ...row, numeric_value: Number(row.numeric_value).toFixed(2) };
    });

    // Add a dynamic 100-clip tier and a custom per-clip add-on
    customRows.push(
      {
        rule_key: "bulk_discount.100",
        category: "bulk_discount",
        label: "100+ clips studio discount",
        description: "30% off at 100+ clips",
        numeric_value: "30.00",
        unit: "percent",
        metadata: { min_clips: 100 },
        is_active: true,
      },
      {
        rule_key: "addon.custom_brand_intro",
        category: "addon",
        label: "Branded intro bumper",
        description: "Adds custom studio intro",
        numeric_value: "1.50",
        unit: "credits_per_clip",
        metadata: {},
        is_active: true,
      }
    );

    const customConfig = buildPricingConfigFromRules(customRows);

    // 25 min video with 20 free min -> 5 billable -> 1 block × 0.75 = 0.75 -> rounds up to 1.0!
    const res = calculatePrice(
      {
        duration: 40,
        style: "premium",
        resolution: "1080p",
        extraAddons: ["addon.custom_brand_intro"],
      },
      100,
      25,
      customConfig
    );

    // perClip = 5.0 (40s) + 6.0 (custom premium) + 1.0 (1080p) + 1.5 (addon) = 13.5
    assert.equal(res.perClipCost, 13.5);
    assert.equal(res.bulkDiscountPercent, 30);
    assert.equal(res.clipsSubtotal, 1350);
    assert.equal(res.bulkDiscountAmount, 405);
    assert.equal(res.clipsTotal, 945);
    assert.equal(res.analysisFeeBeforeRounding, 0.75);
    assert.equal(res.analysisFee, 1);
    assert.equal(res.analysisRoundingAdjustment, 0.25);
    assert.equal(res.total, 946);
  });

  it("ignores inactive rules and supports env overrides", () => {
    const rowsWithout20Discount = PRICING_RULES_SEED.map((row) =>
      row.rule_key === "bulk_discount.20" ? { ...row, is_active: false } : row
    );
    const config = buildPricingConfigFromRules(rowsWithout20Discount, {
      envDefaults: { analysisFreeMinutes: 15, analysisCreditsPer10Min: 2 },
      envOverridesDb: true,
    });

    const res = calculatePrice(
      { duration: 20, style: "normal", resolution: "720p" },
      20,
      35,
      config
    );
    assert.equal(res.bulkDiscountPercent, 0);
    assert.equal(res.clipsTotal, 100);
    // 35 - 15 = 20 billable min -> 2 blocks × 2 cr = 4 cr
    assert.equal(res.analysisFee, 4);
    assert.equal(res.total, 104);
  });

  it("parses env pricing defaults safely with fallbacks", () => {
    const defaults = getEnvPricingDefaults({});
    assert.equal(defaults.freeMonthlyCredits, 400);
    assert.equal(defaults.analysisFreeMinutes, 30);
    assert.equal(defaults.analysisCreditsPer10Min, 1);
    assert.equal(defaults.maxSourceVideoMinutes, null);
    assert.equal(defaults.maxPreviewsPerJob, 5);
    assert.equal(defaults.maxConcurrentFreeJobs, 1);

    const custom = getEnvPricingDefaults({
      FREE_MONTHLY_CREDITS: "150",
      ANALYSIS_FREE_MINUTES: "45",
      ANALYSIS_CREDITS_PER_10_MIN: "1.5",
      MAX_SOURCE_VIDEO_MINUTES: "240",
      MAX_PREVIEWS_PER_JOB: "8",
      MAX_CONCURRENT_FREE_JOBS: "2",
    });
    assert.equal(custom.freeMonthlyCredits, 150);
    assert.equal(custom.analysisFreeMinutes, 45);
    assert.equal(custom.analysisCreditsPer10Min, 1.5);
    assert.equal(custom.maxSourceVideoMinutes, null);
    assert.equal(custom.maxPreviewsPerJob, 8);
    assert.equal(custom.maxConcurrentFreeJobs, 2);
  });

  it("defines 3 credit packs ($9/1000, $19/2500, $29/5000) with Creator marked best value", () => {
    assert.equal(CREDIT_PACKS.length, 3);
    assert.deepEqual(
      CREDIT_PACKS.map((p) => ({ id: p.id, credits: p.credits, priceCents: p.priceCents })),
      [
        { id: "starter", credits: 1000, priceCents: 900 },
        { id: "creator", credits: 2500, priceCents: 1900 },
        { id: "pro", credits: 5000, priceCents: 2900 },
      ]
    );
    assert.equal(CREDIT_PACKS.find((p) => p.isBestValue)?.id, "creator");
  });
});

describe("evaluateCreditCoverage — free-first spend order & shortfall", () => {
  it("spends free credits first, then purchased credits", () => {
    const cov = evaluateCreditCoverage(135, {
      freeCredits: 100,
      purchasedCredits: 150,
    });
    assert.equal(cov.hasEnoughCredits, true);
    assert.equal(cov.shortfall, 0);
    assert.equal(cov.freeCreditsToSpend, 100);
    assert.equal(cov.purchasedCreditsToSpend, 35);
    assert.equal(cov.remainingFreeCredits, 0);
    assert.equal(cov.remainingPurchasedCredits, 115);
    assert.equal(cov.usesFreeCredits, true);
    assert.equal(cov.canUnlock1080p, true);
  });

  it("computes exact shortfall when balance is insufficient", () => {
    const cov = evaluateCreditCoverage(135, {
      freeCredits: 80,
      purchasedCredits: 20,
    });
    assert.equal(cov.hasEnoughCredits, false);
    assert.equal(cov.totalBalance, 100);
    assert.equal(cov.shortfall, 35);
    assert.equal(cov.freeCreditsToSpend, 80);
    assert.equal(cov.purchasedCreditsToSpend, 20);
  });

  it("flags free-only users as unable to unlock 1080p", () => {
    const cov = evaluateCreditCoverage(50, {
      freeCredits: 100,
      purchasedCredits: 0,
    });
    assert.equal(cov.hasEnoughCredits, true);
    assert.equal(cov.usesFreeCredits, true);
    assert.equal(cov.hasPurchasedCredits, false);
    assert.equal(cov.canUnlock1080p, false);
  });
});

describe("calculatePrice — input validation", () => {
  it("throws on invalid clipCount, sourceMinutes, or unknown options", () => {
    const validOpts = {
      duration: 20 as const,
      style: "normal" as const,
      resolution: "720p" as const,
    };

    assert.throws(() => calculatePrice(validOpts, -1, 10), RangeError);
    assert.throws(() => calculatePrice(validOpts, 10.5, 10), RangeError);
    assert.throws(() => calculatePrice(validOpts, 10, -5), RangeError);
    assert.throws(() => calculatePrice(validOpts, 10, Number.NaN), RangeError);
    assert.throws(
      () => calculatePrice({ ...validOpts, duration: 30 as ClipDurationSeconds }, 10, 10),
      /Unsupported clip duration/
    );
    assert.throws(
      () => calculatePrice({ ...validOpts, style: "ultra" as ClipStyle }, 10, 10),
      /Unsupported clip style/
    );
    assert.throws(
      () => calculatePrice({ ...validOpts, resolution: "4k" as ClipResolution }, 10, 10),
      /Unsupported clip resolution/
    );
    assert.throws(
      () => calculatePrice({ ...validOpts, extraAddons: ["addon.does_not_exist"] }, 10, 10),
      /Unknown pricing add-on/
    );
  });
});
