"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Hash,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { StudioCheckbox } from "@/components/ui/checkbox";
import type {
  GeneratedHashtagItem,
  SocialPlatform,
  TikTokPrivacyLevel,
  TikTokPublishMode,
} from "@/lib/social/types";
import type { StudioClip } from "./ClipCard";
import { useStudio } from "./StudioContext";

interface SocialPublishModalProps {
  open: boolean;
  clip: StudioClip | null;
  platform: SocialPlatform;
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

export function SocialPublishModal({
  open,
  clip,
  platform,
  onClose,
}: SocialPublishModalProps) {
  const { socialAccounts, refreshSocialAccounts } = useStudio();
  const account = socialAccounts[platform];

  const [loadingCopy, setLoadingCopy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [hashtags, setHashtags] = useState<GeneratedHashtagItem[]>([]);
  const [detectedEntities, setDetectedEntities] = useState<string[]>([]);
  const [apifyActorsUsed, setApifyActorsUsed] = useState<string[]>([]);
  const [sourceChannelName, setSourceChannelName] = useState<string | null>(
    null
  );

  // Hashtag editing helpers
  const [customTagInput, setCustomTagInput] = useState("");
  const [rawHashtagMode, setRawHashtagMode] = useState(false);
  const [rawHashtagText, setRawHashtagText] = useState("");

  // Per-post platform settings (seeded from Social Media page defaults)
  const [shareToFeed, setShareToFeed] = useState(true);
  const [ttPublishMode, setTtPublishMode] =
    useState<TikTokPublishMode>("direct");
  const [ttPrivacy, setTtPrivacy] =
    useState<TikTokPrivacyLevel>("PUBLIC_TO_EVERYONE");
  const [ttAllowComment, setTtAllowComment] = useState(true);
  const [ttAllowDuet, setTtAllowDuet] = useState(true);
  const [ttAllowStitch, setTtAllowStitch] = useState(true);

  // Publish execution state
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<{
    status: "published" | "processing" | "failed";
    message: string;
    externalPostUrl?: string | null;
  } | null>(null);

  const loadAiCopy = useCallback(async () => {
    if (!clip) return;
    setLoadingCopy(true);
    setCopyError(null);
    setPublishResult(null);
    try {
      const res = await fetch(`/api/clips/${clip.id}/social-copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || "Could not generate AI title & hashtags.");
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
  }, [clip, platform]);

  useEffect(() => {
    if (!open || !clip) return;
    setShareToFeed(account.settings.share_to_feed ?? true);
    setTtPublishMode(account.settings.publish_mode ?? "direct");
    setTtPrivacy(account.settings.privacy_level ?? "PUBLIC_TO_EVERYONE");
    setTtAllowComment(account.settings.allow_comment ?? true);
    setTtAllowDuet(account.settings.allow_duet ?? true);
    setTtAllowStitch(account.settings.allow_stitch ?? true);
    setRawHashtagMode(false);
    setPublishResult(null);
    void loadAiCopy();
  }, [open, clip, account.settings, loadAiCopy]);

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
      // Sync edited raw text back to chip items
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

  const handlePublish = async () => {
    if (!title.trim()) {
      setPublishResult({
        status: "failed",
        message: "Please enter a title before publishing.",
      });
      return;
    }
    setPublishing(true);
    setPublishResult(null);
    try {
      const res = await fetch(`/api/clips/${clip.id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform,
          title: title.trim(),
          hashtags: activeTagsList.slice(0, 30),
          settings:
            platform === "instagram"
              ? { share_to_feed: shareToFeed }
              : {
                  publish_mode: ttPublishMode,
                  privacy_level: ttPrivacy,
                  allow_comment: ttAllowComment,
                  allow_duet: ttAllowDuet,
                  allow_stitch: ttAllowStitch,
                },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPublishResult({
          status: "failed",
          message: data.message || "Publishing failed.",
        });
      } else {
        setPublishResult({
          status: data.status ?? "published",
          message: data.message || "Published successfully!",
          externalPostUrl: data.externalPostUrl ?? null,
        });
        void refreshSocialAccounts();
      }
    } catch (err) {
      setPublishResult({
        status: "failed",
        message:
          err instanceof Error ? err.message : "Network error while publishing.",
      });
    } finally {
      setPublishing(false);
    }
  };

  const isIg = platform === "instagram";
  const finalPreviewCharCount =
    title.trim().length +
    (activeTagsList.length > 0 ? 2 + activeTagsList.join(" ").length : 0);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#0b0d17] text-zinc-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <span
              className={`rounded-xl px-2.5 py-1 text-xs font-bold uppercase tracking-wide ${
                isIg
                  ? "bg-gradient-to-r from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white"
                  : "bg-gradient-to-r from-cyan-400 to-fuchsia-500 text-zinc-950"
              }`}
            >
              {isIg ? "Instagram Reels" : "TikTok"}
            </span>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Publish to {isIg ? "Instagram" : "TikTok"}
              </h2>
              <p className="text-[11px] text-zinc-400">
                Account:{" "}
                <span className="font-semibold text-zinc-200">
                  {account.accountUsername || account.accountName || "Connected"}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close publish modal"
            className="rounded-xl border border-white/10 bg-white/5 p-2 text-zinc-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Detected Entities / People / Brands from YouTube */}
          {(detectedEntities.length > 0 || sourceChannelName) && (
            <div className="rounded-2xl border border-cyan-400/25 bg-cyan-500/[0.06] p-3.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-cyan-200">
                <UserCheck className="h-3.5 w-3.5" />
                Detected people, channels &amp; brands from source video:
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {Array.from(
                  new Set(
                    [sourceChannelName, ...detectedEntities].filter(
                      (x): x is string => Boolean(x)
                    )
                  )
                ).map((ent) => (
                  <span
                    key={ent}
                    className="rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-medium text-cyan-100"
                  >
                    {ent}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* AI Title / Caption */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                <Sparkles className="h-3.5 w-3.5 text-violet-300" />
                AI-Generated Title (Editable)
              </label>
              <button
                type="button"
                disabled={loadingCopy || publishing}
                onClick={() => void loadAiCopy()}
                className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingCopy ? "animate-spin" : ""}`}
                />
                Regenerate
              </button>
            </div>

            {loadingCopy ? (
              <div className="mt-2 flex items-center gap-2.5 rounded-xl border border-violet-400/25 bg-violet-500/10 p-4 text-xs text-violet-100">
                <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
                Analyzing clip transcript, YouTube creator/guest entities &amp; Apify real hashtags...
              </div>
            ) : (
              <textarea
                rows={3}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Write or edit your post title..."
                className="mt-2 w-full rounded-xl border border-white/15 bg-black/50 p-3 text-sm text-white placeholder:text-zinc-500 focus:border-violet-400/60 focus:outline-none"
              />
            )}

            {copyError && (
              <p className="mt-1.5 text-[11px] text-amber-300">{copyError}</p>
            )}
          </div>

          {/* 25 Real Hashtags Section */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  <Hash className="h-3.5 w-3.5 text-cyan-300" />
                  25 Real Working Hashtags
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                    activeTagsList.length > 30
                      ? "bg-rose-500/20 text-rose-200"
                      : "bg-white/10 text-zinc-200"
                  }`}
                >
                  {activeTagsList.length} selected
                </span>
                {apifyActorsUsed.length > 0 && (
                  <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                    Apify Live Verified
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={handleToggleRawMode}
                className="text-[11px] font-semibold text-violet-300 hover:text-violet-200"
              >
                {rawHashtagMode ? "Switch to Tag Chips" : "Edit All as Text"}
              </button>
            </div>

            {!loadingCopy && (
              <>
                {rawHashtagMode ? (
                  <textarea
                    rows={4}
                    value={rawHashtagText}
                    onChange={(e) => setRawHashtagText(e.target.value)}
                    placeholder="#speed #ishowspeedpodcast #viral ..."
                    className="mt-2 w-full rounded-xl border border-white/15 bg-black/50 p-3 font-mono text-xs leading-relaxed text-cyan-100 focus:border-cyan-400/60 focus:outline-none"
                  />
                ) : (
                  <div className="mt-2 rounded-2xl border border-white/10 bg-black/40 p-3">
                    <div className="flex flex-wrap gap-1.5">
                      {hashtags.map((item) => {
                        const chipTone =
                          item.category === "entity"
                            ? "border-cyan-400/45 bg-cyan-500/15 text-cyan-100"
                            : item.verifiedByApify
                              ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-100"
                              : item.category === "trending"
                                ? "border-fuchsia-400/35 bg-fuchsia-500/15 text-fuchsia-100"
                                : "border-white/12 bg-white/[0.06] text-zinc-200";
                        return (
                          <span
                            key={item.tag}
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium ${chipTone}`}
                          >
                            <span>{item.tag}</span>
                            {item.volumeLabel && (
                              <span className="text-[9px] opacity-75">
                                ({item.volumeLabel})
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveTag(item.tag)}
                              aria-label={`Remove ${item.tag}`}
                              className="ml-0.5 rounded-full p-0.5 opacity-70 transition hover:bg-black/30 hover:opacity-100"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </span>
                        );
                      })}
                    </div>

                    {/* Add custom hashtag */}
                    <div className="mt-3 flex gap-2">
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
                        placeholder="Add custom hashtag (e.g. #ishowspeed)..."
                        className="flex-1 rounded-lg border border-white/12 bg-zinc-950 px-3 py-1.5 text-xs text-white placeholder:text-zinc-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomTag}
                        disabled={hashtags.length >= 30}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500">
                  <span>
                    Cyan = YouTube person/brand · Green = Apify live verified · Max 30 tags
                  </span>
                  <span className="tabular-nums">
                    Total caption: {finalPreviewCharCount} / 2,200 chars
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Platform-Specific Publish Options */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 text-xs">
            {isIg ? (
              <StudioCheckbox
                checked={shareToFeed}
                onChange={setShareToFeed}
                label={
                  <span className="text-xs text-zinc-200">
                    Share Reel to main Instagram profile grid feed
                  </span>
                }
              />
            ) : (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] text-zinc-400">
                      TikTok Delivery
                    </label>
                    <select
                      value={ttPublishMode}
                      onChange={(e) =>
                        setTtPublishMode(e.target.value as TikTokPublishMode)
                      }
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="direct">Direct Auto-Publish</option>
                      <option value="inbox">Send to TikTok Inbox Draft</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400">
                      Privacy
                    </label>
                    <select
                      value={ttPrivacy}
                      onChange={(e) =>
                        setTtPrivacy(e.target.value as TikTokPrivacyLevel)
                      }
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="PUBLIC_TO_EVERYONE">Public (Everyone)</option>
                      <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
                      <option value="FOLLOWER_OF_CREATOR">Followers</option>
                      <option value="SELF_ONLY">Private (Only Me / Sandbox)</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-4">
                  <StudioCheckbox
                    checked={ttAllowComment}
                    onChange={setTtAllowComment}
                    label={<span className="text-xs text-zinc-300">Comments</span>}
                  />
                  <StudioCheckbox
                    checked={ttAllowDuet}
                    onChange={setTtAllowDuet}
                    label={<span className="text-xs text-zinc-300">Duet</span>}
                  />
                  <StudioCheckbox
                    checked={ttAllowStitch}
                    onChange={setTtAllowStitch}
                    label={<span className="text-xs text-zinc-300">Stitch</span>}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Live Publish Result */}
          {publishResult && (
            <div
              className={`flex items-start gap-2.5 rounded-2xl border p-4 text-xs ${
                publishResult.status === "failed"
                  ? "border-rose-400/40 bg-rose-500/10 text-rose-100"
                  : "border-emerald-400/40 bg-emerald-500/10 text-emerald-100"
              }`}
            >
              {publishResult.status === "failed" ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
              )}
              <div className="space-y-1">
                <p className="font-semibold">{publishResult.message}</p>
                {publishResult.externalPostUrl && (
                  <a
                    href={publishResult.externalPostUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-emerald-300 underline hover:text-emerald-200"
                  >
                    Open published post
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-black/30 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/12 bg-white/5 px-4 py-2 text-xs font-semibold text-zinc-300 transition hover:bg-white/10"
          >
            Close
          </button>

          <button
            type="button"
            disabled={loadingCopy || publishing || !title.trim()}
            onClick={() => void handlePublish()}
            className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold shadow-lg transition hover:brightness-110 disabled:opacity-45 ${
              isIg
                ? "bg-gradient-to-r from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white"
                : "bg-gradient-to-r from-cyan-400 via-sky-500 to-fuchsia-500 text-zinc-950"
            }`}
          >
            {publishing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Publishing automatically...
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                {isIg ? "Publish to Instagram" : "Publish to TikTok"}
              </>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
