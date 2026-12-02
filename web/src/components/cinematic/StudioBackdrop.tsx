"use client";

import dynamic from "next/dynamic";

const AmbientParticles = dynamic(
  () => import("./AmbientParticles").then((m) => m.AmbientParticles),
  { ssr: false }
);

interface StudioBackdropProps {
  showParticles?: boolean;
}

/**
 * Signature EarnyBee film-studio atmosphere:
 *  - Near-black #05060A canvas
 *  - Faint 48px NLE studio grid
 *  - 3 large blurred neon orbs (violet, magenta, cyan) that slowly drift
 *  - Subtle film grain texture + optional lazy-loaded hero particle field
 */
export function StudioBackdrop({ showParticles = false }: StudioBackdropProps) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#05060A]"
    >
      {/* Faint precision NLE grid */}
      <div className="studio-grid absolute inset-0 opacity-90" />

      {/* Drifting neon studio light orbs */}
      <div className="animate-orb-a absolute -top-40 -left-32 h-[540px] w-[540px] rounded-full bg-[#7C3AED]/22 blur-[140px]" />
      <div className="animate-orb-b absolute top-16 -right-40 h-[480px] w-[480px] rounded-full bg-[#EC4899]/16 blur-[140px]" />
      <div className="animate-orb-c absolute bottom-[-180px] left-1/3 h-[520px] w-[520px] rounded-full bg-[#22D3EE]/12 blur-[150px]" />

      {/* Subtle warm golden lens-flare leak matching EarnyBee amber */}
      <div className="absolute top-[22%] left-1/2 h-[220px] w-[640px] -translate-x-1/2 rounded-full bg-[#F59E0B]/[0.06] blur-[120px]" />

      {showParticles && <AmbientParticles />}

      {/* Subtle film grain overlay */}
      <div className="studio-film-grain absolute inset-0" />
    </div>
  );
}
