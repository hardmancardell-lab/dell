// @ts-nocheck
// Run: node --import ./scripts/ts-loader/register.mjs scripts/password-recovery.test.mts
// Offline tests for the forgot-password / reset-password flow: redirect-URL construction and allow-list, the neutral
// (no account enumeration) answer, rate limiting, the link-landing logic, and the user-facing error wording.
// Middleware public-path rows for the new routes live in scripts/access-middleware.test.mts (same table as every other path).
// No network and no Supabase: the Supabase call is injected as a fake.

let bad = 0;
const t = (name: string, ok: boolean, detail = "") => {
  if (!ok) bad++;
  console.log(ok ? "PASS" : "FAIL", name, ok ? "" : detail);
};

const SU = await import("../src/lib/auth/site-url.ts");
const MSG = await import("../src/lib/auth/messages.ts");
const FP = await import("../src/lib/auth/forgot-password.ts");
const CB = await import("../src/lib/auth/recovery-callback.ts");
const RL = await import("../src/lib/access/rate-limit.ts");

// ---------------------------------------------------------------- redirect URL construction and allow-list
{
  const prod = { NODE_ENV: "production", SITE_URL: "https://app.example.com", AUTH_ALLOWED_ORIGINS: "https://alias.example.com, https://evil.example.com/x?y=1, http://insecure.example.com" };
  t("normalizeOrigin strips path and query", SU.normalizeOrigin("https://App.Example.com/some/path?x=1") === "https://app.example.com");
  t("normalizeOrigin rejects non-http schemes", SU.normalizeOrigin("javascript:alert(1)") === null && SU.normalizeOrigin("ftp://a.com") === null);
  t("normalizeOrigin rejects plain http for a real host, accepts it for localhost", SU.normalizeOrigin("http://app.example.com") === null && SU.normalizeOrigin("http://localhost:3000/x") === "http://localhost:3000");
  t("normalizeOrigin rejects credentials in the URL", SU.normalizeOrigin("https://user:pw@app.example.com") === null);
  t("normalizeOrigin handles junk", SU.normalizeOrigin("") === null && SU.normalizeOrigin(undefined) === null && SU.normalizeOrigin("not a url") === null);

  t("allow-list = SITE_URL + AUTH_ALLOWED_ORIGINS (normalized), insecure entry dropped, no localhost in production", (() => {
    const a = SU.allowedOrigins(prod);
    return a.has("https://app.example.com") && a.has("https://alias.example.com") && a.has("https://evil.example.com") && !a.has("http://insecure.example.com") && !a.has("http://localhost:3000") && a.size === 3;
  })());
  t("allow-list includes localhost outside production", SU.allowedOrigins({ NODE_ENV: "development" }).has("http://localhost:3000"));

  t("request on the canonical origin: redirectTo uses it", SU.recoveryRedirectUrl("https://app.example.com/api/auth/forgot-password", prod) === "https://app.example.com/auth/callback");
  t("request on an allow-listed alias: redirectTo stays on that alias (PKCE cookie lives there)", SU.recoveryRedirectUrl("https://alias.example.com/api/auth/forgot-password", prod) === "https://alias.example.com/auth/callback");
  t("poisoned Host (not allow-listed) falls back to SITE_URL, never to the attacker", SU.recoveryRedirectUrl("https://attacker.test/api/auth/forgot-password", prod) === "https://app.example.com/auth/callback");
  t("look-alike hosts are not allow-listed", ["https://app.example.com.attacker.test", "https://xapp.example.com", "https://app.example.com:8443", "http://app.example.com"].every((u) => SU.recoveryRedirectUrl(u + "/x", prod) === "https://app.example.com/auth/callback"));
  t("production with nothing configured: null (caller must refuse)", SU.recoveryRedirectUrl("https://attacker.test/x", { NODE_ENV: "production" }) === null);
  t("development with nothing configured: localhost fallback, still never the request host", SU.recoveryRedirectUrl("https://attacker.test/x", { NODE_ENV: "development" }) === "http://localhost:3000/auth/callback");
  t("a garbage SITE_URL is ignored, not trusted", SU.recoveryRedirectUrl("https://attacker.test/x", { NODE_ENV: "production", SITE_URL: "javascript:alert(1)" }) === null);
  t("redirectTo path is exactly the callback route", SU.RECOVERY_CALLBACK_PATH === "/auth/callback");
}

// ---------------------------------------------------------------- forgot-password handler
{
  const env = { NODE_ENV: "production", SITE_URL: "https://app.example.com" };
  const req = (body: unknown, opts: { ip?: string; url?: string; raw?: string } = {}) =>
    new Request(opts.url ?? "https://app.example.com/api/auth/forgot-password", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": opts.ip ?? "203.0.113.1" },
      body: opts.raw ?? JSON.stringify(body),
    });
  const realError = console.error;
  console.error = () => {}; // the handler logs Supabase errors; keep test output clean

  // Fake Supabase: a known address succeeds, an unknown one returns an error (as it can when the mailer or the
  // per-user 60 s limit says no). Both must look identical to the caller.
  const calls: { email: string; redirectTo: string }[] = [];
  const mk = () => {
    calls.length = 0;
    return FP.createForgotPasswordHandler({
      env,
      async sendReset(email: string, redirectTo: string) {
        calls.push({ email, redirectTo });
        if (email === "known@example.com") return { error: null };
        if (email === "throws@example.com") throw new Error("network down");
        return { error: { code: "over_email_send_rate_limit", status: 429, message: "email rate limit exceeded" } };
      },
    });
  };

  {
    const post = mk();
    const known = await post(req({ email: "Known@Example.com " }, { ip: "198.51.100.1" }));
    const unknown = await post(req({ email: "nobody@example.com" }, { ip: "198.51.100.2" }));
    const thrown = await post(req({ email: "throws@example.com" }, { ip: "198.51.100.3" }));
    const kb = await known.text(), ub = await unknown.text(), tb = await thrown.text();
    t("known email: 200 with the neutral message", known.status === 200 && JSON.parse(kb).message === MSG.FORGOT_PASSWORD_NEUTRAL_MESSAGE, kb);
    t("unknown email (Supabase errors): byte-identical status and body to a known email", unknown.status === known.status && ub === kb, ub);
    t("Supabase call that throws: still the identical neutral answer", thrown.status === known.status && tb === kb, tb);
    t("neutral message says 'If an account exists'", /^If an account exists for that email, we sent a link/.test(MSG.FORGOT_PASSWORD_NEUTRAL_MESSAGE));
    t("response headers do not differ either (content-type, cache-control)", ["content-type", "cache-control"].every((h) => known.headers.get(h) === unknown.headers.get(h)) && known.headers.get("cache-control") === "no-store");
    t("email is trimmed and lower-cased before it reaches Supabase", calls[0].email === "known@example.com");
  }
  {
    const post = mk();
    await post(req({ email: "known@example.com" }, { url: "https://attacker.test/api/auth/forgot-password", ip: "198.51.100.10" }));
    t("poisoned request host: redirectTo handed to Supabase is the configured origin", calls[0].redirectTo === "https://app.example.com/auth/callback", calls[0]?.redirectTo);
  }
  {
    const post = mk();
    const bads = await Promise.all([
      post(req({ email: "not-an-email" }, { ip: "192.0.2.1" })),
      post(req({}, { ip: "192.0.2.2" })),
      post(req({ email: 42 }, { ip: "192.0.2.3" })),
      post(req(null, { raw: "{not json", ip: "192.0.2.4" })),
      post(req({ email: "a".repeat(260) + "@example.com" }, { ip: "192.0.2.5" })),
    ]);
    t("malformed / missing / non-string / overlong email: 400, nothing sent", bads.every((r) => r.status === 400) && calls.length === 0, bads.map((r) => r.status).join(","));
    const big = await post(req(null, { raw: JSON.stringify({ email: "x@example.com", pad: "y".repeat(5000) }), ip: "192.0.2.6" }));
    t("oversized body: 413, nothing sent", big.status === 413 && calls.length === 0);
  }
  {
    const post = mk();
    const out = [];
    for (let i = 0; i < 7; i++) out.push(await post(req({ email: `u${i}@example.com` }, { ip: "192.0.2.50" })));
    t("per-IP limit: first 5 requests pass, then 429 with Retry-After", out.slice(0, 5).every((r) => r.status === 200) && out[5].status === 429 && out[6].status === 429 && Number(out[5].headers.get("retry-after")) >= 1, out.map((r) => r.status).join(","));
    const other = await post(req({ email: "fresh@example.com" }, { ip: "192.0.2.51" }));
    t("per-IP limit does not affect a different IP", other.status === 200);
  }
  {
    const post = mk();
    const bodies = [];
    for (let i = 0; i < 5; i++) {
      const r = await post(req({ email: "victim@example.com" }, { ip: `192.0.2.${100 + i}` })); // distinct IPs: only the per-email cap can bite
      bodies.push({ status: r.status, text: await r.text() });
    }
    const sentToVictim = calls.filter((c) => c.email === "victim@example.com").length;
    t("per-email cap: at most 3 emails per hour are actually requested for one address", sentToVictim === 3, String(sentToVictim));
    t("per-email cap: over-cap requests still get the identical neutral answer (not a 429)", bodies.every((b) => b.status === 200 && b.text === bodies[0].text));
  }
  {
    const post = FP.createForgotPasswordHandler({ env: { NODE_ENV: "production" }, async sendReset() { calls.push({ email: "x", redirectTo: "x" }); return { error: null }; } });
    calls.length = 0;
    const r = await post(req({ email: "known@example.com" }, { ip: "192.0.2.200" }));
    t("production without SITE_URL: 503 and no email is requested (no link built from the Host header)", r.status === 503 && calls.length === 0, String(r.status));
  }
  {
    // Injected limiters prove the handler really uses the shared SlidingWindowLimiter pattern.
    const ipLimiter = new RL.SlidingWindowLimiter(1, 60_000);
    const post = FP.createForgotPasswordHandler({ env, ipLimiter, async sendReset() { return { error: null }; } });
    const a = await post(req({ email: "a@example.com" }, { ip: "192.0.2.210" }));
    const b = await post(req({ email: "b@example.com" }, { ip: "192.0.2.210" }));
    t("injected SlidingWindowLimiter(1) is honoured: second hit is 429", a.status === 200 && b.status === 429);
  }
  console.error = realError;
}

// ---------------------------------------------------------------- link landing (/auth/callback logic)
{
  const calls: string[] = [];
  const auth = (opts: { exchangeError?: boolean; verifyError?: boolean; throws?: boolean } = {}) => ({
    async exchangeCodeForSession(code: string) { calls.push("exchange:" + code); if (opts.throws) throw new Error("x"); return { error: opts.exchangeError ? { message: "invalid flow state" } : null }; },
    async verifyOtp(p: { type: string; token_hash: string }) { calls.push(`verify:${p.type}:${p.token_hash}`); if (opts.throws) throw new Error("x"); return { error: opts.verifyError ? { message: "Token has expired or is invalid" } : null }; },
  });
  const run = (qs: string, a = auth()) => { calls.length = 0; return CB.handleRecoveryCallback(new URL("https://app.example.com/auth/callback" + qs), a); };

  t("PKCE ?code: exchanged, then /reset-password", (await run("?code=abc")) === "/reset-password" && calls[0] === "exchange:abc");
  t("?token_hash&type=recovery: verifyOtp(recovery), then /reset-password", (await run("?token_hash=h1&type=recovery")) === "/reset-password" && calls[0] === "verify:recovery:h1");
  t("token_hash with a different type is refused without calling Supabase", (await run("?token_hash=h1&type=signup")) === "/reset-password?error=invalid" && calls.length === 0);
  t("token_hash without a type is refused", (await run("?token_hash=h1")) === "/reset-password?error=invalid" && calls.length === 0);
  t("expired/used code: /reset-password?error=expired", (await run("?code=abc", auth({ exchangeError: true }))) === "/reset-password?error=expired");
  t("expired/used token_hash: /reset-password?error=expired", (await run("?token_hash=h&type=recovery", auth({ verifyError: true }))) === "/reset-password?error=expired");
  t("Supabase-reported error params (otp_expired): expired, no exchange attempted", (await run("?error=access_denied&error_code=otp_expired&error_description=x")) === "/reset-password?error=expired" && calls.length === 0);
  t("nothing usable in the URL: invalid", (await run("")) === "/reset-password?error=invalid" && calls.length === 0);
  t("a throwing Supabase client degrades to expired, not a 500", (await run("?code=abc", auth({ throws: true }))) === "/reset-password?error=expired");
  t("absurdly long code/token_hash refused", (await run("?code=" + "a".repeat(5000))) === "/reset-password?error=invalid" && (await run("?token_hash=" + "a".repeat(5000) + "&type=recovery")) === "/reset-password?error=invalid");
  t("no open redirect: ?next= / ?redirect_to= are ignored, outcome is always a fixed /reset-password path", /^\/reset-password(\?error=(expired|invalid))?$/.test(await run("?code=abc&next=https://evil.test&redirect_to=https://evil.test")));
}

// ---------------------------------------------------------------- error-message mapping
{
  const a = MSG.loginErrorView({ message: "Invalid login credentials", code: "invalid_credentials", status: 400 });
  t("login: invalid credentials says email or password is wrong and offers forgot-password", /email or password is wrong/i.test(a.message) && a.action === "forgot-password", JSON.stringify(a));
  t("login: invalid credentials is matched by message alone too (older error shape)", MSG.loginErrorView({ message: "Invalid login credentials" }).action === "forgot-password");
  const b = MSG.loginErrorView({ message: "Email not confirmed", code: "email_not_confirmed" });
  t("login: email not confirmed says so and tells the user how to get help", /not been confirmed/i.test(b.message) && /spam/i.test(b.message) && /site owner/i.test(b.message) && b.action === "contact-owner", JSON.stringify(b));
  t("login: rate limit wording", /too many attempts/i.test(MSG.loginErrorView({ message: "Request rate limit reached", status: 429 }).message));
  t("login: unknown errors keep Supabase's own message", MSG.loginErrorView({ message: "Database error" }).message === "Database error");
  t("login: null/empty error gives a generic message", MSG.loginErrorView(null).message === "Something went wrong." && MSG.loginErrorView({}).message === "Something went wrong.");
  t("login: the credentials message does not reveal whether the email exists", !/no account|not found|does not exist/i.test(a.message));

  const e1 = MSG.resetPasswordErrorView({ name: "AuthSessionMissingError", message: "Auth session missing!" });
  t("reset: missing session = expired link", e1.expired === true && /expired or was already used/i.test(e1.message));
  const e2 = MSG.resetPasswordErrorView({ code: "same_password", message: "New password should be different from the old password." });
  t("reset: same password is explained, link not marked expired", e2.expired === false && /differ/i.test(e2.message));
  const e3 = MSG.resetPasswordErrorView({ code: "weak_password", message: "Password should be at least 8 characters." });
  t("reset: weak password passes Supabase's specific message through", e3.expired === false && e3.message === "Password should be at least 8 characters.");
  t("reset: rate limit", /too many attempts/i.test(MSG.resetPasswordErrorView({ status: 429, message: "rate limit" }).message));

  t("password rule matches signup (6)", MSG.MIN_PASSWORD_LENGTH === 6);
  t("validateNewPassword: too short", MSG.validateNewPassword("12345", "12345") !== null);
  t("validateNewPassword: mismatch", /do not match/.test(MSG.validateNewPassword("abcdef", "abcdeg") ?? ""));
  t("validateNewPassword: ok", MSG.validateNewPassword("abcdef", "abcdef") === null);
}

if (bad) {
  console.log(`\n${bad} check(s) failed`);
  process.exit(1);
}
console.log("\nAll password-recovery checks passed");
