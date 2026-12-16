import { NextResponse } from "next/server";
import { z } from "zod";
import { checkSignupRateLimit, getClientIp } from "@/lib/abuse/protection";
import { AFFILIATE_REF_COOKIE } from "@/lib/affiliate/constants";
import { attributeUserSignupToReferral } from "@/lib/affiliate/service";
import {
  createAndSendVerificationCode,
  findAuthUserByEmail,
  normalizeEmail,
} from "@/lib/auth/verification-code";
import { isResendConfigured } from "@/lib/email/resend";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

const signupSchema = z.object({
  firstName: z
    .string()
    .trim()
    .min(1, "Please enter your first name.")
    .max(60, "First name is too long."),
  lastName: z
    .string()
    .trim()
    .min(1, "Please enter your last name.")
    .max(60, "Last name is too long."),
  email: z.string().trim().email("Please enter a valid email address."),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters long.")
    .max(128, "Password is too long."),
  referralCode: z.string().trim().max(40).optional(),
});

/**
 * POST /api/auth/signup
 * Abuse-protected signup endpoint:
 *  - Rate-limits signups per IP (`RATE_LIMIT_SIGNUPS_PER_HOUR`, default 5/hr)
 *  - When RESEND_API_KEY is configured: creates an unconfirmed Supabase user via
 *    admin API (no supabase.co confirmation link) and emails a 4-digit code via Resend.
 *  - Otherwise falls back to Supabase Auth's built-in email confirmation.
 */
export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkSignupRateLimit(ip);

  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "SIGNUP_RATE_LIMITED",
        message: `Too many signup attempts from this network. Please retry in ${rl.retryAfterSeconds}s.`,
        retryAfterSeconds: rl.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds) },
      }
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

  const parsed = signupSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid signup input.",
      },
      { status: 400 }
    );
  }

  const normalizedEmail = normalizeEmail(parsed.data.email);
  const fullName = `${parsed.data.firstName} ${parsed.data.lastName}`.trim();
  const refCode =
    parsed.data.referralCode?.trim() ||
    readCookieValue(request.headers.get("cookie"), AFFILIATE_REF_COOKIE);

  // Primary path: Resend 4-digit verification code (zero supabase.co links)
  if (isResendConfigured()) {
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

    try {
      const existing = await findAuthUserByEmail(adminSupabase, normalizedEmail);
      if (existing) {
        if (existing.emailConfirmedAt) {
          return NextResponse.json(
            {
              error: "EMAIL_ALREADY_REGISTERED",
              message:
                "An account with this email already exists. Please sign in instead.",
            },
            { status: 409 }
          );
        }

        // Existing unconfirmed account: do not overwrite password; send fresh 4-digit code
        const resendResult = await createAndSendVerificationCode(adminSupabase, {
          userId: existing.id,
          email: normalizedEmail,
          firstName: existing.firstName || parsed.data.firstName,
        });

        if (!resendResult.sent && resendResult.errorCode === "SEND_FAILED") {
          return NextResponse.json(
            { error: "EMAIL_SEND_FAILED", message: resendResult.message },
            { status: 502 }
          );
        }

        return NextResponse.json(
          {
            ok: true,
            userId: existing.id,
            email: normalizedEmail,
            emailVerified: false,
            requiresEmailVerification: true,
            verificationMethod: "otp_4",
            cooldownSeconds: resendResult.cooldownSeconds ?? 45,
            message: resendResult.sent
              ? `We sent a new 4-digit verification code to ${normalizedEmail}.`
              : resendResult.message,
          },
          { status: 200 }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error: "SIGNUP_FAILED",
          message:
            err instanceof Error
              ? err.message
              : "Could not check existing account.",
        },
        { status: 500 }
      );
    }

    const { data: created, error: createErr } =
      await adminSupabase.auth.admin.createUser({
        email: normalizedEmail,
        password: parsed.data.password,
        email_confirm: false,
        user_metadata: {
          first_name: parsed.data.firstName,
          last_name: parsed.data.lastName,
          full_name: fullName,
        },
      });

    if (createErr || !created.user) {
      return NextResponse.json(
        {
          error: "SIGNUP_FAILED",
          message: createErr?.message ?? "Could not create account.",
        },
        { status: 400 }
      );
    }

    const userId = created.user.id;

    // Send 4-digit code via Resend
    let sendResult;
    try {
      sendResult = await createAndSendVerificationCode(adminSupabase, {
        userId,
        email: normalizedEmail,
        firstName: parsed.data.firstName,
        bypassCooldown: true,
      });
    } catch (err) {
      // Roll back freshly created unconfirmed user if verification code storage fails
      await adminSupabase.auth.admin.deleteUser(userId).catch(() => {});
      return NextResponse.json(
        {
          error: "VERIFICATION_SETUP_ERROR",
          message:
            err instanceof Error
              ? err.message
              : "Could not initialize email verification.",
        },
        { status: 500 }
      );
    }

    if (!sendResult.sent) {
      await adminSupabase.auth.admin.deleteUser(userId).catch(() => {});
      return NextResponse.json(
        {
          error: "EMAIL_SEND_FAILED",
          message: sendResult.message,
        },
        { status: 502 }
      );
    }

    // Lock affiliate attribution at signup (non-fatal)
    if (refCode) {
      try {
        await attributeUserSignupToReferral(adminSupabase, {
          referredUserId: userId,
          referredEmail: normalizedEmail,
          referralCode: refCode,
          ip,
          emailVerified: false,
        });
      } catch {
        // Non-fatal: never block user signup
      }
    }

    return NextResponse.json(
      {
        ok: true,
        userId,
        email: normalizedEmail,
        emailVerified: false,
        requiresEmailVerification: true,
        verificationMethod: "otp_4",
        cooldownSeconds: sendResult.cooldownSeconds ?? 45,
        message: sendResult.message,
      },
      { status: 201 }
    );
  }

  // Fallback path when RESEND_API_KEY is not configured yet
  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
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

  const origin = new URL(request.url).origin;
  const { data, error } = await supabase.auth.signUp({
    email: normalizedEmail,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${origin}/new`,
      data: {
        first_name: parsed.data.firstName,
        last_name: parsed.data.lastName,
        full_name: fullName,
      },
    },
  });

  if (error) {
    return NextResponse.json(
      { error: "SIGNUP_FAILED", message: error.message },
      { status: 400 }
    );
  }

  const emailVerified = Boolean(data.user?.email_confirmed_at);

  if (data.user?.id && refCode) {
    try {
      const adminSupabase = createServiceRoleSupabaseClient();
      await attributeUserSignupToReferral(adminSupabase, {
        referredUserId: data.user.id,
        referredEmail: normalizedEmail,
        referralCode: refCode,
        ip,
        emailVerified,
      });
    } catch {
      // Non-fatal: never block user signup
    }
  }

  return NextResponse.json(
    {
      ok: true,
      userId: data.user?.id ?? null,
      email: normalizedEmail,
      emailVerified,
      requiresEmailVerification: !emailVerified,
      verificationMethod: "supabase_link",
      message: emailVerified
        ? "Account created! Your 400 free monthly credits are ready."
        : "Account created! Verify your email address to unlock your 400 free monthly credits.",
    },
    { status: 201 }
  );
}
