"use client";

import { useEffect, useState } from "react";

export const CAPTION_STYLE_IDS = [
  "default",
  "bold_yellow",
  "neon_cyan",
  "electric_green",
  "minimal_white",
  "fire_punch",
  "cinematic_gold",
  "karaoke_box",
  "glitch_rgb",
  "word_by_word",
] as const;

export type CaptionStylePreset = (typeof CAPTION_STYLE_IDS)[number];

interface PresetMeta {
  id: CaptionStylePreset;
  name: string;
  tag: "Viral" | "Cinematic" | "Kinetic" | "Clean";
  animLabel: string;
  vibe: string;
  baseClass: string;
  highlightClass: string;
  badgeBg: string;
  singleWord?: boolean;
  boxWrapper?: boolean;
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
    id: "fire_punch",
    name: "Viral Fire",
    tag: "Viral",
    animLabel: "Slam & Tilt",
    vibe: "Fiery orange-red impact slam",
    baseClass: "text-white font-black uppercase drop-shadow-[0_3px_0_#000]",
    highlightClass: "text-orange-400 scale-115 -rotate-2 drop-shadow-[0_0_12px_rgba(249,115,22,0.85)]",
    badgeBg: "bg-orange-500/20 text-orange-200 border-orange-400/40",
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
    id: "cinematic_gold",
    name: "Cinema Gold",
    tag: "Cinematic",
    animLabel: "Letter Spread",
    vibe: "Trailer gold expanding kerning",
    baseClass: "text-zinc-100 font-bold uppercase tracking-wider drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)]",
    highlightClass: "text-amber-300 tracking-[0.18em]",
    badgeBg: "bg-amber-500/20 text-amber-200 border-amber-400/40",
  },
  {
    id: "neon_cyan",
    name: "Cyber Neon",
    tag: "Kinetic",
    animLabel: "Glow Pulse",
    vibe: "Electric cyan halo bloom",
    baseClass: "text-zinc-100 font-extrabold uppercase drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]",
    highlightClass: "text-cyan-300 scale-110 drop-shadow-[0_0_12px_rgba(34,211,238,0.9)]",
    badgeBg: "bg-cyan-400/20 text-cyan-200 border-cyan-400/40",
  },
  {
    id: "electric_green",
    name: "Beast Green",
    tag: "Viral",
    animLabel: "Elastic Bounce",
    vibe: "High-energy lime squash pop",
    baseClass: "text-white font-black uppercase drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]",
    highlightClass: "text-lime-300 scale-115 -translate-y-0.5 drop-shadow-[0_0_12px_rgba(132,204,22,0.85)]",
    badgeBg: "bg-emerald-400/20 text-emerald-200 border-emerald-400/40",
  },
  {
    id: "karaoke_box",
    name: "Karaoke Pill",
    tag: "Kinetic",
    animLabel: "Box Highlight",
    vibe: "Dark pill bar + magenta pop",
    baseClass: "text-white font-extrabold uppercase",
    highlightClass: "text-fuchsia-300 scale-110",
    badgeBg: "bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/40",
    boxWrapper: true,
  },
  {
    id: "glitch_rgb",
    name: "Glitch Kinetic",
    tag: "Kinetic",
    animLabel: "Tilt Snap",
    vibe: "Italic cyber-pink snap angle",
    baseClass: "text-white font-black italic uppercase drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]",
    highlightClass: "text-pink-400 scale-115 -rotate-3 drop-shadow-[0_0_10px_rgba(236,72,153,0.9)]",
    badgeBg: "bg-pink-500/20 text-pink-200 border-pink-400/40",
  },
  {
    id: "minimal_white",
    name: "Minimal Cinema",
    tag: "Clean",
    animLabel: "Smooth Fade",
    vibe: "Editorial clean film subtitle",
    baseClass: "text-zinc-200 font-medium tracking-wide drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]",
    highlightClass: "text-white font-semibold",
    badgeBg: "bg-white/10 text-zinc-200 border-white/20",
  },
];

const DEMO_WORDS = ["PROTECT", "YOUR", "PEAK", "HOURS"];

interface CaptionStylePreviewProps {
  value: CaptionStylePreset;
  onChange: (next: CaptionStylePreset) => void;
  disabled?: boolean;
}

export function CaptionStylePreview({
  value,
  onChange,
  disabled = false,
}: CaptionStylePreviewProps) {
  const active =
    CAPTION_PRESETS.find((p) => p.id === value) ?? CAPTION_PRESETS[0];

  const [wordIdx, setWordIdx] = useState(0);

  useEffect(() => {
    if (disabled) return;
    const id = window.setInterval(() => {
      setWordIdx((prev) => (prev + 1) % DEMO_WORDS.length);
    }, 680);
    return () => window.clearInterval(id);
  }, [disabled]);

  return (
    <div className="grid gap-4 sm:grid-cols-[1fr_176px]">
      <div className="grid max-h-[300px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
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

      {/* Live Animated 9:16 Mini Frame Preview */}
      <div className="relative mx-auto flex aspect-[9/16] w-[170px] flex-col justify-between overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-zinc-800 via-zinc-900 to-black p-3 shadow-xl">
        <div className="flex items-center justify-between">
          <span
            className={`rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider ${active.badgeBg}`}
          >
            {active.animLabel}
          </span>
          <span className="font-mono text-[9px] text-zinc-400">9:16 SAFE</span>
        </div>

        {/* Simulated wrapped hook banner */}
        <div className="rounded-lg border border-white/15 bg-black/70 px-2 py-1.5 text-center text-[10px] font-bold leading-tight text-white">
          Stop chasing someone else&apos;s scoreboard
        </div>

        {/* Live animated caption preview */}
        <div className="mb-4 px-1 text-center text-xs leading-snug">
          {active.singleWord ? (
            <span
              className={`inline-block transition-all duration-150 ${active.baseClass} ${active.highlightClass}`}
            >
              {DEMO_WORDS[wordIdx]}
            </span>
          ) : (
            <span
              className={`inline-flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5 ${
                active.boxWrapper ? "rounded-lg bg-black/75 px-2 py-1" : ""
              }`}
            >
              {DEMO_WORDS.slice(0, 3).map((word, idx) => {
                const isActive = idx === wordIdx % 3;
                const displayWord =
                  active.id === "minimal_white"
                    ? word.charAt(0) + word.slice(1).toLowerCase()
                    : word;
                return (
                  <span
                    key={word}
                    className={`inline-block transition-all duration-150 ${
                      active.baseClass
                    } ${isActive ? active.highlightClass : ""}`}
                  >
                    {displayWord}
                  </span>
                );
              })}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
