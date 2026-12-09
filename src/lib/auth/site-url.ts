/**
 * Where password-recovery links are allowed to point.
 *
 * The reset email contains a link back to this app. If that link were built from the incoming Host header, a request
 * with a poisoned Host (or a proxy that forwards an attacker-chosen one) could make Supabase mail the user a link to
 * another domain, which would then receive their one-time recovery token. So the target is NEVER taken from a
 * header blindly:
 *
 *   SITE_URL              (server env, REQUIRED in production) the canonical https origin, e.g. https://app.example.com
 *   AUTH_ALLOWED_ORIGINS  (server env, optional) comma-separated extra origins that are also legitimate, e.g. the second
 *                         Vercel alias. Origins only, no paths.
 *   outside production the origins http://localhost:3000 and http://127.0.0.1:3000 are also allowed.
 *
 * The request's own origin is used only when it appears in that allow-list (so a user on the second alias gets a link
 * back to the alias they are actually on, which matters for the PKCE cookie); anything else falls back to SITE_URL.
 * With nothing configured in production the result is null and the caller must refuse to send the email.
 */

type Env = Record<string, string | undefined>;

export const RECOVERY_CALLBACK_PATH = "/auth/callback";

const DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** "https://Example.com/some/path?x=1" -> "https://example.com". null for anything that is not a plain http(s) origin. */
export function normalizeOrigin(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  // Plain http is only acceptable for a local dev server; a production link must be https.
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) return null;
  return url.origin;
}

export function allowedOrigins(env: Env = process.env): Set<string> {
  const out = new Set<string>();
  const site = normalizeOrigin(env.SITE_URL);
  if (site) out.add(site);
  for (const part of (env.AUTH_ALLOWED_ORIGINS ?? "").split(",")) {
    const o = normalizeOrigin(part);
    if (o) out.add(o);
  }
  if (env.NODE_ENV !== "production") for (const o of DEV_ORIGINS) out.add(o);
  return out;
}

/** The origin to put in a recovery link: the request origin if allow-listed, else SITE_URL, else (dev only) localhost, else null. */
export function resolveSiteOrigin(requestUrl: string, env: Env = process.env): string | null {
  const allow = allowedOrigins(env);
  const requestOrigin = normalizeOrigin(requestUrl);
  if (requestOrigin && allow.has(requestOrigin)) return requestOrigin;
  const site = normalizeOrigin(env.SITE_URL);
  if (site) return site;
  if (env.NODE_ENV !== "production") return DEV_ORIGINS[0];
  return null;
}

/** The redirectTo for resetPasswordForEmail, or null when no safe origin is configured. */
export function recoveryRedirectUrl(requestUrl: string, env: Env = process.env): string | null {
  const origin = resolveSiteOrigin(requestUrl, env);
  return origin ? `${origin}${RECOVERY_CALLBACK_PATH}` : null;
}
