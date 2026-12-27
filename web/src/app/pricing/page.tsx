"use client";

import Link from "next/link";
import {
  CLIP_DURATIONS,
  CLIP_STYLES,
  calculatePrice,
  formatClipStyleLabel,
} from "@/lib/pricing";
import {
  formatCredits,
  formatResetDate,
  formatUsd,
  useStudio,
} from "@/components/studio/StudioContext";

export default function PricingPage() {
  const { balance, pricingConfig, creditPacks, openBuyCreditsModal } =
    useStudio();

  return (
    <div className="space-y-10">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-6 sm:flex-row sm:items-end">
        <div>
          <span className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-300">
            Secure Checkout · Never-Expiring Credit Packs
          </span>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Simple, pay-as-you-export credits
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-zinc-400">
            Start with 400 free credits every month. Top up with never-expiring
            credit packs anytime to remove watermarks and unlock 1080p Full HD —
            your monthly free credits keep resetting too.
          </p>
        </div>
        <Link
          href="/new"
          className="inline-flex shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/15"
        >
          Open Price Estimator →
        </Link>
      </div>

      {/* Free Tier + 3 Credit Packs */}
      <section className="grid gap-5 lg:grid-cols-4">
        {/* Free Monthly Tier */}
        <div className="studio-card flex flex-col justify-between rounded-2xl p-6">
          <div>
            <div className="flex items-center justify-between">
              <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                Free Tier
              </span>
              <span className="text-2xl font-bold text-white">$0</span>
            </div>
            <h2 className="mt-3 text-lg font-semibold text-white">
              Monthly Starter
            </h2>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-4xl font-bold tabular-nums text-cyan-300">
                400
              </span>
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                cr / month
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Resets monthly ({formatResetDate(balance.freeCreditsResetAt)}), no rollover
            </p>

            <ul className="mt-5 space-y-2 text-xs text-zinc-300">
              <li className="flex items-start gap-2">
                <span className="text-cyan-400">✓</span>
                <span>First {pricingConfig.analysisFreeMinutes} min video analysis free</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-cyan-400">✓</span>
                <span>Up to 20% bulk clip discounts</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="text-cyan-400">✓</span>
                <span>Free low-res previews before export</span>
              </li>
              <li className="flex items-start gap-2 text-zinc-400">
                <span>•</span>
                <span>720p HD exports with EarnyBee watermark</span>
              </li>
              <li className="flex items-start gap-2 text-zinc-400">
                <span>•</span>
                <span>Requires verified email</span>
              </li>
            </ul>
          </div>

          <Link
            href="/new"
            className="mt-6 block w-full rounded-xl border border-cyan-400/35 bg-cyan-500/10 px-4 py-2.5 text-center text-sm font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
          >
            Start Creating Free
          </Link>
        </div>

        {/* 3 Credit Packs */}
        {creditPacks.map((pack) => {
          const perCredit = (pack.priceCents / 100 / pack.credits).toFixed(3);
          return (
            <div
              key={pack.id}
              className={`relative flex flex-col justify-between rounded-2xl p-6 ${
                pack.isBestValue ? "studio-card-highlight" : "studio-card"
              }`}
            >
              {pack.isBestValue && (
                <span className="absolute -top-3 right-5 rounded-full bg-gradient-to-r from-violet-500 via-fuchsia-500 to-amber-400 px-3 py-1 text-[11px] font-extrabold tracking-wider text-white shadow-lg">
                  BEST VALUE
                </span>
              )}

              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    One-time Pack
                  </span>
                  <span className="text-2xl font-bold tabular-nums text-white">
                    {formatUsd(pack.priceCents)}
                  </span>
                </div>
                <h2 className="mt-2 text-lg font-semibold text-white">
                  {pack.name}
                </h2>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span className="text-4xl font-bold tabular-nums text-violet-300">
                    {pack.credits.toLocaleString()}
                  </span>
                  <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                    credits
                  </span>
                </div>
                <p className="mt-1 text-xs text-zinc-400">
                  ${perCredit} / credit · never expires
                </p>
                <p className="mt-2 text-xs text-zinc-300">{pack.tagline}</p>

                <ul className="mt-5 space-y-2 text-xs text-zinc-300">
                  {pack.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <span className="text-emerald-400">✓</span>
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                onClick={() =>
                  openBuyCreditsModal({
                    preselectedPackId: pack.id,
                  })
                }
                className={`mt-6 w-full rounded-xl px-4 py-2.5 text-sm font-bold transition ${
                  pack.isBestValue
                    ? "bg-gradient-to-r from-violet-500 via-fuchsia-500 to-indigo-500 text-white shadow-lg shadow-violet-500/30 hover:brightness-110"
                    : "border border-white/15 bg-white/10 text-white hover:bg-white/15"
                }`}
              >
                Buy {pack.name} ({formatUsd(pack.priceCents)})
              </button>
            </div>
          );
        })}
      </section>

      {/* Live Rate Card Table (powered by shared calculatePrice) */}
      <section className="studio-card rounded-2xl p-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-xl font-bold text-white">
              Transparent per-clip credit rates
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              1080p Full HD adds +{formatCredits(pricingConfig.resolutionAddons["1080p"])} cr/clip ·
              Totals round up to the nearest {pricingConfig.roundingIncrement} cr.
            </p>
          </div>
          <span className="rounded-lg bg-white/5 px-3 py-1 text-xs text-zinc-300">
            Live from <code className="text-violet-300">pricing_rules</code>
          </span>
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[540px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-xs uppercase tracking-wider text-zinc-400">
                <th className="py-2.5 pr-4">Clip Option (720p)</th>
                <th className="px-4 py-2.5 text-right">Per Clip</th>
                <th className="px-4 py-2.5 text-right">10 Clips</th>
                <th className="px-4 py-2.5 text-right">20 Clips (-10%)</th>
                <th className="py-2.5 pl-4 text-right">50 Clips (-20%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] tabular-nums">
              {CLIP_DURATIONS.flatMap((duration) =>
                CLIP_STYLES.map((style) => {
                  const r10 = calculatePrice({ duration, style, resolution: "720p" }, 10, 20, pricingConfig);
                  const r20 = calculatePrice({ duration, style, resolution: "720p" }, 20, 20, pricingConfig);
                  const r50 = calculatePrice({ duration, style, resolution: "720p" }, 50, 20, pricingConfig);
                  return (
                    <tr key={`${duration}-${style}`} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 font-medium text-zinc-100">
                        {duration}s ·{" "}
                        <span
                          className={
                            style === "viral_pro"
                              ? "font-semibold text-fuchsia-300"
                              : "text-violet-300"
                          }
                        >
                          {formatClipStyleLabel(style)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-300">
                        {formatCredits(r10.perClipCost)} cr
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-200">
                        {formatCredits(r10.clipsTotal)} cr
                      </td>
                      <td className="px-4 py-3 text-right text-emerald-300">
                        {formatCredits(r20.clipsTotal)} cr
                      </td>
                      <td className="py-3 pl-4 text-right font-semibold text-emerald-300">
                        {formatCredits(r50.clipsTotal)} cr
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* How Credits Work Explainer */}
      <section className="space-y-4">
        <h2 className="text-xl font-bold text-white">How credits work</h2>
        <div className="grid gap-4 md:grid-cols-3">
          {[
            {
              title: "1. Free credits spent first",
              body: "You get 400 free credits every month (no rollover). When you buy a credit pack, your purchased credits never expire — and we still spend your expiring free credits first before touching purchased credits.",
            },
            {
              title: "2. Pay only for clips you export",
              body: `Videos up to ${pricingConfig.analysisFreeMinutes} minutes analyze for free (+${formatCredits(pricingConfig.analysisCreditsPer10Min)} cr per 10 min beyond that). Preview low-res clips first, tick only the winners, and pay only for the ones you export.`,
            },
            {
              title: "3. Automatic refunds & free re-renders",
              body: "Credits are consumed one clip at a time as each export finishes. If a clip ever fails to render, its credits refund automatically once. Edit captions or style and re-render for free for 24 hours!",
            },
          ].map((card) => (
            <div key={card.title} className="studio-card rounded-2xl p-5">
              <h3 className="text-sm font-semibold text-violet-200">
                {card.title}
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                {card.body}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
