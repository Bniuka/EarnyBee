"use client";

import * as React from "react";
import { useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

interface SpotlightCardProps extends React.HTMLAttributes<HTMLDivElement> {
  spotlightColor?: string;
  highlight?: boolean;
  enableTilt?: boolean;
}

/**
 * Glassmorphism card with cursor-tracking neon radial spotlight and subtle
 * GPU-accelerated 3D tilt-on-hover (disabled on reduced-motion / touch).
 */
export function SpotlightCard({
  children,
  className,
  spotlightColor = "rgba(124, 58, 237, 0.22)",
  highlight = false,
  enableTilt = true,
  ...props
}: SpotlightCardProps) {
  const reduced = useReducedMotion();
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = React.useState({ x: 50, y: 50, active: false });
  const [tilt, setTilt] = React.useState({ rx: 0, ry: 0 });

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    setCoords({ x: px, y: py, active: true });

    if (enableTilt && !reduced) {
      const rx = ((py / rect.height) - 0.5) * -6;
      const ry = ((px / rect.width) - 0.5) * 6;
      setTilt({ rx, ry });
    }
  };

  const handleMouseLeave = () => {
    setCoords((c) => ({ ...c, active: false }));
    setTilt({ rx: 0, ry: 0 });
  };

  return (
    <div
      ref={ref}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      style={
        enableTilt && !reduced
          ? {
              transform: `perspective(900px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
              transition: coords.active
                ? "transform 100ms ease-out"
                : "transform 400ms cubic-bezier(0.16, 1, 0.3, 1)",
            }
          : undefined
      }
      className={cn(
        highlight ? "studio-card-highlight" : "studio-card",
        "group relative overflow-hidden rounded-2xl p-6 transition-colors duration-300 hover:border-white/20",
        className
      )}
      {...props}
    >
      {/* Cursor spotlight glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-px rounded-2xl transition-opacity duration-300"
        style={{
          opacity: coords.active ? 1 : 0,
          background: `radial-gradient(360px circle at ${coords.x}px ${coords.y}px, ${spotlightColor}, transparent 68%)`,
        }}
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}
