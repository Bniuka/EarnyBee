import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { signOAuthState } from "@/lib/social/crypto";
import { buildOAuthAuthorizeUrl, getAppBaseUrl } from "@/lib/social/publishers";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/types";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

/**
 * GET /api/social/oauth/[platform]/start
 * Begins official Meta/Instagram or TikTok OAuth authorization flow with a signed CSRF state cookie.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ platform: string }> }
) {
  const { platform: rawPlatform } = await context.params;
  const platform = rawPlatform as SocialPlatform;
  const origin = new URL(request.url).origin;
  const baseUrl = getAppBaseUrl(origin);

  if (!SOCIAL_PLATFORMS.includes(platform)) {
    return NextResponse.redirect(
      `${baseUrl}/social?error=${encodeURIComponent("Unsupported social platform.")}`
    );
  }

  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch {
    return NextResponse.redirect(
      `${baseUrl}/social?error=${encodeURIComponent("Server configuration error.")}`
    );
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(`${baseUrl}/auth?next=/social`);
  }

  try {
    const nonce = crypto.randomBytes(16).toString("hex");
    const state = signOAuthState({
      uid: user.id,
      platform,
      nonce,
      exp: Date.now() + 10 * 60 * 1000,
    });

    const authorizeUrl = buildOAuthAuthorizeUrl(platform, state, origin);
    const response = NextResponse.redirect(authorizeUrl);
    response.cookies.set(`earnybee_oauth_${platform}`, nonce, {
      httpOnly: true,
      sameSite: "lax",
      secure: baseUrl.startsWith("https://"),
      path: "/",
      maxAge: 600,
    });
    return response;
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "OAuth is not configured yet.";
    return NextResponse.redirect(
      `${baseUrl}/social?error=${encodeURIComponent(msg)}`
    );
  }
}
