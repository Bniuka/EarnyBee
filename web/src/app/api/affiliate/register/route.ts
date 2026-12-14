import { NextResponse } from "next/server";
import { z } from "zod";
import { getClientIp } from "@/lib/abuse/protection";
import {
  isMissingAffiliateSchemaError,
  registerAffiliateAccount,
} from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const registerSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name.").max(100),
  phoneNumber: z
    .string()
    .trim()
    .min(6, "Enter a valid phone number with country code.")
    .max(30),
  country: z.string().trim().min(2, "Select your country.").max(64),
  promotionChannel: z
    .enum(["youtube", "tiktok", "instagram", "blog", "community", "other"])
    .default("youtube"),
  channelUrl: z
    .string()
    .trim()
    .max(240)
    .optional()
    .or(z.literal("")),
  agreedToTerms: z.literal(true, {
    errorMap: () => ({
      message: "Please agree to the Affiliate anti-fraud & program rules.",
    }),
  }),
});

/**
 * POST /api/affiliate/register
 * Registers the signed-in user as an affiliate marketer with full contact/channel details
 * and immediately generates their Credits referral link (`CR_...`).
 */
export async function POST(request: Request) {
  let supabase;
  let adminSupabase;
  try {
    supabase = await createRequestSupabaseClient(request);
    adminSupabase = createServiceRoleSupabaseClient();
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: err instanceof Error ? err.message : "Supabase configuration error.",
      },
      { status: 500 }
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user || !user.email) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "Sign in first to create your affiliate account." },
      { status: 401 }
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

  const parsed = registerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid affiliate profile details.",
      },
      { status: 400 }
    );
  }

  try {
    const account = await registerAffiliateAccount(adminSupabase, {
      userId: user.id,
      email: user.email,
      fullName: parsed.data.fullName,
      phoneNumber: parsed.data.phoneNumber,
      country: parsed.data.country,
      promotionChannel: parsed.data.promotionChannel,
      channelUrl: parsed.data.channelUrl || null,
      ip: getClientIp(request),
    });

    return NextResponse.json({ ok: true, account }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not create affiliate account.";
    if (isMissingAffiliateSchemaError({ message: msg })) {
      return NextResponse.json(
        {
          error: "MIGRATION_REQUIRED",
          message:
            "Affiliate database tables are not migrated yet. Apply supabase/migrations/20261214000002_add_affiliate_program.sql.",
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "REGISTER_FAILED", message: msg }, { status: 500 });
  }
}
