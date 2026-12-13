import type { SupabaseClient } from "@supabase/supabase-js";
import { assertWithinApifyBudget } from "@/lib/apify/spend-guard";
import type { SocialPlatform } from "./types";

export interface ApifyHashtagSignal {
  tag: string; // normalized without spaces, with leading '#'
  volumeLabel: string | null;
  postsCount: number | null;
  source: "instagram_analytics" | "tiktok_trends" | "tiktok_niche";
}

export interface ApifyHashtagLookupResult {
  hashtags: ApifyHashtagSignal[];
  actorsUsed: string[];
  fromCache: boolean;
}

const DEFAULT_IG_ACTOR = "apify/instagram-hashtag-analytics-scraper";
const DEFAULT_TIKTOK_TRENDS_ACTOR = "clockworks/tiktok-trends-scraper";
const DEFAULT_TIKTOK_NICHE_ACTOR = "clockworks/tiktok-scraper";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const APIFY_WAIT_SECS = 14; // Fast cap so modal UX stays responsive

// In-process hot cache (works even before DB migration is applied)
const memoryCache = new Map<
  string,
  { expiresAt: number; hashtags: ApifyHashtagSignal[]; actorUsed: string }
>();

function toApifyApiActorId(actorId: string): string {
  return actorId.replace("/", "~");
}

export function normalizeHashtagToken(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const stripped = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/[^a-zA-Z0-9_\u00C0-\u024F]/g, "")
    .toLowerCase();
  if (stripped.length < 2 || stripped.length > 42) return null;
  if (/^\d+$/.test(stripped)) return null;
  return `#${stripped}`;
}

export function formatCompactVolume(count: number | null | undefined): string | null {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
    return null;
  }
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return `${Math.round(count)}`;
}

async function runApifyActorQuick(
  token: string,
  actorId: string,
  input: Record<string, unknown>,
  maxRunChargeUsd: number
): Promise<Array<Record<string, unknown>>> {
  const apiActorId = toApifyApiActorId(actorId);
  const url =
    `https://api.apify.com/v2/acts/${encodeURIComponent(apiActorId)}` +
    `/run-sync-get-dataset-items?timeout=${APIFY_WAIT_SECS}&memory=256&maxTotalChargeUsd=${maxRunChargeUsd}`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout((APIFY_WAIT_SECS + 5) * 1000),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Apify actor ${actorId} HTTP ${res.status}`);
  }

  const json = (await res.json()) as unknown;
  if (!Array.isArray(json)) return [];
  return json.filter(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) && typeof entry === "object"
  );
}

function extractInstagramSignals(
  items: Array<Record<string, unknown>>
): ApifyHashtagSignal[] {
  const seen = new Map<string, ApifyHashtagSignal>();

  const pushTag = (raw: unknown, countRaw?: unknown) => {
    if (typeof raw !== "string") return;
    const tag = normalizeHashtagToken(raw);
    if (!tag) return;
    const countNum =
      typeof countRaw === "number"
        ? countRaw
        : typeof countRaw === "string"
          ? Number(countRaw.replace(/,/g, ""))
          : NaN;
    const postsCount =
      Number.isFinite(countNum) && countNum > 0 ? Math.round(countNum) : null;
    const existing = seen.get(tag);
    if (!existing || (!existing.postsCount && postsCount)) {
      seen.set(tag, {
        tag,
        postsCount,
        volumeLabel: postsCount ? `${formatCompactVolume(postsCount)} posts` : null,
        source: "instagram_analytics",
      });
    }
  };

  for (const item of items) {
    pushTag(item.name ?? item.hashtag ?? item.tag, item.postsCount ?? item.mediaCount ?? item.posts);

    // Related / frequent / similar hashtag arrays from apify/instagram-hashtag-analytics-scraper
    const relatedBuckets = [
      item.related,
      item.relatedFrequent,
      item.relatedAverage,
      item.relatedRare,
      item.relatedHashtags,
      item.hashtags,
    ];
    for (const bucket of relatedBuckets) {
      if (!Array.isArray(bucket)) continue;
      for (const entry of bucket) {
        if (typeof entry === "string") {
          pushTag(entry);
        } else if (entry && typeof entry === "object") {
          const obj = entry as Record<string, unknown>;
          pushTag(
            obj.hash ?? obj.tag ?? obj.name ?? obj.hashtag,
            obj.postsCount ?? obj.count ?? obj.posts ?? obj.info
          );
        }
      }
    }

    // Also inspect top post captions for real co-occurring hashtags
    const postBuckets = [item.topPosts, item.latestPosts];
    for (const pb of postBuckets) {
      if (!Array.isArray(pb)) continue;
      for (const p of pb.slice(0, 8)) {
        if (!p || typeof p !== "object") continue;
        const caption = String((p as Record<string, unknown>).caption ?? "");
        const matches = caption.match(/#[a-zA-Z0-9_]{2,35}/g) ?? [];
        for (const m of matches) pushTag(m);
      }
    }
  }

  return Array.from(seen.values()).slice(0, 40);
}

function extractTikTokSignals(
  items: Array<Record<string, unknown>>,
  source: "tiktok_trends" | "tiktok_niche"
): ApifyHashtagSignal[] {
  const seen = new Map<string, ApifyHashtagSignal>();

  const pushTag = (raw: unknown, countRaw?: unknown, labelOverride?: string | null) => {
    if (typeof raw !== "string") return;
    const tag = normalizeHashtagToken(raw);
    if (!tag) return;
    const countNum =
      typeof countRaw === "number"
        ? countRaw
        : typeof countRaw === "string"
          ? Number(countRaw.replace(/,/g, ""))
          : NaN;
    const postsCount =
      Number.isFinite(countNum) && countNum > 0 ? Math.round(countNum) : null;
    const existing = seen.get(tag);
    if (!existing || (!existing.postsCount && postsCount)) {
      seen.set(tag, {
        tag,
        postsCount,
        volumeLabel:
          labelOverride ??
          (postsCount
            ? `${formatCompactVolume(postsCount)} views`
            : source === "tiktok_trends"
              ? "Trending"
              : null),
        source,
      });
    }
  };

  for (const item of items) {
    // clockworks/tiktok-trends-scraper fields
    pushTag(
      item.hashtagName ?? item.name ?? item.hashtag ?? item.title,
      item.videoViews ?? item.publishCnt ?? item.views ?? item.count
    );

    // clockworks/tiktok-scraper video item hashtags array
    if (Array.isArray(item.hashtags)) {
      for (const h of item.hashtags) {
        if (typeof h === "string") {
          pushTag(h);
        } else if (h && typeof h === "object") {
          const obj = h as Record<string, unknown>;
          pushTag(obj.name ?? obj.title ?? obj.hashtag, obj.views ?? obj.count);
        }
      }
    }

    // Co-occurring hashtags inside caption text
    const text = String(item.text ?? item.desc ?? "");
    const matches = text.match(/#[a-zA-Z0-9_]{2,35}/g) ?? [];
    for (const m of matches) pushTag(m);
  }

  return Array.from(seen.values()).slice(0, 40);
}

async function readCache(
  supabase: SupabaseClient | null,
  cacheKey: string
): Promise<{ hashtags: ApifyHashtagSignal[]; actorUsed: string } | null> {
  const mem = memoryCache.get(cacheKey);
  if (mem && mem.expiresAt > Date.now()) {
    return { hashtags: mem.hashtags, actorUsed: mem.actorUsed };
  }

  if (!supabase) return null;
  try {
    const { data, error } = await supabase
      .from("social_hashtag_cache")
      .select("hashtags, actor_used, expires_at")
      .eq("cache_key", cacheKey)
      .maybeSingle();

    if (error || !data) return null;
    const expiresMs = new Date(String(data.expires_at)).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;

    const hashtags = Array.isArray(data.hashtags)
      ? (data.hashtags as ApifyHashtagSignal[])
      : [];
    const actorUsed = String(data.actor_used ?? "cache");
    if (hashtags.length > 0) {
      memoryCache.set(cacheKey, { expiresAt: expiresMs, hashtags, actorUsed });
      return { hashtags, actorUsed };
    }
  } catch {
    // Non-fatal if social_hashtag_cache table isn't migrated yet
  }
  return null;
}

async function writeCache(
  supabase: SupabaseClient | null,
  cacheKey: string,
  platform: SocialPlatform,
  seedTerm: string,
  hashtags: ApifyHashtagSignal[],
  actorUsed: string
): Promise<void> {
  if (hashtags.length === 0) return;
  const expiresAt = Date.now() + CACHE_TTL_MS;
  memoryCache.set(cacheKey, { expiresAt, hashtags, actorUsed });

  if (!supabase) return;
  try {
    await supabase.from("social_hashtag_cache").upsert(
      {
        cache_key: cacheKey,
        platform,
        seed_term: seedTerm,
        hashtags,
        actor_used: actorUsed,
        fetched_at: new Date().toISOString(),
        expires_at: new Date(expiresAt).toISOString(),
      },
      { onConflict: "cache_key" }
    );
  } catch {
    // Safe fallback if migration hasn't been executed yet
  }
}

/**
 * Fetches live, real hashtags from Apify Actors (with 24h cache + spend guard).
 * Never throws — gracefully returns an empty array if APIFY_API_TOKEN isn't set,
 * budget is exhausted, or an Actor times out, so Gemini generation still succeeds.
 */
export async function fetchLiveApifyHashtags(options: {
  platform: SocialPlatform;
  seedTerms: string[];
  supabase: SupabaseClient | null;
  skipLiveFetch?: boolean;
}): Promise<ApifyHashtagLookupResult> {
  const { platform, supabase, skipLiveFetch = false } = options;
  const cleanedSeeds = Array.from(
    new Set(
      options.seedTerms
        .map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ""))
        .filter((s) => s.length >= 2 && s.length <= 28)
    )
  ).slice(0, 3);

  const primarySeed = cleanedSeeds[0] ?? "viral";
  const cacheKey = `${platform}:${cleanedSeeds.join(",") || primarySeed}`;

  // 1. Check 24h cache first (instant, $0)
  const cached = await readCache(supabase, cacheKey);
  if (cached && cached.hashtags.length > 0) {
    return {
      hashtags: cached.hashtags,
      actorsUsed: [cached.actorUsed],
      fromCache: true,
    };
  }

  const token = process.env.APIFY_API_TOKEN?.trim();
  if (!token || skipLiveFetch) {
    return { hashtags: [], actorsUsed: [], fromCache: false };
  }

  // 2. Enforce existing Apify spend guard before calling any Actor
  let maxRunChargeUsd = 0.03;
  try {
    const budget = await assertWithinApifyBudget(token);
    maxRunChargeUsd = Math.min(budget.maxRunChargeUsd, 0.03);
  } catch {
    return { hashtags: [], actorsUsed: [], fromCache: false };
  }

  const actorsUsed: string[] = [];
  const merged = new Map<string, ApifyHashtagSignal>();

  const addSignals = (list: ApifyHashtagSignal[]) => {
    for (const item of list) {
      if (!merged.has(item.tag)) {
        merged.set(item.tag, item);
      }
    }
  };

  if (platform === "instagram") {
    const igActor =
      process.env.APIFY_INSTAGRAM_HASHTAG_ACTOR?.trim() || DEFAULT_IG_ACTOR;
    try {
      const items = await runApifyActorQuick(
        token,
        igActor,
        {
          hashtags: cleanedSeeds.length > 0 ? cleanedSeeds : [primarySeed],
          resultsLimit: 25,
        },
        maxRunChargeUsd
      );
      const signals = extractInstagramSignals(items);
      if (signals.length > 0) {
        actorsUsed.push(igActor);
        addSignals(signals);
      }
    } catch {
      // Non-fatal fallback to Gemini
    }
  } else {
    // TikTok: check global/daily trends cache + niche scraper
    const trendsActor =
      process.env.APIFY_TIKTOK_TRENDS_ACTOR?.trim() || DEFAULT_TIKTOK_TRENDS_ACTOR;
    const nicheActor =
      process.env.APIFY_TIKTOK_HASHTAG_ACTOR?.trim() || DEFAULT_TIKTOK_NICHE_ACTOR;

    const trendsCacheKey = "tiktok:__daily_trends__";
    const cachedTrends = await readCache(supabase, trendsCacheKey);

    if (cachedTrends && cachedTrends.hashtags.length > 0) {
      actorsUsed.push(cachedTrends.actorUsed);
      addSignals(cachedTrends.hashtags);
    } else {
      try {
        const trendItems = await runApifyActorQuick(
          token,
          trendsActor,
          {
            adsScrapeHashtags: true,
            adsCountryCode: "US",
            adsTimeRange: "7",
            resultsPerPage: 25,
          },
          maxRunChargeUsd
        );
        const trendSignals = extractTikTokSignals(trendItems, "tiktok_trends");
        if (trendSignals.length > 0) {
          actorsUsed.push(trendsActor);
          addSignals(trendSignals);
          await writeCache(
            supabase,
            trendsCacheKey,
            "tiktok",
            "__daily_trends__",
            trendSignals,
            trendsActor
          );
        }
      } catch {
        // Continue to niche actor
      }
    }

    try {
      const nicheItems = await runApifyActorQuick(
        token,
        nicheActor,
        {
          hashtags: cleanedSeeds.length > 0 ? cleanedSeeds.slice(0, 2) : [primarySeed],
          resultsPerPage: 12,
        },
        maxRunChargeUsd
      );
      const nicheSignals = extractTikTokSignals(nicheItems, "tiktok_niche");
      if (nicheSignals.length > 0) {
        actorsUsed.push(nicheActor);
        addSignals(nicheSignals);
      }
    } catch {
      // Non-fatal fallback
    }
  }

  const finalHashtags = Array.from(merged.values()).slice(0, 40);
  if (finalHashtags.length > 0) {
    await writeCache(
      supabase,
      cacheKey,
      platform,
      primarySeed,
      finalHashtags,
      actorsUsed[0] ?? platform
    );
  }

  return {
    hashtags: finalHashtags,
    actorsUsed,
    fromCache: false,
  };
}
