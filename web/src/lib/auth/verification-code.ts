import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  sendPasswordResetCodeEmail,
  sendVerificationCodeEmail,
} from "@/lib/email/resend";

export const VERIFICATION_CODE_LENGTH = 4;
export const VERIFICATION_CODE_TTL_MINUTES = 10;
export const VERIFICATION_CODE_MAX_ATTEMPTS = 5;
export const VERIFICATION_RESEND_COOLDOWN_SECONDS = 45;
export const VERIFICATION_MAX_CODES_PER_HOUR = 6;
export const PASSWORD_RESET_STORAGE_PREFIX = "pwdreset:";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function passwordResetStorageKey(email: string): string {
  return `${PASSWORD_RESET_STORAGE_PREFIX}${normalizeEmail(email)}`;
}

export function generateFourDigitCode(): string {
  return crypto.randomInt(0, 10000).toString().padStart(4, "0");
}

function getOtpHmacSecret(): string {
  const secret =
    process.env.EMAIL_OTP_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    "earnybee-dev-otp-secret";
  return secret;
}

export function hashVerificationCode(
  userId: string,
  email: string,
  code: string
): string {
  const payload = `${userId}:${normalizeEmail(email)}:${code.trim()}`;
  return crypto
    .createHmac("sha256", getOtpHmacSecret())
    .update(payload)
    .digest("hex");
}

export function hashPasswordResetCode(
  userId: string,
  email: string,
  code: string
): string {
  const payload = `password_reset:${userId}:${normalizeEmail(email)}:${code.trim()}`;
  return crypto
    .createHmac("sha256", getOtpHmacSecret())
    .update(payload)
    .digest("hex");
}

export function verifyCodeHashEqual(expectedHex: string, candidateHex: string): boolean {
  try {
    const a = Buffer.from(expectedHex, "hex");
    const b = Buffer.from(candidateHex, "hex");
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export interface AuthUserLookup {
  id: string;
  email: string;
  emailConfirmedAt: string | null;
  firstName: string | null;
}

export async function findAuthUserByEmail(
  adminSupabase: SupabaseClient,
  email: string
): Promise<AuthUserLookup | null> {
  const normalized = normalizeEmail(email);
  const { data, error } = await adminSupabase.rpc("find_auth_user_by_email", {
    p_email: normalized,
  });

  if (error) {
    throw new Error(
      `Failed to look up user account: ${error.message}`
    );
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.id) return null;

  return {
    id: String(row.id),
    email: String(row.email ?? normalized),
    emailConfirmedAt: row.email_confirmed_at
      ? String(row.email_confirmed_at)
      : null,
    firstName: row.first_name ? String(row.first_name) : null,
  };
}

export interface SendCodeResult {
  sent: boolean;
  cooldownSeconds?: number;
  errorCode?: "COOLDOWN" | "RATE_LIMITED" | "SEND_FAILED";
  message: string;
}

export async function createAndSendVerificationCode(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    email: string;
    firstName?: string | null;
    bypassCooldown?: boolean;
  }
): Promise<SendCodeResult> {
  const normalizedEmail = normalizeEmail(input.email);
  const now = new Date();
  const oneHourAgoIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

  // Check recent codes for cooldown & hourly spam protection
  const { data: recentCodes, error: recentErr } = await adminSupabase
    .from("email_verification_codes")
    .select("id, created_at")
    .eq("email", normalizedEmail)
    .gte("created_at", oneHourAgoIso)
    .order("created_at", { ascending: false })
    .limit(VERIFICATION_MAX_CODES_PER_HOUR + 1);

  if (recentErr) {
    throw new Error(
      `Verification table unavailable (run migration 20261216000001_add_email_verification_codes.sql): ${recentErr.message}`
    );
  }

  if (recentCodes && recentCodes.length >= VERIFICATION_MAX_CODES_PER_HOUR) {
    return {
      sent: false,
      errorCode: "RATE_LIMITED",
      message:
        "Too many verification codes sent to this email. Please wait a bit before requesting another.",
    };
  }

  if (!input.bypassCooldown && recentCodes && recentCodes.length > 0) {
    const lastCreatedMs = new Date(recentCodes[0].created_at).getTime();
    const elapsedSeconds = Math.floor((now.getTime() - lastCreatedMs) / 1000);
    if (elapsedSeconds < VERIFICATION_RESEND_COOLDOWN_SECONDS) {
      const waitSec = VERIFICATION_RESEND_COOLDOWN_SECONDS - elapsedSeconds;
      return {
        sent: false,
        cooldownSeconds: waitSec,
        errorCode: "COOLDOWN",
        message: `Please wait ${waitSec}s before requesting a new code.`,
      };
    }
  }

  const code = generateFourDigitCode();
  const codeHash = hashVerificationCode(input.userId, normalizedEmail, code);
  const expiresAtIso = new Date(
    now.getTime() + VERIFICATION_CODE_TTL_MINUTES * 60 * 1000
  ).toISOString();

  // Invalidate any prior unconsumed codes for this user/email
  await adminSupabase
    .from("email_verification_codes")
    .update({ consumed_at: now.toISOString() })
    .eq("email", normalizedEmail)
    .is("consumed_at", null);

  const { data: inserted, error: insertErr } = await adminSupabase
    .from("email_verification_codes")
    .insert({
      user_id: input.userId,
      email: normalizedEmail,
      code_hash: codeHash,
      attempts: 0,
      max_attempts: VERIFICATION_CODE_MAX_ATTEMPTS,
      expires_at: expiresAtIso,
    })
    .select("id")
    .single();

  if (insertErr || !inserted) {
    throw new Error(
      `Could not store verification code: ${insertErr?.message ?? "Unknown error"}`
    );
  }

  try {
    await sendVerificationCodeEmail({
      to: normalizedEmail,
      code,
      firstName: input.firstName,
      expiresInMinutes: VERIFICATION_CODE_TTL_MINUTES,
    });
  } catch (err) {
    // Clean up unsent code row so user isn't blocked by cooldown on retry
    await adminSupabase
      .from("email_verification_codes")
      .delete()
      .eq("id", inserted.id);

    return {
      sent: false,
      errorCode: "SEND_FAILED",
      message:
        err instanceof Error
          ? err.message
          : "Could not send verification email via Resend.",
    };
  }

  return {
    sent: true,
    cooldownSeconds: VERIFICATION_RESEND_COOLDOWN_SECONDS,
    message: `We sent a 4-digit verification code to ${normalizedEmail}.`,
  };
}

export interface VerifyCodeResult {
  ok: boolean;
  userId?: string;
  errorCode?:
    | "CODE_NOT_FOUND"
    | "CODE_EXPIRED"
    | "TOO_MANY_ATTEMPTS"
    | "INVALID_CODE"
    | "CONFIRM_FAILED";
  attemptsRemaining?: number;
  message: string;
}

export async function verifyEmailCode(
  adminSupabase: SupabaseClient,
  input: {
    email: string;
    code: string;
  }
): Promise<VerifyCodeResult> {
  const normalizedEmail = normalizeEmail(input.email);
  const cleanCode = input.code.trim();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: record, error } = await adminSupabase
    .from("email_verification_codes")
    .select("id, user_id, email, code_hash, attempts, max_attempts, expires_at")
    .eq("email", normalizedEmail)
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to verify code: ${error.message}`);
  }

  if (!record) {
    return {
      ok: false,
      errorCode: "CODE_NOT_FOUND",
      message: "No active verification code found. Please request a new 4-digit code.",
    };
  }

  if (new Date(record.expires_at).getTime() <= now.getTime()) {
    await adminSupabase
      .from("email_verification_codes")
      .update({ consumed_at: nowIso })
      .eq("id", record.id);

    return {
      ok: false,
      errorCode: "CODE_EXPIRED",
      message: "This code has expired. Click Resend code to get a fresh 4-digit code.",
    };
  }

  if (record.attempts >= record.max_attempts) {
    await adminSupabase
      .from("email_verification_codes")
      .update({ consumed_at: nowIso })
      .eq("id", record.id);

    return {
      ok: false,
      errorCode: "TOO_MANY_ATTEMPTS",
      attemptsRemaining: 0,
      message: "Too many incorrect attempts. Please request a new 4-digit code.",
    };
  }

  const candidateHash = hashVerificationCode(
    record.user_id,
    normalizedEmail,
    cleanCode
  );
  const isMatch = verifyCodeHashEqual(record.code_hash, candidateHash);

  if (!isMatch) {
    const nextAttempts = record.attempts + 1;
    const locked = nextAttempts >= record.max_attempts;
    await adminSupabase
      .from("email_verification_codes")
      .update({
        attempts: nextAttempts,
        ...(locked ? { consumed_at: nowIso } : {}),
      })
      .eq("id", record.id);

    const remaining = Math.max(0, record.max_attempts - nextAttempts);
    return {
      ok: false,
      errorCode: locked ? "TOO_MANY_ATTEMPTS" : "INVALID_CODE",
      attemptsRemaining: remaining,
      message: locked
        ? "Too many incorrect attempts. Please request a new 4-digit code."
        : `Invalid code. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} remaining.`,
    };
  }

  // Mark code consumed atomically (only if still unconsumed)
  const { data: consumedRow, error: consumeErr } = await adminSupabase
    .from("email_verification_codes")
    .update({ consumed_at: nowIso })
    .eq("id", record.id)
    .is("consumed_at", null)
    .select("id")
    .maybeSingle();

  if (consumeErr || !consumedRow) {
    return {
      ok: false,
      errorCode: "CODE_NOT_FOUND",
      message: "This code was already used. Please sign in or request a new code.",
    };
  }

  // Confirm user's email in Supabase Auth (sets auth.users.email_confirmed_at)
  const { error: confirmErr } = await adminSupabase.auth.admin.updateUserById(
    record.user_id,
    { email_confirm: true }
  );

  if (confirmErr) {
    return {
      ok: false,
      errorCode: "CONFIRM_FAILED",
      message: `Code verified, but account confirmation failed: ${confirmErr.message}`,
    };
  }

  // Unlock free monthly credits immediately (idempotent, non-fatal)
  try {
    const freeMonthlyCredits = Number(process.env.FREE_MONTHLY_CREDITS ?? 400);
    await adminSupabase.rpc("grant_monthly_credits", {
      p_user_id: record.user_id,
      p_amount: Number.isFinite(freeMonthlyCredits) && freeMonthlyCredits > 0 ? freeMonthlyCredits : 400,
      p_require_verified_email: true,
    });
  } catch {
    // Non-fatal: credits are also granted on first balance read
  }

  // Mark affiliate referral email_verified_at if present (non-fatal)
  try {
    await adminSupabase
      .from("affiliate_referrals")
      .update({ email_verified_at: nowIso })
      .eq("referred_user_id", record.user_id)
      .is("email_verified_at", null);
  } catch {
    // Non-fatal
  }

  return {
    ok: true,
    userId: record.user_id,
    message: "Email verified! Your 400 free monthly credits are unlocked.",
  };
}

export async function createAndSendPasswordResetCode(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    email: string;
    firstName?: string | null;
    bypassCooldown?: boolean;
  }
): Promise<SendCodeResult> {
  const normalizedEmail = normalizeEmail(input.email);
  const storageKey = passwordResetStorageKey(normalizedEmail);
  const now = new Date();
  const oneHourAgoIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

  const { data: recentCodes, error: recentErr } = await adminSupabase
    .from("email_verification_codes")
    .select("id, created_at")
    .eq("email", storageKey)
    .gte("created_at", oneHourAgoIso)
    .order("created_at", { ascending: false })
    .limit(VERIFICATION_MAX_CODES_PER_HOUR + 1);

  if (recentErr) {
    throw new Error(
      `Verification table unavailable (run migration 20261216000001_add_email_verification_codes.sql): ${recentErr.message}`
    );
  }

  if (recentCodes && recentCodes.length >= VERIFICATION_MAX_CODES_PER_HOUR) {
    return {
      sent: false,
      errorCode: "RATE_LIMITED",
      message:
        "Too many password reset codes sent to this email. Please wait a bit before requesting another.",
    };
  }

  if (!input.bypassCooldown && recentCodes && recentCodes.length > 0) {
    const lastCreatedMs = new Date(recentCodes[0].created_at).getTime();
    const elapsedSeconds = Math.floor((now.getTime() - lastCreatedMs) / 1000);
    if (elapsedSeconds < VERIFICATION_RESEND_COOLDOWN_SECONDS) {
      const waitSec = VERIFICATION_RESEND_COOLDOWN_SECONDS - elapsedSeconds;
      return {
        sent: false,
        cooldownSeconds: waitSec,
        errorCode: "COOLDOWN",
        message: `Please wait ${waitSec}s before requesting a new reset code.`,
      };
    }
  }

  const code = generateFourDigitCode();
  const codeHash = hashPasswordResetCode(input.userId, normalizedEmail, code);
  const expiresAtIso = new Date(
    now.getTime() + VERIFICATION_CODE_TTL_MINUTES * 60 * 1000
  ).toISOString();

  // Invalidate any prior unconsumed password reset codes for this email
  await adminSupabase
    .from("email_verification_codes")
    .update({ consumed_at: now.toISOString() })
    .eq("email", storageKey)
    .is("consumed_at", null);

  const { data: inserted, error: insertErr } = await adminSupabase
    .from("email_verification_codes")
    .insert({
      user_id: input.userId,
      email: storageKey,
      code_hash: codeHash,
      attempts: 0,
      max_attempts: VERIFICATION_CODE_MAX_ATTEMPTS,
      expires_at: expiresAtIso,
    })
    .select("id")
    .single();

  if (insertErr || !inserted) {
    throw new Error(
      `Could not store password reset code: ${insertErr?.message ?? "Unknown error"}`
    );
  }

  try {
    await sendPasswordResetCodeEmail({
      to: normalizedEmail,
      code,
      firstName: input.firstName,
      expiresInMinutes: VERIFICATION_CODE_TTL_MINUTES,
    });
  } catch (err) {
    // Clean up unsent code row so user isn't blocked by cooldown on retry
    await adminSupabase
      .from("email_verification_codes")
      .delete()
      .eq("id", inserted.id);

    return {
      sent: false,
      errorCode: "SEND_FAILED",
      message:
        err instanceof Error
          ? err.message
          : "Could not send password reset email via Resend.",
    };
  }

  return {
    sent: true,
    cooldownSeconds: VERIFICATION_RESEND_COOLDOWN_SECONDS,
    message: `We sent a 4-digit password reset code to ${normalizedEmail}.`,
  };
}

export interface ResetPasswordResult {
  ok: boolean;
  userId?: string;
  errorCode?:
    | "CODE_NOT_FOUND"
    | "CODE_EXPIRED"
    | "TOO_MANY_ATTEMPTS"
    | "INVALID_CODE"
    | "UPDATE_FAILED";
  attemptsRemaining?: number;
  message: string;
}

export async function verifyAndResetPasswordWithCode(
  adminSupabase: SupabaseClient,
  input: {
    email: string;
    code: string;
    newPassword: string;
  }
): Promise<ResetPasswordResult> {
  const normalizedEmail = normalizeEmail(input.email);
  const storageKey = passwordResetStorageKey(normalizedEmail);
  const cleanCode = input.code.trim();
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: record, error } = await adminSupabase
    .from("email_verification_codes")
    .select("id, user_id, email, code_hash, attempts, max_attempts, expires_at")
    .eq("email", storageKey)
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to verify reset code: ${error.message}`);
  }

  if (!record) {
    return {
      ok: false,
      errorCode: "CODE_NOT_FOUND",
      message: "No active reset code found. Please request a new 4-digit code.",
    };
  }

  if (new Date(record.expires_at).getTime() <= now.getTime()) {
    await adminSupabase
      .from("email_verification_codes")
      .update({ consumed_at: nowIso })
      .eq("id", record.id);

    return {
      ok: false,
      errorCode: "CODE_EXPIRED",
      message: "This reset code has expired. Request a fresh 4-digit code.",
    };
  }

  if (record.attempts >= record.max_attempts) {
    await adminSupabase
      .from("email_verification_codes")
      .update({ consumed_at: nowIso })
      .eq("id", record.id);

    return {
      ok: false,
      errorCode: "TOO_MANY_ATTEMPTS",
      attemptsRemaining: 0,
      message: "Too many incorrect attempts. Please request a new 4-digit code.",
    };
  }

  const candidateHash = hashPasswordResetCode(
    record.user_id,
    normalizedEmail,
    cleanCode
  );
  const isMatch = verifyCodeHashEqual(record.code_hash, candidateHash);

  if (!isMatch) {
    const nextAttempts = record.attempts + 1;
    const locked = nextAttempts >= record.max_attempts;
    await adminSupabase
      .from("email_verification_codes")
      .update({
        attempts: nextAttempts,
        ...(locked ? { consumed_at: nowIso } : {}),
      })
      .eq("id", record.id);

    const remaining = Math.max(0, record.max_attempts - nextAttempts);
    return {
      ok: false,
      errorCode: locked ? "TOO_MANY_ATTEMPTS" : "INVALID_CODE",
      attemptsRemaining: remaining,
      message: locked
        ? "Too many incorrect attempts. Please request a new 4-digit code."
        : `Invalid code. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} remaining.`,
    };
  }

  // Atomically mark code consumed before updating password
  const { data: consumedRow, error: consumeErr } = await adminSupabase
    .from("email_verification_codes")
    .update({ consumed_at: nowIso })
    .eq("id", record.id)
    .is("consumed_at", null)
    .select("id")
    .maybeSingle();

  if (consumeErr || !consumedRow) {
    return {
      ok: false,
      errorCode: "CODE_NOT_FOUND",
      message: "This reset code was already used. Please request a new code.",
    };
  }

  // Update the user's password (and confirm email since inbox ownership was just proven)
  const { error: updateErr } = await adminSupabase.auth.admin.updateUserById(
    record.user_id,
    {
      password: input.newPassword,
      email_confirm: true,
    }
  );

  if (updateErr) {
    return {
      ok: false,
      errorCode: "UPDATE_FAILED",
      message: `Code verified, but updating your password failed: ${updateErr.message}`,
    };
  }

  return {
    ok: true,
    userId: record.user_id,
    message: "Password updated! Signing you into EarnyBee Studio...",
  };
}
