"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface MagneticButtonProps {
  children: React.ReactNode;
  className?: string;
  strength?: number;
}

/**
 * Lightweight passthrough wrapper so primary CTAs stay crisp, stationary,
 * and click immediately with zero mousemove layout reads or spring lag.
 */
export function MagneticButton({
  children,
  className,
}: MagneticButtonProps) {
  return <div className={cn("inline-flex", className)}>{children}</div>;
}
