"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";
import { BrandLogo } from "@/components/cinematic/BrandLogo";
import { MagneticButton } from "@/components/cinematic/MagneticButton";
import { ScoreRing } from "@/components/cinematic/ScoreRing";
import { StudioBackdrop } from "@/components/cinematic/StudioBackdrop";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StudioCheckbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  clearRememberMePreference,
  createBrowserSupabaseClient,
  setRememberMePreference,
} from "@/lib/supabase/client";
import {
  clearSecurityPinVerification,
  isSecurityPinRequired,
  markSecurityPinVerified,
} from "@/lib/auth/security-pin";
import { SecurityPinModal } from "@/components/studio/SecurityPinModal";

type AuthMode = "signin" | "signup";

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>("signin");
  const [nextPath, setNextPath] = useState("/dashboard");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const m = params.get("mode");
    if (m === "signup") setMode("signup");
    else if (m === "signin" || m === "login") setMode("signin");

    const nextParam = params.get("next");
    if (nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//")) {
      setNextPath(nextParam);
    }

    const emailParam = params.get("email")?.trim();
    if (emailParam) {
      setEmail(emailParam);
    }

    if (params.get("verified") === "1") {
      setMode("signin");
      setNotice(
        "Email verified! Sign in now to access your 400 free monthly credits."
      );
    } else if (params.get("reset") === "1") {
      setMode("signin");
      setNotice("Password updated! Sign in now with your new password.");
    }
  }, []);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingPinEmail, setPendingPinEmail] = useState<string | null>(null);

  // 4-digit Resend email verification state
  const [verifyStep, setVerifyStep] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState("");
  const [otpDigits, setOtpDigits] = useState<[string, string, string, string]>([
    "",
    "",
    "",
    "",
  ]);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [resendingCode, setResendingCode] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [unconfirmedLoginEmail, setUnconfirmedLoginEmail] = useState<string | null>(
    null
  );
  const otpRefs = useRef<Array<HTMLInputElement | null>>([null, null, null, null]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (verifyStep) {
      window.setTimeout(() => otpRefs.current[0]?.focus(), 80);
    }
  }, [verifyStep]);

  const submitVerificationCode = async (codeValue?: string) => {
    const code = (codeValue ?? otpDigits.join("")).replace(/\D/g, "");
    if (code.length !== 4) {
      setError("Please enter all 4 digits of your verification code.");
      return;
    }

    setError(null);
    setNotice(null);
    setVerifyingCode(true);

    try {
      const res = await fetch("/api/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: verifyEmail,
          code,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setOtpDigits(["", "", "", ""]);
        window.setTimeout(() => otpRefs.current[0]?.focus(), 40);
        throw new Error(data.message ?? "Invalid verification code.");
      }

      // Auto sign-in right after email confirmation when we have their password
      const supabase = createBrowserSupabaseClient();
      if (supabase && password.length >= 8) {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: verifyEmail,
          password,
        });
        if (!signInErr) {
          setRememberMePreference(true);
          if (isSecurityPinRequired(verifyEmail)) {
            clearSecurityPinVerification();
            setPendingPinEmail(verifyEmail.trim().toLowerCase());
            return;
          }
          router.push(nextPath);
          router.refresh();
          return;
        }
      }

      setVerifyStep(false);
      setMode("signin");
      setEmail(verifyEmail);
      setNotice(
        data.message ??
          "Email verified! Sign in now to access your 400 free monthly credits."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleResendCode = async (targetEmail?: string) => {
    const emailToUse = (targetEmail ?? verifyEmail).trim();
    if (!emailToUse) return;
    setError(null);
    setNotice(null);
    setResendingCode(true);
    try {
      const res = await fetch("/api/auth/resend-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailToUse }),
      });
      const data = await res.json();
      if (typeof data.cooldownSeconds === "number" && data.cooldownSeconds > 0) {
        setResendCooldown(data.cooldownSeconds);
      }
      if (!res.ok) {
        throw new Error(data.message ?? "Could not resend verification code.");
      }
      setVerifyEmail(emailToUse);
      setVerifyStep(true);
      setUnconfirmedLoginEmail(null);
      setOtpDigits(["", "", "", ""]);
      setNotice(
        data.message ?? `We sent a new 4-digit verification code to ${emailToUse}.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not resend verification code."
      );
    } finally {
      setResendingCode(false);
    }
  };

  const handleOtpChange = (index: number, raw: string) => {
    const digitsOnly = raw.replace(/\D/g, "");
    if (!digitsOnly) {
      const next: [string, string, string, string] = [...otpDigits];
      next[index] = "";
      setOtpDigits(next);
      return;
    }

    // Handle pasting or fast multi-digit entry
    if (digitsOnly.length > 1) {
      const chars = digitsOnly.slice(0, 4).split("");
      const next: [string, string, string, string] = [
        chars[0] ?? "",
        chars[1] ?? "",
        chars[2] ?? "",
        chars[3] ?? "",
      ];
      setOtpDigits(next);
      setError(null);
      if (chars.length === 4) {
        otpRefs.current[3]?.focus();
        void submitVerificationCode(next.join(""));
      } else {
        otpRefs.current[Math.min(chars.length, 3)]?.focus();
      }
      return;
    }

    const next: [string, string, string, string] = [...otpDigits];
    next[index] = digitsOnly;
    setOtpDigits(next);
    setError(null);

    if (index < 3) {
      otpRefs.current[index + 1]?.focus();
    } else if (next.every((d) => d.length === 1)) {
      void submitVerificationCode(next.join(""));
    }
  };

  const handleOtpKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !otpDigits[index] && index > 0) {
      e.preventDefault();
      const next: [string, string, string, string] = [...otpDigits];
      next[index - 1] = "";
      setOtpDigits(next);
      otpRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowLeft" && index > 0) {
      otpRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 3) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setNotice(null);
    const supabase = createBrowserSupabaseClient();
    if (!supabase) {
      setError("Supabase Auth is not configured in this environment.");
      return;
    }

    setGoogleLoading(true);
    try {
      clearSecurityPinVerification();
      setRememberMePreference(mode === "signin" ? rememberMe : true);
      const { error: oauthErr } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}${nextPath}`,
        },
      });
      if (oauthErr) {
        setError(oauthErr.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed.");
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setUnconfirmedLoginEmail(null);
    setLoading(true);

    try {
      if (mode === "signup") {
        // Uses our Section 7 IP rate-limited signup route (plus optional `?ref=` affiliate attribution)
        const refParam =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("ref")?.trim()
            : undefined;
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            email: email.trim(),
            password,
            ...(refParam ? { referralCode: refParam } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.message ?? "Signup failed.");
        }
        if (data.emailVerified) {
          setRememberMePreference(true);
          router.push(nextPath);
          router.refresh();
        } else if (data.verificationMethod === "otp_4") {
          const targetEmail = data.email ?? email.trim().toLowerCase();
          router.push(
            `/verify-email?email=${encodeURIComponent(targetEmail)}&sent=1&next=${encodeURIComponent(nextPath)}`
          );
          return;
        } else {
          setNotice(
            data.message ??
              "Check your inbox and verify your email to unlock your 400 free monthly credits."
          );
        }
        return;
      }

      const supabase = createBrowserSupabaseClient();
      if (!supabase) {
        throw new Error("Supabase Auth is not configured.");
      }

      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInErr) {
        if (/email not confirmed/i.test(signInErr.message)) {
          setUnconfirmedLoginEmail(email.trim().toLowerCase());
        }
        throw new Error(signInErr.message);
      }

      const signedInEmail = email.trim().toLowerCase();
      setRememberMePreference(rememberMe);
      if (isSecurityPinRequired(signedInEmail)) {
        clearSecurityPinVerification();
        setPendingPinEmail(signedInEmail);
        return;
      }
      router.push(nextPath);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-screen bg-[#05060A] text-slate-100">
      <StudioBackdrop showParticles />

      <div className="relative z-10 grid w-full lg:grid-cols-2">
        {/* LEFT: Animated Cinematic Studio Showcase */}
        <div className="relative hidden flex-col justify-between overflow-hidden border-r border-white/[0.08] bg-black/45 p-10 lg:flex xl:p-14">
          <div className="flex items-center justify-between">
            <Link href="/" aria-label="EarnyBee Home">
              <BrandLogo variant="full" size="md" />
            </Link>
            <Badge variant="amber">400 Free Credits / Month</Badge>
          </div>

          {/* Floating Futuristic Clip Cards Visual */}
          <div className="relative my-auto py-8">
            <div className="filmstrip-edge mb-6 opacity-30" />
            <div className="space-y-4">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-300">
                AI VERTICAL EDITING STUDIO
              </p>
              <h1 className="font-display text-4xl font-bold leading-[1.08] tracking-tight text-white xl:text-5xl">
                Cut one hour into{" "}
                <span className="text-gradient-studio">20 viral shorts</span> in
                minutes.
              </h1>
              <p className="max-w-md text-sm leading-relaxed text-zinc-400">
                Two-pass Gemini moment detection, face-tracked 9:16 framing,
                animated word-by-word captions, and zero-waste credit billing.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-2 gap-4">
              <motion.div
                animate={{ y: [0, -6, 0] }}
                transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }}
                className="studio-card-highlight rounded-2xl p-4"
              >
                <div className="flex items-center justify-between">
                  <Badge variant="amber">Exciting</Badge>
                  <ScoreRing score={97} size={40} />
                </div>
                <p className="mt-3 font-display text-sm font-bold text-white">
                  Phone-Shot Videos Beat $20K Rigs by 38%
                </p>
                <p className="mt-1 font-mono text-[11px] text-zinc-400">
                  03:04 – 03:43 · 1080p HD
                </p>
              </motion.div>

              <motion.div
                animate={{ y: [0, 6, 0] }}
                transition={{
                  duration: 6.5,
                  repeat: Infinity,
                  ease: "easeInOut",
                  delay: 0.6,
                }}
                className="studio-card mt-6 rounded-2xl p-4"
              >
                <div className="flex items-center justify-between">
                  <Badge variant="violet">Life Lesson</Badge>
                  <ScoreRing score={94} size={40} />
                </div>
                <p className="mt-3 font-display text-sm font-bold text-white">
                  Define Your Own Scoreboard Today
                </p>
                <p className="mt-1 font-mono text-[11px] text-zinc-400">
                  15:40 – 16:21 · Free 24h Edit
                </p>
              </motion.div>
            </div>
            <div className="filmstrip-edge mt-8 opacity-30" />
          </div>

          <div className="flex items-center justify-between font-mono text-xs text-zinc-500">
            <span>SUPABASE AUTH + RLS PROTECTED</span>
            <span>NO CREDIT CARD REQUIRED</span>
          </div>
        </div>

        {/* RIGHT: Glassmorphism Login / Sign Up Card */}
        <div className="flex flex-col items-center justify-center p-6 sm:p-10">
          <div className="w-full max-w-md">
            <div className="mb-8 flex items-center justify-between">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to home
              </Link>
              <div className="lg:hidden">
                <BrandLogo variant="full" size="sm" />
              </div>
            </div>

            <div className="gradient-border-box">
              <div className="rounded-[calc(1.125rem-1.5px)] bg-[#090b14]/98 p-6 sm:p-8">
                {verifyStep ? (
                  <div>
                    <div className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/15 text-violet-300">
                      <ShieldCheck className="h-5 w-5" />
                    </div>

                    <h2 className="font-display text-2xl font-bold tracking-tight text-white">
                      Check your email
                    </h2>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      Enter the 4-digit verification code we sent to{" "}
                      <span className="font-medium text-white">{verifyEmail}</span>{" "}
                      to unlock your 400 free monthly credits.
                    </p>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitVerificationCode();
                      }}
                      className="mt-6 space-y-5"
                    >
                      <div className="grid grid-cols-4 gap-3">
                        {otpDigits.map((digit, idx) => (
                          <input
                            key={idx}
                            ref={(el) => {
                              otpRefs.current[idx] = el;
                            }}
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            autoComplete={idx === 0 ? "one-time-code" : "off"}
                            maxLength={4}
                            aria-label={`Verification digit ${idx + 1}`}
                            value={digit}
                            onChange={(e) => handleOtpChange(idx, e.target.value)}
                            onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                            disabled={verifyingCode}
                            className="h-14 w-full rounded-xl border border-white/15 bg-black/60 text-center font-mono text-2xl font-bold text-white transition focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/40 disabled:opacity-50"
                          />
                        ))}
                      </div>

                      {error && (
                        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                          {error}
                        </div>
                      )}

                      {notice && (
                        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                          {notice}
                        </div>
                      )}

                      <MagneticButton className="w-full">
                        <Button
                          type="submit"
                          variant="gradient"
                          size="lg"
                          disabled={
                            verifyingCode || otpDigits.join("").length !== 4
                          }
                          className="w-full"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          {verifyingCode
                            ? "Verifying code..."
                            : "Verify & Enter Studio"}
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </MagneticButton>
                    </form>

                    <div className="mt-5 flex items-center justify-between text-xs text-zinc-400">
                      <button
                        type="button"
                        disabled={resendingCode || resendCooldown > 0}
                        onClick={() => void handleResendCode()}
                        className="inline-flex items-center gap-1.5 font-medium text-cyan-300 transition hover:text-cyan-200 disabled:cursor-not-allowed disabled:text-zinc-500"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${resendingCode ? "animate-spin" : ""}`}
                        />
                        {resendingCode
                          ? "Sending..."
                          : resendCooldown > 0
                            ? `Resend in ${resendCooldown}s`
                            : "Resend 4-digit code"}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setVerifyStep(false);
                          setError(null);
                          setNotice(null);
                        }}
                        className="text-zinc-400 transition hover:text-white"
                      >
                        Change email
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                {/* Mode Toggle Tabs */}
                <div className="grid grid-cols-2 rounded-xl border border-white/10 bg-black/50 p-1 text-xs font-semibold">
                  {(
                    [
                      { id: "signin", label: "Sign In" },
                      { id: "signup", label: "Create Account" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setMode(tab.id);
                        setError(null);
                        setNotice(null);
                      }}
                      className={`relative rounded-lg py-2 transition ${
                        mode === tab.id
                          ? "text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {mode === tab.id && (
                        <motion.span
                          layoutId="authTabPill"
                          className="absolute inset-0 rounded-lg bg-violet-500/25 ring-1 ring-violet-400/50"
                        />
                      )}
                      <span className="relative z-10">{tab.label}</span>
                    </button>
                  ))}
                </div>

                <h2 className="mt-6 font-display text-2xl font-bold tracking-tight text-white">
                  {mode === "signin"
                    ? "Welcome back to EarnyBee"
                    : "Claim 400 free monthly credits"}
                </h2>
                <p className="mt-1 text-xs text-zinc-400">
                  {mode === "signin"
                    ? "Sign in to access your projects, clips, and credit balance."
                    : "Verify your email after signing up to activate your 400 free monthly credits."}
                </p>

                {/* Google OAuth Button */}
                <Button
                  type="button"
                  variant="glass"
                  size="lg"
                  disabled={googleLoading}
                  onClick={() => void handleGoogleSignIn()}
                  className="mt-6 w-full"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.8-5.4 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.3 14.6 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12S6.7 21.6 12 21.6c6.9 0 9.6-4.8 9.6-7.3 0-.5-.1-.9-.1-1.3H12z"
                    />
                  </svg>
                  {googleLoading ? "Connecting Google..." : "Continue with Google"}
                </Button>

                <div className="my-5 flex items-center gap-3 text-[11px] uppercase tracking-wider text-zinc-500">
                  <span className="h-px flex-1 bg-white/10" />
                  <span>or email</span>
                  <span className="h-px flex-1 bg-white/10" />
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  {mode === "signup" && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="auth-first-name"
                          className="mb-1.5 block text-xs font-medium text-zinc-300"
                        >
                          First name
                        </label>
                        <div className="relative">
                          <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                          <Input
                            id="auth-first-name"
                            type="text"
                            required
                            autoComplete="given-name"
                            value={firstName}
                            onChange={(e) => setFirstName(e.target.value)}
                            placeholder="Alex"
                            className="pl-10"
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="auth-last-name"
                          className="mb-1.5 block text-xs font-medium text-zinc-300"
                        >
                          Last name
                        </label>
                        <div className="relative">
                          <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                          <Input
                            id="auth-last-name"
                            type="text"
                            required
                            autoComplete="family-name"
                            value={lastName}
                            onChange={(e) => setLastName(e.target.value)}
                            placeholder="Morgan"
                            className="pl-10"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="auth-email"
                      className="mb-1.5 block text-xs font-medium text-zinc-300"
                    >
                      Email address
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                      <Input
                        id="auth-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="creator@earnybee.com"
                        className="pl-10"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label
                        htmlFor="auth-password"
                        className="block text-xs font-medium text-zinc-300"
                      >
                        Password
                      </label>
                      {mode === "signin" && (
                        <Link
                          href={
                            email.trim()
                              ? `/forgot-password?email=${encodeURIComponent(email.trim().toLowerCase())}&next=${encodeURIComponent(nextPath)}`
                              : `/forgot-password?next=${encodeURIComponent(nextPath)}`
                          }
                          className="text-xs font-medium text-cyan-300 underline-offset-4 transition hover:text-cyan-200 hover:underline"
                        >
                          Forgot password?
                        </Link>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                      <Input
                        id="auth-password"
                        type={showPassword ? "text" : "password"}
                        required
                        minLength={8}
                        autoComplete={
                          mode === "signin" ? "current-password" : "new-password"
                        }
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="At least 8 characters"
                        className="pr-10 pl-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        aria-pressed={showPassword}
                        className="absolute top-1/2 right-3 -translate-y-1/2 rounded-md p-1 text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {mode === "signin" && (
                    <StudioCheckbox
                      checked={rememberMe}
                      onChange={setRememberMe}
                      className="p-2.5 text-xs"
                      label={
                        <span>
                          <span className="font-medium text-white">Remember me</span>
                          <span className="block text-[11px] text-zinc-400">
                            Stay signed in on this device until you sign out
                          </span>
                        </span>
                      }
                    />
                  )}

                  {error && (
                    <div className="space-y-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                      <div>{error}</div>
                      {unconfirmedLoginEmail && (
                        <button
                          type="button"
                          disabled={resendingCode}
                          onClick={() =>
                            void handleResendCode(unconfirmedLoginEmail)
                          }
                          className="inline-flex items-center gap-1.5 font-semibold text-amber-300 underline underline-offset-4 hover:text-amber-200 disabled:opacity-50"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          {resendingCode
                            ? "Sending 4-digit code..."
                            : "Send 4-digit verification code now"}
                        </button>
                      )}
                    </div>
                  )}

                  {notice && (
                    <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                      {notice}
                    </div>
                  )}

                  <MagneticButton className="w-full">
                    <Button
                      type="submit"
                      variant="gradient"
                      size="lg"
                      disabled={loading}
                      className="w-full"
                    >
                      <Sparkles className="h-4 w-4" />
                      {loading
                        ? mode === "signin"
                          ? "Signing in..."
                          : "Creating account..."
                        : mode === "signin"
                          ? "Enter EarnyBee Studio"
                          : "Create Free Account"}
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  </MagneticButton>
                </form>

                <div className="mt-5 flex flex-col items-center gap-2 text-center">
                  <Link
                    href={
                      email.trim()
                        ? `/verify-email?email=${encodeURIComponent(email.trim().toLowerCase())}&next=${encodeURIComponent(nextPath)}`
                        : `/verify-email?next=${encodeURIComponent(nextPath)}`
                    }
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-300 underline-offset-4 transition hover:text-violet-200 hover:underline"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Have a 4-digit code or need to verify email? →
                  </Link>
                  <Link
                    href="/dashboard"
                    className="text-xs font-medium text-zinc-400 underline-offset-4 transition hover:text-cyan-300 hover:underline"
                  >
                    Explore Studio Dashboard in preview mode →
                  </Link>
                </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <SecurityPinModal
        open={Boolean(pendingPinEmail)}
        email={pendingPinEmail ?? ""}
        title="Security PIN Required"
        subtitle="Enter your 4-digit security PIN to complete sign-in and open your EarnyBee Dashboard."
        confirmLabel="Verify PIN & Continue"
        dismissible
        onVerified={() => {
          if (pendingPinEmail) {
            markSecurityPinVerified(pendingPinEmail);
          }
          setPendingPinEmail(null);
          router.push(nextPath);
          router.refresh();
        }}
        onCancel={() => {
          void (async () => {
            clearSecurityPinVerification();
            clearRememberMePreference();
            const sb = createBrowserSupabaseClient();
            if (sb) {
              await sb.auth.signOut();
            }
            setPendingPinEmail(null);
          })();
        }}
      />
    </div>
  );
}
