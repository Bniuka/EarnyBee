"use client";

import { useState } from "react";
import type { StudioClip } from "@/components/studio/ClipCard";

const CATEGORY_COLORS: Record<string, { hex: string; label: string }> = {
  exciting: { hex: "#F59E0B", label: "Exciting" },
  emotional_life_lesson: { hex: "#EC4899", label: "Emotional Life Lesson" },
  hard_life_lesson: { hex: "#7C3AED", label: "Hard Life Lesson" },
  moral_lesson: { hex: "#7C3AED", label: "Life Lesson" },
  emotional: { hex: "#F43F5E", label: "Emotional" },
  funny: { hex: "#22D3EE", label: "Funny" },
  surprising: { hex: "#06B6D4", label: "Surprising" },
  story: { hex: "#6366F1", label: "Story" },
  insight: { hex: "#10B981", label: "Insight" },
  normal: { hex: "#94A3B8", label: "Normal" },
};

const WAVE_BARS = Array.from({ length: 96 }, (_, i) => {
  const v = Math.sin(i * 0.35) * 26 + Math.cos(i * 0.78) * 16 + ((i * 13) % 15);
  return Math.max(14, Math.min(92, Math.round(44 + v)));
});

function formatTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

interface VideoTimelineTrackProps {
  durationSeconds: number;
  clips: StudioClip[];
  activeClipId: string | null;
  onSelectClip: (clipId: string) => void;
}

/**
 * Full-video horizontal NLE timeline showing every AI-selected moment
 * as glowing category-colored markers with hover HUD and click-to-jump.
 */
export function VideoTimelineTrack({
  durationSeconds,
  clips,
  activeClipId,
  onSelectClip,
}: VideoTimelineTrackProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const safeDuration = Math.max(
    durationSeconds || 0,
    ...clips.map((c) => Number(c.end_time) || 0),
    60
  );

  const hoveredClip = clips.find((c) => c.id === hoveredId) ?? null;

  return (
    <div className="studio-card relative overflow-hidden rounded-2xl p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_10px_#22D3EE]" />
          <h2 className="font-display text-sm font-semibold tracking-wide text-white">
            Full-Video Moment Timeline
          </h2>
          <span className="font-mono text-xs text-zinc-400">
            ({clips.length} glowing marker{clips.length === 1 ? "" : "s"})
          </span>
        </div>

        {/* Category Legend */}
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-zinc-400">
          {(["exciting", "moral_lesson", "emotional", "funny"] as const).map(
            (key) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor: CATEGORY_COLORS[key].hex,
                    boxShadow: `0 0 8px ${CATEGORY_COLORS[key].hex}`,
                  }}
                />
                {CATEGORY_COLORS[key].label}
              </span>
            )
          )}
        </div>
      </div>

      {/* Ruler ticks */}
      <div className="mb-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
        <span>0:00</span>
        <span>{formatTime(safeDuration * 0.25)}</span>
        <span>{formatTime(safeDuration * 0.5)}</span>
        <span>{formatTime(safeDuration * 0.75)}</span>
        <span>{formatTime(safeDuration)}</span>
      </div>

      {/* Timeline Track */}
      <div className="relative h-20 overflow-hidden rounded-xl border border-white/10 bg-[#06070d] px-2 py-3">
        {/* Background waveform */}
        <div className="flex h-full items-end justify-between gap-[2px]">
          {WAVE_BARS.map((h, i) => (
            <span
              key={i}
              style={{ height: `${h}%` }}
              className="w-full rounded-full bg-white/[0.08]"
            />
          ))}
        </div>

        {/* Glowing Clip Markers */}
        {clips.map((clip) => {
          const leftPct = Math.max(
            0,
            Math.min(97, (Number(clip.start_time) / safeDuration) * 100)
          );
          const rawWidthPct =
            ((Number(clip.end_time) - Number(clip.start_time)) / safeDuration) *
            100;
          const widthPct = Math.max(2.2, Math.min(100 - leftPct, rawWidthPct));
          const cat = CATEGORY_COLORS[clip.category ?? "insight"] ?? {
            hex: "#7C3AED",
            label: "Moment",
          };
          const isSelected = clip.id === activeClipId || clip.id === hoveredId;

          return (
            <button
              key={clip.id}
              type="button"
              onMouseEnter={() => setHoveredId(clip.id)}
              onMouseLeave={() => setHoveredId(null)}
              onClick={() => onSelectClip(clip.id)}
              style={{
                left: `${leftPct}%`,
                width: `${widthPct}%`,
                borderColor: cat.hex,
                backgroundColor: isSelected ? `${cat.hex}55` : `${cat.hex}28`,
                boxShadow: isSelected
                  ? `0 0 22px ${cat.hex}99`
                  : `0 0 12px ${cat.hex}44`,
              }}
              aria-label={`Jump to ${clip.hook_title ?? "clip"} (${formatTime(clip.start_time)})`}
              className="absolute inset-y-2 z-10 cursor-pointer rounded-md border transition-all duration-200 hover:z-20 hover:scale-y-105"
            >
              <span
                className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full"
                style={{
                  backgroundColor: cat.hex,
                  boxShadow: `0 0 10px ${cat.hex}`,
                }}
              />
            </button>
          );
        })}
      </div>

      {/* Hover / Active HUD Strip */}
      <div className="mt-3 flex min-h-[24px] items-center justify-between gap-3 text-xs">
        {hoveredClip ? (
          <>
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-mono font-bold text-cyan-300">
                {formatTime(hoveredClip.start_time)}–{formatTime(hoveredClip.end_time)}
              </span>
              <span className="truncate font-medium text-white">
                {hoveredClip.hook_title}
              </span>
            </div>
            <span className="shrink-0 font-mono text-amber-300">
              Score {Math.round(Number(hoveredClip.score ?? 85))}/100 · Click to jump
            </span>
          </>
        ) : (
          <span className="text-zinc-500">
            Hover or click any glowing marker on the timeline to inspect &amp; jump
            to that clip.
          </span>
        )}
      </div>
    </div>
  );
}
