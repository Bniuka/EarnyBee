"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

let browserClient: SupabaseClient | null = null;

const REMEMBER_ME_KEY = "earnybee_remember_me";
const SESSION_ACTIVE_KEY = "earnybee_session_active";

/**
 * Record whether the user opted into staying signed in across browser restarts.
 * When `false`, a sessionStorage marker keeps the session alive only for the
 * current browser session; on a fresh browser session, StudioProvider signs out.
 */
export function setRememberMePreference(remember: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(REMEMBER_ME_KEY, remember ? "true" : "false");
    window.sessionStorage.setItem(SESSION_ACTIVE_KEY, "1");
  } catch {
    // Ignore storage errors in private browsing modes
  }
}

export function clearRememberMePreference(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(REMEMBER_ME_KEY);
    window.sessionStorage.removeItem(SESSION_ACTIVE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function shouldExpireUnrememberedSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem(REMEMBER_ME_KEY) === "false" &&
      window.sessionStorage.getItem(SESSION_ACTIVE_KEY) !== "1"
    );
  } catch {
    return false;
  }
}

/**
 * Singleton browser Supabase client for client-side Auth (Google OAuth / Email)
 * and Supabase Realtime subscriptions on `public.jobs` and `public.clips`.
 */
export function createBrowserSupabaseClient(): SupabaseClient | null {
  if (typeof window === "undefined") return null;
  if (browserClient) return browserClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;

  browserClient = createBrowserClient(url, anonKey);
  return browserClient;
}
