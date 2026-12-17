import assert from "node:assert/strict";
import test from "node:test";
import { calculatePrice } from "@/lib/pricing";
import {
  createViralMontageSchema,
  mapMontageDurationToPricingTier,
  mapVibeToClipCategory,
} from "../types";

test("createViralMontageSchema validates multi-video viral montage payload", () => {
  const parsed = createViralMontageSchema.safeParse({
    source_videos: [
      {
        storage_path: "user-1/montage/1_car.mp4",
        filename: "car.mp4",
        duration_seconds: 18,
      },
      {
        storage_path: "user-1/montage/2_watch.mp4",
        filename: "watch.mp4",
        duration_seconds: 24,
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
    assert.equal(parsed.data.clip_duration_seconds, 20);
    assert.equal(parsed.data.vibe, "luxury_money");
  }
});

test("createViralMontageSchema rejects missing rights confirmation or empty videos", () => {
  const noVideos = createViralMontageSchema.safeParse({
    source_videos: [],
    rights_confirmed: true,
  });
  assert.equal(noVideos.success, false);

  const noRights = createViralMontageSchema.safeParse({
    source_videos: [
      { storage_path: "u/a.mp4", filename: "a.mp4", duration_seconds: 15 },
    ],
    rights_confirmed: false,
  });
  assert.equal(noRights.success, false);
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
  assert.equal(mapVibeToClipCategory("luxury_money"), "exciting");
  assert.equal(mapVibeToClipCategory("hustle_grind"), "hard_life_lesson");
});
