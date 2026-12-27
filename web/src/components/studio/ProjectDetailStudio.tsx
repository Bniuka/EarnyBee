"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Download,
  Edit3,
  Loader2,
  Play,
  Radio,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { ScoreRing } from "@/components/cinematic/ScoreRing";
import { VideoTimelineTrack } from "@/components/cinematic/VideoTimelineTrack";
import {
  CAPTION_POSITION_OPTIONS,
  CAPTION_PRESETS,
  parseCaptionStyleAndPosition,
  type CaptionPosition,
  type CaptionStylePreset,
} from "@/components/studio/CaptionStylePreview";
import { type StudioClip } from "@/components/studio/ClipCard";
import { EditorialMixPhraseEditor } from "@/components/studio/EditorialMixPhraseEditor";
import { SocialPublishModal } from "@/components/studio/SocialPublishModal";
import { downloadClipFile } from "@/lib/clips/download";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import {
  REFRAME_LAYOUT_OPTIONS,
  parseLayoutMode,
  type ReframeLayoutMode,
} from "@/lib/captions";
import type {
  EditorialClipOverrides,
  TranscriptSegmentInput,
} from "@/lib/editorial-mix/types";
import { formatCredits, useStudio } from "@/components/studio/StudioContext";
import { VideoProcessingStage } from "@/components/studio/VideoProcessingStage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  MOCK_DASHBOARD_PROJECTS,
  MOCK_PROJECT_CLIPS,
} from "@/lib/mock/studio-data";
import type { ClipStyle } from "@/lib/pricing";
import type { SocialPlatform } from "@/lib/social/types";
import {
  MONTAGE_TEXT_STYLE_OPTIONS,
  type MontageTextStyle,
} from "@/lib/viral-montage/types";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PIPELINE_STAGES = [
  { key: "fetching", label: "Fetching" },
  { key: "transcribing", label: "Transcribing" },
  { key: "analyzing", label: "Finding best moments" },
  { key: "rendering", label: "Rendering" },
] as const;

const FILTER_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "exciting", label: "Exciting" },
  { id: "emotional_life_lesson", label: "Emotional Life Lesson" },
  { id: "hard_life_lesson", label: "Hard Life Lesson" },
  { id: "emotional", label: "Emotional" },
  { id: "funny", label: "Funny" },
  { id: "normal", label: "Normal" },
] as const;

function mapStatusToStageIndex(status: string): number {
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

function getCategoryMeta(cat: string | null): {
  label: string;
  variant: "amber" | "violet" | "magenta" | "cyan" | "glass";
  hex: string;
} {
  switch (cat) {
    case "exciting":
      return { label: "Exciting", variant: "amber", hex: "#F59E0B" };
    case "emotional_life_lesson":
      return { label: "Emotional Life Lesson", variant: "magenta", hex: "#EC4899" };
    case "hard_life_lesson":
      return { label: "Hard Life Lesson", variant: "violet", hex: "#7C3AED" };
    case "moral_lesson":
      return { label: "Life Lesson", variant: "violet", hex: "#7C3AED" };
    case "emotional":
      return { label: "Emotional", variant: "magenta", hex: "#EC4899" };
    case "funny":
      return { label: "Funny", variant: "cyan", hex: "#22D3EE" };
    case "normal":
      return { label: "Normal", variant: "glass", hex: "#94A3B8" };
    default:
      return { label: cat ?? "Normal", variant: "glass", hex: "#94A3B8" };
  }
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

interface VerticalClipCardProps {
  clip: StudioClip;
  highlighted: boolean;
  transcriptSegments?: readonly TranscriptSegmentInput[];
  onPublish: (clip: StudioClip, platform: SocialPlatform) => void;
  onFreeRerender: (
    clipId: string,
    payload: {
      caption_style?: CaptionStylePreset;
      montage_text_style?: MontageTextStyle;
      caption_position: CaptionPosition;
      caption_overrides?: EditorialClipOverrides;
      layout_mode?: ReframeLayoutMode;
      clip_style: ClipStyle;
      hook_title: string;
    }
  ) => Promise<void>;
}

function VerticalClipShowpieceCard({
  clip,
  highlighted,
  transcriptSegments,
  onPublish,
  onFreeRerender,
}: VerticalClipCardProps) {
  const initialCaption = parseCaptionStyleAndPosition(
    clip.caption_style,
    clip.caption_position
  );
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [editMsg, setEditMsg] = useState<string | null>(null);
  const [captionStyle, setCaptionStyle] = useState<CaptionStylePreset>(
    initialCaption.style
  );
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>(
    initialCaption.position
  );
  const [captionOverrides, setCaptionOverrides] = useState<EditorialClipOverrides>(
    clip.caption_overrides ?? { phrases: {} }
  );
  const [clipStyle, setClipStyle] = useState<ClipStyle>(
    clip.clip_style || "premium"
  );
  const [layoutMode, setLayoutMode] = useState<ReframeLayoutMode>(
    parseLayoutMode(clip.layout_mode, clip.caption_style)
  );
  const [hookTitle, setHookTitle] = useState(clip.hook_title || "");
  const isMontageClip = Boolean(clip.montage_plan);
  const initialMontageStyle: MontageTextStyle =
    clip.montage_plan?.text_style ??
    (clip.caption_style === "classic_viral" ||
    clip.caption_style === "editorial_bold" ||
    clip.caption_style === "kinetic_flash" ||
    clip.caption_style === "none"
      ? clip.caption_style
      : "classic_viral");
  const [montageTextStyle, setMontageTextStyle] =
    useState<MontageTextStyle>(initialMontageStyle);

  const cat = getCategoryMeta(clip.category);
  const videoSrc = clip.download_url || clip.preview_url || null;
  const durationSec = Math.max(1, Math.round(clip.end_time - clip.start_time));
  const freeRerenderActive = Boolean(
    clip.free_rerender_until &&
      new Date(clip.free_rerender_until).getTime() > Date.now()
  );

  const handleMouseEnter = () => {
    setHovered(true);
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
      void videoRef.current.play().catch(() => {});
    }
  };

  const handleMouseLeave = () => {
    setHovered(false);
    if (videoRef.current) {
      videoRef.current.pause();
    }
  };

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

  const handleCopy = async () => {
    const text = [
      clip.hook_title ?? "",
      clip.moral_summary ? `Takeaway: ${clip.moral_summary}` : "",
      clip.hook_line ? `"${clip.hook_line}"` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSaveEdit = async () => {
    setSaving(true);
    setEditMsg(null);
    try {
      await onFreeRerender(
        clip.id,
        isMontageClip
          ? {
              montage_text_style: montageTextStyle,
              caption_position: captionPosition,
              clip_style: clipStyle,
              hook_title: hookTitle.trim() || clip.hook_title || "Viral Edit",
            }
          : {
              caption_style: captionStyle,
              caption_position: captionPosition,
              caption_overrides:
                captionStyle === "editorial_mix" ? captionOverrides : undefined,
              layout_mode: layoutMode,
              clip_style: clipStyle,
              hook_title: hookTitle.trim() || clip.hook_title || "Highlight",
            }
      );
      setEditMsg("Free re-render queued (0 cr)!");
      setEditing(false);
    } catch (err) {
      setEditMsg(err instanceof Error ? err.message : "Could not re-render.");
    } finally {
      setSaving(false);
    }
  };

  const captionWords = (clip.hook_line ?? clip.hook_title ?? "VIRAL HOOK")
    .split(/\s+/)
    .slice(0, 7);

  return (
    <motion.article
      id={`clip-card-${clip.id}`}
      layout
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={`studio-card group flex flex-col justify-between overflow-hidden rounded-2xl transition-all duration-300 ${
        highlighted
          ? "ring-2 ring-cyan-400 shadow-[0_0_40px_rgba(34,211,238,0.28)]"
          : "hover:border-white/20"
      }`}
    >
      {/* Video Preview Stage (Autoplay on Hover — respects 16:9 widescreen montages vs 9:16 vertical) */}
      <div
        className={`relative w-full overflow-hidden bg-[#06070d] ${
          clip.montage_plan?.aspect_ratio === "16:9"
            ? "aspect-video"
            : "aspect-[9/14]"
        }`}
      >
        {videoSrc ? (
          <video
            ref={videoRef}
            src={videoSrc}
            poster={clip.signed_thumbnail_url ?? undefined}
            preload="none"
            muted
            loop
            playsInline
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="relative flex h-full w-full flex-col justify-between bg-gradient-to-b from-[#16192c] via-[#0c0e18] to-[#05060a] p-4">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-12 left-1/2 h-40 w-40 -translate-x-1/2 rounded-full blur-3xl transition-opacity duration-300"
              style={{
                backgroundColor: `${cat.hex}55`,
                opacity: hovered ? 1 : 0.65,
              }}
            />

            {/* Top HUD inside 9:16 frame */}
            <div className="relative z-10 flex items-center justify-between">
              <Badge variant={cat.variant}>{cat.label}</Badge>
              <ScoreRing score={Number(clip.score ?? 85)} size={44} />
            </div>

            {/* Top / Middle / Bottom centered Kinetic Captions + Play Stage */}
            <div className="relative z-10 my-2 flex flex-1 flex-col justify-between text-center">
              {/* Top Center slot */}
              <div className="min-h-[28px]">
                {captionPosition === "top" ? (
                  <div className="flex flex-wrap justify-center gap-1 font-display text-xs font-black uppercase tracking-tight">
                    {captionWords.map((word, idx) => (
                      <span
                        key={idx}
                        className={`rounded px-1 py-0.5 transition-all duration-200 ${
                          hovered && idx === 2
                            ? "scale-105 text-black"
                            : "text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]"
                        }`}
                        style={
                          hovered && idx === 2
                            ? { backgroundColor: cat.hex }
                            : undefined
                        }
                      >
                        {word}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-xl border border-white/15 bg-black/70 px-3 py-1.5 font-display text-[11px] font-bold leading-snug text-white backdrop-blur-xs">
                    {clip.hook_title}
                  </div>
                )}
              </div>

              {/* Middle Center slot */}
              <div className="space-y-2.5">
                <div
                  className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-black/55 text-white backdrop-blur-md transition duration-300 ${
                    hovered
                      ? "scale-110 border-violet-400/70 shadow-[0_0_24px_rgba(124,58,237,0.75)]"
                      : ""
                  }`}
                >
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                </div>
                {captionPosition === "middle" && (
                  <div className="flex flex-wrap justify-center gap-1 font-display text-xs font-black uppercase tracking-tight">
                    {captionWords.map((word, idx) => (
                      <span
                        key={idx}
                        className={`rounded px-1 py-0.5 transition-all duration-200 ${
                          hovered && idx === 2
                            ? "scale-105 text-black"
                            : "text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]"
                        }`}
                        style={
                          hovered && idx === 2
                            ? { backgroundColor: cat.hex }
                            : undefined
                        }
                      >
                        {word}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Bottom Center slot */}
              <div className="min-h-[28px]">
                {captionPosition === "bottom" && (
                  <div className="flex flex-wrap justify-center gap-1 font-display text-xs font-black uppercase tracking-tight">
                    {captionWords.map((word, idx) => (
                      <span
                        key={idx}
                        className={`rounded px-1 py-0.5 transition-all duration-200 ${
                          hovered && idx === 2
                            ? "scale-105 text-black"
                            : "text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]"
                        }`}
                        style={
                          hovered && idx === 2
                            ? { backgroundColor: cat.hex }
                            : undefined
                        }
                      >
                        {word}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom HUD */}
            <div className="relative z-10 flex items-center justify-between font-mono text-[10px] text-zinc-400">
              <span>
                {formatSec(clip.start_time)}–{formatSec(clip.end_time)} ({durationSec}s)
              </span>
              <span>{hovered ? "● Previewing" : clip.resolution ?? "1080p"}</span>
            </div>
          </div>
        )}

        {/* Overlay HUD when real video is present */}
        {videoSrc && (
          <>
            <div className="pointer-events-none absolute top-3 left-3 right-3 flex items-center justify-between">
              <Badge variant={cat.variant}>{cat.label}</Badge>
              <ScoreRing score={Number(clip.score ?? 85)} size={42} />
            </div>
            <div className="pointer-events-none absolute bottom-2 left-3 right-3 flex items-center justify-between font-mono text-[10px] text-white drop-shadow">
              <span className="rounded bg-black/70 px-1.5 py-0.5">
                {formatSec(clip.start_time)}–{formatSec(clip.end_time)}
              </span>
              <span className="rounded bg-black/70 px-1.5 py-0.5">
                {hovered ? "Playing preview" : "Hover to preview"}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Card Body: Hook Title + Moral Summary + Credit Badge */}
      <div className="flex flex-1 flex-col justify-between p-4">
        <div>
          <h3 className="font-display text-sm font-bold leading-snug text-white">
            {clip.hook_title ?? "Untitled Viral Moment"}
          </h3>
          {clip.moral_summary && (
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              <span className="font-semibold text-violet-300">Moral: </span>
              {clip.moral_summary}
            </p>
          )}
          {clip.montage_plan && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <Badge variant="magenta">Viral Montage</Badge>
              <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-cyan-200">
                {clip.montage_plan.shots.length} cuts · {clip.montage_plan.source_video_count} vid
                {clip.montage_plan.source_video_count === 1 ? "" : "s"} ·{" "}
                {clip.montage_plan.aspect_ratio}
              </span>
            </div>
          )}
          {clip.credit_status && clip.credit_status !== "none" && (
            <div className="mt-2.5">
              <Badge
                variant={
                  clip.credit_status === "consumed"
                    ? "emerald"
                    : clip.credit_status === "refunded"
                      ? "amber"
                      : "violet"
                }
              >
                {clip.credit_status === "consumed"
                  ? `✓ Exported (${formatCredits(Number(clip.export_credits ?? 0))} cr)`
                  : clip.credit_status === "refunded"
                    ? "↺ Refunded automatically"
                    : "Reserved"}
              </Badge>
            </div>
          )}
        </div>

        {/* Action Buttons: Download / Edit Captions / Copy */}
        <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/[0.07] pt-3">
          {clip.download_url ? (
            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={downloading}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-white/12 bg-white/[0.06] py-2 text-[11px] font-semibold text-white transition hover:bg-white/15 disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" />
              {downloading ? "Saving..." : "Save"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                setEditMsg(
                  "Demo preview — sign in and export a real project to download MP4."
                )
              }
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-white/12 bg-white/[0.05] py-2 text-[11px] font-semibold text-zinc-200 transition hover:bg-white/12"
            >
              <Download className="h-3.5 w-3.5" />
              Save
            </button>
          )}

          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className={`inline-flex items-center justify-center gap-1 rounded-xl border py-2 text-[11px] font-semibold transition ${
              editing
                ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                : "border-white/12 bg-white/[0.05] text-zinc-200 hover:border-cyan-400/40 hover:text-cyan-200"
            }`}
          >
            <Edit3 className="h-3.5 w-3.5" />
            Captions
          </button>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center justify-center gap-1 rounded-xl border border-white/12 bg-white/[0.05] py-2 text-[11px] font-semibold text-zinc-200 transition hover:bg-white/12"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy
              </>
            )}
          </button>
        </div>

        {/* 1-Tap Share to Instagram Reels / YouTube Shorts / TikTok (Zero setup) */}
        {clip.download_url && (
          <button
            type="button"
            onClick={() => onPublish(clip, "instagram")}
            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/15 px-3 py-2 text-[11px] font-semibold text-violet-100 transition hover:bg-violet-500/25"
          >
            <Share2 className="h-3.5 w-3.5" />
            Share · IG / Shorts / TikTok
          </button>
        )}

        {editMsg && (
          <p className="mt-2 text-[11px] text-cyan-300">{editMsg}</p>
        )}

        {/* Inline Edit Captions / Free 24h Re-render Drawer */}
        {editing && (
          <div className="mt-3 space-y-2.5 rounded-xl border border-cyan-500/30 bg-black/55 p-3 text-xs">
            <p className="text-[11px] text-cyan-200">
              {freeRerenderActive
                ? "Free 24-hour re-render active (0 cr — timestamps locked)."
                : "Preview caption & style editor."}
            </p>
            <input
              type="text"
              value={hookTitle}
              onChange={(e) => setHookTitle(e.target.value)}
              aria-label="Edit hook title"
              className="w-full rounded-lg border border-white/12 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
            />
            {isMontageClip ? (
              <select
                value={montageTextStyle}
                onChange={(e) =>
                  setMontageTextStyle(e.target.value as MontageTextStyle)
                }
                aria-label="Viral montage text style"
                className="w-full rounded-lg border border-white/12 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
              >
                {MONTAGE_TEXT_STYLE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    Text Style: {opt.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={clipStyle}
                    onChange={(e) => setClipStyle(e.target.value as ClipStyle)}
                    className="rounded-lg border border-white/12 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                  >
                    <option value="viral_pro">Viral Pro</option>
                    <option value="premium">Premium</option>
                    <option value="normal">Normal</option>
                  </select>
                  <select
                    value={captionStyle}
                    onChange={(e) =>
                      setCaptionStyle(e.target.value as CaptionStylePreset)
                    }
                    className="rounded-lg border border-white/12 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                  >
                    {CAPTION_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={captionPosition}
                    onChange={(e) =>
                      setCaptionPosition(e.target.value as CaptionPosition)
                    }
                    aria-label="Text animation position"
                    className="rounded-lg border border-white/12 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                  >
                    {CAPTION_POSITION_OPTIONS.map((pos) => (
                      <option key={pos.id} value={pos.id}>
                        {pos.label}
                      </option>
                    ))}
                  </select>
                </div>
                <select
                  value={layoutMode}
                  onChange={(e) =>
                    setLayoutMode(e.target.value as ReframeLayoutMode)
                  }
                  aria-label="AI Reframe layout"
                  className="w-full rounded-lg border border-white/12 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
                >
                  {REFRAME_LAYOUT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      Layout: {opt.label}
                    </option>
                  ))}
                </select>
                {captionStyle === "editorial_mix" && (
                  <EditorialMixPhraseEditor
                    clipStart={clip.start_time}
                    clipEnd={clip.end_time}
                    transcriptSegments={transcriptSegments}
                    fallbackText={clip.hook_line || clip.hook_title}
                    overrides={captionOverrides}
                    onChange={setCaptionOverrides}
                  />
                )}
              </>
            )}
            <Button
              type="button"
              variant="gradient"
              size="sm"
              disabled={saving}
              onClick={() => void handleSaveEdit()}
              className="w-full"
            >
              {saving ? "Queueing..." : "Re-render for Free (0 cr)"}
            </Button>
          </div>
        )}
      </div>
    </motion.article>
  );
}

export function ProjectDetailStudio({ projectId }: { projectId: string }) {
  const { refreshBalance, openBuyCreditsModal } = useStudio();
  const [loading, setLoading] = useState(true);
  const [isDemo, setIsDemo] = useState(false);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [publishModal, setPublishModal] = useState<{
    clip: StudioClip;
    platform: SocialPlatform;
  } | null>(null);

  const [projectTitle, setProjectTitle] = useState("EarnyBee Studio Project");
  const [channelName, setChannelName] = useState<string | null>(null);
  const [durationSeconds, setDurationSeconds] = useState(2538);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState("done");
  const [jobProgress, setJobProgress] = useState(100);
  const [jobErrorMessage, setJobErrorMessage] = useState<string | null>(null);
  const [clips, setClips] = useState<StudioClip[]>([]);
  const [transcriptSegments, setTranscriptSegments] = useState<
    TranscriptSegmentInput[]
  >([]);

  // Filter & timeline selection state
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [minScore, setMinScore] = useState<number>(0);
  const [sortBy, setSortBy] = useState<"score" | "time">("score");
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [makingMore, setMakingMore] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const loadProject = useCallback(async () => {
    setLoading(true);
    if (!UUID_REGEX.test(projectId)) {
      const demo =
        MOCK_DASHBOARD_PROJECTS.find((p) => p.id === projectId) ??
        MOCK_DASHBOARD_PROJECTS[0]!;
      setIsDemo(true);
      setProjectTitle(demo.title);
      setChannelName(demo.channel_name);
      setDurationSeconds(demo.duration_seconds);
      setJobId(demo.latestJob.id);
      setJobStatus(demo.latestJob.status);
      setJobProgress(demo.latestJob.progress);
      setJobErrorMessage(demo.latestJob.error_message ?? null);
      setClips(MOCK_PROJECT_CLIPS);
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const demo = MOCK_DASHBOARD_PROJECTS[0]!;
        setIsDemo(true);
        setProjectTitle(demo.title);
        setChannelName("Preview Mode (Sign in to load private project)");
        setDurationSeconds(demo.duration_seconds);
        setJobStatus("done");
        setJobProgress(100);
        setJobErrorMessage(null);
        setClips(MOCK_PROJECT_CLIPS);
        return;
      }

      const data = await res.json();
      setIsDemo(false);
      setProjectTitle(data.project?.title ?? "Untitled Project");
      setChannelName(data.project?.channel_name ?? data.project?.source_type ?? null);
      setDurationSeconds(Number(data.project?.duration_seconds ?? 0));
      setJobId(data.job?.id ?? null);
      setJobStatus(data.job?.status ?? "done");
      setJobProgress(Number(data.job?.progress ?? 100));
      setJobErrorMessage(data.job?.error_message ?? null);
      setClips(Array.isArray(data.clips) ? data.clips : []);
      setTranscriptSegments(
        Array.isArray(data.transcriptSegments) ? data.transcriptSegments : []
      );
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadProject();
  }, [loadProject]);

  // Supabase Realtime subscription on `public.jobs` for live glowing progress beam
  useEffect(() => {
    if (isDemo || !jobId || !UUID_REGEX.test(jobId)) return;
    const supabase = createBrowserSupabaseClient();
    if (!supabase) return;

    const channel = supabase
      .channel(`earnybee-job-${jobId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "jobs",
          filter: `id=eq.${jobId}`,
        },
        (payload) => {
          const row = payload.new as {
            status?: string;
            progress?: number;
            error_message?: string | null;
          };
          if (row.status) setJobStatus(row.status);
          if (typeof row.progress === "number") setJobProgress(row.progress);
          if (row.error_message !== undefined) {
            setJobErrorMessage(row.error_message ?? null);
          }
          if (
            row.status === "done" ||
            row.status === "awaiting_selection" ||
            row.status === "failed"
          ) {
            void loadProject();
            void refreshBalance();
          }
        }
      )
      .subscribe((status) => {
        setRealtimeConnected(status === "SUBSCRIBED");
      });

    return () => {
      setRealtimeConnected(false);
      void supabase.removeChannel(channel);
    };
  }, [isDemo, jobId, loadProject, refreshBalance]);

  // Guarded auto-trigger: if worker finished Whisper transcription (status='analyzing', 0 clips),
  // automatically kick off Gemini clip selection once so opening /projects/[id] never stalls.
  const triggeredSelectionRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      isDemo ||
      loading ||
      !jobId ||
      !UUID_REGEX.test(jobId) ||
      jobStatus !== "analyzing" ||
      clips.length > 0 ||
      triggeredSelectionRef.current === jobId
    ) {
      return;
    }
    triggeredSelectionRef.current = jobId;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/jobs/${jobId}/select-clips`, {
          method: "POST",
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setJobStatus("failed");
          setJobErrorMessage(
            data.message ?? "AI clip selection failed. Any unused credits were refunded."
          );
          void refreshBalance();
          return;
        }
        void loadProject();
        void refreshBalance();
      } catch (err) {
        if (cancelled) return;
        setJobStatus("failed");
        setJobErrorMessage(
          err instanceof Error ? err.message : "AI clip selection failed."
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clips.length, isDemo, jobId, jobStatus, loadProject, loading, refreshBalance]);

  // Fallback polling while job is actively processing so progress & completion always update live
  useEffect(() => {
    if (isDemo || !jobId || !UUID_REGEX.test(jobId)) return;
    const isActive = [
      "queued",
      "fetching",
      "transcribing",
      "analyzing",
      "rendering_previews",
      "exporting",
      "rendering",
    ].includes(jobStatus);
    if (!isActive) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        const nextStatus = data.job?.status as string | undefined;
        if (nextStatus) setJobStatus(nextStatus);
        if (typeof data.job?.progress === "number") {
          setJobProgress(data.job.progress);
        }
        if (data.job?.error_message !== undefined) {
          setJobErrorMessage(data.job.error_message ?? null);
        }
        if (
          nextStatus === "done" ||
          nextStatus === "awaiting_selection" ||
          nextStatus === "failed"
        ) {
          void loadProject();
          void refreshBalance();
        }
      } catch {
        // Transient polling error ignored
      }
    }, 5000);

    return () => window.clearInterval(timer);
  }, [isDemo, jobId, jobStatus, loadProject, refreshBalance]);

  // Demo pipeline simulator so users can watch the glowing Realtime progress beam immediately
  const handleSimulateLiveProgress = () => {
    const seq: Array<[string, number]> = [
      ["fetching", 18],
      ["transcribing", 44],
      ["analyzing", 72],
      ["rendering", 90],
      ["done", 100],
    ];
    seq.forEach(([st, pct], i) => {
      setTimeout(() => {
        setJobStatus(st);
        setJobProgress(pct);
      }, i * 850);
    });
  };

  const handleTimelineJump = (clipId: string) => {
    setActiveClipId(clipId);
    const el = document.getElementById(`clip-card-${clipId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const handleFreeRerender = async (
    clipId: string,
    payload: {
      caption_style?: CaptionStylePreset;
      montage_text_style?: MontageTextStyle;
      caption_position: CaptionPosition;
      caption_overrides?: EditorialClipOverrides;
      layout_mode?: ReframeLayoutMode;
      clip_style: ClipStyle;
      hook_title: string;
    }
  ) => {
    if (isDemo) {
      setClips((prev) =>
        prev.map((c) =>
          c.id === clipId
            ? {
                ...c,
                hook_title: payload.hook_title,
                caption_style: payload.caption_style,
                caption_position: payload.caption_position,
                caption_overrides: payload.caption_overrides ?? c.caption_overrides,
                clip_style: payload.clip_style,
              }
            : c
        )
      );
      return;
    }

    const res = await fetch(`/api/clips/${clipId}/rerender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.message ?? "Free re-render failed.");
    }
    setBanner("Free 24-hour re-render queued (0 credits charged).");
    void loadProject();
  };

  const handleRetryRender = async () => {
    if (isDemo) {
      setJobStatus("exporting");
      setJobProgress(10);
      setJobErrorMessage(null);
      setBanner("Demo mode: Retrying rendering...");
      return;
    }
    setRetrying(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/retry`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.status === 402) {
        openBuyCreditsModal({
          shortfall: Number(data.shortfall ?? 0),
          reason: data.message,
        });
        return;
      }
      if (!res.ok) {
        throw new Error(data.message ?? "Could not retry rendering.");
      }
      setJobStatus(String(data.status ?? "exporting"));
      setJobProgress(Number(data.progress ?? 10));
      setJobErrorMessage(null);
      setBanner(data.message ?? "Rendering retry queued!");
      void refreshBalance();
    } catch (err) {
      setBanner(
        err instanceof Error ? err.message : "Failed to retry rendering."
      );
    } finally {
      setRetrying(false);
    }
  };

  const handleMakeMoreClips = async () => {
    if (isDemo) {
      setBanner(
        "Demo mode: In a live project, this reuses your saved transcript to generate more clips with 0 second analysis fee!"
      );
      return;
    }
    setMakingMore(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/make-more-clips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clips_requested: 10 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? "Could not make more clips.");
      setBanner(
        "Reused saved transcript (0 cr analysis fee) — new moments ready!"
      );
      void loadProject();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : "Failed to generate clips.");
    } finally {
      setMakingMore(false);
    }
  };

  const filteredClips = useMemo(() => {
    return clips
      .filter((c) => {
        if (categoryFilter !== "all" && c.category !== categoryFilter) {
          return false;
        }
        if (Number(c.score ?? 0) < minScore) {
          return false;
        }
        return true;
      })
      .sort((a, b) =>
        sortBy === "score"
          ? Number(b.score ?? 0) - Number(a.score ?? 0)
          : Number(a.start_time) - Number(b.start_time)
      );
  }, [clips, categoryFilter, minScore, sortBy]);

  const stageIdx = mapStatusToStageIndex(jobStatus);

  if (loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-36 w-full rounded-2xl" />
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="aspect-[9/14] w-full rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <PageTransition>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-6 lg:flex-row lg:items-end">
          <div>
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Dashboard
            </Link>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {realtimeConnected ? (
                <Badge variant="emerald">
                  <Radio className="h-3 w-3 animate-pulse" />
                  Supabase Realtime Live
                </Badge>
              ) : isDemo ? (
                <Badge variant="cyan">Interactive Demo Showpiece</Badge>
              ) : (
                <Badge variant="violet">Project Studio</Badge>
              )}
              {channelName && (
                <span className="font-mono text-xs text-zinc-400">
                  {channelName}
                </span>
              )}
            </div>
            <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
              {projectTitle}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {jobStatus === "failed" && (
              <Button
                variant="gradient"
                size="sm"
                disabled={retrying}
                onClick={() => void handleRetryRender()}
              >
                {retrying ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Retrying...
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry Rendering
                  </>
                )}
              </Button>
            )}
            {isDemo && (
              <Button
                variant="glass"
                size="sm"
                onClick={handleSimulateLiveProgress}
              >
                <Radio className="h-3.5 w-3.5 text-cyan-300" />
                Simulate Live Progress
              </Button>
            )}
            <Button
              variant={jobStatus === "failed" ? "glass" : "gradient"}
              size="sm"
              disabled={makingMore}
              onClick={() => void handleMakeMoreClips()}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {makingMore
                ? "Finding moments..."
                : "Make more clips (0 cr analysis)"}
            </Button>
          </div>
        </div>

        {banner && (
          <div className="rounded-2xl border border-cyan-500/35 bg-cyan-500/10 px-4 py-3 text-sm text-cyan-100">
            {banner}
          </div>
        )}

        {/* 1. LIVE PROGRESS TRACKER WITH MASCOT STUDIO BOOTH (SUPABASE REALTIME) */}
        {jobStatus !== "done" && jobStatus !== "failed" ? (
          <VideoProcessingStage
            status={jobStatus}
            progress={jobProgress}
            mode={
              jobStatus === "exporting" || jobStatus === "rendering"
                ? "exporting"
                : "analyzing"
            }
            videoTitle={projectTitle}
          />
        ) : jobStatus === "failed" ? (
          <section className="studio-card rounded-2xl border border-rose-500/40 bg-rose-500/[0.06] p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-400/40 bg-rose-500/20 text-rose-300">
                  <AlertCircle className="h-5 w-5" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold uppercase tracking-widest text-rose-300">
                      Rendering Failed
                    </span>
                    <Badge variant="rose">Failed</Badge>
                  </div>
                  <p className="mt-1 text-sm text-rose-100/90">
                    {jobErrorMessage ||
                      "This project failed while rendering. Any unused credits were automatically refunded."}
                  </p>
                </div>
              </div>
              <Button
                variant="gradient"
                size="md"
                disabled={retrying}
                onClick={() => void handleRetryRender()}
                className="shrink-0"
              >
                {retrying ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Retrying...
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-4 w-4" />
                    Retry Rendering
                  </>
                )}
              </Button>
            </div>
          </section>
        ) : (
          <section className="studio-card rounded-2xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold uppercase tracking-widest text-zinc-300">
                Pipeline Status:{" "}
                <span className="text-cyan-300">{jobStatus.replace("_", " ")}</span>
              </span>
              <span className="font-mono text-xs font-bold tabular-nums text-white">
                {jobProgress}%
              </span>
            </div>

            {/* Glowing progress line */}
            <div className="relative mt-4 h-2 overflow-hidden rounded-full bg-white/10">
              <motion.div
                animate={{ width: `${Math.max(8, Math.min(100, jobProgress))}%` }}
                transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
                className="h-full rounded-full bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] shadow-[0_0_22px_rgba(34,211,238,0.85)]"
              />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {PIPELINE_STAGES.map((stage, idx) => {
                const completed = stageIdx > idx;
                const active = stageIdx === idx;
                return (
                  <div
                    key={stage.key}
                    className={`rounded-xl border px-3 py-2.5 text-xs transition ${
                      completed
                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                        : active
                          ? "border-violet-400/60 bg-violet-500/18 text-white shadow-[0_0_24px_rgba(124,58,237,0.3)]"
                          : "border-white/[0.07] bg-white/[0.02] text-zinc-500"
                    }`}
                  >
                    <span className="font-mono font-semibold">
                      {completed ? "✓ " : active ? "● " : `0${idx + 1} `}
                    </span>
                    {stage.label}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 2. FULL-VIDEO INTERACTIVE TIMELINE WITH GLOWING MARKERS */}
        <VideoTimelineTrack
          durationSeconds={durationSeconds}
          clips={clips}
          activeClipId={activeClipId}
          onSelectClip={handleTimelineJump}
        />

        {/* 3. CATEGORY & SCORE FILTER BAR */}
        <section className="studio-card flex flex-col justify-between gap-4 rounded-2xl p-4 lg:flex-row lg:items-center">
          <div className="flex flex-wrap items-center gap-2">
            {FILTER_CATEGORIES.map((cat) => {
              const active = categoryFilter === cat.id;
              const count =
                cat.id === "all"
                  ? clips.length
                  : clips.filter((c) => c.category === cat.id).length;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "border-violet-400/70 bg-violet-500/20 text-white shadow-[0_0_16px_rgba(124,58,237,0.35)]"
                      : "border-white/10 bg-white/[0.03] text-zinc-400 hover:border-white/20 hover:text-zinc-200"
                  }`}
                >
                  {cat.label}{" "}
                  <span className="ml-1 font-mono text-[10px] opacity-75">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-2.5 text-zinc-300">
              <SlidersHorizontal className="h-3.5 w-3.5 text-violet-300" />
              <span>Min score:</span>
              <input
                type="range"
                min={0}
                max={95}
                step={5}
                value={minScore}
                onChange={(e) => setMinScore(Number(e.target.value))}
                className="w-24 accent-violet-500"
              />
              <span className="w-7 font-mono font-bold tabular-nums text-cyan-300">
                {minScore}+
              </span>
            </label>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "score" | "time")}
              aria-label="Sort clips"
              className="rounded-xl border border-white/12 bg-black/50 px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-violet-400"
            >
              <option value="score">Sort: Highest Score</option>
              <option value="time">Sort: Timeline Order</option>
            </select>
          </div>
        </section>

        {/* 4. VERTICAL 9:16 CLIP CARDS GRID */}
        {filteredClips.length === 0 ? (
          <div className="studio-card rounded-2xl p-10 text-center text-sm text-zinc-400">
            No clips match the current category / score filter. Lower the minimum
            score or select &ldquo;All&rdquo;.
          </div>
        ) : (
          <section className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredClips.map((clip) => (
              <VerticalClipShowpieceCard
                key={clip.id}
                clip={clip}
                highlighted={clip.id === activeClipId}
                transcriptSegments={transcriptSegments}
                onPublish={(targetClip, platform) =>
                  setPublishModal({ clip: targetClip, platform })
                }
                onFreeRerender={handleFreeRerender}
              />
            ))}
          </section>
        )}
      </div>

      {publishModal && (
        <SocialPublishModal
          open={Boolean(publishModal)}
          clip={publishModal.clip}
          initialPlatform={publishModal.platform}
          onClose={() => setPublishModal(null)}
        />
      )}
    </PageTransition>
  );
}
