"use client";

import { useMemo, useState } from "react";
import {
  formatCredits,
  formatResetDate,
  useStudio,
  type StudioTransaction,
} from "@/components/studio/StudioContext";

type FilterTab = "all" | "credits_in" | "spending" | "refunds";

const TYPE_BADGES: Record<
  StudioTransaction["type"],
  { label: string; className: string }
> = {
  monthly_grant: {
    label: "Monthly Grant",
    className: "border-cyan-400/35 bg-cyan-500/15 text-cyan-200",
  },
  purchase: {
    label: "Purchase",
    className: "border-emerald-400/35 bg-emerald-500/15 text-emerald-200",
  },
  reserve: {
    label: "Reserved",
    className: "border-violet-400/35 bg-violet-500/15 text-violet-200",
  },
  consume: {
    label: "Consumed",
    className: "border-zinc-500/35 bg-zinc-500/15 text-zinc-200",
  },
  refund: {
    label: "Refund",
    className: "border-amber-400/35 bg-amber-500/15 text-amber-200",
  },
  adjustment: {
    label: "Adjustment",
    className: "border-rose-400/35 bg-rose-500/15 text-rose-200",
  },
};

export default function BillingHistoryPage() {
  const {
    balance,
    transactions,
    loading,
    authenticated,
    isLowCredits,
    refreshBalance,
    openBuyCreditsModal,
  } = useStudio();
  const [filter, setFilter] = useState<FilterTab>("all");

  const filtered = useMemo(() => {
    return transactions.filter((tx) => {
      if (filter === "all") return true;
      if (filter === "credits_in") {
        return tx.type === "monthly_grant" || tx.type === "purchase";
      }
      if (filter === "spending") {
        return tx.type === "reserve" || tx.type === "consume";
      }
      return tx.type === "refund" || tx.type === "adjustment";
    });
  }, [transactions, filter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-violet-300">
            Immutable Credit Ledger
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-white">
            Billing &amp; Credit History
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Every grant, purchase, reservation, export consume, and automatic
            refund is recorded atomically.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshBalance()}
            className="rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/10"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={() => openBuyCreditsModal()}
            className="rounded-xl bg-gradient-to-r from-violet-500 to-indigo-500 px-4 py-2 text-xs font-bold text-white shadow-md transition hover:brightness-110"
          >
            + Buy Credits
          </button>
        </div>
      </div>

      {/* Summary Balance Cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="studio-card rounded-2xl p-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Free Monthly Credits
          </p>
          <div className="mt-2 text-3xl font-bold tabular-nums text-cyan-300">
            {formatCredits(balance.freeCredits)} cr
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Next reset: {formatResetDate(balance.freeCreditsResetAt)} (no rollover)
          </p>
        </div>

        <div className="studio-card rounded-2xl p-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Purchased Credits
          </p>
          <div className="mt-2 text-3xl font-bold tabular-nums text-amber-300">
            {formatCredits(balance.purchasedCredits)} cr
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            {balance.canUnlock1080p
              ? "Never expires · 1080p & no watermark active"
              : "Never expires · Buy a pack to unlock 1080p"}
          </p>
        </div>

        <div className="studio-card rounded-2xl p-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Total Available
          </p>
          <div className="mt-2 text-3xl font-bold tabular-nums text-white">
            {formatCredits(balance.totalCredits)} cr
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Spend order: Free first, then Purchased
          </p>
        </div>
      </div>

      {isLowCredits && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <span>
            ⚠ Low credit balance ({formatCredits(balance.totalCredits)} cr). Top
            up anytime so exports never stall.
          </span>
          <button
            type="button"
            onClick={() => openBuyCreditsModal()}
            className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-zinc-950"
          >
            Top Up
          </button>
        </div>
      )}

      {/* Filter Tabs + Ledger Table */}
      <section className="studio-card overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div className="inline-flex rounded-xl border border-white/10 bg-black/40 p-1 text-xs font-medium">
            {(
              [
                { id: "all", label: "All activity" },
                { id: "credits_in", label: "Grants & Purchases" },
                { id: "spending", label: "Reserves & Exports" },
                { id: "refunds", label: "Refunds & Adjustments" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-lg px-3 py-1.5 transition ${
                  filter === tab.id
                    ? "bg-violet-500/25 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <span className="text-xs text-zinc-500">
            {filtered.length} ledger row{filtered.length === 1 ? "" : "s"}
          </span>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-zinc-400">
            Loading ledger transactions...
          </div>
        ) : !authenticated ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-zinc-200">
              Sign in to view your personal credit ledger
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              Row Level Security ensures each user can read only their own{" "}
              <code>credit_transactions</code> rows.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-zinc-400">
            No credit transactions recorded in this category yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] bg-black/25 text-[11px] uppercase tracking-wider text-zinc-400">
                  <th className="px-5 py-3">Date</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Bucket</th>
                  <th className="px-4 py-3">Note</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-5 py-3 text-right">Balance After</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filtered.map((tx) => {
                  const badge = TYPE_BADGES[tx.type];
                  const amountNum = Number(tx.amount);
                  const isPositive = amountNum > 0;
                  return (
                    <tr key={tx.id} className="hover:bg-white/[0.02]">
                      <td className="whitespace-nowrap px-5 py-3.5 text-zinc-400">
                        {new Date(tx.created_at).toLocaleString("en-US", {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span
                          className={`capitalize ${
                            tx.bucket === "purchased"
                              ? "text-amber-300"
                              : "text-cyan-300"
                          }`}
                        >
                          {tx.bucket}
                        </span>
                      </td>
                      <td className="max-w-xs truncate px-4 py-3.5 text-zinc-300">
                        {tx.note ?? "—"}
                      </td>
                      <td
                        className={`whitespace-nowrap px-4 py-3.5 text-right font-bold tabular-nums ${
                          tx.type === "consume"
                            ? "text-zinc-400"
                            : isPositive
                              ? "text-emerald-300"
                              : "text-rose-300"
                        }`}
                      >
                        {tx.type === "consume"
                          ? `${formatCredits(Math.abs(amountNum))} cr settled`
                          : `${isPositive ? "+" : ""}${formatCredits(amountNum)} cr`}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-right tabular-nums text-zinc-300">
                        {formatCredits(Number(tx.free_balance_after))} free ·{" "}
                        {formatCredits(Number(tx.purchased_balance_after))} paid
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
