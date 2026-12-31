// Counter auto sign-in after the main computer's IP changes
// (owner Dec 19, 2026).
//
// The session cookie is host-only (no domain attribute), so when
// the router gives the main computer a new LAN IP the counter
// opens a NEW origin (http://192.168.1.15:3100) where the old
// origin's cookie is never sent. The counter then lands on the
// login page even though this computer signed in before and its
// username + password are saved in Windows secure storage
// (offlineSavedLogin bridge) — until now only prefilled, so the
// cashier had to press Login (and the screen read as "stuck").
//
// Auto sign-in fires exactly once, and only when every guard
// holds. Fail closed on any doubt — the prefilled form is always
// the fallback, exactly as before:
//
//   * desktop bridge present AND it reports this computer's role
//     is "counter" (the main/owner computer never auto sign-in;
//     an older desktop app that does not report a role also never
//     does — prefill only, as today);
//   * this login page is the counter's PRIMARY tab — a tab the
//     user opened by hand (marked cc_primary_tab=0 by the
//     desktop shell) never auto sign-in, so any other ID can
//     sign in there with its own separate session (owner
//     Dec 31, 2026);
//   * the page origin is the main computer on the shop LAN
//     (private IP / .local), never localhost (that is the main
//     computer itself) and never a public web host;
//   * saved username + password both present;
//   * the session probe on THIS origin answered "signed out"
//     (401). If a session is already alive here, auto sign-in
//     must not run — a fresh login would clash with this very
//     device's own single-login claim (409). If the probe could
//     not reach the main computer, do not fire into the dark.
//   * not already attempted on this page, and no failed auto
//     attempt earlier in this app session for this username
//     (wrong saved password / 409 already-logged-in must show
//     the plain message once, never loop);
//   * the user did not deliberately sign out in this app session
//     — Logout must stay logged out so another account can sign
//     in on this counter; auto sign-in is for a lost session
//     (IP change / expiry), never against the cashier's choice.
//
// The login itself is the normal login: same single-login claim
// (409 guard), same PIN step afterwards. Nothing is bypassed.

export type SessionProbe = "signed-in" | "signed-out" | "unreachable" | "unknown";

export type AutoSignInBlockReason =
  | "no-bridge"
  | "not-counter-role"
  | "extra-tab"
  | "not-lan-main-origin"
  | "no-saved-login"
  | "session-alive"
  | "session-unknown"
  | "already-attempted"
  | "failed-before"
  | "deliberate-sign-out";

export type AutoSignInDecision =
  | { ok: true }
  | { ok: false; reason: AutoSignInBlockReason };

/** Is this hostname the main computer reached over the shop LAN?
 *  Private IPv4 or a .local name. Loopback is the main computer
 *  itself (owner sign-in there stays manual, always). */
export function isLanMainHostname(hostname: string): boolean {
  const h = String(hostname || "").trim().toLowerCase();
  if (!h || h === "localhost" || h === "::1") return false;
  if (/^127\./.test(h)) return false;
  if (h.endsWith(".local")) return true;
  return (
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

export function decideCounterAutoSignIn(args: {
  hasBridge: boolean;
  /** Computer role reported by the desktop bridge; null/undefined
   *  from an older desktop app that does not report it. */
  role: string | null | undefined;
  /** Which desktop tab this login page is rendered in (owner
   *  Dec 31, 2026): "primary" is the counter's own tab, "extra"
   *  a tab the user opened by hand, null when the desktop app
   *  does not mark tabs (older builds — legacy behaviour). Auto
   *  sign-in belongs to the primary tab alone: an extra tab is
   *  where another ID signs in with its own session, and the
   *  saved counter login must never hijack it. */
  tabKind?: "primary" | "extra" | null;
  hostname: string;
  savedUsername: string | null | undefined;
  savedPassword: string | null | undefined;
  sessionProbe: SessionProbe;
  alreadyAttempted: boolean;
  failedBefore: boolean;
  deliberateSignOut: boolean;
}): AutoSignInDecision {
  if (!args.hasBridge) return { ok: false, reason: "no-bridge" };
  if (args.role !== "counter") return { ok: false, reason: "not-counter-role" };
  if (args.tabKind === "extra") return { ok: false, reason: "extra-tab" };
  if (!isLanMainHostname(args.hostname)) {
    return { ok: false, reason: "not-lan-main-origin" };
  }
  if (!args.savedUsername || !args.savedPassword) {
    return { ok: false, reason: "no-saved-login" };
  }
  if (args.sessionProbe === "signed-in") {
    return { ok: false, reason: "session-alive" };
  }
  if (args.sessionProbe !== "signed-out") {
    return { ok: false, reason: "session-unknown" };
  }
  if (args.alreadyAttempted) return { ok: false, reason: "already-attempted" };
  if (args.failedBefore) return { ok: false, reason: "failed-before" };
  if (args.deliberateSignOut) {
    return { ok: false, reason: "deliberate-sign-out" };
  }
  return { ok: true };
}

/** sessionStorage key remembering a failed auto attempt for this
 *  username in this app session, so reloads never loop on a wrong
 *  saved password or a 409. Cleared by a successful manual login
 *  (the saved password is then the proven one). */
export function autoSignInFailedKey(username: string): string {
  return `asantech.autoSignIn.failed.${username.trim().toLowerCase()}`;
}

/** sessionStorage key set by the Logout button (AppShell) before
 *  landing on /login, cleared by a successful manual login. */
export const AUTO_SIGN_IN_SIGNED_OUT_KEY = "asantech.autoSignIn.signedOut";
