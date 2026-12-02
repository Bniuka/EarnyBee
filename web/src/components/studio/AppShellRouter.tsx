"use client";

import { usePathname } from "next/navigation";
import { BuyCreditsModal } from "./BuyCreditsModal";
import { StudioShell } from "./StudioShell";

const STANDALONE_ROUTES = new Set(["/", "/auth"]);

/**
 * Renders full-bleed cinematic pages (Landing `/` and Auth `/auth`) without
 * the app sidebar, while wrapping all studio routes (`/dashboard`, `/new`,
 * `/projects/*`, `/pricing`, `/billing`) inside `StudioShell`.
 * Always mounts the global `BuyCreditsModal` so any page can open checkout.
 */
export function AppShellRouter({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isStandalone = STANDALONE_ROUTES.has(pathname);

  if (isStandalone) {
    return (
      <>
        {children}
        <BuyCreditsModal />
      </>
    );
  }

  return <StudioShell>{children}</StudioShell>;
}
