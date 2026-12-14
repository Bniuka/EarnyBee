import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/abuse/protection";
import { AFFILIATE_REF_COOKIE } from "@/lib/affiliate/constants";
import { attributeUserSignupToReferral } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

/**
 * POST /api/affiliate/attribute
 * Attributes a newly signed-in user (e.g., Google OAuth or post-signup redirect)
 * from their `eb_ref` cookie. Only attributes brand-new accounts created within
 * the last 24 hours so existing users can never be hijacked by clicking a link later.
 */
export async function POST(request: Request) {
  const refCode = readCookieValue(request.headers.get("cookie"), AFFILIATE_REF_COOKIE);
  if (!refCode) {
    return NextResponse.json({ attributed: false, reason: "NO_COOKIE" }, { status: 200 });
  }

  let supabase;
  let adminSupabase;
  try {
    supabase = await createRequestSupabaseClient(request);
    adminSupabase = createServiceRoleSupabaseClient();
  } catch {
    return NextResponse.json({ attributed: false }, { status: 200 });
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !user.email) {
    return NextResponse.json({ attributed: false, reason: "UNAUTHENTICATED" }, { status: 200 });
  }

  // Only attribute genuinely new signups (created <= 24 hours ago) to prevent hijacking existing users
  const createdMs = user.created_at ? new Date(user.created_at).getTime() : 0;
  const ageHours = createdMs > 0 ? (Date.now() - createdMs) / (1000 * 60 * 60) : 999;

  let res: { attributed: boolean; status?: string; reason?: string } = {
    attributed: false,
    reason: "EXISTING_ACCOUNT",
  };
  if (ageHours <= 24) {
    res = await attributeUserSignupToReferral(adminSupabase, {
      referredUserId: user.id,
      referredEmail: user.email,
      referralCode: refCode,
      ip: getClientIp(request),
      emailVerified: Boolean(user.email_confirmed_at),
    });
  }

  // Clear cookie once processed (whether attributed or rejected as existing account)
  const response = NextResponse.json(res, { status: 200 });
  response.cookies.set({
    name: AFFILIATE_REF_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
