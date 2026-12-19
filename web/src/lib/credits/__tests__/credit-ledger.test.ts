import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SlidingWindowRateLimiter,
  assignPreviewStatuses,
  validateMaxSourceDuration,
} from "@/lib/abuse/protection";
import {
  allocateClipExportCredits,
  clawbackPurchasedCredits,
  consumeCredits,
  ensureMonthlyFreeCredits,
  evaluateFreeRerenderEligibility,
  grantPurchasedCredits,
  refundCredits,
  reserveCredits,
} from "@/lib/credits/service";
import { calculatePrice, roundToNumeric2 } from "@/lib/pricing";

/**
 * Faithful in-memory simulation of the Phase 6 Postgres RPC engine
 * (`grant_monthly_credits`, `reserve_credits`, `consume_credits`, `refund_credits`,
 * `grant_purchased_credits`, `clawback_purchased_credits`) including per-user
 * mutex serialization mirroring `SELECT ... FROM profiles FOR UPDATE`.
 *
 * Allows testing double calls, concurrent races, partial clip exports, failed clip
 * refunds, no-rollover monthly grants, and zero negative balances deterministically.
 */
interface ProfileState {
  id: string;
  emailVerified: boolean;
  freeCredits: number;
  purchasedCredits: number;
  freeCreditsResetAt: Date | null;
}

interface ReservationState {
  id: string;
  idempotencyKey: string;
  userId: string;
  projectId: string | null;
  jobId: string | null;
  clipId: string | null;
  totalAmount: number;
  freeAmount: number;
  purchasedAmount: number;
  freeConsumed: number;
  purchasedConsumed: number;
  freeRefunded: number;
  purchasedRefunded: number;
  status: "reserved" | "partially_settled" | "consumed" | "refunded";
}

interface TxRow {
  id: string;
  userId: string;
  type: "monthly_grant" | "purchase" | "reserve" | "consume" | "refund" | "adjustment";
  amount: number;
  bucket: "free" | "purchased";
  reservationId: string | null;
  clipId: string | null;
  idempotencyKey: string | null;
  freeBalanceAfter: number;
  purchasedBalanceAfter: number;
  note: string;
}

class InMemoryPostgresLedgerMock {
  readonly profiles = new Map<string, ProfileState>();
  readonly reservations = new Map<string, ReservationState>();
  readonly transactions: TxRow[] = [];
  private readonly locks = new Map<string, Promise<void>>();
  now = new Date("2026-12-02T12:00:00.000Z");

  seedUser(
    userId: string,
    opts: {
      emailVerified?: boolean;
      freeCredits?: number;
      purchasedCredits?: number;
      freeCreditsResetAt?: Date | null;
    } = {}
  ) {
    this.profiles.set(userId, {
      id: userId,
      emailVerified: opts.emailVerified ?? true,
      freeCredits: roundToNumeric2(opts.freeCredits ?? 0),
      purchasedCredits: roundToNumeric2(opts.purchasedCredits ?? 0),
      freeCreditsResetAt: opts.freeCreditsResetAt ?? null,
    });
  }

  private async withUserLock<T>(userId: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.locks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const tail = prev.then(() => next);
    this.locks.set(userId, tail);

    await prev;
    try {
      // Simulate microtask preemption to stress concurrent callers
      await Promise.resolve();
      return await fn();
    } finally {
      release();
    }
  }

  private assertInvariants(userId: string) {
    const p = this.profiles.get(userId);
    if (!p) return;
    assert.ok(p.freeCredits >= 0, `freeCredits went negative: ${p.freeCredits}`);
    assert.ok(
      p.purchasedCredits >= 0,
      `purchasedCredits went negative: ${p.purchasedCredits}`
    );
  }

  asSupabaseClient(): SupabaseClient {
    return {
      rpc: (fnName: string, args: Record<string, unknown>) => ({
        then: (
          resolve: (val: { data: unknown; error: null | { message: string } }) => void,
          reject?: (err: unknown) => void
        ) => {
          this.handleRpc(fnName, args)
            .then((data) => resolve({ data: [data], error: null }))
            .catch((err) => {
              if (reject) {
                reject(err);
              } else {
                resolve({
                  data: null,
                  error: { message: err instanceof Error ? err.message : String(err) },
                });
              }
            });
        },
      }),
    } as unknown as SupabaseClient;
  }

  private async handleRpc(fn: string, args: Record<string, unknown>) {
    switch (fn) {
      case "grant_monthly_credits":
        return this.grantMonthly(
          String(args.p_user_id),
          Number(args.p_amount ?? 100),
          Boolean(args.p_require_verified_email ?? true)
        );
      case "reserve_credits":
        return this.reserve(args);
      case "consume_credits":
        return this.consume(args);
      case "refund_credits":
        return this.refund(args);
      case "grant_purchased_credits":
        return this.grantPurchased(
          String(args.p_user_id),
          Number(args.p_amount),
          String(args.p_idempotency_key),
          String(args.p_note ?? "Credit pack purchase")
        );
      case "clawback_purchased_credits":
        return this.clawbackPurchased(
          String(args.p_user_id),
          Number(args.p_amount),
          String(args.p_idempotency_key),
          String(args.p_note ?? "Clawback")
        );
      default:
        throw new Error(`Unknown RPC: ${fn}`);
    }
  }

  private grantMonthlyLocked(
    userId: string,
    amount: number,
    requireVerifiedEmail: boolean
  ) {
    const p = this.profiles.get(userId);
    if (!p) {
      return {
        granted: false,
        reason: "profile_not_found",
        free_balance: 0,
        purchased_balance: 0,
        next_reset_at: null,
      };
    }
    if (requireVerifiedEmail && !p.emailVerified) {
      return {
        granted: false,
        reason: "email_not_verified",
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
        next_reset_at: p.freeCreditsResetAt?.toISOString() ?? null,
      };
    }
    if (p.freeCreditsResetAt && p.freeCreditsResetAt.getTime() > this.now.getTime()) {
      return {
        granted: false,
        reason: "already_granted_this_cycle",
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
        next_reset_at: p.freeCreditsResetAt.toISOString(),
      };
    }

    const nextReset = new Date(this.now.getTime());
    nextReset.setUTCMonth(nextReset.getUTCMonth() + 1);

    if (p.freeCredits > 0) {
      this.transactions.push({
        id: crypto.randomUUID(),
        userId,
        type: "adjustment",
        amount: -p.freeCredits,
        bucket: "free",
        reservationId: null,
        clipId: null,
        idempotencyKey: null,
        freeBalanceAfter: 0,
        purchasedBalanceAfter: p.purchasedCredits,
        note: "Monthly free credits expired (no rollover)",
      });
    }

    p.freeCredits = roundToNumeric2(amount);
    p.freeCreditsResetAt = nextReset;

    this.transactions.push({
      id: crypto.randomUUID(),
      userId,
      type: "monthly_grant",
      amount: roundToNumeric2(amount),
      bucket: "free",
      reservationId: null,
      clipId: null,
      idempotencyKey: `monthly_grant:${userId}:${this.now.toISOString()}`,
      freeBalanceAfter: p.freeCredits,
      purchasedBalanceAfter: p.purchasedCredits,
      note: "Monthly free credit grant",
    });

    this.assertInvariants(userId);
    return {
      granted: true,
      reason: "granted",
      free_balance: p.freeCredits,
      purchased_balance: p.purchasedCredits,
      next_reset_at: nextReset.toISOString(),
    };
  }

  private grantMonthly(userId: string, amount: number, requireVerifiedEmail: boolean) {
    return this.withUserLock(userId, () =>
      this.grantMonthlyLocked(userId, amount, requireVerifiedEmail)
    );
  }

  private reserve(args: Record<string, unknown>) {
    const userId = String(args.p_user_id);
    const amount = roundToNumeric2(Number(args.p_amount));
    const key = String(args.p_idempotency_key);
    const monthlyGrant = Number(args.p_monthly_grant_amount ?? 100);
    const requireVerified = Boolean(args.p_require_verified_email ?? true);

    return this.withUserLock(userId, () => {
      const p = this.profiles.get(userId);
      if (!p) {
        return {
          ok: false,
          already_processed: false,
          error_code: "PROFILE_NOT_FOUND",
          reservation_id: null,
          free_spent: 0,
          purchased_spent: 0,
          free_balance: 0,
          purchased_balance: 0,
          shortfall: amount,
        };
      }

      const existing = Array.from(this.reservations.values()).find(
        (r) => r.idempotencyKey === key
      );
      if (existing) {
        return {
          ok: true,
          already_processed: true,
          error_code: null,
          reservation_id: existing.id,
          free_spent: existing.freeAmount,
          purchased_spent: existing.purchasedAmount,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
          shortfall: 0,
        };
      }

      if (
        !p.freeCreditsResetAt ||
        p.freeCreditsResetAt.getTime() <= this.now.getTime()
      ) {
        this.grantMonthlyLocked(userId, monthlyGrant, requireVerified);
      }

      const totalAvail = roundToNumeric2(p.freeCredits + p.purchasedCredits);
      if (totalAvail < amount) {
        return {
          ok: false,
          already_processed: false,
          error_code: "INSUFFICIENT_CREDITS",
          reservation_id: null,
          free_spent: 0,
          purchased_spent: 0,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
          shortfall: roundToNumeric2(amount - totalAvail),
        };
      }

      const freeTake = roundToNumeric2(Math.min(p.freeCredits, amount));
      const purchasedTake = roundToNumeric2(amount - freeTake);
      p.freeCredits = roundToNumeric2(p.freeCredits - freeTake);
      p.purchasedCredits = roundToNumeric2(p.purchasedCredits - purchasedTake);

      const resId = crypto.randomUUID();
      this.reservations.set(resId, {
        id: resId,
        idempotencyKey: key,
        userId,
        projectId: args.p_project_id ? String(args.p_project_id) : null,
        jobId: args.p_job_id ? String(args.p_job_id) : null,
        clipId: args.p_clip_id ? String(args.p_clip_id) : null,
        totalAmount: amount,
        freeAmount: freeTake,
        purchasedAmount: purchasedTake,
        freeConsumed: 0,
        purchasedConsumed: 0,
        freeRefunded: 0,
        purchasedRefunded: 0,
        status: "reserved",
      });

      if (freeTake > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId,
          type: "reserve",
          amount: -freeTake,
          bucket: "free",
          reservationId: resId,
          clipId: args.p_clip_id ? String(args.p_clip_id) : null,
          idempotencyKey: `${key}:reserve:free`,
          freeBalanceAfter: p.freeCredits,
          purchasedBalanceAfter: roundToNumeric2(p.purchasedCredits + purchasedTake),
          note: String(args.p_note ?? "Credits reserved"),
        });
      }
      if (purchasedTake > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId,
          type: "reserve",
          amount: -purchasedTake,
          bucket: "purchased",
          reservationId: resId,
          clipId: args.p_clip_id ? String(args.p_clip_id) : null,
          idempotencyKey: `${key}:reserve:purchased`,
          freeBalanceAfter: p.freeCredits,
          purchasedBalanceAfter: p.purchasedCredits,
          note: String(args.p_note ?? "Credits reserved"),
        });
      }

      this.assertInvariants(userId);
      return {
        ok: true,
        already_processed: false,
        error_code: null,
        reservation_id: resId,
        free_spent: freeTake,
        purchased_spent: purchasedTake,
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
        shortfall: 0,
      };
    });
  }

  private consume(args: Record<string, unknown>) {
    const resId = String(args.p_reservation_id);
    const key = String(args.p_idempotency_key);
    const clipId = args.p_clip_id ? String(args.p_clip_id) : null;
    const rawRes = this.reservations.get(resId);
    if (!rawRes) {
      return Promise.resolve({
        ok: false,
        already_processed: false,
        error_code: "RESERVATION_NOT_FOUND",
        free_consumed_delta: 0,
        purchased_consumed_delta: 0,
        remaining_reserved: 0,
        free_balance: 0,
        purchased_balance: 0,
      });
    }

    return this.withUserLock(rawRes.userId, () => {
      const p = this.profiles.get(rawRes.userId)!;
      const r = this.reservations.get(resId)!;
      const freeRem = roundToNumeric2(r.freeAmount - r.freeConsumed - r.freeRefunded);
      const purchRem = roundToNumeric2(
        r.purchasedAmount - r.purchasedConsumed - r.purchasedRefunded
      );
      const totalRem = roundToNumeric2(freeRem + purchRem);
      const effClipId = clipId ?? r.clipId;

      if (
        effClipId &&
        this.transactions.some(
          (t) =>
            t.reservationId === resId &&
            t.clipId === effClipId &&
            t.type === "refund"
        )
      ) {
        return {
          ok: false,
          already_processed: false,
          error_code: "CLIP_ALREADY_REFUNDED",
          free_consumed_delta: 0,
          purchased_consumed_delta: 0,
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }

      const prevTxs = this.transactions.filter(
        (t) =>
          t.reservationId === resId &&
          t.type === "consume" &&
          (t.idempotencyKey === `${key}:consume:free` ||
            t.idempotencyKey === `${key}:consume:purchased` ||
            (effClipId !== null && t.clipId === effClipId))
      );
      if (prevTxs.length > 0) {
        return {
          ok: true,
          already_processed: true,
          error_code: null,
          free_consumed_delta: roundToNumeric2(
            prevTxs
              .filter((t) => t.bucket === "free")
              .reduce((a, b) => a + Math.abs(b.amount), 0)
          ),
          purchased_consumed_delta: roundToNumeric2(
            prevTxs
              .filter((t) => t.bucket === "purchased")
              .reduce((a, b) => a + Math.abs(b.amount), 0)
          ),
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }

      const amount =
        args.p_amount !== null && args.p_amount !== undefined
          ? roundToNumeric2(Number(args.p_amount))
          : totalRem;

      if (amount <= 0) {
        return {
          ok: false,
          already_processed: false,
          error_code: "NOTHING_TO_CONSUME",
          free_consumed_delta: 0,
          purchased_consumed_delta: 0,
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }
      if (amount > totalRem) {
        return {
          ok: false,
          already_processed: false,
          error_code: "EXCEEDS_RESERVED_AMOUNT",
          free_consumed_delta: 0,
          purchased_consumed_delta: 0,
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }

      const freeTake = roundToNumeric2(Math.min(freeRem, amount));
      const purchTake = roundToNumeric2(amount - freeTake);
      r.freeConsumed = roundToNumeric2(r.freeConsumed + freeTake);
      r.purchasedConsumed = roundToNumeric2(r.purchasedConsumed + purchTake);
      const newRem = roundToNumeric2(totalRem - amount);
      r.status = newRem === 0 ? "consumed" : "partially_settled";

      if (freeTake > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId: r.userId,
          type: "consume",
          amount: -freeTake,
          bucket: "free",
          reservationId: resId,
          clipId: effClipId,
          idempotencyKey: `${key}:consume:free`,
          freeBalanceAfter: p.freeCredits,
          purchasedBalanceAfter: p.purchasedCredits,
          note: String(args.p_note ?? "Consumed"),
        });
      }
      if (purchTake > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId: r.userId,
          type: "consume",
          amount: -purchTake,
          bucket: "purchased",
          reservationId: resId,
          clipId: effClipId,
          idempotencyKey: `${key}:consume:purchased`,
          freeBalanceAfter: p.freeCredits,
          purchasedBalanceAfter: p.purchasedCredits,
          note: String(args.p_note ?? "Consumed"),
        });
      }

      this.assertInvariants(r.userId);
      return {
        ok: true,
        already_processed: false,
        error_code: null,
        free_consumed_delta: freeTake,
        purchased_consumed_delta: purchTake,
        remaining_reserved: newRem,
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
      };
    });
  }

  private refund(args: Record<string, unknown>) {
    const resId = String(args.p_reservation_id);
    const key = String(args.p_idempotency_key);
    const clipId = args.p_clip_id ? String(args.p_clip_id) : null;
    const rawRes = this.reservations.get(resId);
    if (!rawRes) {
      return Promise.resolve({
        ok: false,
        already_processed: false,
        error_code: "RESERVATION_NOT_FOUND",
        free_refunded_delta: 0,
        purchased_refunded_delta: 0,
        remaining_reserved: 0,
        free_balance: 0,
        purchased_balance: 0,
      });
    }

    return this.withUserLock(rawRes.userId, () => {
      const p = this.profiles.get(rawRes.userId)!;
      const r = this.reservations.get(resId)!;
      const freeRem = roundToNumeric2(r.freeAmount - r.freeConsumed - r.freeRefunded);
      const purchRem = roundToNumeric2(
        r.purchasedAmount - r.purchasedConsumed - r.purchasedRefunded
      );
      const totalRem = roundToNumeric2(freeRem + purchRem);
      const effClipId = clipId ?? r.clipId;

      if (
        effClipId &&
        this.transactions.some(
          (t) =>
            t.reservationId === resId &&
            t.clipId === effClipId &&
            t.type === "consume"
        )
      ) {
        return {
          ok: false,
          already_processed: false,
          error_code: "CLIP_ALREADY_CONSUMED",
          free_refunded_delta: 0,
          purchased_refunded_delta: 0,
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }

      const prevTxs = this.transactions.filter(
        (t) =>
          t.reservationId === resId &&
          t.type === "refund" &&
          (t.idempotencyKey === `${key}:refund:free` ||
            t.idempotencyKey === `${key}:refund:purchased` ||
            (effClipId !== null && t.clipId === effClipId))
      );
      if (prevTxs.length > 0) {
        return {
          ok: true,
          already_processed: true,
          error_code: null,
          free_refunded_delta: roundToNumeric2(
            prevTxs
              .filter((t) => t.bucket === "free")
              .reduce((a, b) => a + b.amount, 0)
          ),
          purchased_refunded_delta: roundToNumeric2(
            prevTxs
              .filter((t) => t.bucket === "purchased")
              .reduce((a, b) => a + b.amount, 0)
          ),
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }

      const amount =
        args.p_amount !== null && args.p_amount !== undefined
          ? roundToNumeric2(Number(args.p_amount))
          : totalRem;

      if (amount <= 0) {
        return {
          ok: false,
          already_processed: false,
          error_code: "NOTHING_TO_REFUND",
          free_refunded_delta: 0,
          purchased_refunded_delta: 0,
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }
      if (amount > totalRem) {
        return {
          ok: false,
          already_processed: false,
          error_code: "EXCEEDS_RESERVED_AMOUNT",
          free_refunded_delta: 0,
          purchased_refunded_delta: 0,
          remaining_reserved: totalRem,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }

      // Refund purchased first (LIFO of spend order), then free
      const purchReturn = roundToNumeric2(Math.min(purchRem, amount));
      const freeReturn = roundToNumeric2(amount - purchReturn);
      p.purchasedCredits = roundToNumeric2(p.purchasedCredits + purchReturn);
      p.freeCredits = roundToNumeric2(p.freeCredits + freeReturn);
      r.purchasedRefunded = roundToNumeric2(r.purchasedRefunded + purchReturn);
      r.freeRefunded = roundToNumeric2(r.freeRefunded + freeReturn);
      const newRem = roundToNumeric2(totalRem - amount);
      r.status =
        newRem === 0
          ? r.freeConsumed + r.purchasedConsumed > 0
            ? "consumed"
            : "refunded"
          : "partially_settled";

      if (purchReturn > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId: r.userId,
          type: "refund",
          amount: purchReturn,
          bucket: "purchased",
          reservationId: resId,
          clipId: effClipId,
          idempotencyKey: `${key}:refund:purchased`,
          freeBalanceAfter: roundToNumeric2(p.freeCredits - freeReturn),
          purchasedBalanceAfter: p.purchasedCredits,
          note: String(args.p_note ?? "Refunded"),
        });
      }
      if (freeReturn > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId: r.userId,
          type: "refund",
          amount: freeReturn,
          bucket: "free",
          reservationId: resId,
          clipId: effClipId,
          idempotencyKey: `${key}:refund:free`,
          freeBalanceAfter: p.freeCredits,
          purchasedBalanceAfter: p.purchasedCredits,
          note: String(args.p_note ?? "Refunded"),
        });
      }

      this.assertInvariants(r.userId);
      return {
        ok: true,
        already_processed: false,
        error_code: null,
        free_refunded_delta: freeReturn,
        purchased_refunded_delta: purchReturn,
        remaining_reserved: newRem,
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
      };
    });
  }

  private grantPurchased(
    userId: string,
    amount: number,
    key: string,
    note: string
  ) {
    return this.withUserLock(userId, () => {
      const p = this.profiles.get(userId)!;
      if (this.transactions.some((t) => t.idempotencyKey === key)) {
        return {
          ok: true,
          already_processed: true,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }
      p.purchasedCredits = roundToNumeric2(p.purchasedCredits + amount);
      this.transactions.push({
        id: crypto.randomUUID(),
        userId,
        type: "purchase",
        amount: roundToNumeric2(amount),
        bucket: "purchased",
        reservationId: null,
        clipId: null,
        idempotencyKey: key,
        freeBalanceAfter: p.freeCredits,
        purchasedBalanceAfter: p.purchasedCredits,
        note,
      });
      return {
        ok: true,
        already_processed: false,
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
      };
    });
  }

  private clawbackPurchased(
    userId: string,
    amount: number,
    key: string,
    note: string
  ) {
    return this.withUserLock(userId, () => {
      const p = this.profiles.get(userId)!;
      if (this.transactions.some((t) => t.idempotencyKey === key)) {
        return {
          ok: true,
          already_processed: true,
          amount_removed: 0,
          free_balance: p.freeCredits,
          purchased_balance: p.purchasedCredits,
        };
      }
      const removed = roundToNumeric2(Math.min(p.purchasedCredits, amount));
      p.purchasedCredits = roundToNumeric2(p.purchasedCredits - removed);
      if (removed > 0) {
        this.transactions.push({
          id: crypto.randomUUID(),
          userId,
          type: "adjustment",
          amount: -removed,
          bucket: "purchased",
          reservationId: null,
          clipId: null,
          idempotencyKey: key,
          freeBalanceAfter: p.freeCredits,
          purchasedBalanceAfter: p.purchasedCredits,
          note,
        });
      }
      this.assertInvariants(userId);
      return {
        ok: true,
        already_processed: false,
        amount_removed: removed,
        free_balance: p.freeCredits,
        purchased_balance: p.purchasedCredits,
      };
    });
  }
}

describe("grant_monthly_credits — verified email, no rollover, idempotency", () => {
  it("refuses free credits until email is verified, then grants once per cycle", async () => {
    const db = new InMemoryPostgresLedgerMock();
    const sb = db.asSupabaseClient();
    const userId = crypto.randomUUID();
    db.seedUser(userId, { emailVerified: false, purchasedCredits: 50 });

    const unverified = await ensureMonthlyFreeCredits(sb, userId);
    assert.equal(unverified.granted, false);
    assert.equal(unverified.reason, "email_not_verified");
    assert.equal(unverified.freeBalance, 0);
    assert.equal(unverified.purchasedBalance, 50);

    // Verify email -> grants 400 free credits without touching purchased credits
    db.profiles.get(userId)!.emailVerified = true;
    const firstGrant = await ensureMonthlyFreeCredits(sb, userId);
    assert.equal(firstGrant.granted, true);
    assert.equal(firstGrant.freeBalance, 400);
    assert.equal(firstGrant.purchasedBalance, 50);

    // Double call in same cycle -> idempotent no-op
    const secondGrant = await ensureMonthlyFreeCredits(sb, userId);
    assert.equal(secondGrant.granted, false);
    assert.equal(secondGrant.reason, "already_granted_this_cycle");
    assert.equal(secondGrant.freeBalance, 400);
  });

  it("resets free credits with NO rollover next month while preserving purchased credits", async () => {
    const db = new InMemoryPostgresLedgerMock();
    const sb = db.asSupabaseClient();
    const userId = crypto.randomUUID();
    db.seedUser(userId, { emailVerified: true, purchasedCredits: 250 });

    await ensureMonthlyFreeCredits(sb, userId);
    // Spend 40 free credits -> 360 left
    await reserveCredits(sb, {
      userId,
      amount: 40,
      idempotencyKey: "month1-spend",
    });
    assert.equal(db.profiles.get(userId)!.freeCredits, 360);

    // Advance clock 1 month + 1 minute -> 360 leftover expires (no rollover), resets to 400
    db.now = new Date("2027-01-02T12:01:00.000Z");
    const nextGrant = await ensureMonthlyFreeCredits(sb, userId);
    assert.equal(nextGrant.granted, true);
    assert.equal(nextGrant.freeBalance, 400);
    assert.equal(nextGrant.purchasedBalance, 250);

    const expiryRow = db.transactions.find(
      (t) => t.type === "adjustment" && t.amount === -360 && t.bucket === "free"
    );
    assert.ok(expiryRow, "Expected explicit -360 expiry ledger row for no-rollover");
  });
});

describe("reserve / consume / refund — double calls, concurrency, failed clips, partial results", () => {
  it("spends free credits first then purchased, and is idempotent on double reserve calls", async () => {
    const db = new InMemoryPostgresLedgerMock();
    const sb = db.asSupabaseClient();
    const userId = crypto.randomUUID();
    db.seedUser(userId, {
      emailVerified: true,
      freeCredits: 100,
      purchasedCredits: 150,
      freeCreditsResetAt: new Date("2027-01-02T12:00:00.000Z"),
    });

    const first = await reserveCredits(sb, {
      userId,
      amount: 135,
      idempotencyKey: "export:job-1",
    });
    assert.equal(first.ok, true);
    assert.equal(first.alreadyProcessed, false);
    assert.equal(first.freeSpent, 100);
    assert.equal(first.purchasedSpent, 35);
    assert.equal(first.freeBalance, 0);
    assert.equal(first.purchasedBalance, 115);

    // Exact same idempotencyKey called twice -> NO double deduction
    const dup = await reserveCredits(sb, {
      userId,
      amount: 135,
      idempotencyKey: "export:job-1",
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.alreadyProcessed, true);
    assert.equal(dup.reservationId, first.reservationId);
    assert.equal(dup.freeBalance, 0);
    assert.equal(dup.purchasedBalance, 115);
  });

  it("prevents negative balances under concurrent reserve races", async () => {
    const db = new InMemoryPostgresLedgerMock();
    const sb = db.asSupabaseClient();
    const userId = crypto.randomUUID();
    db.seedUser(userId, {
      emailVerified: true,
      freeCredits: 100,
      purchasedCredits: 0,
      freeCreditsResetAt: new Date("2027-01-02T12:00:00.000Z"),
    });

    // Fire 5 concurrent reservations of 60 cr each against a 100 cr balance
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        reserveCredits(sb, {
          userId,
          amount: 60,
          idempotencyKey: `race-job-${i}`,
        })
      )
    );

    const successes = results.filter((r) => r.ok);
    const failures = results.filter((r) => !r.ok);
    assert.equal(successes.length, 1, "Exactly 1 concurrent caller should succeed");
    assert.equal(failures.length, 4, "Remaining 4 callers must be rejected");
    assert.ok(failures.every((f) => f.errorCode === "INSUFFICIENT_CREDITS"));
    assert.equal(db.profiles.get(userId)!.freeCredits, 40);
    assert.equal(db.profiles.get(userId)!.purchasedCredits, 0);
  });

  it("handles partial export (14 of 20 found), per-clip consume, failed clip single refund, and double-call safety", async () => {
    const db = new InMemoryPostgresLedgerMock();
    const sb = db.asSupabaseClient();
    const userId = crypto.randomUUID();
    db.seedUser(userId, {
      emailVerified: true,
      freeCredits: 100,
      purchasedCredits: 150,
      freeCreditsResetAt: new Date("2027-01-02T12:00:00.000Z"),
    });

    // Step 6: Only 14 moments found out of 20 requested; user selects all 14 (40s Premium 1080p = 11 cr/clip -> 154 cr)
    const breakdown = calculatePrice(
      { duration: 40, style: "premium", resolution: "1080p", skipAnalysisFee: true },
      14,
      0
    );
    assert.equal(breakdown.clipsTotal, 154);

    const clipIds = Array.from({ length: 14 }, (_, i) => `clip-${i + 1}`);
    const allocations = allocateClipExportCredits(clipIds, breakdown.clipsTotal);
    assert.equal(
      roundToNumeric2(allocations.reduce((s, a) => s + a.credits, 0)),
      154
    );

    // Reserve 154 cr -> 100 free + 54 purchased (leaving 0 free, 96 purchased)
    const res = await reserveCredits(sb, {
      userId,
      amount: breakdown.clipsTotal,
      idempotencyKey: "export:partial-14",
    });
    assert.equal(res.ok, true);
    assert.equal(res.freeSpent, 100);
    assert.equal(res.purchasedSpent, 54);
    const reservationId = res.reservationId!;

    // 11 clips succeed -> consume; 3 clips fail -> refund
    for (let i = 0; i < 11; i++) {
      const c = await consumeCredits(sb, {
        reservationId,
        idempotencyKey: `clip_consume:${clipIds[i]}`,
        amount: allocations[i].credits,
        clipId: clipIds[i],
      });
      assert.equal(c.ok, true);
      assert.equal(c.alreadyProcessed, false);
    }

    // Double consume on clip-1 -> safe idempotent no-op
    const dupConsume = await consumeCredits(sb, {
      reservationId,
      idempotencyKey: `clip_consume:${clipIds[0]}`,
      amount: allocations[0].credits,
      clipId: clipIds[0],
    });
    assert.equal(dupConsume.ok, true);
    assert.equal(dupConsume.alreadyProcessed, true);

    // Trying to refund an already-consumed clip-1 -> REJECTED!
    const badRefund = await refundCredits(sb, {
      reservationId,
      idempotencyKey: `clip_refund:${clipIds[0]}`,
      amount: allocations[0].credits,
      clipId: clipIds[0],
    });
    assert.equal(badRefund.ok, false);
    assert.equal(badRefund.errorCode, "CLIP_ALREADY_CONSUMED");

    // 3 failed clips (clip-12, clip-13, clip-14) -> refunded 33 cr back into PURCHASED bucket!
    for (let i = 11; i < 14; i++) {
      const ref = await refundCredits(sb, {
        reservationId,
        idempotencyKey: `clip_refund:${clipIds[i]}`,
        amount: allocations[i].credits,
        clipId: clipIds[i],
      });
      assert.equal(ref.ok, true);
      assert.equal(ref.alreadyProcessed, false);
    }

    // Double refund on failed clip-12 -> safe idempotent no-op (refunded EXACTLY ONCE!)
    const dupRefund = await refundCredits(sb, {
      reservationId,
      idempotencyKey: `clip_refund:${clipIds[11]}`,
      amount: allocations[11].credits,
      clipId: clipIds[11],
    });
    assert.equal(dupRefund.ok, true);
    assert.equal(dupRefund.alreadyProcessed, true);

    // Trying to consume an already-refunded clip-12 -> REJECTED!
    const badConsume = await consumeCredits(sb, {
      reservationId,
      idempotencyKey: `clip_consume:${clipIds[11]}`,
      amount: allocations[11].credits,
      clipId: clipIds[11],
    });
    assert.equal(badConsume.ok, false);
    assert.equal(badConsume.errorCode, "CLIP_ALREADY_REFUNDED");

    // Final balances: 11 clips × 11 cr = 121 cr spent (100 free + 21 purchased) -> 0 free, 129 purchased!
    assert.equal(db.profiles.get(userId)!.freeCredits, 0);
    assert.equal(db.profiles.get(userId)!.purchasedCredits, 129);
    assert.equal(db.reservations.get(reservationId)!.status, "consumed");
  });

  it("clamps payment clawbacks so purchased_credits never goes negative", async () => {
    const db = new InMemoryPostgresLedgerMock();
    const sb = db.asSupabaseClient();
    const userId = crypto.randomUUID();
    db.seedUser(userId, { emailVerified: true, freeCredits: 100, purchasedCredits: 0 });

    await grantPurchasedCredits(sb, {
      userId,
      amount: 150,
      idempotencyKey: "paddle:evt_1",
    });
    assert.equal(db.profiles.get(userId)!.purchasedCredits, 150);

    // Clawback 500 when user only has 150 -> removes 150, clamps cleanly to 0
    const cb = await clawbackPurchasedCredits(sb, {
      userId,
      amount: 500,
      idempotencyKey: "paddle:refund_1",
    });
    assert.equal(cb.ok, true);
    assert.equal(cb.amountRemoved, 150);
    assert.equal(cb.purchasedBalance, 0);
    assert.equal(cb.freeBalance, 100);
  });
});

describe("workflow & abuse-protection pure helpers", () => {
  it("distributes repeating-decimal clip export totals to the exact cent", () => {
    for (const [count, total] of [
      [21, 142],
      [3, 100],
      [14, 156],
      [7, 50.5],
      [1, 7.5],
    ] as const) {
      const ids = Array.from({ length: count }, (_, i) => `c-${i}`);
      const allocs = allocateClipExportCredits(ids, total);
      const sum = roundToNumeric2(allocs.reduce((acc, a) => acc + a.credits, 0));
      assert.equal(sum, total, `sum mismatch for ${total}/${count}`);
      assert.ok(allocs.every((a) => a.credits > 0));
    }
  });

  it("enforces the 24-hour free re-render window and immutable start/end timestamps", () => {
    const exportedAt = "2026-12-02T10:00:00.000Z";
    const freeUntil = "2026-12-03T10:00:00.000Z";

    // Within 24h, same timestamps -> eligible
    const ok = evaluateFreeRerenderEligibility({
      exportedAt,
      freeRerenderUntil: freeUntil,
      currentStartTime: 34.0,
      currentEndTime: 72.0,
      requestedStartTime: 34.0,
      requestedEndTime: 72.0,
      now: new Date("2026-12-03T09:59:00.000Z"),
    });
    assert.equal(ok.eligible, true);

    // Changed start_time -> NOT eligible
    const startChanged = evaluateFreeRerenderEligibility({
      exportedAt,
      freeRerenderUntil: freeUntil,
      currentStartTime: 34.0,
      currentEndTime: 72.0,
      requestedStartTime: 35.0,
      requestedEndTime: 72.0,
      now: new Date("2026-12-02T12:00:00.000Z"),
    });
    assert.equal(startChanged.eligible, false);

    // Past 24h -> NOT eligible
    const expired = evaluateFreeRerenderEligibility({
      exportedAt,
      freeRerenderUntil: freeUntil,
      currentStartTime: 34.0,
      currentEndTime: 72.0,
      now: new Date("2026-12-03T10:00:01.000Z"),
    });
    assert.equal(expired.eligible, false);
  });

  it("caps preview rendering to MAX_PREVIEWS_PER_JOB", () => {
    const clips = Array.from({ length: 12 }, (_, i) => ({
      id: `c-${i}`,
      score: 95 - i,
    }));
    const assigned = assignPreviewStatuses(clips, 5);
    assert.equal(
      assigned.filter((c) => c.preview_status === "queued").length,
      5
    );
    assert.equal(
      assigned.filter((c) => c.preview_status === "skipped").length,
      7
    );
  });

  it("enforces sliding-window rate limits and max source duration", () => {
    const rl = new SlidingWindowRateLimiter();
    assert.equal(rl.check("user1", 2, 1000, 1000).allowed, true);
    assert.equal(rl.check("user1", 2, 1000, 1200).allowed, true);
    const blocked = rl.check("user1", 2, 1000, 1300);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);
    // Window slides past first hit
    assert.equal(rl.check("user1", 2, 1000, 2001).allowed, true);

    assert.equal(validateMaxSourceDuration(360 * 60).allowed, true);
    assert.equal(validateMaxSourceDuration(361 * 60).allowed, true);
    assert.equal(validateMaxSourceDuration(720 * 60).allowed, true);
  });
});
