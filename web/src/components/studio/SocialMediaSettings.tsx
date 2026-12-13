"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Hash,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { StudioCheckbox } from "@/components/ui/checkbox";
import type {
  SocialPlatform,
  TikTokPrivacyLevel,
  TikTokPublishMode,
} from "@/lib/social/types";
import { useStudio } from "./StudioContext";

function InstagramGlyph({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
      <circle cx="12" cy="12" r="4.2" />
      <circle cx="17.4" cy="6.6" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function TikTokGlyph({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.298 0 .593.046.88.14V9.4a6.33 6.33 0 0 0-1-.08A6.34 6.34 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1.04-.1Z" />
    </svg>
  );
}

export function SocialMediaSettings() {
  const searchParams = useSearchParams();
  const {
    authenticated,
    socialAccounts,
    socialAvailability,
    recentSocialPosts,
    socialLoading,
    refreshSocialAccounts,
  } = useStudio();

  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Manual token setup state — Instagram (open by default until connected)
  const [showIgManual, setShowIgManual] = useState(true);
  const [igAccountId, setIgAccountId] = useState("");
  const [igUsername, setIgUsername] = useState("");
  const [igToken, setIgToken] = useState("");
  const [igShareToFeed, setIgShareToFeed] = useState(true);
  const [igGraphHost, setIgGraphHost] = useState<
    "graph.facebook.com" | "graph.instagram.com"
  >("graph.facebook.com");
  const [savingIg, setSavingIg] = useState(false);

  // Manual token setup state — TikTok (open by default until connected)
  const [showTtManual, setShowTtManual] = useState(true);
  const [ttUsername, setTtUsername] = useState("");
  const [ttToken, setTtToken] = useState("");
  const [ttRefreshToken, setTtRefreshToken] = useState("");
  const [ttPublishMode, setTtPublishMode] =
    useState<TikTokPublishMode>("direct");
  const [ttPrivacy, setTtPrivacy] =
    useState<TikTokPrivacyLevel>("PUBLIC_TO_EVERYONE");
  const [ttAllowComment, setTtAllowComment] = useState(true);
  const [ttAllowDuet, setTtAllowDuet] = useState(true);
  const [ttAllowStitch, setTtAllowStitch] = useState(true);
  const [savingTt, setSavingTt] = useState(false);

  const [disconnecting, setDisconnecting] = useState<SocialPlatform | null>(
    null
  );

  // Sync URL query feedback after OAuth redirects
  useEffect(() => {
    const connected = searchParams.get("connected");
    const err = searchParams.get("error");
    if (connected === "instagram" || connected === "tiktok") {
      setBanner({
        type: "success",
        text: `${connected === "instagram" ? "Instagram Reels" : "TikTok"} connected! Publish buttons are now active on your generated clips.`,
      });
      void refreshSocialAccounts();
    } else if (err) {
      setBanner({ type: "error", text: err });
    }
  }, [searchParams, refreshSocialAccounts]);

  // Hydrate local settings inputs from loaded account state
  useEffect(() => {
    const ig = socialAccounts.instagram;
    setIgAccountId(ig.accountId ?? "");
    setIgUsername(ig.accountUsername ?? "");
    setIgShareToFeed(ig.settings.share_to_feed ?? true);
    setIgGraphHost(ig.settings.graph_api_host ?? "graph.facebook.com");
    if (ig.connected) setShowIgManual(false);

    const tt = socialAccounts.tiktok;
    setTtUsername(tt.accountUsername ?? "");
    setTtPublishMode(tt.settings.publish_mode ?? "direct");
    setTtPrivacy(tt.settings.privacy_level ?? "PUBLIC_TO_EVERYONE");
    setTtAllowComment(tt.settings.allow_comment ?? true);
    setTtAllowDuet(tt.settings.allow_duet ?? true);
    setTtAllowStitch(tt.settings.allow_stitch ?? true);
    if (tt.connected) setShowTtManual(false);
  }, [socialAccounts]);

  const handleSaveInstagram = async (opts?: { toggleEnabled?: boolean }) => {
    setSavingIg(true);
    setBanner(null);
    try {
      const res = await fetch("/api/social/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "instagram",
          enabled:
            opts?.toggleEnabled !== undefined
              ? opts.toggleEnabled
              : true,
          account_id: igAccountId.trim() || undefined,
          account_username: igUsername.trim() || undefined,
          ...(igToken.trim() ? { access_token: igToken.trim() } : {}),
          settings: {
            share_to_feed: igShareToFeed,
            graph_api_host: igGraphHost,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || "Could not save Instagram settings.");
      }
      setIgToken("");
      setShowIgManual(false);
      setBanner({
        type: "success",
        text: "Instagram settings saved!",
      });
      await refreshSocialAccounts();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save Instagram settings.",
      });
    } finally {
      setSavingIg(false);
    }
  };

  const handleSaveTikTok = async (opts?: { toggleEnabled?: boolean }) => {
    setSavingTt(true);
    setBanner(null);
    try {
      const res = await fetch("/api/social/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "tiktok",
          enabled:
            opts?.toggleEnabled !== undefined
              ? opts.toggleEnabled
              : true,
          account_username: ttUsername.trim() || undefined,
          ...(ttToken.trim() ? { access_token: ttToken.trim() } : {}),
          ...(ttRefreshToken.trim()
            ? { refresh_token: ttRefreshToken.trim() }
            : {}),
          settings: {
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
        throw new Error(data.message || "Could not save TikTok settings.");
      }
      setTtToken("");
      setTtRefreshToken("");
      setShowTtManual(false);
      setBanner({
        type: "success",
        text: "TikTok settings saved!",
      });
      await refreshSocialAccounts();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to save TikTok settings.",
      });
    } finally {
      setSavingTt(false);
    }
  };

  const handleDisconnect = async (platform: SocialPlatform) => {
    setDisconnecting(platform);
    setBanner(null);
    try {
      const res = await fetch(`/api/social/accounts?platform=${platform}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || "Could not disconnect account.");
      }
      setBanner({
        type: "success",
        text: `${platform === "instagram" ? "Instagram" : "TikTok"} disconnected. Publish button is now hidden from generated clips.`,
      });
      await refreshSocialAccounts();
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Disconnect failed.",
      });
    } finally {
      setDisconnecting(null);
    }
  };

  const ig = socialAccounts.instagram;
  const tt = socialAccounts.tiktok;
  const activeCount = (ig.enabled ? 1 : 0) + (tt.enabled ? 1 : 0);

  return (
    <PageTransition>
      <div className="space-y-6 pb-12">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-violet-400/30 bg-violet-500/10 px-3 py-1 text-[11px] font-semibold text-violet-200">
              <Sparkles className="h-3.5 w-3.5" />
              Auto-Publishing &amp; Live Hashtags
            </div>
            <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Social Media
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-zinc-400">
              Connect your Instagram Reels and TikTok accounts here.{" "}
              <strong className="text-zinc-200">
                Publish buttons on generated clips only appear for platforms connected and enabled on this page.
              </strong>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${
                activeCount > 0
                  ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                  : "border-white/15 bg-white/[0.04] text-zinc-400"
              }`}
            >
              {activeCount === 0
                ? "No platforms active"
                : `${activeCount} platform${activeCount === 1 ? "" : "s"} active`}
            </span>
            <button
              type="button"
              disabled={socialLoading}
              onClick={() => void refreshSocialAccounts()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/10 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${socialLoading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </div>

        {/* Unauthenticated gate */}
        {!authenticated && (
          <div className="studio-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border-amber-400/30 p-5">
            <div>
              <h2 className="text-base font-semibold text-white">
                Sign in to connect Instagram or TikTok
              </h2>
              <p className="mt-1 text-xs text-zinc-400">
                Your OAuth tokens are encrypted per account and never shared with other users.
              </p>
            </div>
            <Link
              href="/auth"
              className="rounded-xl bg-gradient-to-r from-violet-500 to-fuchsia-500 px-4 py-2 text-xs font-bold text-white shadow-md"
            >
              Sign in
            </Link>
          </div>
        )}

        {/* Migration warning if SQL hasn't been executed yet */}
        {authenticated && !socialAvailability.migrationReady && (
          <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4 text-xs text-amber-100">
            <div className="flex items-center gap-2 font-semibold text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              Supabase Social Media tables not created yet
            </div>
            <p className="mt-1 text-amber-100/85">
              Run{" "}
              <code className="rounded bg-black/40 px-1.5 py-0.5 text-[11px] text-amber-200">
                supabase/migrations/20261213000004_add_social_media_publishing.sql
              </code>{" "}
              in your Supabase SQL Editor to enable saving Instagram &amp; TikTok connections.
            </p>
          </div>
        )}

        {/* Status Banner */}
        {banner && (
          <div
            className={`flex items-start gap-2.5 rounded-2xl border p-4 text-xs ${
              banner.type === "success"
                ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-100"
                : "border-rose-400/35 bg-rose-500/10 text-rose-100"
            }`}
          >
            {banner.type === "success" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* Platform Connection Cards */}
        <div className="grid gap-6 lg:grid-cols-2">
          {/* ================= INSTAGRAM REELS CARD ================= */}
          <section className="studio-card flex flex-col justify-between rounded-2xl p-6">
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white shadow-lg shadow-pink-500/20">
                    <InstagramGlyph className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">
                      Instagram Reels
                    </h2>
                    <p className="text-xs text-zinc-400">
                      Official Meta Graph API v21 · Business or Creator account
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                    ig.connected
                      ? ig.enabled
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                        : "border-amber-400/40 bg-amber-500/15 text-amber-200"
                      : "border-white/10 bg-white/5 text-zinc-400"
                  }`}
                >
                  {ig.connected
                    ? ig.enabled
                      ? "Active"
                      : "Paused"
                    : "Not connected"}
                </span>
              </div>

              {ig.connected && (
                <div className="mt-4 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-white">
                        {ig.accountUsername || ig.accountName || "Instagram Connected"}
                      </div>
                      {ig.accountId && (
                        <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                          IG User ID: {ig.accountId}
                        </div>
                      )}
                    </div>
                    <StudioCheckbox
                      checked={ig.enabled}
                      onChange={(checked) =>
                        void handleSaveInstagram({ toggleEnabled: checked })
                      }
                      label={
                        <span className="text-xs font-medium text-emerald-200">
                          Show Publish button
                        </span>
                      }
                    />
                  </div>
                </div>
              )}

              {/* Primary OAuth Connect */}
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                {socialAvailability.instagramOAuthConfigured ? (
                  <a
                    href="/api/social/oauth/instagram/start"
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#F58529] via-[#DD2A7B] to-[#8134AF] px-4 py-2.5 text-xs font-bold text-white shadow-md transition hover:brightness-110"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {ig.connected
                      ? "Reconnect with Instagram OAuth"
                      : "Connect Instagram (Official OAuth)"}
                  </a>
                ) : (
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] text-zinc-400">
                    Set <code className="text-zinc-200">META_APP_ID</code> &amp;{" "}
                    <code className="text-zinc-200">META_APP_SECRET</code> for 1-click OAuth, or use Developer Token below.
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowIgManual((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/10"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {showIgManual ? "Hide Token Setup" : "Developer Token Setup"}
                </button>
              </div>

              {/* Manual / Developer Token Setup */}
              {showIgManual && (
                <div className="mt-4 space-y-3 rounded-xl border border-white/10 bg-black/40 p-4 text-xs">
                  <p className="text-[11px] text-zinc-400">
                    Connect immediately with a Meta Graph API Explorer token &amp; Instagram Business Account ID (encrypted with AES-256-GCM on save).
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-300">
                        Instagram Account ID *
                      </label>
                      <input
                        type="text"
                        value={igAccountId}
                        onChange={(e) => setIgAccountId(e.target.value)}
                        placeholder="17841400000000000"
                        className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-3 py-2 text-xs text-white placeholder:text-zinc-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-300">
                        Username (@handle)
                      </label>
                      <input
                        type="text"
                        value={igUsername}
                        onChange={(e) => setIgUsername(e.target.value)}
                        placeholder="@yourbrand"
                        className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-3 py-2 text-xs text-white placeholder:text-zinc-600"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-zinc-200">
                      Access Token {ig.connected ? "(leave blank to keep current)" : "*"}
                    </label>

                    {/* Direct clickable URL bar right above Access Token blank */}
                    <div className="mt-1.5 rounded-xl border border-pink-400/35 bg-pink-500/10 p-3 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-pink-200">
                            Where to get your Instagram Access Token:
                          </div>
                          <a
                            href="https://developers.facebook.com/tools/explorer/"
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 block break-all font-mono text-[11px] font-semibold text-white underline decoration-pink-400 underline-offset-2 hover:text-pink-200"
                          >
                            https://developers.facebook.com/tools/explorer/
                          </a>
                        </div>
                        <a
                          href="https://developers.facebook.com/tools/explorer/"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-gradient-to-r from-[#F58529] via-[#DD2A7B] to-[#8134AF] px-2.5 py-1.5 text-[11px] font-bold text-white shadow-sm transition hover:brightness-110"
                        >
                          Open Token Page
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>

                      <ol className="mt-2 list-decimal space-y-1 border-t border-pink-400/20 pt-2 pl-4 text-[11px] leading-relaxed text-zinc-200">
                        <li>
                          Open the link above (or create a Meta App at{" "}
                          <a
                            href="https://developers.facebook.com/apps/"
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-pink-200 underline hover:text-white"
                          >
                            developers.facebook.com/apps
                          </a>
                          ). Make sure your Instagram is a Business/Creator account linked to a Facebook Page.
                        </li>
                        <li>
                          Add permissions <code className="text-pink-200">instagram_basic</code>,{" "}
                          <code className="text-pink-200">instagram_content_publish</code>, and{" "}
                          <code className="text-pink-200">pages_show_list</code> → click{" "}
                          <strong className="text-white">Generate Access Token</strong> and paste it below.
                        </li>
                        <li>
                          For <strong className="text-white">Instagram Account ID</strong>: run{" "}
                          <code className="text-pink-200">me/accounts?fields=instagram_business_account</code>{" "}
                          and copy <code className="text-pink-200">instagram_business_account.id</code>.
                        </li>
                      </ol>
                    </div>

                    <input
                      type="password"
                      value={igToken}
                      onChange={(e) => setIgToken(e.target.value)}
                      placeholder="Paste Instagram Access Token here (EAAG...)"
                      className="mt-2 w-full rounded-lg border border-white/15 bg-zinc-950 px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300">
                      Meta Graph API Host
                    </label>
                    <select
                      value={igGraphHost}
                      onChange={(e) =>
                        setIgGraphHost(
                          e.target.value as
                            | "graph.facebook.com"
                            | "graph.instagram.com"
                        )
                      }
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-3 py-2 text-xs text-white"
                    >
                      <option value="graph.facebook.com">
                        graph.facebook.com (Facebook Page linked IG Business)
                      </option>
                      <option value="graph.instagram.com">
                        graph.instagram.com (Instagram Login API)
                      </option>
                    </select>
                  </div>
                </div>
              )}

              {/* Instagram Default Publishing Preferences */}
              <div className="mt-5 space-y-2.5 border-t border-white/[0.08] pt-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Default Reels Settings
                </div>
                <StudioCheckbox
                  checked={igShareToFeed}
                  onChange={setIgShareToFeed}
                  label={
                    <span className="text-xs text-zinc-200">
                      Also share Reels to main Instagram profile grid feed
                    </span>
                  }
                />
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-4">
              <button
                type="button"
                disabled={savingIg || (!ig.connected && !igToken.trim())}
                onClick={() => void handleSaveInstagram()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-zinc-950 transition hover:bg-zinc-200 disabled:opacity-40"
              >
                {savingIg && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {ig.connected ? "Save Instagram Settings" : "Connect & Save"}
              </button>

              {ig.connected && (
                <button
                  type="button"
                  disabled={disconnecting === "instagram"}
                  onClick={() => void handleDisconnect("instagram")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              )}
            </div>
          </section>

          {/* ================= TIKTOK CARD ================= */}
          <section className="studio-card flex flex-col justify-between rounded-2xl p-6">
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-cyan-400/35 bg-gradient-to-br from-[#010101] via-[#171722] to-[#0b272c] text-cyan-300 shadow-lg shadow-cyan-500/15">
                    <TikTokGlyph className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">
                      TikTok
                    </h2>
                    <p className="text-xs text-zinc-400">
                      Official TikTok Content Posting API v2 · Direct Post or Draft Inbox
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                    tt.connected
                      ? tt.enabled
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                        : "border-amber-400/40 bg-amber-500/15 text-amber-200"
                      : "border-white/10 bg-white/5 text-zinc-400"
                  }`}
                >
                  {tt.connected
                    ? tt.enabled
                      ? "Active"
                      : "Paused"
                    : "Not connected"}
                </span>
              </div>

              {tt.connected && (
                <div className="mt-4 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-white">
                        {tt.accountUsername || tt.accountName || "TikTok Connected"}
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-400">
                        Mode: {ttPublishMode === "inbox" ? "Draft Inbox" : "Direct Auto-Publish"}
                      </div>
                    </div>
                    <StudioCheckbox
                      checked={tt.enabled}
                      onChange={(checked) =>
                        void handleSaveTikTok({ toggleEnabled: checked })
                      }
                      label={
                        <span className="text-xs font-medium text-emerald-200">
                          Show Publish button
                        </span>
                      }
                    />
                  </div>
                </div>
              )}

              {/* Primary OAuth Connect */}
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                {socialAvailability.tiktokOAuthConfigured ? (
                  <a
                    href="/api/social/oauth/tiktok/start"
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-500 to-fuchsia-500 px-4 py-2.5 text-xs font-bold text-zinc-950 shadow-md transition hover:brightness-110"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    {tt.connected
                      ? "Reconnect with TikTok OAuth"
                      : "Connect TikTok (Official OAuth)"}
                  </a>
                ) : (
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] text-zinc-400">
                    Set <code className="text-zinc-200">TIKTOK_CLIENT_KEY</code> &amp;{" "}
                    <code className="text-zinc-200">TIKTOK_CLIENT_SECRET</code> for 1-click OAuth, or use Developer Token below.
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowTtManual((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/10"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {showTtManual ? "Hide Token Setup" : "Developer Token Setup"}
                </button>
              </div>

              {/* Manual / Developer Token Setup */}
              {showTtManual && (
                <div className="mt-4 space-y-3 rounded-xl border border-white/10 bg-black/40 p-4 text-xs">
                  <p className="text-[11px] text-zinc-400">
                    Connect with a TikTok Developer Sandbox / OAuth v2 Access Token (encrypted with AES-256-GCM on save).
                  </p>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300">
                      TikTok Handle (@username)
                    </label>
                    <input
                      type="text"
                      value={ttUsername}
                      onChange={(e) => setTtUsername(e.target.value)}
                      placeholder="@yourtiktok"
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-3 py-2 text-xs text-white placeholder:text-zinc-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-zinc-200">
                      Access Token {tt.connected ? "(leave blank to keep current)" : "*"}
                    </label>

                    {/* Direct clickable URL bar right above Access Token blank */}
                    <div className="mt-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/10 p-3 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-cyan-200">
                            Where to get your TikTok Access Token:
                          </div>
                          <a
                            href="https://developers.tiktok.com/apps/"
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 block break-all font-mono text-[11px] font-semibold text-white underline decoration-cyan-400 underline-offset-2 hover:text-cyan-200"
                          >
                            https://developers.tiktok.com/apps/
                          </a>
                        </div>
                        <a
                          href="https://developers.tiktok.com/apps/"
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-gradient-to-r from-cyan-400 via-sky-500 to-fuchsia-500 px-2.5 py-1.5 text-[11px] font-bold text-zinc-950 shadow-sm transition hover:brightness-110"
                        >
                          Open Token Page
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>

                      <ol className="mt-2 list-decimal space-y-1 border-t border-cyan-400/20 pt-2 pl-4 text-[11px] leading-relaxed text-zinc-200">
                        <li>
                          Open the link above, select (or create) your app / Sandbox, and add{" "}
                          <strong className="text-white">Login Kit</strong> +{" "}
                          <strong className="text-white">Content Posting API</strong>.
                        </li>
                        <li>
                          Authorize your TikTok account with scopes{" "}
                          <code className="text-cyan-200">user.info.basic</code>,{" "}
                          <code className="text-cyan-200">video.upload</code>, and{" "}
                          <code className="text-cyan-200">video.publish</code> (
                          <a
                            href="https://developers.tiktok.com/doc/oauth-user-access-token-management/"
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-cyan-200 underline hover:text-white"
                          >
                            Token Management Docs
                          </a>
                          ).
                        </li>
                        <li>
                          Copy the returned <code className="text-cyan-200">access_token</code> (starts with{" "}
                          <code className="text-cyan-200">act.</code>) and paste it below.
                        </li>
                      </ol>
                    </div>

                    <input
                      type="password"
                      value={ttToken}
                      onChange={(e) => setTtToken(e.target.value)}
                      placeholder="Paste TikTok Access Token here (act.xxxx...)"
                      className="mt-2 w-full rounded-lg border border-white/15 bg-zinc-950 px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300">
                      Refresh Token (optional — enables automatic token renewal)
                    </label>
                    <input
                      type="password"
                      value={ttRefreshToken}
                      onChange={(e) => setTtRefreshToken(e.target.value)}
                      placeholder="rft.xxxx..."
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-600"
                    />
                  </div>
                </div>
              )}

              {/* TikTok Default Publishing Preferences */}
              <div className="mt-5 space-y-3 border-t border-white/[0.08] pt-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Default TikTok Settings
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] text-zinc-400">
                      Publish Mode
                    </label>
                    <select
                      value={ttPublishMode}
                      onChange={(e) =>
                        setTtPublishMode(e.target.value as TikTokPublishMode)
                      }
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-2.5 py-2 text-xs text-white"
                    >
                      <option value="direct">Direct Auto-Publish</option>
                      <option value="inbox">Send to TikTok Inbox Draft</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400">
                      Default Privacy
                    </label>
                    <select
                      value={ttPrivacy}
                      onChange={(e) =>
                        setTtPrivacy(e.target.value as TikTokPrivacyLevel)
                      }
                      className="mt-1 w-full rounded-lg border border-white/12 bg-zinc-950 px-2.5 py-2 text-xs text-white"
                    >
                      <option value="PUBLIC_TO_EVERYONE">Public (Everyone)</option>
                      <option value="MUTUAL_FOLLOW_FRIENDS">Friends Only</option>
                      <option value="FOLLOWER_OF_CREATOR">Followers</option>
                      <option value="SELF_ONLY">Private (Only Me / Sandbox)</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-4 pt-1">
                  <StudioCheckbox
                    checked={ttAllowComment}
                    onChange={setTtAllowComment}
                    label={<span className="text-xs text-zinc-300">Allow Comments</span>}
                  />
                  <StudioCheckbox
                    checked={ttAllowDuet}
                    onChange={setTtAllowDuet}
                    label={<span className="text-xs text-zinc-300">Allow Duet</span>}
                  />
                  <StudioCheckbox
                    checked={ttAllowStitch}
                    onChange={setTtAllowStitch}
                    label={<span className="text-xs text-zinc-300">Allow Stitch</span>}
                  />
                </div>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-4">
              <button
                type="button"
                disabled={savingTt || (!tt.connected && !ttToken.trim())}
                onClick={() => void handleSaveTikTok()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-zinc-950 transition hover:bg-zinc-200 disabled:opacity-40"
              >
                {savingTt && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {tt.connected ? "Save TikTok Settings" : "Connect & Save"}
              </button>

              {tt.connected && (
                <button
                  type="button"
                  disabled={disconnecting === "tiktok"}
                  onClick={() => void handleDisconnect("tiktok")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              )}
            </div>
          </section>
        </div>

        {/* AI + Apify Real Hashtag Engine Overview */}
        <section className="studio-card rounded-2xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/20 text-violet-300">
                <Hash className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">
                  AI Title + 25 Real Hashtags Engine (YouTube Entity Detection + Apify)
                </h3>
                <p className="text-xs text-zinc-400">
                  Automatically detects people, celebrities, podcast hosts/guests, and company names from YouTube videos (e.g.{" "}
                  <span className="text-cyan-300">#speed</span>{" "}
                  <span className="text-cyan-300">#ishowspeedpodcast</span>) and blends them with live Apify hashtag research.
                </p>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                socialAvailability.apifyConfigured
                  ? "border-cyan-400/35 bg-cyan-500/15 text-cyan-200"
                  : "border-white/10 bg-white/5 text-zinc-400"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {socialAvailability.apifyConfigured
                ? "Apify Live Hashtags + Spend Guard Active"
                : "Gemini Mode (add APIFY_API_TOKEN for live Apify trends)"}
            </span>
          </div>

          <div className="mt-4 grid gap-3 text-[11px] text-zinc-400 sm:grid-cols-3">
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
              <div className="font-semibold text-zinc-200">
                Instagram Hashtag Analytics
              </div>
              <code className="mt-1 block truncate text-violet-300">
                apify/instagram-hashtag-analytics-scraper
              </code>
              <p className="mt-1">Real post counts &amp; co-occurring Reels hashtags (24h cache).</p>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
              <div className="font-semibold text-zinc-200">
                TikTok Live Trends
              </div>
              <code className="mt-1 block truncate text-cyan-300">
                clockworks/tiktok-trends-scraper
              </code>
              <p className="mt-1">Daily trending TikTok hashtags with live discovery volume.</p>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
              <div className="font-semibold text-zinc-200">
                TikTok Niche Co-Tags
              </div>
              <code className="mt-1 block truncate text-fuchsia-300">
                clockworks/tiktok-scraper
              </code>
              <p className="mt-1">Extracts real working tags from top-performing niche videos.</p>
            </div>
          </div>
        </section>

        {/* Recent Published Posts */}
        {recentSocialPosts.length > 0 && (
          <section className="studio-card rounded-2xl p-5">
            <h3 className="text-sm font-bold text-white">
              Recent Published Posts
            </h3>
            <div className="mt-3 divide-y divide-white/[0.07]">
              {recentSocialPosts.map((post) => (
                <div
                  key={post.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          post.platform === "instagram"
                            ? "bg-pink-500/20 text-pink-200"
                            : "bg-cyan-500/20 text-cyan-200"
                        }`}
                      >
                        {post.platform}
                      </span>
                      <span className="truncate font-semibold text-white">
                        {post.title}
                      </span>
                      <span className="text-[11px] text-zinc-500">
                        · {post.hashtags?.length ?? 0} hashtags
                      </span>
                    </div>
                    {post.error_message && (
                      <p className="mt-1 text-[11px] text-rose-300">
                        {post.error_message}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold capitalize ${
                        post.status === "published"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : post.status === "failed"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-amber-500/15 text-amber-200"
                      }`}
                    >
                      {post.status}
                    </span>
                    {post.external_post_url && (
                      <a
                        href={post.external_post_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-300 hover:text-violet-200"
                      >
                        View
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </PageTransition>
  );
}
