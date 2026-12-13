import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

function getEncryptionKey(): Buffer {
  const rawSecret =
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    "earnybee-dev-fallback-key";

  return crypto.createHash("sha256").update(rawSecret).digest();
}

/**
 * Encrypts an OAuth access/refresh token with AES-256-GCM before storing in Postgres.
 * Output format: `v1:<ivHex>:<authTagHex>:<cipherHex>`
 */
export function encryptSecretToken(plaintext: string): string {
  const clean = plaintext.trim();
  if (!clean) return "";

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(clean, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts a token created by `encryptSecretToken`.
 * Safely handles legacy/plain strings if prefix is absent.
 */
export function decryptSecretToken(ciphertext: string | null | undefined): string | null {
  if (!ciphertext || !ciphertext.trim()) return null;
  const trimmed = ciphertext.trim();
  if (!trimmed.startsWith("v1:")) {
    return trimmed;
  }

  const parts = trimmed.split(":");
  if (parts.length !== 4) return null;

  try {
    const [, ivHex, tagHex, dataHex] = parts;
    const key = getEncryptionKey();
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const data = Buffer.from(dataHex, "hex");

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Creates an HMAC-signed OAuth state token (for CSRF protection).
 */
export function signOAuthState(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getEncryptionKey())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyOAuthState<T extends Record<string, unknown>>(
  state: string | null | undefined
): T | null {
  if (!state || !state.includes(".")) return null;
  const [encoded, sig] = state.split(".");
  if (!encoded || !sig) return null;

  const expected = crypto
    .createHmac("sha256", getEncryptionKey())
    .update(encoded)
    .digest("base64url");

  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}
