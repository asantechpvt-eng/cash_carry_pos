// Pure branch-lock decision for report routes (mix audit
// Dec 17, B2) — split from retail-report-route.ts so unit tests
// can cover it without the DB/session imports.
import {
  branchLockRefused,
  lockedBranchId,
  type ActorBranchLock,
} from "./branch-stock.ts";
import { parseRetailBranchParam } from "./retail-stock.ts";

/**
 * The per-report tick alone let bound staff (supervisor /
 * accountant / ticked counter) read EVERY branch's figures:
 * 25 report routes never resolved the actor's branch. Pure
 * decision from the resolved lock + the raw ?branch= value:
 *   * staff without the branch_switch tick are bound to their
 *     own branch — absent ?branch= means their branch (never
 *     all), an explicit other branch or "all" is refused;
 *   * the owner (or a branch_switch-ticked user) keeps the
 *     picker: absent/"all" = every branch (null), a branch id
 *     narrows to it.
 * Routes pass the resolved branchId into their store; stores
 * treat null as all branches, so owner figures are unchanged.
 */
export function reportBranchDecision(
  lock: Pick<ActorBranchLock, "isOwner" | "boundBranchId"> &
    Partial<Pick<ActorBranchLock, "canSwitch" | "mainBranchId" | "branches">>,
  requestedRaw: string | null | undefined,
): { branchId: string | null } | { error: string; status: 400 | 403 } {
  const parsed = parseRetailBranchParam(requestedRaw ?? null);
  if ("error" in parsed) return { error: parsed.error, status: 400 };
  const refused = branchLockRefused(lock, requestedRaw ?? null);
  if (refused) return { error: refused, status: 403 };
  return { branchId: lockedBranchId(lock, requestedRaw ?? null) };
}
