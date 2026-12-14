"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  AffiliateAccountPublic,
  AffiliatePayoutMethod,
  PayoutDetailsPayload,
} from "@/lib/affiliate/constants";

interface AdminPromoCode {
  id: string;
  code: string;
  commissionRate: number;
  maxUses: number;
  usesCount: number;
  isActive: boolean;
  note: string | null;
  expiresAt: string | null;
  createdByEmail: string;
  createdAt: string;
}

interface AdminWithdrawalRow {
  id: string;
  affiliateId: string;
  affiliateName: string;
  affiliateEmail: string;
  affiliatePhone: string;
  affiliateCountry: string;
  amountCents: number;
  payoutMethod: AffiliatePayoutMethod;
  payoutLabel: string;
  payoutDetails: PayoutDetailsPayload | null;
  status: string;
  adminNote: string | null;
  processedByEmail: string | null;
  createdAt: string;
  processedAt: string | null;
}

interface AdminAffiliateRow extends AffiliateAccountPublic {
  qualifiedCreditReferrals: number;
  moneyReferrals: number;
  creditsAwarded: number;
  totalEarnedCents: number;
}

type AdminSection = "withdrawals" | "promos" | "affiliates";

function fmtUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function AffiliateAdminPanel() {
  const [section, setSection] = useState<AdminSection>("promos");
  const [loading, setLoading] = useState(true);
  const [migrationReady, setMigrationReady] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [promoCodes, setPromoCodes] = useState<AdminPromoCode[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalRow[]>([]);
  const [affiliates, setAffiliates] = useState<AdminAffiliateRow[]>([]);

  const [customCode, setCustomCode] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const [note, setNote] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [creatingPromo, setCreatingPromo] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [wdNotes, setWdNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/affiliate/admin/overview", {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Could not load Admin panel.");
      }
      setMigrationReady(data.migrationReady !== false);
      setPromoCodes(Array.isArray(data.promoCodes) ? data.promoCodes : []);
      setWithdrawals(Array.isArray(data.withdrawals) ? data.withdrawals : []);
      setAffiliates(Array.isArray(data.affiliates) ? data.affiliates : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Admin panel."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleCreatePromo = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingPromo(true);
    setError(null);
    setNotice(null);
    try {
      const parsedExp = expiresInDays.trim()
        ? Number.parseInt(expiresInDays, 10)
        : null;
      const res = await fetch("/api/affiliate/admin/promo-codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: customCode.trim() || undefined,
          maxUses,
          note: note.trim() || undefined,
          expiresInDays:
            parsedExp && Number.isInteger(parsedExp) && parsedExp > 0
              ? parsedExp
              : null,
        }),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(data.message ?? "Failed to create promo code.");
      setCustomCode("");
      setNote("");
      setExpiresInDays("");
      setMaxUses(1);
      setNotice(`Created 30% promo code: ${data.promoCode?.code}`);
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create promo code."
      );
    } finally {
      setCreatingPromo(false);
    }
  };

  const handleTogglePromo = async (id: string, nextActive: boolean) => {
    setBusyId(id);
    try {
      const res = await fetch("/api/affiliate/admin/promo-codes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, isActive: nextActive }),
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.message ?? "Failed to update promo code.");
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleProcessWithdrawal = async (
    withdrawalId: string,
    status: "paid" | "rejected"
  ) => {
    setBusyId(withdrawalId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/affiliate/admin/withdrawals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "withdrawal_status",
          withdrawalId,
          status,
          adminNote: wdNotes[withdrawalId]?.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? "Action failed.");
      setNotice(
        status === "paid"
          ? "Marked withdrawal as Paid."
          : "Rejected withdrawal and returned balance."
      );
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not process withdrawal."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleAffiliateStatus = async (
    affiliateId: string,
    nextStatus: "active" | "suspended"
  ) => {
    setBusyId(affiliateId);
    try {
      const res = await fetch("/api/affiliate/admin/withdrawals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "affiliate_status",
          affiliateId,
          status: nextStatus,
        }),
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.message ?? "Failed to update affiliate.");
      }
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update affiliate."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const pendingCount = withdrawals.filter((w) => w.status === "pending").length;

  return (
    <div className="space-y-5">
      {/* Compact Admin Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-500/30 bg-violet-500/[0.07] px-5 py-4">
        <div>
          <div className="text-xs font-medium text-violet-300">
            Admin · binukadin2009@gmail.com
          </div>
          <h2 className="font-display text-lg font-bold text-white">
            Affiliate Controls
          </h2>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadOverview()}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {!migrationReady && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          Apply{" "}
          <code className="rounded bg-black/40 px-1.5 py-0.5">
            20261214000002_add_affiliate_program.sql
          </code>{" "}
          in Supabase first.
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {/* Clean 3-Tab Switcher */}
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.08] bg-[#0B0D16] p-1">
        {(
          [
            { id: "promos", label: `Promo Codes (${promoCodes.length})` },
            {
              id: "withdrawals",
              label:
                pendingCount > 0
                  ? `Payouts (${pendingCount})`
                  : `Payouts (${withdrawals.length})`,
            },
            { id: "affiliates", label: `Partners (${affiliates.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSection(tab.id)}
            className={`min-h-[40px] rounded-lg px-2 py-2 text-xs font-semibold transition sm:text-sm ${
              section === tab.id
                ? "bg-violet-600 text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: 30% PROMO CODES */}
      {section === "promos" && (
        <div className="space-y-4">
          <form
            onSubmit={handleCreatePromo}
            className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5"
          >
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-violet-300" />
              <h3 className="font-display text-sm font-bold text-white sm:text-base">
                Create 30% VIP Promo Code
              </h3>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                type="text"
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                placeholder="Custom code (leave blank for auto)"
                className="min-h-[42px] font-mono text-xs uppercase"
              />
              <Input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Note (e.g. Creator name)"
                className="min-h-[42px] text-xs"
              />
              <Input
                type="number"
                min={1}
                max={1000}
                value={maxUses}
                onChange={(e) =>
                  setMaxUses(Math.max(1, Number(e.target.value) || 1))
                }
                placeholder="Max uses"
                className="min-h-[42px] text-xs"
              />
              <Input
                type="number"
                min={1}
                max={365}
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(e.target.value)}
                placeholder="Expires in days (optional)"
                className="min-h-[42px] text-xs"
              />
            </div>

            <Button
              type="submit"
              disabled={creatingPromo}
              className="min-h-[44px] w-full rounded-xl bg-violet-600 text-xs font-semibold text-white hover:bg-violet-500 sm:w-auto sm:px-6"
            >
              {creatingPromo ? "Generating..." : "+ Generate 30% Code"}
            </Button>
          </form>

          <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5">
            {promoCodes.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-500">
                No promo codes created yet.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {promoCodes.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-white">
                          {p.code}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            p.isActive
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-white/10 text-zinc-400"
                          }`}
                        >
                          {p.isActive ? `${p.commissionRate}% Active` : "Disabled"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-500">
                        Uses: {p.usesCount}/{p.maxUses}
                        {p.note ? ` · ${p.note}` : ""}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopy(p.id, p.code)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-3 text-xs font-medium text-zinc-200 hover:bg-white/10"
                      >
                        {copiedId === p.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-300" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedId === p.id ? "Copied" : "Copy"}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => void handleTogglePromo(p.id, !p.isActive)}
                        className="min-h-[34px] rounded-lg border border-white/12 px-3 text-xs text-zinc-300 hover:bg-white/10"
                      >
                        {p.isActive ? "Disable" : "Enable"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: WITHDRAWAL REQUESTS */}
      {section === "withdrawals" && (
        <section className="space-y-3">
          {withdrawals.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-8 text-center text-xs text-zinc-500">
              No withdrawal requests yet.
            </div>
          ) : (
            withdrawals.map((w) => {
              const copyTarget =
                w.payoutDetails?.method === "paypal"
                  ? w.payoutDetails.paypalTarget
                  : w.payoutDetails?.method === "sri_lanka_bank"
                    ? w.payoutDetails.accountNumber
                    : "";

              return (
                <div
                  key={w.id}
                  className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-lg font-bold text-white">
                          {fmtUsd(w.amountCents)}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                            w.status === "paid"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : w.status === "rejected"
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {w.status}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-zinc-300">
                        {w.affiliateName} · {w.affiliateCountry}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {w.affiliateEmail} · {w.affiliatePhone}
                      </div>
                    </div>
                    <span className="text-[11px] text-zinc-500">
                      {new Date(w.createdAt).toLocaleDateString()}
                    </span>
                  </div>

                  {/* Decrypted Payout Box */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-black/40 p-3 text-xs">
                    {w.payoutDetails?.method === "paypal" ? (
                      <div className="min-w-0">
                        <div className="text-[10px] uppercase text-zinc-500">
                          PayPal
                        </div>
                        <div className="truncate font-mono text-white">
                          {w.payoutDetails.paypalTarget}
                        </div>
                      </div>
                    ) : w.payoutDetails?.method === "sri_lanka_bank" ? (
                      <div className="space-y-0.5">
                        <div className="text-[10px] uppercase text-zinc-500">
                          Sri Lanka Bank · Zero Fee
                        </div>
                        <div className="text-white">
                          {w.payoutDetails.accountHolderName} —{" "}
                          {w.payoutDetails.bankName} ({w.payoutDetails.branchName})
                        </div>
                        <div className="font-mono text-violet-200">
                          Acc: {w.payoutDetails.accountNumber}
                        </div>
                      </div>
                    ) : (
                      <div className="text-zinc-300">{w.payoutLabel}</div>
                    )}

                    {copyTarget && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(`wd-${w.id}`, copyTarget)}
                        className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-white/12 px-2.5 text-[11px] text-zinc-200 hover:bg-white/10"
                      >
                        {copiedId === `wd-${w.id}` ? (
                          <Check className="h-3 w-3 text-emerald-300" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        Copy
                      </button>
                    )}
                  </div>

                  {w.status === "pending" ? (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        type="text"
                        value={wdNotes[w.id] ?? ""}
                        onChange={(e) =>
                          setWdNotes((prev) => ({
                            ...prev,
                            [w.id]: e.target.value,
                          }))
                        }
                        placeholder="Transfer ref / note (optional)"
                        className="min-h-[38px] flex-1 text-xs"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyId === w.id}
                          onClick={() =>
                            void handleProcessWithdrawal(w.id, "paid")
                          }
                          className="min-h-[38px] flex-1 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 sm:flex-none"
                        >
                          Mark Paid
                        </button>
                        <button
                          type="button"
                          disabled={busyId === w.id}
                          onClick={() =>
                            void handleProcessWithdrawal(w.id, "rejected")
                          }
                          className="min-h-[38px] flex-1 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 sm:flex-none"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ) : (
                    w.adminNote && (
                      <div className="text-[11px] text-zinc-400">
                        Note: {w.adminNote}
                      </div>
                    )
                  )}
                </div>
              );
            })
          )}
        </section>
      )}

      {/* TAB 3: REGISTERED PARTNERS */}
      {section === "affiliates" && (
        <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5">
          {affiliates.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-500">
              No registered affiliate partners yet.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {affiliates.map((a) => (
                <div
                  key={a.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white">
                        {a.fullName}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          a.moneyUnlocked
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-white/10 text-zinc-300"
                        }`}
                      >
                        {a.moneyUnlocked ? `${a.commissionRate}% Cash` : "Credits"}
                      </span>
                      {a.status === "suspended" && (
                        <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                          Suspended
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-400">
                      {a.email} · {a.phoneNumber} · {a.country}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-zinc-500">
                      {a.qualifiedCreditReferrals}/25 qualified · +
                      {a.creditsAwarded} cr · {fmtUsd(a.totalEarnedCents)} earned
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() =>
                      void handleToggleAffiliateStatus(
                        a.id,
                        a.status === "active" ? "suspended" : "active"
                      )
                    }
                    className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition ${
                      a.status === "active"
                        ? "border-rose-400/35 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                        : "border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                    }`}
                  >
                    {a.status === "active" ? (
                      <>
                        <ShieldAlert className="h-3.5 w-3.5" />
                        Suspend
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Reactivate
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
