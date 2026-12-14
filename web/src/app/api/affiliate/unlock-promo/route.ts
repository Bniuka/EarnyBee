import { NextResponse } from "next/server";
import { z } from "zod";
import { redeemAdminPromoCode } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const unlockSchema = z.object({
  code: z.string().trim().min(3, "Enter your Admin promo code.").max(48),
});

/**
 * POST /api/affiliate/unlock-promo
 * Redeems an Admin-issued VIP promo code to unlock (or upgrade 25% -> 30%)
 * Affiliate for Money at 30% lifetime commission.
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

  if (authError || !user) {
    return NextResponse.json(
      { error: "UNAUTHORIZED", message: "Sign in to redeem an Admin promo code." },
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

  const parsed = unlockSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid promo code.",
      },
      { status: 400 }
    );
  }

  const result = await redeemAdminPromoCode(adminSupabase, {
    userId: user.id,
    code: parsed.data.code,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: "PROMO_INVALID", message: result.error ?? "Promo code could not be redeemed." },
      { status: 400 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      account: result.account,
      message: "Affiliate for Money unlocked at 30% lifetime commission!",
    },
    { status: 200 }
  );
}
