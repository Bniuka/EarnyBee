import { NextResponse } from "next/server";
import { z } from "zod";
import { getClientIp } from "@/lib/abuse/protection";
import {
  AFFILIATE_REF_COOKIE,
  AFFILIATE_REF_COOKIE_MAX_AGE_SEC,
} from "@/lib/affiliate/constants";
import { recordAffiliateClick } from "@/lib/affiliate/service";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

const trackSchema = z.object({
  code: z.string().trim().min(4).max(40),
  landingPath: z.string().trim().max(120).optional(),
});

/**
 * POST /api/affiliate/track
 * Records an affiliate click (deduplicated per visitor over 6 hours) and sets
 * the `eb_ref` 60-day attribution cookie (first-touch — won't overwrite existing).
 */
export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ tracked: false }, { status: 400 });
  }

  const parsed = trackSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ tracked: false }, { status: 400 });
  }

  let adminSupabase;
  try {
    adminSupabase = createServiceRoleSupabaseClient();
  } catch {
    return NextResponse.json({ tracked: false }, { status: 200 });
  }

  const ip = getClientIp(request);
  const userAgent = request.headers.get("user-agent") ?? "";
  let refererHost: string | null = null;
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      refererHost = new URL(referer).hostname;
    } catch {
      refererHost = null;
    }
  }

  try {
    const result = await recordAffiliateClick(adminSupabase, {
      referralCode: parsed.data.code,
      ip,
      userAgent,
      landingPath: parsed.data.landingPath ?? "/",
      refererHost,
    });

    const response = NextResponse.json(result, { status: 200 });
    if (result.tracked && result.code) {
      response.cookies.set({
        name: AFFILIATE_REF_COOKIE,
        value: result.code,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: AFFILIATE_REF_COOKIE_MAX_AGE_SEC,
      });
    }
    return response;
  } catch {
    return NextResponse.json({ tracked: false }, { status: 200 });
  }
}
