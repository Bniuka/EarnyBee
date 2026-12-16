import { NextResponse } from "next/server";
import { processPayHereNotifyEvent } from "@/lib/payments/payhere-webhook";
import { createSupabasePaymentWebhookStore } from "@/lib/payments/webhook-processor";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/server";

/**
 * POST /api/webhooks/payhere
 * Official PayHere `notify_url` server-to-server callback endpoint
 * (`application/x-www-form-urlencoded`).
 */
export async function POST(request: Request) {
  const merchantId = process.env.PAYHERE_MERCHANT_ID?.trim() ?? "";
  const merchantSecret = process.env.PAYHERE_MERCHANT_SECRET?.trim() ?? "";

  if (!merchantId || !merchantSecret) {
    return NextResponse.json(
      {
        error: "SERVER_MISCONFIGURED",
        message: "PAYHERE_MERCHANT_ID or PAYHERE_MERCHANT_SECRET is not configured.",
      },
      { status: 500 }
    );
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json(
      { error: "INVALID_BODY", message: "Unable to read PayHere notification body." },
      { status: 400 }
    );
  }

  const formParams = new URLSearchParams(rawBody);
  const params: Record<string, string> = {};
  for (const [k, v] of formParams.entries()) {
    params[k] = v;
  }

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
    const result = await processPayHereNotifyEvent({
      params,
      merchantId,
      merchantSecret,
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
            : "Failed to process PayHere notification.",
      },
      { status: 500 }
    );
  }
}
