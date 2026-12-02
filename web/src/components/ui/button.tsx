"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none",
  {
    variants: {
      variant: {
        gradient:
          "btn-sheen bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] text-white shadow-[0_10px_30px_-8px_rgba(124,58,237,0.65)] hover:brightness-110 active:scale-[0.98]",
        violet:
          "btn-sheen bg-gradient-to-r from-[#7C3AED] to-[#6366F1] text-white shadow-[0_8px_24px_-8px_rgba(124,58,237,0.6)] hover:brightness-110 active:scale-[0.98]",
        amber:
          "btn-sheen bg-gradient-to-r from-[#F59E0B] to-[#F97316] text-zinc-950 font-bold shadow-[0_8px_24px_-8px_rgba(245,158,11,0.55)] hover:brightness-110 active:scale-[0.98]",
        glass:
          "border border-white/12 bg-white/[0.06] text-white backdrop-blur-md hover:border-white/25 hover:bg-white/[0.11] active:scale-[0.98]",
        outline:
          "border border-white/15 bg-transparent text-zinc-200 hover:border-violet-400/50 hover:bg-violet-500/10 hover:text-white",
        ghost: "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
      },
      size: {
        sm: "h-9 px-3.5 text-xs",
        md: "h-11 px-5 text-sm",
        lg: "h-12 px-7 text-sm",
        xl: "h-14 px-8 text-base",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "gradient",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
);
Button.displayName = "Button";

export { buttonVariants };
