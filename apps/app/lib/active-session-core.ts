// Pure constants for one-account-one-login (owner Dec 15, 2026),
// split from active-session.ts so unit tests need no DB imports.
import { randomUUID } from "node:crypto";

export const SINGLE_LOGIN_MESSAGE =
  "This account is already logged in on another device. Log out there first.";
export const STALE_AFTER_MINUTES = 30;

export type ActiveSessionSource = "web" | "offline";

export function newSessionId(): string {
  return randomUUID();
}
