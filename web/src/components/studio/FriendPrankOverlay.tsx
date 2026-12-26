"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

/**
 * Toggle this to `false` anytime to instantly disable the friend prank globally.
 * Add or remove emails in `PRANK_TARGET_EMAILS` (all lowercase).
 */
export const FRIEND_PRANK_ENABLED = false;

export const PRANK_TARGET_EMAILS = new Set<string>([
  "sammusayuru2009dinsitha2009@gmail.com",
]);

export function isPrankEmail(email: string | null | undefined): boolean {
  if (!FRIEND_PRANK_ENABLED || !email) return false;
  return PRANK_TARGET_EMAILS.has(email.trim().toLowerCase());
}

/**
 * Lightweight hook so any UI component (e.g. sidebar brand badge) can react
 * immediately when a targeted friend account is signed in.
 */
export function useIsFriendPrankUser(): boolean {
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!FRIEND_PRANK_ENABLED) return;
    let mounted = true;
    const sb = createBrowserSupabaseClient();
    if (!sb) return;

    const checkUser = async () => {
      try {
        const { data } = await sb.auth.getUser();
        if (mounted) {
          setActive(isPrankEmail(data.user?.email));
        }
      } catch {
        // ignore
      }
    };

    void checkUser();

    const {
      data: { subscription },
    } = sb.auth.onAuthStateChange((_event, session) => {
      if (mounted) {
        setActive(isPrankEmail(session?.user?.email));
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  return active;
}

interface RainDrop {
  id: number;
  leftPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  swayPx: number;
  opacity: number;
  spinDir: 1 | -1;
}

interface TrailParticle {
  id: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  size: number;
  rot: number;
}

const FLUSH_SESSION_KEY = "earnybee_poop_flushed_v1";

/**
 * Self-contained visual prank overlay strictly scoped to `PRANK_TARGET_EMAILS`.
 * All 5 effects:
 *  1. Endless 💩 rainstorm + peeking corner stickers (pointer-events: none)
 *  2. 💩 mouse cursor trail + click burst particles
 *  3. Fake "VIP Poop Mode Unlocked" achievement toast
 *  4. Troll "Flush Screen 🚽" button (1st click = mega 💩 explosion, 2nd click = actually flushes)
 *  5. Sneaky tab title & sidebar brand swap ("EarnyPoop VIP")
 */
export function FriendPrankOverlay() {
  const isTarget = useIsFriendPrankUser();
  const [flushed, setFlushed] = useState(false);
  const [flushAttempts, setFlushAttempts] = useState(0);
  const [showToast, setShowToast] = useState(false);
  const [toastTitle, setToastTitle] = useState("💩 VIP Poop Mode Unlocked!");
  const [toastBody, setToastBody] = useState(
    "Congrats! Your account was hand-picked for EarnyPoop Ultra™."
  );
  const [shaking, setShaking] = useState(false);
  const [particles, setParticles] = useState<TrailParticle[]>([]);

  const nextIdRef = useRef(1);
  const lastMoveRef = useRef(0);
  const originalTitleRef = useRef<string | null>(null);

  // Restore session flush state if they already double-flushed
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.sessionStorage.getItem(FLUSH_SESSION_KEY) === "1") {
      setFlushed(true);
    }
  }, []);

  // Deterministic falling raindrop array (no hydration mismatch, zero re-allocs)
  const raindrops = useMemo<RainDrop[]>(() => {
    return Array.from({ length: 28 }, (_, i) => ({
      id: i,
      leftPct: (i * 37 + 7) % 98,
      sizePx: 20 + ((i * 13) % 24),
      durationSec: 5.5 + ((i * 17) % 70) / 10,
      delaySec: -((i * 11) % 90) / 10,
      swayPx: 18 + ((i * 19) % 36),
      opacity: 0.55 + ((i * 7) % 40) / 100,
      spinDir: i % 2 === 0 ? 1 : -1,
    }));
  }, []);

  const isRunning = isTarget && !flushed;

  // Effect #5: Sneaky document.title swap while active
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isRunning) {
      if (originalTitleRef.current === null) {
        originalTitleRef.current = document.title;
      }
      document.title = "💩 EarnyPoop — Certified Poop Studio";
      return () => {
        if (originalTitleRef.current) {
          document.title = originalTitleRef.current;
        }
      };
    } else if (originalTitleRef.current) {
      document.title = originalTitleRef.current;
    }
  }, [isRunning]);

  // Effect #3: Achievement toast 1.5s after entering
  useEffect(() => {
    if (!isRunning) {
      setShowToast(false);
      return;
    }
    const showTimer = window.setTimeout(() => {
      setShowToast(true);
    }, 1500);
    const hideTimer = window.setTimeout(() => {
      setShowToast(false);
    }, 10000);
    return () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
    };
  }, [isRunning]);

  const spawnParticles = useCallback(
    (x: number, y: number, count: number, spread = 90, minSize = 18, maxSize = 30) => {
      const created: TrailParticle[] = [];
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = (0.35 + Math.random() * 0.65) * spread;
        created.push({
          id: nextIdRef.current++,
          x,
          y,
          dx: Math.cos(angle) * dist,
          dy: Math.sin(angle) * dist - 25,
          size: minSize + Math.random() * (maxSize - minSize),
          rot: (Math.random() - 0.5) * 360,
        });
      }
      setParticles((prev) => [...prev.slice(-65), ...created]);
      const createdIds = new Set(created.map((p) => p.id));
      window.setTimeout(() => {
        setParticles((prev) => prev.filter((p) => !createdIds.has(p.id)));
      }, 950);
    },
    []
  );

  // Effect #2: Mouse trail + click burst particles
  useEffect(() => {
    if (!isRunning) return;

    const handleMouseMove = (e: MouseEvent) => {
      const now = performance.now();
      if (now - lastMoveRef.current < 85) return;
      lastMoveRef.current = now;
      spawnParticles(e.clientX, e.clientY, 1, 34, 15, 22);
    };

    const handleClick = (e: MouseEvent) => {
      spawnParticles(e.clientX, e.clientY, 6, 110, 20, 32);
    };

    window.addEventListener("mousemove", handleMouseMove, { passive: true });
    window.addEventListener("click", handleClick, { passive: true });
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("click", handleClick);
    };
  }, [isRunning, spawnParticles]);

  // Effect #4: Troll Flush Button (1st click = mega explosion, 2nd click = flush!)
  const handleFlushClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (flushAttempts === 0) {
      setFlushAttempts(1);
      setShaking(true);
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      spawnParticles(cx, cy, 42, Math.min(window.innerWidth, 560) * 0.55, 28, 56);
      setToastTitle("💀 LOL NICE TRY! CLOGGED TOILET!");
      setToastBody(
        "Flush failed — deployed 42 emergency 💩 instead. Click again to actually flush!"
      );
      setShowToast(true);
      window.setTimeout(() => setShaking(false), 650);
      window.setTimeout(() => setShowToast(false), 6500);
    } else {
      setFlushed(true);
      setShowToast(false);
      setParticles([]);
      try {
        window.sessionStorage.setItem(FLUSH_SESSION_KEY, "1");
      } catch {
        // ignore storage errors
      }
    }
  };

  const handleReEnable = () => {
    setFlushed(false);
    setFlushAttempts(0);
    try {
      window.sessionStorage.removeItem(FLUSH_SESSION_KEY);
    } catch {
      // ignore
    }
  };

  if (!isTarget) return null;

  if (flushed) {
    return (
      <button
        type="button"
        onClick={handleReEnable}
        title="Un-flush VIP Poop Mode 💩"
        className="fixed right-4 bottom-4 z-[9998] flex h-9 w-9 items-center justify-center rounded-full border border-amber-500/30 bg-[#0d0b08]/85 text-base opacity-60 shadow-lg backdrop-blur-md transition hover:scale-110 hover:opacity-100"
      >
        💩
      </button>
    );
  }

  return (
    <>
      <style>{`
        @keyframes ebPoopFall {
          0% {
            transform: translate3d(0, -12vh, 0) rotate(0deg);
          }
          50% {
            transform: translate3d(var(--eb-sway, 24px), 50vh, 0) rotate(calc(var(--eb-spin, 1) * 180deg));
          }
          100% {
            transform: translate3d(0, 112vh, 0) rotate(calc(var(--eb-spin, 1) * 360deg));
          }
        }
        @keyframes ebPoopPop {
          0% {
            opacity: 1;
            transform: translate3d(0, 0, 0) scale(0.5) rotate(0deg);
          }
          40% {
            opacity: 1;
            transform: translate3d(calc(var(--eb-dx) * 0.7), calc(var(--eb-dy) * 0.7), 0) scale(1.15) rotate(calc(var(--eb-rot) * 0.5));
          }
          100% {
            opacity: 0;
            transform: translate3d(var(--eb-dx), calc(var(--eb-dy) + 95px), 0) scale(0.6) rotate(var(--eb-rot));
          }
        }
        @keyframes ebPoopBounce {
          0%, 100% { transform: translateY(0) rotate(-6deg) scale(1); }
          50% { transform: translateY(-10px) rotate(6deg) scale(1.08); }
        }
        @keyframes ebScreenShake {
          0%, 100% { transform: translate3d(0, 0, 0); }
          15% { transform: translate3d(-10px, 6px, 0) rotate(-0.8deg); }
          30% { transform: translate3d(10px, -6px, 0) rotate(0.8deg); }
          45% { transform: translate3d(-8px, -4px, 0) rotate(-0.5deg); }
          60% { transform: translate3d(8px, 4px, 0) rotate(0.5deg); }
          75% { transform: translate3d(-4px, 2px, 0); }
        }
        .eb-poop-fall {
          animation-name: ebPoopFall;
          animation-timing-function: linear;
          animation-iteration-count: infinite;
          will-change: transform;
        }
        .eb-poop-pop {
          animation: ebPoopPop 0.92s cubic-bezier(0.22, 1, 0.36, 1) forwards;
          will-change: transform, opacity;
        }
        .eb-poop-bounce {
          animation: ebPoopBounce 2.6s ease-in-out infinite;
        }
        .eb-poop-shake {
          animation: ebScreenShake 0.6s ease-in-out;
        }
      `}</style>

      {/* Effect #1: Endless 💩 Rainstorm Overlay + Peeking Stickers */}
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 z-[9990] overflow-hidden select-none ${
          shaking ? "eb-poop-shake" : ""
        }`}
      >
        {raindrops.map((drop) => (
          <span
            key={drop.id}
            className="eb-poop-fall absolute top-0"
            style={
              {
                left: `${drop.leftPct}%`,
                fontSize: `${drop.sizePx}px`,
                opacity: drop.opacity,
                animationDuration: `${drop.durationSec}s`,
                animationDelay: `${drop.delaySec}s`,
                "--eb-sway": `${drop.swayPx * drop.spinDir}px`,
                "--eb-spin": drop.spinDir,
                filter: "drop-shadow(0 4px 10px rgba(0,0,0,0.45))",
              } as React.CSSProperties
            }
          >
            💩
          </span>
        ))}

        {/* Peeking bouncy giant 💩 corner mascots */}
        <div
          className="eb-poop-bounce fixed bottom-3 left-3 text-4xl opacity-85 sm:text-5xl"
          style={{ filter: "drop-shadow(0 8px 18px rgba(0,0,0,0.6))" }}
        >
          💩
        </div>
        <div
          className="eb-poop-bounce fixed top-20 right-4 text-3xl opacity-75 sm:text-4xl"
          style={{
            animationDelay: "0.9s",
            filter: "drop-shadow(0 8px 18px rgba(0,0,0,0.6))",
          }}
        >
          💩
        </div>
      </div>

      {/* Effect #2: Mouse Trail + Click Burst Particles */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[9995] overflow-hidden select-none"
      >
        {particles.map((p) => (
          <span
            key={p.id}
            className="eb-poop-pop fixed"
            style={
              {
                left: `${p.x}px`,
                top: `${p.y}px`,
                fontSize: `${p.size}px`,
                marginLeft: `-${p.size / 2}px`,
                marginTop: `-${p.size / 2}px`,
                "--eb-dx": `${p.dx}px`,
                "--eb-dy": `${p.dy}px`,
                "--eb-rot": `${p.rot}deg`,
              } as React.CSSProperties
            }
          >
            💩
          </span>
        ))}
      </div>

      {/* Effect #3: Fake "VIP Poop Mode Unlocked" Achievement Toast */}
      {showToast && (
        <div className="fixed top-4 right-4 z-[9999] w-[min(92vw,360px)] rounded-2xl border border-amber-400/45 bg-gradient-to-br from-[#1b1208]/95 via-[#140d1f]/95 to-[#0b0d17]/95 p-4 text-left shadow-[0_18px_50px_rgba(0,0,0,0.75),0_0_28px_rgba(245,158,11,0.28)] backdrop-blur-xl">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-500/20 text-2xl">
              💩
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-amber-300">
                ★ SECRET ACHIEVEMENT UNLOCKED
              </div>
              <div className="mt-0.5 text-sm font-extrabold text-white">
                {toastTitle}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-zinc-300">
                {toastBody}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowToast(false)}
              aria-label="Close notification"
              className="rounded-lg px-1.5 py-0.5 text-xs text-zinc-400 transition hover:bg-white/10 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Effect #4: Troll "Flush Screen 🚽" Floating Button */}
      <button
        type="button"
        onClick={handleFlushClick}
        className={`fixed right-4 bottom-4 z-[9998] inline-flex items-center gap-2 rounded-full border px-4 py-2.5 text-xs font-extrabold text-white shadow-[0_10px_30px_rgba(0,0,0,0.65)] backdrop-blur-xl transition active:scale-95 ${
          flushAttempts === 0
            ? "border-amber-400/50 bg-gradient-to-r from-amber-600/90 via-yellow-600/85 to-amber-700/90 hover:brightness-110"
            : "border-cyan-400/60 bg-gradient-to-r from-cyan-600/95 to-violet-600/95 hover:brightness-110"
        }`}
      >
        <span className="text-base">🚽</span>
        <span>
          {flushAttempts === 0
            ? "Flush Screen 💩"
            : "Flush Harder (For Real!)"}
        </span>
      </button>
    </>
  );
}
