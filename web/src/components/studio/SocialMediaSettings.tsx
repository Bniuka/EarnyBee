"use client";

import Link from "next/link";
import { ArrowRight, Download, Share2, Smartphone, Sparkles } from "lucide-react";
import { PageTransition } from "@/components/cinematic/PageTransition";

export function SocialMediaSettings() {
  return (
    <PageTransition>
      <div className="mx-auto max-w-3xl space-y-6 pb-10">
        <header>
          <h1 className="font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
            1-Tap Share &amp; Post
          </h1>
          <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
            No account linking, no passwords, and no API tokens needed. Share
            any exported clip straight to Instagram Reels, YouTube Shorts, or
            TikTok.
          </p>
        </header>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300 ring-1 ring-violet-400/30">
              <Smartphone className="h-5 w-5" />
            </div>
            <h2 className="mt-4 font-display text-base font-bold text-white">
              On Mobile
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Tap <strong className="text-white">Share</strong> on any clip to
              copy your AI title + 25 hashtags and open your phone&apos;s native
              share sheet directly into Instagram Reels, YouTube Shorts, or
              TikTok.
            </p>
          </div>

          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0D16]/90 p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300 ring-1 ring-violet-400/30">
              <Download className="h-5 w-5" />
            </div>
            <h2 className="mt-4 font-display text-base font-bold text-white">
              On Desktop
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-zinc-400">
              Click <strong className="text-white">Share</strong> on any clip to
              download the MP4, copy the AI title + 25 real hashtags, and open
              the upload page in one click.
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-4 rounded-2xl border border-violet-500/30 bg-[#0B0D16]/90 p-5 text-center sm:flex-row sm:p-6 sm:text-left">
          <div className="flex items-center gap-3">
            <span className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/35 sm:flex">
              <Sparkles className="h-5 w-5" />
            </span>
            <div>
              <h3 className="font-display text-base font-bold text-white">
                Ready to share your clips?
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                Open any project in your Dashboard and click Share on an
                exported clip.
              </p>
            </div>
          </div>

          <Link
            href="/dashboard"
            className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-500 sm:w-auto"
          >
            <Share2 className="h-4 w-4" />
            Go to Projects
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </PageTransition>
  );
}
