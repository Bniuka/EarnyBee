import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildLemonSqueezySignature,
  createLemonSqueezyCheckout,
  verifyLemonSqueezyWebhookSignature,
} from "../lemonsqueezy";
import { processLemonSqueezyWebhookEvent } from "../lemonsqueezy-webhook";
import type {
  PaymentEventRecord,
  PaymentProvider,
  PaymentWebhookStore,
} from "../webhook-processor";

const TEST_SECRET = "ls_whsec_test_secret_123456";
const LS_ENV: Record<string, string> = {
  LEMONSQUEEZY_API_KEY: "eyJtest_live_api_key",
  LEMONSQUEEZY_STORE_ID: "99887",
  LEMONSQUEEZY_VARIANT_ID_STARTER: "501001",
  LEMONSQUEEZY_VARIANT_ID_CREATOR: "501002",
  LEMONSQUEEZY_VARIANT_ID_PRO: "501003",
};

class MockLsStore implements PaymentWebhookStore {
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
    if (existing) {
      this.events.set(key, { ...existing, ...patch });
    }
  }

  async findPurchaseByTransactionId(
    transactionId: string,
    provider: PaymentProvider = "paddle"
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

describe("Lemon Squeezy checkout & webhook processor", () => {
  it("verifies valid X-Signature HMAC-SHA256 and rejects tampered payloads", () => {
    const body = JSON.stringify({ meta: { event_name: "order_created" } });
    const sig = buildLemonSqueezySignature(body, TEST_SECRET);
    assert.equal(
      verifyLemonSqueezyWebhookSignature(body, sig, TEST_SECRET).valid,
      true
    );
    assert.equal(
      verifyLemonSqueezyWebhookSignature(body + " ", sig, TEST_SECRET).valid,
      false
    );
  });

  it("creates hosted Lemon Squeezy checkout URL with user custom_data", async () => {
    let capturedBody = "";
    const mockFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit
    ) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          data: {
            id: "chk_001",
            attributes: {
              url: "https://earnybee.lemonsqueezy.com/checkout/custom/abc",
            },
          },
        }),
        { status: 201, headers: { "Content-Type": "application/vnd.api+json" } }
      );
    }) as unknown as typeof fetch;

    const res = await createLemonSqueezyCheckout(
      {
        userId: "u-123",
        userEmail: "creator@earnybee.com",
        packId: "creator",
        returnUrl: "https://www.earnybee.com/billing?checkout=complete",
      },
      LS_ENV,
      mockFetch
    );

    assert.equal(res.connected, true);
    assert.equal(
      res.checkoutUrl,
      "https://earnybee.lemonsqueezy.com/checkout/custom/abc"
    );
    assert.match(capturedBody, /"501002"/);
    assert.match(capturedBody, /"u-123"/);
  });

  it("grants 2,500 credits on paid order_created, deduplicates replays, and claws back on order_refunded", async () => {
    const store = new MockLsStore();
    store.seedUser("u-ls-1", 400, 0);

    const orderPayload = JSON.stringify({
      meta: {
        event_name: "order_created",
        custom_data: { user_id: "u-ls-1", pack_id: "creator", credits: "2500" },
      },
      data: {
        id: "ord_778899",
        type: "orders",
        attributes: {
          status: "paid",
          currency: "USD",
          subtotal_usd: 1900,
          total_usd: 1900,
          first_order_item: { variant_id: 501002 },
        },
      },
    });
    const orderSig = buildLemonSqueezySignature(orderPayload, TEST_SECRET);

    const first = await processLemonSqueezyWebhookEvent({
      rawBody: orderPayload,
      signatureHeader: orderSig,
      webhookSecret: TEST_SECRET,
      store,
      env: LS_ENV,
    });
    assert.equal(first.httpStatus, 200);
    assert.equal(first.action, "purchased");
    assert.equal(first.creditsDelta, 2500);
    assert.equal(store.balances.get("u-ls-1")!.purchased, 2500);

    // Replay -> duplicate_ignored
    const replay = await processLemonSqueezyWebhookEvent({
      rawBody: orderPayload,
      signatureHeader: orderSig,
      webhookSecret: TEST_SECRET,
      store,
      env: LS_ENV,
    });
    assert.equal(replay.duplicate, true);
    assert.equal(store.balances.get("u-ls-1")!.purchased, 2500);

    // Refund -> removes 2,500 credits
    const refundPayload = JSON.stringify({
      meta: { event_name: "order_refunded" },
      data: {
        id: "ord_778899",
        type: "orders",
        attributes: {
          status: "refunded",
          currency: "USD",
          total_usd: 1900,
          refunded_amount_usd: 1900,
        },
      },
    });
    const refundRes = await processLemonSqueezyWebhookEvent({
      rawBody: refundPayload,
      signatureHeader: buildLemonSqueezySignature(refundPayload, TEST_SECRET),
      webhookSecret: TEST_SECRET,
      store,
      env: LS_ENV,
    });
    assert.equal(refundRes.httpStatus, 200);
    assert.equal(refundRes.action, "clawback");
    assert.equal(refundRes.creditsDelta, -2500);
    assert.equal(store.balances.get("u-ls-1")!.purchased, 0);
    assert.equal(store.balances.get("u-ls-1")!.free, 400);
  });
});
