/** User-facing wording for Supabase Auth errors, plus the shared password rule. Pure, so it is unit-tested offline. */

/** Same minimum as /signup (the input there says "min 6 characters"). Supabase may enforce a stricter project-level rule; its message is shown if so. */
export const MIN_PASSWORD_LENGTH = 6;

export interface AuthErrorLike {
  message?: string;
  code?: string;
  name?: string;
  status?: number;
}

export type LoginErrorAction = "forgot-password" | "contact-owner" | null;

export interface LoginErrorView {
  message: string;
  /** Which helper the login page should show next to the message. */
  action: LoginErrorAction;
}

function text(e: AuthErrorLike): string {
  return `${e.code ?? ""} ${e.message ?? ""}`.toLowerCase();
}

export function loginErrorView(error: AuthErrorLike | null | undefined): LoginErrorView {
  if (!error) return { message: "Something went wrong.", action: null };
  const t = text(error);
  if (error.code === "invalid_credentials" || t.includes("invalid login credentials")) {
    return { message: "That email or password is wrong.", action: "forgot-password" };
  }
  if (error.code === "email_not_confirmed" || t.includes("email not confirmed")) {
    return {
      message:
        "Your email address has not been confirmed yet. Check your inbox (and spam folder) for the confirmation email. If it never arrived, ask the site owner to confirm your account.",
      action: "contact-owner",
    };
  }
  if (error.status === 429 || t.includes("rate limit") || t.includes("too many")) {
    return { message: "Too many attempts. Please wait a few minutes and try again.", action: null };
  }
  return { message: error.message || "Something went wrong.", action: null };
}

export interface ResetErrorView {
  message: string;
  /** True when the recovery session is missing or the link is spent: the page should offer a new link. */
  expired: boolean;
}

/** Error from supabase.auth.updateUser({ password }) on the reset page. */
export function resetPasswordErrorView(error: AuthErrorLike | null | undefined): ResetErrorView {
  if (!error) return { message: "Something went wrong.", expired: false };
  const t = text(error);
  if (error.name === "AuthSessionMissingError" || t.includes("auth session missing") || t.includes("session_not_found") || t.includes("jwt expired")) {
    return { message: "This reset link has expired or was already used.", expired: true };
  }
  if (error.code === "same_password" || t.includes("different from the old password")) {
    return { message: "Choose a password you have not used before. The new one must differ from the current one.", expired: false };
  }
  if (error.code === "weak_password" || t.includes("password should") || t.includes("weak")) {
    return { message: error.message || `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, expired: false };
  }
  if (error.status === 429 || t.includes("rate limit")) {
    return { message: "Too many attempts. Please wait a few minutes and try again.", expired: false };
  }
  return { message: error.message || "Something went wrong.", expired: false };
}

/** Client-side check before calling updateUser. Returns an error string, or null when the pair is acceptable. */
export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password !== confirm) return "The two passwords do not match.";
  return null;
}

/** Shown on /forgot-password after EVERY valid request, whether or not the email has an account (no account enumeration). */
export const FORGOT_PASSWORD_NEUTRAL_MESSAGE =
  "If an account exists for that email, we sent a link to reset your password. It can take a few minutes; check your spam folder too.";
