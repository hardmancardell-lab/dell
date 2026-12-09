"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { MIN_PASSWORD_LENGTH, resetPasswordErrorView, validateNewPassword } from "@/lib/auth/messages";

type Phase = "checking" | "ready" | "expired" | "done";

function ResetPasswordForm() {
  const params = useSearchParams();
  const linkError = params.get("error"); // set by /auth/callback: "expired" | "invalid"
  const [phase, setPhase] = useState<Phase>(linkError ? "expired" : "checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // /auth/callback has already turned the emailed link into a session cookie; confirm it is really there.
  useEffect(() => {
    if (linkError) return;
    let cancelled = false;
    createClient()
      .auth.getUser()
      .then(({ data }) => {
        if (!cancelled) setPhase(data.user ? "ready" : "expired");
      })
      .catch(() => {
        if (!cancelled) setPhase("expired");
      });
    return () => {
      cancelled = true;
    };
  }, [linkError]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = validateNewPassword(password, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const supabase = createClient();
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        const view = resetPasswordErrorView(updateError);
        if (view.expired) setPhase("expired");
        else setError(view.message);
      } else {
        // The new password is set; end any other signed-in sessions (someone who knew the old password). Best effort.
        await supabase.auth.signOut({ scope: "others" }).catch(() => {});
        setPhase("done");
      }
    } catch {
      setError("Something went wrong.");
    } finally {
      setSubmitting(false);
    }
  }

  if (phase === "checking") {
    return (
      <div className="w-full max-w-xs text-center" role="status">
        <p className="text-xs text-zinc-500">Checking your reset link…</p>
      </div>
    );
  }

  if (phase === "expired") {
    return (
      <div className="w-full max-w-xs text-center" role="alert">
        <h1 className="text-sm font-semibold mb-2">This link no longer works</h1>
        <p className="text-xs text-zinc-500">
          Reset links expire after a short time and can only be used once. If you opened it on another device, or clicked it twice, request a new one.
        </p>
        <p className="text-xs text-zinc-500 mt-3">
          <Link href="/forgot-password" className="underline">Get a new reset link</Link>
          {" · "}
          <Link href="/login" className="underline">Sign in</Link>
        </p>
      </div>
    );
  }

  if (phase === "done") {
    return (
      <div className="w-full max-w-xs text-center" role="status">
        <h1 className="text-sm font-semibold mb-2">Password updated</h1>
        <p className="text-xs text-zinc-500">You are signed in with your new password.</p>
        <p className="text-xs text-zinc-500 mt-3">
          <Link href="/" className="underline">Continue to the app</Link>
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="w-full max-w-xs flex flex-col gap-3">
      <h1 className="text-sm font-semibold text-center mb-2">Choose a new password</h1>
      <label htmlFor="new-password" className="sr-only">New password</label>
      <input
        id="new-password"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={`New password (min ${MIN_PASSWORD_LENGTH} characters)`}
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        autoFocus
        required
        className="w-full text-sm border border-zinc-300 dark:border-zinc-700 rounded px-3 py-2 bg-transparent"
      />
      <label htmlFor="confirm-password" className="sr-only">Confirm new password</label>
      <input
        id="confirm-password"
        type="password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        placeholder="Confirm new password"
        autoComplete="new-password"
        required
        className="w-full text-sm border border-zinc-300 dark:border-zinc-700 rounded px-3 py-2 bg-transparent"
      />
      {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400 text-center">{error}</p>}
      <button
        type="submit"
        disabled={submitting || password.length < MIN_PASSWORD_LENGTH || !confirm}
        className="text-sm px-3 py-2 rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-50"
      >
        {submitting ? "Saving…" : "Set new password"}
      </button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-black flex items-center justify-center px-6">
      <Suspense fallback={null}>
        <ResetPasswordForm />
      </Suspense>
    </div>
  );
}
