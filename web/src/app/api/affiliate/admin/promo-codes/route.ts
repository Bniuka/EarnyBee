import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ADMIN_PROMO_COMMISSION_RATE,
  isAffiliateAdminEmail,
} from "@/lib/affiliate/constants";
import { generateAdminPromoCodeString } from "@/lib/affiliate/service";
import {
  createRequestSupabaseClient,
  createServiceRoleSupabaseClient,
} from "@/lib/supabase/server";

const createPromoSchema = z.object({
  code: z
    .string()
    .trim()
    .max(36)
    .regex(/^[A-Za-z0-9_-]*$/, "Promo code may only contain letters, numbers, - and _.")
    .optional(),
  maxUses: z.number().int().min(1).max(1000).default(1),
  note: z.string().trim().max(160).optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

const togglePromoSchema = z.object({
  id: z.string().uuid(),
  isActive: z.boolean(),
});

async function requireAdmin(request: Request) {
  const supabase = await createRequestSupabaseClient(request);
  const adminSupabase = createServiceRoleSupabaseClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) {
    return { error: NextResponse.json({ error: "UNAUTHORIZED", message: "Sign in required." }, { status: 401 }) };
  }
  if (!isAffiliateAdminEmail(user.email)) {
    return { error: NextResponse.json({ error: "FORBIDDEN", message: "Admin access restricted." }, { status: 403 }) };
  }
  return { user, adminSupabase };
}

/**
 * POST /api/affiliate/admin/promo-codes
 * Admin-only (`binukadin2009@gmail.com`): creates a 30% VIP Cash Affiliate promo code.
 */
export async function POST(request: Request) {
  let ctx;
  try {
    ctx = await requireAdmin(request);
  } catch (err) {
    return NextResponse.json(
      { error: "SERVER_MISCONFIGURED", message: err instanceof Error ? err.message : "Config error." },
      { status: 500 }
    );
  }
  if ("error" in ctx) return ctx.error;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON", message: "Invalid JSON." }, { status: 400 });
  }

  const parsed = createPromoSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid input." },
      { status: 400 }
    );
  }

  const finalCode = parsed.data.code?.trim()
    ? parsed.data.code.trim().toUpperCase()
    : generateAdminPromoCodeString("BEE30");

  const expiresAt = parsed.data.expiresInDays
    ? new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
    : null;

  const { data, error } = await ctx.adminSupabase
    .from("affiliate_promo_codes")
    .insert({
      code: finalCode,
      commission_rate: ADMIN_PROMO_COMMISSION_RATE,
      max_uses: parsed.data.maxUses,
      note: parsed.data.note || null,
      expires_at: expiresAt,
      created_by_email: ctx.user.email ?? "binukadin2009@gmail.com",
    })
    .select("*")
    .single();

  if (error || !data) {
    return NextResponse.json(
      {
        error: "CREATE_PROMO_FAILED",
        message:
          error?.code === "23505"
            ? `Promo code "${finalCode}" already exists.`
            : (error?.message ?? "Could not create promo code."),
      },
      { status: 400 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      promoCode: {
        id: String(data.id),
        code: String(data.code),
        commissionRate: Number(data.commission_rate ?? 30),
        maxUses: Number(data.max_uses ?? 1),
        usesCount: Number(data.uses_count ?? 0),
        isActive: Boolean(data.is_active),
        note: data.note ? String(data.note) : null,
        expiresAt: data.expires_at ? String(data.expires_at) : null,
        createdByEmail: String(data.created_by_email),
        createdAt: String(data.created_at),
      },
    },
    { status: 201 }
  );
}

/**
 * PATCH /api/affiliate/admin/promo-codes
 * Admin-only: enable or revoke a promo code.
 */
export async function PATCH(request: Request) {
  let ctx;
  try {
    ctx = await requireAdmin(request);
  } catch (err) {
    return NextResponse.json(
      { error: "SERVER_MISCONFIGURED", message: err instanceof Error ? err.message : "Config error." },
      { status: 500 }
    );
  }
  if ("error" in ctx) return ctx.error;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON", message: "Invalid JSON." }, { status: 400 });
  }

  const parsed = togglePromoSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid input." },
      { status: 400 }
    );
  }

  const { error } = await ctx.adminSupabase
    .from("affiliate_promo_codes")
    .update({ is_active: parsed.data.isActive })
    .eq("id", parsed.data.id);

  if (error) {
    return NextResponse.json(
      { error: "UPDATE_FAILED", message: error.message },
      { status: 400 }
    );
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
