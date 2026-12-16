import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createLemonSqueezyCheckout,
  isLemonSqueezyConfigured,
} from "@/lib/payments/lemonsqueezy";
import {
  createPaddleSandboxCheckout,
  getPaddleEnvironment,
} from "@/lib/payments/paddle";
import { createRequestSupabaseClient } from "@/lib/supabase/server";

const checkoutSchema = z.object({
  pack_id: z.enum(["starter", "creator", "pro"]),
  return_url: z.string().url().optional(),
});

/**
 * POST /api/payments/checkout
 * Creates a hosted credit-pack checkout session for the authenticated user.
 * Primary provider: Lemon Squeezy (`LEMONSQUEEZY_API_KEY` + `LEMONSQUEEZY_STORE_ID`).
 * Falls back to Paddle only if `PAYMENT_PROVIDER=paddle` is explicitly set.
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

  const explicitProvider = (process.env.PAYMENT_PROVIDER ?? "")
    .trim()
    .toLowerCase();
  const usePaddle =
    explicitProvider === "paddle" && !isLemonSqueezyConfigured();

  try {
    if (usePaddle) {
      getPaddleEnvironment();
      const checkout = await createPaddleSandboxCheckout({
        userId: user.id,
        userEmail: user.email,
        packId: parsed.data.pack_id,
        returnUrl: parsed.data.return_url,
      });
      return NextResponse.json(checkout, { status: 200 });
    }

    const checkout = await createLemonSqueezyCheckout({
      userId: user.id,
      userEmail: user.email,
      packId: parsed.data.pack_id,
      returnUrl: parsed.data.return_url,
    });
    return NextResponse.json(checkout, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: "CHECKOUT_CREATE_FAILED",
        message:
          err instanceof Error ? err.message : "Failed to initialize checkout.",
      },
      { status: 502 }
    );
  }
}
