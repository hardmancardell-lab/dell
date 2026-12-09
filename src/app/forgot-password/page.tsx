"use client";

import { useState } from "react";
import Link from "next/link";
import { FORGOT_PASSWORD_NEUTRAL_MESSAGE } from "@/lib/auth/messages";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setSent(true);
      } else {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? "Something went wrong.");
      }
    } catch {
      setError("Something went wrong.");
    } finally {
      setSubmitting(false);
    }
  }

  if (sent) {
    return (
      <div className="min-h-screen bg-zinc-50 dark:bg-black flex items-center justify-center px-6">
        <div className="w-full max-w-xs text-center" role="status">
          <h1 className="text-sm font-semibold mb-2">Check your email</h1>
          <p className="text-xs text-zinc-500">{FORGOT_PASSWORD_NEUTRAL_MESSAGE}</p>
          <p className="text-xs text-zinc-500 mt-3">
            <Link href="/login" className="underline">Back to sign in</Link>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-black flex items-center justify-center px-6">
      <form onSubmit={submit} className="w-full max-w-xs flex flex-col gap-3">
        <h1 className="text-sm font-semibold text-center mb-2">Reset your password</h1>
        <p className="text-xs text-center text-zinc-500">Enter your email and we will send you a link to choose a new password.</p>
        <label htmlFor="forgot-email" className="sr-only">Email</label>
        <input
          id="forgot-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email"
          autoComplete="email"
          autoFocus
          required
          className="w-full text-sm border border-zinc-300 dark:border-zinc-700 rounded px-3 py-2 bg-transparent"
        />
        {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400 text-center">{error}</p>}
        <button
          type="submit"
          disabled={submitting || !email}
          className="text-sm px-3 py-2 rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-50"
        >
          {submitting ? "Sending…" : "Send reset link"}
        </button>
        <p className="text-xs text-center text-zinc-500">
          Remembered it? <Link href="/login" className="underline">Sign in</Link>
        </p>
      </form>
    </div>
  );
}
