"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  BadgeDollarSign,
  Building2,
  Check,
  Coins,
  Copy,
  ExternalLink,
  KeyRound,
  Lock,
  MousePointerClick,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StudioCheckbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ADMIN_PROMO_COMMISSION_RATE,
  COMMISSION_HOLD_DAYS,
  COUNTRY_OPTIONS,
  CREDITS_PER_QUALIFIED_REFERRAL,
  CREDIT_UNLOCK_COMMISSION_RATE,
  MIN_WITHDRAWAL_CENTS,
  PROMOTION_CHANNELS,
  REQUIRED_CREDIT_REFERRALS_FOR_MONEY,
  SRI_LANKA_BANKS,
  type AffiliateAccountPublic,
  type AffiliateLinkType,
  type AffiliatePayoutMethod,
  type AffiliateStatsSummary,
  type PromotionChannel,
} from "@/lib/affiliate/constants";
import { AffiliateAdminPanel } from "./AffiliateAdminPanel";
import { useStudio } from "./StudioContext";

interface ReferralRow {
  id: string;
  linkType: AffiliateLinkType;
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

function fmtUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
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
  const [origin, setOrigin] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Registration form fields
  const [fullName, setFullName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [country, setCountry] = useState("Sri Lanka");
  const [promotionChannel, setPromotionChannel] =
    useState<PromotionChannel>("youtube");
  const [channelUrl, setChannelUrl] = useState("");
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [registering, setRegistering] = useState(false);

  // Admin promo code unlock form
  const [promoCodeInput, setPromoCodeInput] = useState("");
  const [redeemingPromo, setRedeemingPromo] = useState(false);

  // Payout method form
  const [payoutMethod, setPayoutMethod] =
    useState<AffiliatePayoutMethod>("sri_lanka_bank");
  const [paypalTarget, setPaypalTarget] = useState("");
  const [accountHolderName, setAccountHolderName] = useState("");
  const [bankName, setBankName] = useState<string>(SRI_LANKA_BANKS[0]);
  const [branchName, setBranchName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [savingPayout, setSavingPayout] = useState(false);

  // Withdraw form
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
        throw new Error(data.message ?? "Could not load affiliate dashboard.");
      }
      setMigrationReady(data.migrationReady !== false);
      setIsAdmin(Boolean(data.isAdmin));
      setAccount(data.account ?? null);
      setStats(data.stats ?? null);
      setReferrals(Array.isArray(data.recentReferrals) ? data.recentReferrals : []);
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
    if (!agreedToTerms) {
      setBannerError("Please agree to the Affiliate Program anti-fraud rules.");
      return;
    }
    setRegistering(true);
    try {
      const res = await fetch("/api/affiliate/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim(),
          phoneNumber: phoneNumber.trim(),
          country,
          promotionChannel,
          channelUrl: channelUrl.trim(),
          agreedToTerms: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message ?? "Could not create affiliate account.");
      }
      setBannerSuccess(
        "Affiliate account created! Your Credits referral link is ready to share."
      );
      await loadAffiliate();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Registration failed.");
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
      setBannerSuccess(
        data.message ?? "Affiliate for Money unlocked at 30% lifetime commission!"
      );
      setActiveTab("money");
      await loadAffiliate();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Could not redeem code.");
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
      if (!res.ok) throw new Error(data.message ?? "Could not save payout details.");
      setBannerSuccess("Withdrawal details encrypted and saved securely.");
      await loadAffiliate();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSavingPayout(false);
    }
  };

  const handleRequestWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    setBannerSuccess(null);
    const parsed = Number.parseFloat(withdrawDollars);
    const cents = Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
    if (cents < MIN_WITHDRAWAL_CENTS) {
      setBannerError(
        `Minimum withdrawal amount is ${fmtUsd(MIN_WITHDRAWAL_CENTS)}.`
      );
      return;
    }

    setRequestingWithdraw(true);
    try {
      const res = await fetch("/api/affiliate/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents: cents }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? "Withdrawal request failed.");
      setBannerSuccess(
        data.message ?? "Withdrawal requested! You can track its status below."
      );
      await loadAffiliate();
      void refreshBalance();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Withdrawal failed.");
    } finally {
      setRequestingWithdraw(false);
    }
  };

  const creditsLink = account
    ? `${origin || "https://earnybee.com"}/signup?ref=${account.creditsCode}`
    : "";
  const moneyLink =
    account && account.moneyCode
      ? `${origin || "https://earnybee.com"}/signup?ref=${account.moneyCode}`
      : "";

  const creditReferrals = referrals.filter((r) => r.linkType === "credits");

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-64 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <PageTransition>
      <div className="space-y-6">
        {/* Top Hero Header */}
        <section className="studio-card-highlight relative overflow-hidden rounded-2xl p-6 sm:p-7">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="amber">EarnyBee Affiliate Program</Badge>
                {account?.moneyUnlocked ? (
                  <Badge variant="emerald">
                    {account.commissionRate}% Lifetime Cash Partner
                  </Badge>
                ) : account ? (
                  <Badge variant="cyan">Credits Partner Active</Badge>
                ) : null}
                {isAdmin && <Badge variant="violet">Admin Access</Badge>}
              </div>
              <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                Earn Free Credits or Lifetime Cash Commissions
              </h1>
              <p className="mt-1.5 max-w-2xl text-sm text-zinc-300">
                Two dedicated tracks with strictly separate links: earn{" "}
                <strong className="text-cyan-300">
                  +{CREDITS_PER_QUALIFIED_REFERRAL} free credits
                </strong>{" "}
                per qualified user on your Credits link, and unlock{" "}
                <strong className="text-emerald-300">
                  {CREDIT_UNLOCK_COMMISSION_RATE}%–{ADMIN_PROMO_COMMISSION_RATE}% lifetime cash
                </strong>{" "}
                on every credit pack your Money-link users ever buy.
              </p>
            </div>

            {isAdmin && (
              <Button
                type="button"
                variant={activeTab === "admin" ? "gradient" : "glass"}
                size="sm"
                onClick={() =>
                  setActiveTab((t) => (t === "admin" ? "credits" : "admin"))
                }
              >
                <KeyRound className="h-4 w-4" />
                {activeTab === "admin" ? "Back to Affiliate" : "Open Admin Panel"}
              </Button>
            )}
          </div>
        </section>

        {!migrationReady && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            Database migration{" "}
            <code className="rounded bg-black/50 px-1.5 py-0.5">
              supabase/migrations/20261214000002_add_affiliate_program.sql
            </code>{" "}
            needs to be applied in Supabase to store live affiliate accounts &amp; payouts.
          </div>
        )}

        {bannerError && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            {bannerError}
          </div>
        )}
        {bannerSuccess && (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
            {bannerSuccess}
          </div>
        )}

        {/* ADMIN CONTROL TAB (binukadin2009@gmail.com ONLY) */}
        {isAdmin && activeTab === "admin" ? (
          <AffiliateAdminPanel />
        ) : !authenticated ? (
          /* UNAUTHENTICATED PREVIEW & SIGN-IN CTA */
          <div className="space-y-6">
            <div className="grid gap-5 md:grid-cols-2">
              <div className="studio-card rounded-2xl p-6">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-400/35">
                  <Coins className="h-5 w-5" />
                </div>
                <h2 className="mt-4 font-display text-xl font-bold text-white">
                  1. Affiliate for Credits
                </h2>
                <p className="mt-1.5 text-sm text-zinc-400">
                  Generate your Credits link instantly. Earn{" "}
                  <strong className="text-white">
                    +{CREDITS_PER_QUALIFIED_REFERRAL} free credits
                  </strong>{" "}
                  every time someone signs up, verifies their email, and creates their first
                  project.
                </p>
                <ul className="mt-4 space-y-2 text-xs text-zinc-300">
                  <li>• Instant access after creating your affiliate profile</li>
                  <li>• Reach {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} qualified users to auto-unlock 25% lifetime cash</li>
                  <li>• Separate link strictly for credit rewards &amp; progress</li>
                </ul>
              </div>

              <div className="studio-card rounded-2xl p-6">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/35">
                  <BadgeDollarSign className="h-5 w-5" />
                </div>
                <h2 className="mt-4 font-display text-xl font-bold text-white">
                  2. Affiliate for Money
                </h2>
                <p className="mt-1.5 text-sm text-zinc-400">
                  Unlock by referring{" "}
                  <strong className="text-white">
                    {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} users ({CREDIT_UNLOCK_COMMISSION_RATE}% lifetime)
                  </strong>{" "}
                  or entering an{" "}
                  <strong className="text-amber-300">
                    Admin Promo Code ({ADMIN_PROMO_COMMISSION_RATE}% lifetime)
                  </strong>
                  .
                </p>
                <ul className="mt-4 space-y-2 text-xs text-zinc-300">
                  <li>• Earn on every pack your Money-link users ever purchase</li>
                  <li>• Withdraw starting at just {fmtUsd(MIN_WITHDRAWAL_CENTS)}</li>
                  <li>• Supports PayPal &amp; zero-fee Sri Lanka Bank Transfers</li>
                </ul>
              </div>
            </div>

            <div className="studio-card flex flex-col items-center justify-between gap-4 rounded-2xl p-6 text-center sm:flex-row sm:text-left">
              <div>
                <h3 className="font-display text-lg font-bold text-white">
                  Ready to join the EarnyBee Affiliate Program?
                </h3>
                <p className="mt-1 text-xs text-zinc-400">
                  Sign in or create your free EarnyBee account first, then complete your affiliate profile.
                </p>
              </div>
              <Link
                href="/auth?mode=signup&next=/affiliate"
                className="btn-sheen inline-flex shrink-0 items-center gap-2 rounded-xl bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] px-5 py-3 text-sm font-bold text-white shadow-lg"
              >
                <Sparkles className="h-4 w-4" />
                Sign In to Start
              </Link>
            </div>
          </div>
        ) : !account ? (
          /* SIGNED IN — AFFILIATE PROFILE ONBOARDING FORM */
          <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
            <form
              onSubmit={handleRegister}
              className="studio-card space-y-4 rounded-2xl p-6"
            >
              <div>
                <Badge variant="violet">Step 1 · Affiliate Profile</Badge>
                <h2 className="mt-2 font-display text-xl font-bold text-white">
                  Create your Affiliate Marketer Account
                </h2>
                <p className="mt-1 text-xs text-zinc-400">
                  Tell us a few contact &amp; channel details so we can activate your Credits
                  referral link and verify future payouts.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Full Name <span className="text-rose-400">*</span>
                  </label>
                  <Input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your legal / payout name"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Phone Number (with country code) <span className="text-rose-400">*</span>
                  </label>
                  <Input
                    type="tel"
                    required
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    placeholder="+94 77 123 4567"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Country <span className="text-rose-400">*</span>
                  </label>
                  <select
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="w-full rounded-xl border border-white/12 bg-zinc-900 px-3.5 py-2.5 text-sm text-white outline-none focus:border-violet-400"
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
                    Main Promotion Channel <span className="text-rose-400">*</span>
                  </label>
                  <select
                    value={promotionChannel}
                    onChange={(e) =>
                      setPromotionChannel(e.target.value as PromotionChannel)
                    }
                    className="w-full rounded-xl border border-white/12 bg-zinc-900 px-3.5 py-2.5 text-sm text-white outline-none focus:border-violet-400"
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
                  Channel / Social Profile Link{" "}
                  <span className="text-zinc-500">(optional)</span>
                </label>
                <Input
                  type="url"
                  value={channelUrl}
                  onChange={(e) => setChannelUrl(e.target.value)}
                  placeholder="https://youtube.com/@yourchannel or https://tiktok.com/@handle"
                />
              </div>

              <StudioCheckbox
                checked={agreedToTerms}
                onChange={setAgreedToTerms}
                required
                label={
                  <span className="text-xs leading-relaxed text-zinc-300">
                    I agree to the Anti-Fraud rules: no self-referrals, no disposable/fake
                    accounts, and I understand Credits links and Money links are tracked
                    strictly separately.
                  </span>
                }
              />

              <Button
                type="submit"
                variant="gradient"
                size="lg"
                disabled={registering}
                className="w-full"
              >
                <Sparkles className="h-4 w-4" />
                {registering
                  ? "Creating affiliate account..."
                  : "Create Affiliate Account & Get My Link"}
              </Button>
            </form>

            {/* Right: Program Rules Summary */}
            <div className="space-y-4">
              <div className="studio-card rounded-2xl p-5">
                <h3 className="font-display text-sm font-bold text-white">
                  How the Two-Track Program Works
                </h3>
                <div className="mt-3 space-y-3 text-xs text-zinc-300">
                  <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/[0.06] p-3">
                    <div className="font-semibold text-cyan-200">
                      Track 1 · Affiliate for Credits
                    </div>
                    <p className="mt-1 text-zinc-400">
                      Share your Credits link → earn{" "}
                      <strong className="text-white">+100 free credits</strong> per real user
                      (email verified + first project created). Counts toward your 25-user
                      Cash unlock.
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.06] p-3">
                    <div className="font-semibold text-emerald-200">
                      Track 2 · Affiliate for Money
                    </div>
                    <p className="mt-1 text-zinc-400">
                      Unlock via <strong className="text-white">25 Credits users (25% lifetime)</strong>{" "}
                      or an <strong className="text-amber-200">Admin Promo Code (30% lifetime)</strong>.
                      Get a separate Money link and withdraw from{" "}
                      <strong className="text-white">$10</strong> via PayPal or Sri Lanka Bank.
                    </p>
                  </div>
                </div>
              </div>

              <div className="studio-card rounded-2xl p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                  <ShieldCheck className="h-4 w-4 text-amber-300" />
                  Built-in Anti-Farming Protection
                </div>
                <ul className="mt-2.5 space-y-1.5 text-[11px] text-zinc-400">
                  <li>• Disposable/temporary emails &amp; self-referrals are automatically blocked.</li>
                  <li>• Duplicate signups from the same IP are flagged and excluded.</li>
                  <li>• Cash commissions clear after a {COMMISSION_HOLD_DAYS}-day refund safety hold.</li>
                  <li>• Credits links never pay cash; Money links never award signup credits.</li>
                </ul>
              </div>
            </div>
          </div>
        ) : (
          /* REGISTERED AFFILIATE DASHBOARD */
          <div className="space-y-6">
            {account.status === "suspended" && (
              <div className="rounded-2xl border border-rose-500/45 bg-rose-500/12 px-4 py-3 text-sm text-rose-200">
                Your affiliate account is currently suspended. Contact support if you believe
                this is a mistake.
              </div>
            )}

            {/* Two-Track Switcher Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-xl border border-white/10 bg-black/50 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setActiveTab("credits")}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 transition ${
                    activeTab === "credits"
                      ? "bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/50"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Coins className="h-4 w-4" />
                  Affiliate for Credits
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("money")}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 transition ${
                    activeTab === "money"
                      ? "bg-emerald-500/20 text-emerald-100 ring-1 ring-emerald-400/50"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {account.moneyUnlocked ? (
                    <BadgeDollarSign className="h-4 w-4" />
                  ) : (
                    <Lock className="h-3.5 w-3.5" />
                  )}
                  Affiliate for Money
                  {account.moneyUnlocked && (
                    <span className="rounded-full bg-emerald-400/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200">
                      {account.commissionRate}%
                    </span>
                  )}
                </button>
              </div>

              <div className="text-xs text-zinc-400">
                Marketer:{" "}
                <strong className="text-zinc-200">{account.fullName}</strong> ·{" "}
                {account.country} ({account.phoneNumber})
              </div>
            </div>

            {/* ============================================================= */}
            {/* PART 1: AFFILIATE FOR CREDITS                                 */}
            {/* ============================================================= */}
            {activeTab === "credits" && stats && (
              <div className="space-y-6">
                {/* Credits Link Box */}
                <section className="studio-card rounded-2xl p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Badge variant="cyan">Credits Link · +100 Free Credits / Qualified User</Badge>
                      <h2 className="mt-2 font-display text-lg font-bold text-white">
                        Share Your Affiliate for Credits Link
                      </h2>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Users who sign up here, verify their email, and create their first
                        project award you{" "}
                        <strong className="text-cyan-300">+100 free credits</strong> and count
                        toward unlocking Cash. (Strict separation: this link never earns cash.)
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      readOnly
                      value={creditsLink}
                      aria-label="Your Credits referral link"
                      className="flex-1 rounded-xl border border-cyan-400/35 bg-black/60 px-4 py-2.5 font-mono text-xs text-cyan-100 outline-none"
                    />
                    <Button
                      type="button"
                      variant="gradient"
                      onClick={() => void handleCopy("credits-link", creditsLink)}
                    >
                      {copiedKey === "credits-link" ? (
                        <>
                          <Check className="h-4 w-4" />
                          Copied!
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" />
                          Copy Credits Link
                        </>
                      )}
                    </Button>
                  </div>

                  {/* 25-User Cash Unlock Progress Bar */}
                  <div className="mt-5 rounded-xl border border-white/10 bg-black/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-white">
                        Unlock Affiliate for Money ({CREDIT_UNLOCK_COMMISSION_RATE}% Lifetime)
                      </span>
                      <span className="font-mono font-bold text-cyan-300">
                        {stats.unlockProgress} / {stats.unlockTarget} qualified users
                      </span>
                    </div>
                    <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#22D3EE] via-[#7C3AED] to-[#34D399] transition-all duration-500"
                        style={{
                          width: `${Math.min(
                            100,
                            (stats.unlockProgress / Math.max(1, stats.unlockTarget)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                    <p className="mt-2 text-[11px] text-zinc-400">
                      {account.moneyUnlocked
                        ? `Unlocked! You now earn ${account.commissionRate}% lifetime commission on your separate Money link.`
                        : `${Math.max(
                            0,
                            stats.unlockTarget - stats.unlockProgress
                          )} more qualified users needed — or switch to Affiliate for Money to enter a 30% Admin Promo Code.`}
                    </p>
                  </div>
                </section>

                {/* Credits Analytics KPI Strip */}
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="studio-card rounded-2xl p-4">
                    <div className="flex items-center justify-between text-xs text-zinc-400">
                      <span>Link Clicks</span>
                      <MousePointerClick className="h-4 w-4 text-cyan-300" />
                    </div>
                    <div className="mt-2 font-mono text-2xl font-bold text-white">
                      {stats.creditsClicks}
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      {stats.creditsUniqueVisitors} unique visitors
                    </p>
                  </div>

                  <div className="studio-card rounded-2xl p-4">
                    <div className="flex items-center justify-between text-xs text-zinc-400">
                      <span>Signups &amp; Conv.</span>
                      <TrendingUp className="h-4 w-4 text-violet-300" />
                    </div>
                    <div className="mt-2 font-mono text-2xl font-bold text-white">
                      {stats.creditsTotalSignups}
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      {stats.creditsConversionRate}% click-to-signup rate
                    </p>
                  </div>

                  <div className="studio-card rounded-2xl p-4">
                    <div className="flex items-center justify-between text-xs text-zinc-400">
                      <span>Qualified Users</span>
                      <Users className="h-4 w-4 text-emerald-300" />
                    </div>
                    <div className="mt-2 font-mono text-2xl font-bold text-emerald-300">
                      {stats.creditsQualifiedSignups}
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      {stats.creditsPendingSignups} pending · {stats.creditsFlaggedSignups} blocked
                    </p>
                  </div>

                  <div className="studio-card rounded-2xl p-4">
                    <div className="flex items-center justify-between text-xs text-zinc-400">
                      <span>Free Credits Earned</span>
                      <Coins className="h-4 w-4 text-amber-300" />
                    </div>
                    <div className="mt-2 font-mono text-2xl font-bold text-amber-300">
                      +{stats.creditsEarned} cr
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Added automatically to your credit balance
                    </p>
                  </div>
                </div>

                {/* Recent Credits Referrals Table */}
                <section className="studio-card rounded-2xl p-5">
                  <h3 className="font-display text-sm font-bold text-white">
                    Recent Credits-Link Activity
                  </h3>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    Signups qualify automatically once the user verifies their email and creates
                    their first project.
                  </p>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-zinc-400">
                        <tr>
                          <th className="py-2 pr-3">Signed Up</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 pr-3">Credits Awarded</th>
                          <th className="py-2">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {creditReferrals.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-6 text-center text-zinc-500">
                              Share your Credits link above to see signups and rewards appear
                              here in real time.
                            </td>
                          </tr>
                        ) : (
                          creditReferrals.map((r) => (
                            <tr key={r.id}>
                              <td className="py-2.5 pr-3 text-zinc-300">
                                {new Date(r.createdAt).toLocaleDateString()}
                              </td>
                              <td className="py-2.5 pr-3">
                                <Badge
                                  variant={
                                    r.status === "qualified"
                                      ? "emerald"
                                      : r.status === "flagged_abuse"
                                        ? "magenta"
                                        : "amber"
                                  }
                                >
                                  {r.status === "qualified"
                                    ? "Qualified"
                                    : r.status === "flagged_abuse"
                                      ? "Blocked (Anti-Fraud)"
                                      : "Awaiting 1st Project"}
                                </Badge>
                              </td>
                              <td className="py-2.5 pr-3 font-mono font-bold text-cyan-300">
                                {r.creditsAwarded > 0 ? `+${r.creditsAwarded} cr` : "—"}
                              </td>
                              <td className="py-2.5 text-zinc-400">
                                {r.abuseReason ??
                                  (r.qualifiedAt
                                    ? `Qualified ${new Date(r.qualifiedAt).toLocaleDateString()}`
                                    : "Pending email verify + 1st project")}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* ============================================================= */}
            {/* PART 2: AFFILIATE FOR MONEY                                   */}
            {/* ============================================================= */}
            {activeTab === "money" && stats && (
              <div className="space-y-6">
                {!account.moneyUnlocked ? (
                  /* LOCKED STATE: 2 UNLOCK PATHS */
                  <div className="grid gap-5 md:grid-cols-2">
                    <div className="studio-card flex flex-col justify-between rounded-2xl p-6">
                      <div>
                        <Badge variant="cyan">Path 1 · 25% Lifetime Commission</Badge>
                        <h3 className="mt-3 font-display text-lg font-bold text-white">
                          Bring {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} Users via Credits Link
                        </h3>
                        <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                          Once {REQUIRED_CREDIT_REFERRALS_FOR_MONEY} people sign up through your{" "}
                          <strong>Affiliate for Credits</strong> link and create their first
                          project, this track unlocks automatically at{" "}
                          <strong className="text-emerald-300">25% lifetime commission</strong>.
                        </p>

                        <div className="mt-5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-zinc-300">Your progress</span>
                            <span className="font-mono font-bold text-cyan-300">
                              {stats.unlockProgress} / {stats.unlockTarget}
                            </span>
                          </div>
                          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-[#22D3EE] to-[#7C3AED]"
                              style={{
                                width: `${Math.min(
                                  100,
                                  (stats.unlockProgress /
                                    Math.max(1, stats.unlockTarget)) *
                                    100
                                )}%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      <Button
                        type="button"
                        variant="glass"
                        className="mt-6 w-full"
                        onClick={() => setActiveTab("credits")}
                      >
                        Go to My Credits Link →
                      </Button>
                    </div>

                    <form
                      onSubmit={handleRedeemPromo}
                      className="studio-card-highlight flex flex-col justify-between rounded-2xl p-6"
                    >
                      <div>
                        <Badge variant="amber">Path 2 · 30% Lifetime VIP Commission</Badge>
                        <h3 className="mt-3 font-display text-lg font-bold text-white">
                          Have an Admin Promo Code?
                        </h3>
                        <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
                          If the EarnyBee Admin sent you an invite promo code, enter it below to
                          unlock Affiliate for Money immediately at{" "}
                          <strong className="text-amber-300">30% lifetime commission</strong>.
                        </p>

                        <div className="mt-5">
                          <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                            Admin Promo Code
                          </label>
                          <Input
                            type="text"
                            required
                            value={promoCodeInput}
                            onChange={(e) =>
                              setPromoCodeInput(e.target.value.toUpperCase())
                            }
                            placeholder="e.g. BEE30-A1B2C3"
                            className="font-mono uppercase"
                          />
                        </div>
                      </div>

                      <Button
                        type="submit"
                        variant="gradient"
                        disabled={redeemingPromo || !promoCodeInput.trim()}
                        className="mt-6 w-full"
                      >
                        <KeyRound className="h-4 w-4" />
                        {redeemingPromo
                          ? "Verifying code..."
                          : "Unlock 30% Cash Affiliate"}
                      </Button>
                    </form>
                  </div>
                ) : (
                  /* UNLOCKED CASH AFFILIATE DASHBOARD */
                  <>
                    {/* Dedicated Money Link Card */}
                    <section className="studio-card rounded-2xl p-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="emerald">
                              Money Link · {account.commissionRate}% Lifetime Commission
                            </Badge>
                            <Badge variant="glass">
                              Unlocked via{" "}
                              {account.moneyUnlockSource === "admin_promo"
                                ? "Admin Promo Code (30%)"
                                : "25 Credit Referrals (25%)"}
                            </Badge>
                          </div>
                          <h2 className="mt-2 font-display text-lg font-bold text-white">
                            Share Your Dedicated Affiliate for Money Link
                          </h2>
                          <p className="mt-0.5 text-xs text-zinc-400">
                            Earn{" "}
                            <strong className="text-emerald-300">
                              {account.commissionRate}% cash
                            </strong>{" "}
                            on EVERY credit pack purchased by users you refer through this link
                            for as long as they stay active on EarnyBee. (Separate link: does
                            not grant signup credits.)
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                        <input
                          type="text"
                          readOnly
                          value={moneyLink}
                          aria-label="Your Money referral link"
                          className="flex-1 rounded-xl border border-emerald-400/35 bg-black/60 px-4 py-2.5 font-mono text-xs text-emerald-100 outline-none"
                        />
                        <Button
                          type="button"
                          variant="gradient"
                          onClick={() => void handleCopy("money-link", moneyLink)}
                        >
                          {copiedKey === "money-link" ? (
                            <>
                              <Check className="h-4 w-4" />
                              Copied!
                            </>
                          ) : (
                            <>
                              <Copy className="h-4 w-4" />
                              Copy Money Link
                            </>
                          )}
                        </Button>
                      </div>

                      {/* Optional 25% -> 30% Promo Upgrade strip */}
                      {account.commissionRate < ADMIN_PROMO_COMMISSION_RATE && (
                        <form
                          onSubmit={handleRedeemPromo}
                          className="mt-4 flex flex-col gap-2 rounded-xl border border-amber-400/25 bg-amber-500/[0.06] p-3 sm:flex-row sm:items-center"
                        >
                          <span className="text-xs text-amber-200">
                            Got a 30% Admin Promo Code? Upgrade your lifetime rate:
                          </span>
                          <div className="flex flex-1 gap-2">
                            <Input
                              type="text"
                              value={promoCodeInput}
                              onChange={(e) =>
                                setPromoCodeInput(e.target.value.toUpperCase())
                              }
                              placeholder="Enter 30% promo code"
                              className="h-8 font-mono text-xs uppercase"
                            />
                            <Button
                              type="submit"
                              variant="glass"
                              size="sm"
                              disabled={redeemingPromo || !promoCodeInput.trim()}
                            >
                              Upgrade to 30%
                            </Button>
                          </div>
                        </form>
                      )}
                    </section>

                    {/* Cash Analytics KPI Strip */}
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                      <div className="studio-card rounded-2xl p-4">
                        <div className="flex items-center justify-between text-xs text-zinc-400">
                          <span>Money Clicks</span>
                          <MousePointerClick className="h-4 w-4 text-cyan-300" />
                        </div>
                        <div className="mt-2 font-mono text-2xl font-bold text-white">
                          {stats.moneyClicks}
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500">
                          {stats.moneyUniqueVisitors} unique visitors
                        </p>
                      </div>

                      <div className="studio-card rounded-2xl p-4">
                        <div className="flex items-center justify-between text-xs text-zinc-400">
                          <span>Signups / Buyers</span>
                          <Users className="h-4 w-4 text-violet-300" />
                        </div>
                        <div className="mt-2 font-mono text-2xl font-bold text-white">
                          {stats.moneyTotalSignups}{" "}
                          <span className="text-sm font-normal text-emerald-300">
                            / {stats.moneyPayingBuyers}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500">
                          {stats.moneyConversionRate}% click-to-signup
                        </p>
                      </div>

                      <div className="studio-card rounded-2xl p-4">
                        <div className="flex items-center justify-between text-xs text-zinc-400">
                          <span>Pending ({COMMISSION_HOLD_DAYS}d Hold)</span>
                          <TrendingUp className="h-4 w-4 text-amber-300" />
                        </div>
                        <div className="mt-2 font-mono text-2xl font-bold text-amber-300">
                          {fmtUsd(stats.pendingCents)}
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500">
                          Sales: {fmtUsd(stats.totalSalesCents)}
                        </p>
                      </div>

                      <div className="studio-card-highlight rounded-2xl p-4">
                        <div className="flex items-center justify-between text-xs text-zinc-300">
                          <span>Available Now</span>
                          <Wallet className="h-4 w-4 text-emerald-300" />
                        </div>
                        <div className="mt-2 font-mono text-2xl font-bold text-emerald-300">
                          {fmtUsd(stats.availableCents)}
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-400">
                          Min withdraw: {fmtUsd(stats.minWithdrawalCents)}
                        </p>
                      </div>

                      <div className="studio-card rounded-2xl p-4">
                        <div className="flex items-center justify-between text-xs text-zinc-400">
                          <span>Total Paid Out</span>
                          <BadgeDollarSign className="h-4 w-4 text-cyan-300" />
                        </div>
                        <div className="mt-2 font-mono text-2xl font-bold text-white">
                          {fmtUsd(stats.withdrawnCents)}
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500">
                          Lifetime earned: {fmtUsd(stats.totalEarnedCents)}
                        </p>
                      </div>
                    </div>

                    {/* Payout Method + Withdrawal Request Side-by-Side */}
                    <div className="grid gap-5 lg:grid-cols-2">
                      {/* Payout Method Form */}
                      <form
                        onSubmit={handleSavePayout}
                        className="studio-card space-y-4 rounded-2xl p-5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="font-display text-base font-bold text-white">
                              Withdrawal Method
                            </h3>
                            <p className="text-[11px] text-zinc-400">
                              Encrypted with AES-256-GCM. Sri Lanka bank transfers have zero
                              transfer fees.
                            </p>
                          </div>
                          {account.payoutLabel && (
                            <Badge variant="emerald">Saved</Badge>
                          )}
                        </div>

                        {account.payoutLabel && (
                          <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.07] px-3 py-2 text-xs text-emerald-200">
                            Active payout method:{" "}
                            <strong className="font-mono">{account.payoutLabel}</strong>
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setPayoutMethod("sri_lanka_bank")}
                            className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                              payoutMethod === "sri_lanka_bank"
                                ? "border-violet-400/70 bg-violet-500/20 text-white"
                                : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/20"
                            }`}
                          >
                            <Building2 className="h-4 w-4" />
                            Sri Lanka Bank
                          </button>
                          <button
                            type="button"
                            onClick={() => setPayoutMethod("paypal")}
                            className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                              payoutMethod === "paypal"
                                ? "border-violet-400/70 bg-violet-500/20 text-white"
                                : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/20"
                            }`}
                          >
                            <ExternalLink className="h-4 w-4" />
                            PayPal Link / Email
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
                              placeholder="you@example.com or https://paypal.me/yourname"
                            />
                          </div>
                        ) : (
                          <div className="space-y-3">
                            <div>
                              <label className="mb-1 block text-xs font-medium text-zinc-300">
                                Account Holder Name
                              </label>
                              <Input
                                type="text"
                                required
                                value={accountHolderName}
                                onChange={(e) => setAccountHolderName(e.target.value)}
                                placeholder="Full name as on bank passbook"
                              />
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div>
                                <label className="mb-1 block text-xs font-medium text-zinc-300">
                                  Sri Lankan Bank
                                </label>
                                <select
                                  value={bankName}
                                  onChange={(e) => setBankName(e.target.value)}
                                  className="w-full rounded-xl border border-white/12 bg-zinc-900 px-3 py-2.5 text-xs text-white outline-none focus:border-violet-400"
                                >
                                  {SRI_LANKA_BANKS.map((b) => (
                                    <option key={b} value={b}>
                                      {b}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="mb-1 block text-xs font-medium text-zinc-300">
                                  Branch Name
                                </label>
                                <Input
                                  type="text"
                                  required
                                  value={branchName}
                                  onChange={(e) => setBranchName(e.target.value)}
                                  placeholder="e.g. Colombo Main / Kandy"
                                />
                              </div>
                            </div>
                            <div>
                              <label className="mb-1 block text-xs font-medium text-zinc-300">
                                Bank Account Number
                              </label>
                              <Input
                                type="text"
                                required
                                value={accountNumber}
                                onChange={(e) => setAccountNumber(e.target.value)}
                                placeholder="Account number"
                                className="font-mono"
                              />
                            </div>
                          </div>
                        )}

                        <Button
                          type="submit"
                          variant="glass"
                          disabled={savingPayout}
                          className="w-full"
                        >
                          {savingPayout
                            ? "Encrypting & saving..."
                            : "Save Withdrawal Method"}
                        </Button>
                      </form>

                      {/* Request Withdrawal Card */}
                      <form
                        onSubmit={handleRequestWithdrawal}
                        className="studio-card flex flex-col justify-between space-y-4 rounded-2xl p-5"
                      >
                        <div className="space-y-4">
                          <div>
                            <h3 className="font-display text-base font-bold text-white">
                              Request Cash Withdrawal
                            </h3>
                            <p className="text-[11px] text-zinc-400">
                              Minimum withdrawal is{" "}
                              <strong className="text-white">
                                {fmtUsd(MIN_WITHDRAWAL_CENTS)}
                              </strong>{" "}
                              for both PayPal and Sri Lanka Bank Transfers.
                            </p>
                          </div>

                          <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/10 bg-black/40 p-3.5 text-xs">
                            <div>
                              <span className="text-zinc-400">Available to Withdraw</span>
                              <div className="mt-1 font-mono text-xl font-bold text-emerald-300">
                                {fmtUsd(stats.availableCents)}
                              </div>
                            </div>
                            <div>
                              <span className="text-zinc-400">In Pending Payouts</span>
                              <div className="mt-1 font-mono text-xl font-bold text-amber-300">
                                {fmtUsd(stats.pendingWithdrawalCents)}
                              </div>
                            </div>
                          </div>

                          <div>
                            <div className="mb-1.5 flex items-center justify-between text-xs">
                              <label className="font-medium text-zinc-300">
                                Amount to Withdraw (USD)
                              </label>
                              {stats.availableCents >= MIN_WITHDRAWAL_CENTS && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setWithdrawDollars(
                                      (stats.availableCents / 100).toFixed(2)
                                    )
                                  }
                                  className="font-mono text-[11px] text-cyan-300 hover:underline"
                                >
                                  Use max ({fmtUsd(stats.availableCents)})
                                </button>
                              )}
                            </div>
                            <Input
                              type="number"
                              step="0.01"
                              min="10"
                              value={withdrawDollars}
                              onChange={(e) => setWithdrawDollars(e.target.value)}
                              className="font-mono"
                            />
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Button
                            type="submit"
                            variant="gradient"
                            disabled={!stats.canWithdraw || requestingWithdraw}
                            className="w-full"
                          >
                            <Wallet className="h-4 w-4" />
                            {requestingWithdraw
                              ? "Submitting request..."
                              : `Withdraw ${
                                  Number.isFinite(Number.parseFloat(withdrawDollars))
                                    ? `$${Number.parseFloat(withdrawDollars).toFixed(2)}`
                                    : "$10.00"
                                }`}
                          </Button>
                          {!account.payoutMethod && (
                            <p className="text-center text-[11px] text-amber-300">
                              Save your PayPal or Sri Lanka Bank details on the left first.
                            </p>
                          )}
                          {account.payoutMethod &&
                            stats.availableCents < MIN_WITHDRAWAL_CENTS && (
                              <p className="text-center text-[11px] text-zinc-400">
                                You need{" "}
                                {fmtUsd(MIN_WITHDRAWAL_CENTS - stats.availableCents)} more in
                                available balance to withdraw.
                              </p>
                            )}
                        </div>
                      </form>
                    </div>

                    {/* Recent Commissions & Withdrawals */}
                    <div className="grid gap-5 lg:grid-cols-2">
                      <section className="studio-card rounded-2xl p-5">
                        <h3 className="font-display text-sm font-bold text-white">
                          Recent Cash Commissions
                        </h3>
                        <div className="mt-3 overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-zinc-400">
                              <tr>
                                <th className="py-2 pr-2">Date</th>
                                <th className="py-2 pr-2">Pack</th>
                                <th className="py-2 pr-2">Commission</th>
                                <th className="py-2">Status</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.06]">
                              {commissions.length === 0 ? (
                                <tr>
                                  <td colSpan={4} className="py-5 text-center text-zinc-500">
                                    Commissions from Money-link pack purchases appear here.
                                  </td>
                                </tr>
                              ) : (
                                commissions.map((c) => (
                                  <tr key={c.id}>
                                    <td className="py-2 pr-2 text-zinc-300">
                                      {new Date(c.createdAt).toLocaleDateString()}
                                    </td>
                                    <td className="py-2 pr-2 capitalize text-zinc-300">
                                      {c.packId ?? "Pack"} ({fmtUsd(c.saleAmountCents)})
                                    </td>
                                    <td className="py-2 pr-2 font-mono font-bold text-emerald-300">
                                      +{fmtUsd(c.commissionCents)} ({c.commissionRate}%)
                                    </td>
                                    <td className="py-2">
                                      <Badge
                                        variant={
                                          c.status === "available"
                                            ? "emerald"
                                            : c.status === "reversed"
                                              ? "magenta"
                                              : "amber"
                                        }
                                      >
                                        {c.status}
                                      </Badge>
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </section>

                      <section className="studio-card rounded-2xl p-5">
                        <h3 className="font-display text-sm font-bold text-white">
                          Withdrawal History
                        </h3>
                        <div className="mt-3 overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-white/10 text-[11px] uppercase tracking-wider text-zinc-400">
                              <tr>
                                <th className="py-2 pr-2">Date</th>
                                <th className="py-2 pr-2">Amount</th>
                                <th className="py-2 pr-2">Method</th>
                                <th className="py-2">Status</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.06]">
                              {withdrawals.length === 0 ? (
                                <tr>
                                  <td colSpan={4} className="py-5 text-center text-zinc-500">
                                    No withdrawal requests submitted yet.
                                  </td>
                                </tr>
                              ) : (
                                withdrawals.map((w) => (
                                  <tr key={w.id}>
                                    <td className="py-2 pr-2 text-zinc-300">
                                      {new Date(w.createdAt).toLocaleDateString()}
                                    </td>
                                    <td className="py-2 pr-2 font-mono font-bold text-white">
                                      {fmtUsd(w.amountCents)}
                                    </td>
                                    <td className="py-2 pr-2 text-zinc-400">
                                      {w.payoutLabel}
                                    </td>
                                    <td className="py-2">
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
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </section>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
