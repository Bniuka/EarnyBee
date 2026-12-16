import assert from "node:assert/strict";
import test from "node:test";
import { getClipDownloadFilename } from "../filename";

test("uses clip title with .mp4 extension", () => {
  assert.equal(
    getClipDownloadFilename("Why Most People Fail at 25"),
    "Why Most People Fail at 25.mp4"
  );
});

test("does not duplicate .mp4 extension", () => {
  assert.equal(
    getClipDownloadFilename("My Viral Clip.MP4"),
    "My Viral Clip.mp4"
  );
});

test("strips illegal filesystem and header characters", () => {
  assert.equal(
    getClipDownloadFilename('How to: Win <Big> / "Fast"? | *Now*;'),
    "How to Win Big Fast Now.mp4"
  );
});

test("falls back when title is null, empty, or only punctuation", () => {
  assert.equal(getClipDownloadFilename(null), "earnybee-clip.mp4");
  assert.equal(getClipDownloadFilename("   "), "earnybee-clip.mp4");
  assert.equal(getClipDownloadFilename("...///..."), "earnybee-clip.mp4");
  assert.equal(
    getClipDownloadFilename("", "earnybee-instagram-clip"),
    "earnybee-instagram-clip.mp4"
  );
});

test("truncates very long titles to 100 characters before extension", () => {
  const longTitle = "a".repeat(150);
  const result = getClipDownloadFilename(longTitle);
  assert.equal(result, `${"a".repeat(100)}.mp4`);
});
