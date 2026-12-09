import { createClient } from "@/lib/supabase/server";
import { createForgotPasswordHandler } from "@/lib/auth/forgot-password";

/**
 * Public (reachable signed out; behind the site passcode gate like /login). See src/lib/auth/forgot-password.ts for
 * the rules: configured redirect origin, rate limits, identical answer for every valid request.
 */
export const POST = createForgotPasswordHandler({
  async sendReset(email, redirectTo) {
    const supabase = await createClient();
    return supabase.auth.resetPasswordForEmail(email, { redirectTo });
  },
});
