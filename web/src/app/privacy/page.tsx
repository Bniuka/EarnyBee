import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/cinematic/BrandLogo";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How EarnyBee collects, uses, stores, and deletes your account information and video content.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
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
            <Link href="/refund-policy" className="hover:text-white">
              Refund Policy
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-12">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-cyan-300">
          Legal · EarnyBee Studio
        </p>
        <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Privacy Policy
        </h1>
        <p className="mt-2 text-xs text-zinc-400">
          Last updated: December 16, 2026 · Applies to www.earnybee.com
        </p>

        <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              1. Information We Collect
            </h2>
            <p>
              When you create an account on EarnyBee, we collect your name,
              email address, authentication credentials, and credit/billing
              transaction history. When you submit a video, we process the
              source video, generated transcripts, and rendered vertical clips
              strictly to provide the editing service.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              2. How We Use Your Data
            </h2>
            <p>
              We use your information to authenticate your account, deliver
              4-digit email verification codes, render your requested video
              clips, track credit balances and affiliate referrals, prevent
              abuse, and provide customer support. We never sell your personal
              data or video content to third parties.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              3. Infrastructure &amp; Sub-Processors
            </h2>
            <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
              <li>
                <strong className="text-white">Supabase:</strong> User
                authentication and Postgres database with Row-Level Security.
              </li>
              <li>
                <strong className="text-white">Cloudflare R2:</strong> Private
                object storage for uploaded source videos, clips, and
                thumbnails.
              </li>
              <li>
                <strong className="text-white">PayHere (Sri Lanka):</strong>{" "}
                Secure payment gateway for processing card and mobile wallet
                transactions in LKR. EarnyBee never stores your credit or debit
                card numbers.
              </li>
              <li>
                <strong className="text-white">Resend:</strong> Transactional
                email delivery for account verification codes.
              </li>
              <li>
                <strong className="text-white">Google Gemini / Groq:</strong> AI
                transcript analysis and highlight detection.
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-white">
              4. Data Deletion &amp; Your Rights
            </h2>
            <p>
              Deleting a project inside EarnyBee immediately deletes all
              associated media files from object storage, aborts any active
              processing job, and removes all project, clip, and transcript rows
              from our database. To request full account deletion or data
              export, email{" "}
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
