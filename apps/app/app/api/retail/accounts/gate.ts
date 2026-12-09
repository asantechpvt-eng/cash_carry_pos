// Shared gate for Retail Accounts APIs (owner Dec 9, 2026).
// Owner/supervisor only — cashier gets no Accounts (403). Branch
// lock: staff bound to own branch, owner switches freely.
import { withTenant } from "@asantech/db";
import {
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
  type ActorBranchLock,
} from "@/lib/branch-stock";

export const ACCOUNTS_ROLES = ["owner", "supervisor"] as const;

export async function accountsGate(): Promise<
  | { session: SessionClaims; lock: ActorBranchLock }
  | { response: Response }
> {
  const session = await requireSession();
  if (!session) return { response: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return { response: featureDenied };
  const moduleDenied = await requireRetailModule(session, "accounts");
  if (moduleDenied) return { response: moduleDenied };
  const denied = await requireRole(session, [...ACCOUNTS_ROLES]);
  if (denied) return { response: denied };
  const permDenied = await requirePermission(session, "accounts_view");
  if (permDenied) return { response: permDenied };
  const role = await sessionRole(session);
  const lock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, role),
  );
  return { session, lock };
}

/** Resolve requested branch under the lock: refusal Response, or the
 *  effective branch id (null = all branches, owner only). */
export function resolveAccountsBranch(
  lock: ActorBranchLock,
  requested: string | null | undefined,
): { branchId: string | null } | { response: Response } {
  const refused = branchLockRefused(lock, requested);
  if (refused) return { response: forbidden(refused) };
  return { branchId: lockedBranchId(lock, requested) };
}
