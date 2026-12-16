"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Hash,
  Loader2,
  Plus,
  RefreshCw,
  Share2,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { getClipDownloadFilename } from "@/lib/clips/filename";
import {
  PLATFORM_LABELS,
  PLATFORM_UPLOAD_URLS,
  SOCIAL_PLATFORMS,
  type GeneratedHashtagItem,
  type SocialPlatform,
} from "@/lib/social/types";
import type { StudioClip } from "./ClipCard";

interface SocialPublishModalProps {
  open: boolean;
  clip: StudioClip | null;
  initialPlatform?: SocialPlatform;
  onClose: () => void;
}

function normalizeTagInput(raw: string): string | null {
  const clean = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[^a-zA-Z0-9_\u00C0-\u024F]/g, "")
    .toLowerCase();
  if (clean.length < 2 || clean.length > 42) return null;
  return `#${clean}`;
}

function canUseNativeFileShare(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
    return false;
  }
  if (typeof navigator.canShare !== "function") {
    return false;
  }
  try {
    const testFile = new File(["x"], "clip.mp4", { type: "video/mp4" });
    return navigator.canShare({ files: [testFile] });
  } catch {
    return false;
  }
}

export function SocialPublishModal({
  open,
  clip,
  initialPlatform = "instagram",
  onClose,
}: SocialPublishModalProps) {
  const [platform, setPlatform] = useState<SocialPlatform>(initialPlatform);
  const [supportsNativeShare, setSupportsNativeShare] = useState(false);

  const [loadingCopy, setLoadingCopy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [hashtags, setHashtags] = useState<GeneratedHashtagItem[]>([]);
  const [detectedEntities, setDetectedEntities] = useState<string[]>([]);
  const [apifyActorsUsed, setApifyActorsUsed] = useState<string[]>([]);
  const [sourceChannelName, setSourceChannelName] = useState<string | null>(
    null
  );

  // Hashtag editing
  const [customTagInput, setCustomTagInput] = useState("");
  const [rawHashtagMode, setRawHashtagMode] = useState(false);
  const [rawHashtagText, setRawHashtagText] = useState("");

  // 1-tap share / copy feedback
  const [sharing, setSharing] = useState(false);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [actionBanner, setActionBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    setSupportsNativeShare(canUseNativeFileShare());
  }, []);

  useEffect(() => {
    if (open) {
      setPlatform(initialPlatform);
    }
  }, [open, initialPlatform]);

  const loadAiCopy = useCallback(
    async (targetPlatform: SocialPlatform) => {
      if (!clip) return;
      setLoadingCopy(true);
      setCopyError(null);
      setActionBanner(null);
      try {
        const res = await fetch(`/api/clips/${clip.id}/social-copy`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ platform: targetPlatform }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            data.message || "Could not generate AI title & hashtags."
          );
        }
        setTitle(data.title || clip.hook_title || "Watch until the end");
        const items: GeneratedHashtagItem[] = Array.isArray(data.hashtags)
          ? data.hashtags
          : [];
        setHashtags(items);
        setRawHashtagText(items.map((h) => h.tag).join(" "));
        setDetectedEntities(
          Array.isArray(data.detectedEntities) ? data.detectedEntities : []
        );
        setApifyActorsUsed(
          Array.isArray(data.apifyActorsUsed) ? data.apifyActorsUsed : []
        );
        setSourceChannelName(data.sourceChannelName ?? null);
      } catch (err) {
        setTitle(clip.hook_title || "Watch until the end");
        setCopyError(
          err instanceof Error
            ? err.message
            : "Could not load AI title & hashtags."
        );
      } finally {
        setLoadingCopy(false);
      }
    },
    [clip]
  );

  useEffect(() => {
    if (!open || !clip) return;
    setRawHashtagMode(false);
    setActionBanner(null);
    void loadAiCopy(platform);
  }, [open, clip, platform, loadAiCopy]);

  if (!open || !clip) return null;

  const activeTagsList: string[] = rawHashtagMode
    ? Array.from(
        new Set(
          rawHashtagText
            .split(/[\s,]+/)
            .map((t) => normalizeTagInput(t))
            .filter((t): t is string => Boolean(t))
        )
      )
    : hashtags.map((h) => h.tag);

  const fullCaption = [title.trim(), activeTagsList.join(" ")]
    .filter(Boolean)
    .join("\n\n");

  const copyCaptionToClipboard = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(fullCaption);
      setCopiedCaption(true);
      setTimeout(() => setCopiedCaption(false), 2000);
      return true;
    } catch {
      return false;
    }
  };

  const downloadFilename = getClipDownloadFilename(
    clip.hook_title,
    `earnybee-${platform}-clip`
  );

  const triggerDownload = () => {
    if (!clip.download_url) return;
    const a = document.createElement("a");
    a.href = clip.download_url;
    a.download = downloadFilename;
    a.rel = "noreferrer";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleNativeMobileShare = async () => {
    if (!clip.download_url) return;
    setSharing(true);
    setActionBanner(null);
    await copyCaptionToClipboard();

    try {
      const res = await fetch(clip.download_url);
      if (!res.ok) throw new Error("Could not load clip video for sharing.");
      const blob = await res.blob();
      const file = new File([blob], downloadFilename, {
        type: blob.type || "video/mp4",
      });

      await navigator.share({
        files: [file],
        title: title.trim() || "EarnyBee Clip",
        text: fullCaption,
      });

      setActionBanner({
        type: "success",
        text: "Shared! Your caption & 25 hashtags are also copied in case the app asks you to paste.",
      });
    } catch (err) {
      // User cancelled native share sheet — not an error
      if (err instanceof Error && err.name === "AbortError") {
        setSharing(false);
        return;
      }
      // Graceful fallback to download + open upload page
      triggerDownload();
      window.open(PLATFORM_UPLOAD_URLS[platform], "_blank", "noopener,noreferrer");
      setActionBanner({
        type: "success",
        text: `Clip downloading & caption copied! Paste your caption in ${PLATFORM_LABELS[platform]}.`,
      });
    } finally {
      setSharing(false);
    }
  };

  const handleDesktopDownloadAndOpen = async () => {
    setSharing(true);
    setActionBanner(null);
    await copyCaptionToClipboard();
    triggerDownload();
    window.open(PLATFORM_UPLOAD_URLS[platform], "_blank", "noopener,noreferrer");
    setActionBanner({
      type: "success",
      text: `Video downloading + caption & ${activeTagsList.length} hashtags copied! Drop the video in ${PLATFORM_LABELS[platform]} and press Ctrl+V to paste.`,
    });
    setSharing(false);
  };

  const handleRemoveTag = (tagToRemove: string) => {
    const next = hashtags.filter((h) => h.tag !== tagToRemove);
    setHashtags(next);
    setRawHashtagText(next.map((h) => h.tag).join(" "));
  };

  const handleAddCustomTag = () => {
    const norm = normalizeTagInput(customTagInput);
    if (!norm) return;
    if (hashtags.some((h) => h.tag === norm)) {
      setCustomTagInput("");
      return;
    }
    if (hashtags.length >= 30) return;
    const next: GeneratedHashtagItem[] = [
      ...hashtags,
      { tag: norm, category: "niche", verifiedByApify: false },
    ];
    setHashtags(next);
    setRawHashtagText(next.map((h) => h.tag).join(" "));
    setCustomTagInput("");
  };

  const handleToggleRawMode = () => {
    if (rawHashtagMode) {
      const existingByTag = new Map(hashtags.map((h) => [h.tag, h]));
      const parsed = Array.from(
        new Set(
          rawHashtagText
            .split(/[\s,]+/)
            .map((t) => normalizeTagInput(t))
            .filter((t): t is string => Boolean(t))
        )
      )
        .slice(0, 30)
        .map(
          (tag): GeneratedHashtagItem =>
            existingByTag.get(tag) ?? {
              tag,
              category: "niche",
              verifiedByApify: false,
            }
        );
      setHashtags(parsed);
      setRawHashtagText(parsed.map((h) => h.tag).join(" "));
    } else {
      setRawHashtagText(hashtags.map((h) => h.tag).join(" "));
    }
    setRawHashtagMode((v) => !v);
  };

  const platformLabel = PLATFORM_LABELS[platform];

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#0B0D16] text-zinc-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-500/20 text-violet-300 ring-1 ring-violet-400/35">
              <Share2 className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                1-Tap Share &amp; Post
              </h2>
              <p className="text-[11px] text-zinc-400">
                No account login needed · AI title + 25 hashtags ready
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close share modal"
            className="rounded-xl border border-white/10 bg-white/5 p-2 text-zinc-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Platform Switcher */}
        <div className="border-b border-white/[0.08] bg-black/25 px-5 py-3">
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.08] bg-black/50 p-1">
            {SOCIAL_PLATFORMS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlatform(p)}
                className={`min-h-[36px] rounded-lg px-2 py-1.5 text-xs font-semibold transition ${
                  platform === p
                    ? "bg-violet-600 text-white shadow-sm"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {p === "instagram"
                  ? "Instagram"
                  : p === "youtube"
                    ? "YouTube Shorts"
                    : "TikTok"}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Detected People / Brands */}
          {(detectedEntities.length > 0 || sourceChannelName) && (
            <div className="rounded-xl border border-violet-400/25 bg-violet-500/[0.06] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-violet-200">
                <UserCheck className="h-3.5 w-3.5" />
                Detected from video:
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {Array.from(
                  new Set(
                    [sourceChannelName, ...detectedEntities].filter(
                      (x): x is string => Boolean(x)
                    )
                  )
                ).map((ent) => (
                  <span
                    key={ent}
                    className="rounded-full bg-violet-500/20 px-2.5 py-0.5 text-[11px] font-medium text-violet-100"
                  >
                    {ent}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* AI Title */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Sparkles className="h-3.5 w-3.5 text-violet-300" />
                {platformLabel} Title
              </label>
              <button
                type="button"
                disabled={loadingCopy}
                onClick={() => void loadAiCopy(platform)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingCopy ? "animate-spin" : ""}`}
                />
                Regenerate
              </button>
            </div>

            {loadingCopy ? (
              <div className="mt-2 flex items-center gap-2 rounded-xl border border-violet-400/25 bg-violet-500/10 p-3.5 text-xs text-violet-100">
                <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
                Generating viral title &amp; 25 real hashtags...
              </div>
            ) : (
              <textarea
                rows={2}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Write or edit your title..."
                className="mt-2 w-full rounded-xl border border-white/12 bg-black/50 p-3 text-sm text-white placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
              />
            )}
            {copyError && (
              <p className="mt-1 text-[11px] text-amber-300">{copyError}</p>
            )}
          </div>

          {/* 25 Real Hashtags */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                  <Hash className="h-3.5 w-3.5 text-violet-300" />
                  Hashtags
                </span>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-zinc-200">
                  {activeTagsList.length}
                </span>
                {apifyActorsUsed.length > 0 && (
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    Live verified
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={handleToggleRawMode}
                className="text-[11px] font-medium text-violet-300 hover:text-violet-200"
              >
                {rawHashtagMode ? "Tag Chips" : "Edit as Text"}
              </button>
            </div>

            {!loadingCopy && (
              <>
                {rawHashtagMode ? (
                  <textarea
                    rows={3}
                    value={rawHashtagText}
                    onChange={(e) => setRawHashtagText(e.target.value)}
                    placeholder="#shorts #viral ..."
                    className="mt-2 w-full rounded-xl border border-white/12 bg-black/50 p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-violet-400/60 focus:outline-none"
                  />
                ) : (
                  <div className="mt-2 rounded-xl border border-white/[0.08] bg-black/40 p-3">
                    <div className="flex flex-wrap gap-1.5">
                      {hashtags.map((item) => (
                        <span
                          key={item.tag}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                            item.category === "entity"
                              ? "border-violet-400/45 bg-violet-500/15 text-violet-100"
                              : item.verifiedByApify
                                ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-100"
                                : "border-white/10 bg-white/[0.05] text-zinc-200"
                          }`}
                        >
                          <span>{item.tag}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveTag(item.tag)}
                            aria-label={`Remove ${item.tag}`}
                            className="rounded-full p-0.5 opacity-65 transition hover:opacity-100"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>

                    <div className="mt-2.5 flex gap-2">
                      <input
                        type="text"
                        value={customTagInput}
                        onChange={(e) => setCustomTagInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddCustomTag();
                          }
                        }}
                        placeholder="Add custom tag..."
                        className="min-h-[36px] flex-1 rounded-lg border border-white/10 bg-zinc-950 px-3 text-xs text-white placeholder:text-zinc-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomTag}
                        disabled={hashtags.length >= 30}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/12 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Action Confirmation Banner */}
          {actionBanner && (
            <div
              className={`flex items-start gap-2 rounded-xl border p-3.5 text-xs ${
                actionBanner.type === "success"
                  ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-100"
                  : "border-rose-400/35 bg-rose-500/10 text-rose-100"
              }`}
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
              <span>{actionBanner.text}</span>
            </div>
          )}
        </div>

        {/* Footer 1-Tap Actions */}
        <div className="flex flex-col gap-2 border-t border-white/[0.08] bg-black/35 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            disabled={loadingCopy}
            onClick={() => void copyCaptionToClipboard()}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-4 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-white/10"
          >
            {copiedCaption ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-300" />
                Caption Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Caption
              </>
            )}
          </button>

          {supportsNativeShare ? (
            <button
              type="button"
              disabled={loadingCopy || sharing || !clip.download_url}
              onClick={() => void handleNativeMobileShare()}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white shadow-[0_8px_22px_-6px_rgba(124,58,237,0.75)] transition hover:bg-violet-500 disabled:opacity-50 sm:flex-none sm:text-sm"
            >
              {sharing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Preparing video...
                </>
              ) : (
                <>
                  <Share2 className="h-4 w-4" />
                  Share Video to {platformLabel}
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              disabled={loadingCopy || sharing || !clip.download_url}
              onClick={() => void handleDesktopDownloadAndOpen()}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white shadow-[0_8px_22px_-6px_rgba(124,58,237,0.75)] transition hover:bg-violet-500 disabled:opacity-50 sm:flex-none sm:text-sm"
            >
              <Download className="h-4 w-4" />
              Download + Copy &amp; Open {platformLabel}
              <ExternalLink className="h-3.5 w-3.5 opacity-80" />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
