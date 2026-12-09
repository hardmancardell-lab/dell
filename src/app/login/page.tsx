"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { loginErrorView, type LoginErrorView } from "@/lib/auth/messages";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<LoginErrorView | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const supabase = createClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
      if (signInError) {
        setError(loginErrorView(signInError));
      } else {
        window.location.href = "/";
      }
    } catch {
      setError({ message: "Something went wrong.", action: null });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-black flex items-center justify-center px-6">
      <form onSubmit={submit} className="w-full max-w-xs flex flex-col gap-3">
        <h1 className="text-sm font-semibold text-center mb-2">Sign in</h1>
        <label htmlFor="login-email" className="sr-only">Email</label>
        <input
          id="login-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email"
          autoComplete="email"
          autoFocus
          className="w-full text-sm border border-zinc-300 dark:border-zinc-700 rounded px-3 py-2 bg-transparent"
        />
        <label htmlFor="login-password" className="sr-only">Password</label>
        <input
          id="login-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          autoComplete="current-password"
          className="w-full text-sm border border-zinc-300 dark:border-zinc-700 rounded px-3 py-2 bg-transparent"
        />
        <p className="text-xs text-right text-zinc-500 -mt-1">
          <Link href="/forgot-password" className="underline">Forgot password?</Link>
        </p>
        {error && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400 text-center">
            {error.message}
            {error.action === "forgot-password" && (
              <>
                {" "}
                <Link href="/forgot-password" className="underline">Reset your password</Link>
              </>
            )}
          </p>
        )}
        <button
          type="submit"
          disabled={submitting || !email || !password}
          className="text-sm px-3 py-2 rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-50"
        >
          {submitting ? "Signing in…" : "Sign in"}
        </button>
        <p className="text-xs text-center text-zinc-500">
          No account? <Link href="/signup" className="underline">Create one</Link>
        </p>
      </form>
    </div>
  );
}
