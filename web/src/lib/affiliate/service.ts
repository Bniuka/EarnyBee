import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecretToken, encryptSecretToken } from "@/lib/social/crypto";
import {
  calculateCommissionCents,
  computeAffiliateBalances,
  evaluateReferralFraudRisk,
  hashNetworkIdentifier,
  maskPayoutDetails,
  normalizeEmailForAntiAbuse,
} from "./anti-abuse";
import {
  ADMIN_PROMO_COMMISSION_RATE,
  CLICK_DEDUPE_WINDOW_MS,
  COMMISSION_HOLD_DAYS,
  CREDITS_PER_QUALIFIED_REFERRAL,
  CREDIT_UNLOCK_COMMISSION_RATE,
  MIN_WITHDRAWAL_CENTS,
  REQUIRED_CREDIT_REFERRALS_FOR_MONEY,
  type AffiliateAccountPublic,
  type AffiliateLinkType,
  type AffiliatePayoutMethod,
  type AffiliateStatsSummary,
  type PayoutDetailsPayload,
  type PromotionChannel,
} from "./constants";

export function isMissingAffiliateSchemaError(
  err: { message?: string | null; details?: string | null; code?: string | null } | null | undefined
): boolean {
  if (!err) return false;
  const msg = `${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  return (
    err.code === "42P01" ||
    msg.includes("affiliate_accounts") ||
    msg.includes("affiliate_promo_codes") ||
    msg.includes("affiliate_referrals") ||
    msg.includes("grant_affiliate_bonus_credits")
  );
}

export function generateReferralCode(linkType: AffiliateLinkType): string {
  const prefix = linkType === "credits" ? "CR" : "CASH";
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}_${rand}`;
}

export function generateAdminPromoCodeString(prefix = "BEE30"): string {
  const cleanPrefix = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 10) || "BEE30";
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `${cleanPrefix}-${suffix}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapAccountRow(row: any): AffiliateAccountPublic {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    email: String(row.email),
    fullName: String(row.full_name),
    phoneNumber: String(row.phone_number),
    country: String(row.country),
    promotionChannel: (row.promotion_channel ?? "youtube") as PromotionChannel,
    channelUrl: row.channel_url ? String(row.channel_url) : null,
    status: row.status === "suspended" ? "suspended" : "active",
    creditsCode: String(row.credits_code),
    moneyCode: row.money_code ? String(row.money_code) : null,
    moneyUnlocked: Boolean(row.money_unlocked),
    moneyUnlockSource: row.money_unlock_source ?? null,
    moneyUnlockedAt: row.money_unlocked_at ? String(row.money_unlocked_at) : null,
    commissionRate: Number(row.commission_rate ?? 0),
    promoCodeUsed: row.promo_code_used ? String(row.promo_code_used) : null,
    payoutMethod: (row.payout_method ?? null) as AffiliatePayoutMethod | null,
    payoutLabel: row.payout_label ? String(row.payout_label) : null,
    createdAt: String(row.created_at),
  };
}

export async function registerAffiliateAccount(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    email: string;
    fullName: string;
    phoneNumber: string;
    country: string;
    promotionChannel: PromotionChannel;
    channelUrl?: string | null;
    ip?: string | null;
  }
): Promise<AffiliateAccountPublic> {
  const { data: existing } = await adminSupabase
    .from("affiliate_accounts")
    .select("*")
    .eq("user_id", input.userId)
    .maybeSingle();

  if (existing) {
    return mapAccountRow(existing);
  }

  const signupIpHash = hashNetworkIdentifier(input.ip);
  for (let attempt = 0; attempt < 5; attempt++) {
    const creditsCode = generateReferralCode("credits");
    const { data, error } = await adminSupabase
      .from("affiliate_accounts")
      .insert({
        user_id: input.userId,
        email: input.email.trim().toLowerCase(),
        full_name: input.fullName.trim(),
        phone_number: input.phoneNumber.trim(),
        country: input.country.trim(),
        promotion_channel: input.promotionChannel,
        channel_url: input.channelUrl?.trim() || null,
        credits_code: creditsCode,
        signup_ip_hash: signupIpHash,
      })
      .select("*")
      .single();

    if (!error && data) {
      return mapAccountRow(data);
    }
    if (error?.code === "23505" && error.message?.includes("credits_code")) {
      continue;
    }
    throw new Error(error?.message ?? "Could not create affiliate account.");
  }

  throw new Error("Could not generate a unique referral code. Please retry.");
}

export async function resolveReferralCodeTarget(
  adminSupabase: SupabaseClient,
  rawCode: string
): Promise<{
  affiliateId: string;
  affiliateUserId: string;
  affiliateEmail: string;
  affiliateSignupIpHash: string | null;
  affiliateStatus: "active" | "suspended";
  linkType: AffiliateLinkType;
  code: string;
  moneyUnlocked: boolean;
  commissionRate: number;
} | null> {
  const code = rawCode.trim().toUpperCase();
  if (!code || code.length < 4 || code.length > 40) return null;

  if (code.startsWith("CASH_")) {
    const { data } = await adminSupabase
      .from("affiliate_accounts")
      .select("*")
      .eq("money_code", code)
      .maybeSingle();
    if (!data || !data.money_unlocked) return null;
    return {
      affiliateId: String(data.id),
      affiliateUserId: String(data.user_id),
      affiliateEmail: String(data.email),
      affiliateSignupIpHash: data.signup_ip_hash ? String(data.signup_ip_hash) : null,
      affiliateStatus: data.status === "suspended" ? "suspended" : "active",
      linkType: "money",
      code,
      moneyUnlocked: Boolean(data.money_unlocked),
      commissionRate: Number(data.commission_rate ?? 0),
    };
  }

  const { data } = await adminSupabase
    .from("affiliate_accounts")
    .select("*")
    .eq("credits_code", code)
    .maybeSingle();
  if (!data) return null;
  return {
    affiliateId: String(data.id),
    affiliateUserId: String(data.user_id),
    affiliateEmail: String(data.email),
    affiliateSignupIpHash: data.signup_ip_hash ? String(data.signup_ip_hash) : null,
    affiliateStatus: data.status === "suspended" ? "suspended" : "active",
    linkType: "credits",
    code,
    moneyUnlocked: Boolean(data.money_unlocked),
    commissionRate: Number(data.commission_rate ?? 0),
  };
}

export async function recordAffiliateClick(
  adminSupabase: SupabaseClient,
  input: {
    referralCode: string;
    ip?: string | null;
    userAgent?: string | null;
    landingPath?: string | null;
    refererHost?: string | null;
  }
): Promise<{ tracked: boolean; linkType?: AffiliateLinkType; code?: string }> {
  const target = await resolveReferralCodeTarget(adminSupabase, input.referralCode);
  if (!target || target.affiliateStatus !== "active") {
    return { tracked: false };
  }

  const visitorHash =
    hashNetworkIdentifier(input.ip ?? "anon", input.userAgent ?? "ua") ??
    crypto.randomBytes(8).toString("hex");

  const dedupeCutoffIso = new Date(Date.now() - CLICK_DEDUPE_WINDOW_MS).toISOString();
  const { data: recentClick } = await adminSupabase
    .from("affiliate_clicks")
    .select("id")
    .eq("affiliate_id", target.affiliateId)
    .eq("link_type", target.linkType)
    .eq("visitor_hash", visitorHash)
    .gte("created_at", dedupeCutoffIso)
    .limit(1)
    .maybeSingle();

  if (recentClick) {
    return { tracked: true, linkType: target.linkType, code: target.code };
  }

  await adminSupabase.from("affiliate_clicks").insert({
    affiliate_id: target.affiliateId,
    link_type: target.linkType,
    referral_code: target.code,
    visitor_hash: visitorHash,
    landing_path: input.landingPath?.slice(0, 120) || "/",
    referer_host: input.refererHost?.slice(0, 120) || null,
  });

  return { tracked: true, linkType: target.linkType, code: target.code };
}

/**
 * Locks a newly signed-up user to the affiliate & link_type from their `?ref=` cookie.
 * Strictly first-touch / one-time attribution: if user already has a referral row, does nothing.
 */
export async function attributeUserSignupToReferral(
  adminSupabase: SupabaseClient,
  input: {
    referredUserId: string;
    referredEmail: string;
    referralCode: string;
    ip?: string | null;
    emailVerified?: boolean;
  }
): Promise<{ attributed: boolean; status?: string; reason?: string }> {
  const target = await resolveReferralCodeTarget(adminSupabase, input.referralCode);
  if (!target) {
    return { attributed: false, reason: "INVALID_REFERRAL_CODE" };
  }

  // Already attributed -> locked forever
  const { data: existingRef } = await adminSupabase
    .from("affiliate_referrals")
    .select("id")
    .eq("referred_user_id", input.referredUserId)
    .maybeSingle();

  if (existingRef) {
    return { attributed: false, reason: "ALREADY_ATTRIBUTED" };
  }

  const ipHash = hashNetworkIdentifier(input.ip);
  const normEmail = normalizeEmailForAntiAbuse(input.referredEmail);

  const [{ count: dupIpCount }, { count: dupEmailCount }] = await Promise.all([
    ipHash
      ? adminSupabase
          .from("affiliate_referrals")
          .select("id", { count: "exact", head: true })
          .eq("affiliate_id", target.affiliateId)
          .eq("signup_ip_hash", ipHash)
          .in("status", ["pending", "qualified", "active_money"])
      : Promise.resolve({ count: 0 }),
    adminSupabase
      .from("affiliate_referrals")
      .select("id", { count: "exact", head: true })
      .eq("affiliate_id", target.affiliateId)
      .eq("referred_email_normalized", normEmail),
  ]);

  const fraudCheck = evaluateReferralFraudRisk({
    affiliateUserId: target.affiliateUserId,
    affiliateEmail: target.affiliateEmail,
    affiliateSignupIpHash: target.affiliateSignupIpHash,
    affiliateStatus: target.affiliateStatus,
    referredUserId: input.referredUserId,
    referredEmail: input.referredEmail,
    referredIpHash: ipHash,
    duplicateIpForAffiliate: (dupIpCount ?? 0) > 0,
    duplicateNormalizedEmailForAffiliate: (dupEmailCount ?? 0) > 0,
  });

  const initialStatus = fraudCheck.flaggedAbuse
    ? "flagged_abuse"
    : target.linkType === "money"
      ? "active_money"
      : "pending";

  const { error } = await adminSupabase.from("affiliate_referrals").insert({
    affiliate_id: target.affiliateId,
    referred_user_id: input.referredUserId,
    referred_email_normalized: normEmail,
    link_type: target.linkType,
    referral_code: target.code,
    signup_ip_hash: ipHash,
    status: initialStatus,
    email_verified_at: input.emailVerified ? new Date().toISOString() : null,
    abuse_reason: fraudCheck.reason,
  });

  if (error) {
    return { attributed: false, reason: error.message };
  }

  return {
    attributed: true,
    status: initialStatus,
    reason: fraudCheck.reason ?? undefined,
  };
}

/**
 * Called whenever a verified user creates their first project (analyze / ingest / upload).
 * If they signed up via a Credits link (`link_type = 'credits'`) and haven't qualified yet:
 *  1. Verifies email is confirmed + re-checks anti-farming cap
 *  2. Marks referral as `qualified`
 *  3. Atomically grants +100 `free_credits` to the referrer via `grant_affiliate_bonus_credits` RPC
 *  4. If the referrer now has >= 25 qualified Credits referrals, auto-unlocks Affiliate for Money at 25%
 *     and generates their separate `CASH_...` Money link!
 */
export async function qualifyCreditReferralOnProjectCreated(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    emailVerified: boolean;
  }
): Promise<{
  qualified: boolean;
  creditsAwarded: number;
  moneyUnlockedNow: boolean;
}> {
  if (!input.emailVerified) {
    return { qualified: false, creditsAwarded: 0, moneyUnlockedNow: false };
  }

  try {
    const { data: referral, error: refErr } = await adminSupabase
      .from("affiliate_referrals")
      .select("*")
      .eq("referred_user_id", input.userId)
      .eq("link_type", "credits")
      .eq("status", "pending")
      .maybeSingle();

    if (refErr || !referral) {
      return { qualified: false, creditsAwarded: 0, moneyUnlockedNow: false };
    }

    const { data: affiliate } = await adminSupabase
      .from("affiliate_accounts")
      .select("*")
      .eq("id", referral.affiliate_id)
      .maybeSingle();

    if (!affiliate || affiliate.status !== "active") {
      return { qualified: false, creditsAwarded: 0, moneyUnlockedNow: false };
    }

    // Check rolling 30-day credit-referral cap to stop mass farming
    const thirtyDaysAgo = new Date(
      Date.now() - 1000 * 60 * 60 * 24 * 30
    ).toISOString();
    const { data: recentAwardedRows } = await adminSupabase
      .from("affiliate_referrals")
      .select("credits_awarded")
      .eq("affiliate_id", affiliate.id)
      .eq("link_type", "credits")
      .eq("status", "qualified")
      .gte("qualified_at", thirtyDaysAgo);

    const rolling30dCredits = (recentAwardedRows ?? []).reduce(
      (sum, r) => sum + Number(r.credits_awarded ?? 0),
      0
    );

    const fraudRes = evaluateReferralFraudRisk({
      affiliateUserId: String(affiliate.user_id),
      affiliateEmail: String(affiliate.email),
      affiliateSignupIpHash: affiliate.signup_ip_hash
        ? String(affiliate.signup_ip_hash)
        : null,
      affiliateStatus: affiliate.status === "suspended" ? "suspended" : "active",
      referredUserId: input.userId,
      referredEmail: String(referral.referred_email_normalized),
      referredIpHash: referral.signup_ip_hash ? String(referral.signup_ip_hash) : null,
      duplicateIpForAffiliate: false,
      duplicateNormalizedEmailForAffiliate: false,
      rolling30dCreditsAwarded: rolling30dCredits,
    });

    if (fraudRes.flaggedAbuse) {
      await adminSupabase
        .from("affiliate_referrals")
        .update({
          status: "flagged_abuse",
          abuse_reason: fraudRes.reason,
        })
        .eq("id", referral.id);
      return { qualified: false, creditsAwarded: 0, moneyUnlockedNow: false };
    }

    const nowIso = new Date().toISOString();
    const creditsToGrant = fraudRes.cappedMonthlyCredits
      ? 0
      : CREDITS_PER_QUALIFIED_REFERRAL;

    // Atomically transition referral from pending -> qualified first to prevent race double-grants
    const { data: updatedRef, error: updErr } = await adminSupabase
      .from("affiliate_referrals")
      .update({
        status: "qualified",
        email_verified_at: referral.email_verified_at ?? nowIso,
        first_project_at: nowIso,
        qualified_at: nowIso,
        credits_awarded: creditsToGrant,
      })
      .eq("id", referral.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();

    if (updErr || !updatedRef) {
      return { qualified: false, creditsAwarded: 0, moneyUnlockedNow: false };
    }

    if (creditsToGrant > 0) {
      await adminSupabase.rpc("grant_affiliate_bonus_credits", {
        p_user_id: affiliate.user_id,
        p_amount: creditsToGrant,
        p_idempotency_key: `affiliate_credit_reward:${referral.id}`,
        p_note: `Affiliate referral bonus (+${creditsToGrant} free credits)`,
      });
    }

    // Check if affiliate reached 25 qualified Credits referrals -> auto-unlock Money track (25%)!
    let moneyUnlockedNow = false;
    if (!affiliate.money_unlocked) {
      const { count: qualifiedCount } = await adminSupabase
        .from("affiliate_referrals")
        .select("id", { count: "exact", head: true })
        .eq("affiliate_id", affiliate.id)
        .eq("link_type", "credits")
        .eq("status", "qualified");

      if ((qualifiedCount ?? 0) >= REQUIRED_CREDIT_REFERRALS_FOR_MONEY) {
        const moneyCode = affiliate.money_code || generateReferralCode("money");
        const { error: unlockErr } = await adminSupabase
          .from("affiliate_accounts")
          .update({
            money_unlocked: true,
            money_unlock_source: "credit_referrals",
            money_unlocked_at: nowIso,
            commission_rate: CREDIT_UNLOCK_COMMISSION_RATE,
            money_code: moneyCode,
          })
          .eq("id", affiliate.id)
          .eq("money_unlocked", false);

        if (!unlockErr) {
          moneyUnlockedNow = true;
        }
      }
    }

    return {
      qualified: true,
      creditsAwarded: creditsToGrant,
      moneyUnlockedNow,
    };
  } catch {
    // Non-fatal: never block a user's project creation if affiliate migration isn't applied yet
    return { qualified: false, creditsAwarded: 0, moneyUnlockedNow: false };
  }
}

/**
 * Redeems an Admin-issued promo code to unlock (or upgrade 25% -> 30%) Affiliate for Money
 * at 30% lifetime commission and generates their separate `CASH_...` Money link.
 */
export async function redeemAdminPromoCode(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    code: string;
  }
): Promise<{ ok: boolean; account?: AffiliateAccountPublic; error?: string }> {
  const normalizedCode = input.code.trim().toUpperCase();
  if (!normalizedCode) {
    return { ok: false, error: "Please enter a valid Admin promo code." };
  }

  const { data: account } = await adminSupabase
    .from("affiliate_accounts")
    .select("*")
    .eq("user_id", input.userId)
    .maybeSingle();

  if (!account) {
    return { ok: false, error: "Create your affiliate account first." };
  }
  if (account.status === "suspended") {
    return { ok: false, error: "Your affiliate account is currently suspended." };
  }
  if (
    account.money_unlocked &&
    Number(account.commission_rate ?? 0) >= ADMIN_PROMO_COMMISSION_RATE
  ) {
    return {
      ok: false,
      error: "You already have the 30% VIP Cash Affiliate tier unlocked!",
    };
  }

  const { data: promo } = await adminSupabase
    .from("affiliate_promo_codes")
    .select("*")
    .eq("code", normalizedCode)
    .maybeSingle();

  if (!promo || !promo.is_active) {
    return { ok: false, error: "Promo code is invalid or inactive." };
  }
  if (promo.expires_at && new Date(promo.expires_at).getTime() < Date.now()) {
    return { ok: false, error: "This promo code has expired." };
  }
  if (Number(promo.uses_count) >= Number(promo.max_uses)) {
    return { ok: false, error: "This promo code has reached its maximum uses." };
  }

  // Optimistic atomic increment of uses_count
  const { data: claimedPromo, error: claimErr } = await adminSupabase
    .from("affiliate_promo_codes")
    .update({ uses_count: Number(promo.uses_count) + 1 })
    .eq("id", promo.id)
    .eq("uses_count", Number(promo.uses_count))
    .eq("is_active", true)
    .select("id, commission_rate")
    .maybeSingle();

  if (claimErr || !claimedPromo) {
    return { ok: false, error: "Promo code could not be claimed. Please try again." };
  }

  const nextRate = Math.max(
    Number(account.commission_rate ?? 0),
    Number(claimedPromo.commission_rate ?? ADMIN_PROMO_COMMISSION_RATE)
  );
  const moneyCode = account.money_code || generateReferralCode("money");
  const nowIso = new Date().toISOString();

  const { data: updated, error: updErr } = await adminSupabase
    .from("affiliate_accounts")
    .update({
      money_unlocked: true,
      money_unlock_source: "admin_promo",
      money_unlocked_at: account.money_unlocked_at ?? nowIso,
      commission_rate: nextRate,
      promo_code_used: normalizedCode,
      money_code: moneyCode,
    })
    .eq("id", account.id)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message ?? "Failed to unlock Cash Affiliate." };
  }

  return { ok: true, account: mapAccountRow(updated) };
}

/**
 * Called from Paddle `transaction.completed` webhook.
 * STRICT RULE: ONLY pays cash commission if the buyer was attributed to an affiliate's
 * **Money link** (`link_type = 'money'`). Credits-link signups NEVER earn cash!
 * Lifetime duration: applies to EVERY credit pack bought while the buyer is active.
 */
export async function recordMoneyReferralCommission(
  adminSupabase: SupabaseClient,
  input: {
    buyerUserId: string;
    paddleEventId: string;
    paddleTransactionId: string;
    packId: string | null;
    saleAmountCents: number;
    currency: string;
  }
): Promise<{ recorded: boolean; commissionCents: number }> {
  try {
    if (input.saleAmountCents <= 0) {
      return { recorded: false, commissionCents: 0 };
    }

    const { data: referral } = await adminSupabase
      .from("affiliate_referrals")
      .select("*")
      .eq("referred_user_id", input.buyerUserId)
      .eq("link_type", "money")
      .eq("status", "active_money")
      .maybeSingle();

    if (!referral) {
      return { recorded: false, commissionCents: 0 };
    }

    const { data: affiliate } = await adminSupabase
      .from("affiliate_accounts")
      .select("*")
      .eq("id", referral.affiliate_id)
      .maybeSingle();

    if (
      !affiliate ||
      affiliate.status !== "active" ||
      !affiliate.money_unlocked ||
      Number(affiliate.commission_rate ?? 0) <= 0
    ) {
      return { recorded: false, commissionCents: 0 };
    }

    // Extra self-buy guard
    if (String(affiliate.user_id) === input.buyerUserId) {
      return { recorded: false, commissionCents: 0 };
    }

    const rate = Number(affiliate.commission_rate);
    const commissionCents = calculateCommissionCents(input.saleAmountCents, rate);
    if (commissionCents <= 0) {
      return { recorded: false, commissionCents: 0 };
    }

    const availableAt = new Date(
      Date.now() + COMMISSION_HOLD_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();

    const { error } = await adminSupabase.from("affiliate_commissions").insert({
      affiliate_id: affiliate.id,
      referral_id: referral.id,
      buyer_user_id: input.buyerUserId,
      paddle_event_id: input.paddleEventId,
      paddle_transaction_id: input.paddleTransactionId,
      pack_id: input.packId,
      sale_amount_cents: input.saleAmountCents,
      commission_rate: rate,
      commission_cents: commissionCents,
      currency: input.currency || "USD",
      status: "pending",
      available_at: availableAt,
    });

    if (error) {
      // Unique violation on paddle_event_id = safe idempotent duplicate
      return { recorded: false, commissionCents: 0 };
    }

    return { recorded: true, commissionCents };
  } catch {
    return { recorded: false, commissionCents: 0 };
  }
}

/**
 * Called from Paddle refund / chargeback webhooks to automatically reverse commissions.
 */
export async function reverseMoneyReferralCommission(
  adminSupabase: SupabaseClient,
  input: {
    paddleTransactionId: string;
    reason: string;
  }
): Promise<{ reversedCount: number }> {
  try {
    const { data } = await adminSupabase
      .from("affiliate_commissions")
      .update({
        status: "reversed",
        reversed_at: new Date().toISOString(),
        reversal_reason: input.reason.slice(0, 240),
      })
      .eq("paddle_transaction_id", input.paddleTransactionId)
      .neq("status", "reversed")
      .select("id");

    return { reversedCount: data?.length ?? 0 };
  } catch {
    return { reversedCount: 0 };
  }
}

export async function saveAffiliatePayoutMethod(
  adminSupabase: SupabaseClient,
  userId: string,
  payload: PayoutDetailsPayload
): Promise<{ ok: boolean; account?: AffiliateAccountPublic; error?: string }> {
  const { data: account } = await adminSupabase
    .from("affiliate_accounts")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (!account) {
    return { ok: false, error: "Affiliate account not found." };
  }
  if (!account.money_unlocked) {
    return {
      ok: false,
      error:
        "Unlock Affiliate for Money first (25 qualified credits referrals or an Admin promo code).",
    };
  }

  const encrypted = encryptSecretToken(JSON.stringify(payload));
  const label = maskPayoutDetails(payload);

  const { data: updated, error } = await adminSupabase
    .from("affiliate_accounts")
    .update({
      payout_method: payload.method,
      payout_details_encrypted: encrypted,
      payout_label: label,
    })
    .eq("id", account.id)
    .select("*")
    .single();

  if (error || !updated) {
    return { ok: false, error: error?.message ?? "Failed to save payout method." };
  }

  return { ok: true, account: mapAccountRow(updated) };
}

export async function requestAffiliateWithdrawal(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    amountCents: number;
  }
): Promise<{ ok: boolean; withdrawalId?: string; error?: string }> {
  const { data: account } = await adminSupabase
    .from("affiliate_accounts")
    .select("*")
    .eq("user_id", input.userId)
    .maybeSingle();

  if (!account) {
    return { ok: false, error: "Affiliate account not found." };
  }
  if (account.status === "suspended") {
    return { ok: false, error: "Affiliate account is suspended." };
  }
  if (!account.money_unlocked) {
    return { ok: false, error: "Unlock Affiliate for Money before withdrawing." };
  }
  if (!account.payout_method || !account.payout_details_encrypted || !account.payout_label) {
    return {
      ok: false,
      error: "Add your PayPal or Sri Lanka Bank Transfer details before withdrawing.",
    };
  }

  const requestedCents = Math.round(input.amountCents);
  if (requestedCents < MIN_WITHDRAWAL_CENTS) {
    return {
      ok: false,
      error: `Minimum withdrawal amount is $${(MIN_WITHDRAWAL_CENTS / 100).toFixed(2)}.`,
    };
  }

  const [{ data: commissions }, { data: withdrawals }] = await Promise.all([
    adminSupabase
      .from("affiliate_commissions")
      .select("commission_cents, status, available_at")
      .eq("affiliate_id", account.id),
    adminSupabase
      .from("affiliate_withdrawals")
      .select("amount_cents, status")
      .eq("affiliate_id", account.id),
  ]);

  const balances = computeAffiliateBalances(
    (commissions ?? []).map((c) => ({
      commissionCents: Number(c.commission_cents ?? 0),
      status: c.status as "pending" | "available" | "reversed",
      availableAt: String(c.available_at),
    })),
    (withdrawals ?? []).map((w) => ({
      amountCents: Number(w.amount_cents ?? 0),
      status: w.status as "pending" | "paid" | "rejected",
    }))
  );

  if (requestedCents > balances.availableCents) {
    return {
      ok: false,
      error: `Insufficient available balance ($${(balances.availableCents / 100).toFixed(2)} available).`,
    };
  }

  const { data: created, error } = await adminSupabase
    .from("affiliate_withdrawals")
    .insert({
      affiliate_id: account.id,
      amount_cents: requestedCents,
      currency: "USD",
      payout_method: account.payout_method,
      payout_details_encrypted: account.payout_details_encrypted,
      payout_label: account.payout_label,
      status: "pending",
    })
    .select("id")
    .single();

  if (error || !created) {
    return { ok: false, error: error?.message ?? "Could not submit withdrawal." };
  }

  return { ok: true, withdrawalId: String(created.id) };
}

export async function getAffiliateDashboardData(
  adminSupabase: SupabaseClient,
  userId: string
): Promise<{
  migrationReady: boolean;
  account: AffiliateAccountPublic | null;
  stats: AffiliateStatsSummary | null;
  recentReferrals: Array<{
    id: string;
    linkType: AffiliateLinkType;
    status: string;
    creditsAwarded: number;
    abuseReason: string | null;
    createdAt: string;
    qualifiedAt: string | null;
  }>;
  recentCommissions: Array<{
    id: string;
    packId: string | null;
    saleAmountCents: number;
    commissionRate: number;
    commissionCents: number;
    status: string;
    availableAt: string;
    createdAt: string;
  }>;
  withdrawals: Array<{
    id: string;
    amountCents: number;
    payoutMethod: AffiliatePayoutMethod;
    payoutLabel: string;
    status: string;
    adminNote: string | null;
    createdAt: string;
    processedAt: string | null;
  }>;
}> {
  const { data: accRow, error: accErr } = await adminSupabase
    .from("affiliate_accounts")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (isMissingAffiliateSchemaError(accErr)) {
    return {
      migrationReady: false,
      account: null,
      stats: null,
      recentReferrals: [],
      recentCommissions: [],
      withdrawals: [],
    };
  }

  if (!accRow) {
    return {
      migrationReady: true,
      account: null,
      stats: null,
      recentReferrals: [],
      recentCommissions: [],
      withdrawals: [],
    };
  }

  // Lazily promote matured pending commissions (available_at <= now)
  await adminSupabase
    .from("affiliate_commissions")
    .update({ status: "available" })
    .eq("affiliate_id", accRow.id)
    .eq("status", "pending")
    .lte("available_at", new Date().toISOString());

  const [
    { data: clicks },
    { data: referrals },
    { data: commissions },
    { data: withdrawals },
  ] = await Promise.all([
    adminSupabase
      .from("affiliate_clicks")
      .select("link_type, visitor_hash")
      .eq("affiliate_id", accRow.id),
    adminSupabase
      .from("affiliate_referrals")
      .select("*")
      .eq("affiliate_id", accRow.id)
      .order("created_at", { ascending: false })
      .limit(200),
    adminSupabase
      .from("affiliate_commissions")
      .select("*")
      .eq("affiliate_id", accRow.id)
      .order("created_at", { ascending: false })
      .limit(200),
    adminSupabase
      .from("affiliate_withdrawals")
      .select("*")
      .eq("affiliate_id", accRow.id)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  const clickRows = clicks ?? [];
  const refRows = referrals ?? [];
  const commRows = commissions ?? [];
  const wdRows = withdrawals ?? [];

  const creditClicks = clickRows.filter((c) => c.link_type === "credits");
  const moneyClicks = clickRows.filter((c) => c.link_type === "money");
  const creditUnique = new Set(creditClicks.map((c) => c.visitor_hash)).size;
  const moneyUnique = new Set(moneyClicks.map((c) => c.visitor_hash)).size;

  const creditRefs = refRows.filter((r) => r.link_type === "credits");
  const moneyRefs = refRows.filter((r) => r.link_type === "money");

  const creditsQualified = creditRefs.filter((r) => r.status === "qualified").length;
  const creditsPending = creditRefs.filter((r) => r.status === "pending").length;
  const creditsFlagged = creditRefs.filter((r) => r.status === "flagged_abuse").length;
  const creditsEarned = creditRefs.reduce(
    (s, r) => s + Number(r.credits_awarded ?? 0),
    0
  );

  // Auto-heal unlock if >=25 qualified credits referrals and not unlocked yet
  let account = mapAccountRow(accRow);
  if (
    !account.moneyUnlocked &&
    creditsQualified >= REQUIRED_CREDIT_REFERRALS_FOR_MONEY
  ) {
    const nowIso = new Date().toISOString();
    const moneyCode = account.moneyCode || generateReferralCode("money");
    const { data: healed } = await adminSupabase
      .from("affiliate_accounts")
      .update({
        money_unlocked: true,
        money_unlock_source: "credit_referrals",
        money_unlocked_at: nowIso,
        commission_rate: CREDIT_UNLOCK_COMMISSION_RATE,
        money_code: moneyCode,
      })
      .eq("id", account.id)
      .select("*")
      .single();
    if (healed) account = mapAccountRow(healed);
  }

  const validComms = commRows.filter((c) => c.status !== "reversed");
  const payingBuyers = new Set(validComms.map((c) => String(c.buyer_user_id))).size;
  const totalSalesCents = validComms.reduce(
    (s, c) => s + Number(c.sale_amount_cents ?? 0),
    0
  );

  const balances = computeAffiliateBalances(
    commRows.map((c) => ({
      commissionCents: Number(c.commission_cents ?? 0),
      status: c.status as "pending" | "available" | "reversed",
      availableAt: String(c.available_at),
    })),
    wdRows.map((w) => ({
      amountCents: Number(w.amount_cents ?? 0),
      status: w.status as "pending" | "paid" | "rejected",
    }))
  );

  const stats: AffiliateStatsSummary = {
    creditsClicks: creditClicks.length,
    creditsUniqueVisitors: creditUnique,
    creditsTotalSignups: creditRefs.length,
    creditsQualifiedSignups: creditsQualified,
    creditsPendingSignups: creditsPending,
    creditsFlaggedSignups: creditsFlagged,
    creditsEarned,
    creditsConversionRate:
      creditClicks.length > 0
        ? Number(((creditRefs.length / creditClicks.length) * 100).toFixed(1))
        : 0,
    unlockProgress: Math.min(REQUIRED_CREDIT_REFERRALS_FOR_MONEY, creditsQualified),
    unlockTarget: REQUIRED_CREDIT_REFERRALS_FOR_MONEY,

    moneyClicks: moneyClicks.length,
    moneyUniqueVisitors: moneyUnique,
    moneyTotalSignups: moneyRefs.length,
    moneyPayingBuyers: payingBuyers,
    moneyConversionRate:
      moneyClicks.length > 0
        ? Number(((moneyRefs.length / moneyClicks.length) * 100).toFixed(1))
        : 0,
    totalSalesCents,
    totalEarnedCents: balances.totalEarnedCents,
    pendingCents: balances.pendingCents,
    availableCents: balances.availableCents,
    withdrawnCents: balances.withdrawnCents,
    pendingWithdrawalCents: balances.pendingWithdrawalCents,
    reversedCents: balances.reversedCents,
    minWithdrawalCents: MIN_WITHDRAWAL_CENTS,
    canWithdraw:
      account.moneyUnlocked &&
      account.status === "active" &&
      Boolean(account.payoutMethod) &&
      balances.availableCents >= MIN_WITHDRAWAL_CENTS,
  };

  return {
    migrationReady: true,
    account,
    stats,
    recentReferrals: refRows.slice(0, 30).map((r) => ({
      id: String(r.id),
      linkType: r.link_type as AffiliateLinkType,
      status: String(r.status),
      creditsAwarded: Number(r.credits_awarded ?? 0),
      abuseReason: r.abuse_reason ? String(r.abuse_reason) : null,
      createdAt: String(r.created_at),
      qualifiedAt: r.qualified_at ? String(r.qualified_at) : null,
    })),
    recentCommissions: commRows.slice(0, 30).map((c) => ({
      id: String(c.id),
      packId: c.pack_id ? String(c.pack_id) : null,
      saleAmountCents: Number(c.sale_amount_cents ?? 0),
      commissionRate: Number(c.commission_rate ?? 0),
      commissionCents: Number(c.commission_cents ?? 0),
      status: String(c.status),
      availableAt: String(c.available_at),
      createdAt: String(c.created_at),
    })),
    withdrawals: wdRows.slice(0, 30).map((w) => ({
      id: String(w.id),
      amountCents: Number(w.amount_cents ?? 0),
      payoutMethod: w.payout_method as AffiliatePayoutMethod,
      payoutLabel: String(w.payout_label),
      status: String(w.status),
      adminNote: w.admin_note ? String(w.admin_note) : null,
      createdAt: String(w.created_at),
      processedAt: w.processed_at ? String(w.processed_at) : null,
    })),
  };
}

/**
 * Admin-only data loader (`binukadin2009@gmail.com`): decrypts payout details for pending
 * withdrawals so Admin can send PayPal / Sri Lanka Bank transfers directly.
 */
export async function getAdminAffiliateOverview(adminSupabase: SupabaseClient) {
  const [
    { data: promoCodes, error: promoErr },
    { data: withdrawals },
    { data: affiliates },
    { data: referrals },
    { data: commissions },
  ] = await Promise.all([
    adminSupabase
      .from("affiliate_promo_codes")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    adminSupabase
      .from("affiliate_withdrawals")
      .select("*, affiliate_accounts(full_name, email, phone_number, country)")
      .order("created_at", { ascending: false })
      .limit(100),
    adminSupabase
      .from("affiliate_accounts")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    adminSupabase
      .from("affiliate_referrals")
      .select("affiliate_id, link_type, status, credits_awarded"),
    adminSupabase
      .from("affiliate_commissions")
      .select("affiliate_id, commission_cents, status"),
  ]);

  if (isMissingAffiliateSchemaError(promoErr)) {
    return {
      migrationReady: false,
      promoCodes: [],
      withdrawals: [],
      affiliates: [],
    };
  }

  const refsByAff = new Map<
    string,
    { qualifiedCredits: number; moneyRefs: number; creditsAwarded: number }
  >();
  for (const r of referrals ?? []) {
    const id = String(r.affiliate_id);
    const cur = refsByAff.get(id) ?? {
      qualifiedCredits: 0,
      moneyRefs: 0,
      creditsAwarded: 0,
    };
    if (r.link_type === "credits" && r.status === "qualified") {
      cur.qualifiedCredits += 1;
      cur.creditsAwarded += Number(r.credits_awarded ?? 0);
    } else if (r.link_type === "money" && r.status === "active_money") {
      cur.moneyRefs += 1;
    }
    refsByAff.set(id, cur);
  }

  const earnedByAff = new Map<string, number>();
  for (const c of commissions ?? []) {
    if (c.status === "reversed") continue;
    const id = String(c.affiliate_id);
    earnedByAff.set(id, (earnedByAff.get(id) ?? 0) + Number(c.commission_cents ?? 0));
  }

  return {
    migrationReady: true,
    promoCodes: (promoCodes ?? []).map((p) => ({
      id: String(p.id),
      code: String(p.code),
      commissionRate: Number(p.commission_rate ?? 30),
      maxUses: Number(p.max_uses ?? 1),
      usesCount: Number(p.uses_count ?? 0),
      isActive: Boolean(p.is_active),
      note: p.note ? String(p.note) : null,
      expiresAt: p.expires_at ? String(p.expires_at) : null,
      createdByEmail: String(p.created_by_email),
      createdAt: String(p.created_at),
    })),
    withdrawals: (withdrawals ?? []).map((w) => {
      let decodedPayout: PayoutDetailsPayload | null = null;
      try {
        const plain = decryptSecretToken(w.payout_details_encrypted);
        if (plain) decodedPayout = JSON.parse(plain) as PayoutDetailsPayload;
      } catch {
        decodedPayout = null;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const affMeta = (w as any).affiliate_accounts ?? null;
      return {
        id: String(w.id),
        affiliateId: String(w.affiliate_id),
        affiliateName: affMeta?.full_name ? String(affMeta.full_name) : "Affiliate",
        affiliateEmail: affMeta?.email ? String(affMeta.email) : "",
        affiliatePhone: affMeta?.phone_number ? String(affMeta.phone_number) : "",
        affiliateCountry: affMeta?.country ? String(affMeta.country) : "",
        amountCents: Number(w.amount_cents ?? 0),
        payoutMethod: w.payout_method as AffiliatePayoutMethod,
        payoutLabel: String(w.payout_label),
        payoutDetails: decodedPayout,
        status: String(w.status),
        adminNote: w.admin_note ? String(w.admin_note) : null,
        processedByEmail: w.processed_by_email ? String(w.processed_by_email) : null,
        createdAt: String(w.created_at),
        processedAt: w.processed_at ? String(w.processed_at) : null,
      };
    }),
    affiliates: (affiliates ?? []).map((a) => {
      const pub = mapAccountRow(a);
      const rStats = refsByAff.get(pub.id) ?? {
        qualifiedCredits: 0,
        moneyRefs: 0,
        creditsAwarded: 0,
      };
      return {
        ...pub,
        qualifiedCreditReferrals: rStats.qualifiedCredits,
        moneyReferrals: rStats.moneyRefs,
        creditsAwarded: rStats.creditsAwarded,
        totalEarnedCents: earnedByAff.get(pub.id) ?? 0,
      };
    }),
  };
}
