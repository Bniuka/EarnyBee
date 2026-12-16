"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { BrandLogo } from "@/components/cinematic/BrandLogo";
import { MagneticButton } from "@/components/cinematic/MagneticButton";
import { StudioBackdrop } from "@/components/cinematic/StudioBackdrop";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { setRememberMePreference } from "@/lib/supabase/client";

export default function VerifyEmailPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [nextPath, setNextPath] = useState("/dashboard");
  const [codeSent, setCodeSent] = useState(false);
  const [digits, setDigits] = useState<[string, string, string, string]>([
    "",
    "",
    "",
    "",
  ]);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifiedSuccess, setVerifiedSuccess] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const digitRefs = useRef<Array<HTMLInputElement | null>>([
    null,
    null,
    null,
    null,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const emailParam = params.get("email")?.trim();
    if (emailParam) {
      setEmail(emailParam);
    }
    const nextParam = params.get("next");
    if (nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//")) {
      setNextPath(nextParam);
    }
    if (params.get("sent") === "1") {
      setCodeSent(true);
      setCooldown(45);
      if (emailParam) {
        setNotice(
          `We sent a 4-digit verification code to ${emailParam}. Paste or type it below.`
        );
      }
      window.setTimeout(() => digitRefs.current[0]?.focus(), 120);
    }
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const handleSendCode = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Please enter a valid email address first.");
      return;
    }

    setError(null);
    setNotice(null);
    setSending(true);

    try {
      const res = await fetch("/api/auth/resend-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await res.json();
      if (typeof data.cooldownSeconds === "number" && data.cooldownSeconds > 0) {
        setCooldown(data.cooldownSeconds);
      }
      if (!res.ok) {
        throw new Error(data.message ?? "Could not send verification code.");
      }

      setCodeSent(true);
      setDigits(["", "", "", ""]);
      setNotice(
        data.message ??
          `We sent a 4-digit verification code to ${cleanEmail}. Check your inbox and paste it below.`
      );
      window.setTimeout(() => digitRefs.current[0]?.focus(), 80);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not send verification code."
      );
    } finally {
      setSending(false);
    }
  };

  const submitCode = async (codeOverride?: string) => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Please enter the email address you signed up with.");
      return;
    }

    const code = (codeOverride ?? digits.join("")).replace(/\D/g, "");
    if (code.length !== 4) {
      setError("Please enter or paste all 4 digits of your verification code.");
      return;
    }

    setError(null);
    setNotice(null);
    setVerifying(true);

    try {
      const res = await fetch("/api/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail, code }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDigits(["", "", "", ""]);
        window.setTimeout(() => digitRefs.current[0]?.focus(), 40);
        throw new Error(data.message ?? "Invalid verification code.");
      }

      setVerifiedSuccess(true);
      setNotice(
        data.message ??
          "Email verified! Unlocking your 100 free monthly credits..."
      );
      setRememberMePreference(true);

      window.setTimeout(() => {
        if (data.signedIn) {
          router.push(nextPath);
          router.refresh();
        } else {
          router.push(
            `/auth?mode=signin&verified=1&email=${encodeURIComponent(cleanEmail)}&next=${encodeURIComponent(nextPath)}`
          );
        }
      }, 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setVerifying(false);
    }
  };

  const applyPastedText = (rawText: string) => {
    // Extract a 4-digit sequence if user copied the whole email subject/line, else first 4 digits
    const exactMatch = rawText.match(/\b(\d{4})\b/);
    const digitsOnly = exactMatch ? exactMatch[1] : rawText.replace(/\D/g, "");
    if (!digitsOnly) {
      setError("No 4-digit code found in your clipboard.");
      return;
    }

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
      digitRefs.current[3]?.focus();
      void submitCode(next.join(""));
    } else {
      digitRefs.current[Math.min(chars.length, 3)]?.focus();
    }
  };

  const handlePasteButton = async () => {
    setError(null);
    try {
      if (!navigator.clipboard?.readText) {
        setError("Clipboard paste isn't supported in this browser — press Ctrl+V inside the first box.");
        digitRefs.current[0]?.focus();
        return;
      }
      const clipText = await navigator.clipboard.readText();
      applyPastedText(clipText);
    } catch {
      setError("Allow clipboard access or press Ctrl+V inside the first digit box.");
      digitRefs.current[0]?.focus();
    }
  };

  const handleDigitChange = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, "");
    if (!cleaned) {
      const next: [string, string, string, string] = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }

    if (cleaned.length > 1) {
      applyPastedText(cleaned);
      return;
    }

    const next: [string, string, string, string] = [...digits];
    next[index] = cleaned;
    setDigits(next);
    setError(null);

    if (index < 3) {
      digitRefs.current[index + 1]?.focus();
    } else if (next.every((d) => d.length === 1)) {
      void submitCode(next.join(""));
    }
  };

  const handleDigitKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      e.preventDefault();
      const next: [string, string, string, string] = [...digits];
      next[index - 1] = "";
      setDigits(next);
      digitRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowLeft" && index > 0) {
      digitRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 3) {
      digitRefs.current[index + 1]?.focus();
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[#05060A] px-4 py-10 text-slate-100">
      <StudioBackdrop showParticles />

      <div className="relative z-10 w-full max-w-lg">
        {/* Top Navigation Row */}
        <div className="mb-6 flex items-center justify-between">
          <Link
            href="/auth?mode=signin"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Sign In
          </Link>
          <Link href="/" aria-label="EarnyBee Home">
            <BrandLogo variant="full" size="sm" />
          </Link>
        </div>

        {/* Luminous Gradient Border Card */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: "easeOut" }}
          className="gradient-border-box"
        >
          <div className="rounded-[calc(1.125rem-1.5px)] bg-[#090b14]/98 p-6 sm:p-8">
            <div className="flex items-center justify-between gap-3">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-violet-400/35 bg-gradient-to-br from-violet-500/25 via-cyan-500/15 to-amber-400/20 text-cyan-300 shadow-[0_0_24px_rgba(139,92,246,0.28)]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <Badge variant="amber">100 Free Credits Ready</Badge>
            </div>

            <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Verify your email
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400 sm:text-sm">
              Send a 4-digit code to your inbox from{" "}
              <span className="font-medium text-zinc-200">
                no-reply@earnybee.com
              </span>{" "}
              and paste it below to activate your EarnyBee Studio account.
            </p>

            {/* STEP 1: Email + Send Code */}
            <form onSubmit={handleSendCode} className="mt-6 space-y-2.5">
              <label
                htmlFor="verify-email-input"
                className="block text-xs font-semibold uppercase tracking-wider text-zinc-400"
              >
                1. Your Email Address
              </label>
              <div className="flex flex-col gap-2.5 sm:flex-row">
                <div className="relative flex-1">
                  <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <Input
                    id="verify-email-input"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    disabled={verifying || verifiedSuccess}
                    className="pl-10"
                  />
                </div>
                <Button
                  type="submit"
                  variant="glass"
                  size="md"
                  disabled={sending || cooldown > 0 || verifiedSuccess}
                  className="shrink-0 whitespace-nowrap border-violet-400/35 bg-violet-500/15 text-violet-100 hover:bg-violet-500/25"
                >
                  {sending ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {sending
                    ? "Sending..."
                    : cooldown > 0
                      ? `Resend (${cooldown}s)`
                      : codeSent
                        ? "Resend Code"
                        : "Send Code"}
                </Button>
              </div>
            </form>

            {/* Divider */}
            <div className="my-6 h-px bg-gradient-to-r from-transparent via-violet-500/35 to-transparent" />

            {/* STEP 2: Paste or Type 4-Digit Code */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitCode();
              }}
              className="space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  2. Paste 4-Digit Code Here
                </label>
                <button
                  type="button"
                  onClick={() => void handlePasteButton()}
                  disabled={verifying || verifiedSuccess}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  Paste Code
                </button>
              </div>

              {/* 4 Glowing Digit Boxes */}
              <div
                className="rounded-2xl border border-white/10 bg-gradient-to-b from-violet-500/10 via-black/50 to-cyan-500/5 p-4 sm:p-5"
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text");
                  if (text) {
                    e.preventDefault();
                    applyPastedText(text);
                  }
                }}
              >
                <div className="grid grid-cols-4 gap-3 sm:gap-4">
                  {digits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        digitRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete={idx === 0 ? "one-time-code" : "off"}
                      maxLength={4}
                      aria-label={`Verification digit ${idx + 1}`}
                      value={digit}
                      onChange={(e) => handleDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                      disabled={verifying || verifiedSuccess}
                      placeholder="•"
                      className="h-16 w-full rounded-xl border border-white/15 bg-[#0B0F20] text-center font-mono text-3xl font-extrabold text-white shadow-inner transition placeholder:text-zinc-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-violet-500/50 disabled:opacity-50"
                    />
                  ))}
                </div>
                <p className="mt-3 text-center text-[11px] text-zinc-500">
                  Tip: Click <span className="text-zinc-300">Paste Code</span> or
                  press <span className="font-mono text-zinc-300">Ctrl+V</span> —
                  verifies automatically!
                </p>
              </div>

              {error && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  {error}
                </div>
              )}

              {notice && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>{notice}</span>
                </div>
              )}

              <MagneticButton className="w-full">
                <Button
                  type="submit"
                  variant="gradient"
                  size="lg"
                  disabled={
                    verifying || verifiedSuccess || digits.join("").length !== 4
                  }
                  className="w-full"
                >
                  <Sparkles className="h-4 w-4" />
                  {verifiedSuccess
                    ? "Verified! Opening EarnyBee Studio..."
                    : verifying
                      ? "Verifying 4-digit code..."
                      : "Verify & Unlock 100 Free Credits"}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </MagneticButton>
            </form>

            <div className="mt-5 flex items-center justify-between text-xs text-zinc-500">
              <span>Code expires in 10 minutes</span>
              <Link
                href="/auth?mode=signup"
                className="font-medium text-zinc-400 transition hover:text-white"
              >
                Create new account →
              </Link>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
