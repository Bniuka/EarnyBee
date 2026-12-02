"use client";

import * as React from "react";
import { motion } from "framer-motion";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface StudioCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  required?: boolean;
  className?: string;
}

export function StudioCheckbox({
  checked,
  onChange,
  label,
  required,
  className,
}: StudioCheckboxProps) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-sm transition select-none",
        checked
          ? "border-violet-400/50 bg-violet-500/12 text-white"
          : "border-white/10 bg-white/[0.025] text-zinc-300 hover:border-white/20",
        className
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        required={required}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition",
          checked
            ? "border-violet-400 bg-gradient-to-br from-violet-500 to-pink-500 text-white shadow-[0_0_16px_rgba(124,58,237,0.7)]"
            : "border-white/25 bg-black/50"
        )}
      >
        {checked && (
          <motion.span
            initial={{ scale: 0, rotate: -25 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ type: "spring", stiffness: 520, damping: 24 }}
          >
            <Check className="h-3.5 w-3.5 stroke-[3]" />
          </motion.span>
        )}
      </span>
      <span className="leading-snug">{label}</span>
    </label>
  );
}
