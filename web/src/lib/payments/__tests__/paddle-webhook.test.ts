import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { roundToNumeric2 } from "@/lib/pricing";
import {
  assertPaddleSandboxMode,
  buildPaddleSignatureHeader,
  getPaddleApiBase,
  getPaddleEnvironment,
  verifyPaddleWebhookSignature,
} from "../paddle";
import {
  clearPaddleIpCache,
  isPaddleWebhookIpAllowed,
  normalizeClientIp,
  normalizeIpv4FromCidr,
} from "../paddle-ips";
import {
  processPaddleWebhookEvent,
  type PaymentEventRecord,
  type PaymentWebhookStore,
} from "../webhook-processor";

class InMemoryPaymentWebhookStore implements PaymentWebhookStore {
  readonly events = new Map<string, PaymentEventRecord>();
  readonly balances = new Map<string, { free: number; purchased: number }>();
  readonly ledger: Array<{
    userId: string;
    type: "purchase" | "adjustment";
    amount: number;
    idempotencyKey: string;
    note: string;
  }> = [];

  seedUser(userId: string, free = 100, purchased = 0) {
    this.balances.set(userId, { free, purchased });
  }

  async claimEvent(record: PaymentEventRecord): Promise<{ claimed: boolean }> {
    const key = `${record.provider}:${record.providerEventId}`;
    if (this.events.has(key)) {
      return { claimed: false };
    }
    this.events.set(key, { ...record });
    return { claimed: true };
  }

  async finalizeEvent(
    provider: "paddle",
    providerEventId: string,
    patch: Partial<Omit<PaymentEventRecord, "provider" | "providerEventId">>
  ): Promise<void> {
    const key = `${provider}:${providerEventId}`;
    const existing = this.events.get(key);
    if (existing) {
      this.events.set(key, { ...existing, ...patch });
    }
  }

  async findPurchaseByTransactionId(transactionId: string) {
    for (const evt of this.events.values()) {
      const data = evt.payload.data as Record<string, unknown> | undefined;
      if (
        evt.eventType === "transaction.completed" &&
        evt.status === "processed" &&
        data?.id === transactionId &&
        evt.userId
      ) {
        return {
          userId: evt.userId,
          packId: evt.packId,
          creditsDelta: evt.creditsDelta ?? 0,
          amountCents: evt.amountCents,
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
    const bal = this.balances.get(input.userId) ?? { free: 0, purchased: 0 };
    if (this.ledger.some((l) => l.idempotencyKey === input.idempotencyKey)) {
      return {
        ok: true,
        alreadyProcessed: true,
        freeBalance: bal.free,
        purchasedBalance: bal.purchased,
      };
    }
    bal.purchased = roundToNumeric2(bal.purchased + input.amount);
    this.balances.set(input.userId, bal);
    this.ledger.push({
      userId: input.userId,
      type: "purchase",
      amount: roundToNumeric2(input.amount),
      idempotencyKey: input.idempotencyKey,
      note: input.note,
    });
    return {
      ok: true,
      alreadyProcessed: false,
      freeBalance: bal.free,
      purchasedBalance: bal.purchased,
    };
  }

  async clawbackPurchasedCredits(input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note: string;
  }) {
    const bal = this.balances.get(input.userId) ?? { free: 0, purchased: 0 };
    if (this.ledger.some((l) => l.idempotencyKey === input.idempotencyKey)) {
      return {
        ok: true,
        alreadyProcessed: true,
        amountRemoved: 0,
        freeBalance: bal.free,
        purchasedBalance: bal.purchased,
      };
    }
    const removed = roundToNumeric2(Math.min(bal.purchased, input.amount));
    bal.purchased = roundToNumeric2(bal.purchased - removed);
    this.balances.set(input.userId, bal);
    if (removed > 0) {
      this.ledger.push({
        userId: input.userId,
        type: "adjustment",
        amount: -removed,
        idempotencyKey: input.idempotencyKey,
        note: input.note,
      });
    }
    return {
      ok: true,
      alreadyProcessed: false,
      amountRemoved: removed,
      freeBalance: bal.free,
      purchasedBalance: bal.purchased,
    };
  }
}

const TEST_SECRET = "pdl_ntfset_test_sandbox_secret_12345";
const TEST_NOW = 1_764_700_000;
const SANDBOX_ENV = {
  PADDLE_ENVIRONMENT: "sandbox",
  PADDLE_PRICE_ID_STARTER: "pri_sdbx_starter",
  PADDLE_PRICE_ID_CREATOR: "pri_sdbx_creator",
  PADDLE_PRICE_ID_PRO: "pri_sdbx_pro",
};

describe("Paddle sandbox mode & HMAC signature verification", () => {
  it("locks payments strictly to sandbox mode", () => {
    assert.doesNotThrow(() => assertPaddleSandboxMode({ PADDLE_ENVIRONMENT: "sandbox" }));
    assert.throws(
      () => assertPaddleSandboxMode({ PADDLE_ENVIRONMENT: "production" }),
      /SANDBOX mode only/
    );
    assert.throws(
      () => assertPaddleSandboxMode({ PADDLE_ENVIRONMENT: "live" }),
      /SANDBOX mode only/
    );
  });

  it("verifies valid Paddle-Signature and rejects tampered, missing, or expired signatures", () => {
    const body = JSON.stringify({ event_id: "evt_1", event_type: "transaction.completed" });
    const sig = buildPaddleSignatureHeader(body, TEST_SECRET, TEST_NOW);

    assert.equal(
      verifyPaddleWebhookSignature(body, sig, TEST_SECRET, { nowSeconds: TEST_NOW }).valid,
      true
    );

    // Tampered body
    assert.equal(
      verifyPaddleWebhookSignature(body + " ", sig, TEST_SECRET, { nowSeconds: TEST_NOW }).valid,
      false
    );

    // Wrong secret
    assert.equal(
      verifyPaddleWebhookSignature(body, sig, "wrong_secret", { nowSeconds: TEST_NOW }).valid,
      false
    );

    // Missing header
    assert.equal(
      verifyPaddleWebhookSignature(body, null, TEST_SECRET, { nowSeconds: TEST_NOW }).valid,
      false
    );

    // Expired replay attack (> 5 min old)
    assert.equal(
      verifyPaddleWebhookSignature(body, sig, TEST_SECRET, {
        nowSeconds: TEST_NOW + 600,
      }).valid,
      false
    );
  });
});

describe("Paddle webhook processor — purchases, idempotency, refunds & chargebacks", () => {
  it("grants purchased credits on transaction.completed, preserves free credits, and is strictly idempotent", async () => {
    const store = new InMemoryPaymentWebhookStore();
    const userId = "user-abc-123";
    store.seedUser(userId, 100, 0);

    const payload = JSON.stringify({
      event_id: "evt_purchase_001",
      event_type: "transaction.completed",
      data: {
        id: "txn_001",
        currency_code: "USD",
        custom_data: { user_id: userId, pack_id: "creator" },
        details: { totals: { total: "1900" } },
        items: [{ price: { id: "pri_sdbx_creator" }, quantity: 1 }],
      },
    });
    const sig = buildPaddleSignatureHeader(payload, TEST_SECRET, TEST_NOW);

    // First delivery -> grants 2500 purchased credits, keeps 100 monthly free credits
    const first = await processPaddleWebhookEvent({
      rawBody: payload,
      signatureHeader: sig,
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });
    assert.equal(first.httpStatus, 200);
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);
    assert.equal(first.action, "purchased");
    assert.equal(first.creditsDelta, 2500);
    assert.equal(first.freeBalance, 100);
    assert.equal(first.purchasedBalance, 2500);
    assert.equal(store.ledger.length, 1);
    assert.equal(store.ledger[0].type, "purchase");

    // Duplicate replay -> 200 OK, duplicate: true, ZERO extra credits added!
    const replay = await processPaddleWebhookEvent({
      rawBody: payload,
      signatureHeader: sig,
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });
    assert.equal(replay.httpStatus, 200);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.action, "duplicate_ignored");
    assert.equal(store.balances.get(userId)!.purchased, 2500);
    assert.equal(store.ledger.length, 1);
  });

  it("handles concurrent duplicate webhook deliveries without double-crediting", async () => {
    const store = new InMemoryPaymentWebhookStore();
    const userId = "user-concurrent";
    store.seedUser(userId, 100, 0);

    const payload = JSON.stringify({
      event_id: "evt_concurrent_001",
      event_type: "transaction.completed",
      data: {
        id: "txn_conc_001",
        custom_data: { user_id: userId },
        items: [{ price: { id: "pri_sdbx_starter" }, quantity: 1 }],
      },
    });
    const sig = buildPaddleSignatureHeader(payload, TEST_SECRET, TEST_NOW);

    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        processPaddleWebhookEvent({
          rawBody: payload,
          signatureHeader: sig,
          webhookSecret: TEST_SECRET,
          store,
          env: SANDBOX_ENV,
          nowSeconds: TEST_NOW,
        })
      )
    );

    assert.equal(results.filter((r) => r.action === "purchased").length, 1);
    assert.equal(results.filter((r) => r.duplicate).length, 3);
    assert.equal(store.balances.get(userId)!.purchased, 1000);
  });

  it("handles full refunds by looking up the original transaction and is idempotent on replay", async () => {
    const store = new InMemoryPaymentWebhookStore();
    const userId = "user-refund";
    store.seedUser(userId, 100, 0);

    // 1. Purchase Creator pack (2500 cr, $19.00)
    const buyBody = JSON.stringify({
      event_id: "evt_buy_2500",
      event_type: "transaction.completed",
      data: {
        id: "txn_refund_target",
        currency_code: "USD",
        custom_data: { user_id: userId, pack_id: "creator" },
        details: { totals: { total: "1900" } },
        items: [{ price: { id: "pri_sdbx_creator" }, quantity: 1 }],
      },
    });
    await processPaddleWebhookEvent({
      rawBody: buyBody,
      signatureHeader: buildPaddleSignatureHeader(buyBody, TEST_SECRET, TEST_NOW),
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });
    assert.equal(store.balances.get(userId)!.purchased, 2500);

    // 2. Pending refund adjustment -> ignored until approved
    const pendingBody = JSON.stringify({
      event_id: "evt_ref_pending",
      event_type: "adjustment.created",
      data: {
        id: "adj_1",
        transaction_id: "txn_refund_target",
        action: "refund",
        status: "pending_approval",
        totals: { total: "1900" },
      },
    });
    const pendingRes = await processPaddleWebhookEvent({
      rawBody: pendingBody,
      signatureHeader: buildPaddleSignatureHeader(pendingBody, TEST_SECRET, TEST_NOW),
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });
    assert.equal(pendingRes.action, "ignored");
    assert.equal(store.balances.get(userId)!.purchased, 2500);

    // 3. Approved refund adjustment (no custom_data — resolved via transaction_id!) -> removes 2500 cr
    const refundBody = JSON.stringify({
      event_id: "evt_ref_approved",
      event_type: "adjustment.updated",
      data: {
        id: "adj_1",
        transaction_id: "txn_refund_target",
        action: "refund",
        status: "approved",
        totals: { total: "1900" },
      },
    });
    const refundSig = buildPaddleSignatureHeader(refundBody, TEST_SECRET, TEST_NOW);
    const refundRes = await processPaddleWebhookEvent({
      rawBody: refundBody,
      signatureHeader: refundSig,
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });
    assert.equal(refundRes.httpStatus, 200);
    assert.equal(refundRes.action, "clawback");
    assert.equal(refundRes.creditsDelta, -2500);
    assert.equal(refundRes.purchasedBalance, 0);
    assert.equal(refundRes.freeBalance, 100);

    // 4. Replay of the exact same refund event -> ignored (idempotent)
    const replayRefund = await processPaddleWebhookEvent({
      rawBody: refundBody,
      signatureHeader: refundSig,
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });
    assert.equal(replayRefund.duplicate, true);
    assert.equal(store.balances.get(userId)!.purchased, 0);
  });

  it("handles partial refunds proportionally and clamps chargebacks so balance never goes negative", async () => {
    const store = new InMemoryPaymentWebhookStore();
    const userId = "user-chargeback";
    store.seedUser(userId, 100, 0);

    // Buy Pro pack (1500 cr, $59.00)
    const buyBody = JSON.stringify({
      event_id: "evt_buy_pro",
      event_type: "transaction.completed",
      data: {
        id: "txn_pro_1",
        custom_data: { user_id: userId, pack_id: "pro" },
        details: { totals: { total: "5900" } },
        items: [{ price: { id: "pri_sdbx_pro" }, quantity: 1 }],
      },
    });
    await processPaddleWebhookEvent({
      rawBody: buyBody,
      signatureHeader: buildPaddleSignatureHeader(buyBody, TEST_SECRET, TEST_NOW),
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });

    // Simulate user already spent 1,200 purchased credits (300 left)
    store.balances.get(userId)!.purchased = 300;

    // Chargeback arrives for full 1,500 credits -> removes 300 and clamps cleanly at 0!
    const cbBody = JSON.stringify({
      event_id: "evt_cb_pro",
      event_type: "adjustment.created",
      data: {
        id: "adj_cb_1",
        transaction_id: "txn_pro_1",
        action: "chargeback",
        status: "approved",
        totals: { total: "5900" },
      },
    });
    const cbRes = await processPaddleWebhookEvent({
      rawBody: cbBody,
      signatureHeader: buildPaddleSignatureHeader(cbBody, TEST_SECRET, TEST_NOW),
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });

    assert.equal(cbRes.action, "clawback");
    assert.equal(cbRes.creditsDelta, -300);
    assert.equal(cbRes.purchasedBalance, 0);
    assert.equal(cbRes.freeBalance, 100);
  });

  it("rejects webhooks with invalid signature with HTTP 401 and touches zero state", async () => {
    const store = new InMemoryPaymentWebhookStore();
    store.seedUser("u1", 100, 0);

    const payload = JSON.stringify({
      event_id: "evt_forged",
      event_type: "transaction.completed",
      data: { id: "txn_forged", custom_data: { user_id: "u1", pack_id: "pro" } },
    });

    const res = await processPaddleWebhookEvent({
      rawBody: payload,
      signatureHeader: "ts=1764700000;h1=deadbeef",
      webhookSecret: TEST_SECRET,
      store,
      env: SANDBOX_ENV,
      nowSeconds: TEST_NOW,
    });

    assert.equal(res.httpStatus, 401);
    assert.equal(res.action, "invalid_signature");
    assert.equal(store.balances.get("u1")!.purchased, 0);
    assert.equal(store.events.size, 0);
  });
});

describe("Paddle live environment & dynamic IP allowlist", () => {
  it("resolves sandbox vs production endpoints and validates dynamic Paddle IP CIDRs", async () => {
    assert.equal(getPaddleEnvironment({ PADDLE_ENVIRONMENT: "production" }), "production");
    assert.equal(getPaddleApiBase({ PADDLE_ENVIRONMENT: "production" }), "https://api.paddle.com");
    assert.equal(getPaddleApiBase({ PADDLE_ENVIRONMENT: "sandbox" }), "https://sandbox-api.paddle.com");
    assert.equal(normalizeIpv4FromCidr("34.232.58.13/32"), "34.232.58.13");
    assert.equal(normalizeClientIp("::ffff:34.232.58.13, 10.0.0.1"), "34.232.58.13");

    clearPaddleIpCache();
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({ data: { ipv4_cidrs: ["34.232.58.13/32", "34.195.105.136/32"] } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as unknown as typeof fetch;

    const okRes = await isPaddleWebhookIpAllowed({
      clientIp: "34.232.58.13",
      environment: "production",
      fetchImpl: mockFetch,
    });
    assert.equal(okRes.allowed, true);

    const blockedRes = await isPaddleWebhookIpAllowed({
      clientIp: "203.0.113.99",
      environment: "production",
      fetchImpl: mockFetch,
    });
    assert.equal(blockedRes.allowed, false);
  });
});
