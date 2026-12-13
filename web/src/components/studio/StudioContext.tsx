"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  CREDIT_PACKS,
  DEFAULT_PRICING_CONFIG,
  type CreditPack,
  type PricingConfig,
} from "@/lib/pricing";
import {
  DEFAULT_INSTAGRAM_SETTINGS,
  DEFAULT_TIKTOK_SETTINGS,
  type SocialAccountPublic,
  type SocialOAuthAvailability,
  type SocialPlatform,
  type SocialPostRecord,
} from "@/lib/social/types";
import {
  clearRememberMePreference,
  createBrowserSupabaseClient,
  shouldExpireUnrememberedSession,
} from "@/lib/supabase/client";

export interface StudioBalance {
  freeCredits: number;
  purchasedCredits: number;
  totalCredits: number;
  freeCreditsResetAt: string | null;
  emailVerified: boolean;
  canUnlock1080p: boolean;
}

export interface StudioTransaction {
  id: string;
  type:
    | "monthly_grant"
    | "purchase"
    | "reserve"
    | "consume"
    | "refund"
    | "adjustment";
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

interface BuyModalState {
  open: boolean;
  shortfall?: number;
  reason?: string;
  preselectedPackId?: CreditPack["id"];
}

interface StudioContextValue {
  balance: StudioBalance;
  pricingConfig: PricingConfig;
  creditPacks: readonly CreditPack[];
  transactions: StudioTransaction[];
  socialAccounts: Record<SocialPlatform, SocialAccountPublic>;
  socialAvailability: SocialOAuthAvailability;
  recentSocialPosts: SocialPostRecord[];
  socialLoading: boolean;
  refreshSocialAccounts: () => Promise<void>;
  loading: boolean;
  authenticated: boolean;
  isLowCredits: boolean;
  lowCreditThreshold: number;
  refreshBalance: () => Promise<void>;
  setBalanceDirect: (next: Partial<StudioBalance>) => void;
  buyModal: BuyModalState;
  openBuyCreditsModal: (opts?: Omit<BuyModalState, "open">) => void;
  closeBuyCreditsModal: () => void;
}

const DEFAULT_SOCIAL_ACCOUNTS: Record<SocialPlatform, SocialAccountPublic> = {
  instagram: {
    id: null,
    platform: "instagram",
    connected: false,
    enabled: false,
    authMode: "oauth",
    accountId: null,
    accountUsername: null,
    accountName: null,
    avatarUrl: null,
    tokenExpiresAt: null,
    settings: { ...DEFAULT_INSTAGRAM_SETTINGS },
    updatedAt: null,
  },
  tiktok: {
    id: null,
    platform: "tiktok",
    connected: false,
    enabled: false,
    authMode: "oauth",
    accountId: null,
    accountUsername: null,
    accountName: null,
    avatarUrl: null,
    tokenExpiresAt: null,
    settings: { ...DEFAULT_TIKTOK_SETTINGS },
    updatedAt: null,
  },
};

const DEFAULT_SOCIAL_AVAILABILITY: SocialOAuthAvailability = {
  instagramOAuthConfigured: false,
  tiktokOAuthConfigured: false,
  apifyConfigured: false,
  migrationReady: true,
};

const LOW_CREDIT_THRESHOLD = 25;

function getDefaultNextResetIso(): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
}

const FALLBACK_BALANCE: StudioBalance = {
  freeCredits: 100,
  purchasedCredits: 0,
  totalCredits: 100,
  freeCreditsResetAt: getDefaultNextResetIso(),
  emailVerified: true,
  canUnlock1080p: false,
};

const StudioContext = createContext<StudioContextValue | null>(null);

export function StudioProvider({ children }: { children: React.ReactNode }) {
  const [balance, setBalance] = useState<StudioBalance>(FALLBACK_BALANCE);
  const [pricingConfig, setPricingConfig] = useState<PricingConfig>(
    DEFAULT_PRICING_CONFIG
  );
  const [creditPacks, setCreditPacks] =
    useState<readonly CreditPack[]>(CREDIT_PACKS);
  const [transactions, setTransactions] = useState<StudioTransaction[]>([]);
  const [socialAccounts, setSocialAccounts] = useState<
    Record<SocialPlatform, SocialAccountPublic>
  >(DEFAULT_SOCIAL_ACCOUNTS);
  const [socialAvailability, setSocialAvailability] =
    useState<SocialOAuthAvailability>(DEFAULT_SOCIAL_AVAILABILITY);
  const [recentSocialPosts, setRecentSocialPosts] = useState<
    SocialPostRecord[]
  >([]);
  const [socialLoading, setSocialLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [buyModal, setBuyModal] = useState<BuyModalState>({ open: false });

  const refreshSocialAccounts = useCallback(async () => {
    setSocialLoading(true);
    try {
      const res = await fetch("/api/social/accounts", { cache: "no-store" });
      if (res.status === 401) {
        setSocialAccounts(DEFAULT_SOCIAL_ACCOUNTS);
        setRecentSocialPosts([]);
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (data.accounts) setSocialAccounts(data.accounts);
      if (data.availability) setSocialAvailability(data.availability);
      if (Array.isArray(data.recentPosts)) {
        setRecentSocialPosts(data.recentPosts);
      }
    } catch {
      // Keep previous/default state safely when offline
    } finally {
      setSocialLoading(false);
    }
  }, []);

  const refreshBalance = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/credits/balance?limit=100", {
        cache: "no-store",
      });
      if (res.status === 401) {
        setAuthenticated(false);
        setSocialAccounts(DEFAULT_SOCIAL_ACCOUNTS);
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      setAuthenticated(true);
      if (data.balance) setBalance(data.balance);
      if (data.pricingConfig) setPricingConfig(data.pricingConfig);
      if (Array.isArray(data.creditPacks) && data.creditPacks.length > 0) {
        setCreditPacks(data.creditPacks);
      }
      if (Array.isArray(data.transactions)) {
        setTransactions(data.transactions);
      }
      void refreshSocialAccounts();
    } catch {
      // Keep fallback state cleanly when offline/unauthenticated
    } finally {
      setLoading(false);
    }
  }, [refreshSocialAccounts]);

  useEffect(() => {
    let active = true;
    const sb = createBrowserSupabaseClient();

    const init = async () => {
      if (sb && shouldExpireUnrememberedSession()) {
        await sb.auth.signOut();
        clearRememberMePreference();
        if (active) {
          setAuthenticated(false);
          setLoading(false);
        }
        return;
      }
      if (active) {
        await refreshBalance();
      }
    };

    void init();

    if (!sb) {
      return () => {
        active = false;
      };
    }

    const {
      data: { subscription },
    } = sb.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === "SIGNED_OUT" || !session) {
        setAuthenticated(false);
      } else if (
        event === "SIGNED_IN" ||
        event === "TOKEN_REFRESHED" ||
        event === "USER_UPDATED"
      ) {
        setAuthenticated(true);
        void refreshBalance();
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [refreshBalance]);

  const setBalanceDirect = useCallback((next: Partial<StudioBalance>) => {
    setBalance((prev) => {
      const merged = { ...prev, ...next };
      const freeCredits = Number(merged.freeCredits ?? 0);
      const purchasedCredits = Number(merged.purchasedCredits ?? 0);
      return {
        ...merged,
        freeCredits,
        purchasedCredits,
        totalCredits: Number((freeCredits + purchasedCredits).toFixed(2)),
        canUnlock1080p: purchasedCredits > 0,
      };
    });
  }, []);

  const openBuyCreditsModal = useCallback(
    (opts?: Omit<BuyModalState, "open">) => {
      setBuyModal({ open: true, ...opts });
    },
    []
  );

  const closeBuyCreditsModal = useCallback(() => {
    setBuyModal((prev) => ({ ...prev, open: false }));
  }, []);

  const value = useMemo<StudioContextValue>(
    () => ({
      balance,
      pricingConfig,
      creditPacks,
      transactions,
      socialAccounts,
      socialAvailability,
      recentSocialPosts,
      socialLoading,
      refreshSocialAccounts,
      loading,
      authenticated,
      isLowCredits: balance.totalCredits <= LOW_CREDIT_THRESHOLD,
      lowCreditThreshold: LOW_CREDIT_THRESHOLD,
      refreshBalance,
      setBalanceDirect,
      buyModal,
      openBuyCreditsModal,
      closeBuyCreditsModal,
    }),
    [
      balance,
      pricingConfig,
      creditPacks,
      transactions,
      socialAccounts,
      socialAvailability,
      recentSocialPosts,
      socialLoading,
      refreshSocialAccounts,
      loading,
      authenticated,
      refreshBalance,
      setBalanceDirect,
      buyModal,
      openBuyCreditsModal,
      closeBuyCreditsModal,
    ]
  );

  return (
    <StudioContext.Provider value={value}>{children}</StudioContext.Provider>
  );
}

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) {
    throw new Error("useStudio must be used inside StudioProvider.");
  }
  return ctx;
}

export function formatCredits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1).replace(/\.0$/, "");
}

export function formatResetDate(iso: string | null): string {
  if (!iso) return "Monthly on verify";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Next month";
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}
