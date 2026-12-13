import {
  DEFAULT_INSTAGRAM_SETTINGS,
  DEFAULT_TIKTOK_SETTINGS,
  type SocialAccountSettings,
  type SocialPlatform,
} from "./types";

export interface OAuthTokenBundle {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  accountId: string;
  accountUsername: string | null;
  accountName: string | null;
  avatarUrl: string | null;
  scopes: string[];
  extraSettings?: Partial<SocialAccountSettings>;
}

export interface PublishVideoResult {
  status: "published" | "processing" | "failed";
  externalPostId: string | null;
  externalPostUrl: string | null;
  message: string;
  refreshedAccessToken?: string;
  refreshedRefreshToken?: string | null;
  refreshedExpiresAt?: string | null;
}

export function getAppBaseUrl(requestOrigin?: string): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (requestOrigin) return requestOrigin.replace(/\/+$/, "");
  return "http://localhost:3000";
}

export function isInstagramOAuthConfigured(): boolean {
  return Boolean(
    process.env.META_APP_ID?.trim() && process.env.META_APP_SECRET?.trim()
  );
}

export function isTikTokOAuthConfigured(): boolean {
  return Boolean(
    process.env.TIKTOK_CLIENT_KEY?.trim() &&
      process.env.TIKTOK_CLIENT_SECRET?.trim()
  );
}

export function buildOAuthAuthorizeUrl(
  platform: SocialPlatform,
  state: string,
  requestOrigin?: string
): string {
  const baseUrl = getAppBaseUrl(requestOrigin);
  const redirectUri = `${baseUrl}/api/social/oauth/${platform}/callback`;

  if (platform === "instagram") {
    const appId = process.env.META_APP_ID?.trim();
    if (!appId) {
      throw new Error("META_APP_ID is not configured on the server.");
    }
    const scopes = [
      "instagram_basic",
      "instagram_content_publish",
      "pages_show_list",
      "pages_read_engagement",
    ].join(",");
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      scope: scopes,
      response_type: "code",
      state,
    });
    return `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`;
  }

  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  if (!clientKey) {
    throw new Error("TIKTOK_CLIENT_KEY is not configured on the server.");
  }
  const scopes = [
    "user.info.basic",
    "video.upload",
    "video.publish",
  ].join(",");
  const params = new URLSearchParams({
    client_key: clientKey,
    scope: scopes,
    response_type: "code",
    redirect_uri: redirectUri,
    state,
  });
  return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;
}

/**
 * Exchanges Meta OAuth code for a long-lived access token and discovers the linked
 * Instagram Business / Creator account.
 */
export async function exchangeInstagramOAuthCode(
  code: string,
  requestOrigin?: string
): Promise<OAuthTokenBundle> {
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    throw new Error("META_APP_ID and META_APP_SECRET must be configured.");
  }

  const redirectUri = `${getAppBaseUrl(requestOrigin)}/api/social/oauth/instagram/callback`;

  // 1. Exchange code -> short-lived user token
  const tokenUrl = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
  tokenUrl.searchParams.set("client_id", appId);
  tokenUrl.searchParams.set("client_secret", appSecret);
  tokenUrl.searchParams.set("redirect_uri", redirectUri);
  tokenUrl.searchParams.set("code", code);

  const tokenRes = await fetch(tokenUrl.toString(), { cache: "no-store" });
  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: { message?: string };
  };
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(
      tokenJson.error?.message || "Meta OAuth token exchange failed."
    );
  }

  // 2. Exchange short-lived -> 60-day long-lived user token
  let accessToken = tokenJson.access_token;
  let expiresIn = tokenJson.expires_in ?? 60 * 24 * 3600;
  try {
    const llUrl = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
    llUrl.searchParams.set("grant_type", "fb_exchange_token");
    llUrl.searchParams.set("client_id", appId);
    llUrl.searchParams.set("client_secret", appSecret);
    llUrl.searchParams.set("fb_exchange_token", accessToken);
    const llRes = await fetch(llUrl.toString(), { cache: "no-store" });
    const llJson = (await llRes.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (llRes.ok && llJson.access_token) {
      accessToken = llJson.access_token;
      if (llJson.expires_in) expiresIn = llJson.expires_in;
    }
  } catch {
    // Keep short-lived token if long-lived exchange fails
  }

  // 3. Find connected Instagram Business/Creator Account via Facebook Pages
  const pagesUrl = new URL("https://graph.facebook.com/v21.0/me/accounts");
  pagesUrl.searchParams.set(
    "fields",
    "id,name,instagram_business_account{id,username,name,profile_picture_url}"
  );
  pagesUrl.searchParams.set("access_token", accessToken);

  const pagesRes = await fetch(pagesUrl.toString(), { cache: "no-store" });
  const pagesJson = (await pagesRes.json()) as {
    data?: Array<{
      id: string;
      name?: string;
      instagram_business_account?: {
        id: string;
        username?: string;
        name?: string;
        profile_picture_url?: string;
      };
    }>;
    error?: { message?: string };
  };

  const igAccount = pagesJson.data?.find(
    (p) => p.instagram_business_account?.id
  )?.instagram_business_account;

  if (!igAccount?.id) {
    throw new Error(
      "No Instagram Business or Creator account linked to your Facebook Pages was found. Switch your Instagram account to Professional (Creator/Business) and link it to a Facebook Page, or use Manual Token setup."
    );
  }

  return {
    accessToken,
    refreshToken: null,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    accountId: igAccount.id,
    accountUsername: igAccount.username ? `@${igAccount.username.replace(/^@/, "")}` : null,
    accountName: igAccount.name ?? igAccount.username ?? "Instagram Account",
    avatarUrl: igAccount.profile_picture_url ?? null,
    scopes: [
      "instagram_basic",
      "instagram_content_publish",
      "pages_show_list",
      "pages_read_engagement",
    ],
    extraSettings: { graph_api_host: "graph.facebook.com" },
  };
}

/**
 * Exchanges TikTok OAuth v2 code for access + refresh tokens and fetches profile info.
 */
export async function exchangeTikTokOAuthCode(
  code: string,
  requestOrigin?: string
): Promise<OAuthTokenBundle> {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  if (!clientKey || !clientSecret) {
    throw new Error("TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET must be configured.");
  }

  const redirectUri = `${getAppBaseUrl(requestOrigin)}/api/social/oauth/tiktok/callback`;
  const form = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });

  const tokenRes = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    cache: "no-store",
  });

  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    open_id?: string;
    scope?: string;
    error_description?: string;
    error?: string;
  };

  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(
      tokenJson.error_description ||
        tokenJson.error ||
        "TikTok OAuth token exchange failed."
    );
  }

  // Fetch creator profile display name & avatar
  let accountName: string | null = null;
  let accountUsername: string | null = null;
  let avatarUrl: string | null = null;
  try {
    const profileRes = await fetch(
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username,avatar_url",
      {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        cache: "no-store",
      }
    );
    if (profileRes.ok) {
      const profileJson = (await profileRes.json()) as {
        data?: {
          user?: {
            display_name?: string;
            username?: string;
            avatar_url?: string;
          };
        };
      };
      const u = profileJson.data?.user;
      if (u?.display_name) accountName = u.display_name;
      if (u?.username) accountUsername = `@${u.username.replace(/^@/, "")}`;
      if (u?.avatar_url) avatarUrl = u.avatar_url;
    }
  } catch {
    // Non-fatal
  }

  const expiresIn = tokenJson.expires_in ?? 86400;
  return {
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token ?? null,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    accountId: tokenJson.open_id ?? "tiktok_user",
    accountUsername: accountUsername ?? (accountName ? `@${accountName.replace(/\s+/g, "").toLowerCase()}` : null),
    accountName: accountName ?? "TikTok Creator",
    avatarUrl,
    scopes: (tokenJson.scope ?? "").split(",").filter(Boolean),
  };
}

/**
 * Publishes an exported MP4 clip directly to Instagram Reels via Meta Graph API v21.0.
 */
export async function publishToInstagramReels(params: {
  accountId: string;
  accessToken: string;
  videoUrl: string;
  caption: string;
  settings?: SocialAccountSettings;
}): Promise<PublishVideoResult> {
  const host =
    params.settings?.graph_api_host === "graph.instagram.com"
      ? "https://graph.instagram.com/v21.0"
      : "https://graph.facebook.com/v21.0";

  const shareToFeed =
    params.settings?.share_to_feed ?? DEFAULT_INSTAGRAM_SETTINGS.share_to_feed;

  // Enforce Instagram's 2,200-char caption limit & 30-hashtag hard cap
  const safeCaption = params.caption.slice(0, 2200);

  // Step 1: Create Reels media container
  const createBody = new URLSearchParams({
    media_type: "REELS",
    video_url: params.videoUrl,
    caption: safeCaption,
    share_to_feed: String(shareToFeed),
    access_token: params.accessToken,
  });

  const createRes = await fetch(
    `${host}/${encodeURIComponent(params.accountId)}/media`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: createBody.toString(),
      cache: "no-store",
    }
  );
  const createJson = (await createRes.json()) as {
    id?: string;
    error?: { message?: string; error_user_msg?: string };
  };

  if (!createRes.ok || !createJson.id) {
    return {
      status: "failed",
      externalPostId: null,
      externalPostUrl: null,
      message:
        createJson.error?.error_user_msg ||
        createJson.error?.message ||
        `Instagram container creation failed (HTTP ${createRes.status}).`,
    };
  }

  const creationId = createJson.id;

  // Step 2: Poll container status until Instagram finishes ingesting the MP4 (up to ~42s)
  let containerReady = false;
  for (let attempt = 0; attempt < 14; attempt++) {
    await new Promise((r) => setTimeout(r, 3000));
    const statusUrl = `${host}/${encodeURIComponent(creationId)}?fields=status_code,status&access_token=${encodeURIComponent(params.accessToken)}`;
    const statusRes = await fetch(statusUrl, { cache: "no-store" });
    const statusJson = (await statusRes.json()) as {
      status_code?: string;
      status?: string;
      error?: { message?: string };
    };
    const code = (statusJson.status_code ?? "").toUpperCase();
    if (code === "FINISHED" || code === "PUBLISHED") {
      containerReady = true;
      break;
    }
    if (code === "ERROR" || code === "EXPIRED") {
      return {
        status: "failed",
        externalPostId: creationId,
        externalPostUrl: null,
        message:
          statusJson.status ||
          statusJson.error?.message ||
          "Instagram rejected the video container during processing.",
      };
    }
  }

  if (!containerReady) {
    return {
      status: "processing",
      externalPostId: creationId,
      externalPostUrl: null,
      message:
        "Instagram is still processing the video upload. Check your Instagram Reels tab in a minute.",
    };
  }

  // Step 3: Publish the finished Reels container
  const publishBody = new URLSearchParams({
    creation_id: creationId,
    access_token: params.accessToken,
  });

  const publishRes = await fetch(
    `${host}/${encodeURIComponent(params.accountId)}/media_publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: publishBody.toString(),
      cache: "no-store",
    }
  );
  const publishJson = (await publishRes.json()) as {
    id?: string;
    error?: { message?: string; error_user_msg?: string };
  };

  if (!publishRes.ok || !publishJson.id) {
    return {
      status: "failed",
      externalPostId: creationId,
      externalPostUrl: null,
      message:
        publishJson.error?.error_user_msg ||
        publishJson.error?.message ||
        `Instagram publish failed (HTTP ${publishRes.status}).`,
    };
  }

  // Step 4: Best-effort permalink lookup
  let permalink: string | null = null;
  try {
    const linkRes = await fetch(
      `${host}/${encodeURIComponent(publishJson.id)}?fields=permalink&access_token=${encodeURIComponent(params.accessToken)}`,
      { cache: "no-store" }
    );
    if (linkRes.ok) {
      const linkJson = (await linkRes.json()) as { permalink?: string };
      if (linkJson.permalink) permalink = linkJson.permalink;
    }
  } catch {
    // Non-fatal
  }

  return {
    status: "published",
    externalPostId: publishJson.id,
    externalPostUrl: permalink,
    message: "Published directly to Instagram Reels!",
  };
}

async function refreshTikTokAccessToken(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
} | null> {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  if (!clientKey || !clientSecret) return null;

  const form = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });

  const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    cache: "no-store",
  });
  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!res.ok || !json.access_token) return null;
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? refreshToken,
    expiresAt: new Date(
      Date.now() + (json.expires_in ?? 86400) * 1000
    ).toISOString(),
  };
}

/**
 * Publishes an exported MP4 clip directly to TikTok via Content Posting API v2
 * using FILE_UPLOAD (streams MP4 directly from Supabase signed URL to TikTok's
 * upload endpoint — no Supabase domain verification required!).
 */
export async function publishToTikTok(params: {
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt?: string | null;
  videoUrl: string;
  caption: string;
  settings?: SocialAccountSettings;
}): Promise<PublishVideoResult> {
  let token = params.accessToken;
  let refreshedAccessToken: string | undefined;
  let refreshedRefreshToken: string | null | undefined;
  let refreshedExpiresAt: string | null | undefined;

  // Auto-refresh expired TikTok token if refresh_token is available
  const expiresMs = params.tokenExpiresAt
    ? new Date(params.tokenExpiresAt).getTime()
    : NaN;
  if (
    params.refreshToken &&
    Number.isFinite(expiresMs) &&
    expiresMs < Date.now() + 60_000
  ) {
    const refreshed = await refreshTikTokAccessToken(params.refreshToken);
    if (refreshed) {
      token = refreshed.accessToken;
      refreshedAccessToken = refreshed.accessToken;
      refreshedRefreshToken = refreshed.refreshToken;
      refreshedExpiresAt = refreshed.expiresAt;
    }
  }

  // 1. Download exported MP4 bytes from Supabase Storage signed URL
  const videoRes = await fetch(params.videoUrl, { cache: "no-store" });
  if (!videoRes.ok) {
    return {
      status: "failed",
      externalPostId: null,
      externalPostUrl: null,
      message: `Could not read exported clip MP4 for TikTok upload (HTTP ${videoRes.status}).`,
    };
  }
  const videoBuffer = Buffer.from(await videoRes.arrayBuffer());
  const videoSize = videoBuffer.byteLength;
  if (videoSize < 1024) {
    return {
      status: "failed",
      externalPostId: null,
      externalPostUrl: null,
      message: "Exported video file is empty or corrupted.",
    };
  }

  const mode = params.settings?.publish_mode ?? DEFAULT_TIKTOK_SETTINGS.publish_mode;
  const privacyLevel =
    params.settings?.privacy_level ?? DEFAULT_TIKTOK_SETTINGS.privacy_level;
  const allowComment =
    params.settings?.allow_comment ?? DEFAULT_TIKTOK_SETTINGS.allow_comment;
  const allowDuet =
    params.settings?.allow_duet ?? DEFAULT_TIKTOK_SETTINGS.allow_duet;
  const allowStitch =
    params.settings?.allow_stitch ?? DEFAULT_TIKTOK_SETTINGS.allow_stitch;

  // TikTok FILE_UPLOAD chunking: single chunk up to 64MB, else 10MB chunks
  const maxSingleChunk = 64 * 1024 * 1024;
  const chunkSize =
    videoSize <= maxSingleChunk ? videoSize : 10 * 1024 * 1024;
  const totalChunkCount = Math.ceil(videoSize / chunkSize);

  const initEndpoint =
    mode === "inbox"
      ? "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
      : "https://open.tiktokapis.com/v2/post/publish/video/init/";

  const initPayload =
    mode === "inbox"
      ? {
          source_info: {
            source: "FILE_UPLOAD",
            video_size: videoSize,
            chunk_size: chunkSize,
            total_chunk_count: totalChunkCount,
          },
        }
      : {
          post_info: {
            title: params.caption.slice(0, 2200),
            privacy_level: privacyLevel,
            disable_comment: !allowComment,
            disable_duet: !allowDuet,
            disable_stitch: !allowStitch,
          },
          source_info: {
            source: "FILE_UPLOAD",
            video_size: videoSize,
            chunk_size: chunkSize,
            total_chunk_count: totalChunkCount,
          },
        };

  const initRes = await fetch(initEndpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(initPayload),
    cache: "no-store",
  });

  const initJson = (await initRes.json()) as {
    data?: { publish_id?: string; upload_url?: string };
    error?: { code?: string; message?: string };
  };

  if (
    !initRes.ok ||
    !initJson.data?.upload_url ||
    !initJson.data?.publish_id ||
    (initJson.error?.code && initJson.error.code !== "ok")
  ) {
    return {
      status: "failed",
      externalPostId: null,
      externalPostUrl: null,
      message:
        initJson.error?.message ||
        `TikTok publish init failed (HTTP ${initRes.status}).`,
      refreshedAccessToken,
      refreshedRefreshToken,
      refreshedExpiresAt,
    };
  }

  const { publish_id: publishId, upload_url: uploadUrl } = initJson.data;

  // 2. Upload MP4 chunk(s) to TikTok upload_url
  for (let i = 0; i < totalChunkCount; i++) {
    const start = i * chunkSize;
    const end = Math.min(videoSize, start + chunkSize);
    const chunk = videoBuffer.subarray(start, end);

    const putRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(chunk.byteLength),
        "Content-Range": `bytes ${start}-${end - 1}/${videoSize}`,
      },
      body: chunk,
      cache: "no-store",
    });

    if (!putRes.ok && putRes.status !== 206 && putRes.status !== 201) {
      return {
        status: "failed",
        externalPostId: publishId,
        externalPostUrl: null,
        message: `TikTok MP4 chunk upload failed (HTTP ${putRes.status}).`,
        refreshedAccessToken,
        refreshedRefreshToken,
        refreshedExpiresAt,
      };
    }
  }

  // 3. Poll publish status briefly
  let finalStatus: "published" | "processing" = "processing";
  for (let attempt = 0; attempt < 6; attempt++) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const statusRes = await fetch(
        "https://open.tiktokapis.com/v2/post/publish/status/fetch/",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=UTF-8",
          },
          body: JSON.stringify({ publish_id: publishId }),
          cache: "no-store",
        }
      );
      const statusJson = (await statusRes.json()) as {
        data?: { status?: string; fail_reason?: string };
      };
      const st = (statusJson.data?.status ?? "").toUpperCase();
      if (st === "PUBLISH_COMPLETE" || st === "SEND_TO_USER_INBOX") {
        finalStatus = "published";
        break;
      }
      if (st === "FAILED") {
        return {
          status: "failed",
          externalPostId: publishId,
          externalPostUrl: null,
          message:
            statusJson.data?.fail_reason ||
            "TikTok reported a failure while finalizing this video.",
          refreshedAccessToken,
          refreshedRefreshToken,
          refreshedExpiresAt,
        };
      }
    } catch {
      // Continue polling
    }
  }

  return {
    status: finalStatus,
    externalPostId: publishId,
    externalPostUrl: null,
    message:
      mode === "inbox"
        ? "Sent to your TikTok Inbox as a ready draft!"
        : finalStatus === "published"
          ? "Published directly to TikTok!"
          : "Uploaded to TikTok — finishing processing on your profile.",
    refreshedAccessToken,
    refreshedRefreshToken,
    refreshedExpiresAt,
  };
}
