import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide transition",
  {
    variants: {
      variant: {
        glass: "border-white/15 bg-white/[0.06] text-zinc-200",
        violet: "border-violet-400/40 bg-violet-500/15 text-violet-200",
        magenta: "border-pink-400/40 bg-pink-500/15 text-pink-200",
        cyan: "border-cyan-400/40 bg-cyan-500/15 text-cyan-200",
        amber: "border-amber-400/40 bg-amber-500/15 text-amber-200",
        emerald: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
        rose: "border-rose-400/40 bg-rose-500/15 text-rose-200",
      },
    },
    defaultVariants: {
      variant: "glass",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
