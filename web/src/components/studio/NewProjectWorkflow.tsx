"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { StudioCheckbox } from "@/components/ui/checkbox";
import {
  GoogleDrivePickerButton,
  type GoogleDrivePickedFile,
} from "@/components/GoogleDrivePickerButton";
import {
  CLIP_COUNTS,
  CLIP_DURATIONS,
  CLIP_RESOLUTIONS,
  CLIP_STYLES,
  calculatePrice,
  evaluateCreditCoverage,
  formatClipStyleLabel,
  isEnhancedClipStyle,
  type ClipDurationSeconds,
  type ClipResolution,
  type ClipStyle,
  type MomentType,
  type PresetClipCount,
} from "@/lib/pricing";
import {
  DEFAULT_MUSIC_VOLUME,
  type ReframeLayoutMode,
} from "@/lib/captions";
import {
  extensionForVideoMime,
  isAllowedVideoMimeType,
  type AllowedVideoMimeType,
} from "@/lib/google-drive";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { uploadVideoToSupabaseSources } from "@/lib/supabase/storage-upload";
import { isTwitchUrl } from "@/lib/twitch";
import type {
  EditorialClipOverrides,
  TranscriptSegmentInput,
} from "@/lib/editorial-mix/types";
import {
  CAPTION_POSITION_OPTIONS,
  CaptionStylePreview,
  type CaptionPosition,
  type CaptionStylePreset,
} from "./CaptionStylePreview";
import { ClipCard, type StudioClip } from "./ClipCard";
import { LivePricePanel } from "./LivePricePanel";
import { MusicVolumeControl } from "./MusicVolumeControl";
import { ReframeLayoutSelector } from "./ReframeLayoutShowcase";
import {
  formatCredits,
  formatResetDate,
  useStudio,
} from "./StudioContext";
import { VideoProcessingStage } from "./VideoProcessingStage";
import { ViralProShowcasePreview } from "./ViralProShowcasePreview";

type SourceTab = "youtube" | "twitch" | "upload" | "google_drive";
type WorkflowPhase = "configure" | "analyzing" | "select" | "exporting";
type IntroHookMode = "banner" | "voiceover" | "both" | "none";

const INTRO_HOOK_OPTIONS: ReadonlyArray<{
  id: IntroHookMode;
  label: string;
  badge?: string;
  hint: string;
}> = [
  {
    id: "banner",
    label: "Viral Headline",
    badge: "Classic",
    hint: "Punchy pop-up title at the top of the video.",
  },
  {
    id: "voiceover",
    label: "AI Voiceover",
    badge: "AI Narrator",
    hint: "Deep male AI narrator (upbeat friendly guy voice on funny clips) with Narrator: captions.",
  },
  {
    id: "both",
    label: "Headline + Voiceover",
    badge: "Max Hook",
    hint: "Top viral headline banner AND AI narrator intro (upbeat voice for funny clips).",
  },
  {
    id: "none",
    label: "No Intro Hook",
    hint: "Jump straight into the original speaker audio.",
  },
];

interface QuickCheckSummary {
  sourceType: SourceTab;
  title: string;
  channelName: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  durationMinutes: number;
  analysisFee: number;
  analysisFreeMinutes: number;
  exceedsMaxDuration: boolean;
  durationErrorMessage: string | null;
  projectId?: string;
}

const MOMENT_OPTIONS: ReadonlyArray<{
  id: MomentType;
  label: string;
  hint: string;
}> = [
  { id: "all", label: "All moments", hint: "Balanced mix of top viral hooks" },
  { id: "exciting", label: "Exciting", hint: "Bold reveals & high energy" },
  {
    id: "emotional_life_lesson",
    label: "Emotional Life Lesson",
    hint: "Humanity, life, relationships & heart-centered wisdom",
  },
  {
    id: "hard_life_lesson",
    label: "Hard Life Lesson",
    hint: "Business, psychology, biology, tech & hard truths",
  },
  { id: "emotional", label: "Emotional", hint: "Vulnerable & moving stories" },
  { id: "funny", label: "Funny", hint: "Wit, punchlines & laughs" },
  { id: "normal", label: "Normal", hint: "Natural standalone highlights" },
];

const LANGUAGES = [
  { code: "auto", label: "Auto-detect language" },
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "pt", label: "Portuguese" },
  { code: "hi", label: "Hindi" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "ar", label: "Arabic" },
];

const PROGRESS_STAGES = [
  { key: "fetching", label: "Fetching" },
  { key: "transcribing", label: "Transcribing" },
  { key: "analyzing", label: "Finding best moments" },
  { key: "rendering_previews", label: "Rendering previews" },
] as const;

const EXT_TO_VIDEO_MIME: Record<string, AllowedVideoMimeType> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
};

function resolveUploadVideoMimeType(file: File): AllowedVideoMimeType | null {
  const normalized = file.type.trim().toLowerCase();
  if (isAllowedVideoMimeType(normalized)) {
    return normalized;
  }
  const match = file.name.toLowerCase().match(/\.(mp4|mov|webm|mkv)$/);
  if (match) {
    return EXT_TO_VIDEO_MIME[`.${match[1]}`] ?? null;
  }
  return null;
}

async function parseJsonResponse<T = Record<string, unknown>>(
  res: Response,
  fallbackError: string
): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      text.trim().slice(0, 160) || `${fallbackError} (HTTP ${res.status})`
    );
  }
}

function probeLocalVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      URL.revokeObjectURL(url);
      resolve(dur);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    video.src = url;
  });
}

function formatDurationClock(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "Duration detecting...";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function NewProjectWorkflow() {
  const {
    balance,
    pricingConfig,
    isLowCredits,
    refreshBalance,
    setBalanceDirect,
    openBuyCreditsModal,
  } = useStudio();

  // Workflow phase
  const [phase, setPhase] = useState<WorkflowPhase>("configure");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  // STEP 1: Add Video + Rights Checkbox
  const [sourceTab, setSourceTab] = useState<SourceTab>("youtube");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [twitchUrl, setTwitchUrl] = useState("");
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [driveFile, setDriveFile] = useState<GoogleDrivePickedFile | null>(null);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);

  // Prefill YouTube or Twitch URL if arriving from Landing Hero (`/?url=...` -> `/new?url=...`)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const paramUrl = new URLSearchParams(window.location.search).get("url");
    if (paramUrl && paramUrl.trim()) {
      const cleaned = paramUrl.trim();
      if (isTwitchUrl(cleaned)) {
        setSourceTab("twitch");
        setTwitchUrl(cleaned);
      } else {
        setSourceTab("youtube");
        setYoutubeUrl(cleaned);
      }
    }
  }, []);

  // STEP 2: Free Quick Check Summary
  const [checkingSource, setCheckingSource] = useState(false);
  const [quickCheck, setQuickCheck] = useState<QuickCheckSummary | null>(null);

  // STEP 3: Choose Options (3 main choices + collapsible Advanced)
  const [clipCount, setClipCount] = useState<PresetClipCount>(10);
  const [clipDuration, setClipDuration] = useState<ClipDurationSeconds>(40);
  const [prioritizeBestMoments, setPrioritizeBestMoments] = useState(true);
  const [clipStyle, setClipStyle] = useState<ClipStyle>("premium");
  const [introHookMode, setIntroHookMode] = useState<IntroHookMode>("banner");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [resolution, setResolution] = useState<ClipResolution>("480p");
  const [momentType, setMomentType] = useState<MomentType>("all");
  const [captionStyle, setCaptionStyle] =
    useState<CaptionStylePreset>("default");
  const [captionPosition, setCaptionPosition] =
    useState<CaptionPosition>("bottom");
  const [musicEnabled, setMusicEnabled] = useState(true);
  const [musicVolume, setMusicVolume] = useState<number>(DEFAULT_MUSIC_VOLUME);
  const [smartTrackingEnabled, setSmartTrackingEnabled] = useState(true);
  const [layoutMode, setLayoutMode] = useState<ReframeLayoutMode>("auto");
  const [language, setLanguage] = useState("auto");

  const enhancedStyle = isEnhancedClipStyle(clipStyle);
  const hookBannerEnabled =
    enhancedStyle && (introHookMode === "banner" || introHookMode === "both");
  const hookVoiceoverEnabled =
    enhancedStyle && (introHookMode === "voiceover" || introHookMode === "both");

  // STEP 5-8: Active Job & Clips state
  const [submittingAnalysis, setSubmittingAnalysis] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<string>("fetching");
  const [jobProgress, setJobProgress] = useState<number>(10);
  const [clips, setClips] = useState<StudioClip[]>([]);
  const [transcriptSegments, setTranscriptSegments] = useState<
    TranscriptSegmentInput[]
  >([]);
  const [clipCaptionOverrides, setClipCaptionOverrides] = useState<
    Record<string, EditorialClipOverrides>
  >({});
  const [clipsRequested, setClipsRequested] = useState<number>(10);
  const [shortfallMessage, setShortfallMessage] = useState<string | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [submittingExport, setSubmittingExport] = useState(false);
  const [makingMoreClips, setMakingMoreClips] = useState(false);
  const [reusedTranscript, setReusedTranscript] = useState(false);

  // STEP 2 Handler: Free Quick Check (0 credits)
  const handleQuickCheck = async () => {
    setErrorBanner(null);
    setInfoBanner(null);
    setCheckingSource(true);

    try {
      let payload: Record<string, unknown>;
      if (sourceTab === "youtube") {
        if (!youtubeUrl.trim()) {
          throw new Error("Paste a YouTube video link first.");
        }
        payload = { source_type: "youtube", source_url: youtubeUrl.trim() };
      } else if (sourceTab === "twitch") {
        if (!twitchUrl.trim()) {
          throw new Error("Paste a Twitch VOD or Clip link first.");
        }
        payload = { source_type: "twitch", source_url: twitchUrl.trim() };
      } else if (sourceTab === "upload") {
        if (!uploadedFile) {
          throw new Error("Choose a video file (MP4, MOV, WebM, or MKV) first.");
        }
        const durSec = await probeLocalVideoDuration(uploadedFile);
        if (durSec > 600) {
          throw new Error(
            "Direct video uploads are limited to 10 minutes max. Use a YouTube/Twitch link or Google Drive for longer videos."
          );
        }
        payload = {
          source_type: "upload",
          title: uploadedFile.name,
          duration_seconds: Math.max(1, Math.round(durSec || 60)),
        };
      } else {
        if (!driveFile) {
          throw new Error("Pick a video from Google Drive first.");
        }
        payload = {
          source_type: "google_drive",
          title: driveFile.name,
          google_drive_file_id: driveFile.fileId,
        };
      }

      const res = await fetch("/api/projects/quick-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await parseJsonResponse<{
        message?: string;
        balance?: Parameters<typeof setBalanceDirect>[0];
        title?: string;
        channelName?: string | null;
        thumbnailUrl?: string | null;
        durationSeconds?: number | null;
        durationMinutes?: number;
        analysisFee?: number;
        analysisFreeMinutes?: number;
        exceedsMaxDuration?: boolean;
        durationErrorMessage?: string | null;
      }>(res, "Quick check failed.");

      if (!res.ok) {
        // If unauthenticated preview mode on YouTube/Upload, show local free estimate clearly
        if (res.status === 401 && sourceTab !== "google_drive") {
          const fallbackDurationSec =
            sourceTab === "upload" && uploadedFile
              ? Math.max(60, Math.round(await probeLocalVideoDuration(uploadedFile)))
              : 2700; // 45-min sample preview duration
          const mins = Number((fallbackDurationSec / 60).toFixed(2));
          const previewPrice = calculatePrice(
            { duration: clipDuration, style: clipStyle, resolution },
            0,
            mins,
            pricingConfig
          );
          setQuickCheck({
            sourceType: sourceTab,
            title:
              sourceTab === "upload" && uploadedFile
                ? uploadedFile.name
                : sourceTab === "twitch"
                  ? "Twitch VOD / Clip (Sign in for live metadata check)"
                  : "YouTube Video (Sign in for live metadata check)",
            channelName: "Preview mode",
            thumbnailUrl: null,
            durationSeconds: fallbackDurationSec,
            durationMinutes: mins,
            analysisFee: previewPrice.analysisFee,
            analysisFreeMinutes: previewPrice.analysisFreeMinutes,
            exceedsMaxDuration: false,
            durationErrorMessage: null,
          });
          setInfoBanner(
            "Previewing quick check locally (sign in with Supabase Auth to run live video checks and analysis)."
          );
          return;
        }
        throw new Error(data.message ?? "Quick check failed.");
      }

      if (data.balance) {
        setBalanceDirect(data.balance);
      }

      setQuickCheck({
        sourceType: sourceTab,
        title: data.title ?? "Untitled Video",
        channelName: data.channelName ?? null,
        thumbnailUrl: data.thumbnailUrl ?? null,
        durationSeconds: data.durationSeconds ?? null,
        durationMinutes: Number(data.durationMinutes ?? 0),
        analysisFee: Number(data.analysisFee ?? 0),
        analysisFreeMinutes: Number(
          data.analysisFreeMinutes ?? pricingConfig.analysisFreeMinutes
        ),
        exceedsMaxDuration: Boolean(data.exceedsMaxDuration),
        durationErrorMessage: data.durationErrorMessage ?? null,
      });
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Could not check video."
      );
    } finally {
      setCheckingSource(false);
    }
  };

  // STEP 5 Handler: Start Analysis (charges ONLY analysis fee now)
  const handleStartAnalysis = async () => {
    setErrorBanner(null);
    setInfoBanner(null);
    if (!rightsConfirmed) {
      setErrorBanner(
        'Please check "I own this content or have permission to use it" before continuing.'
      );
      return;
    }

    setSubmittingAnalysis(true);
    try {
      let projectIdForAnalyze = quickCheck?.projectId;

      // Upload direct file or import Drive file first if needed
      if (sourceTab === "upload" && uploadedFile && !projectIdForAnalyze) {
        const mimeType = resolveUploadVideoMimeType(uploadedFile);
        if (!mimeType) {
          throw new Error(
            "Only MP4, MOV, WebM, and MKV video files are supported for direct uploads."
          );
        }

        const durSec = await probeLocalVideoDuration(uploadedFile);
        if (durSec > 600) {
          throw new Error(
            "Direct video uploads are limited to 10 minutes max. Use a YouTube link or Google Drive for longer videos."
          );
        }

        const supabase = createBrowserSupabaseClient();
        if (!supabase) {
          throw new Error("Supabase client is not configured.");
        }
        const {
          data: { user },
          error: authErr,
        } = await supabase.auth.getUser();
        if (authErr || !user) {
          throw new Error("Please sign in before uploading a video.");
        }

        const ext = extensionForVideoMime(mimeType);
        const requestedStoragePath = `${user.id}/${crypto.randomUUID()}${ext}`;
        setInfoBanner("Uploading video to storage... 0%");
        const finalStoragePath = await uploadVideoToSupabaseSources({
          supabase,
          storagePath: requestedStoragePath,
          file: uploadedFile,
          contentType: mimeType,
          onProgress: (pct) => {
            setInfoBanner(`Uploading video to storage... ${pct}%`);
          },
        });
        setInfoBanner("Video uploaded! Starting AI analysis...");

        const uploadRes = await fetch("/api/projects/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_type: "upload",
            storage_path: finalStoragePath,
            title: uploadedFile.name.slice(0, 200) || "Uploaded Video",
            mime_type: mimeType,
            duration_seconds: Math.max(1, Math.round(durSec || 60)),
            clips_requested: clipCount,
            rights_confirmed: true,
            preferred_language: language !== "auto" ? language : undefined,
            music_enabled: enhancedStyle ? musicEnabled : false,
            music_volume: musicVolume,
            hook_banner_enabled: hookBannerEnabled,
            hook_voiceover_enabled: hookVoiceoverEnabled,
            caption_style: captionStyle,
            caption_position: captionPosition,
            create_job: false,
          }),
        });
        const uploadData = await parseJsonResponse<{
          message?: string;
          projectId?: string;
          project_id?: string;
          project?: { id?: string };
        }>(uploadRes, "Video upload failed.");
        if (!uploadRes.ok) {
          throw new Error(uploadData.message ?? "Video upload failed.");
        }
        projectIdForAnalyze =
          uploadData.projectId ?? uploadData.project_id ?? uploadData.project?.id;
        if (!projectIdForAnalyze) {
          throw new Error("Video upload succeeded, but project ID was missing.");
        }
      } else if (sourceTab === "google_drive" && driveFile && !projectIdForAnalyze) {
        setInfoBanner("Importing video from Google Drive...");
        const uploadRes = await fetch("/api/projects/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source_type: "google_drive",
            google_drive_file_id: driveFile.fileId,
            google_drive_access_token: driveFile.accessToken,
            title: driveFile.name.slice(0, 200) || undefined,
            clips_requested: clipCount,
            rights_confirmed: true,
            preferred_language: language !== "auto" ? language : undefined,
            music_enabled: enhancedStyle ? musicEnabled : false,
            music_volume: musicVolume,
            hook_banner_enabled: hookBannerEnabled,
            hook_voiceover_enabled: hookVoiceoverEnabled,
            caption_style: captionStyle,
            caption_position: captionPosition,
            create_job: false,
          }),
        });
        const uploadData = await parseJsonResponse<{
          message?: string;
          projectId?: string;
          project_id?: string;
          project?: { id?: string };
        }>(uploadRes, "Google Drive import failed.");
        if (!uploadRes.ok) {
          throw new Error(uploadData.message ?? "Google Drive import failed.");
        }
        projectIdForAnalyze =
          uploadData.projectId ?? uploadData.project_id ?? uploadData.project?.id;
        if (!projectIdForAnalyze) {
          throw new Error("Google Drive import succeeded, but project ID was missing.");
        }
      }

      triggeredSelectionJobRef.current = null;
      setPhase("analyzing");
      setJobStatus("fetching");
      setJobProgress(15);

      const remoteLinkUrl =
        sourceTab === "twitch" ? twitchUrl.trim() : youtubeUrl.trim();
      if (!projectIdForAnalyze && !remoteLinkUrl) {
        setPhase("configure");
        throw new Error(
          sourceTab === "twitch"
            ? "Paste a Twitch VOD or Clip link first."
            : "Paste a YouTube video link first."
        );
      }

      const res = await fetch("/api/projects/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(projectIdForAnalyze
            ? { project_id: projectIdForAnalyze }
            : { source_url: remoteLinkUrl }),
          rights_confirmed: true,
          clips_requested: clipCount,
          clip_duration_seconds: clipDuration,
          clip_style: clipStyle,
          resolution,
          moment_type: momentType,
          prioritize_best_moments: prioritizeBestMoments,
          caption_style: captionStyle,
          caption_position: captionPosition,
          music_enabled: enhancedStyle ? musicEnabled : false,
          music_volume: musicVolume,
          language,
          hook_banner_enabled: hookBannerEnabled,
          hook_voiceover_enabled: hookVoiceoverEnabled,
          smart_tracking_enabled: smartTrackingEnabled,
          layout_mode: layoutMode,
        }),
      });
      const data = await parseJsonResponse<{
        message?: string;
        shortfall?: number;
        projectId?: string;
        jobId?: string;
        clipsRequested?: number;
        shortfallMessage?: string | null;
        balance?: Parameters<typeof setBalanceDirect>[0];
        status?: string;
        clips?: StudioClip[];
      }>(res, "Analysis failed.");

      if (res.status === 402) {
        setPhase("configure");
        openBuyCreditsModal({
          shortfall: Number(data.shortfall ?? 0),
          reason: data.message,
        });
        return;
      }

      if (!res.ok) {
        setPhase("configure");
        throw new Error(data.message ?? "Analysis failed.");
      }

      setActiveProjectId(data.projectId ?? null);
      setActiveJobId(data.jobId ?? null);
      setClipsRequested(data.clipsRequested ?? clipCount);
      setReusedTranscript(false);
      if (data.balance) setBalanceDirect(data.balance);
      void refreshBalance();

      if (Array.isArray(data.clips) && data.clips.length > 0) {
        setClips(data.clips);
        setSelectedClipIds(data.clips.map((c: StudioClip) => c.id));
        setShortfallMessage(data.shortfallMessage ?? null);
        setJobStatus(data.status ?? "awaiting_selection");
        setJobProgress(data.status === "awaiting_selection" ? 100 : 75);
        setPhase(
          data.status === "rendering_previews" ? "analyzing" : "select"
        );
      } else {
        setJobStatus(data.status ?? "transcribing");
        setJobProgress(30);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setSubmittingAnalysis(false);
    }
  };

  // Track which jobId already had automatic post-Whisper clip selection triggered
  const triggeredSelectionJobRef = useRef<string | null>(null);

  // Poll job while in 'analyzing' (transcribing/rendering_previews) or 'exporting'
  const pollJob = useCallback(async () => {
    if (!activeJobId) return;
    try {
      const res = await fetch(`/api/jobs/${activeJobId}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await parseJsonResponse<{
        job?: { status: string; progress?: number; error_message?: string | null };
        clips?: StudioClip[];
        transcriptSegments?: TranscriptSegmentInput[];
        shortfallMessage?: string | null;
      }>(res, "Could not fetch job status.");
      if (data.job) {
        setJobStatus(data.job.status);
        setJobProgress(Number(data.job.progress ?? 0));
      }
      if (Array.isArray(data.clips)) {
        // Keep stable signed media URLs across polls so <video> elements never
        // re-download unchanged clips every few seconds
        setClips((prev) => {
          const prevById = new Map(prev.map((c) => [c.id, c]));
          return data.clips!.map((next) => {
            const old = prevById.get(next.id);
            if (!old) return next;
            return {
              ...next,
              preview_url:
                old.preview_storage_path &&
                old.preview_storage_path === next.preview_storage_path &&
                old.preview_url
                  ? old.preview_url
                  : next.preview_url,
              download_url:
                old.storage_path &&
                old.storage_path === next.storage_path &&
                old.download_url
                  ? old.download_url
                  : next.download_url,
              signed_thumbnail_url:
                old.thumbnail_path &&
                old.thumbnail_path === next.thumbnail_path &&
                old.signed_thumbnail_url
                  ? old.signed_thumbnail_url
                  : next.signed_thumbnail_url,
            };
          });
        });
        if (selectedClipIds.length === 0 && data.clips.length > 0) {
          setSelectedClipIds(data.clips.map((c: StudioClip) => c.id));
        }
      }
      if (Array.isArray(data.transcriptSegments) && data.transcriptSegments.length > 0) {
        setTranscriptSegments(data.transcriptSegments);
      }
      if (data.shortfallMessage !== undefined) {
        setShortfallMessage(data.shortfallMessage);
      }
      // If Python worker finished Whisper transcription (status = 'analyzing', 0 clips yet),
      // automatically trigger Gemini clip selection once so uploads / Twitch / captionless videos complete seamlessly.
      if (
        data.job?.status === "analyzing" &&
        phase === "analyzing" &&
        (!Array.isArray(data.clips) || data.clips.length === 0) &&
        triggeredSelectionJobRef.current !== activeJobId
      ) {
        triggeredSelectionJobRef.current = activeJobId;
        try {
          const selRes = await fetch(`/api/jobs/${activeJobId}/select-clips`, {
            method: "POST",
          });
          const selData = await parseJsonResponse<{
            status?: string;
            clips?: StudioClip[];
            shortfallMessage?: string | null;
            message?: string;
          }>(selRes, "AI clip selection failed.");
          if (!selRes.ok) {
            setErrorBanner(
              selData.message ??
                "AI clip selection failed. Any unused credits were refunded."
            );
            setJobStatus("failed");
            setPhase("configure");
            if (typeof window !== "undefined") {
              window.scrollTo({ top: 0, behavior: "smooth" });
            }
            void refreshBalance();
            return;
          }
          if (Array.isArray(selData.clips) && selData.clips.length > 0) {
            setClips(selData.clips);
            setSelectedClipIds(selData.clips.map((c) => c.id));
          }
          if (selData.shortfallMessage !== undefined) {
            setShortfallMessage(selData.shortfallMessage);
          }
          const nextSt = selData.status ?? "awaiting_selection";
          setJobStatus(nextSt);
          setJobProgress(nextSt === "awaiting_selection" ? 100 : 75);
          if (nextSt === "awaiting_selection") {
            setPhase("select");
          }
          void refreshBalance();
          return;
        } catch (selErr) {
          setErrorBanner(
            selErr instanceof Error
              ? selErr.message
              : "AI clip selection failed."
          );
          setJobStatus("failed");
          setPhase("configure");
          if (typeof window !== "undefined") {
            window.scrollTo({ top: 0, behavior: "smooth" });
          }
          return;
        }
      }
      if (data.job?.status === "awaiting_selection" && phase === "analyzing") {
        setPhase("select");
      } else if (data.job?.status === "done") {
        void refreshBalance();
      } else if (data.job?.status === "failed") {
        setErrorBanner(
          data.job.error_message ?? "Processing failed. Any unused credits were refunded."
        );
        if (phase === "analyzing") {
          setPhase("configure");
          if (typeof window !== "undefined") {
            window.scrollTo({ top: 0, behavior: "smooth" });
          }
        }
        void refreshBalance();
      }
    } catch {
      // transient poll error ignored
    }
  }, [activeJobId, phase, refreshBalance, selectedClipIds.length]);

  useEffect(() => {
    const shouldPoll =
      Boolean(activeJobId) &&
      ((phase === "analyzing" &&
        ["queued", "fetching", "transcribing", "analyzing", "rendering_previews"].includes(
          jobStatus
        )) ||
        (phase === "exporting" && ["exporting", "rendering"].includes(jobStatus)));

    if (!shouldPoll) return;
    const timer = setInterval(() => {
      void pollJob();
    }, 5000);
    return () => clearInterval(timer);
  }, [activeJobId, phase, jobStatus, pollJob]);

  // STEP 6 -> STEP 7 Export Price Recalculation (ONLY for ticked clips!)
  const exportBreakdown = useMemo(
    () =>
      calculatePrice(
        {
          duration: clipDuration,
          style: clipStyle,
          resolution,
          skipAnalysisFee: true,
        },
        selectedClipIds.length,
        0,
        pricingConfig
      ),
    [clipDuration, clipStyle, resolution, selectedClipIds.length, pricingConfig]
  );

  const exportCoverage = useMemo(
    () =>
      evaluateCreditCoverage(exportBreakdown.clipsTotal, {
        freeCredits: balance.freeCredits,
        purchasedCredits: balance.purchasedCredits,
      }),
    [exportBreakdown.clipsTotal, balance.freeCredits, balance.purchasedCredits]
  );

  // STEP 7 Handler: Reserve & Export ONLY selected clips
  const handleExportSelected = async () => {
    if (!activeJobId || selectedClipIds.length === 0) return;
    setErrorBanner(null);
    setSubmittingExport(true);
    try {
      const res = await fetch(`/api/jobs/${activeJobId}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clip_ids: selectedClipIds,
          clip_style: clipStyle,
          resolution,
          caption_style: captionStyle,
          caption_position: captionPosition,
          ...(captionStyle === "editorial_mix" &&
          Object.keys(clipCaptionOverrides).length > 0
            ? { clip_caption_overrides: clipCaptionOverrides }
            : {}),
          music_enabled: enhancedStyle ? musicEnabled : false,
          music_volume: musicVolume,
          hook_banner_enabled: hookBannerEnabled,
          hook_voiceover_enabled: hookVoiceoverEnabled,
          smart_tracking_enabled: smartTrackingEnabled,
          layout_mode: layoutMode,
        }),
      });
      const data = await parseJsonResponse<{
        message?: string;
        shortfall?: number;
        balance?: Parameters<typeof setBalanceDirect>[0];
        creditsReserved?: number;
        clipsQueued?: number;
      }>(res, "Could not start export.");
      if (res.status === 402) {
        openBuyCreditsModal({
          shortfall: Number(data.shortfall ?? exportCoverage.shortfall),
          reason: data.message,
        });
        return;
      }
      if (!res.ok) {
        throw new Error(data.message ?? "Could not start export.");
      }

      if (data.balance) setBalanceDirect(data.balance);
      setPhase("exporting");
      setJobStatus("exporting");
      setJobProgress(15);
      setInfoBanner(
        `Reserved ${formatCredits(Number(data.creditsReserved ?? 0))} cr for ${data.clipsQueued ?? selectedClipIds.length} clip(s). Credits are consumed per clip on success and refunded automatically if any clip fails.`
      );
      void pollJob();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setSubmittingExport(false);
    }
  };

  // STEP 8A Handler: Free 24-hour Caption/Style/Layout Re-render
  const handleFreeRerender = async (
    clipId: string,
    payload: {
      caption_style: CaptionStylePreset;
      caption_position: CaptionPosition;
      caption_overrides?: EditorialClipOverrides;
      layout_mode?: ReframeLayoutMode;
      clip_style: ClipStyle;
      hook_title: string;
    }
  ) => {
    const res = await fetch(`/api/clips/${clipId}/rerender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.message ?? "Free re-render failed.");
    }
    setJobStatus("exporting");
    setInfoBanner("Free 24-hour re-render queued (0 credits charged).");
    void pollJob();
  };

  // STEP 8B Handler: "Make more clips from this video" (0 second analysis fee)
  const handleMakeMoreClips = async () => {
    if (!activeProjectId) return;
    setErrorBanner(null);
    setMakingMoreClips(true);
    try {
      const res = await fetch(
        `/api/projects/${activeProjectId}/make-more-clips`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clips_requested: clipCount,
            clip_duration_seconds: clipDuration,
            clip_style: clipStyle,
            resolution,
            moment_type: momentType,
            prioritize_best_moments: prioritizeBestMoments,
            language,
          }),
        }
      );
      const data = await parseJsonResponse<{
        message?: string;
        jobId?: string;
        clips?: StudioClip[];
        clipsRequested?: number;
        shortfallMessage?: string | null;
        status?: string;
      }>(res, "Could not generate more clips.");
      if (!res.ok) {
        throw new Error(data.message ?? "Could not generate more clips.");
      }

      setActiveJobId(data.jobId ?? null);
      setClips(data.clips ?? []);
      setClipsRequested(data.clipsRequested ?? clipCount);
      setShortfallMessage(data.shortfallMessage ?? null);
      setSelectedClipIds((data.clips ?? []).map((c: StudioClip) => c.id));
      setReusedTranscript(true);
      setJobStatus(data.status ?? "awaiting_selection");
      setPhase(data.status === "rendering_previews" ? "analyzing" : "select");
      setInfoBanner(
        "Reused saved transcript — 0 credits charged for analysis! Pick your new moments below."
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Could not generate more clips."
      );
    } finally {
      setMakingMoreClips(false);
    }
  };

  const hasSource =
    (sourceTab === "youtube" && youtubeUrl.trim().length > 0) ||
    (sourceTab === "twitch" && twitchUrl.trim().length > 0) ||
    (sourceTab === "upload" && uploadedFile !== null) ||
    (sourceTab === "google_drive" && driveFile !== null);

  const activeStageIndex = Math.max(
    0,
    PROGRESS_STAGES.findIndex((s) => s.key === jobStatus)
  );

  return (
    <PageTransition>
    <div className="space-y-6">
      {/* Mode Switcher: AI Clipper vs Multi-Video Viral Montage */}
      <div className="inline-flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-white/[0.03] p-1">
        <span className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#7C3AED]/30 via-[#EC4899]/20 to-transparent px-4 py-2 text-xs font-bold text-white ring-1 ring-violet-400/45 shadow-[0_0_20px_rgba(124,58,237,0.25)]">
          Long-to-Short Clipper
        </span>
        <Link
          href="/viral-montage"
          className="flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-zinc-300 transition hover:bg-white/[0.06] hover:text-white"
        >
          Viral Montage Maker
          <span className="rounded-full bg-pink-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-pink-300 ring-1 ring-pink-400/40">
            New
          </span>
        </Link>
      </div>

      {/* Page Header + Inline Balance Strip (Section 6 requirement) */}
      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-6 md:flex-row md:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-violet-300">
            New Project Workflow
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-white">
            Turn one long video into viral shorts
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Free quick check → transparent live pricing → preview before you pay to export.
          </p>
        </div>

        {/* Balance Pill on New Project Page */}
        <div className="studio-card flex flex-wrap items-center gap-4 rounded-2xl px-4 py-3 text-xs">
          <div>
            <span className="text-zinc-400">Free monthly</span>
            <div className="font-bold tabular-nums text-cyan-300">
              {formatCredits(balance.freeCredits)} cr
            </div>
            <div className="text-[10px] text-zinc-500">
              Resets {formatResetDate(balance.freeCreditsResetAt)}
            </div>
          </div>
          <div className="h-8 w-px bg-white/10" />
          <div>
            <span className="text-zinc-400">Purchased</span>
            <div className="font-bold tabular-nums text-amber-300">
              {formatCredits(balance.purchasedCredits)} cr
            </div>
            <div className="text-[10px] text-zinc-500">Never expires</div>
          </div>
          <button
            type="button"
            onClick={() => openBuyCreditsModal()}
            className="rounded-xl border border-violet-400/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
          >
            + Buy credits
          </button>
        </div>
      </div>

      {isLowCredits && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <span>
            ⚠ <strong>Low credit warning:</strong> You have{" "}
            {formatCredits(balance.totalCredits)} credits left. Buy a never-expiring
            pack to keep exporting and unlock 1080p.
          </span>
          <button
            type="button"
            onClick={() => openBuyCreditsModal()}
            className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-zinc-950 transition hover:brightness-110"
          >
            Buy Credits
          </button>
        </div>
      )}

      {errorBanner && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {errorBanner}
        </div>
      )}

      {infoBanner && (
        <div className="rounded-2xl border border-cyan-500/35 bg-cyan-500/10 px-4 py-3 text-sm text-cyan-100">
          {infoBanner}
        </div>
      )}

      {/* ================================================================= */}
      {/* PHASE 1: CONFIGURE (STEPS 1, 2, 3 & 4)                            */}
      {/* ================================================================= */}
      {phase === "configure" && (
        <div className="grid items-start gap-6 lg:grid-cols-[1fr_390px]">
          <div className="space-y-6">
            {/* STEP 1 — Add Video */}
            <section className="studio-card rounded-2xl p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-500/20 text-xs font-bold text-violet-300 ring-1 ring-violet-400/40">
                    1
                  </span>
                  <h2 className="text-lg font-semibold text-white">Add video</h2>
                </div>
                <span className="text-xs text-zinc-400">
                  YouTube · Twitch · Upload (≤ 10m) · Google Drive
                </span>
              </div>

              {/* Source tabs */}
              <div className="mt-4 inline-flex flex-wrap gap-1 rounded-xl border border-white/10 bg-black/40 p-1 text-xs font-medium">
                {(
                  [
                    { id: "youtube", label: "YouTube Link" },
                    { id: "twitch", label: "Twitch VOD / Clip" },
                    { id: "upload", label: "Upload Video" },
                    { id: "google_drive", label: "Google Drive" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setSourceTab(tab.id);
                      setQuickCheck(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 transition ${
                      sourceTab === tab.id
                        ? tab.id === "twitch"
                          ? "bg-[#9146FF]/30 text-white ring-1 ring-[#9146FF]/60"
                          : "bg-violet-500/25 text-white ring-1 ring-violet-400/40"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {tab.id === "twitch" && (
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className="h-3.5 w-3.5 fill-current text-[#B98EFF]"
                      >
                        <path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z" />
                      </svg>
                    )}
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Source input */}
              <div className="mt-4">
                {sourceTab === "youtube" && (
                  <div className="gradient-border-box">
                    <div className="flex flex-col gap-2 rounded-[calc(1.125rem-1.5px)] bg-[#070810]/95 p-2 sm:flex-row">
                      <input
                        type="url"
                        value={youtubeUrl}
                        onChange={(e) => {
                          setYoutubeUrl(e.target.value);
                          setQuickCheck(null);
                        }}
                        placeholder="Paste your YouTube link (https://www.youtube.com/watch?v=...)"
                        className="w-full rounded-xl bg-transparent px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none"
                      />
                      <button
                        type="button"
                        disabled={checkingSource || !youtubeUrl.trim()}
                        onClick={() => void handleQuickCheck()}
                        className="btn-sheen shrink-0 rounded-xl border border-cyan-400/45 bg-cyan-500/15 px-4 py-2.5 text-sm font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-45"
                      >
                        {checkingSource ? "Checking..." : "Free Quick Check"}
                      </button>
                    </div>
                  </div>
                )}

                {sourceTab === "twitch" && (
                  <div className="space-y-2">
                    <div className="gradient-border-box">
                      <div className="flex flex-col gap-2 rounded-[calc(1.125rem-1.5px)] bg-[#070810]/95 p-2 sm:flex-row">
                        <input
                          type="url"
                          value={twitchUrl}
                          onChange={(e) => {
                            setTwitchUrl(e.target.value);
                            setQuickCheck(null);
                          }}
                          placeholder="Paste your Twitch VOD or Clip link (https://www.twitch.tv/videos/... or clips.twitch.tv/...)"
                          className="w-full rounded-xl bg-transparent px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none"
                        />
                        <button
                          type="button"
                          disabled={checkingSource || !twitchUrl.trim()}
                          onClick={() => void handleQuickCheck()}
                          className="btn-sheen shrink-0 rounded-xl border border-[#9146FF]/60 bg-[#9146FF]/20 px-4 py-2.5 text-sm font-semibold text-[#DEC7FF] transition hover:bg-[#9146FF]/35 disabled:opacity-45"
                        >
                          {checkingSource ? "Checking..." : "Free Quick Check"}
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      Supports public Twitch VODs (past broadcasts/highlights) &amp; Clips. Powered by AI speech-to-text — subscriber-only VODs and active live streams are not supported.
                    </p>
                  </div>
                )}

                {sourceTab === "upload" && (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <label className="flex flex-1 cursor-pointer items-center justify-between rounded-xl border border-dashed border-white/20 bg-black/40 px-4 py-3.5 text-sm text-zinc-300 transition hover:border-violet-400/50">
                      <span className="truncate">
                        {uploadedFile
                          ? `${uploadedFile.name} (${(uploadedFile.size / (1024 * 1024)).toFixed(1)} MB)`
                          : "Choose MP4, MOV, WebM, or MKV (max 10 min)"}
                      </span>
                      <span className="ml-3 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-semibold text-white">
                        Browse
                      </span>
                      <input
                        type="file"
                        accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0] ?? null;
                          setUploadedFile(file);
                          setQuickCheck(null);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={checkingSource || !uploadedFile}
                      onClick={() => void handleQuickCheck()}
                      className="shrink-0 rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-4 py-3 text-sm font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-45"
                    >
                      {checkingSource ? "Checking..." : "Free Quick Check"}
                    </button>
                  </div>
                )}

                {sourceTab === "google_drive" && (
                  <div className="flex flex-wrap items-center gap-3">
                    <GoogleDrivePickerButton
                      onSelect={(file) => {
                        setDriveFile(file);
                        setQuickCheck(null);
                      }}
                      onError={(msg) => setErrorBanner(msg)}
                      className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 py-3 text-sm font-semibold text-white transition hover:bg-white/15"
                    />
                    {driveFile && (
                      <span className="text-sm text-zinc-300">
                        Selected: <strong>{driveFile.name}</strong>
                      </span>
                    )}
                    {driveFile && (
                      <button
                        type="button"
                        disabled={checkingSource}
                        onClick={() => void handleQuickCheck()}
                        className="rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-4 py-2.5 text-xs font-semibold text-cyan-200"
                      >
                        {checkingSource ? "Checking..." : "Free Quick Check"}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Required content rights checkbox (animated spring) */}
              <StudioCheckbox
                checked={rightsConfirmed}
                onChange={setRightsConfirmed}
                required
                className="mt-4"
                label={
                  <>
                    I own this content or have permission to use it{" "}
                    <span className="text-rose-400">*</span>
                  </>
                }
              />

              {/* STEP 2 — Free Quick Check Summary Card */}
              {quickCheck && (
                <div className="mt-4 flex flex-col gap-4 rounded-xl border border-cyan-400/25 bg-cyan-500/[0.06] p-4 sm:flex-row sm:items-center">
                  {quickCheck.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={quickCheck.thumbnailUrl}
                      alt={quickCheck.title}
                      className="h-24 w-40 shrink-0 rounded-lg object-cover ring-1 ring-white/15"
                    />
                  ) : (
                    <div className="flex h-24 w-40 shrink-0 items-center justify-center rounded-lg bg-black/40 text-xs text-zinc-400 ring-1 ring-white/10">
                      Video Ready
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                      ✓ Free Quick Check · 0 credits spent
                    </div>
                    <h3 className="mt-1.5 truncate text-base font-semibold text-white">
                      {quickCheck.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {quickCheck.channelName ? `${quickCheck.channelName} · ` : ""}
                      Duration:{" "}
                      <strong className="text-zinc-200">
                        {formatDurationClock(quickCheck.durationSeconds)}
                      </strong>{" "}
                      ({quickCheck.durationMinutes} min)
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                      <span className="rounded-lg bg-black/35 px-2.5 py-1 text-cyan-200">
                        Analysis fee:{" "}
                        <strong className="tabular-nums">
                          {quickCheck.analysisFee === 0
                            ? `FREE (first ${quickCheck.analysisFreeMinutes}m included)`
                            : `${formatCredits(quickCheck.analysisFee)} cr`}
                        </strong>
                      </span>
                      <span className="rounded-lg bg-black/35 px-2.5 py-1 text-zinc-300">
                        Balance:{" "}
                        <strong className="tabular-nums text-white">
                          {formatCredits(balance.freeCredits)} free +{" "}
                          {formatCredits(balance.purchasedCredits)} purchased
                        </strong>
                      </span>
                    </div>
                    {quickCheck.exceedsMaxDuration && (
                      <p className="mt-2 text-xs font-medium text-rose-300">
                        {quickCheck.durationErrorMessage}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* STEP 3 — Choose Options (3 main choices ONLY + Advanced toggle) */}
            <section className="studio-card rounded-2xl p-6">
              <div className="flex items-center gap-3">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-500/20 text-xs font-bold text-violet-300 ring-1 ring-violet-400/40">
                  2
                </span>
                <div>
                  <h2 className="text-lg font-semibold text-white">
                    Choose options
                  </h2>
                  <p className="text-xs text-zinc-400">
                    3 simple choices — pricing updates live on the right.
                  </p>
                </div>
              </div>

              {/* Choice 1: Number of clips */}
              <div className="mt-5">
                <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Number of clips
                </label>
                <div className="mt-2 grid grid-cols-3 gap-3">
                  {CLIP_COUNTS.map((count) => {
                    const selected = clipCount === count;
                    const discountTag =
                      count === 50
                        ? "20% OFF"
                        : count === 20
                          ? "10% OFF"
                          : null;
                    return (
                      <motion.button
                        key={count}
                        type="button"
                        whileHover={{ y: -3 }}
                        whileTap={{ scale: 0.98 }}
                        onClick={() => setClipCount(count)}
                        className={`relative rounded-xl border p-4 text-left transition ${
                          selected
                            ? "studio-card-highlight"
                            : "border-white/10 bg-white/[0.02] hover:border-white/20"
                        }`}
                      >
                        {discountTag && (
                          <span className="absolute top-2 right-2 rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                            {discountTag}
                          </span>
                        )}
                        <div className="font-mono text-2xl font-bold tabular-nums text-white">
                          {count}
                        </div>
                        <div className="mt-0.5 text-xs text-zinc-400">clips</div>
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              {/* Choice 2: Clip length */}
              <div className="mt-5">
                <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Clip length
                </label>
                <div className="mt-2 grid grid-cols-3 gap-3">
                  {CLIP_DURATIONS.map((sec) => {
                    const selected = clipDuration === sec;
                    const cost = pricingConfig.durationCosts[sec];
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setClipDuration(sec)}
                        className={`rounded-xl border p-4 text-left transition ${
                          selected
                            ? "border-violet-400/70 bg-violet-500/15 ring-1 ring-violet-400/40"
                            : "border-white/10 bg-white/[0.02] hover:border-white/20"
                        }`}
                      >
                        <div className="text-xl font-bold tabular-nums text-white">
                          {sec}s
                        </div>
                        <div className="mt-0.5 text-xs tabular-nums text-zinc-400">
                          {formatCredits(cost)} cr / clip
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Clip Selection Mode: Prioritize Best Moments (ON by default) vs Strict Count & Length (OFF) */}
                <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StudioCheckbox
                      checked={prioritizeBestMoments}
                      onChange={setPrioritizeBestMoments}
                      label={
                        <span className="text-sm font-semibold text-white">
                          Prioritize best moments
                        </span>
                      }
                    />
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        prioritizeBestMoments
                          ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/35"
                          : "bg-cyan-500/15 text-cyan-200 ring-1 ring-cyan-400/35"
                      }`}
                    >
                      {prioritizeBestMoments
                        ? "Flexible · Quality First"
                        : `Strict · ${clipCount} clips × ~${clipDuration}s`}
                    </span>
                  </div>
                  <p className="mt-1.5 pl-7 text-[11px] leading-relaxed text-zinc-400">
                    {prioritizeBestMoments
                      ? `Picks only the strongest standalone viral hooks around ~${clipDuration}s — skips weak filler (may return fewer than ${clipCount} clips). Untick for exact count & tight length.`
                      : `Strict count & length mode — delivers all ${clipCount} clips (up to what fits in the video) tightly around ~${clipDuration}s each, cleanly cut at sentence endings.`}
                  </p>
                </div>
              </div>

              {/* Choice 3: Editing Level / Style */}
              <div className="mt-5">
                <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Editing Level
                </label>
                <div className="mt-2 grid gap-3 sm:grid-cols-3">
                  {CLIP_STYLES.map((st) => {
                    const selected = clipStyle === st;
                    const cost = pricingConfig.styleCosts[st];
                    const isViralPro = st === "viral_pro";
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => {
                          setClipStyle(st);
                          if (st === "viral_pro") {
                            setIntroHookMode("none");
                          } else if (st === "premium" && introHookMode === "none") {
                            setIntroHookMode("banner");
                          }
                        }}
                        className={`relative rounded-xl border p-4 text-left transition ${
                          selected
                            ? isViralPro
                              ? "border-fuchsia-400/80 bg-gradient-to-br from-fuchsia-500/20 via-violet-500/15 to-cyan-500/15 ring-1 ring-fuchsia-400/50 shadow-[0_0_24px_rgba(236,72,153,0.22)]"
                              : "border-violet-400/70 bg-violet-500/15 ring-1 ring-violet-400/40"
                            : isViralPro
                              ? "border-fuchsia-400/25 bg-fuchsia-500/[0.04] hover:border-fuchsia-400/50"
                              : "border-white/10 bg-white/[0.02] hover:border-white/20"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-base font-semibold text-white">
                            {formatClipStyleLabel(st)}
                            {isViralPro && (
                              <span className="rounded-full bg-gradient-to-r from-fuchsia-500 to-amber-400 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-zinc-950">
                                Hot
                              </span>
                            )}
                          </span>
                          <span
                            className={`rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums ${
                              isViralPro
                                ? "bg-fuchsia-500/25 text-fuchsia-200"
                                : "bg-white/10 text-violet-200"
                            }`}
                          >
                            +{formatCredits(cost)} cr
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                          {st === "normal"
                            ? "Clean vertical 9:16 video clip only — no text, no sound design."
                            : st === "premium"
                              ? "Animated word-by-word captions, viral headline or AI narrator intro, and ducked category music."
                              : "Hyper-viral Shorts edit: glowing multi-color neon captions, typewriter *ACTION TAGS*, emojis, color gradient flashes, zooms, viral SFX & beat-drop outro."}
                        </p>
                      </button>
                    );
                  })}
                </div>
                {clipStyle === "viral_pro" && <ViralProShowcasePreview />}
              </div>

              {/* Intro Hook Option (Viral Headline vs Deep Male AI Voiceover) */}
              {enhancedStyle && (
                <div className="mt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Intro Hook
                    </label>
                    <span className="text-[11px] text-zinc-400">
                      {clipStyle === "viral_pro"
                        ? "Optional — Viral Pro starts fast with neon action tags by default"
                        : "Included free with Premium style"}
                    </span>
                  </div>
                  <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                    {INTRO_HOOK_OPTIONS.map((opt) => {
                      const selected = introHookMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setIntroHookMode(opt.id)}
                          className={`rounded-xl border p-3.5 text-left transition ${
                            selected
                              ? "border-violet-400/70 bg-violet-500/15 ring-1 ring-violet-400/40"
                              : "border-white/10 bg-white/[0.02] hover:border-white/20"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-white">
                              {opt.label}
                            </span>
                            {opt.badge && (
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  opt.id === "voiceover" || opt.id === "both"
                                    ? "bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30"
                                    : "bg-white/10 text-zinc-300"
                                }`}
                              >
                                {opt.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                            {opt.hint}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Collapsible Advanced Toggle */}
              <div className="mt-6 border-t border-white/[0.08] pt-4">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-sm font-semibold text-zinc-200 transition hover:bg-white/[0.04]"
                >
                  <span className="flex items-center gap-2">
                    <span>Advanced options</span>
                    <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-normal text-zinc-400">
                      {resolution} · {momentType.replace("_", " ")} · {language.toUpperCase()}
                    </span>
                  </span>
                  <span className="text-zinc-400">{advancedOpen ? "▲" : "▼"}</span>
                </button>

                {advancedOpen && (
                  <div className="mt-4 space-y-5 rounded-xl border border-white/[0.07] bg-black/30 p-4">
                    {/* Resolution */}
                    <div>
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                          Resolution
                        </label>
                        {!balance.canUnlock1080p && (
                          <button
                            type="button"
                            onClick={() =>
                              openBuyCreditsModal({
                                reason:
                                  "Buy any credit pack to unlock 1080p Full HD and remove watermarks.",
                              })
                            }
                            className="text-xs font-semibold text-amber-300 hover:underline"
                          >
                            Unlock 1080p →
                          </button>
                        )}
                      </div>
                      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {CLIP_RESOLUTIONS.map((resOpt) => {
                          const selected = resolution === resOpt;
                          const addon = pricingConfig.resolutionAddons[resOpt];
                          const locked =
                            resOpt === "1080p" && !balance.canUnlock1080p;
                          const subtitle =
                            resOpt === "480p"
                              ? "⚡ 2-3× faster render"
                              : resOpt === "720p"
                                ? "Balanced HD quality"
                                : "Crisp Full HD";
                          return (
                            <button
                              key={resOpt}
                              type="button"
                              onClick={() => setResolution(resOpt)}
                              className={`rounded-xl border p-3 text-left transition ${
                                selected
                                  ? "border-violet-400/70 bg-violet-500/15"
                                  : "border-white/10 bg-white/[0.02] hover:border-white/20"
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-semibold text-white">
                                  {resOpt}
                                </span>
                                <span className="text-xs text-zinc-400">
                                  {addon === 0
                                    ? "Included"
                                    : `+${formatCredits(addon)} cr/clip`}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-zinc-400">
                                {subtitle}
                              </p>
                              {locked && (
                                <p className="mt-1 text-[11px] text-amber-300">
                                  🔒 Requires purchased credits
                                </p>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Moment Type Focus (Gemini prompt only) */}
                    <div>
                      <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Moment type to focus on{" "}
                        <span className="font-normal normal-case text-zinc-500">
                          (guides Gemini clip selection prompt only)
                        </span>
                      </label>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {MOMENT_OPTIONS.map((opt) => {
                          const selected = momentType === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setMomentType(opt.id)}
                              title={opt.hint}
                              className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                                selected
                                  ? "border-violet-400/70 bg-violet-500/20 text-white"
                                  : "border-white/10 bg-white/[0.02] text-zinc-300 hover:border-white/20"
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Caption Style Presets + Live Preview */}
                    <div>
                      <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Caption style preset (live preview)
                      </label>
                      <div className="mt-2">
                        <CaptionStylePreview
                          value={captionStyle}
                          onChange={setCaptionStyle}
                          position={captionPosition}
                          onPositionChange={setCaptionPosition}
                          disabled={clipStyle !== "premium"}
                        />
                        {clipStyle === "normal" && (
                          <p className="mt-2 text-[11px] text-zinc-500">
                            Switch style to <strong>Premium</strong> or <strong>Viral Pro</strong> to burn animated captions onto clips.
                          </p>
                        )}
                        {clipStyle === "viral_pro" && (
                          <p className="mt-2 text-[11px] text-fuchsia-300">
                            <strong>Viral Pro</strong> automatically renders its signature center-screen multi-color neon glow captions &amp; typewriter *ACTION TAGS*.
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Background Music Toggle (ON by default) + Windows-style Live Volume Slider */}
                    <div>
                      {enhancedStyle ? (
                        <MusicVolumeControl
                          enabled={musicEnabled}
                          volume={musicVolume}
                          onEnabledChange={setMusicEnabled}
                          onVolumeChange={setMusicVolume}
                        />
                      ) : (
                        <p className="text-[11px] text-zinc-500">
                          Switch style to <strong>Premium</strong> or <strong>Viral Pro</strong> to add background music and control its volume.
                        </p>
                      )}
                    </div>

                    {/* Active Speaker & Body Motion Tracking (ON by default) */}
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <StudioCheckbox
                          checked={smartTrackingEnabled}
                          onChange={setSmartTrackingEnabled}
                          label={
                            <span className="text-sm font-semibold text-white">
                              Active speaker &amp; body tracking
                            </span>
                          }
                        />
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            smartTrackingEnabled
                              ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35"
                              : "bg-white/10 text-zinc-300 ring-1 ring-white/15"
                          }`}
                        >
                          {smartTrackingEnabled
                            ? "Auto Track · Speaker Lock"
                            : "Static Center Crop"}
                        </span>
                      </div>
                      <p className="mt-1.5 pl-7 text-[11px] leading-relaxed text-zinc-400">
                        {smartTrackingEnabled
                          ? "Detects camera cuts, locks onto the person actively speaking in wide shots, and smoothly follows subjects moving across the frame."
                          : "Uses a fixed center 9:16 crop — best for centered slides or gameplay."}
                      </p>
                    </div>

                    {/* AI Vertical Layout Mode (Auto AI + 5 Smart Layouts with Live 2D Preview) */}
                    <ReframeLayoutSelector
                      value={layoutMode}
                      onChange={setLayoutMode}
                    />

                    {/* Language */}
                    <div>
                      <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Language
                      </label>
                      <select
                        value={language}
                        onChange={(e) => setLanguage(e.target.value)}
                        className="mt-2 w-full rounded-xl border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-sm text-white outline-none focus:border-violet-400/60"
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* STEP 4 — Live Animated Price Panel */}
          <LivePricePanel
            clipCount={clipCount}
            duration={clipDuration}
            style={clipStyle}
            resolution={resolution}
            sourceMinutes={quickCheck?.durationMinutes ?? 0}
            pricingConfig={pricingConfig}
            balance={balance}
            rightsConfirmed={rightsConfirmed}
            hasSource={hasSource}
            exceedsMaxDuration={Boolean(quickCheck?.exceedsMaxDuration)}
            submitting={submittingAnalysis}
            onStartAnalysis={() => void handleStartAnalysis()}
            onBuyCredits={(shortfall) =>
              openBuyCreditsModal({
                shortfall,
                reason: "Top up credits to analyze and export your clips.",
              })
            }
          />
        </div>
      )}

      {/* ================================================================= */}
      {/* PHASE 2: STEP 5 — ANALYSIS PROGRESS                               */}
      {/* ================================================================= */}
      {phase === "analyzing" && (
        <VideoProcessingStage
          status={jobStatus}
          progress={jobProgress}
          mode="analyzing"
          videoTitle={quickCheck?.title}
        />
      )}

      {/* ================================================================= */}
      {/* PHASE 3 & 4: STEP 6 (PREVIEW & CHOOSE) + STEP 7-8 (EXPORT/AFTER)  */}
      {/* ================================================================= */}
      {(phase === "select" || phase === "exporting") && (
        <div className="space-y-6">
          {/* Header & Shortfall Banner */}
          <div className="studio-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-bold text-white">
                  {phase === "select"
                    ? "Preview & choose clips to export"
                    : jobStatus === "done"
                      ? "Export complete"
                      : `Exporting selected clips (${jobProgress}%)...`}
                </h2>
                {reusedTranscript && (
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                    Transcript reused · 0 cr analysis
                  </span>
                )}
              </div>
              {shortfallMessage ? (
                <p className="mt-1 text-sm font-medium text-amber-300">
                  {shortfallMessage} — you are charged{" "}
                  <strong>only for the clips you tick and export</strong>.
                </p>
              ) : (
                <p className="mt-1 text-sm text-zinc-400">
                  {phase === "select"
                    ? `Found ${clips.length} strong moments (asked for ${clipsRequested}). Tick the ones you want — credits are reserved only at Export.`
                    : "Credits are consumed as each clip finishes and automatically refunded once if any clip fails."}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {phase === "select" && (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectedClipIds(clips.map((c) => c.id))}
                    className="rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/10"
                  >
                    Select all ({clips.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedClipIds([])}
                    className="rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-400 hover:bg-white/10"
                  >
                    Clear
                  </button>
                </>
              )}
              {activeProjectId && (
                <>
                  <Link
                    href={`/projects/${activeProjectId}`}
                    className="rounded-xl border border-violet-400/45 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
                  >
                    Open Project Detail →
                  </Link>
                  <button
                    type="button"
                    disabled={makingMoreClips}
                    onClick={() => void handleMakeMoreClips()}
                    className="rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-3.5 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    {makingMoreClips
                      ? "Finding more..."
                      : "✦ Make more clips from this video (Free analysis)"}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setPhase("configure");
                  setActiveJobId(null);
                  setClips([]);
                  setSelectedClipIds([]);
                  setShortfallMessage(null);
                }}
                className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-white/10"
              >
                New video
              </button>
            </div>
          </div>

          {/* Live Mascot Export Stage while clips render */}
          {phase === "exporting" && jobStatus !== "done" && (
            <VideoProcessingStage
              status={jobStatus}
              progress={jobProgress}
              mode="exporting"
              videoTitle={quickCheck?.title}
              compact
            />
          )}

          {/* Clip Cards Grid */}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {clips.map((clip) => (
              <ClipCard
                key={clip.id}
                clip={clip}
                selected={selectedClipIds.includes(clip.id)}
                selectable={phase === "select"}
                transcriptSegments={transcriptSegments}
                activeProjectCaptionStyle={captionStyle}
                captionOverrides={clipCaptionOverrides[clip.id]}
                onCaptionOverridesChange={(id, nextOv) =>
                  setClipCaptionOverrides((prev) => ({
                    ...prev,
                    [id]: nextOv,
                  }))
                }
                onToggleSelect={(id) =>
                  setSelectedClipIds((prev) =>
                    prev.includes(id)
                      ? prev.filter((item) => item !== id)
                      : [...prev, id]
                  )
                }
                onFreeRerender={handleFreeRerender}
              />
            ))}
          </div>

          {/* Sticky Export Bar (Step 6 -> Step 7) */}
          {phase === "select" && (
            <div className="studio-card-highlight sticky bottom-4 z-20 flex flex-col justify-between gap-4 rounded-2xl p-4 sm:flex-row sm:items-center sm:px-6">
              <div>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-sm font-semibold text-white">
                    {selectedClipIds.length} clip
                    {selectedClipIds.length === 1 ? "" : "s"} selected
                  </span>
                  <span className="text-xs text-zinc-400">
                    ({clipDuration}s · {formatClipStyleLabel(clipStyle)} · {resolution}
                    {exportBreakdown.bulkDiscountPercent > 0
                      ? ` · -${exportBreakdown.bulkDiscountPercent}% bulk discount`
                      : ""}
                    )
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-zinc-300">
                  Final export total:{" "}
                  <strong className="text-base tabular-nums text-white">
                    {formatCredits(exportBreakdown.clipsTotal)} cr
                  </strong>{" "}
                  · Available:{" "}
                  <span className="tabular-nums text-cyan-300">
                    {formatCredits(balance.totalCredits)} cr
                  </span>
                </p>
                {enhancedStyle && (
                  <div className="mt-2 flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-zinc-400">
                        Intro Hook:
                      </span>
                      {INTRO_HOOK_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setIntroHookMode(opt.id)}
                          className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold transition ${
                            introHookMode === opt.id
                              ? "bg-violet-500/25 text-violet-100 ring-1 ring-violet-400/50"
                              : "bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium text-zinc-400">
                        Text Position:
                      </span>
                      {CAPTION_POSITION_OPTIONS.map((posOpt) => (
                        <button
                          key={posOpt.id}
                          type="button"
                          onClick={() => setCaptionPosition(posOpt.id)}
                          className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold transition ${
                            captionPosition === posOpt.id
                              ? "bg-violet-500/25 text-violet-100 ring-1 ring-violet-400/50"
                              : "bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                          }`}
                        >
                          {posOpt.label}
                        </button>
                      ))}
                    </div>
                    <MusicVolumeControl
                      enabled={musicEnabled}
                      volume={musicVolume}
                      onEnabledChange={setMusicEnabled}
                      onVolumeChange={setMusicVolume}
                      compact
                    />
                  </div>
                )}
              </div>

              <div className="flex items-center gap-3">
                {!exportCoverage.hasEnoughCredits && selectedClipIds.length > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      openBuyCreditsModal({
                        shortfall: exportCoverage.shortfall,
                        reason: `You need ${formatCredits(exportCoverage.shortfall)} more credits to export ${selectedClipIds.length} clips.`,
                      })
                    }
                    className="rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-3 text-sm font-bold text-zinc-950 shadow-lg transition hover:brightness-110"
                  >
                    Buy credits (Need {formatCredits(exportCoverage.shortfall)} more)
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      selectedClipIds.length === 0 || submittingExport
                    }
                    onClick={() => void handleExportSelected()}
                    className="rounded-xl bg-gradient-to-r from-violet-500 via-fuchsia-500 to-indigo-500 px-6 py-3 text-sm font-bold text-white shadow-lg shadow-violet-500/30 transition hover:brightness-110 disabled:opacity-45"
                  >
                    {submittingExport
                      ? "Reserving & starting export..."
                      : `Export ${selectedClipIds.length} clip${selectedClipIds.length === 1 ? "" : "s"} (${formatCredits(exportBreakdown.clipsTotal)} cr)`}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
    </PageTransition>
  );
}
