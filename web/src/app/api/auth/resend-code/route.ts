import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createAndSendVerificationCode,
  findAuthUserByEmail,
  normalizeEmail,
  VERIFICATION_RESEND_COOLDOWN_SECONDS,
} from "@/lib/auth/verification-code";
import { isResendConfigured } from "@/lib/email/resend";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

const resendSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
});

/**
 * POST /api/auth/resend-code
 * Generates and emails a fresh 4-digit verification code via Resend
 * (enforces 45s cooldown and hourly spam limit).
 */
export async function POST(request: Request) {
  if (!isResendConfigured()) {
    return NextResponse.json(
      {
        error: "RESEND_NOT_CONFIGURED",
        message: "Email verification codes are not configured yet.",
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

  const parsed = resendSchema.safeParse(rawBody);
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

    // Avoid leaking whether an arbitrary email exists
    if (!user) {
      return NextResponse.json(
        {
          ok: true,
          cooldownSeconds: VERIFICATION_RESEND_COOLDOWN_SECONDS,
          message:
            "If an unverified account exists for this email, a fresh 4-digit code has been sent.",
        },
        { status: 200 }
      );
    }

    if (user.emailConfirmedAt) {
      return NextResponse.json(
        {
          error: "ALREADY_VERIFIED",
          message: "This email is already verified. Please sign in.",
        },
        { status: 400 }
      );
    }

    const result = await createAndSendVerificationCode(adminSupabase, {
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
          error: result.errorCode ?? "RESEND_FAILED",
          cooldownSeconds: result.cooldownSeconds,
          message: result.message,
        },
        { status }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        cooldownSeconds:
          result.cooldownSeconds ?? VERIFICATION_RESEND_COOLDOWN_SECONDS,
        message: result.message,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "RESEND_FAILED",
        message:
          err instanceof Error
            ? err.message
            : "Could not resend verification code.",
      },
      { status: 500 }
    );
  }
}
