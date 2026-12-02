import {
  CLIP_DURATIONS,
  CLIP_RESOLUTIONS,
  CLIP_STYLES,
  calculatePrice,
  evaluateCreditCoverage,
} from "../src/lib/pricing";

function pad(val: string | number, len: number): string {
  return String(val).padEnd(len, " ");
}

console.log("=== 1. ALL 12 PER-CLIP COMBINATIONS & PRESET TOTALS (25-min video, free analysis) ===");
console.log(
  [
    pad("Duration", 10),
    pad("Style", 9),
    pad("Res", 7),
    pad("Per-Clip", 10),
    pad("10 clips", 11),
    pad("20 (-10%)", 12),
    pad("50 (-20%)", 12),
  ].join(" | ")
);
console.log("-".repeat(86));

for (const duration of CLIP_DURATIONS) {
  for (const style of CLIP_STYLES) {
    for (const resolution of CLIP_RESOLUTIONS) {
      const r10 = calculatePrice({ duration, style, resolution }, 10, 25);
      const r20 = calculatePrice({ duration, style, resolution }, 20, 25);
      const r50 = calculatePrice({ duration, style, resolution }, 50, 25);
      console.log(
        [
          pad(`${duration}s`, 10),
          pad(style, 9),
          pad(resolution, 7),
          pad(`${r10.perClipCost.toFixed(2)} cr`, 10),
          pad(`${r10.total.toFixed(2)} cr`, 11),
          pad(`${r20.total.toFixed(2)} cr`, 12),
          pad(`${r50.total.toFixed(2)} cr`, 12),
        ].join(" | ")
      );
    }
  }
}

console.log("\n=== 2. ANALYSIS FEE CURVE (first 30 min free, 1 cr per 10-min block) ===");
for (const mins of [15, 30, 31, 40, 45, 60, 90, 120]) {
  const r = calculatePrice({ duration: 40, style: "normal", resolution: "720p" }, 0, mins);
  console.log(
    `  ${pad(`${mins} min`, 8)} -> billable: ${pad(`${r.analysisBillableMinutes}m`, 6)} (${r.analysisBillableBlocks} blocks) -> analysisFee: ${r.analysisFee.toFixed(2)} cr`
  );
}

console.log("\n=== 3. ROUNDING & PARTIAL EXPORT EXAMPLES ===");
const partialExamples = [
  {
    label: "Partial export: 14 of 20 found (40s Premium 1080p, 45m video)",
    res: calculatePrice({ duration: 40, style: "premium", resolution: "1080p" }, 14, 45),
  },
  {
    label: "Rounding up: 21 clips (40s Normal 720p, 10% bulk discount, 20m video)",
    res: calculatePrice({ duration: 40, style: "normal", resolution: "720p" }, 21, 20),
  },
  {
    label: "Rounding up: 51 clips (60s Premium 1080p, 20% bulk discount, 90m video)",
    res: calculatePrice({ duration: 60, style: "premium", resolution: "1080p" }, 51, 90),
  },
  {
    label: "Reuse transcript: 20 clips (40s Premium 720p, 120m video, skipAnalysisFee)",
    res: calculatePrice(
      { duration: 40, style: "premium", resolution: "720p", skipAnalysisFee: true },
      20,
      120
    ),
  },
];

for (const ex of partialExamples) {
  const { res } = ex;
  console.log(`\n* ${ex.label}`);
  console.log(
    `  perClip=${res.perClipCost}, subtotal=${res.clipsSubtotal}, discount=${res.bulkDiscountPercent}% (-${res.bulkDiscountAmount}), clipsBeforeRound=${res.clipsTotalBeforeRounding}, clipsTotal=${res.clipsTotal}, analysisFee=${res.analysisFee}, roundingAdj=+${res.roundingAdjustment}, TOTAL=${res.total} cr`
  );
}

console.log("\n=== 4. FULL BREAKDOWN + BALANCE COVERAGE SAMPLE ===");
const sampleBreakdown = calculatePrice(
  { duration: 40, style: "premium", resolution: "1080p" },
  20,
  75
);
const sampleCoverage = evaluateCreditCoverage(sampleBreakdown.total, {
  freeCredits: 100,
  purchasedCredits: 150,
});
console.log(JSON.stringify({ breakdown: sampleBreakdown, coverage: sampleCoverage }, null, 2));
