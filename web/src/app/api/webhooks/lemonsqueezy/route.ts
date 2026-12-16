import { NextResponse } from "next/server";
import { processLemonSqueezyWebhookEvent } from "@/lib/payments/lemonsqueezy-webhook";
import { createSupabasePaymentWebhookStore } from "@/lib/payments/webhook-processor";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

/**
 * POST /api/webhooks/lemonsqueezy
 * Receives Lemon Squeezy signed webhooks (`order_created`, `order_refunded`):
 *  - Verifies HMAC-SHA256 `X-Signature` over raw request body
 *  - Strictly idempotent via `public.payment_events` (`provider = 'lemonsqueezy'`)
 *  - Grants purchased credits + affiliate commissions on paid orders
 *  - Claws back credits + reverses affiliate commissions on refunds
 */
export async function POST(request: Request) {
  const webhookSecret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET?.trim() ?? "";
  if (!webhookSecret) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: "LEMONSQUEEZY_WEBHOOK_SECRET is not configured.",
      },
      { status: 500 }
    );
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json(
      { error: "INVALID_BODY", message: "Unable to read webhook request body." },
      { status: 400 }
    );
  }

  const signatureHeader = request.headers.get("x-signature");

  let adminSupabase;
  try {
    adminSupabase = createServiceRoleSupabaseClient();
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

  try {
    const store = createSupabasePaymentWebhookStore(adminSupabase);
    const result = await processLemonSqueezyWebhookEvent({
      rawBody,
      signatureHeader,
      webhookSecret,
      store,
    });

    return NextResponse.json(result, { status: result.httpStatus });
  } catch (err) {
    return NextResponse.json(
      {
        error: "WEBHOOK_PROCESSING_FAILED",
        message:
          err instanceof Error
            ? err.message
            : "Failed to process Lemon Squeezy webhook.",
      },
      { status: 500 }
    );
  }
}
