import type { SupabaseClient } from "@supabase/supabase-js";
import { getEnvPricingDefaults } from "@/lib/pricing";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * In-memory sliding-window rate limiter keyed by scope + actor (userId or IP).
 * Keeps zero external dependencies while cleanly protecting job creation,
 * quick-check lookups, and signup endpoints against bursts.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  check(
    key: string,
    limit: number,
    windowMs: number,
    nowMs = Date.now()
  ): RateLimitResult {
    const cutoff = nowMs - windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= limit) {
      const oldest = timestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - nowMs) / 1000)
      );
      this.hits.set(key, timestamps);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    timestamps.push(nowMs);
    this.hits.set(key, timestamps);
    return {
      allowed: true,
      remaining: Math.max(0, limit - timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  reset(key?: string): void {
    if (key) {
      this.hits.delete(key);
    } else {
      this.hits.clear();
    }
  }
}

export const globalRateLimiter = new SlidingWindowRateLimiter();

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export function checkJobCreationRateLimit(userId: string, nowMs?: number): RateLimitResult {
  const limit = Number.parseInt(process.env.RATE_LIMIT_JOBS_PER_HOUR ?? "20", 10) || 20;
  return globalRateLimiter.check(`job_create:${userId}`, limit, 60 * 60 * 1000, nowMs);
}

export function checkQuickCheckRateLimit(actorKey: string, nowMs?: number): RateLimitResult {
  const limit = Number.parseInt(process.env.RATE_LIMIT_QUICK_CHECK_PER_MIN ?? "30", 10) || 30;
  return globalRateLimiter.check(`quick_check:${actorKey}`, limit, 60 * 1000, nowMs);
}

export function checkSignupRateLimit(ip: string, nowMs?: number): RateLimitResult {
  const limit = Number.parseInt(process.env.RATE_LIMIT_SIGNUPS_PER_HOUR ?? "5", 10) || 5;
  return globalRateLimiter.check(`signup:${ip}`, limit, 60 * 60 * 1000, nowMs);
}

export function checkPasswordResetRateLimit(ip: string, nowMs?: number): RateLimitResult {
  const limit =
    Number.parseInt(process.env.RATE_LIMIT_PASSWORD_RESETS_PER_HOUR ?? "10", 10) || 10;
  return globalRateLimiter.check(`pwd_reset:${ip}`, limit, 60 * 60 * 1000, nowMs);
}

/**
 * Checks whether a source video exceeds `MAX_SOURCE_VIDEO_MINUTES` (env, default 360).
 */
export function validateMaxSourceDuration(durationSeconds: number | null | undefined): {
  allowed: boolean;
  maxMinutes: number;
  durationMinutes: number;
  message: string | null;
} {
  const { maxSourceVideoMinutes } = getEnvPricingDefaults();
  if (durationSeconds === null || durationSeconds === undefined || durationSeconds <= 0) {
    return {
      allowed: true,
      maxMinutes: maxSourceVideoMinutes,
      durationMinutes: 0,
      message: null,
    };
  }

  const durationMinutes = Number((durationSeconds / 60).toFixed(2));
  if (durationMinutes > maxSourceVideoMinutes) {
    return {
      allowed: false,
      maxMinutes: maxSourceVideoMinutes,
      durationMinutes,
      message: `Source video is ${durationMinutes.toFixed(1)} minutes, which exceeds the ${maxSourceVideoMinutes}-minute maximum per job.`,
    };
  }

  return {
    allowed: true,
    maxMinutes: maxSourceVideoMinutes,
    durationMinutes,
    message: null,
  };
}

const ACTIVE_JOB_STATUSES = [
  "queued",
  "fetching",
  "transcribing",
  "analyzing",
  "rendering_previews",
  "exporting",
  "rendering",
] as const;

/**
 * Enforces `MAX_CONCURRENT_FREE_JOBS` (env, default 1) for users operating on
 * free credits (no purchased credits).
 */
export async function checkConcurrentFreeJobCap(
  adminSupabase: SupabaseClient,
  userId: string,
  hasPurchasedCredits: boolean,
  excludeJobId?: string
): Promise<{
  allowed: boolean;
  activeJobs: number;
  maxConcurrentFreeJobs: number;
  message: string | null;
}> {
  const { maxConcurrentFreeJobs } = getEnvPricingDefaults();
  if (hasPurchasedCredits) {
    return {
      allowed: true,
      activeJobs: 0,
      maxConcurrentFreeJobs,
      message: null,
    };
  }

  let query = adminSupabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .in("status", [...ACTIVE_JOB_STATUSES]);

  if (excludeJobId) {
    query = query.neq("id", excludeJobId);
  }

  const { count, error } = await query;

  if (error) {
    throw new Error(`Failed to check concurrent jobs: ${error.message}`);
  }

  const activeJobs = count ?? 0;
  if (activeJobs >= maxConcurrentFreeJobs) {
    return {
      allowed: false,
      activeJobs,
      maxConcurrentFreeJobs,
      message: `Free accounts can run up to ${maxConcurrentFreeJobs} active job${maxConcurrentFreeJobs === 1 ? "" : "s"} at a time. Wait for your current job to finish or buy a credit pack for parallel jobs.`,
    };
  }

  return {
    allowed: true,
    activeJobs,
    maxConcurrentFreeJobs,
    message: null,
  };
}

/**
 * Marks at most `maxPreviewsPerJob` highest-scoring clips for low-res watermarked preview rendering.
 */
export function assignPreviewStatuses<T extends { score?: number | null }>(
  clips: readonly T[],
  maxPreviewsPerJob = getEnvPricingDefaults().maxPreviewsPerJob
): Array<T & { preview_status: "queued" | "skipped" }> {
  const cap = Math.max(0, maxPreviewsPerJob);
  return clips.map((clip, index) => ({
    ...clip,
    preview_status: index < cap ? "queued" : "skipped",
  }));
}
