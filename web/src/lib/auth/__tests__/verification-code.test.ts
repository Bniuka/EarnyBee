import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildVerificationCodeEmailContent } from "../../email/resend";
import {
  generateFourDigitCode,
  hashVerificationCode,
  normalizeEmail,
  verifyCodeHashEqual,
} from "../verification-code";

describe("4-digit email verification code utilities", () => {
  it("generates strictly 4-digit numeric codes", () => {
    for (let i = 0; i < 50; i++) {
      const code = generateFourDigitCode();
      assert.match(code, /^\d{4}$/);
    }
  });

  it("normalizes email case and whitespace consistently", () => {
    assert.equal(normalizeEmail("  Creator@EarnyBee.COM "), "creator@earnybee.com");
  });

  it("hashes codes deterministically per user/email and verifies with timing-safe comparison", () => {
    const h1 = hashVerificationCode("user-1", "Test@EarnyBee.com", "4829");
    const h2 = hashVerificationCode("user-1", "test@earnybee.com ", "4829");
    const wrongCode = hashVerificationCode("user-1", "test@earnybee.com", "4828");
    const wrongUser = hashVerificationCode("user-2", "test@earnybee.com", "4829");

    assert.equal(h1, h2);
    assert.equal(verifyCodeHashEqual(h1, h2), true);
    assert.equal(verifyCodeHashEqual(h1, wrongCode), false);
    assert.equal(verifyCodeHashEqual(h1, wrongUser), false);
    assert.equal(verifyCodeHashEqual(h1, "not-valid-hex"), false);
  });

  it("renders cinematic HTML email with animated earnybee.com hero, 4 digit tiles, escaped name, and zero supabase.co links", () => {
    const email = buildVerificationCodeEmailContent({
      to: "creator@example.com",
      code: "4829",
      firstName: "Alex <script>",
      expiresInMinutes: 10,
    });

    assert.equal(email.subject, "4829 is your EarnyBee verification code");
    assert.match(email.html, /https:\/\/www\.earnybee\.com\/email\/earnybee-verify-hero\.gif/);
    assert.match(email.html, /Alex &lt;script&gt;/);
    assert.doesNotMatch(email.html, /<script>/i);
    assert.doesNotMatch(email.html, /supabase\.co/i);
    assert.doesNotMatch(email.text, /supabase\.co/i);
    assert.match(email.html, /Quick copy:.*4829/);
    assert.match(email.text, /4829/);
  });
});
