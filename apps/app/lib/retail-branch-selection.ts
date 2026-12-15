// Shared branch selection (Dec 8, 2026 — Branch Switcher, owner
// order: Cash & Carry runs Branch 1 / Branch 2, Branch 1 default,
// current branch always visible in the header).
//
// One selection, shared by the header switcher and every
// branch-aware screen: the header writes it, the screens read it.
// Stored per device (localStorage) so a branch survives refresh,
// mirrored into the URL (?branch=<id|all>) so a view is shareable
// and report sections that read searchParams follow it, and
// broadcast as a window event so open screens re-fetch at once.
//
// Rules (owner orders):
//   * Branch 1 is the default — a fresh device opens Branch 1.
//   * ONLY the owner may pick Branch 1, Branch 2 or All branches
//     (owner order Dec 8 ~14:46 PKT: "ye haq to sirf owner ko jona
//     chahye tha"). Every other role — supervisor, cashier, all
//     staff — sees ONLY their own branch, no switching, not even
//     by mistake (the server enforces this too; this is only the
//     display rule).
//   * "all" is never a non-owner's selection: staff resolve to
//     their own branch even when the stored value says "all".
"use client";

export const RETAIL_BRANCH_STORAGE_KEY = "asantech.retail.branch.v1";
export const RETAIL_BRANCH_CHANGED_EVENT = "retail-branch-changed";

/** A branch selection: a branch id, or "all" (head office only). */
export type RetailBranchSelection = string;

export function readStoredRetailBranch(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(RETAIL_BRANCH_STORAGE_KEY);
    if (!raw) return null;
    const value = raw.trim();
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

/** Persist the selection and tell every open screen at once. */
export function writeRetailBranchSelection(selection: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(RETAIL_BRANCH_STORAGE_KEY, selection);
  } catch {
    // Storage full/blocked: the URL + event still carry it.
  }
  window.dispatchEvent(
    new CustomEvent<string>(RETAIL_BRANCH_CHANGED_EVENT, {
      detail: selection,
    }),
  );
}

/** May this user switch branches? Default OWNER only — counter
 *  bilkul nahi (owner Dec 16, 2026). The owner may tick
 *  "Change branch" in Users for a role; only then, with the
 *  loaded permissions carrying branch_switch, may that user
 *  switch. Fail-closed without permissions. */
export function isBranchSwitchAllowed(
  role: string | null | undefined,
  permissions?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  const r = (role ?? "").toLowerCase();
  if (r === "owner") return true;
  if (!permissions) return false;
  const ticked = Array.isArray(permissions)
    ? permissions.includes("branch_switch")
    : (permissions as ReadonlySet<string>).has("branch_switch");
  return ticked && ["supervisor","cashier","counter","salesman","stock_keeper","karigar","accountant","purchaser"].includes(r);
}

export interface BranchListRow {
  id: string;
  name: string;
}

/**
 * Resolve the effective selection from the branch list: a stored /
 * URL value wins when it names a real branch (or "all" for head
 * office); staff always resolve to their own branch; the owner
 * else defaults to the FIRST branch (Branch 1 — the oldest branch,
 * first by created_at; the API returns branches ordered by name,
 * so "Branch 1" sorts first too). Pure — the switcher and the
 * screens share it, so they can never disagree about the default.
 */
export function resolveRetailBranchSelection(args: {
  branches: BranchListRow[];
  userBranchId: string | null | undefined;
  role: string | null | undefined;
  stored?: string | null;
  permissions?: ReadonlySet<string> | readonly string[] | null;
}): string | null {
  const { branches, userBranchId, role } = args;
  if (branches.length === 0) return null;
  const stored = (args.stored ?? "").trim();
  // Default = Branch 1 by name (owner Dec 16), else first branch.
  const defaultBranch =
    branches.find((b) => b.name === "Branch 1") ?? branches[0];
  if (!isBranchSwitchAllowed(role, args.permissions)) {
    // Staff see only their own branch — even a stored "all".
    // No branch on the row (or a stale/inactive one) = Branch 1.
    if (userBranchId && branches.some((b) => b.id === userBranchId)) {
      return userBranchId;
    }
    return defaultBranch.id;
  }
  if (stored === "all") return "all";
  if (stored !== "" && branches.some((b) => b.id === stored)) return stored;
  // Stale stored id (archived seed branch after live import):
  // Branch 1 — never "Branch not found" / empty screen.
  return defaultBranch.id;
}
