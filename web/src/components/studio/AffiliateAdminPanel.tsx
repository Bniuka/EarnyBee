"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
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

function fmtUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function AffiliateAdminPanel() {
  const [loading, setLoading] = useState(true);
  const [migrationReady, setMigrationReady] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [promoCodes, setPromoCodes] = useState<AdminPromoCode[]>([]);
  const [withdrawals, setWithdrawals] = useState<AdminWithdrawalRow[]>([]);
  const [affiliates, setAffiliates] = useState<AdminAffiliateRow[]>([]);

  // Create promo code form state
  const [customCode, setCustomCode] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const [note, setNote] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<string>("");
  const [creatingPromo, setCreatingPromo] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Per-withdrawal admin note map
  const [wdNotes, setWdNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/affiliate/admin/overview", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Could not load Admin panel.");
      }
      setMigrationReady(data.migrationReady !== false);
      setPromoCodes(Array.isArray(data.promoCodes) ? data.promoCodes : []);
      setWithdrawals(Array.isArray(data.withdrawals) ? data.withdrawals : []);
      setAffiliates(Array.isArray(data.affiliates) ? data.affiliates : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Admin overview.");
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
      const parsedExp = expiresInDays.trim() ? Number.parseInt(expiresInDays, 10) : null;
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
      if (!res.ok) throw new Error(data.message ?? "Failed to create promo code.");
      setCustomCode("");
      setNote("");
      setExpiresInDays("");
      setMaxUses(1);
      setNotice(`Created 30% VIP promo code: ${data.promoCode?.code}`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create promo code.");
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
          : "Rejected withdrawal and returned balance to affiliate."
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process withdrawal.");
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
      setError(err instanceof Error ? err.message : "Failed to update affiliate.");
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

  const pendingWithdrawals = withdrawals.filter((w) => w.status === "pending");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2">
            <Badge variant="amber">Admin Only · binukadin2009@gmail.com</Badge>
            <Badge variant="cyan">{pendingWithdrawals.length} pending payouts</Badge>
          </div>
          <h2 className="mt-2 font-display text-xl font-bold text-white">
            Affiliate Admin Control Center
          </h2>
          <p className="text-xs text-zinc-400">
            Generate 30% VIP promo codes, approve PayPal / Sri Lanka Bank withdrawals, and manage marketers.
          </p>
        </div>
        <Button
          type="button"
          variant="glass"
          size="sm"
          disabled={loading}
          onClick={() => void loadOverview()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {!migrationReady && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
          Apply{" "}
          <code className="rounded bg-black/50 px-1.5 py-0.5">
            supabase/migrations/20261214000002_add_affiliate_program.sql
          </code>{" "}
          in Supabase to activate live affiliate tables.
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

      {/* 1. GENERATE 30% VIP PROMO CODES */}
      <section className="studio-card rounded-2xl p-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-amber-300" />
          <h3 className="font-display text-base font-bold text-white">
            30% Lifetime VIP Promo Codes
          </h3>
        </div>
        <p className="mt-1 text-xs text-zinc-400">
          Anyone who redeems one of these codes immediately unlocks Affiliate for Money at{" "}
          <strong className="text-amber-300">30% lifetime commission</strong>.
        </p>

        <form
          onSubmit={handleCreatePromo}
          className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
        >
          <Input
            type="text"
            value={customCode}
            onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
            placeholder="Custom code (or blank = auto)"
            aria-label="Custom promo code"
          />
          <Input
            type="number"
            min={1}
            max={1000}
            value={maxUses}
            onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))}
            placeholder="Max uses"
            aria-label="Max uses"
          />
          <Input
            type="number"
            min={1}
            max={365}
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(e.target.value)}
            placeholder="Expires in days (optional)"
            aria-label="Expires in days"
          />
          <Input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note (e.g. Creator name)"
            aria-label="Promo code note"
          />
          <Button type="submit" variant="gradient" disabled={creatingPromo}>
            {creatingPromo ? "Creating..." : "+ Generate 30% Code"}
          </Button>
        </form>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="py-2 pr-3">Code</th>
                <th className="py-2 pr-3">Rate</th>
                <th className="py-2 pr-3">Uses</th>
                <th className="py-2 pr-3">Note</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {promoCodes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 text-center text-zinc-500">
                    No promo codes generated yet.
                  </td>
                </tr>
              ) : (
                promoCodes.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold text-amber-200">
                      {p.code}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-emerald-300">
                      {p.commissionRate}%
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-zinc-300">
                      {p.usesCount} / {p.maxUses}
                    </td>
                    <td className="py-2.5 pr-3 text-zinc-400">{p.note ?? "—"}</td>
                    <td className="py-2.5 pr-3">
                      <Badge variant={p.isActive ? "emerald" : "glass"}>
                        {p.isActive ? "Active" : "Revoked"}
                      </Badge>
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopy(p.id, p.code)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/10"
                        >
                          {copiedId === p.id ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy
                        </button>
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => void handleTogglePromo(p.id, !p.isActive)}
                          className="rounded-lg border border-white/12 bg-white/5 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10 disabled:opacity-50"
                        >
                          {p.isActive ? "Revoke" : "Re-enable"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. WITHDRAWAL REQUESTS QUEUE (Decrypted PayPal & Sri Lanka Bank Details) */}
      <section className="studio-card rounded-2xl p-5">
        <div className="flex items-center gap-2">
          <Wallet className="h-4 w-4 text-emerald-300" />
          <h3 className="font-display text-base font-bold text-white">
            Withdrawal Requests ($10+ Min · PayPal &amp; Sri Lanka Bank)
          </h3>
        </div>

        <div className="mt-4 space-y-3">
          {withdrawals.length === 0 ? (
            <p className="py-4 text-center text-xs text-zinc-500">
              No withdrawal requests yet.
            </p>
          ) : (
            withdrawals.map((w) => (
              <div
                key={w.id}
                className="rounded-xl border border-white/10 bg-black/35 p-4 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-base font-bold text-emerald-300">
                        {fmtUsd(w.amountCents)}
                      </span>
                      <Badge
                        variant={
                          w.status === "paid"
                            ? "emerald"
                            : w.status === "rejected"
                              ? "magenta"
                              : "amber"
                        }
                      >
                        {w.status}
                      </Badge>
                      <Badge variant="glass">
                        {w.payoutMethod === "paypal" ? "PayPal" : "Sri Lanka Bank"}
                      </Badge>
                    </div>
                    <p className="mt-1 text-zinc-200">
                      <strong>{w.affiliateName}</strong> · {w.affiliateEmail} ·{" "}
                      {w.affiliatePhone} ({w.affiliateCountry})
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-400">
                      Requested {new Date(w.createdAt).toLocaleString()}
                    </p>
                  </div>

                  {/* Decrypted payout details visible strictly to Admin */}
                  <div className="rounded-lg border border-cyan-400/25 bg-cyan-500/8 px-3 py-2 text-[11px] text-cyan-100">
                    {w.payoutDetails?.method === "paypal" ? (
                      <div>
                        <span className="text-zinc-400">PayPal: </span>
                        <strong className="font-mono">{w.payoutDetails.paypalTarget}</strong>
                      </div>
                    ) : w.payoutDetails?.method === "sri_lanka_bank" ? (
                      <div className="space-y-0.5">
                        <div>
                          <span className="text-zinc-400">Holder: </span>
                          <strong>{w.payoutDetails.accountHolderName}</strong>
                        </div>
                        <div>
                          <span className="text-zinc-400">Bank: </span>
                          <strong>
                            {w.payoutDetails.bankName} — {w.payoutDetails.branchName}
                          </strong>
                        </div>
                        <div>
                          <span className="text-zinc-400">Account #: </span>
                          <strong className="font-mono">
                            {w.payoutDetails.accountNumber}
                          </strong>
                        </div>
                      </div>
                    ) : (
                      <span>{w.payoutLabel}</span>
                    )}
                  </div>
                </div>

                {w.status === "pending" ? (
                  <div className="mt-3 flex flex-col gap-2 border-t border-white/[0.07] pt-3 sm:flex-row sm:items-center">
                    <Input
                      type="text"
                      value={wdNotes[w.id] ?? ""}
                      onChange={(e) =>
                        setWdNotes((prev) => ({ ...prev, [w.id]: e.target.value }))
                      }
                      placeholder="Transfer receipt / reference note (optional)"
                      className="flex-1"
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="gradient"
                        size="sm"
                        disabled={busyId === w.id}
                        onClick={() => void handleProcessWithdrawal(w.id, "paid")}
                      >
                        Mark Paid
                      </Button>
                      <Button
                        type="button"
                        variant="glass"
                        size="sm"
                        disabled={busyId === w.id}
                        onClick={() => void handleProcessWithdrawal(w.id, "rejected")}
                      >
                        Reject
                      </Button>
                    </div>
                  </div>
                ) : (
                  w.adminNote && (
                    <p className="mt-2 text-[11px] text-zinc-400">
                      Admin note: <span className="text-zinc-200">{w.adminNote}</span>
                    </p>
                  )
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {/* 3. AFFILIATES DIRECTORY */}
      <section className="studio-card rounded-2xl p-5">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-violet-300" />
          <h3 className="font-display text-base font-bold text-white">
            Registered Affiliates ({affiliates.length})
          </h3>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-zinc-400">
              <tr>
                <th className="py-2 pr-3">Marketer</th>
                <th className="py-2 pr-3">Contact &amp; Channel</th>
                <th className="py-2 pr-3">Tier</th>
                <th className="py-2 pr-3">Credits Refs</th>
                <th className="py-2 pr-3">Money Earned</th>
                <th className="py-2 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {affiliates.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 text-center text-zinc-500">
                    No affiliates registered yet.
                  </td>
                </tr>
              ) : (
                affiliates.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-white">{a.fullName}</div>
                      <div className="text-[11px] text-zinc-400">{a.email}</div>
                    </td>
                    <td className="py-2.5 pr-3 text-zinc-300">
                      <div>
                        {a.phoneNumber} · {a.country}
                      </div>
                      <div className="text-[11px] capitalize text-zinc-400">
                        {a.promotionChannel}
                        {a.channelUrl ? ` · ${a.channelUrl}` : ""}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      {a.moneyUnlocked ? (
                        <Badge variant={a.commissionRate >= 30 ? "amber" : "emerald"}>
                          {a.commissionRate}% Lifetime
                        </Badge>
                      ) : (
                        <Badge variant="glass">Credits Only</Badge>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-cyan-300">
                      {a.qualifiedCreditReferrals} / 25 ({a.creditsAwarded} cr)
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-emerald-300">
                      {fmtUsd(a.totalEarnedCents)} ({a.moneyReferrals} refs)
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        disabled={busyId === a.id}
                        onClick={() =>
                          void handleToggleAffiliateStatus(
                            a.id,
                            a.status === "active" ? "suspended" : "active"
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                          a.status === "active"
                            ? "border-rose-400/35 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                            : "border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                        }`}
                      >
                        {a.status === "active" ? (
                          <>
                            <ShieldAlert className="h-3 w-3" />
                            Suspend
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="h-3 w-3" />
                            Reactivate
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
