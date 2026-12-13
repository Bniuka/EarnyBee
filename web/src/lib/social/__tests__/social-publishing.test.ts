import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatCompactVolume,
  normalizeHashtagToken,
} from "../apify-hashtags";
import {
  buildEntityHashtagFallbacks,
  buildFinalPostCaption,
  extractSeedKeywords,
  finalizeHashtagsTo25,
} from "../copy-generator";
import {
  decryptSecretToken,
  encryptSecretToken,
  signOAuthState,
  verifyOAuthState,
} from "../crypto";

describe("Social Media — token encryption & OAuth CSRF state", () => {
  it("encrypts and decrypts OAuth tokens round-trip with AES-256-GCM", () => {
    const raw = "EAAG_test_instagram_access_token_9876543210";
    const enc = encryptSecretToken(raw);
    assert.ok(enc.startsWith("v1:"), "Encrypted token must carry version prefix");
    assert.notEqual(enc, raw);
    assert.equal(decryptSecretToken(enc), raw);
  });

  it("signs and verifies OAuth state and rejects tampered tokens", () => {
    const state = signOAuthState({
      uid: "user-123",
      platform: "tiktok",
      nonce: "abc123",
    });
    const decoded = verifyOAuthState<{ uid: string; platform: string }>(state);
    assert.equal(decoded?.uid, "user-123");
    assert.equal(decoded?.platform, "tiktok");

    const tampered = `${state.slice(0, -3)}xxx`;
    assert.equal(verifyOAuthState(tampered), null);
  });
});

describe("Social Media — YouTube entity detection & 25 real hashtags", () => {
  it("extracts celebrity/channel entities like IShowSpeed & Impaulsive from YouTube metadata", () => {
    const { seedTerms, quickEntities } = extractSeedKeywords({
      sourceTitle: "IShowSpeed on Impaulsive Podcast - Crazy Ronaldo Story",
      sourceChannelName: "IMPAULSIVE",
      clipCategory: "funny",
      clipTitle: "IShowSpeed Loses His Mind Talking About Ronaldo",
    });

    const entityTags = buildEntityHashtagFallbacks(quickEntities, true).map(
      (h) => h.tag
    );

    assert.ok(
      entityTags.includes("#ishowspeed"),
      `Expected #ishowspeed in ${entityTags.join(", ")}`
    );
    assert.ok(
      entityTags.includes("#speed"),
      `Expected #speed in ${entityTags.join(", ")}`
    );
    assert.ok(
      entityTags.includes("#ishowspeedpodcast"),
      `Expected #ishowspeedpodcast in ${entityTags.join(", ")}`
    );
    assert.ok(
      entityTags.includes("#impaulsive"),
      `Expected #impaulsive in ${entityTags.join(", ")}`
    );
    assert.ok(seedTerms.length >= 2);
  });

  it("always produces exactly 25 unique normalized hashtags with entity & Apify signals preserved", () => {
    const tags = finalizeHashtagsTo25({
      aiHashtags: [
        { tag: "#IShowSpeed", category: "entity" },
        { tag: "#Speed", category: "entity" },
        { tag: "#IShowSpeedPodcast", category: "entity" },
        { tag: "#funny!!", category: "niche" },
        { tag: "#speed", category: "entity" }, // duplicate should be deduped
      ],
      detectedEntities: ["IShowSpeed", "Impaulsive", "Cristiano Ronaldo"],
      apifySignals: [
        {
          tag: "#podcastclips",
          postsCount: 2_400_000,
          volumeLabel: "2.4M posts",
          source: "instagram_analytics",
        },
        {
          tag: "#ishowspeed",
          postsCount: 5_100_000,
          volumeLabel: "5.1M posts",
          source: "instagram_analytics",
        },
      ],
      platform: "instagram",
      clipCategory: "funny",
      isPodcast: true,
    });

    assert.equal(tags.length, 25, "Must guarantee exactly 25 hashtags");

    const unique = new Set(tags.map((t) => t.tag));
    assert.equal(unique.size, 25, "All 25 hashtags must be unique");

    for (const item of tags) {
      assert.match(item.tag, /^#[a-z0-9_]+$/);
    }

    const speedEntry = tags.find((t) => t.tag === "#ishowspeed");
    assert.equal(speedEntry?.category, "entity");
    assert.equal(speedEntry?.verifiedByApify, true);
    assert.equal(speedEntry?.volumeLabel, "5.1M posts");

    assert.ok(tags.some((t) => t.tag === "#speed"));
    assert.ok(tags.some((t) => t.tag === "#ishowspeedpodcast"));
  });

  it("normalizes hashtags, compact volumes, and final post captions cleanly", () => {
    assert.equal(normalizeHashtagToken("  ##IShowSpeed!! "), "#ishowspeed");
    assert.equal(normalizeHashtagToken("12345"), null);
    assert.equal(formatCompactVolume(2_500_000), "2.5M");
    assert.equal(formatCompactVolume(18_400), "18.4K");

    const caption = buildFinalPostCaption("Speed could not believe this happened 😂", [
      "#speed",
      "ishowspeedpodcast",
      "#speed",
    ]);
    assert.equal(
      caption,
      "Speed could not believe this happened 😂\n\n#speed #ishowspeedpodcast"
    );
  });
});
