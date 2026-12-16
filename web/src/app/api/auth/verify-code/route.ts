import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeEmail, verifyEmailCode } from "@/lib/auth/verification-code";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const verifySchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
  code: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Please enter the 4-digit verification code."),
});

/**
 * POST /api/auth/verify-code
 * Verifies the 4-digit code sent via Resend, confirms the user's email in
 * Supabase Auth, unlocks their 100 free monthly credits, and establishes
 * an authenticated session cookie automatically.
 */
export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = verifySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid verification code.",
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
    const result = await verifyEmailCode(adminSupabase, {
      email: normalizedEmail,
      code: parsed.data.code,
    });

    if (!result.ok) {
      const status =
        result.errorCode === "TOO_MANY_ATTEMPTS"
          ? 429
          : result.errorCode === "CONFIRM_FAILED"
            ? 500
            : 400;
      return NextResponse.json(
        {
          ok: false,
          error: result.errorCode ?? "INVALID_CODE",
          attemptsRemaining: result.attemptsRemaining,
          message: result.message,
        },
        { status }
      );
    }

    // Automatically sign the user in via server-side magiclink token exchange
    // (generateLink never sends an email; verifyOtp sets the Supabase SSR cookies).
    let signedIn = false;
    try {
      const { data: linkData, error: linkErr } =
        await adminSupabase.auth.admin.generateLink({
          type: "magiclink",
          email: normalizedEmail,
        });
      const hashedToken = linkData?.properties?.hashed_token;
      if (!linkErr && hashedToken) {
        const requestSupabase = await createRequestSupabaseClient(request);
        const { error: otpErr } = await requestSupabase.auth.verifyOtp({
          token_hash: hashedToken,
          type: "magiclink",
        });
        if (!otpErr) {
          signedIn = true;
        }
      }
    } catch {
      // Non-fatal: client falls back cleanly to sign-in redirect
    }

    return NextResponse.json(
      {
        ok: true,
        verified: true,
        signedIn,
        userId: result.userId ?? null,
        message: result.message,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "VERIFY_FAILED",
        message:
          err instanceof Error ? err.message : "Verification failed.",
      },
      { status: 500 }
    );
  }
}
