"use client";

import { useEffect, useRef } from "react";
import { useStudio } from "./StudioContext";

/**
 * Global lightweight referral listener mounted in `AppShellRouter`:
 *  1. Whenever a visitor arrives with `?ref=CR_...` or `?ref=CASH_...`, records
 *     the click in `/api/affiliate/track` and stores the 60-day `eb_ref` cookie.
 *  2. Whenever a signed-in session starts (including Google OAuth signups),
 *     calls `/api/affiliate/attribute` once to lock new-account referral attribution.
 */
export function AffiliateRefTracker() {
  const { authenticated } = useStudio();
  const trackedCodesRef = useRef<Set<string>>(new Set());
  const attributedOnceRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const ref = params.get("ref")?.trim();
    if (!ref || ref.length < 4 || ref.length > 40) return;

    const upper = ref.toUpperCase();
    if (trackedCodesRef.current.has(upper)) return;
    trackedCodesRef.current.add(upper);

    void fetch("/api/affiliate/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: upper,
        landingPath: window.location.pathname,
      }),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!authenticated || attributedOnceRef.current) return;
    attributedOnceRef.current = true;
    void fetch("/api/affiliate/attribute", {
      method: "POST",
    }).catch(() => {});
  }, [authenticated]);

  return null;
}
