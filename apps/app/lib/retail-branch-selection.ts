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
//   * Owner / supervisor may pick Branch 1, Branch 2 or All
//     branches (the combined view). A cashier sees ONLY their own
//     branch — no switching, ever (the server enforces this too;
//     this is only the display rule).
//   * "all" is never a cashier's selection: a cashier resolves to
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

/** May this role switch branches? Owner / supervisor only — a
 *  cashier is bound to their own branch. */
export function isBranchSwitchAllowed(role: string | null | undefined): boolean {
  const r = (role ?? "").toLowerCase();
  return r === "owner" || r === "supervisor";
}

export interface BranchListRow {
  id: string;
  name: string;
}

/**
 * Resolve the effective selection from the branch list: a stored /
 * URL value wins when it names a real branch (or "all" for head
 * office); a cashier always resolves to their own branch; everyone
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
}): string | null {
  const { branches, userBranchId, role } = args;
  if (branches.length === 0) return null;
  const stored = (args.stored ?? "").trim();
  if (!isBranchSwitchAllowed(role)) {
    // A cashier sees only their own branch — even a stored "all".
    if (userBranchId && branches.some((b) => b.id === userBranchId)) {
      return userBranchId;
    }
    return branches[0].id;
  }
  if (stored === "all") return "all";
  if (stored !== "" && branches.some((b) => b.id === stored)) return stored;
  return branches[0].id;
}
