import crypto from "node:crypto";
import { CREDIT_PACKS, type CreditPack } from "@/lib/pricing";

export const PADDLE_SANDBOX_API_BASE = "https://sandbox-api.paddle.com";
export const PADDLE_PRODUCTION_API_BASE = "https://api.paddle.com";
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300; // 5 minutes

export type PaddleEnvironment = "sandbox" | "production";

export interface PaddleSignatureVerificationResult {
  valid: boolean;
  reason: string | null;
  timestamp: number | null;
}

/**
 * Resolves the configured Paddle environment (`sandbox` or `production`).
 * Defaults to `sandbox` when unset; throws if set to an unrecognized value.
 */
export function getPaddleEnvironment(
  env: Record<string, string | undefined> = process.env
): PaddleEnvironment {
  const raw = (env.PADDLE_ENVIRONMENT ?? "sandbox").trim().toLowerCase();
  if (raw === "" || raw === "sandbox") return "sandbox";
  if (raw === "production" || raw === "live") return "production";
  throw new Error(
    `Invalid PADDLE_ENVIRONMENT="${raw}". Expected "sandbox" or "production".`
  );
}

export function getPaddleApiBase(
  env: Record<string, string | undefined> = process.env
): string {
  return getPaddleEnvironment(env) === "production"
    ? PADDLE_PRODUCTION_API_BASE
    : PADDLE_SANDBOX_API_BASE;
}

/**
 * Validates that `PADDLE_ENVIRONMENT` is explicitly `"sandbox"`.
 */
export function assertPaddleSandboxMode(
  env: Record<string, string | undefined> = process.env
): void {
  const mode = (env.PADDLE_ENVIRONMENT ?? "sandbox").trim().toLowerCase();
  if (mode !== "sandbox") {
    throw new Error(
      `Paddle payments are locked to SANDBOX mode only (received PADDLE_ENVIRONMENT="${mode}").`
    );
  }
}

export function getCreditPackById(packId: string): CreditPack | null {
  return CREDIT_PACKS.find((p) => p.id === packId) ?? null;
}

export function getPaddlePriceIdForPack(
  pack: CreditPack,
  env: Record<string, string | undefined> = process.env
): string | null {
  const raw = env[pack.providerPriceEnvVar]?.trim();
  return raw || null;
}

export function resolveCreditPackByPaddlePriceId(
  priceId: string,
  env: Record<string, string | undefined> = process.env
): CreditPack | null {
  if (!priceId) return null;
  for (const pack of CREDIT_PACKS) {
    const configured = getPaddlePriceIdForPack(pack, env);
    if (configured && configured === priceId) {
      return pack;
    }
  }
  return null;
}

/**
 * Generates a Paddle Billing v1 `Paddle-Signature` header (`ts=...;h1=...`).
 * Used in unit tests and webhook verification.
 */
export function buildPaddleSignatureHeader(
  rawBody: string,
  webhookSecret: string,
  timestampSeconds: number
): string {
  const signedPayload = `${timestampSeconds}:${rawBody}`;
  const hmac = crypto
    .createHmac("sha256", webhookSecret)
    .update(signedPayload, "utf8")
    .digest("hex");
  return `ts=${timestampSeconds};h1=${hmac}`;
}

/**
 * Verifies Paddle Billing v1 `Paddle-Signature` HMAC-SHA256 header using
 * constant-time comparison and a timestamp replay window.
 *
 * Header format: `ts=1671552777;h1=eb4d0dc8853be92b7f063b9f3ba5233eb920a09459b6e6b2c26705b4364db151`
 */
export function verifyPaddleWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
  options: {
    nowSeconds?: number;
    toleranceSeconds?: number;
  } = {}
): PaddleSignatureVerificationResult {
  if (!webhookSecret || !webhookSecret.trim()) {
    return { valid: false, reason: "Missing PADDLE_WEBHOOK_SECRET", timestamp: null };
  }
  if (!signatureHeader || !signatureHeader.trim()) {
    return { valid: false, reason: "Missing Paddle-Signature header", timestamp: null };
  }

  let tsStr: string | null = null;
  const h1Signatures: string[] = [];

  for (const part of signatureHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key === "ts" && val) {
      tsStr = val;
    } else if (key === "h1" && val) {
      h1Signatures.push(val);
    }
  }

  if (!tsStr || h1Signatures.length === 0) {
    return {
      valid: false,
      reason: "Malformed Paddle-Signature header (expected ts and h1)",
      timestamp: null,
    };
  }

  const timestamp = Number.parseInt(tsStr, 10);
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return { valid: false, reason: "Invalid signature timestamp", timestamp: null };
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - timestamp) > tolerance) {
    return {
      valid: false,
      reason: "Webhook signature timestamp is outside allowed replay window",
      timestamp,
    };
  }

  const expectedHex = crypto
    .createHmac("sha256", webhookSecret.trim())
    .update(`${tsStr}:${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");

  for (const candidate of h1Signatures) {
    const candidateBuf = Buffer.from(candidate.toLowerCase(), "utf8");
    if (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      return { valid: true, reason: null, timestamp };
    }
  }

  return { valid: false, reason: "HMAC signature mismatch", timestamp };
}

export interface CreateSandboxCheckoutInput {
  userId: string;
  userEmail?: string | null;
  packId: string;
  returnUrl?: string;
}

export interface CreateSandboxCheckoutResult {
  environment: PaddleEnvironment;
  pack: CreditPack;
  priceId: string | null;
  transactionId: string | null;
  checkoutUrl: string | null;
  clientTokenConfigured: boolean;
  customData: {
    user_id: string;
    pack_id: CreditPack["id"];
    credits: string;
  };
  /** True when Paddle API credentials are configured and a transaction was created. */
  paddleApiConnected: boolean;
  message: string;
}

/**
 * Creates a Paddle Billing checkout transaction (Sandbox or Production based on
 * `PADDLE_ENVIRONMENT`) and embeds server-trusted `custom_data`.
 */
export async function createPaddleSandboxCheckout(
  input: CreateSandboxCheckoutInput,
  env: Record<string, string | undefined> = process.env
): Promise<CreateSandboxCheckoutResult> {
  const environment = getPaddleEnvironment(env);
  const apiBase = getPaddleApiBase(env);

  const pack = getCreditPackById(input.packId);
  if (!pack) {
    throw new Error(`Unknown credit pack: ${input.packId}`);
  }

  const priceId = getPaddlePriceIdForPack(pack, env);
  const apiKey = env.PADDLE_API_KEY?.trim() || "";
  const clientTokenConfigured = Boolean(
    env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN?.trim()
  );

  const customData = {
    user_id: input.userId,
    pack_id: pack.id,
    credits: String(pack.credits),
  };

  const isConfigured =
    Boolean(apiKey) &&
    Boolean(priceId) &&
    !apiKey.includes("your_sandbox") &&
    !priceId!.includes("placeholder");

  if (!isConfigured) {
    return {
      environment,
      pack,
      priceId,
      transactionId: null,
      checkoutUrl: null,
      clientTokenConfigured,
      customData,
      paddleApiConnected: false,
      message:
        "Paddle credentials are not configured yet. Add PADDLE_API_KEY and PADDLE_PRICE_ID_* in your environment variables to open checkout.",
    };
  }

  const res = await fetch(`${apiBase}/transactions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      items: [{ price_id: priceId, quantity: 1 }],
      custom_data: customData,
      ...(input.returnUrl ? { checkout: { url: input.returnUrl } } : {}),
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Paddle API error (${res.status}): ${errText.slice(0, 240)}`
    );
  }

  const json = (await res.json()) as {
    data?: { id?: string; checkout?: { url?: string | null } };
  };

  return {
    environment,
    pack,
    priceId,
    transactionId: json.data?.id ?? null,
    checkoutUrl: json.data?.checkout?.url ?? null,
    clientTokenConfigured,
    customData,
    paddleApiConnected: true,
    message:
      environment === "production"
        ? "Paddle checkout transaction created."
        : "Paddle Sandbox checkout transaction created.",
  };
}
