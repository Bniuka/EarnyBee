import crypto from "node:crypto";
import { CREDIT_PACKS, type CreditPack } from "@/lib/pricing";

export const PAYHERE_SANDBOX_CHECKOUT_URL =
  "https://sandbox.payhere.lk/pay/checkout";
export const PAYHERE_LIVE_CHECKOUT_URL =
  "https://www.payhere.lk/pay/checkout";

export const DEFAULT_USD_TO_LKR_RATE = 300;

export type PayHereEnvironment = "sandbox" | "production";

export function getPayHereEnvironment(
  env: Record<string, string | undefined> = process.env
): PayHereEnvironment {
  const raw = (env.PAYHERE_ENVIRONMENT ?? "sandbox").trim().toLowerCase();
  if (raw === "production" || raw === "live") return "production";
  return "sandbox";
}

export function getPayHereCheckoutActionUrl(
  env: Record<string, string | undefined> = process.env
): string {
  return getPayHereEnvironment(env) === "production"
    ? PAYHERE_LIVE_CHECKOUT_URL
    : PAYHERE_SANDBOX_CHECKOUT_URL;
}

export function isPayHereConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  const merchantId = env.PAYHERE_MERCHANT_ID?.trim() || "";
  const merchantSecret = env.PAYHERE_MERCHANT_SECRET?.trim() || "";
  return Boolean(
    merchantId &&
      merchantSecret &&
      !merchantId.includes("your_") &&
      !merchantSecret.includes("your_")
  );
}

/**
 * Computes the checkout amount in LKR (formatted to 2 decimal places, e.g. "2700.00").
 * Supports optional exact per-pack LKR overrides (`PAYHERE_LKR_PRICE_STARTER`, etc.)
 * or converts USD pack price via `PAYHERE_USD_TO_LKR_RATE` (default 300).
 */
export function getPayHereLkrAmountForPack(
  pack: CreditPack,
  env: Record<string, string | undefined> = process.env
): { amountNumber: number; amountFormatted: string } {
  const overrideEnvKey = `PAYHERE_LKR_PRICE_${pack.id.toUpperCase()}`;
  const overrideRaw = env[overrideEnvKey]?.trim();
  if (overrideRaw) {
    const parsed = Number.parseFloat(overrideRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      const rounded = Math.round(parsed * 100) / 100;
      return { amountNumber: rounded, amountFormatted: rounded.toFixed(2) };
    }
  }

  const rateRaw = env.PAYHERE_USD_TO_LKR_RATE?.trim();
  const rate =
    rateRaw && Number.isFinite(Number.parseFloat(rateRaw)) && Number.parseFloat(rateRaw) > 0
      ? Number.parseFloat(rateRaw)
      : DEFAULT_USD_TO_LKR_RATE;

  const usd = pack.priceCents / 100;
  const lkr = Math.round(usd * rate);
  return { amountNumber: lkr, amountFormatted: lkr.toFixed(2) };
}

function md5Upper(value: string): string {
  return crypto.createHash("md5").update(value, "utf8").digest("hex").toUpperCase();
}

/**
 * Official PayHere Checkout Request Hash Formula:
 * UPPER(MD5(merchant_id + order_id + amount + currency + UPPER(MD5(merchant_secret))))
 */
export function buildPayHereCheckoutHash(params: {
  merchantId: string;
  orderId: string;
  amountFormatted: string;
  currency: string;
  merchantSecret: string;
}): string {
  const hashedSecret = md5Upper(params.merchantSecret.trim());
  const raw = `${params.merchantId.trim()}${params.orderId.trim()}${params.amountFormatted.trim()}${params.currency.trim()}${hashedSecret}`;
  return md5Upper(raw);
}

/**
 * Official PayHere Server Notification (`notify_url`) Verification Formula:
 * UPPER(MD5(merchant_id + order_id + payhere_amount + payhere_currency + status_code + UPPER(MD5(merchant_secret))))
 */
export function buildPayHereNotifySig(params: {
  merchantId: string;
  orderId: string;
  payhereAmount: string;
  payhereCurrency: string;
  statusCode: string;
  merchantSecret: string;
}): string {
  const hashedSecret = md5Upper(params.merchantSecret.trim());
  const raw = `${params.merchantId.trim()}${params.orderId.trim()}${params.payhereAmount.trim()}${params.payhereCurrency.trim()}${params.statusCode.trim()}${hashedSecret}`;
  return md5Upper(raw);
}

export function verifyPayHereNotifySignature(params: {
  merchantId: string;
  orderId: string;
  payhereAmount: string;
  payhereCurrency: string;
  statusCode: string;
  md5sig: string;
  merchantSecret: string;
}): { valid: boolean; reason: string | null } {
  if (!params.merchantSecret.trim()) {
    return { valid: false, reason: "Missing PAYHERE_MERCHANT_SECRET" };
  }
  if (!params.md5sig.trim()) {
    return { valid: false, reason: "Missing md5sig parameter" };
  }

  const expected = buildPayHereNotifySig(params);
  const candidate = params.md5sig.trim().toUpperCase();

  try {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(candidate, "utf8");
    if (a.length === 0 || a.length !== b.length) {
      return { valid: false, reason: "PayHere md5sig mismatch" };
    }
    const ok = crypto.timingSafeEqual(a, b);
    return ok
      ? { valid: true, reason: null }
      : { valid: false, reason: "PayHere md5sig mismatch" };
  } catch {
    return { valid: false, reason: "Malformed PayHere md5sig" };
  }
}

export interface CreatePayHereCheckoutInput {
  userId: string;
  userEmail?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  packId: string;
  originUrl: string;
}

export interface CreatePayHereCheckoutResult {
  provider: "payhere";
  environment: PayHereEnvironment;
  connected: boolean;
  pack: CreditPack;
  currency: "LKR";
  amountFormatted: string;
  orderId: string;
  actionUrl: string | null;
  fields: Record<string, string> | null;
  message: string;
}

/**
 * Generates a signed PayHere hosted Checkout POST payload for an EarnyBee credit pack.
 */
export function createPayHereCheckout(
  input: CreatePayHereCheckoutInput,
  env: Record<string, string | undefined> = process.env
): CreatePayHereCheckoutResult {
  const pack = CREDIT_PACKS.find((p) => p.id === input.packId);
  if (!pack) {
    throw new Error(`Unknown credit pack: ${input.packId}`);
  }

  const environment = getPayHereEnvironment(env);
  const { amountFormatted } = getPayHereLkrAmountForPack(pack, env);
  const currency = "LKR" as const;
  const shortRand = crypto.randomBytes(4).toString("hex").toUpperCase();
  const orderId = `EB-${pack.id.toUpperCase()}-${Date.now()}-${shortRand}`;

  if (!isPayHereConfigured(env)) {
    return {
      provider: "payhere",
      environment,
      connected: false,
      pack,
      currency,
      amountFormatted,
      orderId,
      actionUrl: null,
      fields: null,
      message:
        "PayHere merchant credentials are not configured yet. Add PAYHERE_MERCHANT_ID and PAYHERE_MERCHANT_SECRET in Vercel to launch PayHere Checkout.",
    };
  }

  const merchantId = env.PAYHERE_MERCHANT_ID!.trim();
  const merchantSecret = env.PAYHERE_MERCHANT_SECRET!.trim();
  const baseOrigin = (
    env.NEXT_PUBLIC_APP_URL?.trim() || input.originUrl
  ).replace(/\/+$/, "");

  const hash = buildPayHereCheckoutHash({
    merchantId,
    orderId,
    amountFormatted,
    currency,
    merchantSecret,
  });

  const cleanFirst = input.firstName?.trim() || "EarnyBee";
  const cleanLast = input.lastName?.trim() || "Creator";
  const cleanEmail = input.userEmail?.trim() || "creator@earnybee.com";

  const fields: Record<string, string> = {
    merchant_id: merchantId,
    return_url: `${baseOrigin}/billing?checkout=complete&provider=payhere`,
    cancel_url: `${baseOrigin}/pricing?checkout=cancelled`,
    notify_url: `${baseOrigin}/api/webhooks/payhere`,
    order_id: orderId,
    items: `EarnyBee ${pack.name} Pack (${pack.credits.toLocaleString()} Credits)`,
    currency,
    amount: amountFormatted,
    first_name: cleanFirst,
    last_name: cleanLast,
    email: cleanEmail,
    phone: "0700000000",
    address: "Colombo",
    city: "Colombo",
    country: "Sri Lanka",
    custom_1: input.userId,
    custom_2: pack.id,
    hash,
  };

  return {
    provider: "payhere",
    environment,
    connected: true,
    pack,
    currency,
    amountFormatted,
    orderId,
    actionUrl: getPayHereCheckoutActionUrl(env),
    fields,
    message: "PayHere checkout payload ready.",
  };
}
