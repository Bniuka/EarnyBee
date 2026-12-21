import { GoogleGenAI } from "@google/genai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseYoutubeUrl } from "@/lib/youtube";
import {
  fetchLiveApifyHashtags,
  normalizeHashtagToken,
  type ApifyHashtagSignal,
} from "./apify-hashtags";
import type {
  GeneratedHashtagItem,
  HashtagCategory,
  SocialCopyResult,
  SocialPlatform,
} from "./types";

const TARGET_HASHTAG_COUNT = 25;

export interface GenerateSocialCopyInput {
  platform: SocialPlatform;
  clipTitle: string | null;
  clipHookLine?: string | null;
  clipMoralSummary?: string | null;
  clipCategory?: string | null;
  clipTranscript: string;
  introTranscript?: string;
  sourceType?: string | null;
  sourceUrl?: string | null;
  sourceTitle?: string | null;
  sourceChannelName?: string | null;
  language?: string | null;
  supabase?: SupabaseClient | null;
  skipLiveApify?: boolean;
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "when",
  "where",
  "why",
  "how",
  "about",
  "into",
  "your",
  "their",
  "they",
  "will",
  "just",
  "like",
  "very",
  "more",
  "most",
  "official",
  "video",
  "full",
  "episode",
  "part",
  "clip",
  "clips",
  "shorts",
  "watch",
  "best",
  "top",
  "new",
  "live",
  "ft",
  "feat",
  "vs",
]);

/**
 * Lightweight, zero-cost YouTube oEmbed lookup to recover the real YouTube title &
 * channel/creator name when `projects.channel_name` wasn't saved yet.
 */
async function resolveYoutubeMetadata(
  sourceUrl: string | null | undefined,
  existingTitle: string | null | undefined,
  existingChannel: string | null | undefined
): Promise<{ title: string | null; channelName: string | null }> {
  let title = existingTitle?.trim() || null;
  let channelName = existingChannel?.trim() || null;

  if (!sourceUrl || (title && channelName)) {
    return { title, channelName };
  }

  const parsed = parseYoutubeUrl(sourceUrl);
  if (!parsed) return { title, channelName };

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.canonicalUrl)}&format=json`;
    const res = await fetch(oembedUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        author_name?: string;
      };
      if (!title && data.title?.trim()) title = data.title.trim();
      if (!channelName && data.author_name?.trim()) {
        channelName = data.author_name.trim();
      }
    }
  } catch {
    // Non-fatal fallback
  }

  return { title, channelName };
}

/**
 * Extracts deterministic entity & topic seed keywords from the YouTube title,
 * channel name, and clip category so Apify can fetch real niche/entity hashtags.
 */
export function extractSeedKeywords(params: {
  sourceTitle?: string | null;
  sourceChannelName?: string | null;
  clipCategory?: string | null;
  clipTitle?: string | null;
}): { seedTerms: string[]; quickEntities: string[] } {
  const quickEntities: string[] = [];
  const seedTerms: string[] = [];

  const pushEntity = (val: string | null | undefined) => {
    if (!val) return;
    const clean = val.trim();
    if (clean.length < 2 || clean.length > 48) return;
    if (!quickEntities.some((e) => e.toLowerCase() === clean.toLowerCase())) {
      quickEntities.push(clean);
    }
  };

  if (params.sourceChannelName) {
    pushEntity(params.sourceChannelName);
    const compacted = params.sourceChannelName
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    if (compacted.length >= 3 && compacted.length <= 26) {
      seedTerms.push(compacted);
    }
  }

  // Pull capitalized multi-word names / guest names from YouTube title (e.g. "IShowSpeed", "Joe Rogan", "Elon Musk")
  const combinedTitles = [params.sourceTitle, params.clipTitle]
    .filter(Boolean)
    .join(" | ");

  const properNouns =
    combinedTitles.match(
      /\b([A-Z][a-zA-Z0-9]+(?:\s+[A-Z][a-zA-Z0-9]+){0,2})\b/g
    ) ?? [];
  for (const noun of properNouns) {
    const words = noun.split(/\s+/);
    const meaningful = words.filter((w) => !STOP_WORDS.has(w.toLowerCase()));
    if (meaningful.length === 0) continue;
    const joined = meaningful.join(" ");
    if (joined.length >= 3) {
      pushEntity(joined);
      const compact = joined.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (compact.length >= 3 && compact.length <= 24) {
        seedTerms.push(compact);
      }
    }
  }

  const categorySeedMap: Record<string, string[]> = {
    funny: ["funny", "comedy", "podcastclips"],
    exciting: ["viral", "mindblown", "podcastclips"],
    emotional: ["emotional", "storytime", "motivation"],
    emotional_life_lesson: ["lifelessons", "mindset", "motivation"],
    hard_life_lesson: ["lifelessons", "discipline", "successmindset"],
    moral_lesson: ["lifelessons", "wisdom", "mindset"],
    insight: ["businesstips", "mindset", "selfimprovement"],
    story: ["storytime", "podcastclips", "viral"],
    surprising: ["facts", "mindblown", "viral"],
    normal: ["podcastclips", "viral", "fyp"],
  };

  const catSeeds =
    categorySeedMap[(params.clipCategory ?? "normal").toLowerCase()] ??
    categorySeedMap.normal;
  for (const s of catSeeds) seedTerms.push(s);

  return {
    seedTerms: Array.from(new Set(seedTerms)).slice(0, 5),
    quickEntities: quickEntities.slice(0, 6),
  };
}

const FALLBACK_NICHE_TAGS: Record<SocialPlatform, Record<string, string[]>> = {
  instagram: {
    funny: [
      "#funnyreels",
      "#comedyreels",
      "#laughoutloud",
      "#funnymoments",
      "#podcastfunny",
      "#comedyclips",
      "#relatablehumor",
      "#viralcomedy",
      "#hilarious",
      "#reelscomedy",
    ],
    exciting: [
      "#viralreels",
      "#mindblown",
      "#mustwatch",
      "#trendingreels",
      "#podcastclips",
      "#insanemoment",
      "#unbelievable",
      "#explorepage",
      "#reelsviral",
      "#viralmoments",
    ],
    emotional: [
      "#emotional",
      "#heartfelt",
      "#realstory",
      "#storytime",
      "#deepquotes",
      "#reallife",
      "#inspirational",
      "#healing",
      "#motivationreels",
      "#humanstory",
    ],
    default: [
      "#reels",
      "#reelsinstagram",
      "#viralreels",
      "#trendingreels",
      "#explorepage",
      "#podcastclips",
      "#shortformcontent",
      "#viralclips",
      "#mustwatch",
      "#dailyclips",
      "#contentcreator",
      "#trendingnow",
      "#fyp",
      "#viralvideo",
      "#clipoftheday",
      "#mindset",
      "#motivation",
      "#lifelessons",
      "#storytime",
      "#watchtilltheend",
      "#realones",
      "#talkshow",
      "#interviewclips",
      "#creatorclips",
      "#instareels",
    ],
  },
  youtube: {
    funny: [
      "#shorts",
      "#youtubeshorts",
      "#funnyshorts",
      "#comedyshorts",
      "#funny",
      "#comedy",
      "#laughoutloud",
      "#funnymoments",
      "#podcastclips",
      "#hilarious",
    ],
    exciting: [
      "#shorts",
      "#youtubeshorts",
      "#viralshorts",
      "#trendingshorts",
      "#mindblown",
      "#mustwatch",
      "#podcastclips",
      "#insanemoment",
      "#waitforit",
      "#viral",
    ],
    emotional: [
      "#shorts",
      "#youtubeshorts",
      "#emotional",
      "#storytime",
      "#realstory",
      "#lifelessons",
      "#motivation",
      "#inspiring",
      "#heartfelt",
      "#deep",
    ],
    default: [
      "#shorts",
      "#youtubeshorts",
      "#viralshorts",
      "#trendingshorts",
      "#viral",
      "#trending",
      "#podcastclips",
      "#viralclips",
      "#mustwatch",
      "#shortclips",
      "#storytime",
      "#mindset",
      "#motivation",
      "#lifelessons",
      "#watchtilltheend",
      "#interviewclips",
      "#contentcreator",
      "#clipoftheday",
      "#trendingnow",
      "#dailyclips",
      "#creatorclips",
      "#podcast",
      "#youtube",
      "#shortform",
      "#explore",
    ],
  },
  tiktok: {
    funny: [
      "#funnytiktok",
      "#comedy",
      "#funnyvideos",
      "#laughing",
      "#comedyclips",
      "#funnymoments",
      "#relatable",
      "#hilarious",
      "#humor",
      "#podcastfunny",
    ],
    exciting: [
      "#viraltiktok",
      "#crazy",
      "#mustwatch",
      "#mindblown",
      "#podcastclips",
      "#tiktokviral",
      "#unbelievable",
      "#trending",
      "#waitforit",
      "#insane",
    ],
    emotional: [
      "#emotional",
      "#storytime",
      "#realstory",
      "#deep",
      "#lifelessons",
      "#motivation",
      "#healing",
      "#reallife",
      "#inspiring",
      "#heartfelt",
    ],
    default: [
      "#fyp",
      "#foryou",
      "#foryoupage",
      "#viral",
      "#trending",
      "#tiktok",
      "#podcastclips",
      "#viralclips",
      "#mustwatch",
      "#shortclips",
      "#storytime",
      "#mindset",
      "#motivation",
      "#lifelessons",
      "#watchtilltheend",
      "#interviewclips",
      "#contentcreator",
      "#clipoftheday",
      "#trendingnow",
      "#realones",
      "#dailyclips",
      "#viraltiktok",
      "#creatorclips",
      "#podcast",
      "#explore",
    ],
  },
};

/**
 * Generates clean, entity-derived hashtags like `#ishowspeed`, `#speed`, `#ishowspeedpodcast`
 * from detected people, celebrities, companies, or YouTube channels.
 */
export function buildEntityHashtagFallbacks(
  entities: string[],
  isPodcast: boolean
): GeneratedHashtagItem[] {
  const result: GeneratedHashtagItem[] = [];
  const seen = new Set<string>();

  const push = (raw: string) => {
    const norm = normalizeHashtagToken(raw);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    result.push({
      tag: norm,
      category: "entity",
      verifiedByApify: false,
    });
  };

  for (const entity of entities) {
    const clean = entity.trim();
    if (!clean) continue;
    const compact = clean.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (compact.length >= 2) {
      push(compact);
      if (isPodcast && compact.length <= 22 && !compact.includes("podcast")) {
        push(`${compact}podcast`);
      }
      if (compact.length <= 22 && !compact.includes("clips")) {
        push(`${compact}clips`);
      }
    }

    // Handle famous nickname / camelCase splits (e.g. "IShowSpeed" -> "speed", "Logan Paul" -> "loganpaul")
    const camelParts = clean
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .split(/[\s_-]+/)
      .map((p) => p.toLowerCase().replace(/[^a-z0-9]/g, ""))
      .filter((p) => p.length >= 3 && !STOP_WORDS.has(p));

    if (camelParts.length >= 2) {
      const last = camelParts[camelParts.length - 1];
      if (last.length >= 4 && !STOP_WORDS.has(last)) {
        push(last);
      }
    }
  }

  return result;
}

/**
 * Guarantees exactly `TARGET_HASHTAG_COUNT` (25) unique, valid hashtags,
 * prioritizing detected entity/celebrity/company hashtags first, then Apify-verified
 * real hashtags, then Gemini niche/trending hashtags, then platform fallbacks.
 */
export function finalizeHashtagsTo25(params: {
  aiHashtags: Array<{ tag: string; category?: string }>;
  detectedEntities: string[];
  apifySignals: ApifyHashtagSignal[];
  platform: SocialPlatform;
  clipCategory?: string | null;
  isPodcast?: boolean;
}): GeneratedHashtagItem[] {
  const apifyByTag = new Map<string, ApifyHashtagSignal>();
  for (const sig of params.apifySignals) {
    apifyByTag.set(sig.tag.toLowerCase(), sig);
  }

  const ordered: GeneratedHashtagItem[] = [];
  const seen = new Set<string>();

  const addItem = (
    rawTag: string,
    category: HashtagCategory,
    preferFront = false
  ) => {
    const norm = normalizeHashtagToken(rawTag);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    const sig = apifyByTag.get(norm);
    const item: GeneratedHashtagItem = {
      tag: norm,
      category,
      volumeLabel: sig?.volumeLabel ?? null,
      verifiedByApify: Boolean(sig),
    };
    if (preferFront) {
      ordered.unshift(item);
    } else {
      ordered.push(item);
    }
  };

  // 1. Entity hashtags from Gemini first
  for (const h of params.aiHashtags) {
    if (h.category === "entity") {
      addItem(h.tag, "entity");
    }
  }

  // 2. Deterministic entity tags if Gemini missed any detected YouTube entity/celebrity/company
  const entityFallbacks = buildEntityHashtagFallbacks(
    params.detectedEntities,
    Boolean(params.isPodcast)
  );
  for (const ef of entityFallbacks) {
    if (ordered.filter((x) => x.category === "entity").length >= 8) break;
    addItem(ef.tag, "entity");
  }

  // 3. Remaining AI-selected hashtags (trending / niche / broad)
  for (const h of params.aiHashtags) {
    if (ordered.length >= TARGET_HASHTAG_COUNT) break;
    const cat: HashtagCategory =
      h.category === "entity" ||
      h.category === "trending" ||
      h.category === "niche" ||
      h.category === "broad"
        ? h.category
        : "niche";
    addItem(h.tag, cat);
  }

  // 4. Fill any remaining slots with verified Apify live hashtags
  for (const sig of params.apifySignals) {
    if (ordered.length >= TARGET_HASHTAG_COUNT) break;
    addItem(
      sig.tag,
      sig.source === "tiktok_trends" ? "trending" : "niche"
    );
  }

  // 5. Final platform + category fallback pool so we ALWAYS hit 25 clean working hashtags
  const catKey = (params.clipCategory ?? "default").toLowerCase();
  const catFallback =
    FALLBACK_NICHE_TAGS[params.platform][catKey] ?? [];
  const defaultFallback = FALLBACK_NICHE_TAGS[params.platform].default;

  for (const tag of [...catFallback, ...defaultFallback]) {
    if (ordered.length >= TARGET_HASHTAG_COUNT) break;
    addItem(tag, "broad");
  }

  return ordered.slice(0, TARGET_HASHTAG_COUNT);
}

export function buildFinalPostCaption(title: string, hashtags: string[]): string {
  const cleanTitle = title.trim();
  const cleanTags = Array.from(
    new Set(
      hashtags
        .map((t) => normalizeHashtagToken(t))
        .filter((t): t is string => Boolean(t))
    )
  );
  if (cleanTags.length === 0) return cleanTitle;
  return `${cleanTitle}\n\n${cleanTags.join(" ")}`;
}

/**
 * Generates an AI social media title + 25 real working hashtags for a clip,
 * incorporating YouTube video creator/celebrity/company entities and live Apify
 * Instagram/TikTok hashtag signals.
 */
export async function generateSocialCopyForClip(
  input: GenerateSocialCopyInput
): Promise<SocialCopyResult> {
  const resolvedYt =
    input.sourceType === "youtube"
      ? await resolveYoutubeMetadata(
          input.sourceUrl,
          input.sourceTitle,
          input.sourceChannelName
        )
      : {
          title: input.sourceTitle?.trim() || null,
          channelName: input.sourceChannelName?.trim() || null,
        };

  const effectiveSourceTitle = resolvedYt.title ?? input.sourceTitle ?? null;
  const effectiveChannelName = resolvedYt.channelName ?? input.sourceChannelName ?? null;

  const isPodcast = /podcast|interview|show|episode|ep\.?\s*\d+/i.test(
    `${effectiveSourceTitle ?? ""} ${effectiveChannelName ?? ""} ${input.introTranscript ?? ""}`
  );

  const { seedTerms, quickEntities } = extractSeedKeywords({
    sourceTitle: effectiveSourceTitle,
    sourceChannelName: effectiveChannelName,
    clipCategory: input.clipCategory,
    clipTitle: input.clipTitle,
  });

  // Fetch cached/live Apify real hashtags (non-blocking graceful fallback)
  const apifyLookup = await fetchLiveApifyHashtags({
    platform: input.platform,
    seedTerms,
    supabase: input.supabase ?? null,
    skipLiveFetch: input.skipLiveApify,
  });

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  let aiTitle =
    input.clipTitle?.trim() ||
    input.clipHookLine?.trim() ||
    "Watch until the end";
  let detectedEntities = [...quickEntities];
  let aiHashtags: Array<{ tag: string; category?: string }> = [];

  if (apiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const modelsToTry = Array.from(
        new Set(
          [
            process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite",
            process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.6-flash",
            "gemini-3.8-flash",
            "gemini-3.1-flash-lite",
            "gemini-2.5-flash-lite",
          ].filter(Boolean)
        )
      );

      const apifyContext =
        apifyLookup.hashtags.length > 0
          ? apifyLookup.hashtags
              .slice(0, 30)
              .map(
                (h) =>
                  `${h.tag}${h.volumeLabel ? ` (${h.volumeLabel})` : ""}`
              )
              .join(", ")
          : "(none fetched — choose real, active, widely-used hashtags only)";

      const platformLabel =
        input.platform === "instagram"
          ? "Instagram Reels"
          : input.platform === "youtube"
            ? "YouTube Shorts"
            : "TikTok";
      const platformShort =
        input.platform === "instagram"
          ? "Instagram"
          : input.platform === "youtube"
            ? "YouTube Shorts"
            : "TikTok";

      const prompt = `You are an elite viral short-form growth strategist for ${platformLabel}.

Generate a scroll-stopping post title/caption AND exactly 25 REAL, high-performing hashtags for this clip.

SOURCE VIDEO METADATA:
- Source Type: ${input.sourceType ?? "video"}
- Source Video Title: ${effectiveSourceTitle ?? "Unknown"}
- YouTube Channel / Creator: ${effectiveChannelName ?? "Unknown"}
- Clip Category: ${input.clipCategory ?? "general"}
- Existing Clip Hook Title: ${input.clipTitle ?? "None"}
- Clip Takeaway: ${input.clipMoralSummary ?? "None"}
- Language: ${input.language ?? "en"}

VIDEO INTRO CONTEXT (helps identify podcast guests, hosts, celebrities, or companies):
${(input.introTranscript || "").slice(0, 700) || "(not available)"}

CLIP TRANSCRIPT:
${(input.clipTranscript || input.clipHookLine || input.clipTitle || "").slice(0, 1400)}

LIVE APIFY-VERIFIED HASHTAGS POOL FOR THIS PLATFORM:
${apifyContext}

CRITICAL RULES:
1. DETECT REAL ENTITIES: Carefully identify every real person, celebrity, streamer, YouTuber, podcast host/guest, company, brand, or show from the YouTube title, channel name, intro context, and clip transcript.
   - Example: If the video is a podcast with IShowSpeed, include detected_entities like ["IShowSpeed", "<Podcast Name>"] and entity hashtags like #ishowspeed, #speed, #ishowspeedpodcast, #ishowspeedclips, plus the host/podcast hashtag!
   - Example: If a company like Tesla, Apple, Nike, OpenAI, or MrBeast is featured or discussed, include real hashtags for them (#tesla, #elonmusk, #mrbeast, etc.).
   - NEVER invent people/brands that aren't actually in the video metadata or transcript.
2. TITLE / CAPTION:
   - Write 1 punchy, curiosity-driven ${platformLabel} title (${input.platform === "youtube" ? "6–14 words, under 85 characters so it fits YouTube Shorts cleanly" : "8–20 words"}, natural human creator voice, optional 1–2 fitting emojis, NO hashtags inside the title).
3. EXACTLY 25 REAL WORKING HASHTAGS:
   - Use ONLY real hashtags people actually search and follow on ${platformShort} (no weird invented 5-word tags).
   - Mix cleanly:
     - 4–8 "entity" hashtags (people, nicknames, podcast/channel names, companies/brands detected in the video)
     - 6–8 "trending" hashtags (prefer relevant tags from the live Apify pool above!)
     - 6–8 "niche" hashtags (exact topic/emotion/category of this clip)
     - 3–5 "broad" discovery hashtags (${input.platform === "youtube" ? "#shorts, #youtubeshorts, #viralshorts, #podcastclips" : "#fyp, #reels, #podcastclips"}, etc.)
   - Every hashtag must start with # and contain only letters/numbers (no spaces or punctuation).

Return strict JSON matching this exact shape:
{
  "title": "...",
  "detected_entities": ["Entity 1", "Entity 2"],
  "hashtags": [
    { "tag": "#example", "category": "entity" }
  ]
}`;

      const runGemini = async (model: string) =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
          },
        });

      let response;
      let lastSocialErr: unknown;
      for (const candidateModel of modelsToTry) {
        try {
          response = await runGemini(candidateModel);
          break;
        } catch (err) {
          lastSocialErr = err;
        }
      }
      if (!response) {
        throw lastSocialErr ?? new Error("Gemini social copy generation failed.");
      }

      const rawText = (response.text ?? "").trim();
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          title?: string;
          detected_entities?: unknown;
          hashtags?: unknown;
        };

        if (typeof parsed.title === "string" && parsed.title.trim()) {
          // Strip any stray trailing hashtags Gemini accidentally left in the title
          aiTitle = parsed.title
            .replace(/(?:\s+#[a-zA-Z0-9_]+)+$/g, "")
            .trim();
        }

        if (Array.isArray(parsed.detected_entities)) {
          const fromAi = parsed.detected_entities
            .filter((e): e is string => typeof e === "string" && e.trim().length >= 2)
            .map((e) => e.trim());
          detectedEntities = Array.from(
            new Set([...fromAi, ...quickEntities])
          ).slice(0, 10);
        }

        if (Array.isArray(parsed.hashtags)) {
          aiHashtags = parsed.hashtags
            .map((item) => {
              if (typeof item === "string") {
                return { tag: item, category: "niche" };
              }
              if (item && typeof item === "object") {
                const obj = item as Record<string, unknown>;
                return {
                  tag: String(obj.tag ?? obj.hashtag ?? ""),
                  category: String(obj.category ?? "niche"),
                };
              }
              return null;
            })
            .filter(
              (x): x is { tag: string; category: string } =>
                Boolean(x && x.tag.trim().length >= 2)
            );
        }
      }
    } catch {
      // Graceful fallback to deterministic entity + Apify + platform hashtags
    }
  }

  const finalHashtags = finalizeHashtagsTo25({
    aiHashtags,
    detectedEntities,
    apifySignals: apifyLookup.hashtags,
    platform: input.platform,
    clipCategory: input.clipCategory,
    isPodcast,
  });

  const apifyVerifiedCount = finalHashtags.filter((h) => h.verifiedByApify).length;

  return {
    platform: input.platform,
    title: aiTitle,
    hashtags: finalHashtags,
    detectedEntities,
    apifyActorsUsed: apifyLookup.actorsUsed,
    apifyVerifiedCount,
    cachedFromApify: apifyLookup.fromCache,
    sourceChannelName: effectiveChannelName,
  };
}
