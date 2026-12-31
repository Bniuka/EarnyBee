"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  clearSecurityPinVerification,
  isSecurityPinRequired,
  isSecurityPinVerifiedInSession,
  markSecurityPinVerified,
  verifySecurityPin,
} from "@/lib/auth/security-pin";
import {
  clearRememberMePreference,
  createBrowserSupabaseClient,
} from "@/lib/supabase/client";

/**
 * Returns the currently signed-in user's email if that account requires a
 * security PIN, or `null` otherwise.
 */
export function useSecurityPinEmail(): string | null {
  const [pinEmail, setPinEmail] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const sb = createBrowserSupabaseClient();
    if (!sb) return;

    const updateForEmail = (email: string | null | undefined) => {
      if (!mounted) return;
      if (email && isSecurityPinRequired(email)) {
        setPinEmail(email.trim().toLowerCase());
      } else {
        setPinEmail(null);
      }
    };

    const checkUser = async () => {
      try {
        const { data: sessionData } = await sb.auth.getSession();
        if (sessionData.session?.user?.email) {
          updateForEmail(sessionData.session.user.email);
        }
        const { data } = await sb.auth.getUser();
        updateForEmail(data.user?.email);
      } catch {
        // ignore
      }
    };

    void checkUser();

    const {
      data: { subscription },
    } = sb.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        clearSecurityPinVerification();
      }
      updateForEmail(session?.user?.email);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  return pinEmail;
}

export interface SecurityPinModalProps {
  open: boolean;
  email: string;
  title?: string;
  subtitle?: string;
  confirmLabel?: string;
  dismissible?: boolean;
  onVerified: () => void;
  onCancel?: () => void;
  onSignOut?: () => void;
}

export function SecurityPinModal({
  open,
  email,
  title = "Security PIN Required",
  subtitle = "Enter your 4-digit security PIN to continue to your EarnyBee Dashboard.",
  confirmLabel = "Unlock & Continue",
  dismissible = true,
  onVerified,
  onCancel,
  onSignOut,
}: SecurityPinModalProps) {
  const [digits, setDigits] = useState<[string, string, string, string]>([
    "",
    "",
    "",
    "",
  ]);
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([
    null,
    null,
    null,
    null,
  ]);
  const unlockTimeoutRef = useRef<number | null>(null);

  // Reset state & focus first box whenever modal opens
  useEffect(() => {
    if (!open) return;
    setDigits(["", "", "", ""]);
    setError(null);
    setShaking(false);
    setUnlocked(false);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => {
      inputRefs.current[0]?.focus();
    }, 90);

    return () => {
      window.clearTimeout(focusTimer);
      if (unlockTimeoutRef.current !== null) {
        window.clearTimeout(unlockTimeoutRef.current);
        unlockTimeoutRef.current = null;
      }
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  // Escape key closes only when dismissible
  useEffect(() => {
    if (!open || !dismissible || !onCancel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, dismissible, onCancel]);

  const submitPin = useCallback(
    (codeValue?: string) => {
      if (unlocked) return;
      const code = (codeValue ?? digits.join("")).replace(/\D/g, "");
      if (code.length !== 4) {
        setError("Please enter all 4 digits of your security PIN.");
        return;
      }

      if (verifySecurityPin(email, code)) {
        setError(null);
        setUnlocked(true);
        markSecurityPinVerified(email);
        unlockTimeoutRef.current = window.setTimeout(() => {
          onVerified();
        }, 280);
        return;
      }

      setError("Incorrect security PIN. Please try again.");
      setShaking(true);
      setDigits(["", "", "", ""]);
      window.setTimeout(() => setShaking(false), 460);
      window.setTimeout(() => inputRefs.current[0]?.focus(), 50);
    },
    [digits, email, onVerified, unlocked]
  );

  const handleDigitChange = (index: number, raw: string) => {
    if (unlocked) return;
    const digitsOnly = raw.replace(/\D/g, "");
    if (!digitsOnly) {
      const next: [string, string, string, string] = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }

    if (digitsOnly.length > 1) {
      const chars = digitsOnly.slice(0, 4).split("");
      const next: [string, string, string, string] = [
        chars[0] ?? "",
        chars[1] ?? "",
        chars[2] ?? "",
        chars[3] ?? "",
      ];
      setDigits(next);
      setError(null);
      if (chars.length === 4) {
        inputRefs.current[3]?.focus();
        submitPin(next.join(""));
      } else {
        inputRefs.current[Math.min(chars.length, 3)]?.focus();
      }
      return;
    }

    const next: [string, string, string, string] = [...digits];
    next[index] = digitsOnly;
    setDigits(next);
    setError(null);

    if (index < 3) {
      inputRefs.current[index + 1]?.focus();
    } else if (next.every((d) => d.length === 1)) {
      submitPin(next.join(""));
    }
  };

  const handleKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      e.preventDefault();
      const next: [string, string, string, string] = [...digits];
      next[index - 1] = "";
      setDigits(next);
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowLeft" && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 3) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const pinComplete = digits.every((d) => d.length === 1);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="security-pin-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="security-pin-modal-title"
        >
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-[#04050b]/88 backdrop-blur-xl"
            onClick={dismissible && onCancel ? onCancel : undefined}
          />

          {/* Ambient Glow */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute h-[420px] w-[420px] rounded-full bg-violet-600/25 blur-[120px]"
          />

          {/* Card with gradient rim */}
          <motion.div
            initial={{ opacity: 0, scale: 0.92, y: 18 }}
            animate={
              shaking
                ? {
                    opacity: 1,
                    scale: 1,
                    y: 0,
                    x: [0, -10, 10, -8, 8, -4, 4, 0],
                  }
                : { opacity: 1, scale: 1, y: 0, x: 0 }
            }
            exit={{ opacity: 0, scale: 0.94, y: 12 }}
            transition={
              shaking
                ? { duration: 0.42, ease: "easeInOut" }
                : { type: "spring", stiffness: 280, damping: 24 }
            }
            className="relative z-10 w-full max-w-md rounded-[24px] p-[1.5px] shadow-[0_30px_90px_rgba(0,0,0,0.85),0_0_60px_rgba(124,58,237,0.3)]"
            style={{
              background:
                "linear-gradient(135deg, rgba(139,92,246,0.9) 0%, rgba(236,72,153,0.7) 50%, rgba(34,211,238,0.8) 100%)",
            }}
          >
            <div className="relative overflow-hidden rounded-[22.5px] bg-[#090b14]/98 p-6 sm:p-7">
              {dismissible && onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  aria-label="Close security PIN dialog"
                  className="absolute right-4 top-4 rounded-lg border border-white/10 bg-white/[0.04] p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}

              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-violet-400/35 bg-gradient-to-br from-violet-500/25 via-fuchsia-500/15 to-cyan-500/20 text-violet-200 shadow-[0_0_24px_rgba(139,92,246,0.3)]">
                  {unlocked ? (
                    <CheckCircle2 className="h-6 w-6 text-emerald-300" />
                  ) : (
                    <ShieldCheck className="h-6 w-6" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-cyan-300">
                    <Lock className="h-3 w-3" />
                    Account Protection
                  </div>
                  <h2
                    id="security-pin-modal-title"
                    className="mt-0.5 font-display text-xl font-bold tracking-tight text-white"
                  >
                    {title}
                  </h2>
                </div>
              </div>

              <p className="mt-3 text-xs leading-relaxed text-zinc-400">
                {subtitle}
              </p>

              <div className="mt-3 inline-flex max-w-full items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-zinc-300">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span className="truncate font-mono text-[11px]">{email}</span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitPin();
                }}
                className="mt-5 space-y-4"
              >
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-300">
                      4-Digit Security PIN
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowPin((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400 transition hover:text-zinc-200"
                    >
                      {showPin ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          Hide PIN
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          Show PIN
                        </>
                      )}
                    </button>
                  </div>

                  <div className="grid grid-cols-4 gap-3">
                    {digits.map((digit, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          inputRefs.current[idx] = el;
                        }}
                        type={showPin ? "text" : "password"}
                        inputMode="numeric"
                        pattern="[0-9]*"
                        autoComplete="one-time-code"
                        maxLength={4}
                        aria-label={`Security PIN digit ${idx + 1}`}
                        value={digit}
                        onChange={(e) => handleDigitChange(idx, e.target.value)}
                        onKeyDown={(e) => handleKeyDown(idx, e)}
                        disabled={unlocked}
                        className={`h-14 w-full rounded-xl border bg-black/65 text-center font-mono text-2xl font-bold text-white transition focus:outline-none focus:ring-2 disabled:opacity-60 ${
                          error
                            ? "border-rose-500/60 focus:border-rose-400 focus:ring-rose-500/40"
                            : unlocked
                              ? "border-emerald-400/70 text-emerald-300"
                              : "border-white/15 focus:border-violet-400 focus:ring-violet-500/40"
                        }`}
                      />
                    ))}
                  </div>
                </div>

                {error && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                    {error}
                  </div>
                )}

                {unlocked && (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
                    <span>Security PIN verified! Opening Dashboard...</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={!pinComplete || unlocked}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#7C3AED] via-[#EC4899] to-[#22D3EE] px-4 py-3 text-sm font-bold text-white shadow-[0_8px_28px_rgba(124,58,237,0.4)] transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>{unlocked ? "Verified!" : confirmLabel}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>

              {(onCancel || onSignOut) && (
                <div className="mt-4 flex items-center justify-between border-t border-white/[0.08] pt-3.5 text-xs">
                  {onCancel && dismissible ? (
                    <button
                      type="button"
                      onClick={onCancel}
                      className="text-zinc-400 transition hover:text-white"
                    >
                      Cancel
                    </button>
                  ) : (
                    <span className="text-[11px] text-zinc-500">
                      Protected account access
                    </span>
                  )}

                  {onSignOut && (
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="inline-flex items-center gap-1.5 font-medium text-zinc-400 transition hover:text-rose-300"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign out
                    </button>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * Global non-dismissible Studio gate: if the signed-in account requires a
 * security PIN and has not verified it in this browser session (e.g. direct
 * URL navigation, new tab, or Google OAuth redirect), block the studio behind
 * the PIN modal until unlocked.
 */
export function SecurityPinGate() {
  const router = useRouter();
  const pinEmail = useSecurityPinEmail();
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    if (!pinEmail) {
      setVerified(false);
      return;
    }
    setVerified(isSecurityPinVerifiedInSession(pinEmail));
  }, [pinEmail]);

  const handleSignOut = async () => {
    clearSecurityPinVerification();
    clearRememberMePreference();
    const sb = createBrowserSupabaseClient();
    if (sb) {
      await sb.auth.signOut();
    }
    router.push("/");
    router.refresh();
  };

  if (!pinEmail || verified) return null;

  return (
    <SecurityPinModal
      open
      email={pinEmail}
      title="Enter Security PIN"
      subtitle="Enter your 4-digit security PIN to access your EarnyBee Studio Dashboard."
      confirmLabel="Unlock Studio"
      dismissible={false}
      onVerified={() => setVerified(true)}
      onSignOut={() => void handleSignOut()}
    />
  );
}
