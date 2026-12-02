"use client";

import { useMemo } from "react";
import {
  calculatePrice,
  evaluateCreditCoverage,
  type ClipDurationSeconds,
  type ClipResolution,
  type ClipStyle,
  type PricingConfig,
} from "@/lib/pricing";
import {
  formatCredits,
  formatResetDate,
  type StudioBalance,
} from "./StudioContext";

interface LivePricePanelProps {
  clipCount: number;
  duration: ClipDurationSeconds;
  style: ClipStyle;
  resolution: ClipResolution;
  sourceMinutes: number;
  skipAnalysisFee?: boolean;
  pricingConfig: PricingConfig;
  balance: StudioBalance;
  rightsConfirmed: boolean;
  hasSource: boolean;
  exceedsMaxDuration?: boolean;
  submitting?: boolean;
  onStartAnalysis: () => void;
  onBuyCredits: (shortfall: number) => void;
}

export function LivePricePanel({
  clipCount,
  duration,
  style,
  resolution,
  sourceMinutes,
  skipAnalysisFee = false,
  pricingConfig,
  balance,
  rightsConfirmed,
  hasSource,
  exceedsMaxDuration = false,
  submitting = false,
  onStartAnalysis,
  onBuyCredits,
}: LivePricePanelProps) {
  const breakdown = useMemo(
    () =>
      calculatePrice(
        { duration, style, resolution, skipAnalysisFee },
        clipCount,
        sourceMinutes,
        pricingConfig
      ),
    [duration, style, resolution, skipAnalysisFee, clipCount, sourceMinutes, pricingConfig]
  );

  const coverage = useMemo(
    () =>
      evaluateCreditCoverage(breakdown.total, {
        freeCredits: balance.freeCredits,
        purchasedCredits: balance.purchasedCredits,
      }),
    [breakdown.total, balance.freeCredits, balance.purchasedCredits]
  );

  const resolutionLocked = resolution === "1080p" && !balance.canUnlock1080p;
  const canSubmit =
    hasSource &&
    rightsConfirmed &&
    !exceedsMaxDuration &&
    coverage.hasEnoughCredits &&
    !resolutionLocked &&
    !submitting;

  return (
    <div className="studio-card sticky top-6 rounded-2xl p-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-widest text-violet-300">
            Live Estimate
          </p>
          <h3 className="mt-0.5 text-lg font-semibold text-white">
            Credit Breakdown
          </h3>
        </div>
        <div
          key={`${breakdown.total}-${breakdown.perClipCost}`}
          className="animate-price-pop text-right"
        >
          <div className="text-3xl font-bold tabular-nums tracking-tight text-white">
            {formatCredits(breakdown.total)}
            <span className="ml-1 text-sm font-medium text-zinc-400">cr</span>
          </div>
          <div className="text-[11px] tabular-nums text-zinc-400">
            {formatCredits(breakdown.perClipCost)} cr/clip
            {breakdown.bulkDiscountPercent > 0
              ? ` · ${formatCredits(breakdown.effectivePerClipCost)} after -${breakdown.bulkDiscountPercent}%`
              : ""}
          </div>
        </div>
      </div>

      {/* Line-by-line breakdown */}
      <div className="mt-5 space-y-2.5 border-y border-white/[0.08] py-4 text-sm">
        {breakdown.lineItems.map((item) => (
          <div key={item.key} className="flex items-start justify-between gap-3">
            <div>
              <p
                className={
                  item.kind === "discount"
                    ? "font-medium text-emerald-300"
                    : item.kind === "free"
                      ? "text-zinc-300"
                      : "text-zinc-200"
                }
              >
                {item.label}
              </p>
              {item.detail && (
                <p className="text-xs text-zinc-500">{item.detail}</p>
              )}
            </div>
            <span
              className={`shrink-0 font-semibold tabular-nums ${
                item.kind === "discount"
                  ? "text-emerald-400"
                  : item.kind === "free"
                    ? "text-cyan-300"
                    : "text-zinc-100"
              }`}
            >
              {item.kind === "free"
                ? "FREE"
                : item.credits < 0
                  ? `${formatCredits(item.credits)} cr`
                  : `${formatCredits(item.credits)} cr`}
            </span>
          </div>
        ))}
      </div>

      {/* Pay-only-what-you-export highlight */}
      <div className="mt-4 rounded-xl border border-cyan-500/20 bg-cyan-500/[0.07] px-3.5 py-2.5 text-xs text-cyan-100">
        <div className="flex items-center justify-between font-semibold">
          <span>Charged now (Analysis only)</span>
          <span className="tabular-nums text-cyan-300">
            {breakdown.analysisFee === 0
              ? "0 cr (Free)"
              : `${formatCredits(breakdown.analysisFee)} cr`}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-cyan-200/75">
          Clip credits ({formatCredits(breakdown.clipsTotal)} cr max) are reserved{" "}
          <strong>only when you press Export</strong> for the clips you tick.
        </p>
      </div>

      {/* Balance & spend order */}
      <div className="mt-4 rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5 text-xs">
        <div className="flex items-center justify-between text-zinc-300">
          <span>Your balance</span>
          <span className="font-semibold tabular-nums text-white">
            {formatCredits(balance.totalCredits)} cr
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-lg bg-black/25 px-2.5 py-1.5">
            <span className="text-zinc-400">Free:</span>{" "}
            <strong className="tabular-nums text-cyan-300">
              {formatCredits(balance.freeCredits)} cr
            </strong>
            <div className="text-[10px] text-zinc-500">
              Resets {formatResetDate(balance.freeCreditsResetAt)}
            </div>
          </div>
          <div className="rounded-lg bg-black/25 px-2.5 py-1.5">
            <span className="text-zinc-400">Purchased:</span>{" "}
            <strong className="tabular-nums text-amber-300">
              {formatCredits(balance.purchasedCredits)} cr
            </strong>
            <div className="text-[10px] text-zinc-500">Never expires</div>
          </div>
        </div>
        {coverage.hasEnoughCredits && (
          <p className="mt-2 text-[11px] text-zinc-400">
            Spend order: {formatCredits(coverage.freeCreditsToSpend)} free first
            {coverage.purchasedCreditsToSpend > 0
              ? `, then ${formatCredits(coverage.purchasedCreditsToSpend)} purchased`
              : ""}
            .
          </p>
        )}
      </div>

      {/* Clear "Not enough credits" or 1080p locked state */}
      {!coverage.hasEnoughCredits && (
        <div className="mt-4 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-200">
          <div className="flex items-center justify-between font-semibold text-rose-300">
            <span>Not enough credits</span>
            <span className="tabular-nums">
              Short by {formatCredits(coverage.shortfall)} cr
            </span>
          </div>
          <p className="mt-1 text-rose-200/80">
            Add a never-expiring credit pack or choose fewer clips / shorter length.
          </p>
        </div>
      )}

      {resolutionLocked && (
        <div className="mt-4 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-200">
          <p className="font-semibold text-amber-300">
            1080p requires purchased credits
          </p>
          <p className="mt-1 text-amber-200/80">
            Free-credit exports are capped at 720p with a watermark. Switch to 720p
            or buy a credit pack to unlock 1080p & remove watermarks.
          </p>
        </div>
      )}

      {/* Primary CTA */}
      <div className="mt-5">
        {!coverage.hasEnoughCredits || resolutionLocked ? (
          <button
            type="button"
            onClick={() => onBuyCredits(Math.max(coverage.shortfall, 50))}
            className="w-full rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-3.5 text-sm font-bold text-zinc-950 shadow-lg shadow-amber-500/25 transition hover:brightness-110"
          >
            {!coverage.hasEnoughCredits
              ? `Buy credits (Need ${formatCredits(coverage.shortfall)} more)`
              : "Buy credits to unlock 1080p"}
          </button>
        ) : (
          <button
            type="button"
            disabled={!canSubmit}
            onClick={onStartAnalysis}
            className="w-full rounded-xl bg-gradient-to-r from-violet-500 via-fuchsia-500 to-indigo-500 px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-violet-500/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting ? "Analyzing video..." : "Find my best moments"}
          </button>
        )}

        {!rightsConfirmed && hasSource && coverage.hasEnoughCredits && !resolutionLocked && (
          <p className="mt-2 text-center text-[11px] text-amber-300/90">
            Confirm content rights in Step 1 to continue.
          </p>
        )}
      </div>
    </div>
  );
}
