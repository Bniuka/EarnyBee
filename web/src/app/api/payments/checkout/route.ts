import { NextResponse } from "next/server";
import { z } from "zod";
import { createPayHereCheckout } from "@/lib/payments/payhere";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const checkoutSchema = z.object({
  pack_id: z.enum(["starter", "creator", "pro"]),
  return_url: z.string().url().optional(),
});

/**
 * POST /api/payments/checkout
 * Generates a signed PayHere (Sri Lanka — LKR) Checkout POST payload for the
 * authenticated user to purchase a one-time, never-expiring EarnyBee credit pack.
 */
export async function POST(request: Request) {
  let supabase;
  try {
    supabase = await createRequestSupabaseClient(request);
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message:
          err instanceof Error ? err.message : "Supabase configuration error.",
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
      { error: "UNAUTHORIZED", message: "You must be signed in to buy credits." },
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

  const parsed = checkoutSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid pack_id.",
      },
      { status: 400 }
    );
  }

  try {
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const firstName =
      typeof meta.first_name === "string" ? meta.first_name : null;
    const lastName =
      typeof meta.last_name === "string" ? meta.last_name : null;
    const originUrl = new URL(request.url).origin;

    const checkout = createPayHereCheckout({
      userId: user.id,
      userEmail: user.email,
      firstName,
      lastName,
      packId: parsed.data.pack_id,
      originUrl,
    });

    return NextResponse.json(checkout, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: "CHECKOUT_CREATE_FAILED",
        message:
          err instanceof Error ? err.message : "Failed to initialize PayHere checkout.",
      },
      { status: 502 }
    );
  }
}
