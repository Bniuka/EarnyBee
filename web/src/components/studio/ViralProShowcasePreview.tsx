"use client";

import { useEffect, useState } from "react";

interface DemoBeat {
  kind: "dialogue" | "action" | "outro";
  flash: "none" | "red" | "green" | "gold" | "white";
  words?: ReadonlyArray<{
    text: string;
    color: string;
    glow: string;
    hollow?: boolean;
  }>;
  actionTag?: {
    text: string;
    color: string;
    glow: string;
  };
  emoji?: string;
  sfxLabel: string;
}

const VIRAL_PRO_DEMO_BEATS: readonly DemoBeat[] = [
  {
    kind: "action",
    flash: "red",
    actionTag: {
      text: "*SHOCKED*",
      color: "#FF3333",
      glow: "0 0 14px rgba(255,40,40,0.95), 0 0 28px rgba(255,40,40,0.65)",
    },
    sfxLabel: "🔊 VINE BOOM + RED FLASH",
  },
  {
    kind: "dialogue",
    flash: "none",
    words: [
      {
        text: "BRO",
        color: "#FFFFFF",
        glow: "0 0 10px rgba(255,255,255,0.6)",
      },
      {
        text: "NO",
        color: "#FFD800",
        glow: "0 0 14px rgba(255,216,0,0.9)",
      },
      {
        text: "WAY!",
        color: "#FF2A2A",
        glow: "0 0 16px rgba(255,42,42,0.95)",
      },
    ],
    emoji: "🤯",
    sfxLabel: "🔊 POP + PUNCH ZOOM",
  },
  {
    kind: "dialogue",
    flash: "green",
    words: [
      {
        text: "IT'S",
        color: "#39FF14",
        glow: "0 0 16px rgba(57,255,20,0.95)",
      },
      {
        text: "OKAY",
        color: "#39FF14",
        glow: "0 0 16px rgba(57,255,20,0.95)",
      },
      {
        text: "I GOT YOU",
        color: "#FF3CD8",
        glow: "0 0 14px rgba(255,60,216,0.9)",
        hollow: true,
      },
    ],
    sfxLabel: "🔊 GREEN GLOW + SPARKLE",
  },
  {
    kind: "outro",
    flash: "gold",
    actionTag: {
      text: "*W MOMENT*",
      color: "#4DFF3B",
      glow: "0 0 16px rgba(77,255,59,0.95), 0 0 32px rgba(77,255,59,0.6)",
    },
    emoji: "❤️‍🩹",
    sfxLabel: "🔊 OUTRO BEAT DROP + SWELL",
  },
];

const FEATURE_PILLS = [
  "Multi-Color Neon Glow",
  "AI *ACTION TAGS* + Typewriter SFX",
  "Pop-Up Glowing Emojis",
  "Color Gradient Flashes",
  "Impact Zooms & Shakes",
  "Beat-Drop Viral Outro",
] as const;

export function ViralProShowcasePreview() {
  const [beatIdx, setBeatIdx] = useState(0);
  const [typedChars, setTypedChars] = useState(0);

  const beat = VIRAL_PRO_DEMO_BEATS[beatIdx];

  useEffect(() => {
    const id = window.setInterval(() => {
      setBeatIdx((prev) => (prev + 1) % VIRAL_PRO_DEMO_BEATS.length);
    }, 1750);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setTypedChars(0);
    if (!beat.actionTag) return;
    const total = beat.actionTag.text.length;
    let cur = 0;
    const id = window.setInterval(() => {
      cur += 1;
      setTypedChars(cur);
      if (cur >= total) window.clearInterval(id);
    }, 55);
    return () => window.clearInterval(id);
  }, [beatIdx, beat.actionTag]);

  const flashOverlayClass =
    beat.flash === "red"
      ? "bg-gradient-to-tr from-red-600/50 via-red-500/20 to-orange-500/40"
      : beat.flash === "green"
        ? "bg-gradient-to-tr from-emerald-500/35 via-lime-400/15 to-cyan-400/30"
        : beat.flash === "gold"
          ? "bg-[radial-gradient(circle_at_50%_45%,rgba(255,190,60,0.42),rgba(0,0,0,0.75)_72%)]"
          : "bg-[radial-gradient(circle_at_50%_50%,rgba(255,46,196,0.18),rgba(0,0,0,0.78)_75%)]";

  return (
    <div className="mt-4 rounded-2xl border border-fuchsia-400/35 bg-gradient-to-br from-fuchsia-500/[0.08] via-black/50 to-cyan-500/[0.08] p-4 shadow-[0_0_32px_rgba(236,72,153,0.12)]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        {/* Mini Animated 9:16 Viral Pro Stage */}
        <div className="relative mx-auto flex aspect-[9/14] w-[156px] shrink-0 flex-col justify-between overflow-hidden rounded-xl border border-white/15 bg-zinc-950 p-2.5 shadow-2xl sm:mx-0">
          {/* Dynamic Color Gradient / Flash Layer */}
          <div
            className={`pointer-events-none absolute inset-0 transition-all duration-300 ${flashOverlayClass}`}
          />
          {/* Subtle top/bottom cinematic vignette */}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/65 via-transparent to-black/80" />

          {/* Top pill */}
          <div className="relative z-10 flex items-center justify-between">
            <span className="rounded-full bg-gradient-to-r from-fuchsia-500 to-amber-400 px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-zinc-950 shadow">
              VIRAL PRO
            </span>
            <span className="font-mono text-[8px] text-zinc-300">
              AI Director
            </span>
          </div>

          {/* Center-Screen Neon Glow + Emoji + Action Tag */}
          <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-1.5 px-1 text-center">
            {beat.emoji && (
              <div className="relative flex items-center justify-center">
                {beat.kind === "outro" && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute scale-[1.85] text-3xl opacity-30 blur-[2px]"
                  >
                    {beat.emoji}
                  </span>
                )}
                <span className="relative text-3xl drop-shadow-[0_0_14px_rgba(255,215,0,0.85)]">
                  {beat.emoji}
                </span>
              </div>
            )}

            {beat.actionTag && (
              <span
                className="font-black italic tracking-tight"
                style={{
                  fontSize: "13px",
                  color: beat.actionTag.color,
                  textShadow: beat.actionTag.glow,
                }}
              >
                {beat.actionTag.text.slice(0, Math.max(1, typedChars))}
              </span>
            )}

            {beat.words && (
              <div className="flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5">
                {beat.words.map((w) => (
                  <span
                    key={w.text}
                    className="text-[12px] font-black uppercase tracking-tight"
                    style={{
                      color: w.hollow ? "transparent" : w.color,
                      WebkitTextStroke: w.hollow ? `1px ${w.color}` : undefined,
                      textShadow: w.glow,
                    }}
                  >
                    {w.text}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Bottom SFX indicator */}
          <div className="relative z-10 rounded-md border border-white/10 bg-black/75 px-1.5 py-1 text-center font-mono text-[8px] font-bold tracking-tight text-cyan-200">
            {beat.sfxLabel}
          </div>
        </div>

        {/* Details & Feature Breakdown */}
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-white">
              Viral Pro Auto-Director Active
            </span>
            <span className="rounded-full border border-fuchsia-400/40 bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-fuchsia-200">
              Millions-of-Views Shorts Style
            </span>
          </div>
          <p className="text-xs leading-relaxed text-zinc-300">
            AI analyzes every beat, laugh, shock, and punchline in your clip to
            automatically direct center-screen multi-color neon glow captions,
            typewriter <span className="font-semibold text-amber-300">*ACTION TAGS*</span>,
            glowing emojis, color gradient flashes, impact zooms/shakes, 14 layered
            viral sound effects, and a beat-drop outro swell.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {FEATURE_PILLS.map((pill) => (
              <span
                key={pill}
                className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10px] font-semibold text-zinc-200"
              >
                ✦ {pill}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
