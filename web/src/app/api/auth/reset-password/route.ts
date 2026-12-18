import { NextResponse } from "next/server";
import { z } from "zod";
import {
  normalizeEmail,
  verifyAndResetPasswordWithCode,
} from "@/lib/auth/verification-code";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const resetPasswordSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
  code: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Please enter the 4-digit reset code."),
  password: z
    .string()
    .min(8, "New password must be at least 8 characters long.")
    .max(128, "New password is too long."),
});

/**
 * POST /api/auth/reset-password
 * Verifies the 4-digit password reset code, updates the user's password in
 * Supabase Auth, and automatically signs them in via SSR session cookies.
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

  const parsed = resetPasswordSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message:
          parsed.error.issues[0]?.message ??
          "Please check your reset code and new password.",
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
    const result = await verifyAndResetPasswordWithCode(adminSupabase, {
      email: normalizedEmail,
      code: parsed.data.code,
      newPassword: parsed.data.password,
    });

    if (!result.ok) {
      const status =
        result.errorCode === "TOO_MANY_ATTEMPTS"
          ? 429
          : result.errorCode === "UPDATE_FAILED"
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

    // Automatically establish an authenticated SSR session with the new password
    let signedIn = false;
    try {
      const requestSupabase = await createRequestSupabaseClient(request);
      const { error: signInErr } = await requestSupabase.auth.signInWithPassword(
        {
          email: normalizedEmail,
          password: parsed.data.password,
        }
      );
      if (!signInErr) {
        signedIn = true;
      }
    } catch {
      // Non-fatal: client falls back to browser sign-in or /auth redirect
    }

    return NextResponse.json(
      {
        ok: true,
        reset: true,
        signedIn,
        userId: result.userId ?? null,
        message: result.message,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "RESET_PASSWORD_FAILED",
        message:
          err instanceof Error ? err.message : "Could not reset password.",
      },
      { status: 500 }
    );
  }
}
