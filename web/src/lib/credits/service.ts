import type { SupabaseClient } from "@supabase/supabase-js";
import { getEnvPricingDefaults, roundToNumeric2 } from "@/lib/pricing";

export interface UserCreditBalance {
  freeCredits: number;
  purchasedCredits: number;
  totalCredits: number;
  freeCreditsResetAt: string | null;
  emailVerified: boolean;
  canUnlock1080p: boolean;
}

export interface MonthlyGrantResult {
  granted: boolean;
  reason: string;
  freeBalance: number;
  purchasedBalance: number;
  nextResetAt: string | null;
}

export interface ReserveCreditsInput {
  userId: string;
  amount: number;
  idempotencyKey: string;
  projectId?: string | null;
  jobId?: string | null;
  clipId?: string | null;
  note?: string | null;
  requireVerifiedEmail?: boolean;
}

export interface ReserveCreditsResult {
  ok: boolean;
  alreadyProcessed: boolean;
  errorCode: string | null;
  reservationId: string | null;
  freeSpent: number;
  purchasedSpent: number;
  freeBalance: number;
  purchasedBalance: number;
  shortfall: number;
}

export interface SettleCreditsInput {
  reservationId: string;
  idempotencyKey: string;
  amount?: number | null;
  clipId?: string | null;
  note?: string | null;
}

export interface ConsumeCreditsResult {
  ok: boolean;
  alreadyProcessed: boolean;
  errorCode: string | null;
  freeConsumedDelta: number;
  purchasedConsumedDelta: number;
  remainingReserved: number;
  freeBalance: number;
  purchasedBalance: number;
}

export interface RefundCreditsResult {
  ok: boolean;
  alreadyProcessed: boolean;
  errorCode: string | null;
  freeRefundedDelta: number;
  purchasedRefundedDelta: number;
  remainingReserved: number;
  freeBalance: number;
  purchasedBalance: number;
}

export interface CreditTransactionRow {
  id: string;
  user_id: string;
  type: "monthly_grant" | "purchase" | "reserve" | "consume" | "refund" | "adjustment";
  amount: number;
  bucket: "free" | "purchased";
  project_id: string | null;
  job_id: string | null;
  clip_id: string | null;
  reservation_id: string | null;
  free_balance_after: number;
  purchased_balance_after: number;
  note: string | null;
  created_at: string;
}

export interface ClipCreditAllocation {
  clipId: string;
  credits: number;
}

function toNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? roundToNumeric2(v) : 0;
  if (typeof v === "string") {
    const parsed = Number.parseFloat(v);
    return Number.isFinite(parsed) ? roundToNumeric2(parsed) : 0;
  }
  return 0;
}

function firstRow<T>(data: T | T[] | null): T | null {
  if (!data) return null;
  return Array.isArray(data) ? (data[0] ?? null) : data;
}

/**
 * Distributes `clipsTotal` across `clipIds` using exact integer-cent arithmetic
 * so that `SUM(allocation.credits) === roundToNumeric2(clipsTotal)` ALWAYS holds,
 * even when `clipsTotal / clipIds.length` is a repeating decimal (e.g. 142 / 21).
 */
export function allocateClipExportCredits(
  clipIds: readonly string[],
  clipsTotal: number
): ClipCreditAllocation[] {
  if (clipIds.length === 0) return [];
  if (!Number.isFinite(clipsTotal) || clipsTotal < 0) {
    throw new RangeError(`clipsTotal must be non-negative, got ${clipsTotal}`);
  }

  const totalCents = Math.round(roundToNumeric2(clipsTotal) * 100);
  const count = clipIds.length;
  const baseCents = Math.floor(totalCents / count);
  let remainderCents = totalCents - baseCents * count;

  return clipIds.map((clipId) => {
    const extra = remainderCents > 0 ? 1 : 0;
    if (remainderCents > 0) remainderCents -= 1;
    return {
      clipId,
      credits: roundToNumeric2((baseCents + extra) / 100),
    };
  });
}

/**
 * Triggers a monthly free credit grant if due and email is verified.
 * Safe to call repeatedly (strictly idempotent per monthly cycle).
 */
export async function ensureMonthlyFreeCredits(
  adminSupabase: SupabaseClient,
  userId: string,
  options: { requireVerifiedEmail?: boolean } = {}
): Promise<MonthlyGrantResult> {
  const { freeMonthlyCredits } = getEnvPricingDefaults();
  const { data, error } = await adminSupabase.rpc("grant_monthly_credits", {
    p_user_id: userId,
    p_amount: freeMonthlyCredits,
    p_require_verified_email: options.requireVerifiedEmail ?? true,
  });

  if (error) {
    throw new Error(`grant_monthly_credits failed: ${error.message}`);
  }

  const row = firstRow<Record<string, unknown>>(data);
  return {
    granted: Boolean(row?.granted),
    reason: String(row?.reason ?? "unknown"),
    freeBalance: toNum(row?.free_balance),
    purchasedBalance: toNum(row?.purchased_balance),
    nextResetAt: row?.next_reset_at ? String(row.next_reset_at) : null,
  };
}

/**
 * Reads the user's current free + purchased credit balance, lazily resetting
 * monthly free credits if due and email is verified.
 */
export async function getUserCreditBalance(
  adminSupabase: SupabaseClient,
  userId: string,
  options: { emailVerified?: boolean; triggerLazyReset?: boolean } = {}
): Promise<UserCreditBalance> {
  if (options.triggerLazyReset !== false) {
    await ensureMonthlyFreeCredits(adminSupabase, userId, {
      requireVerifiedEmail: true,
    });
  }

  const { data: profile, error } = await adminSupabase
    .from("profiles")
    .select("free_credits, purchased_credits, free_credits_reset_at")
    .eq("id", userId)
    .single();

  if (error || !profile) {
    throw new Error(`Failed to load credit profile: ${error?.message ?? userId}`);
  }

  let emailVerified = options.emailVerified;
  if (emailVerified === undefined) {
    const { data: authUser } = await adminSupabase.auth.admin.getUserById(userId);
    emailVerified = Boolean(authUser?.user?.email_confirmed_at);
  }

  const freeCredits = toNum(profile.free_credits);
  const purchasedCredits = toNum(profile.purchased_credits);

  return {
    freeCredits,
    purchasedCredits,
    totalCredits: roundToNumeric2(freeCredits + purchasedCredits),
    freeCreditsResetAt: profile.free_credits_reset_at
      ? String(profile.free_credits_reset_at)
      : null,
    emailVerified,
    canUnlock1080p: purchasedCredits > 0,
  };
}

/**
 * Atomically reserves credits (free first, then purchased).
 */
export async function reserveCredits(
  adminSupabase: SupabaseClient,
  input: ReserveCreditsInput
): Promise<ReserveCreditsResult> {
  const { freeMonthlyCredits } = getEnvPricingDefaults();
  const { data, error } = await adminSupabase.rpc("reserve_credits", {
    p_user_id: input.userId,
    p_amount: roundToNumeric2(input.amount),
    p_idempotency_key: input.idempotencyKey,
    p_project_id: input.projectId ?? null,
    p_job_id: input.jobId ?? null,
    p_clip_id: input.clipId ?? null,
    p_note: input.note ?? null,
    p_monthly_grant_amount: freeMonthlyCredits,
    p_require_verified_email: input.requireVerifiedEmail ?? true,
  });

  if (error) {
    throw new Error(`reserve_credits failed: ${error.message}`);
  }

  const row = firstRow<Record<string, unknown>>(data);
  return {
    ok: Boolean(row?.ok),
    alreadyProcessed: Boolean(row?.already_processed),
    errorCode: row?.error_code ? String(row.error_code) : null,
    reservationId: row?.reservation_id ? String(row.reservation_id) : null,
    freeSpent: toNum(row?.free_spent),
    purchasedSpent: toNum(row?.purchased_spent),
    freeBalance: toNum(row?.free_balance),
    purchasedBalance: toNum(row?.purchased_balance),
    shortfall: toNum(row?.shortfall),
  };
}

/**
 * Atomically consumes reserved credits (free portion first, then purchased).
 */
export async function consumeCredits(
  adminSupabase: SupabaseClient,
  input: SettleCreditsInput
): Promise<ConsumeCreditsResult> {
  const { data, error } = await adminSupabase.rpc("consume_credits", {
    p_reservation_id: input.reservationId,
    p_idempotency_key: input.idempotencyKey,
    p_amount:
      input.amount !== undefined && input.amount !== null
        ? roundToNumeric2(input.amount)
        : null,
    p_clip_id: input.clipId ?? null,
    p_note: input.note ?? null,
  });

  if (error) {
    throw new Error(`consume_credits failed: ${error.message}`);
  }

  const row = firstRow<Record<string, unknown>>(data);
  return {
    ok: Boolean(row?.ok),
    alreadyProcessed: Boolean(row?.already_processed),
    errorCode: row?.error_code ? String(row.error_code) : null,
    freeConsumedDelta: toNum(row?.free_consumed_delta),
    purchasedConsumedDelta: toNum(row?.purchased_consumed_delta),
    remainingReserved: toNum(row?.remaining_reserved),
    freeBalance: toNum(row?.free_balance),
    purchasedBalance: toNum(row?.purchased_balance),
  };
}

/**
 * Atomically refunds unsettled reserved credits (purchased first, then free).
 */
export async function refundCredits(
  adminSupabase: SupabaseClient,
  input: SettleCreditsInput
): Promise<RefundCreditsResult> {
  const { data, error } = await adminSupabase.rpc("refund_credits", {
    p_reservation_id: input.reservationId,
    p_idempotency_key: input.idempotencyKey,
    p_amount:
      input.amount !== undefined && input.amount !== null
        ? roundToNumeric2(input.amount)
        : null,
    p_clip_id: input.clipId ?? null,
    p_note: input.note ?? null,
  });

  if (error) {
    throw new Error(`refund_credits failed: ${error.message}`);
  }

  const row = firstRow<Record<string, unknown>>(data);
  return {
    ok: Boolean(row?.ok),
    alreadyProcessed: Boolean(row?.already_processed),
    errorCode: row?.error_code ? String(row.error_code) : null,
    freeRefundedDelta: toNum(row?.free_refunded_delta),
    purchasedRefundedDelta: toNum(row?.purchased_refunded_delta),
    remainingReserved: toNum(row?.remaining_reserved),
    freeBalance: toNum(row?.free_balance),
    purchasedBalance: toNum(row?.purchased_balance),
  };
}

/**
 * Atomically adds purchased credits (for payment webhooks).
 */
export async function grantPurchasedCredits(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note?: string;
  }
): Promise<{
  ok: boolean;
  alreadyProcessed: boolean;
  freeBalance: number;
  purchasedBalance: number;
}> {
  const { data, error } = await adminSupabase.rpc("grant_purchased_credits", {
    p_user_id: input.userId,
    p_amount: roundToNumeric2(input.amount),
    p_idempotency_key: input.idempotencyKey,
    p_note: input.note ?? "Credit pack purchase",
  });

  if (error) {
    throw new Error(`grant_purchased_credits failed: ${error.message}`);
  }

  const row = firstRow<Record<string, unknown>>(data);
  return {
    ok: Boolean(row?.ok),
    alreadyProcessed: Boolean(row?.already_processed),
    freeBalance: toNum(row?.free_balance),
    purchasedBalance: toNum(row?.purchased_balance),
  };
}

/**
 * Atomically claws back purchased credits on payment refund / chargeback.
 */
export async function clawbackPurchasedCredits(
  adminSupabase: SupabaseClient,
  input: {
    userId: string;
    amount: number;
    idempotencyKey: string;
    note?: string;
  }
): Promise<{
  ok: boolean;
  alreadyProcessed: boolean;
  amountRemoved: number;
  freeBalance: number;
  purchasedBalance: number;
}> {
  const { data, error } = await adminSupabase.rpc("clawback_purchased_credits", {
    p_user_id: input.userId,
    p_amount: roundToNumeric2(input.amount),
    p_idempotency_key: input.idempotencyKey,
    p_note: input.note ?? "Payment refund / chargeback credit removal",
  });

  if (error) {
    throw new Error(`clawback_purchased_credits failed: ${error.message}`);
  }

  const row = firstRow<Record<string, unknown>>(data);
  return {
    ok: Boolean(row?.ok),
    alreadyProcessed: Boolean(row?.already_processed),
    amountRemoved: toNum(row?.amount_removed),
    freeBalance: toNum(row?.free_balance),
    purchasedBalance: toNum(row?.purchased_balance),
  };
}

/**
 * Evaluates whether a clip is eligible for a free 24-hour re-render
 * (Step 8: editing captions/style without changing start_time or end_time).
 */
export function evaluateFreeRerenderEligibility(input: {
  exportedAt: string | null;
  freeRerenderUntil: string | null;
  currentStartTime: number;
  currentEndTime: number;
  requestedStartTime?: number;
  requestedEndTime?: number;
  now?: Date;
}): { eligible: boolean; reason: string | null; expiresAt: string | null } {
  const now = input.now ?? new Date();

  if (
    input.requestedStartTime !== undefined &&
    Math.abs(input.requestedStartTime - input.currentStartTime) > 0.001
  ) {
    return {
      eligible: false,
      reason: "Changing clip start_time is not covered by the 24-hour free re-render window.",
      expiresAt: input.freeRerenderUntil,
    };
  }

  if (
    input.requestedEndTime !== undefined &&
    Math.abs(input.requestedEndTime - input.currentEndTime) > 0.001
  ) {
    return {
      eligible: false,
      reason: "Changing clip end_time is not covered by the 24-hour free re-render window.",
      expiresAt: input.freeRerenderUntil,
    };
  }

  const deadline = input.freeRerenderUntil
    ? new Date(input.freeRerenderUntil)
    : input.exportedAt
      ? new Date(new Date(input.exportedAt).getTime() + 24 * 60 * 60 * 1000)
      : null;

  if (!deadline || Number.isNaN(deadline.getTime())) {
    return {
      eligible: false,
      reason: "Clip has not been exported yet.",
      expiresAt: null,
    };
  }

  if (now.getTime() > deadline.getTime()) {
    return {
      eligible: false,
      reason: "The 24-hour free re-render window for this clip has expired.",
      expiresAt: deadline.toISOString(),
    };
  }

  return {
    eligible: true,
    reason: null,
    expiresAt: deadline.toISOString(),
  };
}
