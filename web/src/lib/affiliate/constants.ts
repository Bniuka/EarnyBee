export const AFFILIATE_ADMIN_EMAILS_DEFAULT = [
  "binukadin2009@gmail.com",
] as const;

export const AFFILIATE_REF_COOKIE = "eb_ref";
export const AFFILIATE_REF_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 60; // 60 days

/** Free credits awarded to referrer per qualified Credits-link signup */
export const CREDITS_PER_QUALIFIED_REFERRAL = 100;

/** Qualified Credits-link referrals required to auto-unlock Affiliate for Money (25%) */
export const REQUIRED_CREDIT_REFERRALS_FOR_MONEY = 25;

/** Lifetime commission percentage unlocked via 25 qualified Credits referrals */
export const CREDIT_UNLOCK_COMMISSION_RATE = 25;

/** Lifetime commission percentage unlocked via Admin promo code */
export const ADMIN_PROMO_COMMISSION_RATE = 30;

/** Minimum withdrawable balance in USD cents ($10.00 for both PayPal & Sri Lanka bank) */
export const MIN_WITHDRAWAL_CENTS = 1000;

/** Pending hold window before cash commissions become withdrawable (protects against Paddle refunds/chargebacks) */
export const COMMISSION_HOLD_DAYS = 14;

/** Rolling 30-day cap on credit-referral bonuses per affiliate to prevent mass farming */
export const MONTHLY_REFERRAL_CREDITS_CAP = 2500;

/** Minimum seconds before counting a second click from the same visitor on the same link */
export const CLICK_DEDUPE_WINDOW_MS = 1000 * 60 * 60 * 6; // 6 hours

export const PROMOTION_CHANNELS = [
  { id: "youtube", label: "YouTube" },
  { id: "tiktok", label: "TikTok" },
  { id: "instagram", label: "Instagram" },
  { id: "blog", label: "Blog / Newsletter" },
  { id: "community", label: "Discord / Telegram / WhatsApp" },
  { id: "other", label: "Other" },
] as const;

export type PromotionChannel = (typeof PROMOTION_CHANNELS)[number]["id"];
export type AffiliateLinkType = "credits" | "money";
export type AffiliatePayoutMethod = "paypal" | "sri_lanka_bank";

export const SRI_LANKA_BANKS = [
  "Commercial Bank of Ceylon",
  "Sampath Bank",
  "Bank of Ceylon (BOC)",
  "People's Bank",
  "Hatton National Bank (HNB)",
  "Nations Trust Bank (NTB)",
  "Seylan Bank",
  "DFCC Bank",
  "National Development Bank (NDB)",
  "Pan Asia Bank",
  "Union Bank of Colombo",
  "Cargills Bank",
  "Amana Bank",
  "HSBC Sri Lanka",
  "Standard Chartered Sri Lanka",
  "Other Sri Lankan Bank",
] as const;

export const COUNTRY_OPTIONS = [
  "Sri Lanka",
  "United States",
  "United Kingdom",
  "Canada",
  "Australia",
  "India",
  "Singapore",
  "United Arab Emirates",
  "Germany",
  "France",
  "Netherlands",
  "Philippines",
  "Indonesia",
  "Malaysia",
  "Pakistan",
  "Bangladesh",
  "Brazil",
  "Nigeria",
  "South Africa",
  "Other",
] as const;

export interface PayPalPayoutPayload {
  method: "paypal";
  paypalTarget: string; // PayPal email or paypal.me URL
}

export interface SriLankaBankPayoutPayload {
  method: "sri_lanka_bank";
  accountHolderName: string;
  bankName: string;
  branchName: string;
  accountNumber: string;
}

export type PayoutDetailsPayload =
  | PayPalPayoutPayload
  | SriLankaBankPayoutPayload;

export interface AffiliateAccountPublic {
  id: string;
  userId: string;
  email: string;
  fullName: string;
  phoneNumber: string;
  country: string;
  promotionChannel: PromotionChannel;
  channelUrl: string | null;
  status: "active" | "suspended";
  creditsCode: string;
  moneyCode: string | null;
  moneyUnlocked: boolean;
  moneyUnlockSource: "credit_referrals" | "admin_promo" | null;
  moneyUnlockedAt: string | null;
  commissionRate: number;
  promoCodeUsed: string | null;
  payoutMethod: AffiliatePayoutMethod | null;
  payoutLabel: string | null;
  createdAt: string;
}

export interface AffiliateStatsSummary {
  creditsClicks: number;
  creditsUniqueVisitors: number;
  creditsTotalSignups: number;
  creditsQualifiedSignups: number;
  creditsPendingSignups: number;
  creditsFlaggedSignups: number;
  creditsEarned: number;
  creditsConversionRate: number;
  unlockProgress: number;
  unlockTarget: number;

  moneyClicks: number;
  moneyUniqueVisitors: number;
  moneyTotalSignups: number;
  moneyPayingBuyers: number;
  moneyConversionRate: number;
  totalSalesCents: number;
  totalEarnedCents: number;
  pendingCents: number;
  availableCents: number;
  withdrawnCents: number;
  pendingWithdrawalCents: number;
  reversedCents: number;
  minWithdrawalCents: number;
  canWithdraw: boolean;
}

export function isAffiliateAdminEmail(
  email: string | null | undefined,
  env: Record<string, string | undefined> = typeof process !== "undefined"
    ? process.env
    : {}
): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;

  const allowed = new Set<string>(
    AFFILIATE_ADMIN_EMAILS_DEFAULT.map((e) => e.toLowerCase())
  );
  const extra = env.AFFILIATE_ADMIN_EMAILS ?? "";
  for (const part of extra.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean) allowed.add(clean);
  }
  return allowed.has(normalized);
}
