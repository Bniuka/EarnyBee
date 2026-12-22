"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Clapperboard, Cpu, Radio, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

export interface VideoProcessingStageProps {
  /** Backend job status: queued, fetching, transcribing, analyzing, rendering_previews, exporting, rendering, done */
  status: string;
  /** Backend reported percentage (0-100) */
  progress: number;
  /** Context mode so copy fits either initial analysis or final HD export */
  mode?: "analyzing" | "exporting";
  /** Optional title of the video being processed */
  videoTitle?: string | null;
  /** Optional helper subtitle */
  subtitle?: string;
  /** Compact horizontal banner layout (great above clip cards while exporting) */
  compact?: boolean;
  className?: string;
}

interface StageDef {
  key: string;
  label: string;
  shortDesc: string;
  messages: readonly string[];
  activityLine: string;
}

const ANALYSIS_STAGES: readonly StageDef[] = [
  {
    key: "fetching",
    label: "Fetching",
    shortDesc: "Connecting to source & reading metadata",
    activityLine: "Connected to video stream · extracting audio track & duration",
    messages: [
      "Pulling your video stream into EarnyBee Studio...",
      "Checking audio clarity, resolution, and frame rate...",
      "Preparing source timeline for fast AI scanning...",
    ],
  },
  {
    key: "transcribing",
    label: "Transcribing",
    shortDesc: "Word-level speech & pause timestamps",
    activityLine: "Mapping every spoken word & pause to millisecond timestamps",
    messages: [
      "Listening closely to every word and pause...",
      "Locking exact sentence boundaries so cuts never clip mid-word...",
      "Syncing word-level timing for kinetic captions...",
    ],
  },
  {
    key: "analyzing",
    label: "Finding moments",
    shortDesc: "AI scoring hooks, morals & emotions",
    activityLine: "Two-pass AI scoring viral hooks, life lessons & emotional peaks",
    messages: [
      "Hunting for thumb-stopping hooks in the first 3 seconds...",
      "Scoring excitement, life lessons, and emotional story arcs...",
      "Filtering out filler and ranking your highest-retention clips...",
    ],
  },
  {
    key: "rendering",
    label: "Building previews",
    shortDesc: "9:16 active-speaker previews ready to tick",
    activityLine: "Generating 9:16 active-speaker preview clips for your review",
    messages: [
      "Reframing to 9:16 vertical with active-speaker tracking...",
      "Polishing preview clips so you can pick only the winners...",
      "Almost there — getting your preview cards ready...",
    ],
  },
];

const EXPORT_STAGES: readonly StageDef[] = [
  {
    key: "queued",
    label: "Preparing",
    shortDesc: "Locking selected clips & style presets",
    activityLine: "Verified credit reservation · queuing selected clips",
    messages: [
      "Locking in your selected moments and caption style...",
      "Spinning up the EarnyBee FFmpeg render pipeline...",
    ],
  },
  {
    key: "reframe",
    label: "Smart 9:16 Crop",
    shortDesc: "Face-tracking active speaker framing",
    activityLine: "Tracking active speaker faces for centered 9:16 vertical crop",
    messages: [
      "Tracking faces so the speaker stays dead-center in 9:16...",
      "Smoothing camera pans across scene cuts...",
    ],
  },
  {
    key: "captions",
    label: "Captions & Audio",
    shortDesc: "Burning word highlights & -16 LUFS audio",
    activityLine: "Burning animated word-by-word captions & normalizing -16 LUFS audio",
    messages: [
      "Burning crisp word-by-word animated captions...",
      "Balancing broadcast -16 LUFS audio and ducking background music...",
    ],
  },
  {
    key: "finalizing",
    label: "Finalizing HD",
    shortDesc: "Encoding & uploading download links",
    activityLine: "Encoding final MP4 files and unlocking instant download links",
    messages: [
      "Encoding crisp post-ready MP4s for Reels, Shorts & TikTok...",
      "Uploading finished clips — credits settle one clip at a time...",
    ],
  },
];

const EQ_BAR_HEIGHTS = [36, 72, 54, 92, 64, 86, 48, 96, 58, 78, 42, 68];

function mapStageIndex(status: string, mode: "analyzing" | "exporting", progress: number): number {
  if (mode === "exporting") {
    if (status === "done") return 4;
    if (progress >= 80) return 3;
    if (progress >= 55) return 2;
    if (progress >= 25) return 1;
    return 0;
  }

  switch (status) {
    case "queued":
    case "fetching":
      return 0;
    case "transcribing":
      return 1;
    case "analyzing":
      return 2;
    case "rendering_previews":
    case "awaiting_selection":
    case "exporting":
    case "rendering":
      return 3;
    case "done":
      return 4;
    default:
      return 0;
  }
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export function VideoProcessingStage({
  status,
  progress,
  mode = "analyzing",
  videoTitle,
  subtitle,
  compact = false,
  className,
}: VideoProcessingStageProps) {
  const stages = mode === "exporting" ? EXPORT_STAGES : ANALYSIS_STAGES;
  const stageIdx = mapStageIndex(status, mode, progress);
  const activeStage = stages[Math.min(stageIdx, stages.length - 1)] ?? stages[0];

  const [elapsedSec, setElapsedSec] = useState(0);
  const [messageTick, setMessageTick] = useState(0);
  const [smoothProgress, setSmoothProgress] = useState(Math.max(8, progress));

  // Live elapsed timer so the user always sees real-time progress ticking
  useEffect(() => {
    if (status === "done" || status === "failed") return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [status]);

  // Rotate friendly mascot status updates every 3.2s
  useEffect(() => {
    if (status === "done" || status === "failed") return;
    const id = window.setInterval(() => {
      setMessageTick((prev) => prev + 1);
    }, 3200);
    return () => window.clearInterval(id);
  }, [status]);

  // Gently ease perceived progress upward toward the next stage cap without stalling
  useEffect(() => {
    if (status === "done") {
      setSmoothProgress(100);
      return;
    }
    if (status === "failed") {
      return;
    }
    const base = Math.max(8, Math.min(96, progress));
    setSmoothProgress((prev) => Math.max(prev, base));

    const stageCap = Math.min(96, Math.max(base + 18, (stageIdx + 1) * 24));
    const id = window.setInterval(() => {
      setSmoothProgress((prev) => {
        if (prev >= stageCap) return prev;
        return Math.min(stageCap, prev + 1);
      });
    }, 950);

    return () => window.clearInterval(id);
  }, [progress, stageIdx, status]);

  const currentSpeech = useMemo(() => {
    const msgs = activeStage.messages;
    return msgs[messageTick % msgs.length] ?? msgs[0];
  }, [activeStage, messageTick]);

  const visibleLogs = useMemo(() => {
    return stages.slice(0, Math.min(stageIdx + 1, stages.length)).map((st, idx) => ({
      id: st.key,
      done: idx < stageIdx || status === "done",
      text: st.activityLine,
      stepNum: `0${idx + 1}`,
    }));
  }, [stages, stageIdx, status]);

  return (
    <section
      className={cn(
        "gradient-border-box mx-auto w-full",
        compact ? "max-w-none" : "max-w-4xl",
        className
      )}
      aria-live="polite"
    >
      <div className="relative overflow-hidden rounded-[calc(1.125rem-1.5px)] bg-[#080a13] p-5 sm:p-7">
        {/* Soft static radial studio glow behind mascot */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -left-16 h-72 w-72 rounded-full"
          style={{
            background:
              "radial-gradient(circle, rgba(124,58,237,0.28) 0%, rgba(236,72,153,0.12) 45%, transparent 72%)",
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 -bottom-24 h-72 w-72 rounded-full"
          style={{
            background:
              "radial-gradient(circle, rgba(34,211,238,0.18) 0%, transparent 70%)",
          }}
        />

        {/* Top Live Status Strip */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-2.5 w-2.5">
              {status !== "failed" && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400 opacity-75" />
              )}
              <span
                className={cn(
                  "relative inline-flex h-2.5 w-2.5 rounded-full",
                  status === "failed" ? "bg-rose-400" : "bg-cyan-400"
                )}
              />
            </span>
            <span
              className={cn(
                "font-mono text-[11px] font-semibold uppercase tracking-[0.18em]",
                status === "failed" ? "text-rose-300" : "text-cyan-300"
              )}
            >
              {status === "failed"
                ? "EARNYBEE JOB FAILED"
                : mode === "exporting"
                  ? "EARNYBEE RENDER ENGINE LIVE"
                  : "EARNYBEE AI STUDIO WORKING"}
            </span>
            <span className="hidden rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] text-zinc-300 sm:inline-flex">
              {status.replace(/_/g, " ").toUpperCase()}
            </span>
          </div>

          <div className="flex items-center gap-3 font-mono text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/50 px-2.5 py-1 text-zinc-300">
              <Radio className="h-3.5 w-3.5 text-pink-400" />
              Elapsed <strong className="tabular-nums text-white">{formatElapsed(elapsedSec)}</strong>
            </span>
            <span className="rounded-full border border-violet-400/40 bg-violet-500/15 px-2.5 py-1 font-bold tabular-nums text-violet-200">
              {Math.round(smoothProgress)}%
            </span>
          </div>
        </div>

        {/* Main Studio Booth Layout */}
        <div
          className={cn(
            "relative z-10 mt-5 grid items-center gap-6",
            compact ? "lg:grid-cols-[200px_1fr]" : "lg:grid-cols-[240px_1fr]"
          )}
        >
          {/* Left: Animated EarnyBee Mascot Booth */}
          <div className="relative mx-auto flex flex-col items-center justify-center">
            {/* Circular neon booth backdrop + animated equalizer bars */}
            <div className="relative flex h-44 w-44 items-center justify-center rounded-full border border-violet-400/30 bg-gradient-to-b from-violet-500/15 via-fuchsia-500/10 to-black/60 shadow-[0_0_50px_-10px_rgba(124,58,237,0.55)] sm:h-48 sm:w-48">
              {/* Animated equalizer bars behind the mascot */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-6 bottom-6 flex h-16 items-end justify-between gap-1 opacity-55"
              >
                {EQ_BAR_HEIGHTS.map((h, i) => (
                  <span
                    key={i}
                    className="animate-eq-bar w-1.5 rounded-full bg-gradient-to-t from-violet-500 via-pink-400 to-cyan-300"
                    style={{
                      height: `${h}%`,
                      animationDelay: `${i * 0.09}s`,
                      animationDuration: `${0.85 + (i % 4) * 0.22}s`,
                    }}
                  />
                ))}
              </div>

              {/* Floating EarnyBee Girl Mascot */}
              <img
                src="/brand/mascot-girl.png"
                alt="EarnyBee Studio Assistant working on your video"
                className="animate-mascot-float relative z-10 h-40 w-auto object-contain drop-shadow-[0_14px_24px_rgba(124,58,237,0.45)] sm:h-44"
              />

              {/* Orbiting EarnyBee Bee Logo Emblem */}
              <div className="absolute -right-1 -bottom-1 z-20 flex h-11 w-11 items-center justify-center rounded-2xl border border-violet-400/50 bg-[#070811] p-1.5 shadow-[0_0_24px_rgba(124,58,237,0.65)]">
                <img
                  src="/brand/bee-logo.png"
                  alt="EarnyBee"
                  className="h-7 w-7 object-contain"
                />
              </div>
            </div>

            {/* Mascot role badge */}
            <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-violet-400/30 bg-violet-500/12 px-3 py-1 text-[11px] font-semibold text-violet-200">
              <Sparkles className="h-3 w-3 text-amber-300" />
              Bee Editor · Active
            </div>
          </div>

          {/* Right: Live Speech Bubble, Shimmer Progress, Stepper & Console */}
          <div className="min-w-0 space-y-4 text-left">
            <div>
              {videoTitle && (
                <p className="truncate font-mono text-xs text-zinc-400">
                  SOURCE: <span className="text-zinc-200">{videoTitle}</span>
                </p>
              )}
              <h2 className="mt-1 font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
                {status === "failed"
                  ? "Processing could not complete"
                  : mode === "exporting"
                    ? "Rendering your selected viral clips..."
                    : "Finding your best moments..."}
              </h2>
              <p className="mt-1 text-xs text-zinc-400 sm:text-sm">
                {subtitle ??
                  (mode === "exporting"
                    ? "Credits settle one clip at a time as each finishes — failed clips auto-refund once."
                    : "Only the analysis fee was charged. Clip credits are never reserved until you preview and press Export.")}
              </p>
            </div>

            {/* Mascot Live Speech Bubble */}
            <div className="flex items-center gap-3 rounded-xl border border-violet-400/35 bg-violet-500/10 px-4 py-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/25 text-violet-200">
                {mode === "exporting" ? (
                  <Clapperboard className="h-4 w-4" />
                ) : (
                  <Cpu className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-violet-300">
                  NOW WORKING ON · STAGE 0{Math.min(stageIdx + 1, stages.length)} / 0{stages.length}
                </p>
                <p className="mt-0.5 text-sm font-medium text-white">
                  {currentSpeech}
                </p>
              </div>
            </div>

            {/* Animated Progress Bar with Moving Highlight Beam */}
            <div>
              <div className="relative h-2.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] transition-all duration-700 ease-out"
                  style={{ width: `${Math.max(8, Math.min(100, smoothProgress))}%` }}
                >
                  <span
                    aria-hidden="true"
                    className="animate-beam-slide absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/55 to-transparent"
                  />
                </div>
              </div>

              {/* 4-Stage Pipeline Cards */}
              <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {stages.map((stage, idx) => {
                  const done = idx < stageIdx || status === "done";
                  const current = idx === stageIdx && status !== "done";
                  return (
                    <div
                      key={stage.key}
                      className={cn(
                        "rounded-xl border p-2.5 text-xs transition-colors",
                        current
                          ? "border-violet-400/65 bg-violet-500/18 text-white"
                          : done
                            ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                            : "border-white/[0.08] bg-white/[0.02] text-zinc-500"
                      )}
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        {done ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : current ? (
                          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-cyan-400" />
                        ) : (
                          <span className="font-mono text-[10px] text-zinc-500">
                            0{idx + 1}
                          </span>
                        )}
                        <span className="truncate">{stage.label}</span>
                      </div>
                      {!compact && (
                        <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-zinc-400">
                          {stage.shortDesc}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Live Studio Console Feed */}
            {!compact && (
              <div className="rounded-xl border border-white/[0.08] bg-black/55 px-3.5 py-2.5 font-mono text-[11px]">
                <div className="space-y-1.5">
                  {visibleLogs.map((entry, idx) => {
                    const isLatest = idx === visibleLogs.length - 1 && status !== "done";
                    return (
                      <div
                        key={entry.id}
                        className={cn(
                          "flex items-center gap-2",
                          entry.done ? "text-emerald-300/90" : "text-zinc-200"
                        )}
                      >
                        <span className="text-zinc-500">[{entry.stepNum}]</span>
                        <span className="truncate">{entry.text}</span>
                        {isLatest && (
                          <span className="inline-block h-3 w-1.5 animate-pulse bg-cyan-400" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
