export const SOCIAL_PLATFORMS = ["instagram", "youtube", "tiktok"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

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

export const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  instagram: "Instagram Reels",
  youtube: "YouTube Shorts",
  tiktok: "TikTok",
};

export const PLATFORM_UPLOAD_URLS: Record<SocialPlatform, string> = {
  instagram: "https://www.instagram.com/",
  youtube: "https://studio.youtube.com/",
  tiktok: "https://www.tiktok.com/creator-center/upload",
};
