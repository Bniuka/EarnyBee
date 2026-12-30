"use client";

import React, { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Lock,
  Sparkles,
  X,
} from "lucide-react";
import {
  getVideoGenerationRestriction,
  type VideoGenerationRestriction,
} from "@/lib/abuse/video-generation-restriction";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export function useVideoGenerationRestriction(): VideoGenerationRestriction | null {
  const [restriction, setRestriction] =
    useState<VideoGenerationRestriction | null>(null);

  useEffect(() => {
    let mounted = true;
    const sb = createBrowserSupabaseClient();
    if (!sb) return;

    const updateForEmail = (email: string | null | undefined) => {
      if (!mounted) return;
      const status = getVideoGenerationRestriction(email);
      setRestriction(status.restricted ? status : null);
    };

    const checkUser = async () => {
      try {
        const { data } = await sb.auth.getUser();
        updateForEmail(data.user?.email);
      } catch {
        // ignore
      }
    };

    void checkUser();

    const {
      data: { subscription },
    } = sb.auth.onAuthStateChange((_event, session) => {
      updateForEmail(session?.user?.email);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  return restriction;
}

function getCountdownParts(targetIso: string, nowMs: number) {
  const targetMs = Date.parse(targetIso);
  const diff = Math.max(0, targetMs - nowMs);
  const totalSeconds = Math.floor(diff / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return {
    days: String(days).padStart(2, "0"),
    hours: String(hours).padStart(2, "0"),
    minutes: String(minutes).padStart(2, "0"),
    seconds: String(seconds).padStart(2, "0"),
  };
}

function isVideoGenerationRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  return (
    pathname === "/new" ||
    pathname.startsWith("/new/") ||
    pathname === "/viral-montage" ||
    pathname.startsWith("/viral-montage/")
  );
}

export function VideoGenerationNoticeBanner() {
  const restriction = useVideoGenerationRestriction();

  if (!restriction?.restricted) return null;

  return (
    <div
      role="alert"
      className="mb-6 rounded-2xl border border-amber-400/35 bg-gradient-to-r from-amber-500/15 via-orange-500/10 to-rose-500/15 p-4 shadow-[0_0_28px_rgba(245,158,11,0.14)]"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/20 text-amber-300">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold tracking-tight text-amber-200">
              Video Generation Temporarily Paused
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
              <CalendarClock className="h-3 w-3" />
              Resumes after January 2, 2027
            </span>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-amber-100/90">
            {restriction.message}
          </p>
        </div>
      </div>
    </div>
  );
}

const SPARKLES = [
  { top: "14%", left: "12%", size: 6, delay: 0 },
  { top: "24%", left: "84%", size: 5, delay: 0.7 },
  { top: "70%", left: "10%", size: 4, delay: 1.2 },
  { top: "76%", left: "86%", size: 6, delay: 0.4 },
  { top: "44%", left: "6%", size: 3, delay: 1.6 },
  { top: "10%", left: "58%", size: 4, delay: 0.9 },
];

export function VideoGenerationCinematicModal() {
  const pathname = usePathname();
  const router = useRouter();
  const restriction = useVideoGenerationRestriction();
  const [dismissedPath, setDismissedPath] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const onTargetRoute = isVideoGenerationRoute(pathname);
  const isOpen = Boolean(
    restriction?.restricted && onTargetRoute && dismissedPath !== pathname
  );

  // Reset dismissal whenever the user leaves the target pages so re-opening
  // New Project or Viral Montage always shows the cinematic popup again.
  useEffect(() => {
    if (!onTargetRoute) {
      setDismissedPath(null);
    }
  }, [onTargetRoute]);

  // Live countdown ticker while modal is open
  useEffect(() => {
    if (!isOpen) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isOpen]);

  // Escape key to close
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDismissedPath(pathname);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, pathname]);

  const countdown = useMemo(() => {
    if (!restriction) return null;
    return getCountdownParts(restriction.resumeAfter, nowMs);
  }, [restriction, nowMs]);

  const pageLabel = pathname?.startsWith("/viral-montage")
    ? "Viral Montage Maker"
    : "New Project Studio";

  const words = useMemo(
    () =>
      (
        restriction?.message ??
        "Video generation is temporarily paused because we have reached our AI usage limits. You can generate videos again after January 2, 2027."
      ).split(" "),
    [restriction?.message]
  );

  return (
    <AnimatePresence>
      {isOpen && restriction && countdown && (
        <motion.div
          key={`cinematic-limit-modal-${pathname}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.35, ease: "easeOut" }}
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-limit-modal-title"
        >
          {/* Deep Cinematic Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setDismissedPath(pathname)}
            className="absolute inset-0 bg-[#04040a]/85 backdrop-blur-xl"
          />

          {/* Ambient Cinema Spotlights */}
          <motion.div
            aria-hidden="true"
            animate={{
              scale: [1, 1.15, 1],
              opacity: [0.35, 0.55, 0.35],
            }}
            transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }}
            className="pointer-events-none absolute h-[520px] w-[520px] rounded-full bg-violet-600/30 blur-[130px]"
          />
          <motion.div
            aria-hidden="true"
            animate={{
              scale: [1.1, 0.95, 1.1],
              opacity: [0.22, 0.4, 0.22],
            }}
            transition={{ duration: 7.5, repeat: Infinity, ease: "easeInOut" }}
            className="pointer-events-none absolute translate-x-24 translate-y-16 h-[380px] w-[380px] rounded-full bg-fuchsia-500/25 blur-[120px]"
          />

          {/* Outer Animated Luminous Rim */}
          <motion.div
            initial={{ opacity: 0, scale: 0.86, y: 32 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.92, y: 18 }}
            transition={{
              type: "spring",
              stiffness: 240,
              damping: 22,
              mass: 0.9,
            }}
            className="relative z-10 w-full max-w-2xl rounded-[28px] p-[1.5px] shadow-[0_32px_100px_rgba(0,0,0,0.85),0_0_80px_rgba(139,92,246,0.32)]"
            style={{
              background:
                "linear-gradient(135deg, rgba(168,85,247,0.9) 0%, rgba(236,72,153,0.75) 48%, rgba(251,191,36,0.8) 100%)",
            }}
          >
            {/* Inner Obsidian Cinema Card */}
            <div className="relative overflow-hidden rounded-[26.5px] bg-[#080912]/95">
              {/* Subtle top cinematic light beam */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-violet-500/20 via-fuchsia-500/5 to-transparent"
              />

              {/* Subtle grid texture */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-[0.07]"
                style={{
                  backgroundImage:
                    "linear-gradient(to right, rgba(255,255,255,0.25) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.25) 1px, transparent 1px)",
                  backgroundSize: "36px 36px",
                }}
              />

              {/* Close button */}
              <button
                type="button"
                onClick={() => setDismissedPath(pathname)}
                aria-label="Close notice"
                className="absolute right-4 top-4 z-20 flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-zinc-300 transition hover:scale-105 hover:border-white/30 hover:bg-white/15 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>

              <div className="relative z-10 grid items-center gap-6 p-6 sm:p-8 md:grid-cols-[230px_1fr]">
                {/* Left: Mascot Hero Stage */}
                <div className="relative mx-auto flex h-56 w-56 items-center justify-center sm:h-60 sm:w-60 md:h-64 md:w-full">
                  {/* Pulsing violet aura behind character */}
                  <motion.div
                    aria-hidden="true"
                    animate={{
                      scale: [0.92, 1.08, 0.92],
                      opacity: [0.55, 0.85, 0.55],
                    }}
                    transition={{
                      duration: 3.8,
                      repeat: Infinity,
                      ease: "easeInOut",
                    }}
                    className="absolute h-44 w-44 rounded-full bg-gradient-to-tr from-violet-600/50 via-purple-500/40 to-fuchsia-400/35 blur-2xl"
                  />

                  {/* Subtle rotating dashed cinema halo */}
                  <motion.div
                    aria-hidden="true"
                    animate={{ rotate: 360 }}
                    transition={{
                      duration: 28,
                      repeat: Infinity,
                      ease: "linear",
                    }}
                    className="absolute h-48 w-48 rounded-full border border-dashed border-violet-400/25"
                  />

                  {/* Floating sparkles */}
                  {SPARKLES.map((sp, i) => (
                    <motion.span
                      key={i}
                      aria-hidden="true"
                      style={{
                        top: sp.top,
                        left: sp.left,
                        width: sp.size,
                        height: sp.size,
                      }}
                      animate={{
                        y: [0, -10, 0],
                        opacity: [0.2, 0.95, 0.2],
                        scale: [0.8, 1.25, 0.8],
                      }}
                      transition={{
                        duration: 2.8 + (i % 3) * 0.6,
                        delay: sp.delay,
                        repeat: Infinity,
                        ease: "easeInOut",
                      }}
                      className="pointer-events-none absolute rounded-full bg-violet-300 shadow-[0_0_12px_rgba(196,181,253,0.95)]"
                    />
                  ))}

                  {/* Floating Sad Girl Cutout */}
                  <motion.img
                    src="/brand/sad-girl.png"
                    alt="EarnyBee creator mascot waiting for AI limits to reset"
                    initial={{ opacity: 0, scale: 0.78, y: 20 }}
                    animate={{
                      opacity: 1,
                      scale: 1,
                      y: [0, -8, 0],
                      rotate: [-1.2, 1.2, -1.2],
                    }}
                    transition={{
                      opacity: { duration: 0.45 },
                      scale: { type: "spring", stiffness: 220, damping: 18 },
                      y: { duration: 3.6, repeat: Infinity, ease: "easeInOut" },
                      rotate: {
                        duration: 5.2,
                        repeat: Infinity,
                        ease: "easeInOut",
                      },
                    }}
                    className="relative z-10 max-h-56 w-auto select-none object-contain drop-shadow-[0_18px_28px_rgba(139,92,246,0.45)]"
                  />

                  {/* Floor shadow */}
                  <motion.div
                    aria-hidden="true"
                    animate={{
                      scaleX: [1, 0.86, 1],
                      opacity: [0.55, 0.35, 0.55],
                    }}
                    transition={{
                      duration: 3.6,
                      repeat: Infinity,
                      ease: "easeInOut",
                    }}
                    className="absolute bottom-2 h-3 w-36 rounded-full bg-black/70 blur-md"
                  />
                </div>

                {/* Right: Cinematic Copy & Live Countdown */}
                <div className="flex flex-col text-center md:text-left">
                  {/* Status Pill */}
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.12, duration: 0.4 }}
                    className="mx-auto inline-flex w-fit items-center gap-2 rounded-full border border-fuchsia-400/35 bg-fuchsia-500/15 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-fuchsia-200 md:mx-0"
                  >
                    <span className="relative flex h-2 w-2">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-300" />
                    </span>
                    AI Limit Reached · {pageLabel}
                  </motion.div>

                  {/* Cinematic Headline */}
                  <motion.h2
                    id="ai-limit-modal-title"
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2, duration: 0.45 }}
                    className="mt-3 bg-gradient-to-r from-white via-violet-100 to-amber-200 bg-clip-text text-2xl font-black tracking-tight text-transparent sm:text-3xl"
                  >
                    Hold On! AI Is Taking a Short Break
                  </motion.h2>

                  {/* Animated Word-by-Word Message */}
                  <p className="mt-3 text-sm leading-relaxed text-zinc-300">
                    {words.map((word, idx) => (
                      <motion.span
                        key={`${word}-${idx}`}
                        initial={{ opacity: 0, y: 6, filter: "blur(4px)" }}
                        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                        transition={{
                          delay: 0.28 + idx * 0.025,
                          duration: 0.35,
                          ease: "easeOut",
                        }}
                        className="mr-1 inline-block"
                      >
                        {word}
                      </motion.span>
                    ))}
                  </p>

                  {/* Resume Date Highlight */}
                  <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.55, duration: 0.4 }}
                    className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 md:justify-start"
                  >
                    <CalendarClock className="h-4 w-4 shrink-0 text-amber-300" />
                    <span>
                      Video generation unlocks again{" "}
                      <strong className="text-white">
                        after January 2, 2027
                      </strong>
                    </span>
                  </motion.div>

                  {/* Live Cinematic Countdown Tiles */}
                  <motion.div
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.65, duration: 0.45 }}
                    className="mt-4 grid grid-cols-4 gap-2"
                  >
                    {[
                      { label: "Days", value: countdown.days },
                      { label: "Hours", value: countdown.hours },
                      { label: "Mins", value: countdown.minutes },
                      { label: "Secs", value: countdown.seconds },
                    ].map((unit) => (
                      <div
                        key={unit.label}
                        className="rounded-xl border border-violet-400/25 bg-white/[0.04] px-2 py-2.5 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      >
                        <div className="font-mono text-lg font-extrabold tabular-nums text-white sm:text-xl">
                          {unit.value}
                        </div>
                        <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet-300/80">
                          {unit.label}
                        </div>
                      </div>
                    ))}
                  </motion.div>

                  {/* Actions */}
                  <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.78, duration: 0.4 }}
                    className="mt-5 flex flex-col gap-2.5 sm:flex-row"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDismissedPath(pathname);
                        router.push("/dashboard");
                      }}
                      className="group relative inline-flex flex-1 items-center justify-center gap-2 overflow-hidden rounded-xl bg-gradient-to-r from-violet-600 via-fuchsia-600 to-purple-600 px-4 py-2.5 text-sm font-bold text-white shadow-[0_8px_28px_rgba(139,92,246,0.45)] transition hover:brightness-110 active:scale-[0.98]"
                    >
                      <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
                      <span>Back to Dashboard</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDismissedPath(pathname)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2.5 text-sm font-semibold text-zinc-200 transition hover:border-white/25 hover:bg-white/10 hover:text-white active:scale-[0.98]"
                    >
                      <Lock className="h-3.5 w-3.5 text-amber-300" />
                      <span>Got It</span>
                    </button>
                  </motion.div>

                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.9, duration: 0.4 }}
                    className="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500 md:justify-start"
                  >
                    <Sparkles className="h-3 w-3 text-violet-400" />
                    <span>
                      Your existing projects and clips remain accessible anytime.
                    </span>
                  </motion.div>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
