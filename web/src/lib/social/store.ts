import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecretToken, encryptSecretToken } from "./crypto";
import {
  DEFAULT_INSTAGRAM_SETTINGS,
  DEFAULT_TIKTOK_SETTINGS,
  SOCIAL_PLATFORMS,
  type SocialAccountPublic,
  type SocialAccountSettings,
  type SocialPlatform,
  type SocialPostRecord,
} from "./types";

export interface StoredSocialAccountRow {
  id: string;
  user_id: string;
  platform: SocialPlatform;
  enabled: boolean;
  auth_mode: "oauth" | "manual_token";
  account_id: string | null;
  account_username: string | null;
  account_name: string | null;
  avatar_url: string | null;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | null;
  scopes: string[] | null;
  settings: SocialAccountSettings | null;
  created_at: string;
  updated_at: string;
}

export function isMissingSocialTableError(err: {
  message?: string;
  details?: string;
  code?: string;
} | null | undefined): boolean {
  if (!err) return false;
  const hay = `${err.code ?? ""} ${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  return (
    hay.includes("social_accounts") ||
    hay.includes("social_posts") ||
    hay.includes("42p01") ||
    hay.includes("pgrst205") ||
    hay.includes("schema cache")
  );
}

function defaultSettingsFor(platform: SocialPlatform): SocialAccountSettings {
  return platform === "instagram"
    ? { ...DEFAULT_INSTAGRAM_SETTINGS }
    : { ...DEFAULT_TIKTOK_SETTINGS };
}

export function toPublicSocialAccount(
  platform: SocialPlatform,
  row: StoredSocialAccountRow | null
): SocialAccountPublic {
  if (!row) {
    return {
      id: null,
      platform,
      connected: false,
      enabled: false,
      authMode: "oauth",
      accountId: null,
      accountUsername: null,
      accountName: null,
      avatarUrl: null,
      tokenExpiresAt: null,
      settings: defaultSettingsFor(platform),
      updatedAt: null,
    };
  }

  const hasToken = Boolean(row.access_token_encrypted?.trim());
  return {
    id: row.id,
    platform,
    connected: hasToken,
    enabled: Boolean(row.enabled && hasToken),
    authMode: row.auth_mode === "manual_token" ? "manual_token" : "oauth",
    accountId: row.account_id,
    accountUsername: row.account_username,
    accountName: row.account_name,
    avatarUrl: row.avatar_url,
    tokenExpiresAt: row.token_expires_at,
    settings: {
      ...defaultSettingsFor(platform),
      ...(row.settings ?? {}),
    },
    updatedAt: row.updated_at,
  };
}

export async function listUserSocialAccounts(
  supabase: SupabaseClient,
  userId: string
): Promise<{
  accounts: Record<SocialPlatform, SocialAccountPublic>;
  migrationReady: boolean;
}> {
  const fallback: Record<SocialPlatform, SocialAccountPublic> = {
    instagram: toPublicSocialAccount("instagram", null),
    tiktok: toPublicSocialAccount("tiktok", null),
  };

  const { data, error } = await supabase
    .from("social_accounts")
    .select("*")
    .eq("user_id", userId);

  if (error) {
    if (isMissingSocialTableError(error)) {
      return { accounts: fallback, migrationReady: false };
    }
    throw new Error(error.message);
  }

  const byPlatform = new Map<SocialPlatform, StoredSocialAccountRow>();
  for (const row of (data ?? []) as StoredSocialAccountRow[]) {
    if (SOCIAL_PLATFORMS.includes(row.platform)) {
      byPlatform.set(row.platform, row);
    }
  }

  return {
    accounts: {
      instagram: toPublicSocialAccount(
        "instagram",
        byPlatform.get("instagram") ?? null
      ),
      tiktok: toPublicSocialAccount("tiktok", byPlatform.get("tiktok") ?? null),
    },
    migrationReady: true,
  };
}

export async function getUserSocialAccountWithSecrets(
  supabase: SupabaseClient,
  userId: string,
  platform: SocialPlatform
): Promise<{
  row: StoredSocialAccountRow;
  accessToken: string;
  refreshToken: string | null;
} | null> {
  const { data, error } = await supabase
    .from("social_accounts")
    .select("*")
    .eq("user_id", userId)
    .eq("platform", platform)
    .maybeSingle();

  if (error || !data) return null;
  const row = data as StoredSocialAccountRow;
  const accessToken = decryptSecretToken(row.access_token_encrypted);
  if (!accessToken) return null;

  return {
    row,
    accessToken,
    refreshToken: decryptSecretToken(row.refresh_token_encrypted),
  };
}

export async function upsertUserSocialAccount(
  supabase: SupabaseClient,
  userId: string,
  params: {
    platform: SocialPlatform;
    enabled?: boolean;
    authMode?: "oauth" | "manual_token";
    accountId?: string | null;
    accountUsername?: string | null;
    accountName?: string | null;
    avatarUrl?: string | null;
    accessToken?: string;
    refreshToken?: string | null;
    tokenExpiresAt?: string | null;
    scopes?: string[];
    settings?: Partial<SocialAccountSettings>;
  }
): Promise<SocialAccountPublic> {
  const { data: existing } = await supabase
    .from("social_accounts")
    .select("*")
    .eq("user_id", userId)
    .eq("platform", params.platform)
    .maybeSingle();

  const existingRow = (existing as StoredSocialAccountRow | null) ?? null;
  const mergedSettings: SocialAccountSettings = {
    ...defaultSettingsFor(params.platform),
    ...(existingRow?.settings ?? {}),
    ...(params.settings ?? {}),
  };

  const payload = {
    user_id: userId,
    platform: params.platform,
    enabled:
      params.enabled !== undefined
        ? params.enabled
        : (existingRow?.enabled ?? true),
    auth_mode: params.authMode ?? existingRow?.auth_mode ?? "oauth",
    account_id:
      params.accountId !== undefined
        ? params.accountId
        : (existingRow?.account_id ?? null),
    account_username:
      params.accountUsername !== undefined
        ? params.accountUsername
        : (existingRow?.account_username ?? null),
    account_name:
      params.accountName !== undefined
        ? params.accountName
        : (existingRow?.account_name ?? null),
    avatar_url:
      params.avatarUrl !== undefined
        ? params.avatarUrl
        : (existingRow?.avatar_url ?? null),
    access_token_encrypted: params.accessToken
      ? encryptSecretToken(params.accessToken)
      : (existingRow?.access_token_encrypted ?? null),
    refresh_token_encrypted:
      params.refreshToken !== undefined
        ? params.refreshToken
          ? encryptSecretToken(params.refreshToken)
          : null
        : (existingRow?.refresh_token_encrypted ?? null),
    token_expires_at:
      params.tokenExpiresAt !== undefined
        ? params.tokenExpiresAt
        : (existingRow?.token_expires_at ?? null),
    scopes: params.scopes ?? existingRow?.scopes ?? [],
    settings: mergedSettings,
  };

  const { data: saved, error } = await supabase
    .from("social_accounts")
    .upsert(payload, { onConflict: "user_id,platform" })
    .select("*")
    .single();

  if (error || !saved) {
    throw new Error(
      isMissingSocialTableError(error)
        ? "Social Media database tables are not created yet. Run supabase/migrations/20261213000004_add_social_media_publishing.sql in your Supabase SQL Editor first."
        : (error?.message ?? "Failed to save social account.")
    );
  }

  return toPublicSocialAccount(params.platform, saved as StoredSocialAccountRow);
}

export async function listUserSocialPosts(
  supabase: SupabaseClient,
  userId: string,
  limit = 20
): Promise<SocialPostRecord[]> {
  const { data, error } = await supabase
    .from("social_posts")
    .select(
      "id, clip_id, project_id, platform, title, hashtags, caption, status, external_post_id, external_post_url, error_message, published_at, created_at"
    )
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) return [];
  return data as SocialPostRecord[];
}
