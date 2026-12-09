import { clientIp, SlidingWindowLimiter, tooManyRequests } from "@/lib/access/rate-limit";
import { FORGOT_PASSWORD_NEUTRAL_MESSAGE } from "@/lib/auth/messages";
import { recoveryRedirectUrl } from "@/lib/auth/site-url";

/**
 * Logic of POST /api/auth/forgot-password, separated from the route file so it can be tested without Next's request
 * scope or a live Supabase (the route injects the real Supabase call; tests inject a fake).
 *
 * Why a server route instead of calling supabase.auth.resetPasswordForEmail straight from the browser:
 *   - the redirect target must come from configuration, not from whatever origin the caller claims (see site-url.ts);
 *   - it lets us rate-limit per IP and per email, which matters twice over: it stops someone using this form to flood a
 *     stranger's inbox, and Supabase's shared mailer allows only a couple of emails an hour in total, so a flood would
 *     also starve real resets;
 *   - every valid request gets the SAME answer. Supabase itself answers differently for some cases (for example it
 *     refuses a second request for the same user within 60 seconds), which would reveal which emails are registered.
 *     Here every Supabase error is swallowed (logged without the address) and the reply stays neutral.
 */

export interface ResetSendResult {
  error: { message?: string; code?: string; status?: number } | null;
}

export interface ForgotPasswordDeps {
  /** Calls supabase.auth.resetPasswordForEmail(email, { redirectTo }) with a cookie-backed server client (stores the PKCE verifier). */
  sendReset: (email: string, redirectTo: string) => Promise<ResetSendResult>;
  env?: Record<string, string | undefined>;
  ipLimiter?: SlidingWindowLimiter;
  emailLimiter?: SlidingWindowLimiter;
}

const MAX_BODY_BYTES = 2 * 1024;
const MAX_EMAIL = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NO_STORE = { "cache-control": "no-store" };

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...NO_STORE, ...extra } });
}

export function createForgotPasswordHandler(deps: ForgotPasswordDeps) {
  // Best-effort, per instance (see rate-limit.ts). 5 requests / 15 min per IP; 3 / hour per email address.
  const ipLimiter = deps.ipLimiter ?? new SlidingWindowLimiter(5, 15 * 60_000);
  const emailLimiter = deps.emailLimiter ?? new SlidingWindowLimiter(3, 60 * 60_000);

  return async function POST(request: Request): Promise<Response> {
    const ipDecision = ipLimiter.hit(clientIp(request));
    if (!ipDecision.allowed) return tooManyRequests(ipDecision, "Too many requests. Please try again later.");

    const raw = await request.text().catch(() => "");
    if (raw.length > MAX_BODY_BYTES) return json({ error: "Request too large." }, 413);
    let body: { email?: unknown } | null = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > MAX_EMAIL || !EMAIL_SHAPE.test(email)) {
      return json({ error: "Enter a valid email address." }, 400);
    }

    const redirectTo = recoveryRedirectUrl(request.url, deps.env ?? process.env);
    if (!redirectTo) {
      console.error("forgot-password: SITE_URL is not configured, refusing to build a recovery link from request headers.");
      return json({ error: "Password reset is not set up yet. Please contact the site owner." }, 503);
    }

    const neutral = () => json({ ok: true, message: FORGOT_PASSWORD_NEUTRAL_MESSAGE }, 200);

    // Over the per-email cap: do not send, but answer exactly as if we had (a 429 here would be a different answer for a
    // different address and nobody learns anything from the cap itself).
    if (!emailLimiter.hit(email).allowed) return neutral();

    try {
      const { error } = await deps.sendReset(email, redirectTo);
      if (error) console.error("forgot-password: Supabase returned an error", { code: error.code, status: error.status });
    } catch (e) {
      console.error("forgot-password: send failed", e instanceof Error ? e.name : "unknown");
    }
    return neutral();
  };
}
