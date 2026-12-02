import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_PRICING_CONFIG,
  buildPricingConfigFromRules,
  getEnvPricingDefaults,
  type PricingConfig,
  type PricingRuleRow,
} from "./config";

const CACHE_TTL_MS = 30_000;

let cachedConfig: { config: PricingConfig; loadedAt: number } | null = null;

export function clearPricingConfigCache(): void {
  cachedConfig = null;
}

/**
 * Loads active pricing rules from Postgres `public.pricing_rules` and builds
 * a typed `PricingConfig`. Falls back cleanly to `DEFAULT_PRICING_CONFIG` + env
 * defaults if the table is empty or unreachable.
 */
export async function loadPricingConfig(
  supabase: SupabaseClient,
  options: { bypassCache?: boolean } = {}
): Promise<PricingConfig> {
  const now = Date.now();
  if (
    !options.bypassCache &&
    cachedConfig &&
    now - cachedConfig.loadedAt < CACHE_TTL_MS
  ) {
    return cachedConfig.config;
  }

  const envDefaults = getEnvPricingDefaults();

  const { data, error } = await supabase
    .from("pricing_rules")
    .select(
      "rule_key, category, label, description, numeric_value, unit, metadata, is_active"
    )
    .eq("is_active", true);

  if (error || !data || data.length === 0) {
    return buildPricingConfigFromRules([], {
      envDefaults: {
        analysisFreeMinutes: envDefaults.analysisFreeMinutes,
        analysisCreditsPer10Min: envDefaults.analysisCreditsPer10Min,
      },
    });
  }

  const config = buildPricingConfigFromRules(data as PricingRuleRow[], {
    envDefaults: {
      analysisFreeMinutes: envDefaults.analysisFreeMinutes,
      analysisCreditsPer10Min: envDefaults.analysisCreditsPer10Min,
    },
  });

  cachedConfig = { config, loadedAt: now };
  return config;
}

export { DEFAULT_PRICING_CONFIG };
