import { NextResponse } from "next/server";
import { isAffiliateAdminEmail } from "@/lib/affiliate/constants";
import { getAffiliateDashboardData } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

/**
 * GET /api/affiliate/me
 * Returns the signed-in user's affiliate profile, separate Credits & Money analytics,
 * referrals, commissions, withdrawal history, and `isAdmin` flag.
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
      { error: "UNAUTHORIZED", message: "Sign in to access the Affiliate Program." },
      { status: 401 }
    );
  }

  const isAdmin = isAffiliateAdminEmail(user.email);
  const dashboard = await getAffiliateDashboardData(adminSupabase, user.id);

  return NextResponse.json(
    {
      ...dashboard,
      isAdmin,
      userEmail: user.email ?? "",
      userFullName:
        typeof user.user_metadata?.full_name === "string"
          ? user.user_metadata.full_name
          : "",
    },
    { status: 200 }
  );
}
