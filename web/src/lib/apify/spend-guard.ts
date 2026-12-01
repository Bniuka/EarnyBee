import { ApifyBudgetExceededError } from "./errors";

export interface ApifySpendStatus {
  currentUsageUsd: number;
  monthlyBudgetUsd: number;
  maxRunChargeUsd: number;
  remainingUsd: number;
}

const DEFAULT_MONTHLY_BUDGET_USD = 4.5;
const DEFAULT_MAX_RUN_CHARGE_USD = 0.05;

export function getApifyBudgetConfig(): {
  monthlyBudgetUsd: number;
  maxRunChargeUsd: number;
} {
  const rawBudget = process.env.APIFY_MONTHLY_BUDGET_USD;
  const parsedBudget = rawBudget ? Number.parseFloat(rawBudget) : NaN;
  const monthlyBudgetUsd =
    Number.isFinite(parsedBudget) && parsedBudget > 0
      ? parsedBudget
      : DEFAULT_MONTHLY_BUDGET_USD;

  const rawMaxRun = process.env.APIFY_MAX_RUN_CHARGE_USD;
  const parsedMaxRun = rawMaxRun ? Number.parseFloat(rawMaxRun) : NaN;
  const maxRunChargeUsd =
    Number.isFinite(parsedMaxRun) && parsedMaxRun > 0
      ? parsedMaxRun
      : DEFAULT_MAX_RUN_CHARGE_USD;

  return { monthlyBudgetUsd, maxRunChargeUsd };
}

/**
 * Checks Apify's live monthly usage against APIFY_MONTHLY_BUDGET_USD.
 * Throws ApifyBudgetExceededError if the monthly spend limit has been reached
 * or if there is not enough remaining budget for another run.
 */
export async function assertWithinApifyBudget(
  token: string
): Promise<ApifySpendStatus> {
  const { monthlyBudgetUsd, maxRunChargeUsd } = getApifyBudgetConfig();

  const res = await fetch("https://api.apify.com/v2/users/me/limits", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Failed to verify Apify spend guard (HTTP ${res.status}): ${body.slice(0, 200)}`
    );
  }

  const json = (await res.json()) as {
    data?: {
      current?: {
        monthlyUsageUsd?: number;
      };
    };
  };

  const currentUsageUsd = Number(json?.data?.current?.monthlyUsageUsd ?? 0);
  const remainingUsd = Math.max(0, monthlyBudgetUsd - currentUsageUsd);

  if (currentUsageUsd >= monthlyBudgetUsd || remainingUsd < 0.005) {
    throw new ApifyBudgetExceededError(currentUsageUsd, monthlyBudgetUsd);
  }

  // Cap the per-run charge to never exceed remaining monthly budget
  const effectiveMaxRunCharge = Number(
    Math.min(maxRunChargeUsd, remainingUsd).toFixed(4)
  );

  return {
    currentUsageUsd,
    monthlyBudgetUsd,
    maxRunChargeUsd: effectiveMaxRunCharge,
    remainingUsd,
  };
}
