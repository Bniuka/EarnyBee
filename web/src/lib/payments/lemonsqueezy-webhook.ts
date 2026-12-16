import { CREDIT_PACKS } from "@/lib/pricing";
import {
  resolveCreditPackByLemonSqueezyVariantId,
  verifyLemonSqueezyWebhookSignature,
} from "./lemonsqueezy";
import type {
  PaymentWebhookStore,
  WebhookProcessResult,
} from "./webhook-processor";

export interface ProcessLemonSqueezyWebhookInput {
  rawBody: string;
  signatureHeader: string | null | undefined;
  webhookSecret: string;
  store: PaymentWebhookStore;
  env?: Record<string, string | undefined>;
}

interface LemonSqueezyWebhookPayload {
  meta?: {
    event_name?: string;
    webhook_id?: string;
    custom_data?: Record<string, unknown>;
  };
  data?: {
    id?: string;
    type?: string;
    attributes?: {
      status?: string;
      refunded?: boolean;
      currency?: string;
      subtotal?: number;
      subtotal_usd?: number;
      total?: number;
      total_usd?: number;
      refunded_amount?: number;
      refunded_amount_usd?: number;
      first_order_item?: {
        variant_id?: number | string;
        product_name?: string;
        variant_name?: string;
      };
    };
  };
}

function asNonEmptyString(val: unknown): string | null {
  if (typeof val === "string" && val.trim()) return val.trim();
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  return null;
}

function roundTo2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Processes a Lemon Squeezy webhook (`order_created`, `order_refunded`) with:
 *  - HMAC-SHA256 `X-Signature` verification
 *  - Strict idempotency via `public.payment_events` (`provider = 'lemonsqueezy'`)
 *  - Atomic purchased credit grant / clawback + affiliate commission hooks
 */
export async function processLemonSqueezyWebhookEvent(
  input: ProcessLemonSqueezyWebhookInput
): Promise<WebhookProcessResult> {
  const env = input.env ?? process.env;

  const sigCheck = verifyLemonSqueezyWebhookSignature(
    input.rawBody,
    input.signatureHeader,
    input.webhookSecret
  );
  if (!sigCheck.valid) {
    return {
      ok: false,
      httpStatus: 401,
      duplicate: false,
      action: "invalid_signature",
      eventId: null,
      eventType: null,
      creditsDelta: 0,
      message: sigCheck.reason ?? "Invalid Lemon Squeezy webhook signature.",
    };
  }

  let parsed: LemonSqueezyWebhookPayload;
  try {
    parsed = JSON.parse(input.rawBody) as LemonSqueezyWebhookPayload;
  } catch {
    return {
      ok: false,
      httpStatus: 400,
      duplicate: false,
      action: "invalid_payload",
      eventId: null,
      eventType: null,
      creditsDelta: 0,
      message: "Webhook body is not valid JSON.",
    };
  }

  const eventName = asNonEmptyString(parsed.meta?.event_name);
  const orderId = asNonEmptyString(parsed.data?.id);
  const attrs = parsed.data?.attributes ?? {};
  const customData = parsed.meta?.custom_data ?? {};

  if (!eventName || !orderId) {
    return {
      ok: false,
      httpStatus: 400,
      duplicate: false,
      action: "invalid_payload",
      eventId: null,
      eventType: eventName,
      creditsDelta: 0,
      message: "Missing meta.event_name or data.id in Lemon Squeezy payload.",
    };
  }

  const eventId = `ls:${eventName}:${orderId}`;

  // ------------------------------------------------------------------
  // 1. Purchase completed (`order_created` with paid status)
  // ------------------------------------------------------------------
  if (eventName === "order_created") {
    const status = (attrs.status ?? "").toLowerCase();
    if (status && status !== "paid") {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: false,
        action: "ignored",
        eventId,
        eventType: eventName,
        creditsDelta: 0,
        message: `Ignored order_created with non-paid status "${status}".`,
      };
    }

    const userId = asNonEmptyString(customData.user_id);
    if (!userId) {
      return {
        ok: false,
        httpStatus: 400,
        duplicate: false,
        action: "invalid_payload",
        eventId,
        eventType: eventName,
        creditsDelta: 0,
        message: "Missing meta.custom_data.user_id on Lemon Squeezy order.",
      };
    }

    const variantId = attrs.first_order_item?.variant_id;
    const packIdFromCustom = asNonEmptyString(customData.pack_id);
    const pack =
      resolveCreditPackByLemonSqueezyVariantId(variantId, env) ??
      (packIdFromCustom
        ? CREDIT_PACKS.find((p) => p.id === packIdFromCustom) ?? null
        : null);

    if (!pack) {
      return {
        ok: false,
        httpStatus: 400,
        duplicate: false,
        action: "invalid_payload",
        eventId,
        eventType: eventName,
        creditsDelta: 0,
        message: `Could not map Lemon Squeezy variant "${String(variantId ?? "")}" / pack "${packIdFromCustom ?? ""}" to a credit pack.`,
      };
    }

    const amountCents =
      typeof attrs.total_usd === "number"
        ? attrs.total_usd
        : typeof attrs.total === "number"
          ? attrs.total
          : pack.priceCents;
    const subtotalCents =
      typeof attrs.subtotal_usd === "number" && attrs.subtotal_usd > 0
        ? attrs.subtotal_usd
        : typeof attrs.subtotal === "number" && attrs.subtotal > 0
          ? attrs.subtotal
          : amountCents;
    const currency = asNonEmptyString(attrs.currency)?.toUpperCase() ?? "USD";

    const claim = await input.store.claimEvent({
      provider: "lemonsqueezy",
      providerEventId: eventId,
      eventType: eventName,
      userId,
      packId: pack.id,
      creditsDelta: pack.credits,
      amountCents,
      currency,
      status: "processed",
      payload: parsed as unknown as Record<string, unknown>,
    });

    if (!claim.claimed) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: true,
        action: "duplicate_ignored",
        eventId,
        eventType: eventName,
        creditsDelta: 0,
        message: `Duplicate Lemon Squeezy event ${eventId} ignored.`,
      };
    }

    try {
      const grant = await input.store.grantPurchasedCredits({
        userId,
        amount: pack.credits,
        idempotencyKey: `lemonsqueezy:purchase:${orderId}`,
        note: `Purchased ${pack.name} credit pack (${pack.credits} cr) via Lemon Squeezy order ${orderId}`,
      });

      await input.store.finalizeEvent("lemonsqueezy", eventId, {
        status: "processed",
        creditsDelta: pack.credits,
        amountCents,
      });

      if (input.store.recordAffiliateCommission && subtotalCents > 0) {
        try {
          await input.store.recordAffiliateCommission({
            buyerUserId: userId,
            paddleEventId: eventId,
            paddleTransactionId: `ls:${orderId}`,
            packId: pack.id,
            saleAmountCents: subtotalCents,
            currency,
          });
        } catch {
          // Non-fatal: never fail credit grant due to affiliate hook
        }
      }

      return {
        ok: true,
        httpStatus: 200,
        duplicate: grant.alreadyProcessed,
        action: "purchased",
        eventId,
        eventType: eventName,
        creditsDelta: pack.credits,
        freeBalance: grant.freeBalance,
        purchasedBalance: grant.purchasedBalance,
        message: `Granted ${pack.credits} purchased credits (${pack.name} pack).`,
      };
    } catch (err) {
      await input.store
        .finalizeEvent("lemonsqueezy", eventId, { status: "failed" })
        .catch(() => {});
      throw err;
    }
  }

  // ------------------------------------------------------------------
  // 2. Order refunded (`order_refunded`)
  // ------------------------------------------------------------------
  if (eventName === "order_refunded") {
    const original = await input.store.findPurchaseByTransactionId(
      orderId,
      "lemonsqueezy"
    );
    if (!original || !original.userId || !original.creditsDelta) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: false,
        action: "ignored",
        eventId,
        eventType: eventName,
        creditsDelta: 0,
        message: `No prior Lemon Squeezy purchase found for order ${orderId}; refund ignored.`,
      };
    }

    const totalCents =
      typeof attrs.total_usd === "number" && attrs.total_usd > 0
        ? attrs.total_usd
        : typeof attrs.total === "number" && attrs.total > 0
          ? attrs.total
          : original.amountCents ?? 0;
    const refundedCents =
      typeof attrs.refunded_amount_usd === "number" &&
      attrs.refunded_amount_usd > 0
        ? attrs.refunded_amount_usd
        : typeof attrs.refunded_amount === "number" && attrs.refunded_amount > 0
          ? attrs.refunded_amount
          : totalCents;

    const fraction =
      totalCents > 0 && refundedCents > 0
        ? Math.min(1, refundedCents / totalCents)
        : 1;
    const clawbackCredits = roundTo2(original.creditsDelta * fraction);

    const claim = await input.store.claimEvent({
      provider: "lemonsqueezy",
      providerEventId: eventId,
      eventType: eventName,
      userId: original.userId,
      packId: original.packId,
      creditsDelta: -clawbackCredits,
      amountCents: refundedCents || null,
      currency: asNonEmptyString(attrs.currency)?.toUpperCase() ?? "USD",
      status: "processed",
      payload: parsed as unknown as Record<string, unknown>,
    });

    if (!claim.claimed) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: true,
        action: "duplicate_ignored",
        eventId,
        eventType: eventName,
        creditsDelta: 0,
        message: `Duplicate Lemon Squeezy refund ${eventId} ignored.`,
      };
    }

    try {
      const claw = await input.store.clawbackPurchasedCredits({
        userId: original.userId,
        amount: clawbackCredits,
        idempotencyKey: `lemonsqueezy:refund:${orderId}`,
        note: `Credit clawback for Lemon Squeezy refund on order ${orderId}`,
      });

      await input.store.finalizeEvent("lemonsqueezy", eventId, {
        status: "processed",
        creditsDelta: -claw.amountRemoved,
      });

      if (input.store.reverseAffiliateCommission) {
        try {
          await input.store.reverseAffiliateCommission({
            paddleTransactionId: `ls:${orderId}`,
            reason: `Lemon Squeezy refund on order ${orderId}`,
          });
        } catch {
          // Non-fatal
        }
      }

      return {
        ok: true,
        httpStatus: 200,
        duplicate: claw.alreadyProcessed,
        action: "clawback",
        eventId,
        eventType: eventName,
        creditsDelta: -claw.amountRemoved,
        freeBalance: claw.freeBalance,
        purchasedBalance: claw.purchasedBalance,
        message: `Removed ${claw.amountRemoved} purchased credits for Lemon Squeezy refund on order ${orderId}.`,
      };
    } catch (err) {
      await input.store
        .finalizeEvent("lemonsqueezy", eventId, { status: "failed" })
        .catch(() => {});
      throw err;
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    duplicate: false,
    action: "ignored",
    eventId,
    eventType: eventName,
    creditsDelta: 0,
    message: `Event "${eventName}" acknowledged and ignored.`,
  };
}
