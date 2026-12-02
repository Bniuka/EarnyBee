import * as React from "react";
import { cn } from "@/lib/utils";

export interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  highlight?: boolean;
  gradientBorder?: boolean;
}

export const GlassCard = React.forwardRef<HTMLDivElement, GlassCardProps>(
  ({ className, highlight = false, gradientBorder = false, children, ...props }, ref) => {
    if (gradientBorder) {
      return (
        <div className="gradient-border-box">
          <div
            ref={ref}
            className={cn(
              "rounded-[calc(1.125rem-1.5px)] bg-[#0b0d16]/95 p-6 backdrop-blur-xl",
              className
            )}
            {...props}
          >
            {children}
          </div>
        </div>
      );
    }

    return (
      <div
        ref={ref}
        className={cn(
          highlight ? "studio-card-highlight" : "studio-card",
          "rounded-2xl p-6",
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);
GlassCard.displayName = "GlassCard";
