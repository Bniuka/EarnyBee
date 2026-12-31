"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crop,
  Flame,
  Heart,
  Lightbulb,
  Menu,
  Play,
  Sparkles,
  Subtitles,
  Video,
  X,
} from "lucide-react";
import { AnimatedCounter } from "@/components/cinematic/AnimatedCounter";
import { BrandLogo } from "@/components/cinematic/BrandLogo";
import { HeroTimelineDemo } from "@/components/cinematic/HeroTimelineDemo";
import { MagneticButton } from "@/components/cinematic/MagneticButton";
import { ScoreRing } from "@/components/cinematic/ScoreRing";
import { ScrollStorySection } from "@/components/cinematic/ScrollStorySection";
import { SmoothScrollProvider } from "@/components/cinematic/SmoothScrollProvider";
import { SpotlightCard } from "@/components/cinematic/SpotlightCard";
import { StudioBackdrop } from "@/components/cinematic/StudioBackdrop";
import { ReframeLayoutLandingSection } from "@/components/studio/ReframeLayoutShowcase";
import {
  SecurityPinModal,
  useSecurityPinEmail,
} from "@/components/studio/SecurityPinModal";
import {
  formatUsd,
  useStudio,
} from "@/components/studio/StudioContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  clearSecurityPinVerification,
  markSecurityPinVerified,
} from "@/lib/auth/security-pin";

const HERO_WORDS = [
  "Turn",
  "long",
  "videos",
  "into",
  "cinematic",
  "viral",
  "shorts.",
];

const FEATURES = [
  {
    title: "Exciting Moments & Reveals",
    description:
      "Detects energy spikes, shocking stats, and bold contrarian claims that stop thumbs in the first 1.7 seconds.",
    icon: Flame,
    badge: "Exciting",
    badgeVariant: "amber" as const,
    spotlight: "rgba(245, 158, 11, 0.22)",
    span: "md:col-span-2",
  },
  {
    title: "Moral & Life Lessons",
    description:
      "Extracts timeless wisdom, actionable frameworks, and quotable takeaways — complete with a one-line moral summary.",
    icon: Lightbulb,
    badge: "Life Lesson",
    badgeVariant: "violet" as const,
    spotlight: "rgba(124, 58, 237, 0.24)",
    span: "md:col-span-2",
  },
  {
    title: "Emotional Stories",
    description:
      "Finds vulnerable turning points and full story arcs with setup, tension, and payoff — never cut mid-sentence.",
    icon: Heart,
    badge: "Emotional",
    badgeVariant: "magenta" as const,
    spotlight: "rgba(236, 72, 153, 0.22)",
    span: "md:col-span-2",
  },
  {
    title: "Word-by-Word Auto Captions",
    description:
      "Animated ASS subtitles synced to every spoken syllable, paired with a punchy Hook Banner and 5 studio caption presets.",
    icon: Subtitles,
    badge: "Kinetic Type",
    badgeVariant: "cyan" as const,
    spotlight: "rgba(34, 211, 238, 0.22)",
    span: "md:col-span-3",
  },
  {
    title: "9:16 Active-Speaker Reframe",
    description:
      "Face-tracking smart crop keeps the speaker dead-center in vertical 1080×1920 with broadcast -16 LUFS audio & ducked music.",
    icon: Crop,
    badge: "Smart 9:16",
    badgeVariant: "violet" as const,
    spotlight: "rgba(124, 58, 237, 0.22)",
    span: "md:col-span-3",
  },
  {
    title: "Multi-Video Viral Montage Maker",
    description:
      "Paste several YouTube links at once — AI captures luxury, calm nature, happy, or hustle scenes across every video, smart-crops each shot, and stitches viral 20s edits with quotes & music.",
    icon: Video,
    badge: "New Mode",
    badgeVariant: "magenta" as const,
    spotlight: "rgba(236, 72, 153, 0.26)",
    span: "md:col-span-6",
  },
];

interface ShowcaseClip {
  id: string;
  category: "Exciting" | "Life Lesson" | "Emotional" | "Funny";
  variant: "amber" | "violet" | "magenta" | "cyan";
  accent: string;
  score: number;
  duration: string;
  source: string;
  hookTitle: string;
  moral: string;
  captionLine: string;
  highlightWord: string;
}

const SHOWCASE_CLIPS: ShowcaseClip[] = [
  {
    id: "sc-1",
    category: "Exciting",
    variant: "amber",
    accent: "#F59E0B",
    score: 97,
    duration: "39s",
    source: "Creator Lab #88",
    hookTitle: "Phone-Shot Videos Beat $20K Studio Rigs by 38%",
    moral: "Fix your first 3 seconds before spending another dollar on gear.",
    captionLine: "OVERLY POLISHED FRAMES TRIGGER OUR",
    highlightWord: "AD-BLOCKER",
  },
  {
    id: "sc-2",
    category: "Life Lesson",
    variant: "violet",
    accent: "#7C3AED",
    score: 95,
    duration: "41s",
    source: "Founder Diary #41",
    hookTitle: "The Billionaire Who Hadn't Had a Calm Sunday in 10 Years",
    moral: "Never envy an outcome unless you'd trade the hidden stress too.",
    captionLine: "DEFINE YOUR OWN",
    highlightWord: "SCOREBOARD",
  },
  {
    id: "sc-3",
    category: "Emotional",
    variant: "magenta",
    accent: "#EC4899",
    score: 94,
    duration: "43s",
    source: "Deep Focus #142",
    hookTitle: "Sitting in My Parked Car for 3 Hours After Losing Everything",
    moral: "Your net worth is never your self-worth.",
    captionLine: "I MARRIED YOU, NOT YOUR",
    highlightWord: "COMPANY",
  },
  {
    id: "sc-4",
    category: "Funny",
    variant: "cyan",
    accent: "#22D3EE",
    score: 91,
    duration: "38s",
    source: "Sand Hill Stories",
    hookTitle: "How I Pitched a Static Figma JPEG to a Top VC Firm",
    moral: "Never fake a demo — unless your recovery is funnier than your code.",
    captionLine: "ZERO-NETWORK EDGE",
    highlightWord: "ARCHITECTURE",
  },
];

const FAQS = [
  {
    q: "How do EarnyBee credits work?",
    a: "Every verified account gets 400 free credits every month (resets monthly, no rollover). Videos up to 30 minutes analyze for free. You preview low-res clips first and pay only for the exact clips you choose to export — with 10% off at 20+ clips and 20% off at 50 clips.",
  },
  {
    q: "Do purchased credits expire or cancel my monthly free credits?",
    a: "Never. Purchased credits never expire, they unlock 1080p Full HD and remove watermarks, and you still keep receiving your 400 free monthly credits every month. We always spend expiring free credits first.",
  },
  {
    q: "What if EarnyBee finds fewer strong moments than I asked for?",
    a: "You never pay for weak filler. If you asked for 20 clips and we find 14 strong moments, we tell you clearly and charge only for the exact clips you tick at Export.",
  },
  {
    q: "What happens if a clip fails to render or I want to change captions?",
    a: "Credits are consumed one clip at a time as each finishes. If any clip fails, its credits refund automatically once. After export, you can edit captions or style and re-render for free for 24 hours as long as start/end timestamps stay the same.",
  },
  {
    q: "Which video sources are supported?",
    a: "Paste any public YouTube link or Twitch VOD/Clip URL, pick a long video from Google Drive, or upload MP4/MOV/WebM/MKV files up to 10 minutes directly. You must own the content or have permission to use it.",
  },
];

export function EarnyBeeLanding() {
  const router = useRouter();
  const reduced = useReducedMotion();
  const { creditPacks, openBuyCreditsModal, authenticated } = useStudio();
  const pinEmail = useSecurityPinEmail();

  const [heroUrl, setHeroUrl] = useState("");
  const [heroSubmitting, setHeroSubmitting] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showcaseIndex, setShowcaseIndex] = useState(0);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const [pinModalTarget, setPinModalTarget] = useState<string | null>(null);

  const handleProtectedNavClick = (
    targetPath: string,
    e?: React.MouseEvent
  ) => {
    if (pinEmail) {
      e?.preventDefault();
      setMobileNavOpen(false);
      clearSecurityPinVerification();
      setPinModalTarget(targetPath);
      return;
    }
    setMobileNavOpen(false);
  };

  const handleHeroSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (heroSubmitting) return;
    const trimmed = heroUrl.trim();
    const studioTarget = trimmed
      ? `/new?url=${encodeURIComponent(trimmed)}`
      : "/new";

    if (!authenticated) {
      setHeroSubmitting(true);
      router.push(`/auth?mode=signup&next=${encodeURIComponent(studioTarget)}`);
      return;
    }

    if (pinEmail) {
      clearSecurityPinVerification();
      setPinModalTarget(studioTarget);
      return;
    }

    setHeroSubmitting(true);
    router.push(studioTarget);
  };

  const nextSlide = () =>
    setShowcaseIndex((i) => (i + 1) % SHOWCASE_CLIPS.length);
  const prevSlide = () =>
    setShowcaseIndex((i) => (i - 1 + SHOWCASE_CLIPS.length) % SHOWCASE_CLIPS.length);

  return (
    <SmoothScrollProvider>
      <div className="relative min-h-screen bg-[#05060A] text-slate-100">
        <StudioBackdrop showParticles />

        {/* ================================================================ */}
        {/* FLOATING GLASS NAVBAR                                            */}
        {/* ================================================================ */}
        <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#05060A]/92">
          <div className="mx-auto flex h-18 max-w-7xl items-center justify-between px-4 sm:px-6">
            <Link href="/" aria-label="EarnyBee Home">
              <BrandLogo variant="full" size="md" />
            </Link>

            <nav className="hidden items-center gap-6 text-sm font-medium text-zinc-300 lg:flex">
              <a href="#how-it-works" className="whitespace-nowrap transition hover:text-white">
                How it works
              </a>
              <a href="#features" className="whitespace-nowrap transition hover:text-white">
                Features
              </a>
              <a href="#ai-reframe" className="whitespace-nowrap transition hover:text-white">
                AI Reframe
              </a>
              <a href="#showcase" className="whitespace-nowrap transition hover:text-white">
                Showcase
              </a>
              <a href="#pricing" className="whitespace-nowrap transition hover:text-white">
                Pricing
              </a>
              <a href="#faq" className="whitespace-nowrap transition hover:text-white">
                FAQ
              </a>
            </nav>

            <div className="hidden items-center gap-2.5 lg:flex">
              {authenticated ? (
                <Link
                  href="/dashboard"
                  onClick={(e) => handleProtectedNavClick("/dashboard", e)}
                >
                  <MagneticButton>
                    <Button variant="gradient" size="sm">
                      Open Studio Dashboard
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </MagneticButton>
                </Link>
              ) : (
                <>
                  <Link href="/auth">
                    <Button variant="glass" size="sm">
                      Log In
                    </Button>
                  </Link>
                  <Link href="/auth?mode=signup">
                    <MagneticButton>
                      <Button variant="gradient" size="sm">
                        Sign Up Free
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    </MagneticButton>
                  </Link>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 lg:hidden">
              {authenticated ? (
                <Link
                  href="/dashboard"
                  onClick={(e) => handleProtectedNavClick("/dashboard", e)}
                >
                  <Button variant="gradient" size="sm">
                    Dashboard
                  </Button>
                </Link>
              ) : (
                <>
                  <Link href="/auth">
                    <Button variant="glass" size="sm">
                      Log In
                    </Button>
                  </Link>
                  <Link href="/auth?mode=signup">
                    <Button variant="gradient" size="sm">
                      Sign Up
                    </Button>
                  </Link>
                </>
              )}
              <button
                type="button"
                onClick={() => setMobileNavOpen((v) => !v)}
                aria-label="Toggle navigation menu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-white/12 bg-white/5 text-zinc-200"
              >
                {mobileNavOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </button>
            </div>
          </div>

          {mobileNavOpen && (
            <div className="border-t border-white/10 bg-[#080a12]/98 px-4 py-4 lg:hidden">
              <div className="flex flex-col gap-3 text-sm font-medium text-zinc-200">
                <a href="#how-it-works" onClick={() => setMobileNavOpen(false)}>
                  How it works
                </a>
                <a href="#features" onClick={() => setMobileNavOpen(false)}>
                  Features
                </a>
                <a href="#ai-reframe" onClick={() => setMobileNavOpen(false)}>
                  AI Reframe
                </a>
                <a href="#showcase" onClick={() => setMobileNavOpen(false)}>
                  Showcase
                </a>
                <a href="#pricing" onClick={() => setMobileNavOpen(false)}>
                  Pricing
                </a>
                <a href="#faq" onClick={() => setMobileNavOpen(false)}>
                  FAQ
                </a>
                {authenticated ? (
                  <div className="mt-2 border-t border-white/10 pt-3">
                    <Link
                      href="/dashboard"
                      onClick={(e) => handleProtectedNavClick("/dashboard", e)}
                    >
                      <Button variant="gradient" className="w-full">
                        Open Studio Dashboard
                      </Button>
                    </Link>
                  </div>
                ) : (
                  <div className="mt-2 grid grid-cols-2 gap-2 border-t border-white/10 pt-3">
                    <Link href="/auth" onClick={() => setMobileNavOpen(false)}>
                      <Button variant="glass" className="w-full">
                        Log In
                      </Button>
                    </Link>
                    <Link
                      href="/auth?mode=signup"
                      onClick={() => setMobileNavOpen(false)}
                    >
                      <Button variant="gradient" className="w-full">
                        Sign Up Free
                      </Button>
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}
        </header>

        <main className="relative z-10">
          {/* ============================================================== */}
          {/* HERO SECTION                                                   */}
          {/* ============================================================== */}
          <section className="relative pt-14 pb-20 sm:pt-20 sm:pb-28">
            <div className="mx-auto max-w-7xl px-4 sm:px-6">
              {/* Studio letterbox status pill */}
              <div className="flex justify-center">
                <div className="inline-flex items-center gap-2.5 rounded-full border border-white/12 bg-[#0d101b]/90 px-4 py-1.5">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400 shadow-[0_0_12px_#F59E0B]" />
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-300">
                    EARNYBEE STUDIO · 400 FREE CREDITS EVERY MONTH
                  </span>
                </div>
              </div>

              {/* Word-by-word animated headline */}
              <h1 className="mx-auto mt-7 max-w-4xl text-center font-display text-4xl font-bold leading-[1.04] tracking-[-0.035em] text-white sm:text-6xl lg:text-[4.65rem]">
                {HERO_WORDS.map((word, idx) => {
                  const isGradient = idx >= 4;
                  return (
                    <motion.span
                      key={`${word}-${idx}`}
                      initial={
                        reduced
                          ? undefined
                          : { opacity: 0, y: 24, filter: "blur(8px)" }
                      }
                      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                      transition={{
                        delay: idx * 0.065,
                        duration: 0.55,
                        ease: [0.16, 1, 0.3, 1],
                      }}
                      className={`mr-[0.26em] inline-block ${
                        isGradient ? "text-gradient-studio" : ""
                      }`}
                    >
                      {word}
                    </motion.span>
                  );
                })}
              </h1>

              <motion.p
                initial={reduced ? undefined : { opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.45, duration: 0.5 }}
                className="mx-auto mt-6 max-w-2xl text-center text-base leading-relaxed text-zinc-400 sm:text-lg"
              >
                Drop a YouTube link, Twitch VOD/Clip, or video. EarnyBee finds the highest-retention
                hooks, life lessons, and emotional peaks, reframes to 9:16 with
                kinetic captions, and charges you{" "}
                <strong className="font-semibold text-zinc-100">
                  only for the clips you export
                </strong>
                .
              </motion.p>

              {/* Glowing "Paste your YouTube or Twitch link" Input Bar */}
              <motion.form
                onSubmit={handleHeroSubmit}
                initial={reduced ? undefined : { opacity: 0, y: 18, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ delay: 0.55, duration: 0.5 }}
                className="mx-auto mt-9 max-w-2xl"
              >
                <div className="relative">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-4 rounded-3xl opacity-80"
                    style={{
                      background:
                        "radial-gradient(60% 80% at 50% 50%, rgba(124,58,237,0.32), rgba(236,72,153,0.16) 50%, transparent 78%)",
                    }}
                  />
                  <div className="gradient-border-box relative">
                    <div className="flex flex-col gap-2 rounded-[calc(1.125rem-1.5px)] bg-[#070810]/98 p-2 sm:flex-row sm:items-center">
                      <div className="flex flex-1 items-center gap-3 px-3">
                        <Video className="h-5 w-5 shrink-0 text-pink-400" />
                        <input
                          type="url"
                          value={heroUrl}
                          onChange={(e) => setHeroUrl(e.target.value)}
                          placeholder="Paste your YouTube or Twitch link here..."
                          aria-label="Paste your YouTube or Twitch link"
                          className="h-11 w-full bg-transparent text-sm text-white placeholder:text-zinc-500 focus:outline-none sm:text-base"
                        />
                      </div>
                      <MagneticButton>
                        <Button
                          type="submit"
                          variant="gradient"
                          size="lg"
                          disabled={heroSubmitting}
                          className="w-full sm:w-auto"
                        >
                          <Sparkles className="h-4 w-4" />
                          {heroSubmitting ? "Opening..." : "Find Best Moments"}
                        </Button>
                      </MagneticButton>
                    </div>
                  </div>
                </div>

                <div className="mt-3.5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-xs text-zinc-400">
                  <span>✓ Free quick check (0 cr)</span>
                  <span>✓ First 30 min analysis free</span>
                  <span>✓ Preview before paying</span>
                </div>

                <div className="mt-4 flex justify-center">
                  <Link
                    href="/viral-montage"
                    className="inline-flex items-center gap-2 rounded-full border border-pink-400/35 bg-pink-500/10 px-4 py-1.5 text-xs font-semibold text-pink-200 transition hover:border-pink-400/60 hover:bg-pink-500/20"
                  >
                    <span className="rounded-full bg-pink-500/25 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-pink-100">
                      New
                    </span>
                    Or paste several YouTube links for a 20s Viral Montage
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </motion.form>

              {/* Animated Metrics Strip */}
              <div className="mx-auto mt-10 grid max-w-2xl grid-cols-3 gap-4 rounded-2xl border border-white/[0.07] bg-[#0b0d17]/90 px-4 py-4 text-center">
                <div>
                  <AnimatedCounter
                    value={100}
                    suffix=" cr"
                    className="text-xl font-bold text-cyan-300 sm:text-2xl"
                  />
                  <p className="mt-0.5 text-[11px] text-zinc-400">Free every month</p>
                </div>
                <div className="border-x border-white/10">
                  <AnimatedCounter
                    value={20}
                    suffix="%"
                    className="text-xl font-bold text-amber-300 sm:text-2xl"
                  />
                  <p className="mt-0.5 text-[11px] text-zinc-400">Bulk discount at 50</p>
                </div>
                <div>
                  <AnimatedCounter
                    value={24}
                    suffix="h"
                    className="text-xl font-bold text-violet-300 sm:text-2xl"
                  />
                  <p className="mt-0.5 text-[11px] text-zinc-400">Free caption re-renders</p>
                </div>
              </div>

              {/* HERO SHOWPIECE: Interactive NLE Timeline Scanner Demo */}
              <HeroTimelineDemo />
            </div>
          </section>

          {/* ============================================================== */}
          {/* SCROLLING "HOW IT WORKS" (GSAP + SCROLLTRIGGER)                */}
          {/* ============================================================== */}
          <ScrollStorySection />

          {/* ============================================================== */}
          {/* ANIMATED BENTO FEATURE GRID                                    */}
          {/* ============================================================== */}
          <section id="features" className="relative py-24">
            <div className="mx-auto max-w-6xl px-4 sm:px-6">
              <div className="max-w-2xl">
                <Badge variant="cyan">Engineered for Retention</Badge>
                <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-white sm:text-5xl">
                  Built like a{" "}
                  <span className="text-gradient-bee">future film studio</span>
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-zinc-400 sm:text-base">
                  Not a random slicer. EarnyBee understands narrative tension,
                  moral payoffs, comedic timing, and kinetic subtitle rhythm.
                </p>
              </div>

              <div className="mt-10 grid gap-5 md:grid-cols-6">
                {FEATURES.map((feat) => {
                  const Icon = feat.icon;
                  return (
                    <SpotlightCard
                      key={feat.title}
                      spotlightColor={feat.spotlight}
                      className={feat.span}
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/12 bg-white/[0.05] text-white">
                          <Icon className="h-5 w-5 text-violet-300" />
                        </span>
                        <Badge variant={feat.badgeVariant}>{feat.badge}</Badge>
                      </div>
                      <h3 className="mt-5 font-display text-xl font-semibold text-white">
                        {feat.title}
                      </h3>
                      <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                        {feat.description}
                      </p>
                    </SpotlightCard>
                  );
                })}
              </div>
            </div>
          </section>

          {/* ============================================================== */}
          {/* AI MULTI-LAYOUT REFRAME SHOWCASE (5 LIVE 2D ANIMATED LAYOUTS)  */}
          {/* ============================================================== */}
          <ReframeLayoutLandingSection />

          {/* ============================================================== */}
          {/* 9:16 CLIP SHOWCASE CAROUSEL                                    */}
          {/* ============================================================== */}
          <section id="showcase" className="relative py-24">
            <div className="mx-auto max-w-6xl px-4 sm:px-6">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                <div>
                  <Badge variant="magenta">Output Showcase</Badge>
                  <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-white sm:text-5xl">
                    9:16 shorts ready to{" "}
                    <span className="text-gradient-studio">dominate feeds</span>
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={prevSlide}
                    aria-label="Previous showcase clip"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-white/12 bg-white/[0.05] text-zinc-200 transition hover:border-violet-400/50 hover:text-white"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={nextSlide}
                    aria-label="Next showcase clip"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-white/12 bg-white/[0.05] text-zinc-200 transition hover:border-violet-400/50 hover:text-white"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
                {SHOWCASE_CLIPS.map((clip, idx) => {
                  const focused = idx === showcaseIndex;
                  return (
                    <SpotlightCard
                      key={clip.id}
                      highlight={focused}
                      spotlightColor={`${clip.accent}33`}
                      onClick={() => setShowcaseIndex(idx)}
                      className="cursor-pointer p-4"
                    >
                      {/* Simulated 9:16 Vertical Frame */}
                      <div className="relative flex aspect-[9/14] flex-col justify-between overflow-hidden rounded-xl border border-white/12 bg-gradient-to-b from-[#171a2d] via-[#0c0e19] to-[#05060a] p-3.5">
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute -top-10 left-1/2 h-36 w-36 -translate-x-1/2 rounded-full blur-3xl"
                          style={{ backgroundColor: `${clip.accent}45` }}
                        />

                        <div className="relative z-10 flex items-center justify-between">
                          <Badge variant={clip.variant}>{clip.category}</Badge>
                          <ScoreRing score={clip.score} size={40} />
                        </div>

                        <div className="relative z-10 my-auto space-y-3 text-center">
                          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white backdrop-blur-md transition group-hover:scale-110">
                            <Play className="ml-0.5 h-4 w-4 fill-current" />
                          </div>
                          <div className="rounded-lg border border-white/15 bg-black/70 px-2.5 py-1.5 font-display text-xs font-bold leading-snug text-white backdrop-blur-xs">
                            {clip.hookTitle}
                          </div>
                        </div>

                        <div className="relative z-10 text-center">
                          <p className="font-display text-xs font-black tracking-tight text-white drop-shadow">
                            {clip.captionLine}{" "}
                            <span
                              className="rounded px-1.5 py-0.5 text-black"
                              style={{ backgroundColor: clip.accent }}
                            >
                              {clip.highlightWord}
                            </span>
                          </p>
                          <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-zinc-400">
                            <span>{clip.source}</span>
                            <span>{clip.duration}</span>
                          </div>
                        </div>
                      </div>

                      <p className="mt-3 text-xs leading-relaxed text-zinc-300">
                        <span className="font-semibold text-amber-300">Moral: </span>
                        {clip.moral}
                      </p>
                    </SpotlightCard>
                  );
                })}
              </div>
            </div>
          </section>

          {/* ============================================================== */}
          {/* GLASS PRICING SECTION (WIRED TO LIVE CREDIT_PACKS)             */}
          {/* ============================================================== */}
          <section id="pricing" className="relative py-24">
            <div className="mx-auto max-w-6xl px-4 sm:px-6">
              <div className="text-center">
                <Badge variant="amber">Transparent Credit Pricing</Badge>
                <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-white sm:text-5xl">
                  Start free. Scale with{" "}
                  <span className="text-gradient-bee">never-expiring packs</span>
                </h2>
                <p className="mx-auto mt-3 max-w-2xl text-sm text-zinc-400 sm:text-base">
                  400 free credits every month — no credit card needed. Buy a pack
                  anytime to remove watermarks and unlock crisp 1080p Full HD.
                </p>
              </div>

              <div className="mt-12 grid gap-5 lg:grid-cols-4">
                {/* Free Monthly Card */}
                <SpotlightCard spotlightColor="rgba(34,211,238,0.2)">
                  <div className="flex h-full flex-col justify-between">
                    <div>
                      <Badge variant="cyan">Free Forever</Badge>
                      <h3 className="mt-3 font-display text-xl font-bold text-white">
                        Monthly Starter
                      </h3>
                      <div className="mt-3 flex items-baseline gap-1.5">
                        <span className="font-mono text-4xl font-bold text-white">
                          $0
                        </span>
                        <span className="text-xs text-zinc-400">/ month</span>
                      </div>
                      <p className="mt-1 font-mono text-xs text-cyan-300">
                        400 free credits / mo
                      </p>
                      <ul className="mt-5 space-y-2 text-xs text-zinc-300">
                        <li>✓ First 30 min analysis free</li>
                        <li>✓ Low-res previews before export</li>
                        <li>✓ Up to 20% bulk clip discounts</li>
                        <li className="text-zinc-500">• 720p with watermark</li>
                      </ul>
                    </div>
                    <Link href="/auth?mode=signup" className="mt-6 block">
                      <Button variant="glass" className="w-full">
                        Sign Up Free (400 cr)
                      </Button>
                    </Link>
                  </div>
                </SpotlightCard>

                {/* 3 Credit Packs */}
                {creditPacks.map((pack) => (
                  <SpotlightCard
                    key={pack.id}
                    highlight={Boolean(pack.isBestValue)}
                    spotlightColor={
                      pack.isBestValue
                        ? "rgba(236,72,153,0.26)"
                        : "rgba(124,58,237,0.22)"
                    }
                    className="relative"
                  >
                    {pack.isBestValue && (
                      <span className="absolute top-4 right-4 rounded-full bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#F59E0B] px-2.5 py-0.5 font-mono text-[10px] font-bold tracking-wider text-white shadow-lg">
                        POPULAR · BEST VALUE
                      </span>
                    )}
                    <div className="flex h-full flex-col justify-between">
                      <div>
                        <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                          One-time pack
                        </span>
                        <h3 className="mt-2 font-display text-xl font-bold text-white">
                          {pack.name}
                        </h3>
                        <div className="mt-3 flex items-baseline gap-2">
                          <span className="font-mono text-4xl font-bold text-white">
                            {formatUsd(pack.priceCents)}
                          </span>
                          <span className="font-mono text-xs text-amber-300">
                            {pack.credits.toLocaleString()} cr
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-zinc-400">{pack.tagline}</p>
                        <ul className="mt-5 space-y-2 text-xs text-zinc-300">
                          {pack.features.map((f) => (
                            <li key={f}>✓ {f}</li>
                          ))}
                        </ul>
                      </div>
                      <Button
                        variant={pack.isBestValue ? "gradient" : "glass"}
                        className="mt-6 w-full"
                        onClick={() =>
                          openBuyCreditsModal({ preselectedPackId: pack.id })
                        }
                      >
                        Buy {pack.name}
                      </Button>
                    </div>
                  </SpotlightCard>
                ))}
              </div>

              <div className="mt-8 text-center">
                <Link
                  href="/pricing"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-violet-300 transition hover:text-white"
                >
                  View full per-clip rate card &amp; bulk calculator
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </div>
          </section>

          {/* ============================================================== */}
          {/* FAQ ACCORDION                                                  */}
          {/* ============================================================== */}
          <section id="faq" className="relative py-24">
            <div className="mx-auto max-w-3xl px-4 sm:px-6">
              <div className="text-center">
                <Badge variant="glass">Questions &amp; Answers</Badge>
                <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
                  Everything you need to know
                </h2>
              </div>

              <div className="mt-10 space-y-3">
                {FAQS.map((item, idx) => {
                  const open = openFaqIdx === idx;
                  return (
                    <div
                      key={item.q}
                      className="studio-card overflow-hidden rounded-2xl transition hover:border-white/15"
                    >
                      <button
                        type="button"
                        onClick={() => setOpenFaqIdx(open ? null : idx)}
                        aria-expanded={open}
                        className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
                      >
                        <span className="font-display text-base font-semibold text-white">
                          {item.q}
                        </span>
                        <ChevronDown
                          className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform duration-200 ${
                            open ? "rotate-180 text-violet-300" : ""
                          }`}
                        />
                      </button>
                      <AnimatePresence initial={false}>
                        {open && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                            className="overflow-hidden"
                          >
                            <p className="border-t border-white/[0.06] px-5 py-4 text-sm leading-relaxed text-zinc-400">
                              {item.a}
                            </p>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* ============================================================== */}
          {/* FINAL CINEMATIC CTA                                            */}
          {/* ============================================================== */}
          <section className="relative py-20">
            <div className="mx-auto max-w-5xl px-4 sm:px-6">
              <div className="gradient-border-box">
                <div className="relative overflow-hidden rounded-[calc(1.125rem-1.5px)] bg-[#080a13] px-6 py-14 text-center sm:px-12 sm:py-20">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-24 left-1/2 h-64 w-[520px] -translate-x-1/2 rounded-full bg-gradient-to-r from-[#7C3AED]/35 via-[#EC4899]/30 to-[#F59E0B]/25 blur-[95px]"
                  />
                  <div className="relative z-10">
                    <div className="flex justify-center">
                      <BrandLogo variant="mark" size="lg" />
                    </div>
                    <h2 className="mx-auto mt-6 max-w-2xl font-display text-3xl font-bold tracking-tight text-white sm:text-5xl">
                      Your next 20 viral shorts are hiding in your last video.
                    </h2>
                    <p className="mx-auto mt-4 max-w-xl text-sm text-zinc-400 sm:text-base">
                      Claim 400 free monthly credits today. Run a zero-credit quick
                      check on any YouTube link in under 5 seconds.
                    </p>
                    <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
                      {authenticated ? (
                        <Link
                          href="/dashboard"
                          onClick={(e) =>
                            handleProtectedNavClick("/dashboard", e)
                          }
                        >
                          <MagneticButton>
                            <Button variant="gradient" size="xl">
                              <Sparkles className="h-4 w-4" />
                              Open Studio Dashboard
                            </Button>
                          </MagneticButton>
                        </Link>
                      ) : (
                        <>
                          <Link href="/auth?mode=signup">
                            <MagneticButton>
                              <Button variant="gradient" size="xl">
                                <Sparkles className="h-4 w-4" />
                                Create Free Account (400 cr)
                              </Button>
                            </MagneticButton>
                          </Link>
                          <Link href="/auth">
                            <Button variant="glass" size="xl">
                              Log In
                            </Button>
                          </Link>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>

        {/* ================================================================ */}
        {/* FOOTER                                                           */}
        {/* ================================================================ */}
        <footer className="relative z-10 border-t border-white/[0.08] bg-black/70 py-12">
          <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-6 px-4 sm:flex-row sm:px-6">
            <div className="flex flex-col items-center gap-2 sm:items-start">
              <BrandLogo variant="full" size="sm" />
              <p className="text-xs text-zinc-500">
                AI Long-to-Short Vertical Video Studio · Built for Creators
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-6 text-xs font-medium text-zinc-400">
              {!authenticated && (
                <>
                  <Link href="/auth" className="hover:text-white">
                    Log In
                  </Link>
                  <Link href="/auth?mode=signup" className="hover:text-white">
                    Sign Up
                  </Link>
                </>
              )}
              <Link
                href="/dashboard"
                onClick={(e) => handleProtectedNavClick("/dashboard", e)}
                className="hover:text-white"
              >
                Dashboard
              </Link>
              <Link
                href="/new"
                onClick={(e) => handleProtectedNavClick("/new", e)}
                className="hover:text-white"
              >
                New Project
              </Link>
              <Link href="/pricing" className="hover:text-white">
                Pricing
              </Link>
              <Link href="/billing" className="hover:text-white">
                Billing Ledger
              </Link>
              <Link href="/terms" className="hover:text-white">
                Terms
              </Link>
              <Link href="/privacy" className="hover:text-white">
                Privacy
              </Link>
              <Link href="/refund-policy" className="hover:text-white">
                Refund Policy
              </Link>
              <a
                href="mailto:binukadin2009@gmail.com"
                className="hover:text-white"
              >
                Contact Support
              </a>
            </div>
            <p className="font-mono text-[11px] text-zinc-500">
              © {new Date().getFullYear()} EarnyBee
            </p>
          </div>
        </footer>
      </div>

      <SecurityPinModal
        open={Boolean(pinEmail && pinModalTarget)}
        email={pinEmail ?? ""}
        title="Security PIN Required"
        subtitle="Enter your 4-digit security PIN to continue to your EarnyBee Studio Dashboard."
        confirmLabel="Continue to Dashboard"
        dismissible
        onVerified={() => {
          const target = pinModalTarget ?? "/dashboard";
          if (pinEmail) {
            markSecurityPinVerified(pinEmail);
          }
          setPinModalTarget(null);
          router.push(target);
        }}
        onCancel={() => {
          setPinModalTarget(null);
        }}
      />
    </SmoothScrollProvider>
  );
}
