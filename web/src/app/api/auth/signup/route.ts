import { NextResponse } from "next/server";
import { z } from "zod";
import { checkSignupRateLimit, getClientIp } from "@/lib/abuse/protection";
import { AFFILIATE_REF_COOKIE } from "@/lib/affiliate/constants";
import { attributeUserSignupToReferral } from "@/lib/affiliate/service";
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
 *  - Triggers email verification via Supabase Auth (free monthly credits are
 *    only granted by Postgres `grant_monthly_credits` after `email_confirmed_at` is set)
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

  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const origin = new URL(request.url).origin;
  const fullName = `${parsed.data.firstName} ${parsed.data.lastName}`.trim();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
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

  // Lock affiliate attribution at signup (non-fatal if affiliate migration not yet applied)
  const refCode =
    parsed.data.referralCode?.trim() ||
    readCookieValue(request.headers.get("cookie"), AFFILIATE_REF_COOKIE);
  if (data.user?.id && refCode) {
    try {
      const adminSupabase = createServiceRoleSupabaseClient();
      await attributeUserSignupToReferral(adminSupabase, {
        referredUserId: data.user.id,
        referredEmail: parsed.data.email,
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
      emailVerified,
      requiresEmailVerification: !emailVerified,
      message: emailVerified
        ? "Account created! Your 100 free monthly credits are ready."
        : "Account created! Verify your email address to unlock your 100 free monthly credits.",
    },
    { status: 201 }
  );
}
