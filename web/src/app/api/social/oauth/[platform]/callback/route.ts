import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { verifyOAuthState } from "@/lib/social/crypto";
import {
  exchangeInstagramOAuthCode,
  exchangeTikTokOAuthCode,
  getAppBaseUrl,
} from "@/lib/social/publishers";
import { upsertUserSocialAccount } from "@/lib/social/store";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/types";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

/**
 * GET /api/social/oauth/[platform]/callback
 * Completes Instagram / TikTok OAuth, encrypts & persists tokens in `social_accounts`,
 * and redirects back to `/social`.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ platform: string }> }
) {
  const { platform: rawPlatform } = await context.params;
  const platform = rawPlatform as SocialPlatform;
  const reqUrl = new URL(request.url);
  const origin = reqUrl.origin;
  const baseUrl = getAppBaseUrl(origin);

  const redirectError = (message: string) =>
    NextResponse.redirect(
      `${baseUrl}/social?error=${encodeURIComponent(message)}`
    );

  if (!SOCIAL_PLATFORMS.includes(platform)) {
    return redirectError("Unsupported social platform.");
  }

  const oauthErr =
    reqUrl.searchParams.get("error_description") ||
    reqUrl.searchParams.get("error");
  if (oauthErr) {
    return redirectError(`Authorization canceled or denied: ${oauthErr}`);
  }

  const code = reqUrl.searchParams.get("code");
  const stateParam = reqUrl.searchParams.get("state");
  if (!code || !stateParam) {
    return redirectError("Missing OAuth code or state.");
  }

  const verified = verifyOAuthState<{
    uid: string;
    platform: SocialPlatform;
    nonce: string;
    exp: number;
  }>(stateParam);

  const cookieStore = await cookies();
  const cookieName = `earnybee_oauth_${platform}`;
  const expectedNonce = cookieStore.get(cookieName)?.value;

  if (
    !verified ||
    verified.platform !== platform ||
    verified.exp < Date.now() ||
    !expectedNonce ||
    expectedNonce !== verified.nonce
  ) {
    return redirectError("OAuth session expired or invalid state. Please try connecting again.");
  }

  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch {
    return redirectError("Supabase configuration error.");
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || user.id !== verified.uid) {
    return redirectError("Signed-in user does not match OAuth session.");
  }

  try {
    const bundle =
      platform === "instagram"
        ? await exchangeInstagramOAuthCode(code, origin)
        : await exchangeTikTokOAuthCode(code, origin);

    await upsertUserSocialAccount(supabase, user.id, {
      platform,
      enabled: true,
      authMode: "oauth",
      accountId: bundle.accountId,
      accountUsername: bundle.accountUsername,
      accountName: bundle.accountName,
      avatarUrl: bundle.avatarUrl,
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      tokenExpiresAt: bundle.expiresAt,
      scopes: bundle.scopes,
      settings: bundle.extraSettings,
    });

    const res = NextResponse.redirect(`${baseUrl}/social?connected=${platform}`);
    res.cookies.delete(cookieName);
    return res;
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Could not complete OAuth connection.";
    return redirectError(msg);
  }
}
