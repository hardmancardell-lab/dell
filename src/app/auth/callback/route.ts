import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { handleRecoveryCallback } from "@/lib/auth/recovery-callback";
import { resolveSiteOrigin } from "@/lib/auth/site-url";

/**
 * Landing route for password-reset emails. Public: middleware lets it through without the site passcode cookie or a
 * Supabase session (the link may be opened on a device that has neither, and the gate redirect would lose the one-time
 * token). It reveals nothing: it only succeeds for a valid, unused recovery token. See src/lib/auth/recovery-callback.ts.
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const path = await handleRecoveryCallback(new URL(request.url), supabase.auth);
  // Redirect target built from the configured/allow-listed origin, not from the Host header.
  const origin = resolveSiteOrigin(request.url) ?? new URL(request.url).origin;
  const response = NextResponse.redirect(new URL(path, origin));
  response.headers.set("cache-control", "no-store");
  response.headers.set("referrer-policy", "no-referrer");
  return response;
}
