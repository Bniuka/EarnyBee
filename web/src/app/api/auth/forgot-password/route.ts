import { NextResponse } from "next/server";
import { z } from "zod";
import { checkPasswordResetRateLimit, getClientIp } from "@/lib/abuse/protection";
import {
  createAndSendPasswordResetCode,
  findAuthUserByEmail,
  normalizeEmail,
  VERIFICATION_RESEND_COOLDOWN_SECONDS,
} from "@/lib/auth/verification-code";
import { isResendConfigured } from "@/lib/email/resend";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
});

/**
 * POST /api/auth/forgot-password
 * Sends a 4-digit password reset code via Resend (from no-reply@earnybee.com).
 * Enforces IP rate limiting, 45s per-email cooldown, and hourly spam cap.
 * Returns a generic 200 response for unknown emails to prevent account enumeration.
 */
export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkPasswordResetRateLimit(ip);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "PASSWORD_RESET_RATE_LIMITED",
        message: `Too many password reset requests from this network. Please retry in ${rl.retryAfterSeconds}s.`,
        retryAfterSeconds: rl.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds) },
      }
    );
  }

  if (!isResendConfigured()) {
    return NextResponse.json(
      {
        error: "RESEND_NOT_CONFIGURED",
        message: "Password reset emails are not configured yet.",
      },
      { status: 503 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = forgotPasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Please enter a valid email.",
      },
      { status: 400 }
    );
  }

  let adminSupabase;
  try {
    adminSupabase = createServiceRoleSupabaseClient();
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const normalizedEmail = normalizeEmail(parsed.data.email);

  try {
    const user = await findAuthUserByEmail(adminSupabase, normalizedEmail);

    // Avoid leaking whether an email address is registered
    if (!user) {
      return NextResponse.json(
        {
          ok: true,
          email: normalizedEmail,
          cooldownSeconds: VERIFICATION_RESEND_COOLDOWN_SECONDS,
          message: `If an account exists for ${normalizedEmail}, we sent a 4-digit password reset code.`,
        },
        { status: 200 }
      );
    }

    const result = await createAndSendPasswordResetCode(adminSupabase, {
      userId: user.id,
      email: normalizedEmail,
      firstName: user.firstName,
    });

    if (!result.sent) {
      const status =
        result.errorCode === "COOLDOWN" || result.errorCode === "RATE_LIMITED"
          ? 429
          : 502;
      return NextResponse.json(
        {
          ok: false,
          error: result.errorCode ?? "SEND_FAILED",
          cooldownSeconds: result.cooldownSeconds,
          message: result.message,
        },
        { status }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        email: normalizedEmail,
        cooldownSeconds:
          result.cooldownSeconds ?? VERIFICATION_RESEND_COOLDOWN_SECONDS,
        message: result.message,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "FORGOT_PASSWORD_FAILED",
        message:
          err instanceof Error
            ? err.message
            : "Could not send password reset email.",
      },
      { status: 500 }
    );
  }
}
