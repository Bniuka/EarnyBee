"use client";

import { useEffect, useState } from "react";
import {
  CAPTION_POSITION_OPTIONS,
  CAPTION_POSITIONS,
  CAPTION_STYLE_IDS,
  parseCaptionStyleAndPosition,
  type CaptionPosition,
  type CaptionStylePreset,
} from "@/lib/captions";
import { EditorialMixCanvasPreview } from "./EditorialMixCanvasPreview";

export {
  CAPTION_POSITION_OPTIONS,
  CAPTION_POSITIONS,
  CAPTION_STYLE_IDS,
  parseCaptionStyleAndPosition,
  type CaptionPosition,
  type CaptionStylePreset,
};

interface PresetMeta {
  id: CaptionStylePreset;
  name: string;
  tag: "Viral" | "Kinetic" | "Editorial";
  animLabel: string;
  vibe: string;
  baseClass: string;
  highlightClass: string;
  badgeBg: string;
  singleWord?: boolean;
  kineticStack?: boolean;
  editorialMix?: boolean;
}

export const CAPTION_PRESETS: readonly PresetMeta[] = [
  {
    id: "default",
    name: "Studio Pop",
    tag: "Viral",
    animLabel: "Spring Pop",
    vibe: "Crisp white + golden pop",
    baseClass: "text-white font-extrabold uppercase drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]",
    highlightClass: "text-amber-300 scale-110",
    badgeBg: "bg-amber-400/20 text-amber-200 border-amber-400/40",
  },
  {
    id: "bold_yellow",
    name: "Viral Hormozi",
    tag: "Viral",
    animLabel: "Punch Slam",
    vibe: "Bold TikTok yellow punch",
    baseClass: "text-white font-black uppercase drop-shadow-[0_3px_0_#000]",
    highlightClass: "text-yellow-300 scale-115 drop-shadow-[0_3px_0_#000]",
    badgeBg: "bg-yellow-400/20 text-yellow-200 border-yellow-400/40",
  },
  {
    id: "word_by_word",
    name: "Hyper Focus",
    tag: "Viral",
    animLabel: "1-Word Slam",
    vibe: "One huge word at a time",
    baseClass: "text-white font-black uppercase text-base tracking-tight drop-shadow-[0_3px_0_#000]",
    highlightClass: "text-yellow-300 scale-115 drop-shadow-[0_3px_0_#000]",
    badgeBg: "bg-amber-400/20 text-amber-200 border-amber-400/40",
    singleWord: true,
  },
  {
    id: "kinetic_editorial",
    name: "Kinetic Edit",
    tag: "Kinetic",
    animLabel: "Kinetic Stack",
    vibe: "Stacked Helvetica motion + red/gold hits",
    baseClass: "text-white font-bold tracking-[-0.05em] drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]",
    highlightClass: "text-amber-300",
    badgeBg: "bg-red-500/20 text-red-200 border-red-400/40",
    kineticStack: true,
  },
  {
    id: "editorial_mix",
    name: "Editorial Mix",
    tag: "Editorial",
    animLabel: "Hard-Cut Mix",
    vibe: "Difference blend, behind-speaker & scripts",
    baseClass: "text-white font-extrabold tracking-tight",
    highlightClass: "text-yellow-300",
    badgeBg: "bg-yellow-400/20 text-yellow-200 border-yellow-400/40",
    editorialMix: true,
  },
];

const DEMO_WORDS = ["PROTECT", "YOUR", "PEAK", "HOURS"];

const KINETIC_DEMO_FRAMES: readonly {
  top?: string;
  hero: string;
  bottom?: string;
  heroClass: string;
}[] = [
  { top: "All the", hero: "what-if's", heroClass: "text-white" },
  { top: "overcome", hero: "fear.", heroClass: "text-red-500" },
  {
    top: "All the",
    hero: "scenarios",
    bottom: "that you create",
    heroClass: "text-amber-400",
  },
  { hero: "inside", bottom: "your own mind", heroClass: "text-white" },
];

interface CaptionStylePreviewProps {
  value: CaptionStylePreset;
  onChange: (next: CaptionStylePreset) => void;
  position?: CaptionPosition;
  onPositionChange?: (next: CaptionPosition) => void;
  disabled?: boolean;
}

export function CaptionStylePreview({
  value,
  onChange,
  position = "bottom",
  onPositionChange,
  disabled = false,
}: CaptionStylePreviewProps) {
  const active =
    CAPTION_PRESETS.find((p) => p.id === value) ?? CAPTION_PRESETS[0];

  const [wordIdx, setWordIdx] = useState(0);

  useEffect(() => {
    if (disabled) return;
    const ms = active.kineticStack ? 1200 : 680;
    const id = window.setInterval(() => {
      setWordIdx((prev) => (prev + 1) % DEMO_WORDS.length);
    }, ms);
    return () => window.clearInterval(id);
  }, [disabled, active.kineticStack]);

  const verticalAlignClass =
    position === "top"
      ? "justify-start pt-2"
      : position === "middle"
        ? "justify-center"
        : "justify-end pb-3";

  const activePosMeta =
    CAPTION_POSITION_OPTIONS.find((p) => p.id === position) ??
    CAPTION_POSITION_OPTIONS[2];

  return (
    <div className="grid gap-4 sm:grid-cols-[1fr_176px]">
      <div className="space-y-3">
        <div className="grid max-h-[260px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
          {CAPTION_PRESETS.map((preset) => {
            const selected = preset.id === value;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                onClick={() => onChange(preset.id)}
                className={`rounded-xl border px-3 py-2.5 text-left transition disabled:opacity-45 ${
                  selected
                    ? "border-violet-400/70 bg-violet-500/18 text-white"
                    : "border-white/10 bg-white/[0.02] text-zinc-300 hover:border-white/20"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold">
                    {preset.name}
                  </span>
                  <span className="shrink-0 rounded-full border border-white/12 bg-black/40 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-zinc-300">
                    {preset.tag}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-zinc-400">
                  <span className="font-medium text-violet-300">
                    {preset.animLabel}
                  </span>{" "}
                  · {preset.vibe}
                </p>
              </button>
            );
          })}
        </div>

        {onPositionChange && (
          <div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Text Animation Position (Centered)
              </span>
              <span className="font-mono text-[10px] text-violet-300">
                {activePosMeta.label}
              </span>
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-2">
              {CAPTION_POSITION_OPTIONS.map((opt) => {
                const selected = position === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => onPositionChange(opt.id)}
                    title={opt.hint}
                    className={`rounded-xl border px-2.5 py-2 text-center text-xs font-semibold transition disabled:opacity-45 ${
                      selected
                        ? "border-violet-400/70 bg-violet-500/20 text-white ring-1 ring-violet-400/35"
                        : "border-white/10 bg-white/[0.02] text-zinc-300 hover:border-white/20"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Live Animated 9:16 Mini Frame Preview */}
      {active.editorialMix ? (
        <div className="relative mx-auto aspect-[9/16] w-[170px] overflow-hidden rounded-2xl border border-yellow-400/35 bg-black shadow-xl">
          <EditorialMixCanvasPreview
            aspect="9:16"
            disabled={disabled}
            className="h-full w-full"
          />
          <div className="pointer-events-none absolute top-2 right-2 left-2 flex items-center justify-between">
            <span
              className={`rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider backdrop-blur-xs ${active.badgeBg}`}
            >
              {active.animLabel}
            </span>
            <span className="rounded bg-black/70 px-1.5 py-0.5 font-mono text-[8px] uppercase text-zinc-300">
              Diff + Matte
            </span>
          </div>
        </div>
      ) : (
      <div className="relative mx-auto flex aspect-[9/16] w-[170px] flex-col overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-zinc-800 via-zinc-900 to-black p-3 shadow-xl">
        <div className="flex items-center justify-between">
          <span
            className={`rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${active.badgeBg}`}
          >
            {active.animLabel}
          </span>
          <span className="font-mono text-[9px] uppercase text-zinc-400">
            {activePosMeta.shortLabel}
          </span>
        </div>

        {/* Simulated wrapped hook banner at top */}
        <div className="mt-2 rounded-lg border border-white/15 bg-black/70 px-2 py-1 text-center text-[9px] font-bold leading-tight text-white">
          Stop chasing someone else&apos;s scoreboard
        </div>

        {/* Live animated caption preview positioned at Top / Middle / Bottom Center */}
        <div
          className={`flex flex-1 flex-col items-center px-1 text-center text-xs leading-snug transition-all duration-200 ${verticalAlignClass}`}
        >
          {active.kineticStack ? (
            (() => {
              const frame =
                KINETIC_DEMO_FRAMES[wordIdx % KINETIC_DEMO_FRAMES.length];
              return (
                <div
                  key={wordIdx}
                  className="flex flex-col items-center justify-center leading-none transition-all duration-300"
                >
                  {frame.top && (
                    <span className="text-[10px] font-normal tracking-tight text-zinc-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.8)]">
                      {frame.top}
                    </span>
                  )}
                  <span
                    className={`-my-0.5 text-[22px] font-bold leading-[0.95] tracking-[-0.06em] drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)] ${frame.heroClass}`}
                  >
                    {frame.hero}
                  </span>
                  {frame.bottom && (
                    <span className="mt-0.5 text-[10px] font-normal tracking-tight text-zinc-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.8)]">
                      {frame.bottom}
                    </span>
                  )}
                </div>
              );
            })()
          ) : active.singleWord ? (
            <span
              className={`inline-block transition-all duration-150 ${active.baseClass} ${active.highlightClass}`}
            >
              {DEMO_WORDS[wordIdx]}
            </span>
          ) : (
            <span className="inline-flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5">
              {DEMO_WORDS.slice(0, 3).map((word, idx) => {
                const isActive = idx === wordIdx % 3;
                return (
                  <span
                    key={word}
                    className={`inline-block transition-all duration-150 ${
                      active.baseClass
                    } ${isActive ? active.highlightClass : ""}`}
                  >
                    {word}
                  </span>
                );
              })}
            </span>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
