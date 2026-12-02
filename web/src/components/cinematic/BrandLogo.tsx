"use client";

import Image from "next/image";
import { cn } from "@/lib/utils";

interface BrandLogoProps {
  variant?: "full" | "mark" | "lockup";
  size?: "sm" | "md" | "lg";
  className?: string;
}

/**
 * Official EarnyBee brand lockup using the user's logo assets:
 *  - `full`: transparent EarnyBee wordmark + bee icon (`/brand/logo-full.png`)
 *  - `mark`: crisp white bee/B icon (`/brand/logo-mark.png`, screen-blended cleanly on dark)
 *  - `lockup`: bee mark + sharp typographic EarnyBee + Studio subtitle
 */
export function BrandLogo({
  variant = "full",
  size = "md",
  className,
}: BrandLogoProps) {
  if (variant === "mark") {
    const dim = size === "sm" ? 28 : size === "lg" ? 44 : 36;
    return (
      <span
        className={cn(
          "relative inline-flex items-center justify-center rounded-xl bg-gradient-to-br from-violet-600/30 via-pink-500/20 to-amber-500/25 p-1.5 ring-1 ring-white/15 shadow-[0_0_24px_rgba(124,58,237,0.35)]",
          className
        )}
      >
        <Image
          src="/brand/logo-mark.png"
          alt="EarnyBee"
          width={dim}
          height={dim}
          className="h-auto w-auto object-contain mix-blend-screen"
          priority
        />
      </span>
    );
  }

  if (variant === "lockup") {
    const dim = size === "sm" ? 26 : size === "lg" ? 38 : 32;
    return (
      <span className={cn("inline-flex items-center gap-2.5", className)}>
        <span className="relative inline-flex items-center justify-center rounded-xl bg-gradient-to-br from-violet-600/35 via-pink-500/20 to-amber-400/25 p-1.5 ring-1 ring-white/15 shadow-[0_0_20px_rgba(245,158,11,0.22)]">
          <Image
            src="/brand/logo-mark.png"
            alt="EarnyBee mark"
            width={dim}
            height={dim}
            className="object-contain mix-blend-screen"
            priority
          />
        </span>
        <span className="flex flex-col leading-none">
          <span className="font-display text-lg font-bold tracking-tight text-white">
            Earny<span className="text-amber-400">Bee</span>
          </span>
          <span className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-400">
            AI Clip Studio
          </span>
        </span>
      </span>
    );
  }

  const width = size === "sm" ? 118 : size === "lg" ? 186 : 148;
  const height = Math.round(width * 0.34);

  return (
    <span className={cn("relative inline-flex items-center group", className)}>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -inset-2 rounded-full bg-gradient-to-r from-violet-500/0 via-amber-400/15 to-cyan-400/0 opacity-0 blur-xl transition duration-500 group-hover:opacity-100"
      />
      <Image
        src="/brand/logo-full.png"
        alt="EarnyBee"
        width={width}
        height={height}
        className="relative h-auto object-contain drop-shadow-[0_0_16px_rgba(245,158,11,0.2)]"
        priority
      />
    </span>
  );
}
