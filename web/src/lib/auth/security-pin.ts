/**
 * Per-account 4-digit security PIN configuration and session helpers.
 * Used on login, dashboard entry buttons, and studio route gating.
 */

export const SECURITY_PIN_BY_EMAIL: Record<string, string> = {
  "binukadin2009@gmail.com": "2004",
};

export const SECURITY_PIN_LENGTH = 4;

const SECURITY_PIN_SESSION_KEY = "earnybee_security_pin_verified_v1";

export function normalizeSecurityPinEmail(
  email: string | null | undefined
): string {
  return (email ?? "").trim().toLowerCase();
}

export function isSecurityPinRequired(
  email: string | null | undefined
): boolean {
  const normalized = normalizeSecurityPinEmail(email);
  if (!normalized) return false;
  return Object.prototype.hasOwnProperty.call(
    SECURITY_PIN_BY_EMAIL,
    normalized
  );
}

export function verifySecurityPin(
  email: string | null | undefined,
  rawPin: string
): boolean {
  const normalized = normalizeSecurityPinEmail(email);
  if (!normalized) return false;
  const expected = SECURITY_PIN_BY_EMAIL[normalized];
  if (!expected) return false;
  const digits = rawPin.replace(/\D/g, "");
  return digits.length === expected.length && digits === expected;
}

export function isSecurityPinVerifiedInSession(
  email: string | null | undefined
): boolean {
  if (typeof window === "undefined") return false;
  const normalized = normalizeSecurityPinEmail(email);
  if (!normalized) return false;
  try {
    return window.sessionStorage.getItem(SECURITY_PIN_SESSION_KEY) === normalized;
  } catch {
    return false;
  }
}

export function markSecurityPinVerified(email: string): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeSecurityPinEmail(email);
  if (!normalized) return;
  try {
    window.sessionStorage.setItem(SECURITY_PIN_SESSION_KEY, normalized);
  } catch {
    // ignore storage errors
  }
}

export function clearSecurityPinVerification(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SECURITY_PIN_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}
