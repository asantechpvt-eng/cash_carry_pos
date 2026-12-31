// Server account seed rules (owner Dec 31, 2026; migration 268).
//
// Candela-style "Server" login: the offline seed creates ONE
// Server account on the main install (the launcher/seed runs only
// where the local server runs — a counter computer never runs the
// seed). The account exists only to keep the server on and watch
// it: it is flagged users.is_server_account, holds a role with NO
// permissions, and the app refuses its login everywhere except
// the offline app on the main computer itself.
//
// Credentials: username + password only (the PIN system was
// removed on the owner's final order, Dec 31, 2026). A "Server:"
// line in this PC's login.txt wins (identifier / password written
// there by the owner or by a previous seed; an old trailing PIN
// segment in the line is ignored). Without one, the documented
// default below is used and written back to login.txt by the
// seed, so the owner can read it there and change it later in
// Users like any other account. The seed creates the account
// ONCE — an existing Server account's credentials are never
// overwritten by a later start.

import { parseLoginFileEntries } from "./local-login-repair.mjs";

export const SERVER_ACCOUNT_EMAIL = "server@offline.local";
export const SERVER_ACCOUNT_NAME = "Server";
export const SERVER_ACCOUNT_ROLE = "server";
// Documented default (written to login.txt on creation; the
// owner changes it in Users).
export const SERVER_ACCOUNT_DEFAULT_PASSWORD = "server123";

/** The login.txt "Server:" entry, if the file carries one. */
export function parseLoginFileServerEntry(loginText) {
  return (
    parseLoginFileEntries(loginText ?? "").find((e) =>
      /server/i.test(e.label),
    ) ?? null
  );
}

/**
 * The credentials a fresh Server account is created with: the
 * login.txt Server line when present, else the default. The
 * identifier is honoured only when it is this account's own
 * (server / server@offline.local) — a stray "Server" label on
 * another account's line must never rename the Server account.
 */
export function resolveServerSeedCredentials(loginText) {
  const entry = parseLoginFileServerEntry(loginText);
  if (entry) {
    const id = String(entry.identifier || "").trim().toLowerCase();
    if (id === "server" || id === SERVER_ACCOUNT_EMAIL) {
      return {
        email: SERVER_ACCOUNT_EMAIL,
        password: entry.password || SERVER_ACCOUNT_DEFAULT_PASSWORD,
        fromLoginFile: true,
      };
    }
  }
  return {
    email: SERVER_ACCOUNT_EMAIL,
    password: SERVER_ACCOUNT_DEFAULT_PASSWORD,
    fromLoginFile: false,
  };
}

/** The login.txt line written when the seed creates the account. */
export function serverLoginLine(creds) {
  return `Server: ${creds.email} / ${creds.password}`;
}
