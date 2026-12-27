"use client";

import { useState } from "react";
import type {
  EditorialClipOverrides,
  TranscriptSegmentInput,
} from "@/lib/editorial-mix/types";
import {
  REFRAME_LAYOUT_OPTIONS,
  parseLayoutMode,
  type ReframeLayoutMode,
} from "@/lib/captions";
import { downloadClipFile } from "@/lib/clips/download";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import { type ClipStyle } from "@/lib/pricing";
import type { SocialPlatform } from "@/lib/social/types";
import type { MontageClipPlan } from "@/lib/viral-montage/types";
import {
  CAPTION_POSITION_OPTIONS,
  CAPTION_PRESETS,
  parseCaptionStyleAndPosition,
  type CaptionPosition,
  type CaptionStylePreset,
} from "./CaptionStylePreview";
import { EditorialMixPhraseEditor } from "./EditorialMixPhraseEditor";
import { SocialPublishModal } from "./SocialPublishModal";
import { formatCredits } from "./StudioContext";

export interface StudioClip {
  id: string;
  start_time: number;
  end_time: number;
  score: number | null;
  category: string | null;
  hook_line: string | null;
  hook_title: string | null;
  moral_summary: string | null;
  reason: string | null;
  virality_reasons?: string[] | null;
  caption_style?: string | null;
  caption_position?: string | null;
  caption_overrides?: EditorialClipOverrides | null;
  layout_mode?: ReframeLayoutMode | null;
  clip_style?: ClipStyle | null;
  resolution?: string | null;
  status: string;
  preview_status?: string | null;
  storage_path?: string | null;
  preview_storage_path?: string | null;
  thumbnail_path?: string | null;
  preview_url?: string | null;
  download_url?: string | null;
  signed_thumbnail_url?: string | null;
  export_credits?: number | null;
  credit_status?: string | null;
  exported_at?: string | null;
  free_rerender_until?: string | null;
  watermarked?: boolean | null;
  montage_plan?: MontageClipPlan | null;
}

const CATEGORY_STYLES: Record<string, { label: string; badge: string }> = {
  exciting: {
    label: "Exciting",
    badge: "border-orange-400/40 bg-orange-500/15 text-orange-200",
  },
  emotional_life_lesson: {
    label: "Emotional Life Lesson",
    badge: "border-pink-400/40 bg-pink-500/15 text-pink-200",
  },
  hard_life_lesson: {
    label: "Hard Life Lesson",
    badge: "border-violet-400/40 bg-violet-500/15 text-violet-200",
  },
  moral_lesson: {
    label: "Life Lesson",
    badge: "border-violet-400/40 bg-violet-500/15 text-violet-200",
  },
  emotional: {
    label: "Emotional",
    badge: "border-rose-400/40 bg-rose-500/15 text-rose-200",
  },
  funny: {
    label: "Funny",
    badge: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  },
  surprising: {
    label: "Surprising",
    badge: "border-cyan-400/40 bg-cyan-500/15 text-cyan-200",
  },
  story: {
    label: "Story",
    badge: "border-indigo-400/40 bg-indigo-500/15 text-indigo-200",
  },
  insight: {
    label: "Insight",
    badge: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
  },
  normal: {
    label: "Normal",
    badge: "border-zinc-400/35 bg-zinc-500/15 text-zinc-200",
  },
};

function ScoreRing({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 18;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;
  const strokeColor =
    clamped >= 85 ? "#34d399" : clamped >= 70 ? "#a78bfa" : "#fbbf24";

  return (
    <div
      className="relative flex h-12 w-12 shrink-0 items-center justify-center"
      title={`Virality score: ${clamped}/100`}
    >
      <svg className="h-12 w-12 -rotate-90" viewBox="0 0 44 44">
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.1)"
          strokeWidth="3.5"
        />
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <span className="absolute text-xs font-bold tabular-nums text-white">
        {clamped}
      </span>
    </div>
  );
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

interface ClipCardProps {
  clip: StudioClip;
  selected: boolean;
  selectable: boolean;
  transcriptSegments?: readonly TranscriptSegmentInput[];
  activeProjectCaptionStyle?: CaptionStylePreset;
  captionOverrides?: EditorialClipOverrides;
  onCaptionOverridesChange?: (
    clipId: string,
    overrides: EditorialClipOverrides
  ) => void;
  onToggleSelect: (clipId: string) => void;
  onFreeRerender?: (
    clipId: string,
    payload: {
      caption_style: CaptionStylePreset;
      caption_position: CaptionPosition;
      caption_overrides?: EditorialClipOverrides;
      layout_mode?: ReframeLayoutMode;
      clip_style: ClipStyle;
      hook_title: string;
    }
  ) => Promise<void>;
}

export function ClipCard({
  clip,
  selected,
  selectable,
  transcriptSegments,
  activeProjectCaptionStyle,
  captionOverrides,
  onCaptionOverridesChange,
  onToggleSelect,
  onFreeRerender,
}: ClipCardProps) {
  const initialCaption = parseCaptionStyleAndPosition(
    clip.caption_style,
    clip.caption_position
  );
  const [editing, setEditing] = useState(false);
  const [editingOverridesPreExport, setEditingOverridesPreExport] = useState(false);
  const [publishPlatform, setPublishPlatform] = useState<SocialPlatform | null>(
    null
  );
  const [savingEdit, setSavingEdit] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [captionStyle, setCaptionStyle] = useState<CaptionStylePreset>(
    initialCaption.style
  );
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>(
    initialCaption.position
  );
  const [localOverrides, setLocalOverrides] = useState<EditorialClipOverrides>(
    captionOverrides ?? clip.caption_overrides ?? { phrases: {} }
  );
  const [clipStyle, setClipStyle] = useState<ClipStyle>(
    clip.clip_style || "premium"
  );
  const [layoutMode, setLayoutMode] = useState<ReframeLayoutMode>(
    parseLayoutMode(clip.layout_mode, clip.caption_style)
  );
  const [hookTitle, setHookTitle] = useState(clip.hook_title || "");

  const cat = CATEGORY_STYLES[clip.category ?? "insight"] ?? {
    label: clip.category ?? "Highlight",
    badge: "border-white/15 bg-white/10 text-zinc-200",
  };
  const durationSec = Math.max(1, Math.round(clip.end_time - clip.start_time));
  const freeRerenderActive = Boolean(
    clip.free_rerender_until &&
      new Date(clip.free_rerender_until).getTime() > Date.now()
  );

  const handleDownload = async () => {
    if (!clip.download_url || downloading) return;
    setDownloading(true);
    try {
      await downloadClipFile(
        clip.download_url,
        getClipDownloadFilename(clip.hook_title)
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleSaveRerender = async () => {
    if (!onFreeRerender) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      await onFreeRerender(clip.id, {
        caption_style: captionStyle,
        caption_position: captionPosition,
        caption_overrides:
          captionStyle === "editorial_mix" ? localOverrides : undefined,
        layout_mode: layoutMode,
        clip_style: clipStyle,
        hook_title: hookTitle.trim() || clip.hook_title || "Highlight",
      });
      setEditing(false);
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Could not queue free re-render."
      );
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div
      className={`studio-card flex flex-col justify-between rounded-2xl p-4 transition ${
        selected
          ? "ring-2 ring-violet-400/75"
          : "hover:border-white/15"
      }`}
    >
      <div>
        {/* Top row: select checkbox + category badge + score ring */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {selectable && (
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => onToggleSelect(clip.id)}
                  className="h-4 w-4 rounded border-white/25 bg-black/50 text-violet-500 accent-violet-500"
                />
                <span className="text-xs font-medium text-zinc-300">
                  Export
                </span>
              </label>
            )}
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${cat.badge}`}
            >
              {cat.label}
            </span>
            <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] tabular-nums text-zinc-300">
              {formatSec(clip.start_time)}–{formatSec(clip.end_time)} ({durationSec}s)
            </span>
          </div>
          <ScoreRing score={Number(clip.score ?? 80)} />
        </div>

        {/* Preview / Export media area */}
        <div className="mt-3 overflow-hidden rounded-xl border border-white/[0.07] bg-black/50">
          {clip.download_url ? (
            <video
              src={clip.download_url}
              poster={clip.signed_thumbnail_url ?? undefined}
              preload="none"
              controls
              className="aspect-[16/9] w-full bg-black object-contain"
            />
          ) : clip.preview_url ? (
            <div className="relative">
              <video
                src={clip.preview_url}
                poster={clip.signed_thumbnail_url ?? undefined}
                preload="none"
                controls
                className="aspect-[16/9] w-full bg-black object-contain"
              />
              <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/75 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                Low-res Watermarked Preview
              </span>
            </div>
          ) : (
            <div className="flex h-24 flex-col items-center justify-center gap-1 px-4 text-center">
              <span className="text-xs font-medium text-zinc-400">
                {clip.preview_status === "rendering" || clip.preview_status === "queued"
                  ? "Rendering low-res preview..."
                  : clip.preview_status === "skipped"
                    ? "Preview capped to top moments to save compute"
                    : "Transcript moment ready for export"}
              </span>
              {clip.hook_line && (
                <p className="line-clamp-2 text-[11px] italic text-zinc-500">
                  &ldquo;{clip.hook_line}&rdquo;
                </p>
              )}
            </div>
          )}
        </div>

        {/* Hook title & moral summary */}
        <h4 className="mt-3 text-base font-semibold leading-snug text-white">
          {clip.hook_title ?? "Untitled Viral Moment"}
        </h4>
        {clip.moral_summary && (
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
            <span className="font-semibold text-violet-300">Takeaway: </span>
            {clip.moral_summary}
          </p>
        )}
        {!clip.moral_summary && clip.reason && (
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
            {clip.reason}
          </p>
        )}
      </div>

      {/* Footer: export credit status / download / 24h free re-render */}
      <div className="mt-4 border-t border-white/[0.07] pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            {clip.credit_status === "consumed" && (
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                ✓ Exported ({formatCredits(Number(clip.export_credits ?? 0))} cr)
              </span>
            )}
            {clip.credit_status === "reserved" && (
              <span className="rounded-full bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-violet-300">
                Rendering ({formatCredits(Number(clip.export_credits ?? 0))} cr reserved)
              </span>
            )}
            {clip.credit_status === "refunded" && (
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                ↺ Failed — {formatCredits(Number(clip.export_credits ?? 0))} cr refunded
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {selectable &&
              activeProjectCaptionStyle === "editorial_mix" &&
              onCaptionOverridesChange && (
                <button
                  type="button"
                  onClick={() => setEditingOverridesPreExport((v) => !v)}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/12 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/20"
                >
                  {editingOverridesPreExport ? "Hide Phrases" : "Edit Phrases"}
                </button>
              )}
            {clip.download_url && (
              <button
                type="button"
                onClick={() => void handleDownload()}
                disabled={downloading}
                className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-white/20 disabled:opacity-60"
              >
                {downloading ? "Downloading..." : "Download MP4"}
              </button>
            )}
            {freeRerenderActive && onFreeRerender && (
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className="rounded-lg border border-cyan-400/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
              >
                {editing ? "Close" : "Free Re-render (24h)"}
              </button>
            )}
          </div>
        </div>

        {/* 1-Tap Share to Instagram Reels / YouTube Shorts / TikTok (Zero setup) */}
        {clip.download_url && (
          <div className="mt-2.5">
            <button
              type="button"
              onClick={() => setPublishPlatform("instagram")}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-400/40 bg-violet-500/15 px-3 py-1.5 text-[11px] font-semibold text-violet-100 transition hover:bg-violet-500/25"
            >
              Share to Instagram · Shorts · TikTok
            </button>
          </div>
        )}

        {publishPlatform && (
          <SocialPublishModal
            open={Boolean(publishPlatform)}
            clip={clip}
            initialPlatform={publishPlatform}
            onClose={() => setPublishPlatform(null)}
          />
        )}

        {selectable &&
          editingOverridesPreExport &&
          activeProjectCaptionStyle === "editorial_mix" &&
          onCaptionOverridesChange && (
            <div className="mt-3">
              <EditorialMixPhraseEditor
                clipStart={clip.start_time}
                clipEnd={clip.end_time}
                transcriptSegments={transcriptSegments}
                fallbackText={clip.hook_line || clip.hook_title}
                overrides={captionOverrides ?? localOverrides}
                onChange={(next) => {
                  setLocalOverrides(next);
                  onCaptionOverridesChange(clip.id, next);
                }}
              />
            </div>
          )}

        {/* Step 8: 24-hour Free Caption/Style Re-render Drawer */}
        {editing && freeRerenderActive && (
          <div className="mt-3 space-y-2.5 rounded-xl border border-cyan-500/25 bg-black/40 p-3 text-xs">
            <p className="text-[11px] text-cyan-200">
              Edit captions or style for <strong>0 credits</strong> within 24 hours
              (clip start &amp; end stay locked at {formatSec(clip.start_time)}–
              {formatSec(clip.end_time)}).
            </p>
            <div>
              <label className="block text-[11px] text-zinc-400">Hook Title</label>
              <input
                type="text"
                value={hookTitle}
                onChange={(e) => setHookTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-zinc-400">Style</label>
                <select
                  value={clipStyle}
                  onChange={(e) => setClipStyle(e.target.value as ClipStyle)}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                >
                  <option value="normal">Normal (video only)</option>
                  <option value="premium">Premium (captions + audio)</option>
                  <option value="viral_pro">Viral Pro (neon glow + SFX + emojis)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400">Captions</label>
                <select
                  value={captionStyle}
                  onChange={(e) =>
                    setCaptionStyle(e.target.value as CaptionStylePreset)
                  }
                  className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                >
                  {CAPTION_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400">Position</label>
                <select
                  value={captionPosition}
                  onChange={(e) =>
                    setCaptionPosition(e.target.value as CaptionPosition)
                  }
                  className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                >
                  {CAPTION_POSITION_OPTIONS.map((pos) => (
                    <option key={pos.id} value={pos.id}>
                      {pos.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400">
                AI Reframe Layout
              </label>
              <select
                value={layoutMode}
                onChange={(e) =>
                  setLayoutMode(e.target.value as ReframeLayoutMode)
                }
                className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-900 px-2 py-1.5 text-xs text-white"
              >
                {REFRAME_LAYOUT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            {captionStyle === "editorial_mix" && (
              <EditorialMixPhraseEditor
                clipStart={clip.start_time}
                clipEnd={clip.end_time}
                transcriptSegments={transcriptSegments}
                fallbackText={clip.hook_line || clip.hook_title}
                overrides={localOverrides}
                onChange={(next) => {
                  setLocalOverrides(next);
                  onCaptionOverridesChange?.(clip.id, next);
                }}
              />
            )}
            {editError && <p className="text-[11px] text-rose-300">{editError}</p>}
            <button
              type="button"
              disabled={savingEdit}
              onClick={() => void handleSaveRerender()}
              className="w-full rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-bold text-zinc-950 transition hover:brightness-110 disabled:opacity-50"
            >
              {savingEdit ? "Queueing free re-render..." : "Re-render for Free (0 cr)"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
