import { NextResponse } from "next/server";
import { z } from "zod";
import { isAffiliateAdminEmail } from "@/lib/affiliate/constants";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const adminActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("withdrawal_status"),
    withdrawalId: z.string().uuid(),
    status: z.enum(["paid", "rejected"]),
    adminNote: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("affiliate_status"),
    affiliateId: z.string().uuid(),
    status: z.enum(["active", "suspended"]),
  }),
]);

/**
 * PATCH /api/affiliate/admin/withdrawals
 * Admin-only (`binukadin2009@gmail.com`):
 *  - Mark a withdrawal request as `paid` (with bank/PayPal reference note) or `rejected`
 *  - Suspend or reactivate an affiliate marketer account
 */
export async function PATCH(request: Request) {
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
      { error: "UNAUTHORIZED", message: "Sign in required." },
      { status: 401 }
    );
  }
  if (!isAffiliateAdminEmail(user.email)) {
    return NextResponse.json(
      { error: "FORBIDDEN", message: "Admin access restricted." },
      { status: 403 }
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

  const parsed = adminActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid admin action payload.",
      },
      { status: 400 }
    );
  }

  if (parsed.data.action === "withdrawal_status") {
    const { error } = await adminSupabase
      .from("affiliate_withdrawals")
      .update({
        status: parsed.data.status,
        admin_note: parsed.data.adminNote || null,
        processed_by_email: user.email ?? "binukadin2009@gmail.com",
        processed_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.withdrawalId)
      .eq("status", "pending");

    if (error) {
      return NextResponse.json(
        { error: "UPDATE_FAILED", message: error.message },
        { status: 400 }
      );
    }
    return NextResponse.json({ ok: true }, { status: 200 });
  }

  const { error } = await adminSupabase
    .from("affiliate_accounts")
    .update({ status: parsed.data.status })
    .eq("id", parsed.data.affiliateId);

  if (error) {
    return NextResponse.json(
      { error: "UPDATE_FAILED", message: error.message },
      { status: 400 }
    );
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
