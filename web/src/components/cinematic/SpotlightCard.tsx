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
 * Zero-rerender Glassmorphism card with cursor-tracked radial spotlight
 * and subtle 3D tilt updated directly via DOM refs + rAF (0 React state
 * updates during pointer movement = locked 60fps).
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
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const glowRef = React.useRef<HTMLDivElement | null>(null);
  const rafRef = React.useRef<number>(0);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const card = cardRef.current;
    const glow = glowRef.current;
    if (!card || !glow) return;

    const clientX = e.clientX;
    const clientY = e.clientY;
    if (rafRef.current) return;

    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      const rect = card.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;

      glow.style.opacity = "1";
      glow.style.background = `radial-gradient(340px circle at ${px}px ${py}px, ${spotlightColor}, transparent 68%)`;

      if (enableTilt && !reduced) {
        const rx = (py / rect.height - 0.5) * -5;
        const ry = (px / rect.width - 0.5) * 5;
        card.style.transition = "transform 100ms ease-out";
        card.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg)`;
      }
    });
  };

  const handleMouseLeave = () => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (glowRef.current) {
      glowRef.current.style.opacity = "0";
    }
    if (cardRef.current && enableTilt && !reduced) {
      cardRef.current.style.transition =
        "transform 360ms cubic-bezier(0.16, 1, 0.3, 1)";
      cardRef.current.style.transform =
        "perspective(900px) rotateX(0deg) rotateY(0deg)";
    }
  };

  return (
    <div
      ref={cardRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={cn(
        highlight ? "studio-card-highlight" : "studio-card",
        "group relative overflow-hidden rounded-2xl p-6 transition-colors duration-300 hover:border-white/20",
        className
      )}
      {...props}
    >
      <div
        ref={glowRef}
        aria-hidden="true"
        className="pointer-events-none absolute -inset-px rounded-2xl opacity-0 transition-opacity duration-300"
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}
