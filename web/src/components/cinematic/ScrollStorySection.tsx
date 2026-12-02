"use client";

import { useEffect, useRef, useState } from "react";
import {
  Clapperboard,
  FileText,
  Link2,
  Rocket,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";

const STORY_STEPS = [
  {
    num: "01",
    tag: "INPUT",
    title: "Paste your YouTube link or upload",
    description:
      "Drop any podcast, interview, lecture, or Google Drive video. EarnyBee runs a free 0-credit quick check for title, duration, and exact analysis cost.",
    icon: Link2,
    accent: "#22D3EE",
    visualTitle: "FREE QUICK CHECK · 0 CREDITS",
    visualLines: [
      "URL: youtube.com/watch?v=deep-focus-142",
      "Duration: 42m 18s (first 30 min FREE)",
      "Analysis fee: 2.0 credits · Clips charged only at Export",
    ],
  },
  {
    num: "02",
    tag: "TRANSCRIBE",
    title: "AI reads every word & pause",
    description:
      "We pull clean captions or run Whisper word-level transcription so every cut snaps to exact sentence boundaries — never chopping mid-word.",
    icon: FileText,
    accent: "#7C3AED",
    visualTitle: "WORD-LEVEL TIMESTAMP ENGINE",
    visualLines: [
      "[08:42.10] Most people think waking up at 5 AM is the secret...",
      "[08:54.40] We tracked 400 engineers over six months...",
      "[09:16.80] Stop copying someone else's alarm clock.",
    ],
  },
  {
    num: "03",
    tag: "DETECT",
    title: "Finds the highest-retention moments",
    description:
      "Two-pass Gemini analysis scores every hook 0–100, eliminates filler and sponsor reads, and tags Exciting, Life Lesson, Emotional, and Funny clips.",
    icon: Sparkles,
    accent: "#F59E0B",
    visualTitle: "TWO-PASS GEMINI SELECTION",
    visualLines: [
      "★ 96/100 · Exciting — 5 AM Productivity Myth (38s)",
      "★ 94/100 · Emotional — The 2 AM Dinner Story (43s)",
      "★ 92/100 · Life Lesson — Define Your Own Scoreboard (41s)",
    ],
  },
  {
    num: "04",
    tag: "EDIT",
    title: "Cinematic 9:16 auto-edit in seconds",
    description:
      "Active speaker face-tracking reframes 16:9 to crisp 9:16, burns word-by-word animated captions, pops a hook banner, and sidechain-ducks category music.",
    icon: Clapperboard,
    accent: "#EC4899",
    visualTitle: "FFMPEG 9:16 CINEMA PIPELINE",
    visualLines: [
      "Reframe: 1080×1920 Active Speaker Face-Lock",
      "Captions: Animated Word Highlight + Hook Banner",
      "Audio: -16 LUFS Loudnorm + Sidechain-Ducked Music",
    ],
  },
  {
    num: "05",
    tag: "PUBLISH",
    title: "Preview first. Export only winners.",
    description:
      "Watch cheap watermarked previews, tick only the clips you love, and export. Failed clips refund automatically, and caption re-renders are free for 24h.",
    icon: Rocket,
    accent: "#10B981",
    visualTitle: "READY FOR TIKTOK · REELS · SHORTS",
    visualLines: [
      "✓ 14/14 clips exported · 1080p Full HD · No Watermark",
      "✓ 24-hour free caption & style re-render unlocked",
      "✓ Saved transcript ready for 0-credit follow-up clips",
    ],
  },
] as const;

/**
 * Crisp 60fps Scroll Storytelling section using native IntersectionObserver +
 * CSS sticky monitor (zero JS scroll hijacking, instant wheel responsiveness).
 */
export function ScrollStorySection() {
  const stepRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idx = Number(
              (entry.target as HTMLElement).dataset.stepIndex
            );
            if (Number.isInteger(idx)) {
              setActiveIndex(idx);
            }
          }
        }
      },
      { rootMargin: "-35% 0px -45% 0px", threshold: 0.2 }
    );

    for (const el of stepRefs.current) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const current = STORY_STEPS[activeIndex] ?? STORY_STEPS[0];
  const ActiveIcon = current.icon;

  return (
    <section id="how-it-works" className="relative py-24 sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-10 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <Badge variant="violet">How EarnyBee Works</Badge>
            <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-white sm:text-5xl">
              From raw footage to{" "}
              <span className="text-gradient-studio">viral shorts</span>
            </h2>
          </div>
          <p className="max-w-md text-sm text-zinc-400">
            Scroll or click any stage to watch the studio pipeline transform a
            one-hour recording into post-ready vertical clips.
          </p>
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[1.05fr_1fr]">
          {/* Left: 5-step progression rail */}
          <div className="space-y-3">
            {STORY_STEPS.map((step, idx) => {
              const Icon = step.icon;
              const active = idx === activeIndex;
              return (
                <button
                  key={step.num}
                  ref={(el) => {
                    stepRefs.current[idx] = el;
                  }}
                  data-step-index={idx}
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className={`flex w-full items-start gap-4 rounded-2xl border p-4 text-left transition-all duration-300 ${
                    active
                      ? "studio-card-highlight"
                      : "border-white/[0.07] bg-white/[0.02] opacity-75 hover:border-white/15 hover:opacity-100"
                  }`}
                >
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-white transition"
                    style={{
                      borderColor: active
                        ? `${step.accent}88`
                        : "rgba(255,255,255,0.1)",
                      backgroundColor: active
                        ? `${step.accent}24`
                        : "rgba(255,255,255,0.03)",
                    }}
                  >
                    <Icon
                      className="h-4 w-4"
                      style={{ color: active ? step.accent : "#94A3B8" }}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-bold text-zinc-400">
                        {step.num}
                      </span>
                      <span
                        className="font-mono text-[10px] font-semibold uppercase tracking-widest"
                        style={{ color: step.accent }}
                      >
                        {step.tag}
                      </span>
                    </div>
                    <h3 className="mt-0.5 font-display text-base font-semibold text-white">
                      {step.title}
                    </h3>
                    <p
                      className={`mt-1.5 text-xs leading-relaxed transition-colors ${
                        active ? "text-zinc-300" : "text-zinc-500"
                      }`}
                    >
                      {step.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Sticky Futuristic Studio Monitor */}
          <div className="lg:sticky lg:top-24">
            <div className="gradient-border-box">
              <div className="relative flex min-h-[380px] flex-col justify-between overflow-hidden rounded-[calc(1.125rem-1.5px)] bg-[#080a12] p-6 sm:p-8">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full transition-colors duration-500"
                  style={{
                    background: `radial-gradient(circle, ${current.accent}35 0%, transparent 70%)`,
                  }}
                />

                <div className="relative z-10 flex items-center justify-between border-b border-white/10 pb-4">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-8 w-8 items-center justify-center rounded-lg"
                      style={{
                        backgroundColor: `${current.accent}22`,
                        color: current.accent,
                      }}
                    >
                      <ActiveIcon className="h-4 w-4" />
                    </span>
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-400">
                        STAGE {current.num} / 05
                      </p>
                      <p className="font-mono text-xs font-semibold text-white">
                        {current.visualTitle}
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[10px] text-zinc-300">
                    60FPS STUDIO
                  </span>
                </div>

                <div className="relative z-10 my-6 space-y-3">
                  {current.visualLines.map((line, i) => (
                    <div
                      key={`${current.num}-${i}`}
                      className="rounded-xl border border-white/10 bg-black/55 px-4 py-3 font-mono text-xs text-zinc-200 shadow-inner"
                      style={{
                        borderLeftWidth: "3px",
                        borderLeftColor: current.accent,
                      }}
                    >
                      {line}
                    </div>
                  ))}
                </div>

                <div className="relative z-10">
                  <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400">
                    <span>PIPELINE PROGRESS</span>
                    <span>
                      {Math.round(((activeIndex + 1) / STORY_STEPS.length) * 100)}%
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${((activeIndex + 1) / STORY_STEPS.length) * 100}%`,
                        background: `linear-gradient(90deg, #7C3AED, ${current.accent})`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
