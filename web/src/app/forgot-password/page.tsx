"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  MailCheck,
  RefreshCw,
  Send,
  Sparkles,
} from "lucide-react";
import { BrandLogo } from "@/components/cinematic/BrandLogo";
import { MagneticButton } from "@/components/cinematic/MagneticButton";
import { StudioBackdrop } from "@/components/cinematic/StudioBackdrop";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createBrowserSupabaseClient,
  setRememberMePreference,
} from "@/lib/supabase/client";

type ResetStep = "request" | "email_sent" | "reset" | "done";

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [step, setStep] = useState<ResetStep>("request");
  const [email, setEmail] = useState("");
  const [nextPath, setNextPath] = useState("/dashboard");

  const [digits, setDigits] = useState<[string, string, string, string]>([
    "",
    "",
    "",
    "",
  ]);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const digitRefs = useRef<Array<HTMLInputElement | null>>([
    null,
    null,
    null,
    null,
  ]);
  const newPasswordRef = useRef<HTMLInputElement | null>(null);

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
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  useEffect(() => {
    if (step === "reset") {
      window.setTimeout(() => digitRefs.current[0]?.focus(), 100);
    }
  }, [step]);

  const sendResetEmail = async (options?: { stayOnCurrentStep?: boolean }) => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Please enter a valid email address.");
      return;
    }

    setError(null);
    setNotice(null);
    setSending(true);

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await res.json();

      if (
        typeof data.cooldownSeconds === "number" &&
        data.cooldownSeconds > 0
      ) {
        setCooldown(data.cooldownSeconds);
      }

      if (!res.ok) {
        throw new Error(
          data.message ?? "Could not send password reset email."
        );
      }

      setEmail(cleanEmail);
      setDigits(["", "", "", ""]);
      setNotice(
        data.message ??
          `We sent a 4-digit password reset code to ${cleanEmail}.`
      );
      if (!options?.stayOnCurrentStep) {
        setStep("email_sent");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not send password reset email."
      );
    } finally {
      setSending(false);
    }
  };

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendResetEmail();
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Please enter your account email address.");
      return;
    }

    const code = digits.join("").replace(/\D/g, "");
    if (code.length !== 4) {
      setError("Please enter all 4 digits of the reset code from your email.");
      digitRefs.current[0]?.focus();
      return;
    }

    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters long.");
      newPasswordRef.current?.focus();
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match. Please re-enter your new password.");
      return;
    }

    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanEmail,
          code,
          password: newPassword,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        if (
          data.error === "INVALID_CODE" ||
          data.error === "CODE_EXPIRED" ||
          data.error === "TOO_MANY_ATTEMPTS" ||
          data.error === "CODE_NOT_FOUND"
        ) {
          setDigits(["", "", "", ""]);
          window.setTimeout(() => digitRefs.current[0]?.focus(), 40);
        }
        throw new Error(data.message ?? "Could not reset password.");
      }

      let isSignedIn = Boolean(data.signedIn);
      if (!isSignedIn) {
        try {
          const supabase = createBrowserSupabaseClient();
          if (supabase) {
            const { error: signInErr } = await supabase.auth.signInWithPassword(
              {
                email: cleanEmail,
                password: newPassword,
              }
            );
            if (!signInErr) {
              isSignedIn = true;
            }
          }
        } catch {
          // Fall back to sign-in redirect
        }
      }

      setRememberMePreference(true);
      setStep("done");
      setNotice(
        isSignedIn
          ? "Password updated! Taking you straight into EarnyBee Studio..."
          : "Password updated! Redirecting you to sign in..."
      );

      window.setTimeout(() => {
        if (isSignedIn) {
          router.push(nextPath);
          router.refresh();
        } else {
          router.push(
            `/auth?mode=signin&reset=1&email=${encodeURIComponent(cleanEmail)}&next=${encodeURIComponent(nextPath)}`
          );
        }
      }, 1100);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Password reset failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const applyPastedText = (rawText: string) => {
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
      window.setTimeout(() => newPasswordRef.current?.focus(), 40);
    } else {
      digitRefs.current[Math.min(chars.length, 3)]?.focus();
    }
  };

  const handlePasteButton = async () => {
    setError(null);
    try {
      if (!navigator.clipboard?.readText) {
        setError(
          "Clipboard paste isn't supported in this browser — press Ctrl+V inside the first box."
        );
        digitRefs.current[0]?.focus();
        return;
      }
      const clipText = await navigator.clipboard.readText();
      applyPastedText(clipText);
    } catch {
      setError(
        "Allow clipboard access or press Ctrl+V inside the first digit box."
      );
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
      window.setTimeout(() => newPasswordRef.current?.focus(), 40);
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

  const stepIndex =
    step === "request" ? 1 : step === "email_sent" ? 2 : 3;

  const passwordsMatch =
    confirmPassword.length === 0 || newPassword === confirmPassword;

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[#05060A] px-4 py-10 text-slate-100">
      <StudioBackdrop showParticles />

      <div className="relative z-10 w-full max-w-lg">
        {/* Top Navigation Row */}
        <div className="mb-6 flex items-center justify-between">
          <Link
            href={
              email.trim()
                ? `/auth?mode=signin&email=${encodeURIComponent(email.trim().toLowerCase())}&next=${encodeURIComponent(nextPath)}`
                : `/auth?mode=signin&next=${encodeURIComponent(nextPath)}`
            }
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Sign In
          </Link>
          <Link href="/" aria-label="EarnyBee Home">
            <BrandLogo variant="full" size="sm" />
          </Link>
        </div>

        {/* Step Progress Strip */}
        <div className="mb-4 grid grid-cols-3 gap-2">
          {[
            { num: 1, label: "Send Email" },
            { num: 2, label: "Email Sent" },
            { num: 3, label: "New Password" },
          ].map((item) => {
            const active = stepIndex === item.num && step !== "done";
            const completed = stepIndex > item.num || step === "done";
            return (
              <div
                key={item.num}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11px] font-semibold transition ${
                  completed
                    ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-200"
                    : active
                      ? "border-violet-400/50 bg-violet-500/18 text-white"
                      : "border-white/10 bg-black/40 text-zinc-500"
                }`}
              >
                {completed ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <span
                    className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                      active
                        ? "bg-violet-500 text-white"
                        : "bg-white/10 text-zinc-400"
                    }`}
                  >
                    {item.num}
                  </span>
                )}
                <span>{item.label}</span>
              </div>
            );
          })}
        </div>

        {/* Luminous Gradient Border Card */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: "easeOut" }}
          className="gradient-border-box"
        >
          <div className="rounded-[calc(1.125rem-1.5px)] bg-[#090b14]/98 p-6 sm:p-8">
            <AnimatePresence mode="wait">
              {/* STEP 1: Enter email & send reset code */}
              {step === "request" && (
                <motion.div
                  key="step-request"
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 10 }}
                  transition={{ duration: 0.2 }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-violet-400/35 bg-gradient-to-br from-violet-500/25 via-cyan-500/15 to-amber-400/20 text-cyan-300 shadow-[0_0_24px_rgba(139,92,246,0.28)]">
                      <KeyRound className="h-5 w-5" />
                    </div>
                    <Badge variant="violet">Account Recovery</Badge>
                  </div>

                  <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    Forgot your password?
                  </h1>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400 sm:text-sm">
                    Enter your account email and we&apos;ll send a 4-digit reset
                    code from{" "}
                    <span className="font-medium text-zinc-200">
                      no-reply@earnybee.com
                    </span>
                    .
                  </p>

                  <form
                    onSubmit={handleRequestSubmit}
                    className="mt-6 space-y-4"
                  >
                    <div>
                      <label
                        htmlFor="forgot-email"
                        className="mb-1.5 block text-xs font-medium text-zinc-300"
                      >
                        Email address
                      </label>
                      <div className="relative">
                        <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                        <Input
                          id="forgot-email"
                          type="email"
                          required
                          autoComplete="email"
                          autoFocus
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="creator@earnybee.com"
                          className="pl-10"
                        />
                      </div>
                    </div>

                    {error && (
                      <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                        {error}
                      </div>
                    )}

                    <MagneticButton className="w-full">
                      <Button
                        type="submit"
                        variant="gradient"
                        size="lg"
                        disabled={sending}
                        className="w-full"
                      >
                        {sending ? (
                          <RefreshCw className="h-4 w-4 animate-spin" />
                        ) : (
                          <Send className="h-4 w-4" />
                        )}
                        {sending ? "Sending reset email..." : "Send Reset Code"}
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </MagneticButton>
                  </form>

                  <div className="mt-5 flex items-center justify-between text-xs text-zinc-400">
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setStep("reset");
                      }}
                      className="font-medium text-cyan-300 transition hover:text-cyan-200"
                    >
                      Already have a 4-digit code? →
                    </button>
                    <Link
                      href="/auth?mode=signin"
                      className="text-zinc-400 transition hover:text-white"
                    >
                      Remembered it? Sign in
                    </Link>
                  </div>
                </motion.div>
              )}

              {/* STEP 2: Email Sent Confirmation Page */}
              {step === "email_sent" && (
                <motion.div
                  key="step-email-sent"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.25 }}
                  className="text-center"
                >
                  <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-400/35 bg-gradient-to-br from-emerald-500/20 via-cyan-500/15 to-violet-500/20 text-emerald-300 shadow-[0_0_32px_rgba(16,185,129,0.28)]">
                    <MailCheck className="h-8 w-8" />
                  </div>

                  <div className="mt-4 flex justify-center">
                    <Badge variant="emerald">Email Sent</Badge>
                  </div>

                  <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    Check your inbox!
                  </h1>
                  <p className="mt-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">
                    We sent a 4-digit password reset code to{" "}
                    <span className="font-semibold text-white">{email}</span>{" "}
                    from{" "}
                    <span className="font-medium text-cyan-300">
                      no-reply@earnybee.com
                    </span>
                    .
                  </p>

                  <div className="mt-5 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left text-xs text-zinc-300">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <span>
                        Open the email, copy your{" "}
                        <strong className="text-white">4-digit code</strong>,
                        and paste it on the next screen to create your new
                        password.
                      </span>
                    </div>
                    <p className="mt-2 pl-6 text-[11px] text-zinc-500">
                      Don&apos;t see it yet? Check your Spam or Promotions tab.
                      Codes expire in 10 minutes.
                    </p>
                  </div>

                  {error && (
                    <div className="mt-4 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-left text-xs text-rose-200">
                      {error}
                    </div>
                  )}

                  {notice && (
                    <div className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-left text-xs text-emerald-200">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <span>{notice}</span>
                    </div>
                  )}

                  <div className="mt-6">
                    <MagneticButton className="w-full">
                      <Button
                        type="button"
                        variant="gradient"
                        size="lg"
                        onClick={() => {
                          setError(null);
                          setStep("reset");
                        }}
                        className="w-full"
                      >
                        <KeyRound className="h-4 w-4" />
                        Enter Code &amp; Create New Password
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </MagneticButton>
                  </div>

                  <div className="mt-5 flex items-center justify-between text-xs text-zinc-400">
                    <button
                      type="button"
                      disabled={sending || cooldown > 0}
                      onClick={() =>
                        void sendResetEmail({ stayOnCurrentStep: true })
                      }
                      className="inline-flex items-center gap-1.5 font-medium text-cyan-300 transition hover:text-cyan-200 disabled:cursor-not-allowed disabled:text-zinc-500"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${sending ? "animate-spin" : ""}`}
                      />
                      {sending
                        ? "Resending..."
                        : cooldown > 0
                          ? `Resend in ${cooldown}s`
                          : "Resend email"}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setStep("request");
                      }}
                      className="text-zinc-400 transition hover:text-white"
                    >
                      Use a different email
                    </button>
                  </div>
                </motion.div>
              )}

              {/* STEP 3: Enter 4-digit code + create new password */}
              {step === "reset" && (
                <motion.div
                  key="step-reset"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.2 }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-violet-400/35 bg-gradient-to-br from-violet-500/25 via-cyan-500/15 to-amber-400/20 text-cyan-300 shadow-[0_0_24px_rgba(139,92,246,0.28)]">
                      <Lock className="h-5 w-5" />
                    </div>
                    <Badge variant="amber">Set New Password</Badge>
                  </div>

                  <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    Enter code &amp; new password
                  </h1>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400 sm:text-sm">
                    Enter the 4-digit code sent to{" "}
                    <span className="font-medium text-white">
                      {email || "your inbox"}
                    </span>{" "}
                    and pick a fresh password.
                  </p>

                  <form
                    onSubmit={handleResetSubmit}
                    className="mt-6 space-y-5"
                  >
                    {/* Email field (editable if user jumped directly here) */}
                    <div>
                      <label
                        htmlFor="reset-email"
                        className="mb-1.5 block text-xs font-medium text-zinc-300"
                      >
                        Account email
                      </label>
                      <div className="relative">
                        <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                        <Input
                          id="reset-email"
                          type="email"
                          required
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="creator@earnybee.com"
                          disabled={submitting}
                          className="pl-10"
                        />
                      </div>
                    </div>

                    {/* 4-Digit Code Boxes */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                          4-Digit Reset Code
                        </label>
                        <button
                          type="button"
                          onClick={() => void handlePasteButton()}
                          disabled={submitting}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
                        >
                          <ClipboardPaste className="h-3.5 w-3.5" />
                          Paste Code
                        </button>
                      </div>

                      <div
                        className="rounded-2xl border border-white/10 bg-gradient-to-b from-violet-500/10 via-black/50 to-cyan-500/5 p-4"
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
                              autoComplete={
                                idx === 0 ? "one-time-code" : "off"
                              }
                              maxLength={4}
                              aria-label={`Reset code digit ${idx + 1}`}
                              value={digit}
                              onChange={(e) =>
                                handleDigitChange(idx, e.target.value)
                              }
                              onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                              disabled={submitting}
                              placeholder="•"
                              className="h-14 w-full rounded-xl border border-white/15 bg-[#0B0F20] text-center font-mono text-2xl font-extrabold text-white shadow-inner transition placeholder:text-zinc-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-violet-500/50 disabled:opacity-50 sm:h-16 sm:text-3xl"
                            />
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* New Password */}
                    <div>
                      <label
                        htmlFor="reset-new-password"
                        className="mb-1.5 block text-xs font-medium text-zinc-300"
                      >
                        New password
                      </label>
                      <div className="relative">
                        <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                        <Input
                          ref={newPasswordRef}
                          id="reset-new-password"
                          type={showNewPassword ? "text" : "password"}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="At least 8 characters"
                          disabled={submitting}
                          className="pr-10 pl-10"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((prev) => !prev)}
                          aria-label={
                            showNewPassword ? "Hide password" : "Show password"
                          }
                          aria-pressed={showNewPassword}
                          className="absolute top-1/2 right-3 -translate-y-1/2 rounded-md p-1 text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                        >
                          {showNewPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Confirm New Password */}
                    <div>
                      <label
                        htmlFor="reset-confirm-password"
                        className="mb-1.5 block text-xs font-medium text-zinc-300"
                      >
                        Confirm new password
                      </label>
                      <div className="relative">
                        <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                        <Input
                          id="reset-confirm-password"
                          type={showConfirmPassword ? "text" : "password"}
                          required
                          minLength={8}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter your new password"
                          disabled={submitting}
                          className={`pr-10 pl-10 ${
                            !passwordsMatch
                              ? "border-rose-500/60 focus-visible:ring-rose-500/50"
                              : ""
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShowConfirmPassword((prev) => !prev)
                          }
                          aria-label={
                            showConfirmPassword
                              ? "Hide confirm password"
                              : "Show confirm password"
                          }
                          aria-pressed={showConfirmPassword}
                          className="absolute top-1/2 right-3 -translate-y-1/2 rounded-md p-1 text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                      {!passwordsMatch && (
                        <p className="mt-1 text-[11px] text-rose-300">
                          Passwords don&apos;t match yet.
                        </p>
                      )}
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
                          submitting ||
                          digits.join("").length !== 4 ||
                          newPassword.length < 8 ||
                          newPassword !== confirmPassword
                        }
                        className="w-full"
                      >
                        <Sparkles className="h-4 w-4" />
                        {submitting
                          ? "Updating password..."
                          : "Save New Password & Enter Studio"}
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </MagneticButton>
                  </form>

                  <div className="mt-5 flex items-center justify-between text-xs text-zinc-400">
                    <button
                      type="button"
                      disabled={sending || cooldown > 0}
                      onClick={() =>
                        void sendResetEmail({ stayOnCurrentStep: true })
                      }
                      className="inline-flex items-center gap-1.5 font-medium text-cyan-300 transition hover:text-cyan-200 disabled:cursor-not-allowed disabled:text-zinc-500"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${sending ? "animate-spin" : ""}`}
                      />
                      {sending
                        ? "Sending..."
                        : cooldown > 0
                          ? `Resend in ${cooldown}s`
                          : "Resend 4-digit code"}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setStep("email_sent");
                      }}
                      className="text-zinc-400 transition hover:text-white"
                    >
                      ← Back
                    </button>
                  </div>
                </motion.div>
              )}

              {/* STEP 4: Boom — Password Reset Success */}
              {step === "done" && (
                <motion.div
                  key="step-done"
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.3 }}
                  className="py-4 text-center"
                >
                  <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-400/40 bg-gradient-to-br from-emerald-500/25 via-cyan-500/15 to-violet-500/20 text-emerald-300 shadow-[0_0_36px_rgba(16,185,129,0.35)]">
                    <CheckCircle2 className="h-8 w-8" />
                  </div>
                  <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    Password updated!
                  </h1>
                  <p className="mt-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">
                    {notice ??
                      "Your new password is active. Taking you into EarnyBee Studio..."}
                  </p>
                  <div className="mt-6">
                    <Link
                      href={nextPath}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 transition hover:text-cyan-200"
                    >
                      Continue to EarnyBee Studio
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
