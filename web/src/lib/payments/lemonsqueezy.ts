import crypto from "node:crypto";
import { CREDIT_PACKS, type CreditPack } from "@/lib/pricing";

export const LEMONSQUEEZY_API_BASE = "https://api.lemonsqueezy.com/v1";

const PACK_VARIANT_ENV_MAP: Record<CreditPack["id"], string> = {
  starter: "LEMONSQUEEZY_VARIANT_ID_STARTER",
  creator: "LEMONSQUEEZY_VARIANT_ID_CREATOR",
  pro: "LEMONSQUEEZY_VARIANT_ID_PRO",
};

export function isLemonSqueezyConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  const apiKey = env.LEMONSQUEEZY_API_KEY?.trim() || "";
  const storeId = env.LEMONSQUEEZY_STORE_ID?.trim() || "";
  return Boolean(
    apiKey &&
      storeId &&
      !apiKey.includes("your_") &&
      !storeId.includes("your_")
  );
}

export function getLemonSqueezyVariantIdForPack(
  pack: CreditPack,
  env: Record<string, string | undefined> = process.env
): string | null {
  const envName = PACK_VARIANT_ENV_MAP[pack.id];
  const raw = env[envName]?.trim();
  if (!raw || raw.includes("your_") || raw.includes("placeholder")) return null;
  return raw;
}

export function resolveCreditPackByLemonSqueezyVariantId(
  variantId: string | number | null | undefined,
  env: Record<string, string | undefined> = process.env
): CreditPack | null {
  if (variantId === null || variantId === undefined) return null;
  const target = String(variantId).trim();
  if (!target) return null;
  for (const pack of CREDIT_PACKS) {
    const configured = getLemonSqueezyVariantIdForPack(pack, env);
    if (configured && configured === target) {
      return pack;
    }
  }
  return null;
}

export function buildLemonSqueezySignature(
  rawBody: string,
  webhookSecret: string
): string {
  return crypto
    .createHmac("sha256", webhookSecret.trim())
    .update(rawBody, "utf8")
    .digest("hex");
}

/**
 * Verifies Lemon Squeezy `X-Signature` header (hex HMAC-SHA256 of raw request body)
 * using constant-time comparison.
 */
export function verifyLemonSqueezyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string
): { valid: boolean; reason: string | null } {
  if (!webhookSecret || !webhookSecret.trim()) {
    return { valid: false, reason: "Missing LEMONSQUEEZY_WEBHOOK_SECRET" };
  }
  if (!signatureHeader || !signatureHeader.trim()) {
    return { valid: false, reason: "Missing X-Signature header" };
  }

  const expectedHex = buildLemonSqueezySignature(rawBody, webhookSecret);
  const candidateHex = signatureHeader.trim().toLowerCase();

  try {
    const expectedBuf = Buffer.from(expectedHex, "utf8");
    const candidateBuf = Buffer.from(candidateHex, "utf8");
    if (
      expectedBuf.length === 0 ||
      candidateBuf.length !== expectedBuf.length
    ) {
      return { valid: false, reason: "HMAC signature mismatch" };
    }
    const ok = crypto.timingSafeEqual(candidateBuf, expectedBuf);
    return ok
      ? { valid: true, reason: null }
      : { valid: false, reason: "HMAC signature mismatch" };
  } catch {
    return { valid: false, reason: "Malformed X-Signature header" };
  }
}

export interface CreateLemonSqueezyCheckoutInput {
  userId: string;
  userEmail?: string | null;
  packId: string;
  returnUrl?: string;
}

export interface CreateLemonSqueezyCheckoutResult {
  provider: "lemonsqueezy";
  pack: CreditPack;
  variantId: string | null;
  checkoutId: string | null;
  checkoutUrl: string | null;
  customData: {
    user_id: string;
    pack_id: CreditPack["id"];
    credits: string;
  };
  connected: boolean;
  message: string;
}

/**
 * Creates a hosted Lemon Squeezy checkout URL for a one-time EarnyBee credit pack.
 * Embeds server-trusted `custom` metadata (`user_id`, `pack_id`, `credits`)
 * which Lemon Squeezy echoes back inside `meta.custom_data` on signed webhooks.
 */
export async function createLemonSqueezyCheckout(
  input: CreateLemonSqueezyCheckoutInput,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<CreateLemonSqueezyCheckoutResult> {
  const pack = CREDIT_PACKS.find((p) => p.id === input.packId);
  if (!pack) {
    throw new Error(`Unknown credit pack: ${input.packId}`);
  }

  const apiKey = env.LEMONSQUEEZY_API_KEY?.trim() || "";
  const storeId = env.LEMONSQUEEZY_STORE_ID?.trim() || "";
  const variantId = getLemonSqueezyVariantIdForPack(pack, env);

  const customData = {
    user_id: input.userId,
    pack_id: pack.id,
    credits: String(pack.credits),
  };

  if (!isLemonSqueezyConfigured(env) || !variantId) {
    return {
      provider: "lemonsqueezy",
      pack,
      variantId,
      checkoutId: null,
      checkoutUrl: null,
      customData,
      connected: false,
      message:
        "Lemon Squeezy credentials are not configured yet. Add LEMONSQUEEZY_API_KEY, LEMONSQUEEZY_STORE_ID, and LEMONSQUEEZY_VARIANT_ID_* in Vercel to enable checkout.",
    };
  }

  const payload = {
    data: {
      type: "checkouts",
      attributes: {
        product_options: {
          ...(input.returnUrl ? { redirect_url: input.returnUrl } : {}),
          receipt_button_text: "Return to EarnyBee Studio",
          receipt_link_url:
            input.returnUrl || "https://www.earnybee.com/billing?checkout=complete",
        },
        checkout_options: {
          dark: true,
          embed: false,
          media: true,
          logo: true,
        },
        checkout_data: {
          ...(input.userEmail ? { email: input.userEmail } : {}),
          custom: customData,
        },
      },
      relationships: {
        store: {
          data: {
            type: "stores",
            id: storeId,
          },
        },
        variant: {
          data: {
            type: "variants",
            id: variantId,
          },
        },
      },
    },
  };

  const res = await fetchImpl(`${LEMONSQUEEZY_API_BASE}/checkouts`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.api+json",
      "Content-Type": "application/vnd.api+json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Lemon Squeezy API error (${res.status}): ${errText.slice(0, 260)}`
    );
  }

  const json = (await res.json()) as {
    data?: { id?: string; attributes?: { url?: string | null } };
  };

  return {
    provider: "lemonsqueezy",
    pack,
    variantId,
    checkoutId: json.data?.id ?? null,
    checkoutUrl: json.data?.attributes?.url ?? null,
    customData,
    connected: true,
    message: "Lemon Squeezy checkout session created.",
  };
}
