"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Building2,
  Check,
  ChevronDown,
  Copy,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StudioCheckbox } from "@/components/ui/checkbox";
import {
  ADMIN_PROMO_COMMISSION_RATE,
  COMMISSION_HOLD_DAYS,
  COUNTRY_OPTIONS,
  CREDIT_UNLOCK_COMMISSION_RATE,
  CREDITS_PER_QUALIFIED_REFERRAL,
  MIN_WITHDRAWAL_CENTS,
  PROMOTION_CHANNELS,
  REQUIRED_CREDIT_REFERRALS_FOR_MONEY,
  SRI_LANKA_BANKS,
  type AffiliateAccountPublic,
  type AffiliatePayoutMethod,
  type AffiliateStatsSummary,
  type PromotionChannel,
} from "@/lib/affiliate/constants";
import { AffiliateAdminPanel } from "./AffiliateAdminPanel";
import { useStudio } from "./StudioContext";

interface ReferralRow {
  id: string;
  linkType: "credits" | "money";
  status: string;
  creditsAwarded: number;
  abuseReason: string | null;
  createdAt: string;
  qualifiedAt: string | null;
}

interface CommissionRow {
  id: string;
  packId: string | null;
  saleAmountCents: number;
  commissionRate: number;
  commissionCents: number;
  status: string;
  availableAt: string;
  createdAt: string;
}

interface WithdrawalRow {
  id: string;
  amountCents: number;
  payoutMethod: AffiliatePayoutMethod;
  payoutLabel: string;
  status: string;
  adminNote: string | null;
  createdAt: string;
  processedAt: string | null;
}

type ActiveTab = "credits" | "money" | "admin";
type MoneySubTab = "withdraw" | "payout" | "history";
type HistoryView = "commissions" | "withdrawals";

function fmtUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function fmtShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

export function AffiliateHub() {
  const { authenticated, refreshBalance } = useStudio();

  const [loading, setLoading] = useState(true);
  const [migrationReady, setMigrationReady] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [account, setAccount] = useState<AffiliateAccountPublic | null>(null);
  const [stats, setStats] = useState<AffiliateStatsSummary | null>(null);
  const [referrals, setReferrals] = useState<ReferralRow[]>([]);
  const [commissions, setCommissions] = useState<CommissionRow[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([]);

  const [activeTab, setActiveTab] = useState<ActiveTab>("credits");
  const [moneySubTab, setMoneySubTab] = useState<MoneySubTab>("withdraw");
  const [historyView, setHistoryView] = useState<HistoryView>("commissions");
  const [showUpgradeInput, setShowUpgradeInput] = useState(false);
  const [showRules, setShowRules] = useState(false);

  const [origin, setOrigin] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Registration form
  const [fullName, setFullName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [country, setCountry] = useState("Sri Lanka");
  const [promotionChannel, setPromotionChannel] =
    useState<PromotionChannel>("youtube");
  const [channelUrl, setChannelUrl] = useState("");
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [registering, setRegistering] = useState(false);

  // Admin promo code
  const [promoCodeInput, setPromoCodeInput] = useState("");
  const [redeemingPromo, setRedeemingPromo] = useState(false);

  // Payout method
  const [payoutMethod, setPayoutMethod] =
    useState<AffiliatePayoutMethod>("sri_lanka_bank");
  const [paypalTarget, setPaypalTarget] = useState("");
  const [accountHolderName, setAccountHolderName] = useState("");
  const [bankName, setBankName] = useState<string>(SRI_LANKA_BANKS[0]);
  const [branchName, setBranchName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [savingPayout, setSavingPayout] = useState(false);

  // Withdrawal
  const [withdrawDollars, setWithdrawDollars] = useState("10.00");
  const [requestingWithdraw, setRequestingWithdraw] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
    }
  }, []);

  const loadAffiliate = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/affiliate/me", { cache: "no-store" });
      if (res.status === 401) {
        setAccount(null);
        setStats(null);
        setIsAdmin(false);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Could not load affiliate data.");
      }
      setMigrationReady(data.migrationReady !== false);
      setIsAdmin(Boolean(data.isAdmin));
      setAccount(data.account ?? null);
      setStats(data.stats ?? null);
      setReferrals(
        Array.isArray(data.recentReferrals) ? data.recentReferrals : []
      );
      setCommissions(
        Array.isArray(data.recentCommissions) ? data.recentCommissions : []
      );
      setWithdrawals(Array.isArray(data.withdrawals) ? data.withdrawals : []);
      if (data.userFullName) {
        setFullName((prev) => prev || data.userFullName);
      }
      if (data.account?.payoutMethod) {
        setPayoutMethod(data.account.payoutMethod);
      } else if (data.account?.country && data.account.country !== "Sri Lanka") {
        setPayoutMethod("paypal");
      }
      if (data.stats?.availableCents >= MIN_WITHDRAWAL_CENTS) {
        setWithdrawDollars((data.stats.availableCents / 100).toFixed(2));
      }
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Could not load affiliate data."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAffiliate();
  }, [loadAffiliate, authenticated]);

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    setBannerSuccess(null);
    setRegistering(true);
    try {
      const res = await fetch("/api/affiliate/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName,
          phoneNumber,
          country,
          promotionChannel,
          channelUrl: channelUrl.trim() || undefined,
          agreedToTerms,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Could not create affiliate account.");
      }
      setBannerSuccess("Your affiliate account is active. Share your link below!");
      await loadAffiliate();
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Registration failed."
      );
    } finally {
      setRegistering(false);
    }
  };

  const handleRedeemPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    setBannerSuccess(null);
    setRedeemingPromo(true);
    try {
      const res = await fetch("/api/affiliate/unlock-promo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: promoCodeInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Invalid promo code.");
      }
      setPromoCodeInput("");
      setShowUpgradeInput(false);
      setBannerSuccess(
        data.message ?? "30% lifetime Cash Affiliate unlocked!"
      );
      setActiveTab("money");
      await loadAffiliate();
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Could not apply promo code."
      );
    } finally {
      setRedeemingPromo(false);
    }
  };

  const handleSavePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    setBannerSuccess(null);
    setSavingPayout(true);
    try {
      const payload =
        payoutMethod === "paypal"
          ? { method: "paypal" as const, paypalTarget: paypalTarget.trim() }
          : {
              method: "sri_lanka_bank" as const,
              accountHolderName: accountHolderName.trim(),
              bankName,
              branchName: branchName.trim(),
              accountNumber: accountNumber.trim(),
            };
      const res = await fetch("/api/affiliate/payout-method", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Could not save payout method.");
      }
      setBannerSuccess("Payout method saved.");
      setPaypalTarget("");
      setAccountNumber("");
      setMoneySubTab("withdraw");
      await loadAffiliate();
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Failed to save payout details."
      );
    } finally {
      setSavingPayout(false);
    }
  };

  const handleRequestWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    setBannerSuccess(null);
    const parsedDollars = Number.parseFloat(withdrawDollars);
    if (!Number.isFinite(parsedDollars) || parsedDollars <= 0) {
      setBannerError("Enter a valid dollar amount.");
      return;
    }
    const amountCents = Math.round(parsedDollars * 100);
    setRequestingWithdraw(true);
    try {
      const res = await fetch("/api/affiliate/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Withdrawal request failed.");
      }
      setBannerSuccess(
        data.message ?? "Withdrawal requested! We will process it shortly."
      );
      await loadAffiliate();
      await refreshBalance();
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Could not submit withdrawal."
      );
    } finally {
      setRequestingWithdraw(false);
    }
  };

  const baseUrl = origin || "https://earnybee.com";
  const creditsLink = account ? `${baseUrl}/?ref=${account.creditsCode}` : "";
  const moneyLink =
    account && account.moneyCode ? `${baseUrl}/?ref=${account.moneyCode}` : "";

  const creditReferrals = useMemo(
    () => referrals.filter((r) => r.linkType === "credits"),
    [referrals]
  );

  const unlockPercent = stats
    ? Math.min(
        100,
        Math.round(
          (stats.unlockProgress / Math.max(1, stats.unlockTarget)) * 100
        )
      )
    : 0;

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="h-20 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0B0D16]" />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="h-36 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0B0D16]" />
          <div className="h-36 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0B0D16]" />
        </div>
        <div className="h-56 animate-pulse rounded-2xl border border-white/[0.06] bg-[#0B0D16]" />
      </div>
    );
  }

  return (
    <PageTransition>
      <div className="mx-auto max-w-4xl space-y-6 pb-8">
        {/* Clean Top Brand Header */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="relative h-12 w-12 shrink-0 sm:h-14 sm:w-14">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-1 rounded-full bg-violet-500/35 blur-md"
              />
              <Image
                src="/brand/coin-logo.png"
                alt="EarnyBee Affiliate Coin"
                width={56}
                height={56}
                priority
                className="relative h-full w-full object-contain drop-shadow-[0_6px_16px_rgba(124,58,237,0.5)]"
              />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
                EarnyBee Affiliate
              </h1>
              <p className="text-xs text-zinc-400 sm:text-sm">
                Invite friends. Earn free credits or lifetime cash.
              </p>
            </div>
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() =>
                setActiveTab((t) => (t === "admin" ? "credits" : "admin"))
              }
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                activeTab === "admin"
                  ? "border-violet-400/60 bg-violet-600 text-white shadow-[0_0_24px_-6px_rgba(124,58,237,0.8)]"
                  : "border-white/12 bg-white/[0.04] text-zinc-200 hover:border-violet-400/40 hover:bg-violet-500/10"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              {activeTab === "admin" ? "Back to Affiliate" : "Admin Panel"}
            </button>
          )}
        </header>

        {/* Alerts */}
        {!migrationReady && (
          <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            Run{" "}
            <code className="rounded bg-black/40 px-1.5 py-0.5">
              20261214000002_add_affiliate_program.sql
            </code>{" "}
            in Supabase SQL Editor to activate live affiliate tracking.
          </div>
        )}

        {bannerError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 sm:text-sm">
            <span>{bannerError}</span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="shrink-0 text-xs text-rose-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {bannerSuccess && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200 sm:text-sm">
            <span>{bannerSuccess}</span>
            <button
              type="button"
              onClick={() => setBannerSuccess(null)}
              className="shrink-0 text-xs text-emerald-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* =============================================================== */}
        {/* VIEW 0: ADMIN PANEL (binukadin2009@gmail.com ONLY)              */}
        {/* =============================================================== */}
        {isAdmin && activeTab === "admin" ? (
          <AffiliateAdminPanel />
        ) : !authenticated ? (
          /* ============================================================= */
          /* VIEW 1: LOGGED OUT — INSTANT 3-SECOND EXPLAINER               */
          /* ============================================================= */
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              {/* Track 1 Card */}
              <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5 sm:p-6">
                <div className="flex items-center justify-between">
                  <Image
                    src="/brand/coin-logo.png"
                    alt="Earn Credits"
                    width={40}
                    height={40}
                    className="h-10 w-10 object-contain"
                  />
                  <span className="rounded-full border border-violet-400/30 bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-medium text-violet-200">
                    Open right away
                  </span>
                </div>
                <p className="mt-4 text-xs font-medium uppercase tracking-wider text-zinc-400">
                  1 · Affiliate for Credits
                </p>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-display text-3xl font-bold text-white">
                    +{CREDITS_PER_QUALIFIED_REFERRAL}
                  </span>
                  <span className="text-sm text-zinc-400">
                    free credits / friend
                  </span>
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                  Share your Credits link. Earn {CREDITS_PER_QUALIFIED_REFERRAL}{" "}
                  credits every time a friend signs up and creates their first
                  project.
                </p>
                <div className="mt-4 border-t border-white/[0.07] pt-3.5 text-xs text-zinc-400">
                  Reach{" "}
                  <span className="font-semibold text-white">
                    {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} friends
                  </span>{" "}
                  to auto-unlock Cash at {CREDIT_UNLOCK_COMMISSION_RATE}%.
                </div>
              </div>

              {/* Track 2 Card */}
              <div className="rounded-2xl border border-violet-500/30 bg-gradient-to-b from-violet-950/35 to-[#0B0D16]/95 p-5 sm:p-6">
                <div className="flex items-center justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-violet-400/35 bg-violet-500/15 text-violet-200">
                    <Wallet className="h-5 w-5" />
                  </div>
                  <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-200">
                    Lifetime cash
                  </span>
                </div>
                <p className="mt-4 text-xs font-medium uppercase tracking-wider text-zinc-400">
                  2 · Affiliate for Money
                </p>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-display text-3xl font-bold text-white">
                    {CREDIT_UNLOCK_COMMISSION_RATE}% – {ADMIN_PROMO_COMMISSION_RATE}%
                  </span>
                  <span className="text-sm text-zinc-400">forever</span>
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
                  Unlock with {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} friends (
                  {CREDIT_UNLOCK_COMMISSION_RATE}%) or an Admin promo code (
                  {ADMIN_PROMO_COMMISSION_RATE}%). Earn on every pack they buy.
                </p>
                <div className="mt-4 border-t border-white/[0.07] pt-3.5 text-xs text-zinc-400">
                  Withdraw from{" "}
                  <span className="font-semibold text-white">
                    {fmtUsd(MIN_WITHDRAWAL_CENTS)}
                  </span>{" "}
                  via Sri Lanka Bank (no fees) or PayPal.
                </div>
              </div>
            </div>

            {/* Clean 3-Step Strip */}
            <div className="grid gap-3 rounded-2xl border border-white/[0.08] bg-[#0B0D16]/80 p-4 sm:grid-cols-3 sm:p-5">
              {[
                {
                  n: "1",
                  title: "Create profile",
                  desc: "Takes 30 seconds",
                },
                {
                  n: "2",
                  title: "Share your link",
                  desc: "Separate links for Credits & Cash",
                },
                {
                  n: "3",
                  title: "Get paid",
                  desc: "Auto credits or $10+ withdrawals",
                },
              ].map((step) => (
                <div key={step.n} className="flex items-center gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-500/20 font-mono text-xs font-bold text-violet-200 ring-1 ring-violet-400/35">
                    {step.n}
                  </span>
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {step.title}
                    </div>
                    <div className="text-xs text-zinc-400">{step.desc}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Sign-in CTA */}
            <div className="flex flex-col items-center justify-between gap-4 rounded-2xl border border-violet-500/30 bg-[#0B0D16]/90 p-5 text-center sm:flex-row sm:p-6 sm:text-left">
              <div>
                <h2 className="font-display text-lg font-bold text-white">
                  Ready to start earning?
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400 sm:text-sm">
                  Sign in to generate your EarnyBee affiliate link in seconds.
                </p>
              </div>
              <Link
                href="/auth?mode=signup&next=/affiliate"
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-[0_8px_24px_-6px_rgba(124,58,237,0.75)] transition hover:bg-violet-500 sm:w-auto"
              >
                <Sparkles className="h-4 w-4" />
                Sign In to Start
              </Link>
            </div>
          </div>
        ) : !account ? (
          /* ============================================================= */
          /* VIEW 2: CLEAN ONBOARDING FORM                                 */
          /* ============================================================= */
          <div className="space-y-5">
            {/* Compact 2-Track Preview Strip */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#0B0D16]/85 p-3.5 sm:p-4">
                <Image
                  src="/brand/coin-logo.png"
                  alt="Credits"
                  width={36}
                  height={36}
                  className="h-8 w-8 shrink-0 object-contain sm:h-9 sm:w-9"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white sm:text-sm">
                    +{CREDITS_PER_QUALIFIED_REFERRAL} Credits
                  </div>
                  <div className="truncate text-[11px] text-zinc-400">
                    Per qualified friend
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#0B0D16]/85 p-3.5 sm:p-4">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-violet-500/15 text-violet-300 ring-1 ring-violet-400/30 sm:h-9 sm:w-9">
                  <Wallet className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white sm:text-sm">
                    {CREDIT_UNLOCK_COMMISSION_RATE}%–{ADMIN_PROMO_COMMISSION_RATE}% Cash
                  </div>
                  <div className="truncate text-[11px] text-zinc-400">
                    25 friends or Admin code
                  </div>
                </div>
              </div>
            </div>

            {/* Clean Single-Column Registration Card */}
            <form
              onSubmit={handleRegister}
              className="space-y-4 rounded-2xl border border-white/[0.09] bg-[#0B0D16]/90 p-5 sm:p-7"
            >
              <div>
                <h2 className="font-display text-lg font-bold text-white sm:text-xl">
                  Set up your Affiliate Profile
                </h2>
                <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
                  Fill in your contact details to activate your referral link
                  and payout account.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Full Name <span className="text-violet-400">*</span>
                  </label>
                  <Input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your full name"
                    className="min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Phone / WhatsApp <span className="text-violet-400">*</span>
                  </label>
                  <Input
                    type="tel"
                    required
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    placeholder="+94 77 123 4567"
                    className="min-h-[44px]"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Country <span className="text-violet-400">*</span>
                  </label>
                  <select
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-white/12 bg-[#101320] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-violet-400"
                  >
                    {COUNTRY_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Where do you share? <span className="text-violet-400">*</span>
                  </label>
                  <select
                    value={promotionChannel}
                    onChange={(e) =>
                      setPromotionChannel(e.target.value as PromotionChannel)
                    }
                    className="min-h-[44px] w-full rounded-xl border border-white/12 bg-[#101320] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-violet-400"
                  >
                    {PROMOTION_CHANNELS.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Channel or Profile Link{" "}
                  <span className="text-zinc-500">(optional)</span>
                </label>
                <Input
                  type="url"
                  value={channelUrl}
                  onChange={(e) => setChannelUrl(e.target.value)}
                  placeholder="https://youtube.com/@yourchannel"
                  className="min-h-[44px]"
                />
              </div>

              <div className="pt-1">
                <StudioCheckbox
                  checked={agreedToTerms}
                  onChange={setAgreedToTerms}
                  required
                  label={
                    <span className="text-xs leading-relaxed text-zinc-300">
                      I agree to real-user referrals only (no self-signups or
                      fake accounts) and understand Credits and Cash links are
                      tracked separately.
                    </span>
                  }
                />
              </div>

              <Button
                type="submit"
                disabled={registering}
                className="min-h-[46px] w-full rounded-xl bg-violet-600 text-sm font-semibold text-white shadow-[0_8px_24px_-6px_rgba(124,58,237,0.75)] hover:bg-violet-500"
              >
                {registering
                  ? "Creating account..."
                  : "Activate Affiliate Account"}
              </Button>
            </form>
          </div>
        ) : (
          /* ============================================================= */
          /* VIEW 3: CLEAN, INSTANT-SCAN AFFILIATE DASHBOARD               */
          /* ============================================================= */
          <div className="space-y-5">
            {account.status === "suspended" && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 sm:text-sm">
                Your affiliate account is currently paused. Please contact
                support for review.
              </div>
            )}

            {/* TWO VISUAL TRACK SELECTOR CARDS */}
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              {/* Credits Track Card */}
              <button
                type="button"
                onClick={() => setActiveTab("credits")}
                className={`group relative rounded-2xl border p-4 text-left transition sm:p-5 ${
                  activeTab === "credits"
                    ? "border-violet-400/75 bg-violet-500/[0.11] shadow-[0_0_32px_-12px_rgba(139,92,246,0.65)]"
                    : "border-white/[0.08] bg-[#0B0D16]/85 hover:border-white/20"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <Image
                    src="/brand/coin-logo.png"
                    alt="Earn Credits"
                    width={36}
                    height={36}
                    className="h-8 w-8 object-contain sm:h-9 sm:w-9"
                  />
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold sm:text-[11px] ${
                      activeTab === "credits"
                        ? "bg-violet-500/25 text-violet-100"
                        : "bg-white/[0.06] text-zinc-400"
                    }`}
                  >
                    +100 cr
                  </span>
                </div>
                <div className="mt-3 text-xs font-medium text-zinc-400 sm:text-sm">
                  Earn Credits
                </div>
                <div className="mt-0.5 font-display text-lg font-bold text-white sm:text-2xl">
                  +{stats?.creditsEarned ?? 0}{" "}
                  <span className="text-xs font-normal text-zinc-400 sm:text-sm">
                    cr
                  </span>
                </div>
                <div className="mt-1.5 truncate text-[11px] text-zinc-400">
                  {account.moneyUnlocked
                    ? "Cash unlocked"
                    : `${stats?.unlockProgress ?? 0} / ${stats?.unlockTarget ?? REQUIRED_CREDIT_REFERRALS_FOR_MONEY} to unlock Cash`}
                </div>
              </button>

              {/* Cash Track Card */}
              <button
                type="button"
                onClick={() => setActiveTab("money")}
                className={`group relative overflow-hidden rounded-2xl border p-4 text-left transition sm:p-5 ${
                  activeTab === "money"
                    ? "border-violet-400/75 bg-[#0B0D16]/90 shadow-[0_0_32px_-12px_rgba(139,92,246,0.65)]"
                    : "border-white/[0.08] bg-[#0B0D16]/85 hover:border-white/20"
                }`}
              >
                {/* Animated Gradient Liquid Fill (0 → 25 limit) */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 overflow-hidden"
                >
                  <div
                    className="absolute inset-x-0 top-0 h-[120%] transition-transform duration-700 ease-out"
                    style={{
                      transform: account.moneyUnlocked
                        ? "translateY(-14%)"
                        : `translateY(${
                            84 -
                            Math.min(
                              1,
                              (stats?.unlockProgress ?? 0) /
                                Math.max(
                                  1,
                                  stats?.unlockTarget ??
                                    REQUIRED_CREDIT_REFERRALS_FOR_MONEY
                                )
                            ) *
                              96
                          }%)`,
                    }}
                  >
                    {/* Back liquid layer (seamless wave + body, slower reverse motion) */}
                    <svg
                      viewBox="0 0 1200 220"
                      preserveAspectRatio="none"
                      className="animate-liquid-wave-reverse absolute inset-y-0 left-0 h-full w-[200%]"
                    >
                      <defs>
                        <linearGradient
                          id="cashLiquidBackGrad"
                          x1="0%"
                          y1="0%"
                          x2="0%"
                          y2="100%"
                        >
                          <stop
                            offset="0%"
                            stopColor={account.moneyUnlocked ? "#34d399" : "#c084fc"}
                            stopOpacity={account.moneyUnlocked ? "0.24" : "0.34"}
                          />
                          <stop
                            offset="55%"
                            stopColor="#7c3aed"
                            stopOpacity={account.moneyUnlocked ? "0.22" : "0.32"}
                          />
                          <stop
                            offset="100%"
                            stopColor="#10b981"
                            stopOpacity={account.moneyUnlocked ? "0.26" : "0.26"}
                          />
                        </linearGradient>
                      </defs>
                      <path
                        d="M0,18 Q150,2 300,18 T600,18 T900,18 T1200,18 L1200,220 L0,220 Z"
                        fill="url(#cashLiquidBackGrad)"
                      />
                    </svg>

                    {/* Front liquid layer (seamless wave + body + glowing meniscus crest) */}
                    <svg
                      viewBox="0 0 1200 220"
                      preserveAspectRatio="none"
                      className="animate-liquid-wave absolute inset-y-0 left-0 h-full w-[200%]"
                    >
                      <defs>
                        <linearGradient
                          id="cashLiquidFrontGrad"
                          x1="0%"
                          y1="0%"
                          x2="0%"
                          y2="100%"
                        >
                          <stop
                            offset="0%"
                            stopColor={account.moneyUnlocked ? "#34d399" : "#e879f9"}
                            stopOpacity={account.moneyUnlocked ? "0.26" : "0.46"}
                          />
                          <stop
                            offset="48%"
                            stopColor="#8b5cf6"
                            stopOpacity={account.moneyUnlocked ? "0.24" : "0.46"}
                          />
                          <stop
                            offset="100%"
                            stopColor="#10b981"
                            stopOpacity={account.moneyUnlocked ? "0.28" : "0.38"}
                          />
                        </linearGradient>
                      </defs>
                      <path
                        d="M0,22 Q150,36 300,22 T600,22 T900,22 T1200,22 L1200,220 L0,220 Z"
                        fill="url(#cashLiquidFrontGrad)"
                      />
                      {!account.moneyUnlocked && (
                        <path
                          d="M0,22 Q150,36 300,22 T600,22 T900,22 T1200,22"
                          fill="none"
                          stroke="rgba(245, 208, 254, 0.58)"
                          strokeWidth="2"
                        />
                      )}
                    </svg>
                  </div>
                </div>

                {/* Card Foreground Content */}
                <div className="relative z-10">
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className={`flex h-8 w-8 items-center justify-center rounded-full sm:h-9 sm:w-9 ${
                        account.moneyUnlocked
                          ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/35"
                          : "bg-white/[0.08] text-zinc-200 ring-1 ring-white/15 backdrop-blur-xs"
                      }`}
                    >
                      {account.moneyUnlocked ? (
                        <Wallet className="h-4 w-4" />
                      ) : (
                        <Lock className="h-4 w-4" />
                      )}
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold backdrop-blur-xs sm:text-[11px] ${
                        account.moneyUnlocked
                          ? "bg-emerald-500/20 text-emerald-200"
                          : "bg-black/35 text-zinc-200 ring-1 ring-white/10"
                      }`}
                    >
                      {account.moneyUnlocked
                        ? `${account.commissionRate}%`
                        : `${stats?.unlockProgress ?? 0}/${stats?.unlockTarget ?? REQUIRED_CREDIT_REFERRALS_FOR_MONEY}`}
                    </span>
                  </div>
                  <div className="mt-3 text-xs font-medium text-zinc-300 sm:text-sm">
                    Earn Cash
                  </div>
                  <div className="mt-0.5 font-display text-lg font-bold text-white sm:text-2xl">
                    {account.moneyUnlocked
                      ? fmtUsd(stats?.availableCents ?? 0)
                      : `${CREDIT_UNLOCK_COMMISSION_RATE}%–${ADMIN_PROMO_COMMISSION_RATE}%`}
                  </div>
                  <div className="mt-1.5 truncate text-[11px] text-zinc-200/85">
                    {account.moneyUnlocked
                      ? "Available to withdraw"
                      : "Tap to unlock cash"}
                  </div>
                </div>
              </button>
            </div>

            {/* =========================================================== */}
            {/* TAB 1: EARN CREDITS                                         */}
            {/* =========================================================== */}
            {activeTab === "credits" && stats && (
              <div className="space-y-5">
                {/* Credits Link Card */}
                <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-base font-bold text-white sm:text-lg">
                      Your Credits Link
                    </h2>
                    <span className="text-xs font-medium text-violet-300">
                      +{CREDITS_PER_QUALIFIED_REFERRAL} credits / qualified friend
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
                    Share this link. You get {CREDITS_PER_QUALIFIED_REFERRAL}{" "}
                    free credits once your friend verifies their email and
                    creates 1 project.
                  </p>

                  <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                    <input
                      type="text"
                      readOnly
                      value={creditsLink}
                      aria-label="Your Credits referral link"
                      className="min-h-[44px] min-w-0 flex-1 truncate rounded-xl border border-white/12 bg-black/50 px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopy("credits-link", creditsLink)}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white shadow-[0_8px_20px_-6px_rgba(124,58,237,0.7)] transition hover:bg-violet-500 sm:text-sm"
                    >
                      {copiedKey === "credits-link" ? (
                        <>
                          <Check className="h-4 w-4" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" />
                          Copy Link
                        </>
                      )}
                    </button>
                  </div>

                  {/* Cash Unlock Progress */}
                  <div className="mt-5 rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-zinc-200">
                        {account.moneyUnlocked
                          ? `Cash Track Unlocked (${account.commissionRate}% lifetime)`
                          : `Progress to Unlock Cash (${CREDIT_UNLOCK_COMMISSION_RATE}%)`}
                      </span>
                      <span className="font-mono font-semibold text-violet-300">
                        {stats.unlockProgress} / {stats.unlockTarget}
                      </span>
                    </div>
                    <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-400 transition-all duration-500"
                        style={{
                          width: `${account.moneyUnlocked ? 100 : unlockPercent}%`,
                        }}
                      />
                    </div>
                    {!account.moneyUnlocked && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                        <span>
                          {Math.max(0, stats.unlockTarget - stats.unlockProgress)}{" "}
                          more friends needed
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTab("money")}
                          className="inline-flex items-center gap-1 font-medium text-violet-300 hover:text-violet-200"
                        >
                          Have a 30% promo code?
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                </section>

                {/* Clean 2x2 / 4-Col Metrics */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
                  <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                    <div className="text-xs text-zinc-400">Clicks</div>
                    <div className="mt-1.5 font-mono text-2xl font-bold text-white">
                      {stats.creditsClicks}
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-500">
                      {stats.creditsUniqueVisitors} unique
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                    <div className="text-xs text-zinc-400">Signups</div>
                    <div className="mt-1.5 font-mono text-2xl font-bold text-white">
                      {stats.creditsTotalSignups}
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-500">
                      {stats.creditsConversionRate}% conv.
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                    <div className="text-xs text-zinc-400">Qualified</div>
                    <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-300">
                      {stats.creditsQualifiedSignups}
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-500">
                      {stats.creditsPendingSignups} pending
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                    <div className="text-xs text-zinc-400">Earned</div>
                    <div className="mt-1.5 font-mono text-2xl font-bold text-violet-300">
                      +{stats.creditsEarned}
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-500">
                      Free credits
                    </div>
                  </div>
                </div>

                {/* Recent Activity (Mobile-Friendly List) */}
                <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-bold text-white">
                      Recent Invites
                    </h3>
                    <span className="text-[11px] text-zinc-500">
                      Credits link only
                    </span>
                  </div>

                  {creditReferrals.length === 0 ? (
                    <p className="py-8 text-center text-xs text-zinc-500">
                      No signups yet. Share your link above to start earning
                      credits.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-white/[0.06]">
                      {creditReferrals.map((r) => (
                        <div
                          key={r.id}
                          className="flex items-center justify-between gap-3 py-3"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  r.status === "qualified"
                                    ? "bg-emerald-400"
                                    : r.status === "flagged_abuse"
                                      ? "bg-rose-400"
                                      : "bg-amber-400"
                                }`}
                              />
                              <span className="text-xs font-medium text-white sm:text-sm">
                                {r.status === "qualified"
                                  ? "Qualified friend"
                                  : r.status === "flagged_abuse"
                                    ? "Blocked"
                                    : "Waiting for 1st project"}
                              </span>
                            </div>
                            <div className="mt-0.5 truncate pl-4 text-[11px] text-zinc-500">
                              {fmtShortDate(r.createdAt)}
                              {r.abuseReason ? ` · ${r.abuseReason}` : ""}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 font-mono text-xs font-semibold sm:text-sm ${
                              r.creditsAwarded > 0
                                ? "text-violet-300"
                                : "text-zinc-500"
                            }`}
                          >
                            {r.creditsAwarded > 0
                              ? `+${r.creditsAwarded} cr`
                              : "—"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* =========================================================== */}
            {/* TAB 2: EARN CASH                                            */}
            {/* =========================================================== */}
            {activeTab === "money" && stats && (
              <div className="space-y-5">
                {!account.moneyUnlocked ? (
                  /* LOCKED STATE: 2 CLEAN UNLOCK OPTIONS */
                  <div className="space-y-4">
                    <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5 sm:p-6">
                      <h2 className="font-display text-base font-bold text-white sm:text-lg">
                        Unlock Affiliate for Money
                      </h2>
                      <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
                        Choose either option to unlock your dedicated cash link
                        and withdrawals from {fmtUsd(MIN_WITHDRAWAL_CENTS)}.
                      </p>

                      <div className="mt-5 grid gap-4 sm:grid-cols-2">
                        {/* Option 1: 25 Referrals */}
                        <div className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 sm:p-5">
                          <div>
                            <span className="rounded-full bg-white/[0.07] px-2.5 py-0.5 text-[11px] font-medium text-zinc-200">
                              25% Lifetime
                            </span>
                            <h3 className="mt-3 font-display text-base font-bold text-white">
                              Invite {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} Friends
                            </h3>
                            <p className="mt-1 text-xs text-zinc-400">
                              Share your Credits link. Unlocks automatically at{" "}
                              {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} qualified
                              users.
                            </p>
                            <div className="mt-4">
                              <div className="flex justify-between text-xs">
                                <span className="text-zinc-400">Progress</span>
                                <span className="font-mono font-semibold text-violet-300">
                                  {stats.unlockProgress} / {stats.unlockTarget}
                                </span>
                              </div>
                              <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
                                <div
                                  className="h-full rounded-full bg-violet-500 transition-all"
                                  style={{ width: `${unlockPercent}%` }}
                                />
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => setActiveTab("credits")}
                            className="mt-5 inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/10"
                          >
                            Go to Credits Link
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {/* Option 2: Admin Promo Code */}
                        <form
                          onSubmit={handleRedeemPromo}
                          className="flex flex-col justify-between rounded-xl border border-violet-500/40 bg-violet-500/[0.07] p-4 sm:p-5"
                        >
                          <div>
                            <span className="rounded-full bg-violet-500/25 px-2.5 py-0.5 text-[11px] font-semibold text-violet-100">
                              30% VIP Lifetime
                            </span>
                            <h3 className="mt-3 font-display text-base font-bold text-white">
                              Have an Admin Code?
                            </h3>
                            <p className="mt-1 text-xs text-zinc-300">
                              Enter your invite code to unlock{" "}
                              {ADMIN_PROMO_COMMISSION_RATE}% lifetime cash
                              immediately.
                            </p>

                            <div className="mt-4">
                              <Input
                                type="text"
                                required
                                value={promoCodeInput}
                                onChange={(e) =>
                                  setPromoCodeInput(
                                    e.target.value.toUpperCase()
                                  )
                                }
                                placeholder="BEE30-XXXXXX"
                                className="min-h-[42px] font-mono text-sm uppercase"
                              />
                            </div>
                          </div>

                          <Button
                            type="submit"
                            disabled={redeemingPromo || !promoCodeInput.trim()}
                            className="mt-5 min-h-[42px] w-full rounded-xl bg-violet-600 text-xs font-semibold text-white hover:bg-violet-500"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            {redeemingPromo
                              ? "Checking code..."
                              : "Unlock 30% Cash"}
                          </Button>
                        </form>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* UNLOCKED CASH DASHBOARD */
                  <>
                    {/* Money Link Card */}
                    <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5 sm:p-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-display text-base font-bold text-white sm:text-lg">
                          Your Money Link
                        </h2>
                        <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-200">
                          {account.commissionRate}% Lifetime
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
                        Earn {account.commissionRate}% cash on every credit pack
                        purchased by users who join with this link.
                      </p>

                      <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                        <input
                          type="text"
                          readOnly
                          value={moneyLink}
                          aria-label="Your Money referral link"
                          className="min-h-[44px] min-w-0 flex-1 truncate rounded-xl border border-white/12 bg-black/50 px-3.5 py-2.5 font-mono text-xs text-zinc-100 outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void handleCopy("money-link", moneyLink)}
                          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white shadow-[0_8px_20px_-6px_rgba(124,58,237,0.7)] transition hover:bg-violet-500 sm:text-sm"
                        >
                          {copiedKey === "money-link" ? (
                            <>
                              <Check className="h-4 w-4" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-4 w-4" />
                              Copy Link
                            </>
                          )}
                        </button>
                      </div>

                      {/* Optional 25% -> 30% Upgrade Toggle */}
                      {account.commissionRate < ADMIN_PROMO_COMMISSION_RATE && (
                        <div className="mt-4 border-t border-white/[0.06] pt-3.5">
                          {!showUpgradeInput ? (
                            <button
                              type="button"
                              onClick={() => setShowUpgradeInput(true)}
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-300 hover:text-violet-200"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              Have an Admin code to upgrade from 25% to 30%?
                            </button>
                          ) : (
                            <form
                              onSubmit={handleRedeemPromo}
                              className="flex flex-col gap-2 sm:flex-row"
                            >
                              <Input
                                type="text"
                                value={promoCodeInput}
                                onChange={(e) =>
                                  setPromoCodeInput(
                                    e.target.value.toUpperCase()
                                  )
                                }
                                placeholder="Enter 30% promo code"
                                className="min-h-[40px] flex-1 font-mono text-xs uppercase"
                              />
                              <div className="flex gap-2">
                                <Button
                                  type="submit"
                                  disabled={
                                    redeemingPromo || !promoCodeInput.trim()
                                  }
                                  className="min-h-[40px] flex-1 rounded-xl bg-violet-600 px-4 text-xs font-semibold text-white hover:bg-violet-500 sm:flex-none"
                                >
                                  Upgrade
                                </Button>
                                <button
                                  type="button"
                                  onClick={() => setShowUpgradeInput(false)}
                                  className="rounded-xl border border-white/10 px-3 text-xs text-zinc-400 hover:text-white"
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      )}
                    </section>

                    {/* Clean 2x2 / 4-Col Balance & Analytics Grid */}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
                      <div className="rounded-2xl border border-violet-500/35 bg-violet-500/[0.09] p-4">
                        <div className="text-xs text-violet-200">Available</div>
                        <div className="mt-1.5 font-mono text-2xl font-bold text-white">
                          {fmtUsd(stats.availableCents)}
                        </div>
                        <div className="mt-1 text-[11px] text-violet-200/75">
                          Min {fmtUsd(stats.minWithdrawalCents)}
                        </div>
                      </div>

                      <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                        <div className="text-xs text-zinc-400">
                          Pending ({COMMISSION_HOLD_DAYS}d)
                        </div>
                        <div className="mt-1.5 font-mono text-2xl font-bold text-amber-300">
                          {fmtUsd(stats.pendingCents)}
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-500">
                          Sales {fmtUsd(stats.totalSalesCents)}
                        </div>
                      </div>

                      <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                        <div className="text-xs text-zinc-400">Paid Out</div>
                        <div className="mt-1.5 font-mono text-2xl font-bold text-white">
                          {fmtUsd(stats.withdrawnCents)}
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-500">
                          Total {fmtUsd(stats.totalEarnedCents)}
                        </div>
                      </div>

                      <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-4">
                        <div className="text-xs text-zinc-400">
                          Clicks / Buyers
                        </div>
                        <div className="mt-1.5 font-mono text-2xl font-bold text-white">
                          {stats.moneyClicks}
                          <span className="text-sm font-normal text-zinc-400">
                            {" "}
                            / {stats.moneyPayingBuyers}
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-500">
                          {stats.moneyTotalSignups} signups
                        </div>
                      </div>
                    </div>

                    {/* Clean Sub-Tabbed Workspace: Withdraw | Payout Method | History */}
                    <section className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5 sm:p-6">
                      {/* 3-Tab Pill Switcher */}
                      <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.07] bg-black/40 p-1">
                        {(
                          [
                            { id: "withdraw", label: "Withdraw" },
                            { id: "payout", label: "Payout Method" },
                            { id: "history", label: "History" },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setMoneySubTab(tab.id)}
                            className={`min-h-[38px] rounded-lg px-2 py-2 text-xs font-semibold transition sm:text-sm ${
                              moneySubTab === tab.id
                                ? "bg-violet-600 text-white shadow-sm"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>

                      {/* SUB-TAB 1: WITHDRAW */}
                      {moneySubTab === "withdraw" && (
                        <form
                          onSubmit={handleRequestWithdrawal}
                          className="mt-5 space-y-4"
                        >
                          {/* Payout destination summary */}
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-4 py-3 text-xs">
                            <div className="min-w-0">
                              <span className="text-zinc-400">Send to: </span>
                              {account.payoutLabel ? (
                                <strong className="font-mono text-white">
                                  {account.payoutLabel}
                                </strong>
                              ) : (
                                <span className="text-amber-300">
                                  No payout method saved yet
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => setMoneySubTab("payout")}
                              className="shrink-0 font-semibold text-violet-300 hover:text-violet-200"
                            >
                              {account.payoutLabel ? "Change" : "Add method →"}
                            </button>
                          </div>

                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-xs">
                              <label className="font-medium text-zinc-300">
                                Withdrawal Amount (USD)
                              </label>
                              {stats.availableCents >= MIN_WITHDRAWAL_CENTS && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setWithdrawDollars(
                                      (stats.availableCents / 100).toFixed(2)
                                    )
                                  }
                                  className="font-mono text-violet-300 hover:underline"
                                >
                                  Max ({fmtUsd(stats.availableCents)})
                                </button>
                              )}
                            </div>
                            <Input
                              type="number"
                              step="0.01"
                              min="10"
                              value={withdrawDollars}
                              onChange={(e) => setWithdrawDollars(e.target.value)}
                              className="min-h-[44px] font-mono text-base"
                            />
                            <p className="mt-1.5 text-[11px] text-zinc-500">
                              Minimum {fmtUsd(MIN_WITHDRAWAL_CENTS)} · Zero
                              transfer fees for Sri Lanka banks
                              {stats.pendingWithdrawalCents > 0
                                ? ` · ${fmtUsd(stats.pendingWithdrawalCents)} currently pending`
                                : ""}
                            </p>
                          </div>

                          <Button
                            type="submit"
                            disabled={!stats.canWithdraw || requestingWithdraw}
                            className="min-h-[46px] w-full rounded-xl bg-violet-600 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                          >
                            <Wallet className="h-4 w-4" />
                            {requestingWithdraw
                              ? "Submitting..."
                              : `Withdraw ${
                                  Number.isFinite(
                                    Number.parseFloat(withdrawDollars)
                                  )
                                    ? `$${Number.parseFloat(withdrawDollars).toFixed(2)}`
                                    : "$10.00"
                                }`}
                          </Button>

                          {!account.payoutMethod && (
                            <p className="text-center text-xs text-amber-300">
                              Add your Sri Lanka Bank or PayPal details first.
                            </p>
                          )}
                          {account.payoutMethod &&
                            stats.availableCents < MIN_WITHDRAWAL_CENTS && (
                              <p className="text-center text-xs text-zinc-400">
                                You need{" "}
                                {fmtUsd(
                                  MIN_WITHDRAWAL_CENTS - stats.availableCents
                                )}{" "}
                                more in available balance to withdraw.
                              </p>
                            )}
                        </form>
                      )}

                      {/* SUB-TAB 2: PAYOUT METHOD */}
                      {moneySubTab === "payout" && (
                        <form
                          onSubmit={handleSavePayout}
                          className="mt-5 space-y-4"
                        >
                          <div className="grid grid-cols-2 gap-2.5">
                            <button
                              type="button"
                              onClick={() => setPayoutMethod("sri_lanka_bank")}
                              className={`flex min-h-[48px] flex-col items-center justify-center rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                                payoutMethod === "sri_lanka_bank"
                                  ? "border-violet-400/75 bg-violet-500/20 text-white"
                                  : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/20"
                              }`}
                            >
                              <span className="flex items-center gap-1.5">
                                <Building2 className="h-3.5 w-3.5" />
                                Sri Lanka Bank
                              </span>
                              <span className="mt-0.5 text-[10px] font-normal text-zinc-400">
                                Zero fees
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setPayoutMethod("paypal")}
                              className={`flex min-h-[48px] flex-col items-center justify-center rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                                payoutMethod === "paypal"
                                  ? "border-violet-400/75 bg-violet-500/20 text-white"
                                  : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/20"
                              }`}
                            >
                              <span className="flex items-center gap-1.5">
                                <Wallet className="h-3.5 w-3.5" />
                                PayPal
                              </span>
                              <span className="mt-0.5 text-[10px] font-normal text-zinc-400">
                                Email or PayPal.me
                              </span>
                            </button>
                          </div>

                          {payoutMethod === "paypal" ? (
                            <div>
                              <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                                PayPal Email or PayPal.me Link
                              </label>
                              <Input
                                type="text"
                                required
                                value={paypalTarget}
                                onChange={(e) => setPaypalTarget(e.target.value)}
                                placeholder="you@gmail.com or paypal.me/yourname"
                                className="min-h-[44px]"
                              />
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <div>
                                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                                  Account Holder Name
                                </label>
                                <Input
                                  type="text"
                                  required
                                  value={accountHolderName}
                                  onChange={(e) =>
                                    setAccountHolderName(e.target.value)
                                  }
                                  placeholder="Full name on bank account"
                                  className="min-h-[44px]"
                                />
                              </div>

                              <div className="grid gap-3 sm:grid-cols-2">
                                <div>
                                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                                    Bank
                                  </label>
                                  <select
                                    value={bankName}
                                    onChange={(e) => setBankName(e.target.value)}
                                    className="min-h-[44px] w-full rounded-xl border border-white/12 bg-[#101320] px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400"
                                  >
                                    {SRI_LANKA_BANKS.map((b) => (
                                      <option key={b} value={b}>
                                        {b}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                                    Branch
                                  </label>
                                  <Input
                                    type="text"
                                    required
                                    value={branchName}
                                    onChange={(e) =>
                                      setBranchName(e.target.value)
                                    }
                                    placeholder="e.g. Colombo Fort"
                                    className="min-h-[44px]"
                                  />
                                </div>
                              </div>

                              <div>
                                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                                  Account Number
                                </label>
                                <Input
                                  type="text"
                                  required
                                  value={accountNumber}
                                  onChange={(e) =>
                                    setAccountNumber(e.target.value)
                                  }
                                  placeholder="Your account number"
                                  className="min-h-[44px] font-mono"
                                />
                              </div>
                            </div>
                          )}

                          <Button
                            type="submit"
                            disabled={savingPayout}
                            className="min-h-[46px] w-full rounded-xl bg-violet-600 text-sm font-semibold text-white hover:bg-violet-500"
                          >
                            {savingPayout
                              ? "Saving securely..."
                              : "Save Payout Method"}
                          </Button>
                        </form>
                      )}

                      {/* SUB-TAB 3: HISTORY */}
                      {moneySubTab === "history" && (
                        <div className="mt-5 space-y-4">
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setHistoryView("commissions")}
                              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                                historyView === "commissions"
                                  ? "bg-white/12 text-white"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              Commissions ({commissions.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setHistoryView("withdrawals")}
                              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                                historyView === "withdrawals"
                                  ? "bg-white/12 text-white"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              Withdrawals ({withdrawals.length})
                            </button>
                          </div>

                          {historyView === "commissions" ? (
                            commissions.length === 0 ? (
                              <p className="py-8 text-center text-xs text-zinc-500">
                                No cash commissions yet. Share your Money link
                                above.
                              </p>
                            ) : (
                              <div className="divide-y divide-white/[0.06]">
                                {commissions.map((c) => (
                                  <div
                                    key={c.id}
                                    className="flex items-center justify-between gap-3 py-3"
                                  >
                                    <div className="min-w-0">
                                      <div className="text-xs font-medium capitalize text-white sm:text-sm">
                                        {c.packId ?? "Credit"} pack ·{" "}
                                        {fmtUsd(c.saleAmountCents)}
                                      </div>
                                      <div className="mt-0.5 text-[11px] text-zinc-500">
                                        {fmtShortDate(c.createdAt)} ·{" "}
                                        {c.commissionRate}% · {c.status}
                                      </div>
                                    </div>
                                    <span
                                      className={`shrink-0 font-mono text-xs font-semibold sm:text-sm ${
                                        c.status === "reversed"
                                          ? "text-rose-300 line-through"
                                          : "text-emerald-300"
                                      }`}
                                    >
                                      +{fmtUsd(c.commissionCents)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )
                          ) : withdrawals.length === 0 ? (
                            <p className="py-8 text-center text-xs text-zinc-500">
                              No withdrawals requested yet.
                            </p>
                          ) : (
                            <div className="divide-y divide-white/[0.06]">
                              {withdrawals.map((w) => (
                                <div
                                  key={w.id}
                                  className="flex items-center justify-between gap-3 py-3"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate text-xs font-medium text-white sm:text-sm">
                                      {w.payoutLabel}
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-zinc-500">
                                      {fmtShortDate(w.createdAt)}
                                      {w.adminNote ? ` · ${w.adminNote}` : ""}
                                    </div>
                                  </div>
                                  <div className="shrink-0 text-right">
                                    <div className="font-mono text-xs font-semibold text-white sm:text-sm">
                                      {fmtUsd(w.amountCents)}
                                    </div>
                                    <div
                                      className={`text-[10px] font-medium capitalize ${
                                        w.status === "paid"
                                          ? "text-emerald-300"
                                          : w.status === "rejected"
                                            ? "text-rose-300"
                                            : "text-amber-300"
                                      }`}
                                    >
                                      {w.status}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  </>
                )}
              </div>
            )}

            {/* Discreet Footer & Collapsible Program Rules */}
            <footer className="rounded-2xl border border-white/[0.06] bg-[#0B0D16]/60 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="truncate">
                  {account.fullName} · {account.country}
                </span>
                <button
                  type="button"
                  onClick={() => setShowRules((v) => !v)}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-violet-400" />
                  Program rules
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition ${showRules ? "rotate-180" : ""}`}
                  />
                </button>
              </div>

              {showRules && (
                <ul className="mt-3 space-y-1.5 border-t border-white/[0.06] pt-3 text-xs text-zinc-400">
                  <li>
                    • Credits links earn +{CREDITS_PER_QUALIFIED_REFERRAL} free
                    credits per friend (verified email + 1st project) and never
                    earn cash.
                  </li>
                  <li>
                    • Money links earn {CREDIT_UNLOCK_COMMISSION_RATE}% (25
                    friends) or {ADMIN_PROMO_COMMISSION_RATE}% (Admin code)
                    lifetime on pack purchases and never award signup credits.
                  </li>
                  <li>
                    • Cash commissions clear after {COMMISSION_HOLD_DAYS} days;
                    minimum withdrawal is {fmtUsd(MIN_WITHDRAWAL_CENTS)}.
                  </li>
                  <li>
                    • Self-referrals, temporary emails, and duplicate-IP signups
                    are automatically blocked.
                  </li>
                </ul>
              )}
            </footer>
          </div>
        )}
      </div>
    </PageTransition>
  );
}
