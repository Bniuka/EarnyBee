"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { Pause, Play, Sparkles, Volume2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScoreRing } from "./ScoreRing";

interface DemoMarker {
  id: string;
  positionPct: number;
  widthPct: number;
  timecode: string;
  duration: string;
  category: "Exciting" | "Life Lesson" | "Emotional" | "Funny";
  badgeVariant: "amber" | "violet" | "magenta" | "cyan";
  colorHex: string;
  score: number;
  hookTitle: string;
  moral: string;
  captionWords: string[];
  highlightWordIdx: number;
}

const DEMO_MARKERS: DemoMarker[] = [
  {
    id: "m1",
    positionPct: 14,
    widthPct: 11,
    timecode: "08:42 – 09:20",
    duration: "38s",
    category: "Exciting",
    badgeVariant: "amber",
    colorHex: "#F59E0B",
    score: 96,
    hookTitle: "Why 5 AM Alarms Destroy Creative Output",
    moral: "Protect 3 uninterrupted hours at your own biological peak.",
    captionWords: ["STOP", "COPYING", "SOMEONE", "ELSE'S", "ALARM"],
    highlightWordIdx: 4,
  },
  {
    id: "m2",
    positionPct: 40,
    widthPct: 12,
    timecode: "24:15 – 24:58",
    duration: "43s",
    category: "Emotional",
    badgeVariant: "magenta",
    colorHex: "#EC4899",
    score: 94,
    hookTitle: "The 2 AM Sentence That Rebuilt My Life",
    moral: "Your net worth is never your self-worth.",
    captionWords: ["I", "MARRIED", "YOU,", "NOT", "YOUR", "COMPANY"],
    highlightWordIdx: 5,
  },
  {
    id: "m3",
    positionPct: 68,
    widthPct: 11,
    timecode: "48:03 – 48:44",
    duration: "41s",
    category: "Life Lesson",
    badgeVariant: "violet",
    colorHex: "#7C3AED",
    score: 92,
    hookTitle: "Winning Someone Else's Game Still Feels Like Losing",
    moral: "Peace of mind is the only metric that compounds forever.",
    captionWords: ["DEFINE", "YOUR", "OWN", "SCOREBOARD", "TODAY"],
    highlightWordIdx: 3,
  },
];

const WAVEFORM_BARS = Array.from({ length: 64 }, (_, i) => {
  const wave =
    Math.sin(i * 0.48) * 28 +
    Math.cos(i * 0.92) * 18 +
    ((i * 19) % 17);
  return Math.max(16, Math.min(94, Math.round(46 + wave)));
});

/**
 * Performance-optimized Hero Demo:
 *  - Playhead laser animates purely in CSS (0 React re-renders per frame!)
 *  - Active highlight cycles gently every 2.4s & pauses automatically when scrolled off-screen
 */
export function HeroTimelineDemo() {
  const reduced = useReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [activeIdx, setActiveIdx] = useState(0);
  const [wordTick, setWordTick] = useState(0);

  // Pause all timers when scrolled past the hero
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      ([entry]) => setInView(Boolean(entry?.isIntersecting)),
      { threshold: 0.05 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (reduced || !playing || !inView) return;
    const id = setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % DEMO_MARKERS.length);
    }, 2400);
    return () => clearInterval(id);
  }, [playing, inView, reduced]);

  useEffect(() => {
    if (reduced || !playing || !inView) return;
    const id = setInterval(() => {
      setWordTick((t) => (t + 1) % 6);
    }, 650);
    return () => clearInterval(id);
  }, [playing, inView, reduced]);

  const activeMarker = DEMO_MARKERS[activeIdx] ?? DEMO_MARKERS[0]!;
  const isAnimating = playing && inView && !reduced;

  return (
    <div ref={containerRef} className="relative mx-auto mt-14 max-w-6xl">
      {/* Zero-blur-cost ambient back-glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-6 rounded-[2rem]"
        style={{
          background:
            "radial-gradient(ellipse at 50% 40%, rgba(124,58,237,0.18), rgba(236,72,153,0.08) 45%, transparent 72%)",
        }}
      />

      <div className="studio-card relative overflow-hidden rounded-3xl border border-white/12 shadow-[0_28px_72px_-24px_rgba(0,0,0,0.88)]">
        <div className="filmstrip-edge opacity-35" />
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-black/50 px-5 py-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-widest text-cyan-300">
              <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_10px_#22D3EE]" />
              AI TIMELINE SCANNER
            </span>
            <span className="hidden text-xs text-zinc-500 sm:inline">
              Deep Focus Podcast #142 · 1h 12m
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="rounded-lg border border-white/10 bg-black/60 px-2.5 py-1 font-mono text-xs tabular-nums text-zinc-200">
              {activeMarker.timecode}{" "}
              <span className="text-zinc-500">/ 01:12:40</span>
            </span>
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={
                playing ? "Pause timeline scanner" : "Play timeline scanner"
              }
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/12 bg-white/[0.06] text-zinc-200 transition hover:border-violet-400/50 hover:text-white"
            >
              {playing ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        <div className="p-5 sm:p-7">
          {/* Long Video Waveform Timeline + Pure-CSS GPU Laser Playhead */}
          <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#07080f] px-3 py-5">
            {DEMO_MARKERS.map((m, idx) => {
              const isCurrent = idx === activeIdx;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setActiveIdx(idx);
                    setPlaying(false);
                  }}
                  style={{
                    left: `${m.positionPct}%`,
                    width: `${m.widthPct}%`,
                    borderColor: isCurrent
                      ? `${m.colorHex}cc`
                      : `${m.colorHex}55`,
                    backgroundColor: isCurrent
                      ? `${m.colorHex}2e`
                      : `${m.colorHex}14`,
                    boxShadow: isCurrent ? `0 0 22px ${m.colorHex}55` : "none",
                  }}
                  className="absolute inset-y-2 z-10 cursor-pointer rounded-lg border transition-all duration-300"
                  title={`Jump to ${m.hookTitle}`}
                >
                  <span
                    className="absolute -top-0.5 left-1.5 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-white"
                    style={{ backgroundColor: m.colorHex }}
                  >
                    {m.score}
                  </span>
                </button>
              );
            })}

            {/* Static Gradient Waveform (zero per-frame React updates) */}
            <div className="relative z-0 flex h-16 items-end justify-between gap-[2px] px-1">
              {WAVEFORM_BARS.map((h, idx) => (
                <span
                  key={idx}
                  style={{ height: `${h}%` }}
                  className="w-full rounded-full bg-gradient-to-t from-violet-500/55 via-pink-500/45 to-cyan-300/60"
                />
              ))}
            </div>

            {/* Pure CSS GPU Scanner Playhead */}
            <div
              aria-hidden="true"
              className={`animate-timeline-laser pointer-events-none absolute inset-y-0 z-20 w-[2px] bg-gradient-to-b from-cyan-300 via-white to-violet-400 shadow-[0_0_18px_3px_rgba(34,211,238,0.85)] ${
                isAnimating ? "" : "animate-timeline-laser-paused"
              }`}
              style={
                !isAnimating
                  ? { left: `${activeMarker.positionPct + 4}%` }
                  : undefined
              }
            >
              <span className="absolute -top-1 -left-[5px] h-3 w-3 rotate-45 rounded-[2px] bg-cyan-300 shadow-[0_0_12px_#22D3EE]" />
            </div>
          </div>

          {/* Extracted 9:16 Vertical Short Clips */}
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {DEMO_MARKERS.map((clip, idx) => {
              const active = idx === activeIdx;
              const liveWordIndex = active
                ? wordTick % clip.captionWords.length
                : clip.highlightWordIdx;

              return (
                <div
                  key={clip.id}
                  onClick={() => {
                    setActiveIdx(idx);
                    setPlaying(false);
                  }}
                  className={`cursor-pointer rounded-2xl border p-4 transition-all duration-300 ${
                    active
                      ? "-translate-y-1 border-violet-400/60 bg-gradient-to-b from-violet-500/18 to-[#0a0c15]/95 shadow-[0_18px_40px_-14px_rgba(124,58,237,0.48)]"
                      : "border-white/10 bg-white/[0.025] opacity-80 hover:border-white/20 hover:opacity-100"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant={clip.badgeVariant}>{clip.category}</Badge>
                      <span className="font-mono text-[11px] text-zinc-400">
                        {clip.duration}
                      </span>
                    </div>
                    <ScoreRing score={clip.score} size={42} />
                  </div>

                  <div className="relative mt-3 flex min-h-[176px] flex-col justify-between gap-2.5 overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-[#151829] via-[#0b0d17] to-[#05060a] p-3.5">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-10 -right-10 h-32 w-32 rounded-full"
                      style={{
                        background: `radial-gradient(circle, ${clip.colorHex}33 0%, transparent 70%)`,
                      }}
                    />

                    <div className="relative z-10 flex items-center justify-between gap-2 text-[10px]">
                      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-black/60 px-2 py-0.5 font-mono text-zinc-300">
                        <Sparkles className="h-2.5 w-2.5 shrink-0 text-amber-400" />
                        9:16 Face-Tracked
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-zinc-400">
                        <Volume2 className="h-3 w-3 text-cyan-300" />
                        HD
                      </span>
                    </div>

                    <div className="relative z-10 mx-auto max-w-[95%] rounded-lg border border-white/15 bg-black/75 px-2.5 py-1.5 text-center font-display text-[11px] font-bold leading-tight text-white">
                      {clip.hookTitle}
                    </div>

                    <div className="relative z-10 flex flex-wrap items-center justify-center gap-1 pt-1 text-center font-display text-xs font-black tracking-tight">
                      {clip.captionWords.map((word, wIdx) => {
                        const isLit = wIdx === liveWordIndex;
                        return (
                          <span
                            key={`${clip.id}-${wIdx}`}
                            className={`rounded px-1 py-0.5 transition-colors duration-150 ${
                              isLit
                                ? idx === 0
                                  ? "bg-amber-400 text-black"
                                  : idx === 1
                                    ? "bg-pink-500 text-white"
                                    : "bg-cyan-400 text-black"
                                : "text-white/90"
                            }`}
                          >
                            {word}
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  <p className="mt-3 text-xs leading-relaxed text-zinc-300">
                    <span className="font-semibold text-violet-300">
                      Takeaway:{" "}
                    </span>
                    {clip.moral}
                  </p>
                  <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-zinc-500">
                    <span>{clip.timecode}</span>
                    <span className="text-emerald-400">● Moment locked</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="filmstrip-edge opacity-35" />
      </div>
    </div>
  );
}
