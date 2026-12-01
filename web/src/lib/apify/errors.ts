export type YouTubeAccessErrorCode =
  | "VIDEO_PRIVATE"
  | "VIDEO_AGE_RESTRICTED"
  | "VIDEO_REGION_BLOCKED"
  | "VIDEO_UNAVAILABLE"
  | "VIDEO_LIVE_STREAM";

export class YouTubeAccessError extends Error {
  public readonly code: YouTubeAccessErrorCode;
  public readonly userMessage: string;
  public readonly statusCode = 422;

  constructor(code: YouTubeAccessErrorCode, userMessage: string, detail?: string) {
    super(detail ? `${userMessage} (${detail})` : userMessage);
    this.name = "YouTubeAccessError";
    this.code = code;
    this.userMessage = userMessage;
  }
}

export class ApifyBudgetExceededError extends Error {
  public readonly code = "APIFY_BUDGET_EXCEEDED";
  public readonly userMessage: string;
  public readonly statusCode = 429;
  public readonly currentUsageUsd: number;
  public readonly monthlyBudgetUsd: number;

  constructor(currentUsageUsd: number, monthlyBudgetUsd: number) {
    const msg =
      "Video ingestion is temporarily paused because the monthly processing budget has been reached. Please try again later or upload your video directly.";
    super(
      `Apify monthly spend guard triggered: current $${currentUsageUsd.toFixed(4)} >= budget $${monthlyBudgetUsd.toFixed(2)}`
    );
    this.name = "ApifyBudgetExceededError";
    this.userMessage = msg;
    this.currentUsageUsd = currentUsageUsd;
    this.monthlyBudgetUsd = monthlyBudgetUsd;
  }
}

export class ApifyActorError extends Error {
  public readonly code = "APIFY_ACTOR_ERROR";
  public readonly statusCode = 502;
  public readonly actorId: string;

  constructor(actorId: string, message: string) {
    super(`[${actorId}] ${message}`);
    this.name = "ApifyActorError";
    this.actorId = actorId;
  }
}

/**
 * Classifies raw error messages / error types returned by Apify YouTube actors
 * into clear, user-facing YouTubeAccessError instances where applicable.
 */
export function classifyYoutubeAccessError(
  rawErrorType?: string | null,
  rawErrorMessage?: string | null,
  geoRestrict?: unknown
): YouTubeAccessError | null {
  const combined = `${rawErrorType ?? ""} ${rawErrorMessage ?? ""}`.toLowerCase();

  if (
    combined.includes("private") ||
    combined.includes("login_required") ||
    combined.includes("sign in if you've been granted access")
  ) {
    return new YouTubeAccessError(
      "VIDEO_PRIVATE",
      "This YouTube video is private. Please set it to Public or Unlisted, or upload the video file directly.",
      rawErrorMessage ?? undefined
    );
  }

  if (
    combined.includes("age") &&
    (combined.includes("restrict") ||
      combined.includes("confirm your age") ||
      combined.includes("inappropriate") ||
      combined.includes("sign in to confirm"))
  ) {
    return new YouTubeAccessError(
      "VIDEO_AGE_RESTRICTED",
      "This YouTube video is age-restricted and cannot be fetched automatically. If you own the rights, please upload the video file directly.",
      rawErrorMessage ?? undefined
    );
  }

  if (
    combined.includes("region") ||
    combined.includes("country") ||
    combined.includes("geo") ||
    combined.includes("not available in your") ||
    (Array.isArray(geoRestrict) && geoRestrict.length > 0 && combined.includes("blocked"))
  ) {
    return new YouTubeAccessError(
      "VIDEO_REGION_BLOCKED",
      "This YouTube video is region-blocked and cannot be accessed from our servers. If you own the rights, please upload the video file directly.",
      rawErrorMessage ?? undefined
    );
  }

  if (
    combined.includes("live stream") ||
    combined.includes("upcoming") ||
    combined.includes("premiere")
  ) {
    return new YouTubeAccessError(
      "VIDEO_LIVE_STREAM",
      "Active live streams and upcoming premieres cannot be processed until the broadcast finishes.",
      rawErrorMessage ?? undefined
    );
  }

  if (
    combined.includes("videounavailable") ||
    combined.includes("video unavailable") ||
    combined.includes("no longer available") ||
    combined.includes("removed") ||
    combined.includes("deleted") ||
    combined.includes("does not exist") ||
    combined.includes("invalid video") ||
    combined.includes("not found")
  ) {
    // Distinguish "transcript not found" from "video not found"
    if (
      combined.includes("transcript") ||
      combined.includes("caption") ||
      combined.includes("subtitle")
    ) {
      return null;
    }
    return new YouTubeAccessError(
      "VIDEO_UNAVAILABLE",
      "This YouTube video is unavailable, deleted, or could not be found. Please check the URL and try again.",
      rawErrorMessage ?? undefined
    );
  }

  return null;
}
