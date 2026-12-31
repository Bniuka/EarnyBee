"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React, { useState } from "react";
import { motion } from "framer-motion";
import {
  BadgeDollarSign,
  Clapperboard,
  LayoutGrid,
  LogIn,
  LogOut,
  Menu,
  ReceiptText,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { BrandLogo } from "@/components/cinematic/BrandLogo";
import { StudioBackdrop } from "@/components/cinematic/StudioBackdrop";
import {
  clearRememberMePreference,
  createBrowserSupabaseClient,
} from "@/lib/supabase/client";
import { clearSecurityPinVerification } from "@/lib/auth/security-pin";
import { BuyCreditsModal } from "./BuyCreditsModal";
import { useIsFriendPrankUser } from "./FriendPrankOverlay";
import { SecurityPinGate } from "./SecurityPinModal";
import { formatCredits, formatResetDate, useStudio } from "./StudioContext";
import {
  VideoGenerationCinematicModal,
  VideoGenerationNoticeBanner,
} from "./VideoGenerationNoticeBanner";

const NAV_ITEMS = [
  {
    href: "/dashboard",
    match: ["/dashboard", "/projects"],
    label: "Dashboard",
    icon: LayoutGrid,
    badge: null,
  },
  {
    href: "/new",
    match: ["/new"],
    label: "New Project",
    icon: Sparkles,
    badge: null,
  },
  {
    href: "/viral-montage",
    match: ["/viral-montage"],
    label: "Viral Montage",
    icon: Clapperboard,
    badge: "NEW",
  },
  {
    href: "/affiliate",
    match: ["/affiliate"],
    label: "Affiliate",
    icon: BadgeDollarSign,
    badge: null,
  },
  {
    href: "/pricing",
    match: ["/pricing"],
    label: "Pricing & Packs",
    icon: Tag,
    badge: null,
  },
  {
    href: "/billing",
    match: ["/billing"],
    label: "Billing Ledger",
    icon: ReceiptText,
    badge: null,
  },
] as const;

export function StudioShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    balance,
    isLowCredits,
    authenticated,
    openBuyCreditsModal,
    refreshBalance,
  } = useStudio();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isFriendPrankUser = useIsFriendPrankUser();

  const handleSignOut = async () => {
    clearSecurityPinVerification();
    clearRememberMePreference();
    const sb = createBrowserSupabaseClient();
    if (sb) {
      await sb.auth.signOut();
    }
    await refreshBalance();
    router.push("/");
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        {/* Brand */}
        <Link
          href="/"
          className="flex items-center rounded-xl px-2 py-2 transition hover:bg-white/[0.04]"
        >
          <BrandLogo variant="lockup" size="sm" />
        </Link>

        {isFriendPrankUser && (
          <div className="mt-2.5 rounded-xl border border-amber-400/40 bg-gradient-to-r from-amber-500/20 via-yellow-500/15 to-amber-700/20 px-3 py-2 text-xs shadow-[0_0_20px_rgba(245,158,11,0.18)]">
            <div className="flex items-center gap-1.5 font-extrabold text-amber-300">
              <span>💩</span>
              <span>EarnyPoop VIP</span>
            </div>
            <p className="mt-0.5 text-[11px] font-medium text-amber-100/80">
              Certified Poop Creator™
            </p>
          </div>
        )}

        {/* Navigation with glowing active pill */}
        <nav className="mt-6 space-y-1.5" aria-label="Studio navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.match.some(
              (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
            );
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active ? "text-white" : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebarActiveGlow"
                    transition={{ type: "spring", stiffness: 380, damping: 30 }}
                    className="absolute inset-0 rounded-xl bg-gradient-to-r from-[#7C3AED]/25 via-[#EC4899]/15 to-transparent ring-1 ring-violet-400/45 shadow-[0_0_24px_rgba(124,58,237,0.3)]"
                  />
                )}
                <Icon
                  className={`relative z-10 h-4 w-4 ${
                    active ? "text-violet-300" : "text-zinc-500"
                  }`}
                />
                <span className="relative z-10 flex-1">{item.label}</span>
                {item.badge && (
                  <span className="relative z-10 rounded-full bg-pink-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-pink-300 ring-1 ring-pink-400/40">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Persistent Sidebar Credit Balance Card */}
      <div className="space-y-3">
        {authenticated && !balance.emailVerified && (
          <div className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 p-3 text-xs text-cyan-100">
            <div className="font-semibold text-cyan-300">Verify your email</div>
            <p className="mt-1 text-cyan-100/80">
              Confirm your email address to unlock your 400 free monthly credits.
            </p>
          </div>
        )}

        {isLowCredits && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <span>⚠</span> Low credit balance
            </div>
            <p className="mt-1 text-amber-200/80">
              You have {formatCredits(balance.totalCredits)} cr remaining. Top up to
              keep exporting without interruption.
            </p>
          </div>
        )}

        <div className="studio-card rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
              Credit Balance
            </span>
            <span className="font-mono text-sm font-bold tabular-nums text-white">
              {formatCredits(balance.totalCredits)} cr
            </span>
          </div>

          <div className="mt-3 space-y-2.5">
            {/* Free Monthly Bucket */}
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300">Free monthly</span>
                <span className="font-mono font-semibold tabular-nums text-cyan-300">
                  {formatCredits(balance.freeCredits)} cr
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#22D3EE] to-[#7C3AED] transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(0, (balance.freeCredits / 400) * 100))}%`,
                  }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-zinc-500">
                Resets {formatResetDate(balance.freeCreditsResetAt)} · no rollover
              </p>
            </div>

            {/* Purchased Bucket */}
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300">Purchased</span>
                <span className="font-mono font-semibold tabular-nums text-amber-300">
                  {formatCredits(balance.purchasedCredits)} cr
                </span>
              </div>
              <p className="mt-1 text-[11px] text-zinc-500">
                {balance.canUnlock1080p
                  ? "Never expires · 1080p & no watermark"
                  : "Buy a pack to unlock 1080p & no watermark"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => openBuyCreditsModal()}
            className="btn-sheen mt-3.5 w-full rounded-xl bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] px-3 py-2 text-xs font-bold text-white shadow-md shadow-violet-500/25 transition hover:brightness-110"
          >
            + Buy Credits
          </button>

          <div className="mt-3 border-t border-white/[0.07] pt-2.5">
            {authenticated ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] font-medium text-zinc-400 transition hover:bg-white/5 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            ) : (
              <Link
                href="/auth"
                className="flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] font-medium text-violet-300 transition hover:bg-white/5 hover:text-white"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign in · Preview mode
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="relative flex min-h-screen bg-[#05060A] text-zinc-100">
      <StudioBackdrop />

      {/* Desktop Sidebar */}
      <aside className="relative z-20 hidden w-72 shrink-0 border-r border-white/[0.08] bg-[#080910]/85 backdrop-blur-xl lg:sticky lg:top-0 lg:block lg:h-screen">
        {sidebarContent}
      </aside>

      {/* Main Column */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/[0.08] bg-[#080910]/85 px-4 py-3 backdrop-blur-xl lg:hidden">
          <Link href="/" className="flex items-center gap-2">
            <BrandLogo variant="full" size="sm" />
          </Link>
          <div className="flex items-center gap-2">
            {!authenticated && (
              <Link
                href="/auth"
                className="rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1.5 text-xs font-semibold text-zinc-100 transition hover:bg-white/15"
              >
                Log In
              </Link>
            )}
            <button
              type="button"
              onClick={() => openBuyCreditsModal()}
              className="rounded-lg border border-violet-400/35 bg-violet-500/15 px-2.5 py-1.5 font-mono text-xs font-semibold tabular-nums text-violet-200"
            >
              {formatCredits(balance.totalCredits)} cr
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-300"
              aria-label="Toggle menu"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/75 backdrop-blur-xs lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div
              className="h-full w-72 border-r border-white/10 bg-[#080910]"
              onClick={(e) => e.stopPropagation()}
            >
              {sidebarContent}
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          <VideoGenerationNoticeBanner />
          {children}
        </main>
      </div>

      <BuyCreditsModal />
      <VideoGenerationCinematicModal />
      <SecurityPinGate />
    </div>
  );
}
