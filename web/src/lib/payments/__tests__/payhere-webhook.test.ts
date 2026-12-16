import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildPayHereCheckoutHash,
  buildPayHereNotifySig,
  createPayHereCheckout,
  verifyPayHereNotifySignature,
} from "../payhere";
import { processPayHereNotifyEvent } from "../payhere-webhook";
import type {
  PaymentEventRecord,
  PaymentProvider,
  PaymentWebhookStore,
} from "../webhook-processor";

const MERCHANT_ID = "1224567";
const MERCHANT_SECRET = "MzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyMzQ=";
const PAYHERE_ENV: Record<string, string> = {
  PAYHERE_ENVIRONMENT: "sandbox",
  PAYHERE_MERCHANT_ID: MERCHANT_ID,
  PAYHERE_MERCHANT_SECRET: MERCHANT_SECRET,
  PAYHERE_USD_TO_LKR_RATE: "300",
  NEXT_PUBLIC_APP_URL: "https://www.earnybee.com",
};

class MockPayHereStore implements PaymentWebhookStore {
  events = new Map<string, PaymentEventRecord>();
  balances = new Map<string, { free: number; purchased: number }>();

  seedUser(userId: string, free = 400, purchased = 0) {
    this.balances.set(userId, { free, purchased });
  }

  async claimEvent(record: PaymentEventRecord) {
    const key = `${record.provider}:${record.providerEventId}`;
    if (this.events.has(key)) return { claimed: false };
    this.events.set(key, { ...record });
    return { claimed: true };
  }

  async finalizeEvent(
    provider: PaymentProvider,
    providerEventId: string,
    patch: Partial<Omit<PaymentEventRecord, "provider" | "providerEventId">>
  ) {
    const key = `${provider}:${providerEventId}`;
    const existing = this.events.get(key);
    if (existing) this.events.set(key, { ...existing, ...patch });
  }

  async findPurchaseByTransactionId(
    transactionId: string,
    provider: PaymentProvider = "payhere"
  ) {
    for (const ev of this.events.values()) {
      const payloadData = (ev.payload as { data?: { id?: string } }).data;
      if (
        ev.provider === provider &&
        payloadData?.id === transactionId &&
        (ev.creditsDelta ?? 0) > 0 &&
        ev.userId
      ) {
        return {
          userId: ev.userId,
          packId: ev.packId,
          creditsDelta: ev.creditsDelta ?? 0,
          amountCents: ev.amountCents,
        };
      }
    }
    return null;
  }

  async grantPurchasedCredits(input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note: string;
  }) {
    const b = this.balances.get(input.userId) ?? { free: 400, purchased: 0 };
    b.purchased += input.amount;
    this.balances.set(input.userId, b);
    return {
      ok: true,
      alreadyProcessed: false,
      freeBalance: b.free,
      purchasedBalance: b.purchased,
    };
  }

  async clawbackPurchasedCredits(input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note: string;
  }) {
    const b = this.balances.get(input.userId) ?? { free: 400, purchased: 0 };
    const amountRemoved = Math.min(b.purchased, input.amount);
    b.purchased -= amountRemoved;
    this.balances.set(input.userId, b);
    return {
      ok: true,
      alreadyProcessed: false,
      amountRemoved,
      freeBalance: b.free,
      purchasedBalance: b.purchased,
    };
  }
}

describe("PayHere Sri Lanka checkout & notify_url webhook", () => {
  it("computes uppercase MD5 checkout hash and LKR conversion cleanly", () => {
    const checkout = createPayHereCheckout(
      {
        userId: "u-lk-1",
        userEmail: "creator@earnybee.com",
        firstName: "Binuka",
        lastName: "Dinsara",
        packId: "creator",
        originUrl: "https://www.earnybee.com",
      },
      PAYHERE_ENV
    );

    assert.equal(checkout.connected, true);
    assert.equal(checkout.currency, "LKR");
    assert.equal(checkout.amountFormatted, "5700.00"); // $19 * 300 LKR
    assert.equal(checkout.actionUrl, "https://sandbox.payhere.lk/pay/checkout");
    assert.ok(checkout.fields);
    assert.equal(
      checkout.fields!.notify_url,
      "https://www.earnybee.com/api/webhooks/payhere"
    );
    const recomputed = buildPayHereCheckoutHash({
      merchantId: MERCHANT_ID,
      orderId: checkout.orderId,
      amountFormatted: "5700.00",
      currency: "LKR",
      merchantSecret: MERCHANT_SECRET,
    });
    assert.equal(checkout.fields!.hash, recomputed);
  });

  it("verifies valid PayHere md5sig, grants 2,500 credits on status_code=2, deduplicates, and claws back on status_code=-3", async () => {
    const store = new MockPayHereStore();
    store.seedUser("u-lk-2", 400, 0);

    const orderId = "EB-CREATOR-1765900000-ABCD1234";
    const sigSuccess = buildPayHereNotifySig({
      merchantId: MERCHANT_ID,
      orderId,
      payhereAmount: "5700.00",
      payhereCurrency: "LKR",
      statusCode: "2",
      merchantSecret: MERCHANT_SECRET,
    });
    assert.equal(
      verifyPayHereNotifySignature({
        merchantId: MERCHANT_ID,
        orderId,
        payhereAmount: "5700.00",
        payhereCurrency: "LKR",
        statusCode: "2",
        md5sig: sigSuccess,
        merchantSecret: MERCHANT_SECRET,
      }).valid,
      true
    );

    const successParams = {
      merchant_id: MERCHANT_ID,
      order_id: orderId,
      payment_id: "320025040001",
      payhere_amount: "5700.00",
      payhere_currency: "LKR",
      status_code: "2",
      md5sig: sigSuccess,
      custom_1: "u-lk-2",
      custom_2: "creator",
    };

    const first = await processPayHereNotifyEvent({
      params: successParams,
      merchantId: MERCHANT_ID,
      merchantSecret: MERCHANT_SECRET,
      store,
      env: PAYHERE_ENV,
    });
    assert.equal(first.httpStatus, 200);
    assert.equal(first.action, "purchased");
    assert.equal(first.creditsDelta, 2500);
    assert.equal(store.balances.get("u-lk-2")!.purchased, 2500);

    // Duplicate callback ignored
    const replay = await processPayHereNotifyEvent({
      params: successParams,
      merchantId: MERCHANT_ID,
      merchantSecret: MERCHANT_SECRET,
      store,
      env: PAYHERE_ENV,
    });
    assert.equal(replay.duplicate, true);
    assert.equal(store.balances.get("u-lk-2")!.purchased, 2500);

    // Forged signature rejected with 401
    const forged = await processPayHereNotifyEvent({
      params: { ...successParams, md5sig: "DEADBEEF" },
      merchantId: MERCHANT_ID,
      merchantSecret: MERCHANT_SECRET,
      store,
      env: PAYHERE_ENV,
    });
    assert.equal(forged.httpStatus, 401);

    // Chargeback (status_code = -3) claws back 2,500 credits
    const sigCb = buildPayHereNotifySig({
      merchantId: MERCHANT_ID,
      orderId,
      payhereAmount: "5700.00",
      payhereCurrency: "LKR",
      statusCode: "-3",
      merchantSecret: MERCHANT_SECRET,
    });
    const cbRes = await processPayHereNotifyEvent({
      params: {
        ...successParams,
        status_code: "-3",
        md5sig: sigCb,
      },
      merchantId: MERCHANT_ID,
      merchantSecret: MERCHANT_SECRET,
      store,
      env: PAYHERE_ENV,
    });
    assert.equal(cbRes.httpStatus, 200);
    assert.equal(cbRes.action, "clawback");
    assert.equal(cbRes.creditsDelta, -2500);
    assert.equal(store.balances.get("u-lk-2")!.purchased, 0);
    assert.equal(store.balances.get("u-lk-2")!.free, 400);
  });
});
