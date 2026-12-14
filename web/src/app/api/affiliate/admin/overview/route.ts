import { NextResponse } from "next/server";
import { isAffiliateAdminEmail } from "@/lib/affiliate/constants";
import { getAdminAffiliateOverview } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

/**
 * GET /api/affiliate/admin/overview
 * Strictly Admin-only (`binukadin2009@gmail.com`).
 * Returns all promo codes, withdrawal requests (with decrypted PayPal / Sri Lanka bank details),
 * and registered affiliates.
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

  const overview = await getAdminAffiliateOverview(adminSupabase);
  return NextResponse.json(overview, { status: 200 });
}
