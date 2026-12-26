"use client";

import { usePathname } from "next/navigation";
import { AffiliateRefTracker } from "./AffiliateRefTracker";
import { BuyCreditsModal } from "./BuyCreditsModal";
import { FriendPrankOverlay } from "./FriendPrankOverlay";
import { StudioShell } from "./StudioShell";

const STANDALONE_ROUTES = new Set([
  "/",
  "/auth",
  "/verify-email",
  "/forgot-password",
  "/terms",
  "/privacy",
  "/refund-policy",
]);

/**
 * Renders full-bleed cinematic pages (Landing `/` and Auth `/auth`) without
 * the app sidebar, while wrapping all studio routes (`/dashboard`, `/new`,
 * `/projects/*`, `/pricing`, `/billing`, `/affiliate`) inside `StudioShell`.
 * Always mounts the global `BuyCreditsModal` and `AffiliateRefTracker`.
 */
export function AppShellRouter({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isStandalone = STANDALONE_ROUTES.has(pathname);

  if (isStandalone) {
    return (
      <>
        <AffiliateRefTracker />
        {children}
        <BuyCreditsModal />
        <FriendPrankOverlay />
      </>
    );
  }

  return (
    <>
      <AffiliateRefTracker />
      <StudioShell>{children}</StudioShell>
      <FriendPrankOverlay />
    </>
  );
}
