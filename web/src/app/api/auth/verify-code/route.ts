import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyEmailCode } from "@/lib/auth/verification-code";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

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
 * Supabase Auth, and unlocks their 100 free monthly credits.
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

  try {
    const result = await verifyEmailCode(adminSupabase, {
      email: parsed.data.email,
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

    return NextResponse.json(
      {
        ok: true,
        verified: true,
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
