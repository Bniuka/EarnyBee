"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import React, { useState } from "react";
import { BuyCreditsModal } from "./BuyCreditsModal";
import { formatCredits, formatResetDate, useStudio } from "./StudioContext";

const NAV_ITEMS = [
  { href: "/new", match: ["/", "/new"], label: "New Project", icon: "sparkles" },
  { href: "/pricing", match: ["/pricing"], label: "Pricing & Packs", icon: "tag" },
  { href: "/billing", match: ["/billing"], label: "Billing Ledger", icon: "receipt" },
] as const;

function NavIcon({ name }: { name: "sparkles" | "tag" | "receipt" }) {
  if (name === "sparkles") {
    return (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
      </svg>
    );
  }
  if (name === "tag") {
    return (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M7 7h.01M3 11l8.586 8.586a2 2 0 002.828 0l6.172-6.172a2 2 0 000-2.828L12 2H5a2 2 0 00-2 2v7z" />
      </svg>
    );
  }
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5h6M9 9h6M9 13h4M5 3h14a1 1 0 011 1v17l-3-2-3 2-2-1.5L10 21l-3-2-3 2V4a1 1 0 011-1z" />
    </svg>
  );
}

export function StudioShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    balance,
    isLowCredits,
    authenticated,
    openBuyCreditsModal,
  } = useStudio();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div>
        {/* Brand */}
        <Link
          href="/new"
          className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-white/[0.04]"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 via-fuchsia-500 to-amber-400 text-sm font-black text-white shadow-lg shadow-violet-500/30">
            C
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold tracking-tight text-white">
                Clipper
              </span>
              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet-300">
                Studio
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">AI Vertical Clip Engine</p>
          </div>
        </Link>

        {/* Navigation */}
        <nav className="mt-6 space-y-1">
          {NAV_ITEMS.map((item) => {
            const active = (item.match as readonly string[]).includes(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-violet-500/15 text-white ring-1 ring-violet-400/30"
                    : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                }`}
              >
                <span className={active ? "text-violet-300" : "text-zinc-500"}>
                  <NavIcon name={item.icon} />
                </span>
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Persistent Sidebar Credit Balance Card */}
      <div className="space-y-3">
        {authenticated && !balance.emailVerified && (
          <div className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 p-3 text-xs text-cyan-100">
            <div className="font-semibold text-cyan-300">
              Verify your email
            </div>
            <p className="mt-1 text-cyan-100/80">
              Confirm your email address to unlock your 100 free monthly credits.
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
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Credit Balance
            </span>
            <span className="text-sm font-bold tabular-nums text-white">
              {formatCredits(balance.totalCredits)} cr
            </span>
          </div>

          <div className="mt-3 space-y-2.5">
            {/* Free Monthly Bucket */}
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300">Free monthly</span>
                <span className="font-semibold tabular-nums text-cyan-300">
                  {formatCredits(balance.freeCredits)} cr
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-violet-400 transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.max(0, (balance.freeCredits / 100) * 100))}%`,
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
                <span className="font-semibold tabular-nums text-amber-300">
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
            className="mt-3.5 w-full rounded-xl bg-gradient-to-r from-violet-500 to-indigo-500 px-3 py-2 text-xs font-semibold text-white shadow-md shadow-violet-500/20 transition hover:brightness-110"
          >
            + Buy Credits
          </button>

          {!authenticated && (
            <p className="mt-2 text-center text-[10px] text-zinc-500">
              Preview mode · 100 free monthly cr
            </p>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="studio-bg-glow flex min-h-screen bg-[#08090d] text-zinc-100">
      {/* Desktop Sidebar */}
      <aside className="hidden w-72 shrink-0 border-r border-white/[0.07] bg-[#0b0c12]/90 lg:sticky lg:top-0 lg:block lg:h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Header */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/[0.07] bg-[#0b0c12]/90 px-4 py-3 backdrop-blur-md lg:hidden">
          <Link href="/new" className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-amber-400 text-xs font-black text-white">
              C
            </div>
            <span className="font-bold text-white">Clipper</span>
          </Link>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openBuyCreditsModal()}
              className="rounded-lg border border-violet-400/30 bg-violet-500/15 px-2.5 py-1.5 text-xs font-semibold tabular-nums text-violet-200"
            >
              {formatCredits(balance.totalCredits)} cr
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-300"
              aria-label="Toggle menu"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="fixed inset-0 z-40 bg-black/70 lg:hidden" onClick={() => setMobileMenuOpen(false)}>
            <div
              className="h-full w-72 border-r border-white/10 bg-[#0b0c12]"
              onClick={(e) => e.stopPropagation()}
            >
              {sidebarContent}
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          {children}
        </main>
      </div>

      <BuyCreditsModal />
    </div>
  );
}
