import assert from "node:assert/strict";
import test from "node:test";
import { calculatePrice } from "@/lib/pricing";
import {
  createViralMontageSchema,
  mapMontageDurationToPricingTier,
  mapVibeToClipCategory,
} from "../types";

test("createViralMontageSchema validates multi-YouTube-link viral montage payload", () => {
  const parsed = createViralMontageSchema.safeParse({
    source_videos: [
      {
        source_type: "youtube",
        source_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        video_id: "dQw4w9WgXcQ",
        title: "Luxury Supercar Vlog",
        duration_seconds: 240,
      },
      {
        source_type: "youtube",
        source_url: "https://youtu.be/9bZkp7q19f0",
        video_id: "9bZkp7q19f0",
        title: "Monaco Penthouse Tour",
        duration_seconds: 310,
      },
    ],
    rights_confirmed: true,
    vibe: "luxury_money",
    clips_requested: 3,
    clip_duration_seconds: 20,
    aspect_ratio: "9:16",
    pacing: "fast",
    text_style: "classic_viral",
    resolution: "720p",
  });

  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.source_videos.length, 2);
    assert.equal(parsed.data.source_videos[0].source_type, "youtube");
    assert.equal(parsed.data.clip_duration_seconds, 20);
    assert.equal(parsed.data.vibe, "luxury_money");
  }
});

test("createViralMontageSchema rejects missing rights confirmation, empty videos, or invalid source", () => {
  const noVideos = createViralMontageSchema.safeParse({
    source_videos: [],
    rights_confirmed: true,
  });
  assert.equal(noVideos.success, false);

  const noRights = createViralMontageSchema.safeParse({
    source_videos: [
      {
        source_type: "youtube",
        source_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        duration_seconds: 120,
      },
    ],
    rights_confirmed: false,
  });
  assert.equal(noRights.success, false);

  const missingUrl = createViralMontageSchema.safeParse({
    source_videos: [{ source_type: "youtube", title: "Missing URL" }],
    rights_confirmed: true,
  });
  assert.equal(missingUrl.success, false);
});

test("viral montage duration tier & vibe mapping align with pricing engine", () => {
  assert.equal(mapMontageDurationToPricingTier(15), 20);
  assert.equal(mapMontageDurationToPricingTier(20), 20);
  assert.equal(mapMontageDurationToPricingTier(30), 40);

  const price = calculatePrice(
    {
      duration: mapMontageDurationToPricingTier(20),
      style: "premium",
      resolution: "720p",
      skipAnalysisFee: true,
    },
    3,
    0
  );
  assert.equal(price.clipsTotal, 22.5);
  assert.equal(mapVibeToClipCategory("calm_environment"), "emotional");
  assert.equal(mapVibeToClipCategory("luxury_money"), "hard_life_lesson");
  assert.equal(mapVibeToClipCategory("hustle_grind"), "hard_life_lesson");
});
