import { NextResponse } from "next/server";
import { z } from "zod";
import {
  isInstagramOAuthConfigured,
  isTikTokOAuthConfigured,
} from "@/lib/social/publishers";
import {
  isMissingSocialTableError,
  listUserSocialAccounts,
  listUserSocialPosts,
  upsertUserSocialAccount,
} from "@/lib/social/store";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@/lib/social/types";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const saveAccountSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  enabled: z.boolean().optional(),
  auth_mode: z.enum(["oauth", "manual_token"]).optional(),
  account_id: z.string().trim().max(120).optional().nullable(),
  account_username: z.string().trim().max(120).optional().nullable(),
  account_name: z.string().trim().max(120).optional().nullable(),
  access_token: z.string().trim().min(10).max(4096).optional(),
  refresh_token: z.string().trim().max(4096).optional().nullable(),
  settings: z
    .object({
      share_to_feed: z.boolean().optional(),
      graph_api_host: z
        .enum(["graph.facebook.com", "graph.instagram.com"])
        .optional(),
      privacy_level: z
        .enum([
          "PUBLIC_TO_EVERYONE",
          "MUTUAL_FOLLOW_FRIENDS",
          "FOLLOWER_OF_CREATOR",
          "SELF_ONLY",
        ])
        .optional(),
      publish_mode: z.enum(["direct", "inbox"]).optional(),
      allow_comment: z.boolean().optional(),
      allow_duet: z.boolean().optional(),
      allow_stitch: z.boolean().optional(),
    })
    .optional(),
});

/**
 * GET /api/social/accounts
 * Returns the signed-in user's Instagram & TikTok connection state (no secrets),
 * OAuth server availability, and recent social publish history.
 */
export async function GET(request: Request) {
  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "You must be signed in." },
      { status: 401 }
    );
  }

  try {
    const [{ accounts, migrationReady }, recentPosts] = await Promise.all([
      listUserSocialAccounts(supabase, user.id),
      listUserSocialPosts(supabase, user.id, 20),
    ]);

    return NextResponse.json(
      {
        accounts,
        recentPosts,
        availability: {
          instagramOAuthConfigured: isInstagramOAuthConfigured(),
          tiktokOAuthConfigured: isTikTokOAuthConfigured(),
          apifyConfigured: Boolean(process.env.APIFY_API_TOKEN?.trim()),
          migrationReady,
        },
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "SOCIAL_LOAD_FAILED",
        message:
          err instanceof Error ? err.message : "Could not load social accounts.",
      },
      { status: 500 }
    );
  }
}

/**
 * POST /api/social/accounts
 * Saves manual developer credentials, updates platform posting defaults, or toggles
 * whether the Publish button appears for Instagram / TikTok.
 */
export async function POST(request: Request) {
  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "You must be signed in." },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = saveAccountSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid social account settings payload.",
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const data = parsed.data;
  if (
    data.platform === "instagram" &&
    data.access_token &&
    !data.account_id?.trim()
  ) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message:
          "Instagram Business/Creator Account ID is required when connecting with a manual access token.",
      },
      { status: 400 }
    );
  }

  const normalizedUsername = data.account_username
    ? `@${data.account_username.replace(/^@+/, "")}`
    : undefined;

  try {
    const saved = await upsertUserSocialAccount(supabase, user.id, {
      platform: data.platform,
      enabled: data.enabled,
      authMode: data.access_token ? "manual_token" : data.auth_mode,
      accountId: data.account_id,
      accountUsername: normalizedUsername,
      accountName: data.account_name,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      settings: data.settings,
    });

    return NextResponse.json({ account: saved }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: "SOCIAL_SAVE_FAILED",
        message:
          err instanceof Error
            ? err.message
            : "Could not save social media settings.",
      },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/social/accounts?platform=instagram|tiktok
 * Disconnects the chosen social platform and removes stored tokens.
 */
export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const platform = searchParams.get("platform") as SocialPlatform | null;
  if (!platform || !SOCIAL_PLATFORMS.includes(platform)) {
    return NextResponse.json(
      {
        error: "INVALID_PLATFORM",
        message: "Query param platform must be 'instagram' or 'tiktok'.",
      },
      { status: 400 }
    );
  }

  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "You must be signed in." },
      { status: 401 }
    );
  }

  const { error } = await supabase
    .from("social_accounts")
    .delete()
    .eq("user_id", user.id)
    .eq("platform", platform);

  if (error && !isMissingSocialTableError(error)) {
    return NextResponse.json(
      { error: "SOCIAL_DELETE_FAILED", message: error.message },
      { status: 500 }
    );
  }

  return NextResponse.json({ disconnected: platform }, { status: 200 });
}
