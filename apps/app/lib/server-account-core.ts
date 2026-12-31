// Server account — pure rules (owner Dec 31, 2026; migration 268).
//
// Candela-style "Server" login: on the main computer one separate
// account exists only to keep the server running and to watch it.
// It holds no permission, lands on a single read-only "Server"
// page, and may sign in ONLY inside the offline app on the main
// computer itself — the live web and every counter computer refuse
// it. This module is the pure decision layer (no DB, no Next), so
// the login route, the app proxy gate and the unit tests all read
// the same rules. The flag itself lives on the user row
// (users.is_server_account) — never a role, never a permission
// tick, so it cannot be granted or widened from the Users screen.

/** Where the Server page lives — the account's only screen. */
export const SERVER_PAGE_PATH = "/server";

/** Plain-English refusal when the Server account tries to sign in
 *  anywhere except the offline app on the main computer. */
export const SERVER_LOGIN_REFUSAL =
  "The Server account can only sign in on the main computer, in the offline app.";

/** Plain-English refusal when a Server-account session calls any
 *  API outside its own Server page APIs. */
export const SERVER_API_REFUSAL =
  "The Server account can only use the Server page.";

/**
 * The place a login request is coming from, reduced to the facts
 * the rule needs. `offlinePos` is the offline desktop server
 * marker (OFFLINE_POS=1, set only by the offline launcher — the
 * live web never carries it). `loopbackHost` means the request was
 * addressed to this very computer (127.0.0.1 / localhost / [::1]).
 * `forwardedFor` means a proxy/LAN hop touched the request.
 * `remoteAddress` is the client address the desktop counter gate
 * stamps on every request it proxies (x-cc-remote-address): the
 * gate overwrites any incoming value with the real socket
 * address, so a counter computer cannot forge it — it is the one
 * witness that actually saw where the request came from.
 */
export interface ServerLoginPlace {
  offlinePos: boolean;
  loopbackHost: boolean;
  forwardedFor: boolean;
  /** Gate-stamped client address, or null when no gate proxied
   *  this request (direct connection to the app). */
  remoteAddress: string | null;
}

/** Read the place facts from a header getter + the process env. */
export function serverLoginPlaceFromRequest(
  getHeader: (name: string) => string | null,
  env: { OFFLINE_POS?: string } = process.env as { OFFLINE_POS?: string },
): ServerLoginPlace {
  const host = (getHeader("host") ?? "").toLowerCase();
  const remote = (getHeader("x-cc-remote-address") ?? "").trim();
  return {
    offlinePos: env.OFFLINE_POS === "1",
    loopbackHost:
      host.startsWith("127.0.0.1") ||
      host.startsWith("localhost") ||
      host.startsWith("[::1]"),
    forwardedFor: Boolean(getHeader("x-forwarded-for")),
    remoteAddress: remote || null,
  };
}

/** Normalise an address for comparison: drop the IPv4-mapped
 *  IPv6 prefix and any zone id, lower-case. */
function normalizeAddress(address: string): string {
  let a = address.trim().toLowerCase();
  if (a.startsWith("::ffff:")) a = a.slice("::ffff:".length);
  const zone = a.indexOf("%");
  if (zone >= 0) a = a.slice(0, zone);
  return a;
}

/** Is this address THIS machine itself — a loopback address, or
 *  one of the machine's own network addresses (its LAN IP counts:
 *  the owner opening the app by the machine's own address on the
 *  machine itself is still the main computer, owner Dec 31,
 *  2026 — a standalone test machine running its own local server
 *  was refused because its request did not arrive as bare
 *  loopback). */
export function isOwnMachineAddress(
  address: string,
  ownAddresses: readonly string[] = [],
): boolean {
  const a = normalizeAddress(address);
  if (!a) return false;
  if (a === "::1" || a === "localhost" || a.startsWith("127.")) return true;
  return ownAddresses.some((own) => normalizeAddress(own) === a);
}

/**
 * The Server account signs in only on a machine running its OWN
 * local server (standalone or main mode): the offline marker
 * must be present, AND the request must come from this very
 * machine. When the counter gate proxied the request, its
 * stamped client address decides — loopback or the machine's
 * own LAN address is this machine; a counter's LAN address is
 * not, whatever the Host header claims. With no gate in the
 * path (a direct connection), the older test stands: loopback
 * host and no proxy hop.
 */
export function serverLoginPlaceAllowed(
  place: ServerLoginPlace,
  ownAddresses: readonly string[] = [],
): boolean {
  if (!place.offlinePos) return false;
  if (place.remoteAddress) {
    return isOwnMachineAddress(place.remoteAddress, ownAddresses);
  }
  return place.loopbackHost && !place.forwardedFor;
}

/** Why a Server sign-in was refused, in plain English naming the
 *  actual cause (owner Dec 31, 2026: the message must say what
 *  the reason is). */
export function serverLoginRefusal(
  place: ServerLoginPlace,
  ownAddresses: readonly string[] = [],
): string {
  if (serverLoginPlaceAllowed(place, ownAddresses)) return "";
  if (!place.offlinePos) {
    return "The Server account can only sign in on the main computer, in the offline app. This sign-in did not come through the offline app, so it was refused.";
  }
  return "The Server account can only sign in on the main computer itself. This sign-in came from another computer, so it was refused.";
}

/**
 * The ONLY API paths a Server-account session may call: its own
 * status/history APIs, /api/me (the shell's identity read), its
 * own password change and idle-lock unlock (password-based, same
 * as every account since the PIN system was removed) and logout.
 * Everything else — till, sales, settings, every other route —
 * is a 403 for this account, enforced centrally in app/proxy.ts,
 * not by hiding sidebar entries.
 */
export const SERVER_ALLOWED_API_PATHS: readonly string[] = [
  "/api/server/status",
  "/api/server/sessions",
  "/api/me",
  "/api/auth/password",
  "/api/auth/verify-password",
  "/api/auth/logout",
];

export function serverAccountApiAllowed(pathname: string): boolean {
  return SERVER_ALLOWED_API_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/**
 * The proxy gate decision for one request: given the pathname and
 * the VERIFIED session-token claims (the proxy verifies the JWT
 * before asking), should this request be refused because it is a
 * Server-account session reaching outside its own APIs? A token
 * without the server claim (every normal account, and every token
 * issued before migration 268) is never refused here — normal
 * accounts behave exactly as before.
 */
export function serverGateRefuses(args: {
  pathname: string;
  serverAccount: boolean;
}): boolean {
  if (!args.serverAccount) return false;
  if (!args.pathname.startsWith("/api/")) return false;
  return !serverAccountApiAllowed(args.pathname);
}
