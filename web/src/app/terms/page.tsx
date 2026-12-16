import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/cinematic/BrandLogo";

export const metadata: Metadata = {
  title: "Terms of Service",
  description:
    "Terms of Service governing your use of EarnyBee Studio, credit packs, billing through Paddle, and content rights.",
  alternates: { canonical: "/terms" },
};

export default function TermsPage() {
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
            <Link href="/privacy" className="hover:text-white">
              Privacy
            </Link>
            <Link href="/refund-policy" className="hover:text-white">
              Refund Policy
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-12">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-amber-300">
          Legal · EarnyBee Studio
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Terms of Service
        </h1>
        <p className="mt-2 text-xs text-zinc-400">
          Last updated: December 16, 2026 · Applies to www.earnybee.com
        </p>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              1. Acceptance of Terms
            </h2>
            <p>
              By accessing or using EarnyBee (&ldquo;EarnyBee&rdquo;,
              &ldquo;we&rdquo;, &ldquo;us&rdquo;) at{" "}
              <span className="text-white">https://www.earnybee.com</span>, you
              agree to be bound by these Terms of Service. If you do not agree,
              do not use the service.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              2. Description of Service
            </h2>
            <p>
              EarnyBee is a cloud-based AI video editing studio that helps
              creators analyze long-form videos, detect high-retention moments,
              generate 9:16 vertical short-form clips with automated reframing
              and kinetic captions, and export rendered videos.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              3. Accounts, Credits &amp; Pricing
            </h2>
            <p>
              Verified accounts receive 400 free monthly credits (resetting each
              month without rollover). You may also purchase one-time,
              never-expiring credit packs (Starter: 1,000 credits for $9 USD;
              Creator: 2,500 credits for $19 USD; Pro: 5,000 credits for $29
              USD). Purchased credits unlock watermark-free exports and 1080p
              Full HD rendering.
            </p>
            <p>
              Credits are only consumed as each exported clip finishes rendering.
              If a clip fails to render due to a system error, its reserved
              credits are refunded automatically.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              4. Payments &amp; Billing (PayHere)
            </h2>
            <p>
              All payments on EarnyBee are securely processed in Sri Lankan
              Rupees (LKR) through{" "}
              <strong className="text-white">PayHere</strong> (Central Bank
              approved Sri Lankan payment gateway supporting Visa, Mastercard,
              American Express, FriMi, Genie, and LankaQR). Prices displayed in
              USD are converted to LKR at checkout. Refunds and disputes are
              handled in accordance with our{" "}
              <Link
                href="/refund-policy"
                className="text-cyan-300 underline underline-offset-4 hover:text-cyan-200"
              >
                Refund Policy
              </Link>
              .
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              5. Content Ownership &amp; Acceptable Use
            </h2>
            <p>
              You retain full ownership of all videos you upload and all clips
              exported through EarnyBee. You represent and warrant that you own
              or hold valid rights/permission to process any video submitted via
              file upload, Google Drive, or public YouTube URL.
            </p>
            <p>
              You agree not to use EarnyBee to infringe copyrights, distribute
              illegal or harmful material, abuse free credit quotas via multiple
              fake accounts, or attempt to disrupt our infrastructure.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              6. Project Deletion &amp; Data Retention
            </h2>
            <p>
              You may delete any project at any time from your EarnyBee
              dashboard. Deleting a project permanently removes its associated
              source video, rendered clips, previews, thumbnails, and transcript
              records from our storage and database systems.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              7. Limitation of Liability &amp; Contact
            </h2>
            <p>
              EarnyBee is provided &ldquo;as is&rdquo; without warranties of any
              kind. To the maximum extent permitted by law, our liability is
              limited to the amount you paid for EarnyBee credit packs during
              the 12 months preceding a claim.
            </p>
            <p>
              For support or legal inquiries, contact{" "}
              <a
                href="mailto:binukadin2009@gmail.com"
                className="text-cyan-300 underline underline-offset-4 hover:text-cyan-200"
              >
                binukadin2009@gmail.com
              </a>
              .
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
