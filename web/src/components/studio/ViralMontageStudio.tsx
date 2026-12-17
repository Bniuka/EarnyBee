"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  CheckCircle2,
  Clapperboard,
  Crown,
  Download,
  ExternalLink,
  Film,
  Flame,
  Loader2,
  Plus,
  Scissors,
  Share2,
  Sparkles,
  Sun,
  Trash2,
  Trees,
  Upload,
  Wand2,
  Zap,
} from "lucide-react";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { StudioCheckbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { downloadClipFile } from "@/lib/clips/download";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import {
  extensionForVideoMime,
  isAllowedVideoMimeType,
  type AllowedVideoMimeType,
} from "@/lib/google-drive";
import {
  CLIP_RESOLUTIONS,
  calculatePrice,
  evaluateCreditCoverage,
  type ClipResolution,
} from "@/lib/pricing";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { uploadVideoToSupabaseSources } from "@/lib/supabase/storage-upload";
import {
  MAX_MONTAGE_SOURCE_VIDEOS,
  MAX_SINGLE_VIDEO_DURATION_SECONDS,
  MONTAGE_CLIP_COUNTS,
  MONTAGE_DURATIONS,
  MONTAGE_PACING_OPTIONS,
  MONTAGE_TEXT_STYLE_OPTIONS,
  VIRAL_VIBE_OPTIONS,
  getViralVibeMeta,
  mapMontageDurationToPricingTier,
  type MontageAspectRatio,
  type MontageClipCount,
  type MontageClipPlan,
  type MontageDurationSeconds,
  type MontagePacingMode,
  type MontageTextStyle,
  type UploadedMontageVideo,
  type ViralVibe,
} from "@/lib/viral-montage/types";
import type { SocialPlatform } from "@/lib/social/types";
import type { StudioClip } from "./ClipCard";
import { MusicVolumeControl } from "./MusicVolumeControl";
import { SocialPublishModal } from "./SocialPublishModal";
import { formatCredits, useStudio } from "./StudioContext";

interface LocalQueuedVideo {
  localId: string;
  file: File;
  mimeType: AllowedVideoMimeType;
  filename: string;
  sizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
  thumbnailDataUrl: string | null;
  uploadProgress: number;
  uploadedStoragePath: string | null;
}

interface MontageResultClip extends StudioClip {
  montage_plan?: MontageClipPlan | null;
}

type StudioPhase = "configure" | "uploading" | "processing" | "done";

const EXT_TO_VIDEO_MIME: Record<string, AllowedVideoMimeType> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
};

function resolveVideoMime(file: File): AllowedVideoMimeType | null {
  const normalized = file.type.trim().toLowerCase();
  if (isAllowedVideoMimeType(normalized)) return normalized;
  const match = file.name.toLowerCase().match(/\.(mp4|mov|webm|mkv)$/);
  return match ? (EXT_TO_VIDEO_MIME[`.${match[1]}`] ?? null) : null;
}

function formatClock(seconds: number): string {
  if (!seconds || seconds <= 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function probeLocalVideoMetadata(file: File): Promise<{
  durationSeconds: number;
  width: number;
  height: number;
  thumbnailDataUrl: string | null;
}> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    let settled = false;
    const finish = (thumb: string | null) => {
      if (settled) return;
      settled = true;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      const w = video.videoWidth || 0;
      const h = video.videoHeight || 0;
      URL.revokeObjectURL(url);
      resolve({
        durationSeconds: Math.round(dur),
        width: w,
        height: h,
        thumbnailDataUrl: thumb,
      });
    };

    const timeout = window.setTimeout(() => finish(null), 4000);

    video.onloadedmetadata = () => {
      const seekTarget = Math.min(1.2, Math.max(0.1, (video.duration || 2) * 0.2));
      try {
        video.currentTime = seekTarget;
      } catch {
        window.clearTimeout(timeout);
        finish(null);
      }
    };

    video.onseeked = () => {
      window.clearTimeout(timeout);
      try {
        const canvas = document.createElement("canvas");
        const targetW = 320;
        const aspect =
          video.videoWidth > 0 && video.videoHeight > 0
            ? video.videoHeight / video.videoWidth
            : 9 / 16;
        canvas.width = targetW;
        canvas.height = Math.max(120, Math.min(320, Math.round(targetW * aspect)));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          finish(canvas.toDataURL("image/jpeg", 0.72));
          return;
        }
      } catch {
        // Fallback without thumbnail
      }
      finish(null);
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      finish(null);
    };

    video.src = url;
  });
}

function VibeIcon({ vibe, className }: { vibe: ViralVibe; className?: string }) {
  switch (vibe) {
    case "luxury_money":
      return <Crown className={className} />;
    case "calm_environment":
      return <Trees className={className} />;
    case "happy_vibes":
      return <Sun className={className} />;
    case "hustle_grind":
      return <Flame className={className} />;
    case "aesthetic_mix":
    default:
      return <Sparkles className={className} />;
  }
}

export function ViralMontageStudio() {
  const {
    balance,
    pricingConfig,
    authenticated,
    refreshBalance,
    setBalanceDirect,
    openBuyCreditsModal,
  } = useStudio();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Step 1: Multi-video pool
  const [videos, setVideos] = useState<LocalQueuedVideo[]>([]);
  const [projectTitle, setProjectTitle] = useState("");
  const [rightsConfirmed, setRightsConfirmed] = useState(false);

  // Step 2: Viral Vibe & Scene Focus
  const [vibe, setVibe] = useState<ViralVibe>("luxury_money");
  const [customPrompt, setCustomPrompt] = useState("");

  // Step 3: Montage Options
  const [clipCount, setClipCount] = useState<MontageClipCount>(3);
  const [clipDuration, setClipDuration] = useState<MontageDurationSeconds>(20);
  const [aspectRatio, setAspectRatio] = useState<MontageAspectRatio>("9:16");
  const [pacing, setPacing] = useState<MontagePacingMode>("fast");
  const [textStyle, setTextStyle] = useState<MontageTextStyle>("classic_viral");
  const [customQuotesText, setCustomQuotesText] = useState("");
  const [resolution, setResolution] = useState<ClipResolution>("720p");
  const [musicEnabled, setMusicEnabled] = useState(true);
  const [musicVolume, setMusicVolume] = useState(85);
  const [keepOriginalAudio, setKeepOriginalAudio] = useState(false);

  // Execution & Live Job State
  const [phase, setPhase] = useState<StudioPhase>("configure");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [jobProgress, setJobProgress] = useState<number>(0);
  const [jobStatus, setJobStatus] = useState<string>("queued");
  const [resultClips, setResultClips] = useState<MontageResultClip[]>([]);
  const [publishModal, setPublishModal] = useState<{
    clip: StudioClip;
    platform: SocialPlatform;
  } | null>(null);

  const selectedVibeMeta = useMemo(() => getViralVibeMeta(vibe), [vibe]);

  const handleSelectVibe = (nextVibe: ViralVibe) => {
    setVibe(nextVibe);
    const meta = getViralVibeMeta(nextVibe);
    setPacing(meta.defaultPacing);
    setTextStyle(meta.defaultTextStyle);
  };

  // Add multiple videos at once
  const handleAddFiles = useCallback(async (fileList: FileList | File[]) => {
    setErrorBanner(null);
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const remainingSlots = MAX_MONTAGE_SOURCE_VIDEOS - videos.length;
    if (remainingSlots <= 0) {
      setErrorBanner(
        `Maximum ${MAX_MONTAGE_SOURCE_VIDEOS} videos per montage batch reached. Remove a video to add another.`
      );
      return;
    }

    const accepted = incoming.slice(0, remainingSlots);
    const rejectedNames: string[] = [];
    const newEntries: LocalQueuedVideo[] = [];

    for (const file of accepted) {
      const mime = resolveVideoMime(file);
      if (!mime) {
        rejectedNames.push(`${file.name} (unsupported format)`);
        continue;
      }
      const meta = await probeLocalVideoMetadata(file);
      if (meta.durationSeconds > MAX_SINGLE_VIDEO_DURATION_SECONDS) {
        rejectedNames.push(`${file.name} (> 10 min limit)`);
        continue;
      }
      newEntries.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        mimeType: mime,
        filename: file.name,
        sizeBytes: file.size,
        durationSeconds: Math.max(1, meta.durationSeconds),
        width: meta.width,
        height: meta.height,
        thumbnailDataUrl: meta.thumbnailDataUrl,
        uploadProgress: 0,
        uploadedStoragePath: null,
      });
    }

    if (newEntries.length > 0) {
      setVideos((prev) => [...prev, ...newEntries]);
    }
    if (rejectedNames.length > 0) {
      setErrorBanner(
        `Skipped ${rejectedNames.length} file(s): ${rejectedNames.join(", ")}. Supported: MP4, MOV, WebM, MKV (max 10m each).`
      );
    }
  }, [videos.length]);

  const handleRemoveVideo = (localId: string) => {
    setVideos((prev) => prev.filter((v) => v.localId !== localId));
  };

  const totalPoolDuration = useMemo(
    () => videos.reduce((sum, v) => sum + v.durationSeconds, 0),
    [videos]
  );

  // Live pricing (exact match with server)
  const priceBreakdown = useMemo(
    () =>
      calculatePrice(
        {
          duration: mapMontageDurationToPricingTier(clipDuration),
          style: "premium",
          resolution,
          skipAnalysisFee: true,
        },
        clipCount,
        0,
        pricingConfig
      ),
    [clipDuration, resolution, clipCount, pricingConfig]
  );

  const creditCoverage = useMemo(
    () =>
      evaluateCreditCoverage(priceBreakdown.clipsTotal, {
        freeCredits: balance.freeCredits,
        purchasedCredits: balance.purchasedCredits,
      }),
    [priceBreakdown.clipsTotal, balance.freeCredits, balance.purchasedCredits]
  );

  const previewQuote = useMemo(() => {
    const firstLine = customQuotesText
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    return firstLine || selectedVibeMeta.sampleQuote;
  }, [customQuotesText, selectedVibeMeta.sampleQuote]);

  // Poll job status while worker is scanning & stitching
  const pollJob = useCallback(async () => {
    if (!activeJobId) return;
    try {
      const res = await fetch(`/api/jobs/${activeJobId}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.job) {
        setJobStatus(String(data.job.status ?? "exporting"));
        setJobProgress(Number(data.job.progress ?? 10));
      }
      if (Array.isArray(data.clips)) {
        setResultClips(data.clips as MontageResultClip[]);
      }
      if (data.job?.status === "done") {
        setPhase("done");
        void refreshBalance();
      } else if (data.job?.status === "failed") {
        setErrorBanner(
          data.job.error_message ||
            "Viral montage rendering failed. Any unused credits were refunded."
        );
        setPhase("configure");
        void refreshBalance();
      }
    } catch {
      // Transient polling error ignored
    }
  }, [activeJobId, refreshBalance]);

  useEffect(() => {
    if (phase !== "processing" || !activeJobId) return;
    void pollJob();
    const timer = window.setInterval(() => {
      void pollJob();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [phase, activeJobId, pollJob]);

  // Launch multi-video upload -> POST /api/projects/viral-montage
  const handleStartMontage = async () => {
    setErrorBanner(null);
    setInfoBanner(null);

    if (!authenticated) {
      setErrorBanner("Please sign in first to upload videos and generate viral montages.");
      return;
    }
    if (videos.length === 0) {
      setErrorBanner("Upload at least 1 video (2–10 videos recommended for the best viral edits).");
      return;
    }
    if (!rightsConfirmed) {
      setErrorBanner(
        'Please check "I own these videos or have permission to use them" before continuing.'
      );
      return;
    }
    if (resolution === "1080p" && !balance.canUnlock1080p) {
      openBuyCreditsModal({
        reason: "1080p Full HD viral montages require purchased credits.",
      });
      return;
    }
    if (!creditCoverage.hasEnoughCredits) {
      openBuyCreditsModal({
        shortfall: creditCoverage.shortfall,
        reason: `You need ${formatCredits(priceBreakdown.clipsTotal)} cr for ${clipCount} viral montage clip(s).`,
      });
      return;
    }

    const supabase = createBrowserSupabaseClient();
    if (!supabase) {
      setErrorBanner("Supabase browser client is not configured.");
      return;
    }

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      setErrorBanner("Your session expired. Please sign in again.");
      return;
    }

    setPhase("uploading");

    try {
      const batchId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `batch-${Date.now()}`;

      const uploadedPayload: UploadedMontageVideo[] = [];

      for (let i = 0; i < videos.length; i++) {
        const item = videos[i];
        let finalPath = item.uploadedStoragePath;

        if (!finalPath) {
          const ext = extensionForVideoMime(item.mimeType);
          const safeStem = item.filename
            .replace(/\.[^.]+$/, "")
            .replace(/[^a-zA-Z0-9_-]+/g, "_")
            .slice(0, 40);
          const storagePath = `${user.id}/montage_${batchId}/${i + 1}_${safeStem || "clip"}${ext}`;

          finalPath = await uploadVideoToSupabaseSources({
            supabase,
            storagePath,
            file: item.file,
            contentType: item.mimeType,
            onProgress: (pct) => {
              setVideos((prev) =>
                prev.map((v) =>
                  v.localId === item.localId ? { ...v, uploadProgress: pct } : v
                )
              );
            },
          });

          setVideos((prev) =>
            prev.map((v) =>
              v.localId === item.localId
                ? { ...v, uploadProgress: 100, uploadedStoragePath: finalPath }
                : v
            )
          );
        }

        uploadedPayload.push({
          storage_path: finalPath,
          filename: item.filename,
          duration_seconds: item.durationSeconds,
          size_bytes: item.sizeBytes,
          width: item.width,
          height: item.height,
        });
      }

      const customQuotes = customQuotesText
        .split("\n")
        .map((q) => q.trim())
        .filter((q) => q.length > 0);

      const res = await fetch("/api/projects/viral-montage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: projectTitle.trim() || undefined,
          source_videos: uploadedPayload,
          rights_confirmed: true,
          vibe,
          custom_prompt: customPrompt.trim(),
          clips_requested: clipCount,
          clip_duration_seconds: clipDuration,
          aspect_ratio: aspectRatio,
          pacing,
          text_style: textStyle,
          custom_quotes: customQuotes,
          resolution,
          music_enabled: musicEnabled,
          music_volume: musicVolume,
          keep_original_audio: keepOriginalAudio,
        }),
      });

      const data = await res.json();
      if (res.status === 402) {
        setPhase("configure");
        openBuyCreditsModal({
          shortfall: Number(data.shortfall ?? creditCoverage.shortfall),
          reason: data.message,
        });
        return;
      }
      if (!res.ok) {
        throw new Error(data.message ?? "Could not start viral montage job.");
      }

      if (data.balance) setBalanceDirect(data.balance);
      setActiveProjectId(data.projectId);
      setActiveJobId(data.jobId);
      setResultClips(Array.isArray(data.clips) ? data.clips : []);
      setJobStatus("exporting");
      setJobProgress(8);
      setInfoBanner(
        `Uploaded ${uploadedPayload.length} video(s) and reserved ${formatCredits(
          Number(data.creditsReserved ?? priceBreakdown.clipsTotal)
        )} cr. AI is capturing the best ${selectedVibeMeta.label.toLowerCase()} moments now.`
      );
      setPhase("processing");
    } catch (err) {
      setPhase("configure");
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to create viral montage."
      );
    }
  };

  const handleResetNewBatch = () => {
    setPhase("configure");
    setActiveJobId(null);
    setActiveProjectId(null);
    setResultClips([]);
    setJobProgress(0);
    setErrorBanner(null);
    setInfoBanner(null);
  };

  const processingStageIndex = useMemo(() => {
    if (jobProgress >= 99 || jobStatus === "done") return 4;
    if (jobProgress >= 48) return 3;
    if (jobProgress >= 30) return 2;
    if (jobProgress >= 12) return 1;
    return 0;
  }, [jobProgress, jobStatus]);

  return (
    <PageTransition>
      <div className="space-y-6">
        {/* Top Mode Switcher & Header */}
        <div className="flex flex-col gap-4 border-b border-white/[0.08] pb-6">
          <div className="inline-flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-white/[0.03] p-1">
            <Link
              href="/new"
              className="flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-zinc-400 transition hover:bg-white/[0.05] hover:text-white"
            >
              <Scissors className="h-3.5 w-3.5" />
              Long-to-Short Clipper
            </Link>
            <span className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#7C3AED]/30 via-[#EC4899]/25 to-[#22D3EE]/20 px-4 py-2 text-xs font-bold text-white ring-1 ring-violet-400/45 shadow-[0_0_20px_rgba(124,58,237,0.3)]">
              <Clapperboard className="h-3.5 w-3.5 text-pink-300" />
              Viral Montage Maker
              <span className="rounded-full bg-pink-500/25 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-pink-200">
                New
              </span>
            </span>
          </div>

          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
            <div>
              <div className="flex items-center gap-2">
                <Badge variant="magenta">Multi-Video AI Editor</Badge>
                <Badge variant="cyan">20s Viral Reels &amp; TikTok Style</Badge>
              </div>
              <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Viral Montage Maker
              </h1>
              <p className="mt-1 max-w-2xl text-sm text-zinc-400">
                Upload several raw videos at once — AI scans every clip to capture the best{" "}
                <span className="text-zinc-200">luxury, calm nature, happy, or hustle</span>{" "}
                moments, smart-crops each subject, and stitches beat-paced 20-second viral edits
                with iconic hook quotes &amp; music.
              </p>
            </div>

            {activeProjectId && (
              <Link
                href={`/projects/${activeProjectId}`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/10"
              >
                Open Project Page
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>

        {/* Banners */}
        {errorBanner && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            {errorBanner}
          </div>
        )}
        {infoBanner && (
          <div className="rounded-2xl border border-cyan-400/35 bg-cyan-500/10 px-4 py-3 text-sm text-cyan-100">
            {infoBanner}
          </div>
        )}

        {/* PROCESSING / RESULTS VIEW */}
        {(phase === "processing" || phase === "done") && (
          <div className="space-y-6">
            <section className="studio-card rounded-2xl p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {phase === "done" ? (
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40">
                      <CheckCircle2 className="h-5 w-5" />
                    </div>
                  ) : (
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/20 text-violet-300 ring-1 ring-violet-400/40">
                      <Loader2 className="h-5 w-5 animate-spin" />
                    </div>
                  )}
                  <div>
                    <h2 className="text-lg font-semibold text-white">
                      {phase === "done"
                        ? `${resultClips.filter((c) => c.status === "done").length} Viral Montage Edit(s) Ready!`
                        : `Creating your ${selectedVibeMeta.label} Viral Montages...`}
                    </h2>
                    <p className="text-xs text-zinc-400">
                      {phase === "done"
                        ? "Watch, download, or jump to your Project Studio to publish directly."
                        : `Scanning ${videos.length} uploaded video(s), cropping hero frames & stitching ${clipDuration}s edits (${jobProgress}%).`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {activeProjectId && (
                    <Link
                      href={`/projects/${activeProjectId}`}
                      className="rounded-xl border border-violet-400/40 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
                    >
                      Open in Studio
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={handleResetNewBatch}
                    className="rounded-xl border border-white/15 bg-white/[0.06] px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/10"
                  >
                    + New Montage Batch
                  </button>
                </div>
              </div>

              {/* Pipeline Progress Steps */}
              <div className="mt-5 grid gap-2 sm:grid-cols-4">
                {[
                  "Downloading footage",
                  "Scanning all videos for best shots",
                  "AI selecting vibe & quotes",
                  "Cropping, grading & stitching 20s clips",
                ].map((label, idx) => {
                  const completed = processingStageIndex > idx;
                  const active = processingStageIndex === idx && phase !== "done";
                  return (
                    <div
                      key={label}
                      className={`rounded-xl border px-3 py-2.5 text-xs transition ${
                        completed
                          ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-200"
                          : active
                            ? "border-violet-400/50 bg-violet-500/15 text-white"
                            : "border-white/[0.07] bg-white/[0.02] text-zinc-500"
                      }`}
                    >
                      <div className="flex items-center gap-2 font-semibold">
                        {completed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : active ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-300" />
                        ) : (
                          <span className="h-2 w-2 rounded-full bg-zinc-600" />
                        )}
                        <span className="truncate">{label}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] transition-all duration-500"
                  style={{ width: `${Math.max(8, Math.min(100, jobProgress))}%` }}
                />
              </div>
            </section>

            {/* Generated Montage Clips Grid */}
            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {resultClips.map((clip, idx) => {
                const isDone = clip.status === "done" && Boolean(clip.download_url);
                const isFailed = clip.status === "failed";
                const plan = clip.montage_plan;
                const isWide = (plan?.aspect_ratio ?? aspectRatio) === "16:9";
                return (
                  <motion.div
                    key={clip.id}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: idx * 0.05 }}
                    className="studio-card flex flex-col overflow-hidden rounded-2xl"
                  >
                    <div
                      className={`relative flex items-center justify-center bg-black/70 ${
                        isWide ? "aspect-video" : "aspect-[9/14] max-h-[420px]"
                      }`}
                    >
                      {isDone && clip.download_url ? (
                        <video
                          src={clip.download_url}
                          poster={clip.signed_thumbnail_url ?? undefined}
                          controls
                          playsInline
                          className="h-full w-full object-contain bg-black"
                        />
                      ) : isFailed ? (
                        <div className="p-6 text-center text-xs text-rose-300">
                          Render failed (credits automatically refunded).
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-2 p-6 text-center">
                          <Loader2 className="h-7 w-7 animate-spin text-violet-400" />
                          <span className="text-xs font-medium text-zinc-300">
                            {clip.status === "rendering"
                              ? "Cropping & stitching shots..."
                              : "Queued for stitching..."}
                          </span>
                        </div>
                      )}

                      {clip.score != null && (
                        <div className="absolute right-3 top-3 rounded-full border border-emerald-400/40 bg-black/70 px-2.5 py-1 font-mono text-[11px] font-bold text-emerald-300 backdrop-blur-md">
                          {Math.round(clip.score)}/100
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col justify-between p-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded-full border border-pink-400/35 bg-pink-500/15 px-2 py-0.5 font-semibold text-pink-200">
                            {selectedVibeMeta.label}
                          </span>
                          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-zinc-300">
                            {Math.round(
                              plan?.total_duration ??
                                Math.max(1, Number(clip.end_time) - Number(clip.start_time))
                            )}
                            s · {plan?.aspect_ratio ?? aspectRatio}
                          </span>
                          {plan?.shots?.length ? (
                            <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-cyan-200">
                              {plan.shots.length} cuts · {plan.source_video_count} vid
                              {plan.source_video_count === 1 ? "" : "s"}
                            </span>
                          ) : null}
                        </div>

                        <h3 className="mt-2.5 text-sm font-bold leading-snug text-white">
                          &ldquo;{clip.hook_title || clip.hook_line || `Viral Edit #${idx + 1}`}&rdquo;
                        </h3>

                        {clip.reason && (
                          <p className="mt-1.5 line-clamp-2 text-xs text-zinc-400">
                            {clip.reason}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex flex-col gap-2">
                        <button
                          type="button"
                          disabled={!isDone || !clip.download_url}
                          onClick={() => {
                            if (!clip.download_url) return;
                            void downloadClipFile(
                              clip.download_url,
                              getClipDownloadFilename(
                                clip.hook_title || `viral-montage-${idx + 1}`
                              )
                            );
                          }}
                          className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7C3AED] to-[#EC4899] px-3 py-2 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-40"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download MP4
                        </button>
                        {isDone && clip.download_url && (
                          <button
                            type="button"
                            onClick={() =>
                              setPublishModal({ clip, platform: "instagram" })
                            }
                            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/15 px-3 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/25"
                          >
                            <Share2 className="h-3.5 w-3.5" />
                            Share · IG / Shorts / TikTok
                          </button>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          </div>
        )}

        {/* CONFIGURE & UPLOAD VIEW */}
        {(phase === "configure" || phase === "uploading") && (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* LEFT COLUMN: 3 Steps */}
            <div className="space-y-6 lg:col-span-8">
              {/* STEP 1 — Multi-Video Upload Pool */}
              <section className="studio-card rounded-2xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-500/20 text-xs font-bold text-violet-300 ring-1 ring-violet-400/40">
                      1
                    </span>
                    <div>
                      <h2 className="text-lg font-semibold text-white">
                        Upload several videos at once
                      </h2>
                      <p className="text-xs text-zinc-400">
                        Drop 2–{MAX_MONTAGE_SOURCE_VIDEOS} clips (MP4, MOV, WebM, MKV). AI will
                        capture the best scenes across all of them.
                      </p>
                    </div>
                  </div>

                  {videos.length > 0 && (
                    <span className="rounded-full border border-cyan-400/35 bg-cyan-500/10 px-3 py-1 font-mono text-xs font-semibold text-cyan-200">
                      {videos.length} video{videos.length === 1 ? "" : "s"} ·{" "}
                      {formatClock(totalPoolDuration)} pool
                    </span>
                  )}
                </div>

                {/* Drag & Drop Zone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    if (phase === "uploading") return;
                    void handleAddFiles(e.dataTransfer.files);
                  }}
                  onClick={() => {
                    if (phase !== "uploading") fileInputRef.current?.click();
                  }}
                  className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition ${
                    isDragging
                      ? "border-pink-400 bg-pink-500/10"
                      : "border-white/15 bg-white/[0.02] hover:border-violet-400/50 hover:bg-violet-500/[0.04]"
                  } ${phase === "uploading" ? "pointer-events-none opacity-60" : ""}`}
                >
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#7C3AED]/25 to-[#EC4899]/25 text-violet-200 ring-1 ring-white/15">
                    <Upload className="h-5 w-5" />
                  </div>
                  <p className="mt-3 text-sm font-semibold text-white">
                    Drop multiple videos here, or click to browse
                  </p>
                  <p className="mt-1 text-xs text-zinc-400">
                    Select several clips at once · Up to {MAX_MONTAGE_SOURCE_VIDEOS} videos · Max
                    10 min per video
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) {
                        void handleAddFiles(e.target.files);
                      }
                      e.target.value = "";
                    }}
                  />
                </div>

                {/* Uploaded Video Pool Cards */}
                {videos.length > 0 && (
                  <div className="mt-4 grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                    {videos.map((vid, idx) => (
                      <div
                        key={vid.localId}
                        className="group relative overflow-hidden rounded-xl border border-white/10 bg-black/40"
                      >
                        <div className="relative h-24 w-full bg-zinc-900">
                          {vid.thumbnailDataUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={vid.thumbnailDataUrl}
                              alt={vid.filename}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-zinc-500">
                              <Film className="h-6 w-6" />
                            </div>
                          )}
                          <span className="absolute left-2 top-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                            V{idx + 1}
                          </span>
                          <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200">
                            {formatClock(vid.durationSeconds)}
                          </span>
                          {phase !== "uploading" && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveVideo(vid.localId);
                              }}
                              className="absolute right-2 top-2 rounded-lg bg-black/70 p-1 text-zinc-300 opacity-85 transition hover:bg-rose-500 hover:text-white"
                              aria-label={`Remove ${vid.filename}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="p-2.5">
                          <div className="truncate text-xs font-medium text-zinc-100">
                            {vid.filename}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between text-[11px] text-zinc-500">
                            <span>{formatFileSize(vid.sizeBytes)}</span>
                            {vid.uploadProgress > 0 && (
                              <span className="font-mono text-cyan-300">
                                {vid.uploadProgress}%
                              </span>
                            )}
                          </div>
                          {vid.uploadProgress > 0 && (
                            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-[#22D3EE] to-[#7C3AED] transition-all"
                                style={{ width: `${vid.uploadProgress}%` }}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    ))}

                    {videos.length < MAX_MONTAGE_SOURCE_VIDEOS && phase !== "uploading" && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex min-h-[148px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/15 bg-white/[0.02] text-xs font-semibold text-zinc-400 transition hover:border-violet-400/50 hover:text-white"
                      >
                        <Plus className="h-5 w-5" />
                        Add more videos
                      </button>
                    )}
                  </div>
                )}

                {/* Optional batch title */}
                <div className="mt-4">
                  <label className="text-xs font-medium text-zinc-400">
                    Project Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={projectTitle}
                    onChange={(e) => setProjectTitle(e.target.value)}
                    placeholder={`e.g. ${selectedVibeMeta.label} 2027 Edits`}
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
                  />
                </div>

                <StudioCheckbox
                  checked={rightsConfirmed}
                  onChange={setRightsConfirmed}
                  required
                  className="mt-4"
                  label={
                    <>
                      I own these videos or have permission to use them{" "}
                      <span className="text-rose-400">*</span>
                    </>
                  }
                />
              </section>

              {/* STEP 2 — Choose Viral Vibe */}
              <section className="studio-card rounded-2xl p-6">
                <div className="flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-pink-500/20 text-xs font-bold text-pink-300 ring-1 ring-pink-400/40">
                    2
                  </span>
                  <div>
                    <h2 className="text-lg font-semibold text-white">
                      Choose the viral vibe to capture
                    </h2>
                    <p className="text-xs text-zinc-400">
                      AI inspects frames across all your videos and picks the exact shots that
                      match this energy.
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {VIRAL_VIBE_OPTIONS.map((opt) => {
                    const selected = vibe === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSelectVibe(opt.id)}
                        className={`relative flex flex-col items-start rounded-2xl border p-4 text-left transition ${
                          selected
                            ? `bg-gradient-to-br ${opt.gradient} ${opt.ring} shadow-[0_0_24px_rgba(124,58,237,0.18)]`
                            : "border-white/10 bg-white/[0.02] hover:border-white/25 hover:bg-white/[0.04]"
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-8 w-8 items-center justify-center rounded-xl ${
                                selected
                                  ? "bg-white/15 text-white"
                                  : "bg-white/[0.06] text-zinc-400"
                              }`}
                            >
                              <VibeIcon vibe={opt.id} className="h-4 w-4" />
                            </span>
                            <span className="text-sm font-bold text-white">
                              {opt.label}
                            </span>
                          </div>
                          <span className="rounded-full border border-white/10 bg-black/40 px-2 py-0.5 text-[10px] font-semibold text-zinc-300">
                            {opt.badgeText}
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-zinc-300">{opt.tagline}</p>
                        <p className="mt-1.5 text-[11px] text-zinc-500">
                          Captures: {opt.captures}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Custom Visual Focus Prompt */}
                <div className="mt-4">
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                    <Wand2 className="h-3.5 w-3.5 text-violet-300" />
                    Extra Visual Focus (Optional)
                  </label>
                  <input
                    type="text"
                    value={customPrompt}
                    onChange={(e) => setCustomPrompt(e.target.value)}
                    placeholder='e.g. "Capture supercars, cash, watches & confident walking shots" or "Ocean sunset, palm trees, calm sky"'
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
                  />
                </div>
              </section>

              {/* STEP 3 — Montage Format, Pacing, Overlay Text & Audio */}
              <section className="studio-card rounded-2xl p-6 space-y-6">
                <div className="flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-cyan-500/20 text-xs font-bold text-cyan-300 ring-1 ring-cyan-400/40">
                    3
                  </span>
                  <div>
                    <h2 className="text-lg font-semibold text-white">
                      Customize your 20s viral edits
                    </h2>
                    <p className="text-xs text-zinc-400">
                      Choose how many unique montage variations to stitch, aspect ratio, cut
                      pacing, and viral text style.
                    </p>
                  </div>
                </div>

                {/* Row 1: Number of clips & Clip duration */}
                <div className="grid gap-5 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Number of viral clips
                    </label>
                    <div className="mt-2 grid grid-cols-4 gap-2">
                      {MONTAGE_CLIP_COUNTS.map((cnt) => {
                        const active = clipCount === cnt;
                        return (
                          <button
                            key={cnt}
                            type="button"
                            onClick={() => setClipCount(cnt)}
                            className={`rounded-xl border py-2.5 text-center text-sm font-bold transition ${
                              active
                                ? "border-violet-400/60 bg-violet-500/20 text-white"
                                : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/25 hover:text-white"
                            }`}
                          >
                            {cnt}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Clip duration
                    </label>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {MONTAGE_DURATIONS.map((dur) => {
                        const active = clipDuration === dur;
                        return (
                          <button
                            key={dur}
                            type="button"
                            onClick={() => setClipDuration(dur)}
                            className={`relative rounded-xl border py-2.5 text-center text-sm font-bold transition ${
                              active
                                ? "border-cyan-400/60 bg-cyan-500/20 text-white"
                                : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/25 hover:text-white"
                            }`}
                          >
                            {dur}s
                            {dur === 20 && (
                              <span className="block text-[9px] font-semibold uppercase tracking-wider text-cyan-300">
                                Viral
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Row 2: Aspect Ratio & Cut Pacing */}
                <div className="grid gap-5 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Aspect Ratio (Auto Smart-Crop)
                    </label>
                    <div className="mt-2 grid grid-cols-2 gap-2.5">
                      {(
                        [
                          {
                            id: "9:16",
                            label: "9:16 Vertical",
                            hint: "TikTok · Reels · Shorts",
                          },
                          {
                            id: "16:9",
                            label: "16:9 Widescreen",
                            hint: "Cinematic Luxury Edit",
                          },
                        ] as const
                      ).map((ar) => {
                        const active = aspectRatio === ar.id;
                        return (
                          <button
                            key={ar.id}
                            type="button"
                            onClick={() => setAspectRatio(ar.id)}
                            className={`rounded-xl border p-3 text-left transition ${
                              active
                                ? "border-violet-400/60 bg-violet-500/15 text-white"
                                : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/25"
                            }`}
                          >
                            <div className="text-xs font-bold text-white">{ar.label}</div>
                            <div className="mt-0.5 text-[11px] text-zinc-400">{ar.hint}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Cut Pacing &amp; Transitions
                    </label>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {MONTAGE_PACING_OPTIONS.map((p) => {
                        const active = pacing === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setPacing(p.id)}
                            className={`rounded-xl border p-2.5 text-left transition ${
                              active
                                ? "border-pink-400/60 bg-pink-500/15 text-white"
                                : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/25"
                            }`}
                          >
                            <div className="text-xs font-bold text-white">
                              {p.label.split(" ")[0]}
                            </div>
                            <div className="mt-0.5 text-[10px] text-zinc-400">
                              {p.shotRange}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Viral Overlay Text Style + Live Visual Preview */}
                <div>
                  <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Viral Hook Text Style
                  </label>
                  <div className="mt-2 grid gap-3 sm:grid-cols-2">
                    {MONTAGE_TEXT_STYLE_OPTIONS.map((st) => {
                      const active = textStyle === st.id;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => setTextStyle(st.id)}
                          className={`rounded-xl border p-3 text-left transition ${
                            active
                              ? "border-violet-400/60 bg-violet-500/15 text-white"
                              : "border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/25"
                          }`}
                        >
                          <div className="text-xs font-bold text-white">{st.label}</div>
                          <div className="mt-1 text-[11px] text-zinc-400">{st.hint}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Live Overlay Mockup Preview */}
                  {textStyle !== "none" && (
                    <div className="mt-3 flex items-center justify-center rounded-xl border border-white/10 bg-gradient-to-br from-zinc-900 via-black to-zinc-900 px-6 py-8 text-center">
                      <p
                        className={`max-w-md whitespace-pre-line text-white ${
                          textStyle === "editorial_bold"
                            ? "font-display text-lg font-extrabold uppercase tracking-wide drop-shadow-[0_3px_10px_rgba(0,0,0,0.95)]"
                            : textStyle === "kinetic_flash"
                              ? "font-display text-2xl font-black tracking-tight drop-shadow-[0_4px_14px_rgba(124,58,237,0.6)]"
                              : "text-base font-extrabold leading-snug [text-shadow:_0_2px_6px_rgba(0,0,0,0.95),_1px_1px_0_#000,_-1px_-1px_0_#000,_1px_-1px_0_#000,_-1px_1px_0_#000]"
                        }`}
                      >
                        {textStyle === "kinetic_flash"
                          ? previewQuote.split(" ").slice(0, 3).join(" ").toUpperCase()
                          : previewQuote}
                      </p>
                    </div>
                  )}

                  {/* Optional Custom Quotes */}
                  {textStyle !== "none" && (
                    <div className="mt-3">
                      <label className="text-xs font-medium text-zinc-300">
                        Custom Overlay Quotes (Optional — leave blank for AI viral hooks)
                      </label>
                      <textarea
                        rows={2}
                        value={customQuotesText}
                        onChange={(e) => setCustomQuotesText(e.target.value)}
                        placeholder={
                          "One quote per line (matched to Clip 1, Clip 2, ...):\nTrust me bro, 2027 is personal.\nNo celebration until I shut every mouth that doubted me"
                        }
                        className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                {/* Resolution + Music */}
                <div className="grid gap-5 border-t border-white/[0.07] pt-5 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Export Resolution
                    </label>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {CLIP_RESOLUTIONS.map((res) => {
                        const active = resolution === res;
                        const locked = res === "1080p" && !balance.canUnlock1080p;
                        return (
                          <button
                            key={res}
                            type="button"
                            onClick={() => {
                              if (locked) {
                                openBuyCreditsModal({
                                  reason: "Buy any credit pack to unlock 1080p Full HD exports.",
                                });
                                return;
                              }
                              setResolution(res);
                            }}
                            className={`rounded-xl border py-2 text-center text-xs font-bold transition ${
                              active
                                ? "border-cyan-400/60 bg-cyan-500/20 text-white"
                                : locked
                                  ? "border-white/5 bg-white/[0.01] text-zinc-500"
                                  : "border-white/10 bg-white/[0.02] text-zinc-300 hover:border-white/25"
                            }`}
                          >
                            {res}
                            {res === "1080p" && (
                              <span className="block text-[9px] text-amber-300">
                                {locked ? "Locked" : "+1 cr"}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <MusicVolumeControl
                      enabled={musicEnabled}
                      volume={musicVolume}
                      onEnabledChange={setMusicEnabled}
                      onVolumeChange={setMusicVolume}
                      compact
                    />
                    <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-[11px] text-zinc-400">
                      <input
                        type="checkbox"
                        checked={keepOriginalAudio}
                        onChange={(e) => setKeepOriginalAudio(e.target.checked)}
                        className="rounded border-white/20 bg-black/50 accent-violet-500"
                      />
                      Blend subtle original ambient sound (default mutes raw camera noise)
                    </label>
                  </div>
                </div>
              </section>
            </div>

            {/* RIGHT COLUMN: Sticky Live Summary & Launch CTA */}
            <aside className="lg:col-span-4">
              <div className="studio-card sticky top-6 rounded-2xl p-6 space-y-5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-widest text-zinc-400">
                    Viral Montage Summary
                  </span>
                  <Badge variant="violet">{aspectRatio}</Badge>
                </div>

                <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-black/35 p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Uploaded videos</span>
                    <span className="font-semibold text-white">
                      {videos.length} video{videos.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Viral Vibe</span>
                    <span className="font-semibold text-pink-200">
                      {selectedVibeMeta.label}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Output Clips</span>
                    <span className="font-semibold text-white">
                      {clipCount} × {clipDuration}s ({resolution})
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Cut Pacing</span>
                    <span className="capitalize text-zinc-200">{pacing}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Hook Overlay</span>
                    <span className="text-zinc-200">
                      {
                        MONTAGE_TEXT_STYLE_OPTIONS.find((t) => t.id === textStyle)
                          ?.label
                      }
                    </span>
                  </div>
                  <div className="border-t border-white/[0.08] pt-2.5 flex items-center justify-between text-sm">
                    <span className="font-semibold text-zinc-200">Total Cost</span>
                    <span className="font-mono text-lg font-bold tabular-nums text-white">
                      {formatCredits(priceBreakdown.clipsTotal)} cr
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span>Per clip</span>
                    <span className="font-mono tabular-nums">
                      {formatCredits(priceBreakdown.perClipCost)} cr / montage
                    </span>
                  </div>
                </div>

                {/* Balance Check */}
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Your balance</span>
                    <span className="font-mono font-bold text-white">
                      {formatCredits(balance.totalCredits)} cr
                    </span>
                  </div>
                  {!creditCoverage.hasEnoughCredits ? (
                    <p className="mt-1.5 text-[11px] text-amber-300">
                      Short by {formatCredits(creditCoverage.shortfall)} cr. Top up to
                      generate this batch.
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[11px] text-zinc-400">
                      Credits are settled per finished clip and auto-refunded if any clip
                      fails.
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={
                    phase === "uploading" || videos.length === 0 || !rightsConfirmed
                  }
                  onClick={() => void handleStartMontage()}
                  className="btn-sheen flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-violet-500/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {phase === "uploading" ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Uploading {videos.length} video(s)...
                    </>
                  ) : (
                    <>
                      <Zap className="h-4 w-4" />
                      Create {clipCount} Viral {clipDuration}s Edit
                      {clipCount === 1 ? "" : "s"}
                    </>
                  )}
                </button>

                <p className="text-center text-[11px] text-zinc-500">
                  Smart-crops subjects automatically, color-grades to match your vibe, and
                  stitches beat-paced clips across all uploaded footage.
                </p>
              </div>
            </aside>
          </div>
        )}
      </div>

      <SocialPublishModal
        open={Boolean(publishModal)}
        clip={publishModal?.clip ?? null}
        initialPlatform={publishModal?.platform}
        onClose={() => setPublishModal(null)}
      />
    </PageTransition>
  );
}
