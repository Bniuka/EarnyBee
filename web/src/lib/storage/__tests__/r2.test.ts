import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createR2PresignedUrl,
  fromR2StoragePath,
  isR2StoragePath,
  toR2StoragePath,
  type R2Config,
} from "../r2";

const TEST_R2_CONFIG: R2Config = {
  accountId: "acc1234567890",
  accessKeyId: "AKIAEXAMPLEKEY",
  secretAccessKey: "secret-example-key-1234567890",
  bucketName: "earnybee-media",
  endpoint: "https://acc1234567890.r2.cloudflarestorage.com",
  publicBaseUrl: null,
};

describe("Cloudflare R2 storage helpers & SigV4 presigning", () => {
  it("normalizes r2: storage paths cleanly", () => {
    assert.equal(isR2StoragePath("r2:clips/u1/p1/c1.mp4"), true);
    assert.equal(isR2StoragePath("u1/p1/c1.mp4"), false);
    assert.equal(
      toR2StoragePath("/clips/u1/p1/c1.mp4"),
      "r2:clips/u1/p1/c1.mp4"
    );
    assert.equal(
      fromR2StoragePath("r2:sources/u1/p1/source.mp4"),
      "sources/u1/p1/source.mp4"
    );
  });

  it("generates deterministic AWS SigV4 presigned GET URLs with download attachment header", () => {
    const fixedNow = new Date("2026-12-16T12:00:00.000Z");
    const urlStr = createR2PresignedUrl({
      method: "GET",
      objectKey: "r2:clips/user-1/proj-1/clip-1.mp4",
      expiresInSeconds: 3600,
      downloadFilename: "Viral Hook.mp4",
      config: TEST_R2_CONFIG,
      now: fixedNow,
    });

    const parsed = new URL(urlStr);
    assert.equal(parsed.host, "acc1234567890.r2.cloudflarestorage.com");
    assert.equal(
      parsed.pathname,
      "/earnybee-media/clips/user-1/proj-1/clip-1.mp4"
    );
    assert.equal(parsed.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
    assert.equal(parsed.searchParams.get("X-Amz-Date"), "20261216T120000Z");
    assert.equal(parsed.searchParams.get("X-Amz-Expires"), "3600");
    assert.equal(
      parsed.searchParams.get("response-content-disposition"),
      'attachment; filename="Viral Hook.mp4"'
    );
    assert.match(
      parsed.searchParams.get("X-Amz-Signature") ?? "",
      /^[a-f0-9]{64}$/
    );
  });

  it("generates presigned PUT URLs signing content-type header", () => {
    const fixedNow = new Date("2026-12-16T12:00:00.000Z");
    const urlStr = createR2PresignedUrl({
      method: "PUT",
      objectKey: "sources/user-1/proj-1/source.mp4",
      contentType: "video/mp4",
      expiresInSeconds: 1800,
      config: TEST_R2_CONFIG,
      now: fixedNow,
    });

    const parsed = new URL(urlStr);
    assert.equal(
      parsed.searchParams.get("X-Amz-SignedHeaders"),
      "content-type;host"
    );
    assert.match(
      parsed.searchParams.get("X-Amz-Signature") ?? "",
      /^[a-f0-9]{64}$/
    );
  });
});
