import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assignPreviewStatuses,
  checkConcurrentFreeJobCap,
  checkJobCreationRateLimit,
  checkSignupRateLimit,
  globalRateLimiter,
  validateMaxSourceDuration,
} from "../protection";

function makeMockJobsClient(activeCount: number): SupabaseClient {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    neq: () => chain,
    then: (resolve: (val: { count: number; error: null }) => void) =>
      resolve({ count: activeCount, error: null }),
  };
  return {
    from: () => chain,
  } as unknown as SupabaseClient;
}

describe("Abuse protection — signup & job creation rate limits", () => {
  beforeEach(() => {
    globalRateLimiter.reset();
  });

  it("rate-limits signups per IP and recovers after the hourly window", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) {
      assert.equal(checkSignupRateLimit("203.0.113.10", t0 + i * 1000).allowed, true);
    }
    const blocked = checkSignupRateLimit("203.0.113.10", t0 + 10_000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Different IP is unaffected
    assert.equal(checkSignupRateLimit("203.0.113.99", t0 + 10_000).allowed, true);

    // After 1 hour, original IP is allowed again
    assert.equal(
      checkSignupRateLimit("203.0.113.10", t0 + 60 * 60 * 1000 + 1).allowed,
      true
    );
  });

  it("rate-limits job creation per user", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < 20; i++) {
      assert.equal(checkJobCreationRateLimit("user-1", t0 + i * 500).allowed, true);
    }
    const blocked = checkJobCreationRateLimit("user-1", t0 + 20_000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
  });
});

describe("Abuse protection — concurrent free jobs, max source length & preview cap", () => {
  it("caps concurrent active jobs for free users while allowing parallel jobs for paid users", async () => {
    const oneActive = makeMockJobsClient(1);
    const zeroActive = makeMockJobsClient(0);

    const freeAllowed = await checkConcurrentFreeJobCap(zeroActive, "u-free", false);
    assert.equal(freeAllowed.allowed, true);

    const freeBlocked = await checkConcurrentFreeJobCap(oneActive, "u-free", false);
    assert.equal(freeBlocked.allowed, false);
    assert.equal(freeBlocked.activeJobs, 1);

    const paidAllowed = await checkConcurrentFreeJobCap(oneActive, "u-paid", true);
    assert.equal(paidAllowed.allowed, true);
  });

  it("allows source videos of any duration without enforcing a 360-minute cap", () => {
    const prev = process.env.MAX_SOURCE_VIDEO_MINUTES;
    try {
      process.env.MAX_SOURCE_VIDEO_MINUTES = "90";
      assert.equal(validateMaxSourceDuration(90 * 60).allowed, true);
      const longVideo = validateMaxSourceDuration(600 * 60);
      assert.equal(longVideo.allowed, true);
      assert.equal(longVideo.maxMinutes, null);
      assert.equal(longVideo.durationMinutes, 600);
      assert.equal(longVideo.message, null);
    } finally {
      if (prev === undefined) delete process.env.MAX_SOURCE_VIDEO_MINUTES;
      else process.env.MAX_SOURCE_VIDEO_MINUTES = prev;
    }
  });

  it("caps previews strictly to MAX_PREVIEWS_PER_JOB", () => {
    const prev = process.env.MAX_PREVIEWS_PER_JOB;
    try {
      process.env.MAX_PREVIEWS_PER_JOB = "3";
      const clips = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, score: 90 - i }));
      const result = assignPreviewStatuses(clips);
      assert.equal(result.filter((c) => c.preview_status === "queued").length, 3);
      assert.equal(result.filter((c) => c.preview_status === "skipped").length, 7);
    } finally {
      if (prev === undefined) delete process.env.MAX_PREVIEWS_PER_JOB;
      else process.env.MAX_PREVIEWS_PER_JOB = prev;
    }
  });
});
