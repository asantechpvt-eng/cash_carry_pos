// Retail user management (owner order, Dec 3 2026): the owner adds
// users himself, with roles, from the retail POS — "user add krny ka
// option b ho khud owner k pas role k hisb sy". The mechanics mirror
// the proven staff registration (POST /api/staff: bcrypt password +
// PIN into user_credentials, find-or-create role row, staff code by
// DB trigger, duplicate email a loud 409), but the surface is
// retail-scoped: the role picker offers ONLY the retail-family
// roles (RETAIL_MATRIX_ROLES), and the routes gate on the retail
// feature + module + the RETAIL staff matrix below
// (canRetailActorCreateRole / canRetailActorManageMember — owner
// any retail role; the manager/supervisor everything EXCEPT the
// owner account, per the Dec 5, 2026 complete-access order). The
// restaurant /api/staff family keeps the Oct-19 matrix
// (lib/staff-attendance) untouched.
//
// This file holds only the pure request-body parsing + the pure
// retail staff matrix so it stays testable with node --test; the
// routes hold the DB work.

import {
  isRetailMatrixRole,
  RETAIL_MATRIX_ROLE_LABELS,
  type RetailMatrixRole,
} from "@/lib/retail-roles-core";

export const RETAIL_USER_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Plain username, no @ needed (owner Dec 15): letters/numbers/dot/dash/underscore. */
export const RETAIL_USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export function isValidLoginUsername(v: string): boolean {
  return RETAIL_USER_EMAIL_RE.test(v) || RETAIL_USERNAME_RE.test(v);
}

export interface RetailUserCreate {
  name: string;
  email: string;
  phone: string | null;
  /** Null exactly when recordOnly is true — a record-only member has no role. */
  role: RetailMatrixRole | null;
  password: string;
  pin: string | null;
  branchId: string | null;
  /** Record-only (owner order Dec 8, 2026): no login account is made —
   *  email/role/password are all empty and the route creates an inert
   *  users row (email NULL, role NULL, inactive, no credentials row)
   *  that payroll keys off but nobody can log in with. */
  recordOnly: boolean;
}

/** Same-name user kabhi nahi (owner Dec 19, 2026: "same name se
 *  kabhi user ban hi na sake", live/offline hisaab alag). The
 *  duplicate Counter 1 (offline seed + live import) put a
 *  Counter 1 login on a Counter 3 session/drawer. Identity is
 *  the name the owner sees, so "Counter 1", "counter1",
 *  "Counter-1" and "  COUNTER   1 " are ONE name. Letter/digit
 *  boundaries split, punctuation/extra spaces collapse. */
export function normalizeRetailUserName(name: string): string {
  return String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function retailUserNameTakenError(name: string): string {
  return `A user named "${name.trim()}" already exists in this shop. Use a different name — the same name cannot be used twice.`;
}

export interface RetailUserUpdate {
  name: string;
  phone: string | null;
  /** New login username/email; null = unchanged. */
  email: string | null;
}

/** Parse POST /api/retail/users. Returns the cleaned fields or a
 *  plain error string (the route turns it into a 400). Password/PIN
 *  strength is checked by the route with the shared rules (password
 *  >= 4, PIN 4-6 digits via lib/pin) so the messages match the rest
 *  of the product; this parser only shapes the fields. */
export function parseRetailUserCreate(
  body: Record<string, unknown> | null | undefined,
): RetailUserCreate | { error: string } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON body" };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 160) return { error: "User name is required" };
  const phone = typeof body.phone === "string" ? body.phone.trim() || null : null;
  const branchId = typeof body.branchId === "string" && body.branchId !== "" ? body.branchId : null;
  // Record-only (owner order Dec 8, 2026): "Create login account?"
  // unticked — just the name (and optional phone) is needed; there is
  // no email, no role, no password and no PIN to validate.
  if (body.recordOnly === true) {
    return { name, email: "", phone, role: null, password: "", pin: null, branchId, recordOnly: true };
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!isValidLoginUsername(email)) {
    return { error: "Username is invalid — use letters, numbers, dot, dash or underscore, or a full email" };
  }
  if (!isRetailMatrixRole(body.role)) {
    return {
      error: `Role must be one of: ${Object.values(RETAIL_MATRIX_ROLE_LABELS).join(", ")}`,
    };
  }
  const password = typeof body.password === "string" ? body.password : "";
  const pin = typeof body.pin === "string" && body.pin !== "" ? body.pin : null;
  return { name, email, phone, role: body.role, password, pin, branchId, recordOnly: false };
}

/** Parse PATCH /api/retail/users/[userId] — name + phone only. Role,
 *  PIN, password and active status have their own routes with their
 *  own gates, exactly like the staff family. */
export function parseRetailUserUpdate(
  body: Record<string, unknown> | null | undefined,
): RetailUserUpdate | { error: string } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON body" };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 160) return { error: "User name is required" };
  const phone = typeof body.phone === "string" ? body.phone.trim() || null : null;
  const email = typeof body.email === "string" && body.email.trim() !== "" ? body.email.trim().toLowerCase() : null;
  if (email !== null && !isValidLoginUsername(email)) {
    return { error: "Username is invalid — use letters, numbers, dot, dash or underscore, or a full email" };
  }
  return { name, phone, email };
}

// ---------------------------------------------------------------------------
// Retail staff matrix (owner order, Dec 5, 2026): the manager
// (supervisor) has COMPLETE staff access at retail shops — add,
// edit, PIN/password reset, (de)activate, role change — with ONLY
// these rails: never create or promote an OWNER, never touch the
// owner account, never delete/deactivate self (the routes refuse
// self-targets separately). The owner keeps full power as before.
// The restaurant matrix (lib/staff-attendance, Oct-19: supervisor
// floor tier only) is a different surface and is NOT widened.
// ---------------------------------------------------------------------------

/** May this retail actor CREATE a user with `targetRole`? */
export function canRetailActorCreateRole(
  actorRole: string | null | undefined,
  targetRole: string,
): boolean {
  if (!isRetailMatrixRole(targetRole)) return false;
  if (actorRole === "owner") return true;
  if (actorRole === "supervisor") return targetRole !== "owner";
  return false;
}

/** May this retail actor MANAGE an existing member (edit name/phone,
 *  reset PIN/password, (de)activate, change role)? The owner
 *  account is untouchable for everyone but the owner; self-targets
 *  are refused by the routes themselves. */
export function canRetailActorManageMember(
  actorRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  if (actorRole === "owner") return true;
  if (actorRole === "supervisor") {
    return targetRole != null && targetRole !== "owner";
  }
  return false;
}
