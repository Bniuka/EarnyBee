import { NextResponse } from "next/server";
import { getUserCreditBalance } from "@/lib/credits/service";
import { CREDIT_PACKS, getEnvPricingDefaults } from "@/lib/pricing";
import { loadPricingConfig } from "@/lib/pricing/loader";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

/**
 * GET /api/credits/balance
 * Returns the authenticated user's free + purchased credit balances (lazily
 * triggering monthly free credit reset if due and email is verified), active
 * `pricing_rules` config, credit packs, and optional billing ledger history.
 */
export async function GET(request: Request) {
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
      { error: "UNAUTHORIZED", message: "You must be signed in." },
      { status: 401 }
    );
  }

  const url = new URL(request.url);
  const includeHistory = url.searchParams.get("history") !== "false";
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(200, Math.max(1, limitRaw))
    : 50;

  try {
    const emailVerified = Boolean(user.email_confirmed_at);
    const [balance, pricingConfig] = await Promise.all([
      getUserCreditBalance(adminSupabase, user.id, {
        emailVerified,
        triggerLazyReset: true,
      }),
      loadPricingConfig(adminSupabase),
    ]);

    let transactions: unknown[] = [];
    if (includeHistory) {
      // Uses user-scoped RLS client so Postgres guarantees users only read their own rows
      const { data: txData, error: txError } = await supabase
        .from("credit_transactions")
        .select(
          "id, type, amount, bucket, project_id, job_id, clip_id, reservation_id, free_balance_after, purchased_balance_after, note, created_at"
        )
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(limit);

      if (!txError && txData) {
        transactions = txData;
      }
    }

    const limits = getEnvPricingDefaults();

    return NextResponse.json(
      {
        balance,
        pricingConfig,
        creditPacks: CREDIT_PACKS,
        limits,
        transactions,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "BALANCE_FETCH_FAILED",
        message: err instanceof Error ? err.message : "Failed to load credit balance.",
      },
      { status: 500 }
    );
  }
}
