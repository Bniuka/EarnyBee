"use client";

import { motion, useReducedMotion } from "framer-motion";

interface ScoreRingProps {
  score: number;
  size?: number;
}

export function ScoreRing({ score, size = 48 }: ScoreRingProps) {
  const reduced = useReducedMotion();
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 18;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  const stroke =
    clamped >= 90
      ? "#22D3EE"
      : clamped >= 80
        ? "#A78BFA"
        : clamped >= 70
          ? "#F59E0B"
          : "#EC4899";

  return (
    <div
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      title={`Virality score ${clamped}/100`}
      aria-label={`Virality score ${clamped} out of 100`}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 44 44"
        className="-rotate-90"
        style={{ filter: `drop-shadow(0 0 8px ${stroke}66)` }}
      >
        <circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.1)"
          strokeWidth="3.5"
        />
        <motion.circle
          cx="22"
          cy="22"
          r={radius}
          fill="none"
          stroke={stroke}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={{ strokeDashoffset: reduced ? offset : circumference }}
          whileInView={{ strokeDashoffset: offset }}
          viewport={{ once: true }}
          transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
        />
      </svg>
      <span className="absolute font-mono text-xs font-bold tabular-nums text-white">
        {clamped}
      </span>
    </div>
  );
}
