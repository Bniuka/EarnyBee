"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  AlertCircle,
  ArrowRight,
  Clapperboard,
  Clock,
  Coins,
  Film,
  FolderOpen,
  Loader2,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
} from "lucide-react";
import { AnimatedCounter } from "@/components/cinematic/AnimatedCounter";
import { MagneticButton } from "@/components/cinematic/MagneticButton";
import { PageTransition } from "@/components/cinematic/PageTransition";
import { SpotlightCard } from "@/components/cinematic/SpotlightCard";
import {
  formatCredits,
  formatResetDate,
  useStudio,
} from "@/components/studio/StudioContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  MOCK_DASHBOARD_PROJECTS,
  type DashboardProjectItem,
} from "@/lib/mock/studio-data";

function formatClock(sec: number | null): string {
  if (!sec || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function statusBadge(status: string): {
  label: string;
  variant: "emerald" | "amber" | "violet" | "cyan" | "rose" | "glass";
} {
  switch (status) {
    case "done":
      return { label: "Done", variant: "emerald" };
    case "awaiting_selection":
      return { label: "Ready to Export", variant: "cyan" };
    case "exporting":
    case "rendering":
    case "rendering_previews":
      return { label: "Rendering", variant: "violet" };
    case "analyzing":
    case "transcribing":
    case "fetching":
      return { label: "Analyzing", variant: "amber" };
    case "failed":
      return { label: "Failed", variant: "rose" };
    default:
      return { label: status, variant: "glass" };
  }
}

export default function DashboardPage() {
  const { balance, authenticated, openBuyCreditsModal, refreshBalance } = useStudio();
  const [projects, setProjects] = useState<DashboardProjectItem[]>([]);
  const [stats, setStats] = useState({
    totalClipsMade: 38,
    totalMinutesProcessed: 131,
  });
  const [loading, setLoading] = useState(true);
  const [isDemoData, setIsDemoData] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [deleteBanner, setDeleteBanner] = useState<{
    tone: "emerald" | "rose";
    text: string;
  } | null>(null);

  const handleRetryProject = async (project: DashboardProjectItem) => {
    setRetryingId(project.id);
    setDeleteBanner(null);

    try {
      if (isDemoData) {
        setProjects((prev) =>
          prev.map((p) =>
            p.id === project.id && p.latestJob
              ? {
                  ...p,
                  latestJob: {
                    ...p.latestJob,
                    status: "exporting",
                    progress: 10,
                    error_message: null,
                  },
                }
              : p
          )
        );
        setDeleteBanner({
          tone: "emerald",
          text: `Retrying rendering for demo project "${project.title}".`,
        });
        return;
      }

      const res = await fetch(`/api/projects/${project.id}/retry`, {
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
        throw new Error(data.message ?? "Failed to retry rendering.");
      }

      setProjects((prev) =>
        prev.map((p) =>
          p.id === project.id && p.latestJob
            ? {
                ...p,
                latestJob: {
                  ...p.latestJob,
                  status: String(data.status ?? "exporting"),
                  progress: Number(data.progress ?? 10),
                  error_message: null,
                },
              }
            : p
        )
      );
      setDeleteBanner({
        tone: "emerald",
        text: data.message ?? `Retrying rendering for "${project.title}".`,
      });
      void refreshBalance();
    } catch (err) {
      setDeleteBanner({
        tone: "rose",
        text: err instanceof Error ? err.message : "Could not retry rendering.",
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleDeleteProject = async (project: DashboardProjectItem) => {
    setDeletingId(project.id);
    setDeleteBanner(null);

    try {
      if (!isDemoData) {
        const res = await fetch(`/api/projects/${project.id}`, {
          method: "DELETE",
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.message ?? "Failed to delete project.");
        }
        const removedCount = Number(data.storageFilesRemoved ?? 0);
        setDeleteBanner({
          tone: "emerald",
          text:
            removedCount > 0
              ? `Deleted "${project.title}" and freed ${removedCount} storage file${removedCount === 1 ? "" : "s"}.`
              : `Deleted "${project.title}" from your studio database.`,
        });
      } else {
        setDeleteBanner({
          tone: "emerald",
          text: `Removed demo project "${project.title}".`,
        });
      }

      setProjects((prev) => prev.filter((p) => p.id !== project.id));
      setStats((prev) => ({
        totalClipsMade: Math.max(0, prev.totalClipsMade - (project.clipsCount ?? 0)),
        totalMinutesProcessed: Math.max(
          0,
          prev.totalMinutesProcessed - Math.round((project.duration_seconds ?? 0) / 60)
        ),
      }));
      setConfirmDeleteId(null);
    } catch (err) {
      setDeleteBanner({
        tone: "rose",
        text: err instanceof Error ? err.message : "Could not delete project.",
      });
    } finally {
      setDeletingId(null);
    }
  };

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const res = await fetch("/api/projects", { cache: "no-store" });
        if (!active) return;
        if (res.status === 401 || !res.ok) {
          setProjects(MOCK_DASHBOARD_PROJECTS);
          setIsDemoData(true);
          return;
        }
        const data = await res.json();
        setProjects(Array.isArray(data.projects) ? data.projects : []);
        if (data.stats) {
          setStats({
            totalClipsMade: Number(data.stats.totalClipsMade ?? 0),
            totalMinutesProcessed: Number(data.stats.totalMinutesProcessed ?? 0),
          });
        }
        setIsDemoData(false);
      } catch {
        if (!active) return;
        setProjects(MOCK_DASHBOARD_PROJECTS);
        setIsDemoData(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [authenticated]);

  return (
    <PageTransition>
      <div className="space-y-8">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.08] pb-6 sm:flex-row sm:items-end">
          <div>
            <div className="flex items-center gap-2">
              <Badge variant="violet">EarnyBee Studio</Badge>
              {isDemoData && <Badge variant="cyan">Interactive Demo Projects</Badge>}
            </div>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Creator Dashboard
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              Monitor active renders, jump into your timeline showpiece, or spin
              up a new viral batch.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="glass"
              size="md"
              onClick={() => openBuyCreditsModal()}
            >
              <Coins className="h-4 w-4 text-amber-300" />
              Top Up Credits
            </Button>
            <Link href="/viral-montage">
              <Button variant="glass" size="md">
                <Clapperboard className="h-4 w-4 text-pink-300" />
                Viral Montage
              </Button>
            </Link>
            <Link href="/new">
              <MagneticButton>
                <Button variant="gradient" size="md">
                  <Plus className="h-4 w-4" />
                  New Project
                </Button>
              </MagneticButton>
            </Link>
          </div>
        </div>

        {/* Animated Stats Row */}
        <section className="grid gap-5 sm:grid-cols-3">
          <SpotlightCard spotlightColor="rgba(34,211,238,0.22)">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                Available Credits
              </span>
              <Coins className="h-4 w-4 text-cyan-300" />
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <AnimatedCounter
                value={balance.totalCredits}
                decimals={Number.isInteger(balance.totalCredits) ? 0 : 1}
                suffix=" cr"
                className="text-3xl font-bold text-white"
              />
            </div>
            <p className="mt-2 font-mono text-[11px] text-zinc-400">
              <span className="text-cyan-300">
                {formatCredits(balance.freeCredits)} free
              </span>{" "}
              (resets {formatResetDate(balance.freeCreditsResetAt)}) ·{" "}
              <span className="text-amber-300">
                {formatCredits(balance.purchasedCredits)} paid
              </span>
            </p>
          </SpotlightCard>

          <SpotlightCard spotlightColor="rgba(124,58,237,0.24)">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                Clips Made
              </span>
              <Scissors className="h-4 w-4 text-violet-300" />
            </div>
            <div className="mt-3">
              <AnimatedCounter
                value={stats.totalClipsMade}
                className="text-3xl font-bold text-white"
              />
            </div>
            <p className="mt-2 text-xs text-zinc-400">
              9:16 vertical shorts extracted with kinetic captions
            </p>
          </SpotlightCard>

          <SpotlightCard spotlightColor="rgba(236,72,153,0.22)">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                Minutes Processed
              </span>
              <Clock className="h-4 w-4 text-pink-300" />
            </div>
            <div className="mt-3">
              <AnimatedCounter
                value={stats.totalMinutesProcessed}
                suffix=" min"
                className="text-3xl font-bold text-white"
              />
            </div>
            <p className="mt-2 text-xs text-zinc-400">
              Long-form footage scanned by EarnyBee AI
            </p>
          </SpotlightCard>
        </section>

        {/* Projects Grid or Animated Empty State */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold text-white">
              Recent Projects
            </h2>
            <span className="font-mono text-xs text-zinc-500">
              {projects.length} project{projects.length === 1 ? "" : "s"}
            </span>
          </div>

          {deleteBanner && (
            <div
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
                deleteBanner.tone === "rose"
                  ? "border-rose-500/35 bg-rose-500/10 text-rose-200"
                  : "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
              }`}
            >
              <span>{deleteBanner.text}</span>
              <button
                type="button"
                onClick={() => setDeleteBanner(null)}
                className={
                  deleteBanner.tone === "rose"
                    ? "text-rose-300/80 hover:text-white"
                    : "text-emerald-300/80 hover:text-white"
                }
              >
                Dismiss
              </button>
            </div>
          )}

          {loading ? (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-72 w-full rounded-2xl" />
              ))}
            </div>
          ) : projects.length === 0 ? (
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="studio-card relative overflow-hidden rounded-3xl p-12 text-center"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-20 left-1/2 h-48 w-96 -translate-x-1/2 rounded-full bg-violet-500/20 blur-3xl"
              />
              <motion.div
                animate={{ y: [0, -6, 0] }}
                transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}
                className="relative mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-violet-400/40 bg-violet-500/15 text-violet-300 shadow-[0_0_32px_rgba(124,58,237,0.4)]"
              >
                <FolderOpen className="h-7 w-7" />
              </motion.div>
              <h3 className="mt-5 font-display text-2xl font-bold text-white">
                Your film studio is ready
              </h3>
              <p className="mx-auto mt-2 max-w-md text-sm text-zinc-400">
                Paste your first YouTube link or upload a video. Quick checks
                are free, and your first 30 minutes of analysis cost 0 credits.
              </p>
              <div className="mt-6">
                <Link href="/new">
                  <MagneticButton>
                    <Button variant="gradient" size="lg">
                      <Sparkles className="h-4 w-4" />
                      Create Your First Project
                    </Button>
                  </MagneticButton>
                </Link>
              </div>
            </motion.div>
          ) : (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {projects.map((project, idx) => {
                const status = statusBadge(project.latestJob?.status ?? "done");
                const accentGradients = [
                  "from-violet-600/35 via-pink-500/25 to-cyan-500/25",
                  "from-amber-500/30 via-pink-500/20 to-violet-600/30",
                  "from-cyan-500/30 via-indigo-500/25 to-violet-600/30",
                ];
                return (
                  <SpotlightCard
                    key={project.id}
                    className="flex flex-col justify-between p-0"
                  >
                    <div>
                      {/* 16:9 Cinema Thumbnail */}
                      <div className="relative aspect-[16/9] overflow-hidden border-b border-white/[0.08] bg-[#070810]">
                        {project.thumbnail_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={project.thumbnail_url}
                            alt={project.title}
                            className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                          />
                        ) : (
                          <div
                            className={`flex h-full w-full flex-col justify-between bg-gradient-to-br ${accentGradients[idx % accentGradients.length]} p-4`}
                          >
                            <div className="filmstrip-edge opacity-40" />
                            <div className="flex items-center justify-center">
                              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/20 bg-black/50 text-white backdrop-blur-md">
                                <Film className="h-5 w-5 text-violet-200" />
                              </span>
                            </div>
                            <div className="filmstrip-edge opacity-40" />
                          </div>
                        )}

                        <div className="absolute top-3 left-3 flex items-center gap-2">
                          <Badge variant={status.variant}>{status.label}</Badge>
                          {(project.project_mode === "viral_montage" ||
                            project.title.startsWith("[Viral Montage]")) && (
                            <Badge variant="magenta">Viral Montage</Badge>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDeleteId((curr) =>
                              curr === project.id ? null : project.id
                            )
                          }
                          disabled={deletingId === project.id}
                          title="Delete project and clear storage"
                          aria-label={`Delete ${project.title}`}
                          className="absolute top-3 right-3 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-black/70 text-zinc-300 transition hover:border-rose-400/60 hover:bg-rose-500/25 hover:text-rose-200 disabled:opacity-50"
                        >
                          {deletingId === project.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <span className="absolute right-3 bottom-3 rounded-lg bg-black/75 px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-200">
                          {formatClock(project.duration_seconds)}
                        </span>
                      </div>

                      {/* Card Body */}
                      <div className="p-5">
                        <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                          {project.channel_name ?? project.source_type}
                        </p>
                        <h3 className="mt-1 line-clamp-2 font-display text-base font-bold leading-snug text-white">
                          {project.title}
                        </h3>

                        <div className="mt-4 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400">
                          <span className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-zinc-200">
                            {project.clipsCount} clips
                          </span>
                          {project.latestJob && (
                            <span className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1">
                              {project.latestJob.clip_style === "viral_pro"
                                ? "Viral Pro"
                                : project.latestJob.clip_style === "normal"
                                  ? "Normal"
                                  : "Premium"}{" "}
                              · {project.latestJob.resolution}
                            </span>
                          )}
                        </div>

                        {project.latestJob?.status === "failed" && (
                          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                            <span className="line-clamp-2">
                              {project.latestJob.error_message ||
                                "Rendering failed. Click Retry to restart."}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-white/[0.07] px-5 py-3.5">
                      {confirmDeleteId === project.id ? (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-rose-200">
                            Delete project &amp; storage?
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={deletingId === project.id}
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-white/10"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === project.id}
                              onClick={() => void handleDeleteProject(project)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-400/60 bg-rose-500/25 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/40 disabled:opacity-50"
                            >
                              {deletingId === project.id ? (
                                <>
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  Deleting...
                                </>
                              ) : (
                                "Delete"
                              )}
                            </button>
                          </div>
                        </div>
                      ) : project.latestJob?.status === "failed" ? (
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            disabled={retryingId === project.id}
                            onClick={() => void handleRetryProject(project)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-100 transition hover:border-rose-300/70 hover:bg-rose-500/35 disabled:opacity-50"
                          >
                            {retryingId === project.id ? (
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
                          </button>
                          <Link
                            href={`/projects/${project.id}`}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-violet-300 transition hover:text-white"
                          >
                            <span>Open</span>
                            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                          </Link>
                        </div>
                      ) : (
                        <Link
                          href={`/projects/${project.id}`}
                          className="inline-flex w-full items-center justify-between text-xs font-semibold text-violet-300 transition hover:text-white"
                        >
                          <span>Open Project Timeline &amp; Clips</span>
                          <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                        </Link>
                      )}
                    </div>
                  </SpotlightCard>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </PageTransition>
  );
}
