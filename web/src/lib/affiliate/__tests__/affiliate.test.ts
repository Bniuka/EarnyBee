import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ADMIN_PROMO_COMMISSION_RATE,
  COMMISSION_HOLD_DAYS,
  CREDIT_UNLOCK_COMMISSION_RATE,
  CREDITS_PER_QUALIFIED_REFERRAL,
  MIN_WITHDRAWAL_CENTS,
  MONTHLY_REFERRAL_CREDITS_CAP,
  REQUIRED_CREDIT_REFERRALS_FOR_MONEY,
  isAffiliateAdminEmail,
} from "../constants";
import {
  calculateCommissionCents,
  computeAffiliateBalances,
  evaluateReferralFraudRisk,
  hashNetworkIdentifier,
  isDisposableEmailDomain,
  maskPayoutDetails,
  normalizeEmailForAntiAbuse,
} from "../anti-abuse";
import { buildPaddleSignatureHeader } from "../../payments/paddle";
import {
  processPaddleWebhookEvent,
  type PaymentEventRecord,
  type PaymentWebhookStore,
} from "../../payments/webhook-processor";

describe("Affiliate constants & admin access", () => {
  it("enforces expected two-track program rules", () => {
    assert.equal(CREDITS_PER_QUALIFIED_REFERRAL, 100);
    assert.equal(REQUIRED_CREDIT_REFERRALS_FOR_MONEY, 25);
    assert.equal(CREDIT_UNLOCK_COMMISSION_RATE, 25);
    assert.equal(ADMIN_PROMO_COMMISSION_RATE, 30);
    assert.equal(MIN_WITHDRAWAL_CENTS, 1000); // $10.00
    assert.equal(COMMISSION_HOLD_DAYS, 14);
    assert.equal(MONTHLY_REFERRAL_CREDITS_CAP, 2500);
  });

  it("recognizes binukadin2009@gmail.com as Admin case-insensitively", () => {
    assert.equal(isAffiliateAdminEmail("binukadin2009@gmail.com", {}), true);
    assert.equal(isAffiliateAdminEmail("  BINUKADIN2009@GMAIL.COM ", {}), true);
    assert.equal(isAffiliateAdminEmail("other.user@gmail.com", {}), false);
    assert.equal(isAffiliateAdminEmail(null, {}), false);
    assert.equal(isAffiliateAdminEmail("", {}), false);
  });

  it("supports extra admins via AFFILIATE_ADMIN_EMAILS env", () => {
    const env = { AFFILIATE_ADMIN_EMAILS: "co-admin@earnybee.com, ops@earnybee.com" };
    assert.equal(isAffiliateAdminEmail("binukadin2009@gmail.com", env), true);
    assert.equal(isAffiliateAdminEmail("co-admin@earnybee.com", env), true);
    assert.equal(isAffiliateAdminEmail("ops@earnybee.com", env), true);
    assert.equal(isAffiliateAdminEmail("random@earnybee.com", env), false);
  });
});

describe("Affiliate anti-abuse email & network helpers", () => {
  it("normalizes Gmail dot tricks, +tags, and googlemail.com aliases", () => {
    assert.equal(
      normalizeEmailForAntiAbuse("B.i.n.u+farm1@gmail.com"),
      "binu@gmail.com"
    );
    assert.equal(
      normalizeEmailForAntiAbuse("  Binu.Dev+promo@googlemail.com "),
      "binudev@gmail.com"
    );
    // Non-Gmail preserves dots but still strips +tag
    assert.equal(
      normalizeEmailForAntiAbuse("first.last+test@company.lk"),
      "first.last@company.lk"
    );
  });

  it("blocks disposable email domains and their subdomains", () => {
    assert.equal(isDisposableEmailDomain("farmer@mailinator.com"), true);
    assert.equal(isDisposableEmailDomain("bot@tempmail.com"), true);
    assert.equal(isDisposableEmailDomain("burner@sub.yopmail.com"), true);
    assert.equal(isDisposableEmailDomain("creator@gmail.com"), false);
    assert.equal(isDisposableEmailDomain("studio@earnybee.com"), false);
  });

  it("hashes network identifiers deterministically and ignores unknown IPs", () => {
    assert.equal(hashNetworkIdentifier(null), null);
    assert.equal(hashNetworkIdentifier(""), null);
    assert.equal(hashNetworkIdentifier("unknown"), null);

    const h1 = hashNetworkIdentifier("203.94.70.12");
    const h2 = hashNetworkIdentifier("203.94.70.12");
    const h3 = hashNetworkIdentifier("203.94.70.13");
    assert.ok(h1 && h1.length === 32);
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });
});

describe("Affiliate fraud risk evaluator", () => {
  const baseInput = {
    affiliateUserId: "aff-user-1",
    affiliateEmail: "creator.pro@gmail.com",
    affiliateSignupIpHash: "iphash-affiliate-001",
    affiliateStatus: "active" as const,
    referredUserId: "ref-user-2",
    referredEmail: "genuine.viewer@outlook.com",
    referredIpHash: "iphash-viewer-002",
    duplicateIpForAffiliate: false,
    duplicateNormalizedEmailForAffiliate: false,
    rolling30dCreditsAwarded: 400,
  };

  it("allows clean, legitimate referrals", () => {
    const res = evaluateReferralFraudRisk(baseInput);
    assert.deepEqual(res, {
      allowed: true,
      flaggedAbuse: false,
      reason: null,
      cappedMonthlyCredits: false,
    });
  });

  it("blocks suspended affiliates", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      affiliateStatus: "suspended",
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
  });

  it("blocks direct self-referral by user ID", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      referredUserId: baseInput.affiliateUserId,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
  });

  it("blocks Gmail dot/+tag alias self-referrals", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      referredEmail: "creatorpro+alt99@googlemail.com",
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
    assert.match(res.reason ?? "", /normalized email/i);
  });

  it("blocks disposable email signups", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      referredEmail: "throwaway@10minutemail.com",
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
    assert.match(res.reason ?? "", /disposable/i);
  });

  it("blocks signups coming from the affiliate's own IP", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      referredIpHash: baseInput.affiliateSignupIpHash,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
    assert.match(res.reason ?? "", /own network IP/i);
  });

  it("blocks duplicate IP farming for the same affiliate", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      duplicateIpForAffiliate: true,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
  });

  it("blocks duplicate normalized email for the same affiliate", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      duplicateNormalizedEmailForAffiliate: true,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.flaggedAbuse, true);
  });

  it("caps bonus credits after hitting rolling 30-day cap without flagging as abuse", () => {
    const res = evaluateReferralFraudRisk({
      ...baseInput,
      rolling30dCreditsAwarded: MONTHLY_REFERRAL_CREDITS_CAP,
    });
    assert.equal(res.allowed, true);
    assert.equal(res.flaggedAbuse, false);
    assert.equal(res.cappedMonthlyCredits, true);
  });
});

describe("Affiliate commission & balance ledger calculations", () => {
  it("computes exact cent commissions for 25% and 30% tiers", () => {
    // Starter $9 (900c), Creator $24 (2400c), Pro $59 (5900c)
    assert.equal(calculateCommissionCents(900, 25), 225);
    assert.equal(calculateCommissionCents(2400, 25), 600);
    assert.equal(calculateCommissionCents(5900, 25), 1475);

    assert.equal(calculateCommissionCents(900, 30), 270);
    assert.equal(calculateCommissionCents(2400, 30), 720);
    assert.equal(calculateCommissionCents(5900, 30), 1770);

    assert.equal(calculateCommissionCents(0, 30), 0);
    assert.equal(calculateCommissionCents(-500, 25), 0);
  });

  it("computes pending, available, withdrawn, and reversed balances accurately", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const commissions = [
      // Matured (past 14-day hold) -> $17.70
      {
        commissionCents: 1770,
        status: "pending" as const,
        availableAt: "2026-12-19T00:00:00.000Z",
      },
      // Already marked available -> $7.20
      {
        commissionCents: 720,
        status: "available" as const,
        availableAt: "2026-12-10T00:00:00.000Z",
      },
      // Still within 14-day hold -> $6.00 pending
      {
        commissionCents: 600,
        status: "pending" as const,
        availableAt: "2026-12-28T00:00:00.000Z",
      },
      // Refunded / reversed -> $2.70 reversed (excluded from earned)
      {
        commissionCents: 270,
        status: "reversed" as const,
        availableAt: "2026-12-10T00:00:00.000Z",
      },
    ];
    const withdrawals = [
      // Paid $10.00
      { amountCents: 1000, status: "paid" as const },
      // Pending payout $5.00
      { amountCents: 500, status: "pending" as const },
      // Rejected payout $12.00 (should NOT reduce available balance)
      { amountCents: 1200, status: "rejected" as const },
    ];

    const balances = computeAffiliateBalances(commissions, withdrawals, now);
    assert.equal(balances.totalEarnedCents, 1770 + 720 + 600);
    assert.equal(balances.pendingCents, 600);
    assert.equal(balances.withdrawnCents, 1000);
    assert.equal(balances.pendingWithdrawalCents, 500);
    assert.equal(balances.reversedCents, 270);
    // Gross available = 1770 + 720 = 2490; minus 1000 paid - 500 pending = 990
    assert.equal(balances.availableCents, 990);
  });

  it("never produces a negative available balance even if a post-payout reversal occurs", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const balances = computeAffiliateBalances(
      [
        {
          commissionCents: 1500,
          status: "reversed",
          availableAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      [{ amountCents: 1500, status: "paid" }],
      now
    );
    assert.equal(balances.availableCents, 0);
    assert.equal(balances.reversedCents, 1500);
    assert.equal(balances.withdrawnCents, 1500);
  });

  it("masks PayPal and Sri Lanka bank payout details for safe display", () => {
    assert.equal(
      maskPayoutDetails({ method: "paypal", paypalTarget: "creator@gmail.com" }),
      "PayPal · cr***@gmail.com"
    );
    assert.equal(
      maskPayoutDetails({
        method: "paypal",
        paypalTarget: "https://paypal.me/earnybeecreator",
      }),
      "PayPal · paypal.me/earnybeecrea..."
    );
    assert.equal(
      maskPayoutDetails({
        method: "sri_lanka_bank",
        accountHolderName: "Binuka Din",
        bankName: "Commercial Bank of Ceylon",
        branchName: "Colombo Fort",
        accountNumber: "8001 2345 6789",
      }),
      "Commercial Bank of Ceylon (Colombo Fort) · •••• 6789"
    );
  });
});

describe("Paddle webhook -> Affiliate commission & reversal hooks", () => {
  const SECRET = "pdl_ntfset_affiliate_test_secret";
  const ENV = {
    NEXT_PUBLIC_PADDLE_ENV: "sandbox",
    PADDLE_ENV: "sandbox",
    PADDLE_PRICE_ID_CREATOR: "pri_creator_sandbox",
  };
  const NOW_SEC = 1765700000;

  function makeMockStore() {
    const events = new Map<string, PaymentEventRecord>();
    const recordedCommissions: Array<{
      buyerUserId: string;
      paddleEventId: string;
      paddleTransactionId: string;
      packId: string | null;
      saleAmountCents: number;
      currency: string;
    }> = [];
    const reversedCommissions: Array<{
      paddleTransactionId: string;
      reason: string;
    }> = [];

    const store: PaymentWebhookStore = {
      async claimEvent(record) {
        const key = `${record.provider}:${record.providerEventId}`;
        if (events.has(key)) return { claimed: false };
        events.set(key, { ...record });
        return { claimed: true };
      },
      async finalizeEvent(provider, providerEventId, patch) {
        const key = `${provider}:${providerEventId}`;
        const existing = events.get(key);
        if (existing) events.set(key, { ...existing, ...patch });
      },
      async findPurchaseByTransactionId(transactionId) {
        for (const evt of events.values()) {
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
      },
      async grantPurchasedCredits() {
        return {
          ok: true,
          alreadyProcessed: false,
          freeBalance: 100,
          purchasedBalance: 3000,
        };
      },
      async clawbackPurchasedCredits(input) {
        return {
          ok: true,
          alreadyProcessed: false,
          amountRemoved: input.amount,
          freeBalance: 100,
          purchasedBalance: 0,
        };
      },
      async recordAffiliateCommission(input) {
        recordedCommissions.push(input);
      },
      async reverseAffiliateCommission(input) {
        reversedCommissions.push(input);
      },
    };

    return { store, recordedCommissions, reversedCommissions };
  }

  it("records affiliate commission on subtotal (excluding tax) on transaction.completed and reverses on refund", async () => {
    const { store, recordedCommissions, reversedCommissions } = makeMockStore();

    // 1. Purchase completed ($24.00 subtotal + $4.80 VAT = $28.80 total)
    const purchaseBody = JSON.stringify({
      event_id: "evt_aff_buy_1",
      event_type: "transaction.completed",
      data: {
        id: "txn_aff_001",
        currency_code: "USD",
        custom_data: {
          user_id: "buyer-uuid-123",
          pack_id: "creator",
        },
        items: [{ quantity: 1, price: { id: "pri_creator_sandbox" } }],
        details: {
          totals: {
            subtotal: "2400",
            tax: "480",
            total: "2880",
          },
        },
      },
    });
    const buySig = buildPaddleSignatureHeader(purchaseBody, SECRET, NOW_SEC);

    const buyRes = await processPaddleWebhookEvent({
      rawBody: purchaseBody,
      signatureHeader: buySig,
      webhookSecret: SECRET,
      store,
      env: ENV,
      nowSeconds: NOW_SEC,
    });

    assert.equal(buyRes.ok, true);
    assert.equal(buyRes.action, "purchased");
    assert.equal(recordedCommissions.length, 1);
    assert.deepEqual(recordedCommissions[0], {
      buyerUserId: "buyer-uuid-123",
      paddleEventId: "evt_aff_buy_1",
      paddleTransactionId: "txn_aff_001",
      packId: "creator",
      saleAmountCents: 2400, // subtotal excluding tax
      currency: "USD",
    });

    // 2. Duplicate replay must NOT record a second commission
    const dupRes = await processPaddleWebhookEvent({
      rawBody: purchaseBody,
      signatureHeader: buySig,
      webhookSecret: SECRET,
      store,
      env: ENV,
      nowSeconds: NOW_SEC,
    });
    assert.equal(dupRes.duplicate, true);
    assert.equal(recordedCommissions.length, 1);

    // 3. Refund approved reverses the commission for txn_aff_001
    const refundBody = JSON.stringify({
      event_id: "evt_aff_refund_1",
      event_type: "adjustment.created",
      data: {
        id: "adj_001",
        transaction_id: "txn_aff_001",
        action: "refund",
        status: "approved",
        totals: { total: "2880" },
      },
    });
    const refundSig = buildPaddleSignatureHeader(refundBody, SECRET, NOW_SEC + 10);

    const refundRes = await processPaddleWebhookEvent({
      rawBody: refundBody,
      signatureHeader: refundSig,
      webhookSecret: SECRET,
      store,
      env: ENV,
      nowSeconds: NOW_SEC + 10,
    });

    assert.equal(refundRes.ok, true);
    assert.equal(refundRes.action, "clawback");
    assert.equal(reversedCommissions.length, 1);
    assert.equal(reversedCommissions[0].paddleTransactionId, "txn_aff_001");
    assert.match(reversedCommissions[0].reason, /Refund/);
  });
});
