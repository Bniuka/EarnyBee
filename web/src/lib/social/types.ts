export const SOCIAL_PLATFORMS = ["instagram", "tiktok"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY";

export type TikTokPublishMode = "direct" | "inbox";

export interface InstagramAccountSettings {
  share_to_feed?: boolean;
  graph_api_host?: "graph.facebook.com" | "graph.instagram.com";
}

export interface TikTokAccountSettings {
  privacy_level?: TikTokPrivacyLevel;
  publish_mode?: TikTokPublishMode;
  allow_comment?: boolean;
  allow_duet?: boolean;
  allow_stitch?: boolean;
}

export type SocialAccountSettings = InstagramAccountSettings &
  TikTokAccountSettings;

export interface SocialAccountPublic {
  id: string | null;
  platform: SocialPlatform;
  connected: boolean;
  enabled: boolean;
  authMode: "oauth" | "manual_token";
  accountId: string | null;
  accountUsername: string | null;
  accountName: string | null;
  avatarUrl: string | null;
  tokenExpiresAt: string | null;
  settings: SocialAccountSettings;
  updatedAt: string | null;
}

export interface SocialPostRecord {
  id: string;
  clip_id: string;
  project_id: string;
  platform: SocialPlatform;
  title: string;
  hashtags: string[];
  caption: string;
  status: "draft" | "publishing" | "processing" | "published" | "failed";
  external_post_id: string | null;
  external_post_url: string | null;
  error_message: string | null;
  published_at: string | null;
  created_at: string;
}

export type HashtagCategory = "entity" | "trending" | "niche" | "broad";

export interface GeneratedHashtagItem {
  tag: string; // Always normalized with leading '#', e.g. "#ishowspeed"
  category: HashtagCategory;
  volumeLabel?: string | null;
  verifiedByApify?: boolean;
}

export interface SocialCopyResult {
  platform: SocialPlatform;
  title: string;
  hashtags: GeneratedHashtagItem[]; // Always up to 25 clean, unique hashtags
  detectedEntities: string[];
  apifyActorsUsed: string[];
  apifyVerifiedCount: number;
  cachedFromApify: boolean;
  sourceChannelName: string | null;
}

export interface SocialOAuthAvailability {
  instagramOAuthConfigured: boolean;
  tiktokOAuthConfigured: boolean;
  apifyConfigured: boolean;
  migrationReady: boolean;
}

export const DEFAULT_INSTAGRAM_SETTINGS: Required<InstagramAccountSettings> = {
  share_to_feed: true,
  graph_api_host: "graph.facebook.com",
};

export const DEFAULT_TIKTOK_SETTINGS: Required<TikTokAccountSettings> = {
  privacy_level: "PUBLIC_TO_EVERYONE",
  publish_mode: "direct",
  allow_comment: true,
  allow_duet: true,
  allow_stitch: true,
};
