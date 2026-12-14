import { NextResponse } from "next/server";
import { z } from "zod";
import { saveAffiliatePayoutMethod } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const payoutSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("paypal"),
    paypalTarget: z
      .string()
      .trim()
      .min(4, "Enter your PayPal email or PayPal.me link.")
      .max(160),
  }),
  z.object({
    method: z.literal("sri_lanka_bank"),
    accountHolderName: z
      .string()
      .trim()
      .min(2, "Enter the bank account holder name.")
      .max(120),
    bankName: z.string().trim().min(2, "Select your Sri Lankan bank.").max(100),
    branchName: z.string().trim().min(2, "Enter your bank branch name.").max(100),
    accountNumber: z
      .string()
      .trim()
      .min(5, "Enter a valid bank account number.")
      .max(40),
  }),
]);

/**
 * PUT /api/affiliate/payout-method
 * Saves encrypted PayPal or Sri Lanka Bank Transfer details for unlocked Cash Affiliates.
 */
export async function PUT(request: Request) {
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
      { error: "UNAUTHORIZED", message: "Sign in to save payout details." },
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

  const parsed = payoutSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid payout details.",
      },
      { status: 400 }
    );
  }

  const res = await saveAffiliatePayoutMethod(adminSupabase, user.id, parsed.data);
  if (!res.ok) {
    return NextResponse.json(
      { error: "PAYOUT_SAVE_FAILED", message: res.error ?? "Could not save payout method." },
      { status: 400 }
    );
  }

  return NextResponse.json(
    { ok: true, account: res.account, message: "Withdrawal method saved securely." },
    { status: 200 }
  );
}
