"use client";

import { useState } from "react";
import { type CreditPack } from "@/lib/pricing";
import { formatCredits, formatUsd, useStudio } from "./StudioContext";

export function BuyCreditsModal() {
  const {
    buyModal,
    closeBuyCreditsModal,
    creditPacks,
    balance,
    authenticated,
  } = useStudio();
  const [submittingPackId, setSubmittingPackId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "info" | "success" | "error";
    text: string;
    checkoutUrl?: string | null;
  } | null>(null);

  if (!buyModal.open) return null;

  const recommendedPackId =
    buyModal.preselectedPackId ??
    (buyModal.shortfall
      ? creditPacks.find((p) => p.credits >= (buyModal.shortfall ?? 0))?.id ??
        "pro"
      : "creator");

  const handleCheckout = async (pack: CreditPack) => {
    setSubmittingPackId(pack.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/payments/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pack_id: pack.id,
          return_url:
            typeof window !== "undefined"
              ? `${window.location.origin}/billing?checkout=complete`
              : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "error",
          text:
            data.message ??
            (res.status === 401
              ? "Sign in first to purchase credits."
              : "Could not start checkout."),
        });
        return;
      }

      if (data.provider === "payhere" && data.actionUrl && data.fields) {
        setFeedback({
          type: "success",
          text: `Redirecting to PayHere secure checkout (LKR ${data.amountFormatted})...`,
        });
        const form = document.createElement("form");
        form.method = "POST";
        form.action = String(data.actionUrl);
        form.style.display = "none";
        for (const [key, val] of Object.entries(
          data.fields as Record<string, string>
        )) {
          const input = document.createElement("input");
          input.type = "hidden";
          input.name = key;
          input.value = String(val);
          form.appendChild(input);
        }
        document.body.appendChild(form);
        form.submit();
      } else if (data.checkoutUrl) {
        setFeedback({
          type: "success",
          text: "Checkout ready! Opening secure checkout...",
          checkoutUrl: data.checkoutUrl,
        });
        window.open(data.checkoutUrl, "_blank", "noopener,noreferrer");
      } else {
        setFeedback({
          type: "info",
          text:
            data.message ??
            "PayHere checkout is not connected yet. Add PAYHERE_MERCHANT_ID and PAYHERE_MERCHANT_SECRET in Vercel to enable checkout.",
        });
      }
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Network error starting checkout.",
      });
    } finally {
      setSubmittingPackId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="buy-credits-title"
    >
      <div className="studio-card relative w-full max-w-3xl overflow-hidden rounded-2xl p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-300">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              Secure PayHere Checkout (LKR · Cards, FriMi, Genie, LankaQR)
            </div>
            <h2
              id="buy-credits-title"
              className="mt-3 text-2xl font-semibold tracking-tight text-white"
            >
              Top up never-expiring credits
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              Purchased credits never expire, remove watermarks, unlock 1080p Full HD,
              and stack on top of your 400 free monthly credits.
            </p>
          </div>
          <button
            type="button"
            onClick={closeBuyCreditsModal}
            className="rounded-lg border border-white/10 bg-white/5 p-2 text-zinc-400 transition hover:bg-white/10 hover:text-white"
            aria-label="Close buy credits modal"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {buyModal.shortfall && buyModal.shortfall > 0 ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            <span>
              You need{" "}
              <strong className="font-semibold text-white">
                {formatCredits(buyModal.shortfall)} more credits
              </strong>{" "}
              to complete this action. Current balance:{" "}
              <span className="tabular-nums">
                {formatCredits(balance.freeCredits)} free +{" "}
                {formatCredits(balance.purchasedCredits)} purchased
              </span>
              .
            </span>
          </div>
        ) : buyModal.reason ? (
          <div className="mt-4 rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-sm text-violet-200">
            {buyModal.reason}
          </div>
        ) : null}

        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {creditPacks.map((pack) => {
            const isRecommended = pack.id === recommendedPackId;
            const perCreditCents = pack.priceCents / pack.credits;
            return (
              <div
                key={pack.id}
                className={`relative flex flex-col justify-between rounded-xl p-5 transition ${
                  pack.isBestValue || isRecommended
                    ? "studio-card-highlight"
                    : "border border-white/10 bg-white/[0.03] hover:border-white/20"
                }`}
              >
                {pack.isBestValue && (
                  <span className="absolute -top-2.5 right-4 rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-500 px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-white shadow-lg">
                    BEST VALUE
                  </span>
                )}
                <div>
                  <div className="flex items-baseline justify-between">
                    <h3 className="text-base font-semibold text-white">
                      {pack.name}
                    </h3>
                    <span className="text-xl font-bold tabular-nums text-white">
                      {formatUsd(pack.priceCents)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-baseline gap-1.5">
                    <span className="text-3xl font-bold tabular-nums text-violet-300">
                      {pack.credits.toLocaleString()}
                    </span>
                    <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                      credits
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">
                    ${(perCreditCents / 100).toFixed(3)} / credit · placeholder price
                  </p>
                  <ul className="mt-4 space-y-1.5 text-xs text-zinc-300">
                    {pack.features.slice(0, 3).map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <span className="mt-0.5 text-emerald-400">✓</span>
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={submittingPackId !== null}
                  onClick={() => void handleCheckout(pack)}
                  className={`mt-5 w-full rounded-lg px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50 ${
                    pack.isBestValue || isRecommended
                      ? "bg-gradient-to-r from-violet-500 to-indigo-500 text-white shadow-lg shadow-violet-500/25 hover:brightness-110"
                      : "border border-white/15 bg-white/10 text-white hover:bg-white/15"
                  }`}
                >
                  {submittingPackId === pack.id
                    ? "Starting sandbox checkout..."
                    : `Buy ${pack.name} (${formatUsd(pack.priceCents)})`}
                </button>
              </div>
            );
          })}
        </div>

        {!authenticated && (
          <p className="mt-4 text-xs text-amber-300/90">
            Note: You are currently viewing in preview mode (unauthenticated). Sign in with
            Supabase Auth to attach sandbox purchases to your ledger.
          </p>
        )}

        {feedback && (
          <div
            className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
              feedback.type === "error"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                : feedback.type === "success"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                  : "border-cyan-500/30 bg-cyan-500/10 text-cyan-100"
            }`}
          >
            <p>{feedback.text}</p>
            {feedback.checkoutUrl && (
              <a
                href={feedback.checkoutUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-block font-semibold underline"
              >
                Open Paddle Sandbox Checkout →
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
