import { NextResponse } from "next/server";
import { getPaddleEnvironment } from "@/lib/payments/paddle";
import {
  extractWebhookClientIp,
  isPaddleWebhookIpAllowed,
} from "@/lib/payments/paddle-ips";
import {
  createSupabasePaymentWebhookStore,
  processPaddleWebhookEvent,
} from "@/lib/payments/webhook-processor";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

/**
 * POST /api/webhooks/paddle
 * Receives Paddle Billing webhooks (Live or Sandbox):
 *  - Verifies source IP dynamically against Paddle's official `https://api.paddle.com/ips`
 *  - Verifies HMAC-SHA256 `Paddle-Signature` over raw body
 *  - Strictly idempotent via `public.payment_events` unique `(provider, provider_event_id)`
 *  - Adds purchased credits + `purchase` ledger row on `transaction.completed`
 *  - Removes purchased credits + `adjustment` ledger row on refunds & chargebacks
 */
export async function POST(request: Request) {
  let paddleEnv: "sandbox" | "production";
  try {
    paddleEnv = getPaddleEnvironment();
  } catch (err) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: err instanceof Error ? err.message : "Invalid PADDLE_ENVIRONMENT.",
      },
      { status: 500 }
    );
  }

  // Enforce dynamic Paddle IP allowlist in production (source of truth: https://api.paddle.com/ips)
  if (paddleEnv === "production") {
    try {
      const clientIp = extractWebhookClientIp(request);
      const ipCheck = await isPaddleWebhookIpAllowed({
        clientIp,
        environment: "production",
      });
      if (!ipCheck.allowed) {
        return NextResponse.json(
          {
            error: "FORBIDDEN_WEBHOOK_IP",
            message: ipCheck.reason ?? "Webhook source IP not allowed.",
          },
          { status: 403 }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error: "IP_ALLOWLIST_UNAVAILABLE",
          message:
            err instanceof Error
              ? err.message
              : "Could not verify Paddle webhook IP allowlist.",
        },
        { status: 503 }
      );
    }
  }

  const webhookSecret = process.env.PADDLE_WEBHOOK_SECRET?.trim() ?? "";
  if (!webhookSecret) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: "PADDLE_WEBHOOK_SECRET is not configured.",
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

  const signatureHeader = request.headers.get("paddle-signature");

  let adminSupabase;
  try {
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

  try {
    const store = createSupabasePaymentWebhookStore(adminSupabase);
    const result = await processPaddleWebhookEvent({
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
          err instanceof Error ? err.message : "Failed to process Paddle webhook.",
      },
      { status: 500 }
    );
  }
}
