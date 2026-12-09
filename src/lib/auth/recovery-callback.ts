/**
 * Logic of GET /auth/callback, the page a password-reset email lands on.
 *
 * This project uses @supabase/ssr, whose browser and server clients both default to the PKCE flow. Two link shapes
 * therefore reach this route, and both are handled:
 *
 *   ?code=...                          Supabase's default email link (it verifies the token on its own server, then
 *                                      redirects here with a one-time code). Exchanging the code needs the PKCE
 *                                      verifier cookie that /api/auth/forgot-password set in the SAME browser, so this
 *                                      shape fails if the user opens the email on another device or browser.
 *   ?token_hash=...&type=recovery      The recommended email-template shape (see the owner steps). verifyOtp needs no
 *                                      verifier cookie, so it works from any device.
 *
 * On success the session cookie has been written by the Supabase server client and the user is sent to
 * /reset-password. On any failure they are sent to /reset-password?error=..., which explains the problem and links
 * back to /forgot-password. The destination is fixed in code; there is deliberately NO `next` parameter, so this route
 * cannot be used as an open redirect.
 */

export interface RecoveryAuth {
  exchangeCodeForSession(code: string): Promise<{ error: { message?: string; code?: string } | null }>;
  verifyOtp(params: { type: "recovery"; token_hash: string }): Promise<{ error: { message?: string; code?: string } | null }>;
}

export type RecoveryOutcome = "/reset-password" | "/reset-password?error=expired" | "/reset-password?error=invalid";

const MAX_TOKEN = 2048;

export async function handleRecoveryCallback(url: URL, auth: RecoveryAuth): Promise<RecoveryOutcome> {
  const p = url.searchParams;

  // Supabase reports a spent or expired link as ?error=access_denied&error_code=otp_expired (PKCE) before our code runs.
  if (p.get("error") || p.get("error_code")) return "/reset-password?error=expired";

  const tokenHash = p.get("token_hash");
  const code = p.get("code");

  try {
    if (tokenHash) {
      if (p.get("type") !== "recovery" || tokenHash.length > MAX_TOKEN) return "/reset-password?error=invalid";
      const { error } = await auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
      return error ? "/reset-password?error=expired" : "/reset-password";
    }
    if (code) {
      if (code.length > MAX_TOKEN) return "/reset-password?error=invalid";
      const { error } = await auth.exchangeCodeForSession(code);
      return error ? "/reset-password?error=expired" : "/reset-password";
    }
  } catch {
    return "/reset-password?error=expired";
  }
  return "/reset-password?error=invalid";
}
