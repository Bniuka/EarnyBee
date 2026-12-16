import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/cinematic/BrandLogo";

export const metadata: Metadata = {
  title: "Refund Policy",
  description:
    "EarnyBee 14-day refund policy for credit pack purchases processed through Paddle.com.",
  alternates: { canonical: "/refund-policy" },
};

export default function RefundPolicyPage() {
  return (
    <div className="min-h-screen bg-[#05060A] text-slate-200">
      <header className="border-b border-white/[0.08] bg-black/60 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-4">
          <Link href="/" aria-label="EarnyBee Home">
            <BrandLogo variant="full" size="sm" />
          </Link>
          <div className="flex items-center gap-5 text-xs font-medium text-zinc-400">
            <Link href="/pricing" className="hover:text-white">
              Pricing
            </Link>
            <Link href="/terms" className="hover:text-white">
              Terms
            </Link>
            <Link href="/privacy" className="hover:text-white">
              Privacy
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-12">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-emerald-300">
          Billing · EarnyBee Studio
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Refund Policy
        </h1>
        <p className="mt-2 text-xs text-zinc-400">
          Last updated: December 16, 2026 · Applies to all purchases on www.earnybee.com
        </p>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              1. 14-Day Refund Guarantee
            </h2>
            <p>
              All EarnyBee credit pack purchases are processed by{" "}
              <strong className="text-white">Paddle.com</strong>, our Merchant
              of Record. You are eligible to request a refund within{" "}
              <strong className="text-white">14 days</strong> of your purchase
              date in accordance with Paddle&rsquo;s Buyer Terms.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              2. How Refunds Work for Credit Packs
            </h2>
            <p>
              When a full refund is approved within 14 days of purchase, the
              payment is returned to your original payment method via Paddle and
              the corresponding purchased credits from that order are removed
              from your EarnyBee balance.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              3. Automatic Credit Refunds for Failed Renders
            </h2>
            <p>
              In addition to monetary refunds, EarnyBee never charges you for
              failed exports. If any clip fails to render due to a technical
              error, its credits are automatically refunded to your account
              balance right away, and you can re-render exported clips with
              updated captions or styling for free within 24 hours.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              4. How to Request a Refund
            </h2>
            <p>
              To request a refund, reply to your Paddle order receipt email,
              contact Paddle Buyer Support, or email us directly at{" "}
              <a
                href="mailto:binukadin2009@gmail.com"
                className="text-cyan-300 underline underline-offset-4 hover:text-cyan-200"
              >
                binukadin2009@gmail.com
              </a>{" "}
              with your order ID and account email. Approved refunds are
              typically processed within 5–10 business days depending on your
              payment provider.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
