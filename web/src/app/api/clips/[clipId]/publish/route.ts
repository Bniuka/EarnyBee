import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeHashtagToken } from "@/lib/social/apify-hashtags";
import { buildFinalPostCaption } from "@/lib/social/copy-generator";
import {
  publishToInstagramReels,
  publishToTikTok,
} from "@/lib/social/publishers";
import {
  getUserSocialAccountWithSecrets,
  upsertUserSocialAccount,
} from "@/lib/social/store";
import { SOCIAL_PLATFORMS } from "@/lib/social/types";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const publishRequestSchema = z.object({
  platform: z.enum(SOCIAL_PLATFORMS),
  title: z.string().trim().min(1, "Title is required.").max(1800),
  hashtags: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  settings: z
    .object({
      share_to_feed: z.boolean().optional(),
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
 * POST /api/clips/[clipId]/publish
 * Automatically publishes an exported MP4 clip directly to the user's connected
 * Instagram Reels or TikTok account using their edited AI title & hashtags.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ clipId: string }> }
) {
  const { clipId } = await context.params;
  if (!UUID_REGEX.test(clipId)) {
    return NextResponse.json(
      { error: "INVALID_CLIP_ID", message: "clipId must be a valid UUID." },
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = publishRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: "Please check your title, hashtags (max 30), and platform settings.",
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const { platform, title, settings: overrideSettings } = parsed.data;
  const cleanHashtags = Array.from(
    new Set(
      parsed.data.hashtags
        .map((h) => normalizeHashtagToken(h))
        .filter((h): h is string => Boolean(h))
    )
  ).slice(0, 30);

  const caption = buildFinalPostCaption(title, cleanHashtags);

  // 1. Verify connected & enabled social account
  const accountBundle = await getUserSocialAccountWithSecrets(
    supabase,
    user.id,
    platform
  );

  if (!accountBundle || !accountBundle.row.enabled) {
    return NextResponse.json(
      {
        error: "SOCIAL_NOT_CONNECTED",
        message: `${platform === "instagram" ? "Instagram" : "TikTok"} is not connected or enabled. Configure it on the Social Media page first.`,
      },
      { status: 400 }
    );
  }

  // 2. Load exported clip owned by user
  const { data: clip, error: clipErr } = await supabase
    .from("clips")
    .select("id, project_id, user_id, storage_path, status, hook_title")
    .eq("id", clipId)
    .eq("user_id", user.id)
    .single();

  if (clipErr || !clip) {
    return NextResponse.json(
      { error: "CLIP_NOT_FOUND", message: "Clip not found." },
      { status: 404 }
    );
  }

  if (!clip.storage_path) {
    return NextResponse.json(
      {
        error: "CLIP_NOT_EXPORTED",
        message: "Export this clip to MP4 before publishing to social media.",
      },
      { status: 400 }
    );
  }

  // 3. Create signed MP4 URL from Supabase Storage `clips` bucket (1-hour validity)
  const { data: signedData, error: signErr } = await supabase.storage
    .from("clips")
    .createSignedUrl(clip.storage_path, 3600);

  if (signErr || !signedData?.signedUrl) {
    return NextResponse.json(
      {
        error: "SIGNED_URL_FAILED",
        message: "Could not access the exported MP4 clip from storage.",
      },
      { status: 500 }
    );
  }

  // 4. Insert audit row in `social_posts` (best-effort)
  let postId: string | null = null;
  try {
    const { data: postRow } = await supabase
      .from("social_posts")
      .insert({
        user_id: user.id,
        clip_id: clip.id,
        project_id: clip.project_id,
        platform,
        title,
        hashtags: cleanHashtags,
        caption,
        status: "publishing",
        metadata: overrideSettings ?? {},
      })
      .select("id")
      .single();
    postId = postRow?.id ?? null;
  } catch {
    // Continue even if audit insert fails
  }

  const effectiveSettings = {
    ...(accountBundle.row.settings ?? {}),
    ...(overrideSettings ?? {}),
  };

  // 5. Execute live publish to Instagram Reels or TikTok
  let result;
  if (platform === "instagram") {
    if (!accountBundle.row.account_id) {
      return NextResponse.json(
        {
          error: "MISSING_INSTAGRAM_ACCOUNT_ID",
          message:
            "Instagram Business/Creator Account ID is missing. Reconnect Instagram on the Social Media page.",
        },
        { status: 400 }
      );
    }
    result = await publishToInstagramReels({
      accountId: accountBundle.row.account_id,
      accessToken: accountBundle.accessToken,
      videoUrl: signedData.signedUrl,
      caption,
      settings: effectiveSettings,
    });
  } else {
    result = await publishToTikTok({
      accessToken: accountBundle.accessToken,
      refreshToken: accountBundle.refreshToken,
      tokenExpiresAt: accountBundle.row.token_expires_at,
      videoUrl: signedData.signedUrl,
      caption,
      settings: effectiveSettings,
    });

    // Persist refreshed TikTok token if auto-refreshed
    if (result.refreshedAccessToken) {
      try {
        await upsertUserSocialAccount(supabase, user.id, {
          platform: "tiktok",
          accessToken: result.refreshedAccessToken,
          refreshToken: result.refreshedRefreshToken,
          tokenExpiresAt: result.refreshedExpiresAt,
        });
      } catch {
        // Non-fatal
      }
    }
  }

  // 6. Update `social_posts` record with final outcome
  if (postId) {
    try {
      await supabase
        .from("social_posts")
        .update({
          status: result.status,
          external_post_id: result.externalPostId,
          external_post_url: result.externalPostUrl,
          error_message: result.status === "failed" ? result.message : null,
          published_at:
            result.status === "published" ? new Date().toISOString() : null,
        })
        .eq("id", postId)
        .eq("user_id", user.id);
    } catch {
      // Non-fatal
    }
  }

  if (result.status === "failed") {
    return NextResponse.json(
      {
        error: "PUBLISH_FAILED",
        postId,
        platform,
        status: "failed",
        message: result.message,
      },
      { status: 502 }
    );
  }

  return NextResponse.json(
    {
      postId,
      platform,
      status: result.status,
      externalPostId: result.externalPostId,
      externalPostUrl: result.externalPostUrl,
      message: result.message,
    },
    { status: 200 }
  );
}
