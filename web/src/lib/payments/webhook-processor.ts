import type { SupabaseClient } from "@supabase/supabase-js";
import {
  recordMoneyReferralCommission,
  reverseMoneyReferralCommission,
} from "@/lib/affiliate/service";
import {
  clawbackPurchasedCredits,
  grantPurchasedCredits,
} from "@/lib/credits/service";
import { roundToNumeric2 } from "@/lib/pricing";
import {
  getCreditPackById,
  getPaddleEnvironment,
  resolveCreditPackByPaddlePriceId,
  verifyPaddleWebhookSignature,
} from "./paddle";

export type PaymentProvider = "paddle" | "lemonsqueezy" | "payhere";

export interface PaymentEventRecord {
  provider: PaymentProvider;
  providerEventId: string;
  eventType: string;
  userId: string | null;
  packId: string | null;
  creditsDelta: number | null;
  amountCents: number | null;
  currency: string | null;
  status: "processed" | "ignored" | "failed";
  payload: Record<string, unknown>;
}

export interface OriginalPurchaseLookup {
  userId: string;
  packId: string | null;
  creditsDelta: number;
  amountCents: number | null;
}

export interface PaymentWebhookStore {
  /**
   * Atomically claims `(provider, providerEventId)` for processing.
   * Returns `{ claimed: false }` if this event_id was already processed.
   */
  claimEvent(record: PaymentEventRecord): Promise<{ claimed: boolean }>;
  finalizeEvent(
    provider: PaymentProvider,
    providerEventId: string,
    patch: Partial<Omit<PaymentEventRecord, "provider" | "providerEventId">>
  ): Promise<void>;
  findPurchaseByTransactionId(
    transactionId: string,
    provider?: PaymentProvider
  ): Promise<OriginalPurchaseLookup | null>;
  grantPurchasedCredits(input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note: string;
  }): Promise<{
    ok: boolean;
    alreadyProcessed: boolean;
    freeBalance: number;
    purchasedBalance: number;
  }>;
  clawbackPurchasedCredits(input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note: string;
  }): Promise<{
    ok: boolean;
    alreadyProcessed: boolean;
    amountRemoved: number;
    freeBalance: number;
    purchasedBalance: number;
  }>;
  recordAffiliateCommission?(input: {
    buyerUserId: string;
    paddleEventId: string;
    paddleTransactionId: string;
    packId: string | null;
    saleAmountCents: number;
    currency: string;
  }): Promise<void>;
  reverseAffiliateCommission?(input: {
    paddleTransactionId: string;
    reason: string;
  }): Promise<void>;
}

export interface WebhookProcessResult {
  httpStatus: number;
  ok: boolean;
  duplicate: boolean;
  action:
    | "purchased"
    | "clawback"
    | "ignored"
    | "duplicate_ignored"
    | "invalid_signature"
    | "invalid_payload";
  eventId: string | null;
  eventType: string | null;
  creditsDelta: number;
  freeBalance?: number;
  purchasedBalance?: number;
  message: string;
}

interface PaddleWebhookEnvelope {
  event_id?: string;
  event_type?: string;
  data?: Record<string, unknown>;
}

function parseCentsString(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.abs(Math.round(val));
  }
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number.parseInt(val.trim(), 10);
    return Number.isFinite(parsed) ? Math.abs(parsed) : null;
  }
  return null;
}

function getNestedRecord(
  obj: Record<string, unknown> | undefined,
  key: string
): Record<string, unknown> | undefined {
  const val = obj?.[key];
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

export function createSupabasePaymentWebhookStore(
  adminSupabase: SupabaseClient
): PaymentWebhookStore {
  return {
    async claimEvent(record) {
      const { error } = await adminSupabase.from("payment_events").insert({
        provider: record.provider,
        provider_event_id: record.providerEventId,
        event_type: record.eventType,
        user_id: record.userId,
        pack_id: record.packId,
        credits_delta: record.creditsDelta,
        amount_cents: record.amountCents,
        currency: record.currency,
        status: record.status,
        payload: record.payload,
      });

      if (error) {
        // Postgres unique violation on (provider, provider_event_id)
        if (error.code === "23505") {
          return { claimed: false };
        }
        throw new Error(`Failed to claim payment_events row: ${error.message}`);
      }
      return { claimed: true };
    },

    async finalizeEvent(provider, providerEventId, patch) {
      const updatePayload: Record<string, unknown> = {};
      if (patch.userId !== undefined) updatePayload.user_id = patch.userId;
      if (patch.packId !== undefined) updatePayload.pack_id = patch.packId;
      if (patch.creditsDelta !== undefined)
        updatePayload.credits_delta = patch.creditsDelta;
      if (patch.amountCents !== undefined)
        updatePayload.amount_cents = patch.amountCents;
      if (patch.currency !== undefined) updatePayload.currency = patch.currency;
      if (patch.status !== undefined) updatePayload.status = patch.status;
      if (patch.payload !== undefined) updatePayload.payload = patch.payload;

      if (Object.keys(updatePayload).length === 0) return;

      const { error } = await adminSupabase
        .from("payment_events")
        .update(updatePayload)
        .eq("provider", provider)
        .eq("provider_event_id", providerEventId);

      if (error) {
        throw new Error(`Failed to finalize payment_events row: ${error.message}`);
      }
    },

    async findPurchaseByTransactionId(transactionId, provider = "paddle") {
      const eventType =
        provider === "payhere"
          ? "payment.success"
          : provider === "lemonsqueezy"
            ? "order_created"
            : "transaction.completed";
      const { data, error } = await adminSupabase
        .from("payment_events")
        .select("user_id, pack_id, credits_delta, amount_cents")
        .eq("provider", provider)
        .eq("event_type", eventType)
        .eq("status", "processed")
        .contains("payload", { data: { id: transactionId } })
        .limit(1)
        .maybeSingle();

      if (error || !data || !data.user_id) return null;
      return {
        userId: String(data.user_id),
        packId: data.pack_id ? String(data.pack_id) : null,
        creditsDelta: Number(data.credits_delta ?? 0),
        amountCents:
          data.amount_cents !== null && data.amount_cents !== undefined
            ? Number(data.amount_cents)
            : null,
      };
    },

    grantPurchasedCredits: (input) => grantPurchasedCredits(adminSupabase, input),
    clawbackPurchasedCredits: (input) =>
      clawbackPurchasedCredits(adminSupabase, input),
    recordAffiliateCommission: async (input) => {
      await recordMoneyReferralCommission(adminSupabase, input);
    },
    reverseAffiliateCommission: async (input) => {
      await reverseMoneyReferralCommission(adminSupabase, input);
    },
  };
}

/**
 * Verifies, deduplicates, and processes a raw Paddle Billing webhook payload.
 *
 * Guarantees:
 *  - SANDBOX-only guard enforced
 *  - HMAC-SHA256 `Paddle-Signature` verified over raw body BEFORE parsing JSON
 *  - Strictly idempotent via `payment_events(provider, provider_event_id)` + ledger key
 *  - `transaction.completed`: adds pack credits to `purchased_credits` + `purchase` ledger row
 *  - Refunds & chargebacks (`adjustment.created` / `adjustment.updated` / `transaction.refunded`
 *    / `chargeback.created`): removes credits via `clawback_purchased_credits` (never negative)
 */
export async function processPaddleWebhookEvent(params: {
  rawBody: string;
  signatureHeader: string | null;
  webhookSecret: string;
  store: PaymentWebhookStore;
  env?: Record<string, string | undefined>;
  nowSeconds?: number;
}): Promise<WebhookProcessResult> {
  const env = params.env ?? process.env;
  getPaddleEnvironment(env);

  // 1. Verify HMAC signature BEFORE parsing JSON
  const sigCheck = verifyPaddleWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    params.webhookSecret,
    { nowSeconds: params.nowSeconds }
  );

  if (!sigCheck.valid) {
    return {
      httpStatus: 401,
      ok: false,
      duplicate: false,
      action: "invalid_signature",
      eventId: null,
      eventType: null,
      creditsDelta: 0,
      message: sigCheck.reason ?? "Invalid Paddle webhook signature.",
    };
  }

  // 2. Parse JSON envelope
  let envelope: PaddleWebhookEnvelope;
  try {
    envelope = JSON.parse(params.rawBody) as PaddleWebhookEnvelope;
  } catch {
    return {
      httpStatus: 400,
      ok: false,
      duplicate: false,
      action: "invalid_payload",
      eventId: null,
      eventType: null,
      creditsDelta: 0,
      message: "Webhook body is not valid JSON.",
    };
  }

  const eventId =
    typeof envelope.event_id === "string" && envelope.event_id.trim()
      ? envelope.event_id.trim()
      : null;
  const eventType =
    typeof envelope.event_type === "string" && envelope.event_type.trim()
      ? envelope.event_type.trim()
      : null;
  const data =
    envelope.data && typeof envelope.data === "object" ? envelope.data : null;

  if (!eventId || !eventType || !data) {
    return {
      httpStatus: 400,
      ok: false,
      duplicate: false,
      action: "invalid_payload",
      eventId,
      eventType,
      creditsDelta: 0,
      message: "Missing required event_id, event_type, or data fields.",
    };
  }

  // 3. Atomic idempotency claim
  const claim = await params.store.claimEvent({
    provider: "paddle",
    providerEventId: eventId,
    eventType,
    userId: null,
    packId: null,
    creditsDelta: null,
    amountCents: null,
    currency: typeof data.currency_code === "string" ? data.currency_code : null,
    status: "processed",
    payload: envelope as Record<string, unknown>,
  });

  if (!claim.claimed) {
    return {
      httpStatus: 200,
      ok: true,
      duplicate: true,
      action: "duplicate_ignored",
      eventId,
      eventType,
      creditsDelta: 0,
      message: `Duplicate Paddle event ${eventId} ignored (already processed).`,
    };
  }

  try {
    // ------------------------------------------------------------------
    // CASE A: Completed Credit Pack Purchase
    // ------------------------------------------------------------------
    if (eventType === "transaction.completed") {
      const customData = getNestedRecord(data, "custom_data");
      const userId =
        typeof customData?.user_id === "string" && customData.user_id.trim()
          ? customData.user_id.trim()
          : null;

      const items = Array.isArray(data.items)
        ? (data.items as Array<Record<string, unknown>>)
        : [];
      const firstItem = items[0];
      const firstPrice = getNestedRecord(firstItem, "price");
      const priceId =
        typeof firstPrice?.id === "string" ? firstPrice.id.trim() : "";
      const quantityRaw = Number(firstItem?.quantity ?? 1);
      const quantity =
        Number.isInteger(quantityRaw) && quantityRaw > 0 ? quantityRaw : 1;

      const packFromCustom =
        typeof customData?.pack_id === "string"
          ? getCreditPackById(customData.pack_id.trim())
          : null;
      const pack =
        packFromCustom ?? resolveCreditPackByPaddlePriceId(priceId, env);

      if (!userId || !pack) {
        await params.store.finalizeEvent("paddle", eventId, {
          userId,
          packId: pack?.id ?? null,
          status: "failed",
        });
        return {
          httpStatus: 422,
          ok: false,
          duplicate: false,
          action: "invalid_payload",
          eventId,
          eventType,
          creditsDelta: 0,
          message:
            "Unable to resolve user_id or configured credit pack from transaction.completed payload.",
        };
      }

      const creditsToGrant = roundToNumeric2(pack.credits * quantity);
      const details = getNestedRecord(data, "details");
      const totals = getNestedRecord(details, "totals");
      const amountCents =
        parseCentsString(totals?.total) ?? pack.priceCents * quantity;
      // Commission is calculated on subtotal excluding VAT/tax when available
      const commissionableCents =
        parseCentsString(totals?.subtotal) ?? amountCents;
      const currency =
        typeof data.currency_code === "string"
          ? data.currency_code
          : pack.currency;
      const txnId = typeof data.id === "string" ? data.id : eventId;

      const grantRes = await params.store.grantPurchasedCredits({
        userId,
        amount: creditsToGrant,
        idempotencyKey: `paddle:purchase:${eventId}`,
        note: `Purchased ${pack.name} pack (${creditsToGrant} credits, txn ${txnId})`,
      });

      if (!grantRes.alreadyProcessed && params.store.recordAffiliateCommission) {
        await params.store.recordAffiliateCommission({
          buyerUserId: userId,
          paddleEventId: eventId,
          paddleTransactionId: txnId,
          packId: pack.id,
          saleAmountCents: commissionableCents,
          currency,
        });
      }

      await params.store.finalizeEvent("paddle", eventId, {
        userId,
        packId: pack.id,
        creditsDelta: creditsToGrant,
        amountCents,
        currency,
        status: "processed",
      });

      return {
        httpStatus: 200,
        ok: true,
        duplicate: grantRes.alreadyProcessed,
        action: "purchased",
        eventId,
        eventType,
        creditsDelta: creditsToGrant,
        freeBalance: grantRes.freeBalance,
        purchasedBalance: grantRes.purchasedBalance,
        message: `Added ${creditsToGrant} purchased credits (${pack.name} pack).`,
      };
    }

    // ------------------------------------------------------------------
    // CASE B: Refunds & Chargebacks
    // ------------------------------------------------------------------
    const adjustmentAction =
      typeof data.action === "string" ? data.action.toLowerCase() : "";
    const adjustmentStatus =
      typeof data.status === "string" ? data.status.toLowerCase() : "";

    const isAdjustmentClawback =
      (eventType === "adjustment.created" || eventType === "adjustment.updated") &&
      (adjustmentAction === "refund" || adjustmentAction === "chargeback") &&
      (adjustmentStatus === "approved" || adjustmentStatus === "completed");

    const isDirectClawback =
      eventType === "transaction.refunded" || eventType === "chargeback.created";

    if (isAdjustmentClawback || isDirectClawback) {
      const customData = getNestedRecord(data, "custom_data");
      const transactionId =
        typeof data.transaction_id === "string"
          ? data.transaction_id.trim()
          : typeof data.id === "string"
            ? data.id.trim()
            : "";

      const originalPurchase = transactionId
        ? await params.store.findPurchaseByTransactionId(transactionId)
        : null;

      const userId =
        (typeof customData?.user_id === "string" && customData.user_id.trim()) ||
        originalPurchase?.userId ||
        null;

      const packFromCustom =
        typeof customData?.pack_id === "string"
          ? getCreditPackById(customData.pack_id.trim())
          : null;
      const packId = packFromCustom?.id ?? originalPurchase?.packId ?? null;
      const baseCredits =
        packFromCustom?.credits ?? originalPurchase?.creditsDelta ?? 0;

      if (!userId || baseCredits <= 0) {
        await params.store.finalizeEvent("paddle", eventId, {
          userId,
          packId,
          status: "ignored",
        });
        return {
          httpStatus: 200,
          ok: true,
          duplicate: false,
          action: "ignored",
          eventId,
          eventType,
          creditsDelta: 0,
          message:
            "Refund/chargeback event ignored because matching user/credit pack could not be resolved.",
        };
      }

      // Compute proportional clawback for partial refunds, or full pack credits
      const totals =
        getNestedRecord(data, "totals") ??
        getNestedRecord(getNestedRecord(data, "details"), "totals");
      const refundedCents = parseCentsString(totals?.total);
      const originalCents =
        originalPurchase?.amountCents ?? packFromCustom?.priceCents ?? null;

      let creditsToRemove = baseCredits;
      if (
        refundedCents !== null &&
        originalCents !== null &&
        originalCents > 0 &&
        refundedCents < originalCents
      ) {
        creditsToRemove = roundToNumeric2(
          Math.min(baseCredits, (baseCredits * refundedCents) / originalCents)
        );
      }

      const reasonLabel =
        adjustmentAction === "chargeback" || eventType === "chargeback.created"
          ? "Chargeback"
          : "Refund";

      const clawbackRes = await params.store.clawbackPurchasedCredits({
        userId,
        amount: creditsToRemove,
        idempotencyKey: `paddle:clawback:${eventId}`,
        note: `${reasonLabel} credit removal (${creditsToRemove} cr, txn ${transactionId || eventId})`,
      });

      if (transactionId && params.store.reverseAffiliateCommission) {
        await params.store.reverseAffiliateCommission({
          paddleTransactionId: transactionId,
          reason: `${reasonLabel} (Paddle event ${eventId})`,
        });
      }

      await params.store.finalizeEvent("paddle", eventId, {
        userId,
        packId,
        creditsDelta: -clawbackRes.amountRemoved,
        amountCents: refundedCents ?? originalCents,
        status: "processed",
      });

      return {
        httpStatus: 200,
        ok: true,
        duplicate: clawbackRes.alreadyProcessed,
        action: "clawback",
        eventId,
        eventType,
        creditsDelta: -clawbackRes.amountRemoved,
        freeBalance: clawbackRes.freeBalance,
        purchasedBalance: clawbackRes.purchasedBalance,
        message: `${reasonLabel} processed: removed ${clawbackRes.amountRemoved} purchased credits.`,
      };
    }

    // ------------------------------------------------------------------
    // CASE C: Non-billable / informational webhook event
    // ------------------------------------------------------------------
    await params.store.finalizeEvent("paddle", eventId, { status: "ignored" });
    return {
      httpStatus: 200,
      ok: true,
      duplicate: false,
      action: "ignored",
      eventId,
      eventType,
      creditsDelta: 0,
      message: `Event ${eventType} acknowledged and ignored.`,
    };
  } catch (err) {
    await params.store
      .finalizeEvent("paddle", eventId, { status: "failed" })
      .catch(() => {});
    throw err;
  }
}
