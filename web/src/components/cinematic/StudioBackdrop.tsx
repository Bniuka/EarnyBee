"use client";

interface StudioBackdropProps {
  showParticles?: boolean;
}

/**
 * GPU-optimized EarnyBee film-studio atmosphere:
 * Uses static radial-gradient studio light orbs + faint 48px NLE grid
 * with zero per-frame repaints or canvas loops for locked 60fps scrolling.
 */
export function StudioBackdrop({ showParticles: _showParticles = false }: StudioBackdropProps) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#05060A]"
    >
      {/* Faint precision NLE grid */}
      <div className="studio-grid absolute inset-0 opacity-90" />

      {/* Zero-blur-cost static radial gradient studio light orbs */}
      <div
        className="absolute -top-48 -left-40 h-[760px] w-[760px] rounded-full"
        style={{
          background:
            "radial-gradient(circle, rgba(124,58,237,0.22) 0%, rgba(124,58,237,0.06) 42%, transparent 70%)",
        }}
      />
      <div
        className="absolute -top-12 -right-44 h-[700px] w-[700px] rounded-full"
        style={{
          background:
            "radial-gradient(circle, rgba(236,72,153,0.17) 0%, rgba(236,72,153,0.05) 42%, transparent 70%)",
        }}
      />
      <div
        className="absolute -bottom-56 left-1/3 h-[740px] w-[740px] rounded-full"
        style={{
          background:
            "radial-gradient(circle, rgba(34,211,238,0.13) 0%, rgba(34,211,238,0.04) 44%, transparent 70%)",
        }}
      />

      {/* Subtle warm golden lens-flare leak matching EarnyBee amber */}
      <div
        className="absolute top-[16%] left-1/2 h-[380px] w-[820px] -translate-x-1/2 rounded-full"
        style={{
          background:
            "radial-gradient(ellipse, rgba(245,158,11,0.08) 0%, transparent 68%)",
        }}
      />
    </div>
  );
}
