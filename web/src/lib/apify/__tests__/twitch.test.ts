import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isTwitchUrl, parseTwitchUrl } from "../../twitch";
import { classifyTwitchAccessError, TwitchAccessError } from "../errors";
import {
  DEFAULT_TWITCH_METADATA_ACTOR,
  DEFAULT_TWITCH_TRANSCRIPT_ACTOR,
  buildTwitchActorInput,
  parseTwitchActorItem,
  selectTwitchHypeWindows,
} from "../twitch";
import { createViralMontageSchema } from "../../viral-montage/types";

describe("Twitch URL parser & validator", () => {
  it("parses standard, mobile, and channel-prefixed Twitch VOD URLs", () => {
    const standard = parseTwitchUrl("https://www.twitch.tv/videos/2964358650?t=01h12m00s");
    assert.deepEqual(standard, {
      kind: "vod",
      videoId: "2964358650",
      channelHint: null,
      canonicalUrl: "https://www.twitch.tv/videos/2964358650",
    });

    const mobile = parseTwitchUrl("https://m.twitch.tv/videos/2964358650");
    assert.equal(mobile?.kind, "vod");
    assert.equal(mobile?.videoId, "2964358650");
    assert.equal(mobile?.canonicalUrl, "https://www.twitch.tv/videos/2964358650");

    const channelVideo = parseTwitchUrl("https://www.twitch.tv/KaiCenat/video/2964358650");
    assert.deepEqual(channelVideo, {
      kind: "vod",
      videoId: "2964358650",
      channelHint: "kaicenat",
      canonicalUrl: "https://www.twitch.tv/videos/2964358650",
    });
  });

  it("parses clips.twitch.tv and channel clip URLs", () => {
    const slug = "ShinyShortJayAMPTropPunch-fBBwcBMKLJAaNZJt";
    const channelClip = parseTwitchUrl(`https://www.twitch.tv/ThePrimeagen/clip/${slug}?filter=clips`);
    assert.deepEqual(channelClip, {
      kind: "clip",
      videoId: slug,
      channelHint: "theprimeagen",
      canonicalUrl: `https://www.twitch.tv/theprimeagen/clip/${slug}`,
    });

    const shortClip = parseTwitchUrl(`https://clips.twitch.tv/${slug}`);
    assert.deepEqual(shortClip, {
      kind: "clip",
      videoId: slug,
      channelHint: null,
      canonicalUrl: `https://clips.twitch.tv/${slug}`,
    });

    const embedClip = parseTwitchUrl(`https://clips.twitch.tv/embed?clip=${slug}&parent=example.com`);
    assert.equal(embedClip?.kind, "clip");
    assert.equal(embedClip?.videoId, slug);
  });

  it("rejects live channel homepages, YouTube URLs, and invalid strings", () => {
    assert.equal(parseTwitchUrl("https://www.twitch.tv/kaicenat"), null);
    assert.equal(parseTwitchUrl("https://www.twitch.tv/directory/game/Just%20Chatting"), null);
    assert.equal(parseTwitchUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
    assert.equal(parseTwitchUrl("not-a-url"), null);
    assert.equal(isTwitchUrl("https://www.twitch.tv/videos/2964358650"), true);
    assert.equal(isTwitchUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), false);
  });
});

describe("Apify Twitch actors — input builder, output normalization & access errors", () => {
  it("builds verified input schema for stackrelay/twitch-vod-transcript", () => {
    const input = buildTwitchActorInput(
      DEFAULT_TWITCH_TRANSCRIPT_ACTOR,
      "https://www.twitch.tv/videos/2964358650",
      { language: "en", maxDurationMinutes: 90 }
    );
    assert.deepEqual(input.videoUrls, ["https://www.twitch.tv/videos/2964358650"]);
    assert.equal(input.startMinute, 0);
    assert.equal(input.maxDurationMinutes, 90);
    assert.equal(input.language, "en");
    assert.deepEqual(input.proxyConfiguration, {
      useApifyProxy: true,
      apifyProxyGroups: [],
    });
  });

  it("builds verified input schema for khadinakbar/twitch-videos-scraper", () => {
    const input = buildTwitchActorInput(
      DEFAULT_TWITCH_METADATA_ACTOR,
      "https://www.twitch.tv/videos/2964358650"
    );
    assert.deepEqual(input.videoUrls, ["https://www.twitch.tv/videos/2964358650"]);
    assert.equal(input.maxTotalVideos, 1);
  });

  it("normalizes stackrelay/twitch-vod-transcript output with VOD-absolute segments", () => {
    const parsed = parseTwitchActorItem({
      id: "twitch_vod_2964358650",
      source_url: "https://www.twitch.tv/videos/2964358650",
      platform: "twitch",
      type: "vod",
      title: "Casey Muratori Teaches Me Game Programming",
      streamer: "ThePrimeagen",
      game: "Software and Game Development",
      thumbnail: "https://static-cdn.jtvnw.net/cf_vods/thumb0-%{width}x%{height}.jpg",
      duration_seconds: 8390,
      truncated: false,
      language: "en",
      segments: [
        { start: 1800.0, end: 1804.2, text: "And so then I had an AI summarize the code." },
        { start: 1804.2, end: 1809.5, text: "Look how fast that ran." },
      ],
    });

    assert.equal(parsed.accessError, null);
    assert.equal(parsed.metadata.title, "Casey Muratori Teaches Me Game Programming");
    assert.equal(parsed.metadata.channel, "ThePrimeagen");
    assert.equal(parsed.metadata.duration, 8390);
    assert.equal(
      parsed.metadata.thumbnail,
      "https://static-cdn.jtvnw.net/cf_vods/thumb0-640x360.jpg"
    );
    assert.equal(parsed.segments.length, 2);
    assert.equal(parsed.segments[0]!.start, 1800);
    assert.equal(parsed.segments[0]!.end, 1804.2);
  });

  it("normalizes khadinakbar/twitch-videos-scraper metadata record", () => {
    const parsed = parseTwitchActorItem({
      title: "SWEATGOD SUBATHON DAY 2",
      videoUrl: "https://www.twitch.tv/videos/2959272232",
      durationSeconds: 3600,
      gameName: "Cooking",
      channelDisplayName: "SweatGod",
      language: "en",
      thumbnailUrl: "https://static-cdn.jtvnw.net/cf_vods/thumb0-640x360.jpg",
    });

    assert.equal(parsed.metadata.title, "SWEATGOD SUBATHON DAY 2");
    assert.equal(parsed.metadata.channel, "SweatGod");
    assert.equal(parsed.metadata.game, "Cooking");
    assert.equal(parsed.metadata.duration, 3600);
    assert.equal(parsed.segments.length, 0);
  });

  it("classifies subscriber-only, live stream, and expired Twitch VOD errors clearly", () => {
    const subOnly = classifyTwitchAccessError("VOD_MANIFEST_RESTRICTED", "Subscriber-only VOD");
    assert.ok(subOnly instanceof TwitchAccessError);
    assert.equal(subOnly.code, "TWITCH_SUB_ONLY");

    const live = classifyTwitchAccessError(null, "Channel is live; cannot process live stream");
    assert.ok(live instanceof TwitchAccessError);
    assert.equal(live.code, "TWITCH_LIVE_STREAM");

    const gone = classifyTwitchAccessError(null, "VOD was not found or expired");
    assert.ok(gone instanceof TwitchAccessError);
    assert.equal(gone.code, "TWITCH_UNAVAILABLE");
  });

  it("builds verified input schema with startMinute/endMinute windows for long VODs", () => {
    const input = buildTwitchActorInput(
      DEFAULT_TWITCH_TRANSCRIPT_ACTOR,
      "https://www.twitch.tv/videos/2964129264",
      { language: "en", startMinute: 45, endMinute: 70 }
    );
    assert.deepEqual(input.videoUrls, ["https://www.twitch.tv/videos/2964129264"]);
    assert.equal(input.startMinute, 45);
    assert.equal(input.endMinute, 70);
    assert.equal(input.maxDurationMinutes, 25);
  });

  it("selects non-overlapping chat-hype windows across a 9h45m VOD with evenly spaced fallback", () => {
    const windows = selectTwitchHypeWindows(
      35_140,
      [
        { offsetSec: 800, score: 0.35 },
        { offsetSec: 900, score: 0.32 }, // overlaps first window — should be skipped
        { offsetSec: 13_900, score: 0.28 },
        { offsetSec: 28_000, score: 0.25 },
      ],
      3,
      25
    );
    assert.equal(windows.length, 3);
    assert.ok(windows[0]!.endMinute <= windows[1]!.startMinute);
    assert.ok(windows[1]!.endMinute <= windows[2]!.startMinute);
    assert.ok(windows[2]!.endMinute <= Math.ceil(35_140 / 60));

    // Empty chat fallback still produces 3 non-overlapping evenly spaced windows
    const fallback = selectTwitchHypeWindows(35_140, [], 3, 25);
    assert.equal(fallback.length, 3);
    assert.ok(fallback[0]!.endMinute <= fallback[1]!.startMinute);
  });

  it("accepts Twitch VOD & Clip sources in Viral Montage schema (including >32-char clip slugs)", () => {
    const res = createViralMontageSchema.safeParse({
      source_videos: [
        {
          source_type: "twitch",
          source_url:
            "https://www.twitch.tv/theprimeagen/clip/ShinyShortJayAMPTropPunch-fBBwcBMKLJAaNZJt",
          video_id: "ShinyShortJayAMPTropPunch-fBBwcBMKLJAaNZJt",
          title: "Casey loves this editor",
          duration_seconds: 59,
        },
      ],
      rights_confirmed: true,
    });
    assert.equal(res.success, true);
  });
});
