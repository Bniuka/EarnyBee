import { NextResponse } from "next/server";
import { z } from "zod";
import { MIN_WITHDRAWAL_CENTS } from "@/lib/affiliate/constants";
import { requestAffiliateWithdrawal } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const withdrawSchema = z.object({
  amountCents: z
    .number()
    .int()
    .min(
      MIN_WITHDRAWAL_CENTS,
      `Minimum withdrawal amount is $${(MIN_WITHDRAWAL_CENTS / 100).toFixed(2)}.`
    ),
});

/**
 * POST /api/affiliate/withdraw
 * Creates a pending withdrawal request ($10 minimum) using the affiliate's saved
 * PayPal or Sri Lanka Bank Transfer details.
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
      { error: "UNAUTHORIZED", message: "Sign in to request a withdrawal." },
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

  const parsed = withdrawSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid withdrawal amount.",
      },
      { status: 400 }
    );
  }

  const res = await requestAffiliateWithdrawal(adminSupabase, {
    userId: user.id,
    amountCents: parsed.data.amountCents,
  });

  if (!res.ok) {
    return NextResponse.json(
      { error: "WITHDRAWAL_FAILED", message: res.error ?? "Withdrawal request failed." },
      { status: 400 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      withdrawalId: res.withdrawalId,
      message: "Withdrawal request submitted! Admin will process your payout shortly.",
    },
    { status: 201 }
  );
}
