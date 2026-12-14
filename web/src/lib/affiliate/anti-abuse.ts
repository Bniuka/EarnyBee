import crypto from "node:crypto";
import {
  CREDITS_PER_QUALIFIED_REFERRAL,
  MONTHLY_REFERRAL_CREDITS_CAP,
  type PayoutDetailsPayload,
} from "./constants";

/**
 * Curated blocklist of disposable/temporary inbox domains used in fake-signup farming.
 */
const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "10minutemail.com",
  "10minutemail.net",
  "20minutemail.com",
  "bccto.me",
  "burnermail.io",
  "dispostable.com",
  "discard.email",
  "dropmail.me",
  "emailondeck.com",
  "fakeinbox.com",
  "fakemail.net",
  "getairmail.com",
  "getnada.com",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "harakirimail.com",
  "inboxkitten.com",
  "jetable.org",
  "mailcatch.com",
  "maildrop.cc",
  "mailinator.com",
  "mailinator.net",
  "mailnesia.com",
  "mailnull.com",
  "mailsac.com",
  "mintemail.com",
  "mohmal.com",
  "mytemp.email",
  "nada.email",
  "nowmymail.com",
  "pokemail.net",
  "sharklasers.com",
  "spam4.me",
  "spambox.us",
  "spamgourmet.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempail.com",
  "tempinbox.com",
  "tempmail.com",
  "tempmail.dev",
  "tempmail.net",
  "tempmailo.com",
  "throwawaymail.com",
  "tmpmail.net",
  "tmpmail.org",
  "trashmail.com",
  "trashmail.de",
  "trashmail.net",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

/**
 * Canonicalizes email addresses to stop self-referral & Gmail alias farming:
 * - Lowercases and trims
 * - Strips `+tag` sub-addressing
 * - Strips dots in Gmail / Googlemail local parts (`a.b+1@gmail.com` -> `ab@gmail.com`)
 */
export function normalizeEmailForAntiAbuse(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx <= 0) return trimmed;

  let local = trimmed.slice(0, atIdx);
  let domain = trimmed.slice(atIdx + 1);

  if (domain === "googlemail.com") {
    domain = "gmail.com";
  }

  const plusIdx = local.indexOf("+");
  if (plusIdx !== -1) {
    local = local.slice(0, plusIdx);
  }

  if (domain === "gmail.com") {
    local = local.replace(/\./g, "");
  }

  return `${local}@${domain}`;
}

export function isDisposableEmailDomain(email: string): boolean {
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx <= 0) return false;
  const domain = trimmed.slice(atIdx + 1);
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  // Catch subdomains of known disposable services (e.g. sub.yopmail.com)
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export function hashNetworkIdentifier(
  ip: string | null | undefined,
  extra?: string | null
): string | null {
  const cleanIp = (ip ?? "").trim();
  if (!cleanIp || cleanIp === "unknown") return null;
  const salt =
    process.env.AFFILIATE_HASH_SALT?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    "earnybee-affiliate-salt";
  const payload = extra ? `${cleanIp}|${extra.trim().slice(0, 120)}` : cleanIp;
  return crypto.createHmac("sha256", salt).update(payload).digest("hex").slice(0, 32);
}

export interface ReferralFraudCheckInput {
  affiliateUserId: string;
  affiliateEmail: string;
  affiliateSignupIpHash: string | null;
  affiliateStatus: "active" | "suspended";
  referredUserId: string;
  referredEmail: string;
  referredIpHash: string | null;
  /** True if another referral for this same affiliate already used `referredIpHash` */
  duplicateIpForAffiliate: boolean;
  /** True if this normalized email was already referred by this affiliate */
  duplicateNormalizedEmailForAffiliate: boolean;
  /** Total credits already awarded to this affiliate in the rolling last 30 days */
  rolling30dCreditsAwarded?: number;
}

export interface ReferralFraudCheckResult {
  allowed: boolean;
  flaggedAbuse: boolean;
  reason: string | null;
  /** If true, signup counts as valid referral, just skips extra bonus credits above monthly cap */
  cappedMonthlyCredits: boolean;
}

/**
 * Pure anti-farming & anti-self-referral validator.
 * Stops temp emails, Gmail +alias/dot tricks, self-referrals, same-IP multi-account farming,
 * suspended accounts, and runaway monthly credit farming.
 */
export function evaluateReferralFraudRisk(
  input: ReferralFraudCheckInput
): ReferralFraudCheckResult {
  if (input.affiliateStatus === "suspended") {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Affiliate account is suspended.",
      cappedMonthlyCredits: false,
    };
  }

  if (input.affiliateUserId === input.referredUserId) {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Self-referral is not allowed.",
      cappedMonthlyCredits: false,
    };
  }

  const normAff = normalizeEmailForAntiAbuse(input.affiliateEmail);
  const normRef = normalizeEmailForAntiAbuse(input.referredEmail);
  if (normAff && normRef && normAff === normRef) {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Self-referral detected via matching normalized email.",
      cappedMonthlyCredits: false,
    };
  }

  if (isDisposableEmailDomain(input.referredEmail)) {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Disposable or temporary email domains are blocked from affiliate rewards.",
      cappedMonthlyCredits: false,
    };
  }

  if (
    input.affiliateSignupIpHash &&
    input.referredIpHash &&
    input.affiliateSignupIpHash === input.referredIpHash
  ) {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Referral blocked: signup came from the affiliate's own network IP.",
      cappedMonthlyCredits: false,
    };
  }

  if (input.duplicateIpForAffiliate) {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Referral blocked: duplicate signup from an already-credited IP.",
      cappedMonthlyCredits: false,
    };
  }

  if (input.duplicateNormalizedEmailForAffiliate) {
    return {
      allowed: false,
      flaggedAbuse: true,
      reason: "Referral blocked: normalized email already credited.",
      cappedMonthlyCredits: false,
    };
  }

  const awarded30d = Number(input.rolling30dCreditsAwarded ?? 0);
  if (awarded30d + CREDITS_PER_QUALIFIED_REFERRAL > MONTHLY_REFERRAL_CREDITS_CAP) {
    return {
      allowed: true,
      flaggedAbuse: false,
      reason: null,
      cappedMonthlyCredits: true,
    };
  }

  return {
    allowed: true,
    flaggedAbuse: false,
    reason: null,
    cappedMonthlyCredits: false,
  };
}

/**
 * Exact integer-cent commission calculation (e.g., 25% of $24.00 = 600 cents; 30% of $59.00 = 1770 cents).
 */
export function calculateCommissionCents(
  saleAmountCents: number,
  commissionRatePercent: number
): number {
  if (!Number.isFinite(saleAmountCents) || saleAmountCents <= 0) return 0;
  if (!Number.isFinite(commissionRatePercent) || commissionRatePercent <= 0) return 0;
  return Math.round((saleAmountCents * commissionRatePercent) / 100);
}

export interface CommissionBalanceItem {
  commissionCents: number;
  status: "pending" | "available" | "reversed";
  availableAt: string;
}

export interface WithdrawalBalanceItem {
  amountCents: number;
  status: "pending" | "paid" | "rejected";
}

export interface ComputedAffiliateBalances {
  totalEarnedCents: number;
  pendingCents: number;
  availableCents: number;
  withdrawnCents: number;
  pendingWithdrawalCents: number;
  reversedCents: number;
}

/**
 * Computes exact pending / available / withdrawn balances from immutable ledger rows.
 * Any `pending` commission whose `availableAt <= now` automatically counts as matured/available.
 */
export function computeAffiliateBalances(
  commissions: readonly CommissionBalanceItem[],
  withdrawals: readonly WithdrawalBalanceItem[],
  now: Date = new Date()
): ComputedAffiliateBalances {
  const nowMs = now.getTime();
  let totalEarnedCents = 0;
  let pendingCents = 0;
  let grossAvailableCents = 0;
  let reversedCents = 0;

  for (const c of commissions) {
    const cents = Math.max(0, Math.round(c.commissionCents));
    if (c.status === "reversed") {
      reversedCents += cents;
      continue;
    }
    totalEarnedCents += cents;
    const availMs = new Date(c.availableAt).getTime();
    if (c.status === "available" || (!Number.isNaN(availMs) && availMs <= nowMs)) {
      grossAvailableCents += cents;
    } else {
      pendingCents += cents;
    }
  }

  let withdrawnCents = 0;
  let pendingWithdrawalCents = 0;
  for (const w of withdrawals) {
    const cents = Math.max(0, Math.round(w.amountCents));
    if (w.status === "paid") {
      withdrawnCents += cents;
    } else if (w.status === "pending") {
      pendingWithdrawalCents += cents;
    }
  }

  const availableCents = Math.max(
    0,
    grossAvailableCents - withdrawnCents - pendingWithdrawalCents
  );

  return {
    totalEarnedCents,
    pendingCents,
    availableCents,
    withdrawnCents,
    pendingWithdrawalCents,
    reversedCents,
  };
}

export function maskPayoutDetails(payload: PayoutDetailsPayload): string {
  if (payload.method === "paypal") {
    const raw = payload.paypalTarget.trim();
    if (raw.includes("@")) {
      const [local, domain] = raw.split("@");
      const prefix = (local ?? "").slice(0, 2);
      return `PayPal · ${prefix}***@${domain ?? ""}`;
    }
    const clean = raw.replace(/^https?:\/\//i, "");
    return `PayPal · ${clean.slice(0, 22)}${clean.length > 22 ? "..." : ""}`;
  }

  const last4 = payload.accountNumber.replace(/\s+/g, "").slice(-4);
  return `${payload.bankName} (${payload.branchName}) · •••• ${last4}`;
}
