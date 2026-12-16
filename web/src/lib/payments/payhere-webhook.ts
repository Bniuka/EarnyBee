import { CREDIT_PACKS } from "@/lib/pricing";
import {
  getPayHereLkrAmountForPack,
  verifyPayHereNotifySignature,
} from "./payhere";
import type {
  PaymentWebhookStore,
  WebhookProcessResult,
} from "./webhook-processor";

export interface ProcessPayHereNotifyInput {
  params: Record<string, string>;
  merchantId: string;
  merchantSecret: string;
  store: PaymentWebhookStore;
  env?: Record<string, string | undefined>;
}

/**
 * Processes a PayHere `notify_url` server-to-server callback:
 *  - Verifies `merchant_id` and MD5 `md5sig` signature (timing-safe)
 *  - Status `2` (Success): validates amount, deduplicates via `payment_events`,
 *    grants purchased credits, and triggers affiliate commission
 *  - Status `-3` (Chargedback): claws back purchased credits + reverses affiliate commission
 *  - Status `0`, `-1`, `-2` (Pending / Canceled / Failed): acknowledged safely without granting credits
 */
export async function processPayHereNotifyEvent(
  input: ProcessPayHereNotifyInput
): Promise<WebhookProcessResult> {
  const env = input.env ?? process.env;
  const p = input.params;

  const merchantId = (p.merchant_id ?? "").trim();
  const orderId = (p.order_id ?? "").trim();
  const paymentId = (p.payment_id ?? "").trim();
  const payhereAmount = (p.payhere_amount ?? "").trim();
  const payhereCurrency = (p.payhere_currency ?? "").trim();
  const statusCode = (p.status_code ?? "").trim();
  const md5sig = (p.md5sig ?? "").trim();
  const userId = (p.custom_1 ?? "").trim();
  const packId = (p.custom_2 ?? "").trim();

  if (!merchantId || merchantId !== input.merchantId.trim()) {
    return {
      ok: false,
      httpStatus: 401,
      duplicate: false,
      action: "invalid_signature",
      eventId: null,
      eventType: statusCode || null,
      creditsDelta: 0,
      message: "PayHere merchant_id mismatch.",
    };
  }

  const sigCheck = verifyPayHereNotifySignature({
    merchantId,
    orderId,
    payhereAmount,
    payhereCurrency,
    statusCode,
    md5sig,
    merchantSecret: input.merchantSecret,
  });

  if (!sigCheck.valid) {
    return {
      ok: false,
      httpStatus: 401,
      duplicate: false,
      action: "invalid_signature",
      eventId: null,
      eventType: statusCode || null,
      creditsDelta: 0,
      message: sigCheck.reason ?? "Invalid PayHere md5sig signature.",
    };
  }

  if (!orderId || !statusCode) {
    return {
      ok: false,
      httpStatus: 400,
      duplicate: false,
      action: "invalid_payload",
      eventId: null,
      eventType: statusCode || null,
      creditsDelta: 0,
      message: "Missing order_id or status_code in PayHere notification.",
    };
  }

  const txnRef = paymentId || orderId;
  const eventId = `payhere:${statusCode}:${txnRef}`;

  // ------------------------------------------------------------------
  // 1. Payment Succeeded (`status_code === "2"`)
  // ------------------------------------------------------------------
  if (statusCode === "2") {
    if (!userId || !packId) {
      return {
        ok: false,
        httpStatus: 400,
        duplicate: false,
        action: "invalid_payload",
        eventId,
        eventType: "payment.success",
        creditsDelta: 0,
        message: "Missing custom_1 (user_id) or custom_2 (pack_id) on PayHere notification.",
      };
    }

    const pack = CREDIT_PACKS.find((item) => item.id === packId);
    if (!pack) {
      return {
        ok: false,
        httpStatus: 400,
        duplicate: false,
        action: "invalid_payload",
        eventId,
        eventType: "payment.success",
        creditsDelta: 0,
        message: `Unknown pack_id "${packId}" in PayHere notification.`,
      };
    }

    // Verify paid amount is not tampered below expected pack price (allow tiny 1 LKR rounding slack)
    const paidAmount = Number.parseFloat(payhereAmount);
    const expectedLkr = getPayHereLkrAmountForPack(pack, env).amountNumber;
    if (
      payhereCurrency.toUpperCase() === "LKR" &&
      (!Number.isFinite(paidAmount) || paidAmount + 1 < expectedLkr)
    ) {
      return {
        ok: false,
        httpStatus: 400,
        duplicate: false,
        action: "invalid_payload",
        eventId,
        eventType: "payment.success",
        creditsDelta: 0,
        message: `PayHere amount ${payhereAmount} LKR is below expected ${expectedLkr.toFixed(2)} LKR for ${pack.id} pack.`,
      };
    }

    const amountMinor = Number.isFinite(paidAmount)
      ? Math.round(paidAmount * 100)
      : Math.round(expectedLkr * 100);

    const claim = await input.store.claimEvent({
      provider: "payhere",
      providerEventId: eventId,
      eventType: "payment.success",
      userId,
      packId: pack.id,
      creditsDelta: pack.credits,
      amountCents: amountMinor,
      currency: payhereCurrency.toUpperCase() || "LKR",
      status: "processed",
      payload: {
        data: { id: orderId, payment_id: paymentId },
        raw: p,
      },
    });

    if (!claim.claimed) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: true,
        action: "duplicate_ignored",
        eventId,
        eventType: "payment.success",
        creditsDelta: 0,
        message: `Duplicate PayHere payment ${eventId} ignored.`,
      };
    }

    try {
      const grant = await input.store.grantPurchasedCredits({
        userId,
        amount: pack.credits,
        idempotencyKey: `payhere:purchase:${orderId}`,
        note: `Purchased ${pack.name} credit pack (${pack.credits} cr) via PayHere (${payhereAmount} ${payhereCurrency}, order ${orderId})`,
      });

      await input.store.finalizeEvent("payhere", eventId, {
        status: "processed",
        creditsDelta: pack.credits,
        amountCents: amountMinor,
      });

      // Record affiliate commission using the pack's canonical USD cents for consistent commission accounting
      if (input.store.recordAffiliateCommission && pack.priceCents > 0) {
        try {
          await input.store.recordAffiliateCommission({
            buyerUserId: userId,
            paddleEventId: eventId,
            paddleTransactionId: `payhere:${orderId}`,
            packId: pack.id,
            saleAmountCents: pack.priceCents,
            currency: "USD",
          });
        } catch {
          // Non-fatal
        }
      }

      return {
        ok: true,
        httpStatus: 200,
        duplicate: grant.alreadyProcessed,
        action: "purchased",
        eventId,
        eventType: "payment.success",
        creditsDelta: pack.credits,
        freeBalance: grant.freeBalance,
        purchasedBalance: grant.purchasedBalance,
        message: `Granted ${pack.credits} purchased credits (${pack.name} pack via PayHere).`,
      };
    } catch (err) {
      await input.store
        .finalizeEvent("payhere", eventId, { status: "failed" })
        .catch(() => {});
      throw err;
    }
  }

  // ------------------------------------------------------------------
  // 2. Payment Chargedback (`status_code === "-3"`)
  // ------------------------------------------------------------------
  if (statusCode === "-3") {
    const original = await input.store.findPurchaseByTransactionId(
      orderId,
      "payhere"
    );
    if (!original || !original.userId || !original.creditsDelta) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: false,
        action: "ignored",
        eventId,
        eventType: "payment.chargedback",
        creditsDelta: 0,
        message: `No prior PayHere purchase found for order ${orderId}; chargeback ignored.`,
      };
    }

    const claim = await input.store.claimEvent({
      provider: "payhere",
      providerEventId: eventId,
      eventType: "payment.chargedback",
      userId: original.userId,
      packId: original.packId,
      creditsDelta: -original.creditsDelta,
      amountCents: original.amountCents,
      currency: payhereCurrency.toUpperCase() || "LKR",
      status: "processed",
      payload: {
        data: { id: orderId, payment_id: paymentId },
        raw: p,
      },
    });

    if (!claim.claimed) {
      return {
        ok: true,
        httpStatus: 200,
        duplicate: true,
        action: "duplicate_ignored",
        eventId,
        eventType: "payment.chargedback",
        creditsDelta: 0,
        message: `Duplicate PayHere chargeback ${eventId} ignored.`,
      };
    }

    try {
      const claw = await input.store.clawbackPurchasedCredits({
        userId: original.userId,
        amount: original.creditsDelta,
        idempotencyKey: `payhere:chargeback:${orderId}`,
        note: `Credit clawback for PayHere chargeback on order ${orderId}`,
      });

      await input.store.finalizeEvent("payhere", eventId, {
        status: "processed",
        creditsDelta: -claw.amountRemoved,
      });

      if (input.store.reverseAffiliateCommission) {
        try {
          await input.store.reverseAffiliateCommission({
            paddleTransactionId: `payhere:${orderId}`,
            reason: `PayHere chargeback on order ${orderId}`,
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
        eventType: "payment.chargedback",
        creditsDelta: -claw.amountRemoved,
        freeBalance: claw.freeBalance,
        purchasedBalance: claw.purchasedBalance,
        message: `Removed ${claw.amountRemoved} purchased credits for PayHere chargeback on order ${orderId}.`,
      };
    } catch (err) {
      await input.store
        .finalizeEvent("payhere", eventId, { status: "failed" })
        .catch(() => {});
      throw err;
    }
  }

  // Pending (0), Canceled (-1), Failed (-2)
  return {
    ok: true,
    httpStatus: 200,
    duplicate: false,
    action: "ignored",
    eventId,
    eventType: `status_${statusCode}`,
    creditsDelta: 0,
    message: `PayHere notification status_code=${statusCode} acknowledged without credit grant.`,
  };
}
