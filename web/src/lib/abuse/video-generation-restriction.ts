/**
 * Per-user temporary video generation restriction due to AI usage limits.
 * Shared between server API routes and client Studio UI.
 */

export const RESTRICTED_VIDEO_GENERATION_EMAILS = new Set<string>([
  "sammusayuru2009dinsitha2009@gmail.com",
]);

/**
 * Users can generate videos again after January 2, 2027 (starting Jan 3, 2027 00:00:00 UTC).
 */
export const VIDEO_GENERATION_RESUME_AFTER_ISO = "2027-01-03T00:00:00Z";

export const VIDEO_GENERATION_RESTRICTION_MESSAGE =
  "Video generation is temporarily paused because we have reached our AI usage limits. You can generate videos again after January 2, 2027.";

export interface VideoGenerationRestriction {
  restricted: boolean;
  message: string;
  resumeAfter: string;
}

export function isVideoGenerationRestricted(
  email: string | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (!RESTRICTED_VIDEO_GENERATION_EMAILS.has(normalized)) return false;
  const resumeAtMs = Date.parse(VIDEO_GENERATION_RESUME_AFTER_ISO);
  return Number.isFinite(resumeAtMs) && nowMs < resumeAtMs;
}

export function getVideoGenerationRestriction(
  email: string | null | undefined,
  nowMs = Date.now()
): VideoGenerationRestriction {
  return {
    restricted: isVideoGenerationRestricted(email, nowMs),
    message: VIDEO_GENERATION_RESTRICTION_MESSAGE,
    resumeAfter: VIDEO_GENERATION_RESUME_AFTER_ISO,
  };
}
