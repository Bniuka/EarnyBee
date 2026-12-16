import { getPaddleEnvironment, type PaddleEnvironment } from "./paddle";

const PADDLE_LIVE_IPS_URL = "https://api.paddle.com/ips";
const PADDLE_SANDBOX_IPS_URL = "https://sandbox-api.paddle.com/ips";
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

interface CachedIpSet {
  ips: Set<string>;
  expiresAt: number;
}

const ipCache = new Map<PaddleEnvironment, CachedIpSet>();

export function normalizeIpv4FromCidr(entry: string): string | null {
  const trimmed = entry.trim();
  if (!trimmed) return null;
  const ip = trimmed.includes("/") ? trimmed.split("/")[0].trim() : trimmed;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) ? ip : null;
}

export function normalizeClientIp(rawIp: string | null | undefined): string | null {
  if (!rawIp) return null;
  const first = rawIp.split(",")[0]?.trim() ?? "";
  if (!first) return null;
  // Handle IPv4-mapped IPv6 addresses like ::ffff:34.232.58.13
  const stripped = first.startsWith("::ffff:") ? first.slice(7) : first;
  return stripped || null;
}

export function extractWebhookClientIp(request: Request): string | null {
  // Prefer Vercel/reverse-proxy forwarded IP headers
  const candidates = [
    request.headers.get("x-vercel-forwarded-for"),
    request.headers.get("x-forwarded-for"),
    request.headers.get("x-real-ip"),
    request.headers.get("cf-connecting-ip"),
  ];
  for (const raw of candidates) {
    const ip = normalizeClientIp(raw);
    if (ip) return ip;
  }
  return null;
}

/**
 * Fetches Paddle's official source-of-truth webhook IP list dynamically from
 * `https://api.paddle.com/ips` (or sandbox equivalent) and caches for 1 hour.
 * Never hard-codes Paddle IPs.
 */
export async function fetchPaddleAllowedIps(
  environment: PaddleEnvironment = getPaddleEnvironment(),
  fetchImpl: typeof fetch = fetch
): Promise<Set<string>> {
  const now = Date.now();
  const cached = ipCache.get(environment);
  if (cached && cached.expiresAt > now) {
    return cached.ips;
  }

  const endpoint =
    environment === "production" ? PADDLE_LIVE_IPS_URL : PADDLE_SANDBOX_IPS_URL;
  const res = await fetchImpl(endpoint, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    // If we have a stale cache, keep serving it rather than dropping legitimate webhooks
    if (cached) return cached.ips;
    throw new Error(`Failed to fetch Paddle IPs from ${endpoint} (HTTP ${res.status})`);
  }

  const json = (await res.json()) as {
    data?: { ipv4_cidrs?: string[] };
  };
  const cidrs = Array.isArray(json.data?.ipv4_cidrs) ? json.data!.ipv4_cidrs : [];
  const ips = new Set<string>();
  for (const cidr of cidrs) {
    const ip = normalizeIpv4FromCidr(cidr);
    if (ip) ips.add(ip);
  }

  if (ips.size > 0) {
    ipCache.set(environment, { ips, expiresAt: now + CACHE_TTL_MS });
  }
  return ips;
}

export async function isPaddleWebhookIpAllowed(params: {
  clientIp: string | null;
  environment?: PaddleEnvironment;
  fetchImpl?: typeof fetch;
}): Promise<{ allowed: boolean; reason?: string }> {
  const env = params.environment ?? getPaddleEnvironment();
  const ip = normalizeClientIp(params.clientIp);

  if (!ip) {
    return {
      allowed: false,
      reason: "Unable to determine webhook source IP address.",
    };
  }

  const allowedIps = await fetchPaddleAllowedIps(env, params.fetchImpl);
  if (allowedIps.size === 0) {
    return {
      allowed: false,
      reason: "Paddle IP allowlist returned empty.",
    };
  }

  if (!allowedIps.has(ip)) {
    return {
      allowed: false,
      reason: `Webhook source IP ${ip} is not in Paddle's official ${env} IP allowlist.`,
    };
  }

  return { allowed: true };
}

export function clearPaddleIpCache(): void {
  ipCache.clear();
}
