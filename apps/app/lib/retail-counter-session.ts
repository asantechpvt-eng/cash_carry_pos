// Counter sessions + report scoping (Phase B/D2, spec §3.3/§3.6/§6).
//
// There is no retail counter-session TABLE (037 stores no session —
// the day-close header says so, and D2 adds no migration): a
// counter session IS the (branch, counter_no, cashier) triple the
// sale itself records (retail_sales.branch_id, counter_no,
// cashier_user_id). This file is the pure rulebook for that triple:
//   * which (branch, counter) a cashier's session is bound to, and
//     what it may never reach (resolveCounterSession);
//   * which slice of a day's / range's sales a role may see in the
//     day-close, dashboard and reports (resolveReportScope).
// The routes enforce the returned scope in SQL (branch / cashier /
// counter predicates), so a scoped view can never leak another
// branch's rows — the aggregation only ever sees visible rows.
//
// Roles (there is no distinct "manager" role in this codebase —
// lib/staff-roles.ts: supervisor IS the manager, and the PIN-
// approval pair is owner + supervisor):
//   * cashier     → own branch + own sales only. A cashier bound to
//                   a branch (users.branch_id) can never see — or
//                   sell from — another branch or counter.
//   * supervisor  → own branch only (all cashiers of that branch).
//                   Owner order Dec 8 ~14:46 PKT: branch switching
//                   is the OWNER's right only — a supervisor cannot
//                   switch, not even by mistake. No branch on the
//                   user row = Branch 1 (main), bound there.
//   * owner       → all branches + the consolidated total; may
//                   narrow to one branch / counter by request.
//   * any other role → refused here (the routes' role gate runs
//     first; this is the second lock).
//
// Plain restaurant / desi tenants are NOT branch-scoped: their
// stock is pooled (D1) and their day-close/dashboard role sets are
// unchanged. Retail IS branch-scoped since Dec 8, 2026 (owner
// order: Cash & Carry runs two branches) — the routes only widen
// the role set for bakery / department_store / retail, so this scope
// function sees owner / supervisor for them and returns "all",
// exactly as before.

import type { PoolClient } from "pg";
import {
  crossBranchSaleRefused,
  effectiveActorBranchId,
  isBranchScopedBusinessType,
} from "./branch-stock.ts";

/** One counter session: the triple a sale records. */
export interface CounterSession {
  /** The branch the session sells for; null = head-office staff
   *  with no branch bound (may work any branch, one at a time). */
  branchId: string | null;
  counterNo: number;
  cashierUserId: string;
}

/** A report slice: null branchId = all branches, null counterNo =
 *  all counters, null cashierUserId = every cashier. */
export interface ReportScope {
  branchId: string | null;
  counterNo: number | null;
  cashierUserId: string | null;
  /** True when the scope is a cashier's own slice (the UI says so). */
  cashierScoped: boolean;
  /** True when the actor is branch-locked (every non-owner): the UI
   *  must not offer a branch picker / "All branches" at all. */
  branchLocked: boolean;
}

type SessionResult = { session: CounterSession } | { error: string };
type ScopeResult = { scope: ReportScope } | { error: string };

function parseCounterNo(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  // Real tills only (owner Dec 18): Counter 1..79, Supervisor
  // 80..89, Owner 90..99. A made-up number is an error, never a
  // silent default and never its own drawer.
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  return n;
}

/**
 * Resolve the counter session a cashier (or head-office user) works
 * at: the branch they are bound to plus the counter they picked.
 * Staff asking for another branch are refused with the same plain
 * message the sale store refuses a cross-branch sale with (one
 * message for "cannot sell / cannot work there"). Only the owner
 * may pick any branch even when their user row carries a branch_id
 * (the live owner row does): the role, not the row, decides. A
 * non-owner with no branch on their row is bound to the main
 * branch (Branch 1). The counter defaults to 1; a non-integer or
 * < 1 counter is an error, never a silent default.
 */
export function resolveCounterSession(args: {
  businessType: string | null;
  userBranchId: string | null;
  userId: string;
  requestedBranchId?: string | null;
  requestedCounterNo?: unknown;
  /** The actor's role (lowercase); only the owner is never
   *  branch-bound. */
  role?: string | null;
  /** Main branch (Branch 1) for a non-owner with no branch row. */
  mainBranchId?: string | null;
}): SessionResult {
  const requested = args.requestedCounterNo ?? null;
  const parsed = parseCounterNo(requested);
  if (requested !== null && requested !== undefined && requested !== "" && parsed === null) {
    return { error: "Counter number must be a whole number of 1 or more" };
  }
  const counterNo = parsed ?? 1;
  const actorBranchId = effectiveActorBranchId(
    args.role ?? null,
    args.userBranchId,
    args.mainBranchId ?? null,
  );
  if (isBranchScopedBusinessType(args.businessType)) {
    const refused = crossBranchSaleRefused({
      businessType: args.businessType,
      requestedBranchId: args.requestedBranchId ?? null,
      cashierBranchId: args.userBranchId,
      role: args.role ?? null,
      mainBranchId: args.mainBranchId ?? null,
    });
    if (refused) return { error: refused };
  }
  return {
    session: {
      branchId: actorBranchId ?? args.requestedBranchId ?? null,
      counterNo,
      cashierUserId: args.userId,
    },
  };
}

/**
 * Resolve which slice of the sales a role may see. Cashiers see
 * only their own branch and only their own sales. Supervisors see
 * only their own branch (every cashier of it) — owner order Dec 8
 * ~14:46 PKT: branch switching is the owner's right only, so a
 * supervisor asking for another branch (or "all") is refused, not
 * silently re-scoped. A non-owner with no branch on their user row
 * is bound to the main branch (Branch 1). The owner sees all
 * branches and the consolidated total, narrowed only by an explicit
 * branch / counter request. Other roles are refused.
 */
export function resolveReportScope(args: {
  role: string | null | undefined;
  businessType: string | null;
  userBranchId: string | null;
  userId: string;
  requestedBranchId?: string | null;
  requestedCounterNo?: unknown;
  /** Main branch (Branch 1) for a non-owner with no branch row. */
  mainBranchId?: string | null;
  /** The request explicitly asked for "all" branches. */
  requestedAll?: boolean;
  /** Loaded ticks — branch_switch grants branch change. */
  permissions?: ReadonlySet<string> | readonly string[] | null;
}): ScopeResult {
  const role = (args.role ?? "").toLowerCase();
  // (Mix audit Dec 17, B6) Accountant is a branch-bound reader
  // like supervisor: dashboard/reports routes already list the
  // role, but this scope refused it, so an accountant with the
  // reports tick still got 403 everywhere. Own branch only,
  // never cashier-scoped, branch_switch tick still applies.
  // (Mix3 B) Salesman / purchaser / stock keeper / karigar are
  // branch-bound readers too: ledger + list routes admit them by
  // role + tick, but this scope refused them, so a ticked
  // purchaser could never open the Supplier Ledger. Route role /
  // permission gates still decide access; this only binds branch.
  if (
    role !== "owner" &&
    role !== "supervisor" &&
    role !== "cashier" &&
    role !== "counter" &&
    role !== "accountant" &&
    role !== "salesman" &&
    role !== "purchaser" &&
    role !== "stock_keeper" &&
    role !== "karigar"
  ) {
    return { error: "Not allowed for your role" };
  }
  const requestedCounter = args.requestedCounterNo ?? null;
  const parsedCounter = parseCounterNo(requestedCounter);
  if (requestedCounter !== null && requestedCounter !== undefined && requestedCounter !== "" && parsedCounter === null) {
    return { error: "Counter number must be a whole number of 1 or more" };
  }
  const counterNo = parsedCounter;
  const branchTicked =
    !!args.permissions &&
    (Array.isArray(args.permissions)
      ? args.permissions.includes("branch_switch")
      : (args.permissions as ReadonlySet<string>).has("branch_switch"));
  const counterSeat = role === "cashier" || role === "counter";
  if (role !== "owner" && !branchTicked) {
    const boundBranchId = args.userBranchId ?? args.mainBranchId ?? null;
    const requested = args.requestedBranchId ?? null;
    if (
      args.requestedAll === true ||
      (requested !== null && boundBranchId !== null && requested !== boundBranchId)
    ) {
      return {
        error:
          "Only the owner can switch branches — you can only view your own branch",
      };
    }
    return {
      scope: {
        branchId: boundBranchId,
        counterNo,
        cashierUserId: counterSeat ? args.userId : null,
        cashierScoped: counterSeat,
        branchLocked: true,
      },
    };
  }
  // (Audit fix B, Dec 18) The branch_switch tick is a BRANCH
  // change only. A ticked counter/cashier may pick another
  // branch, but stays cashier-scoped there — the tick must
  // never widen them to the owner-like all-counters hisaab
  // (dashboard / My Today / Counter History / daily summary /
  // reports all read this scope). "All branches" would merge
  // same-number counters across branches, so a counter seat
  // views one branch at a time. Owner and supervisor scope is
  // unchanged.
  if (counterSeat) {
    if (args.requestedAll === true) {
      return {
        error:
          "Counter accounts can view one branch at a time — pick a branch",
      };
    }
    return {
      scope: {
        branchId:
          args.requestedBranchId ??
          args.userBranchId ??
          args.mainBranchId ??
          null,
        counterNo,
        cashierUserId: args.userId,
        cashierScoped: true,
        branchLocked: false,
      },
    };
  }
  return {
    scope: {
      branchId: args.requestedBranchId ?? null,
      counterNo,
      cashierUserId: null,
      cashierScoped: false,
      branchLocked: false,
    },
  };
}

/**
 * The branch filter a LIST view applies from a resolved report
 * scope (Phase B/D3): transfers, GRNs, the supplier ledger and
 * purchase returns are branch-visible, not cashier-visible — a
 * branch cashier sees everything touching their branch, and the
 * scope's cashierUserId is deliberately NOT applied to them (a
 * transfer / GRN / return has no single cashier). Restaurant / desi
 * are not branch-scoped, so the scope's branch is ignored there and
 * the list stays whole — the pooled behaviour is unchanged. Retail
 * IS branch-scoped since Dec 8, 2026 (owner order: two branches),
 * so the scope's branch applies there too.
 */
export function effectiveListBranchId(args: {
  businessType: string | null;
  scope: ReportScope;
}): string | null {
  if (!isBranchScopedBusinessType(args.businessType)) return null;
  return args.scope.branchId;
}

/**
 * The tenant facts a list route needs before it can resolve a
 * report scope (Phase B/D3 — the same meta read the day-close
 * route does): the tenant's business type, the caller's own
 * branch, and the branch list (for validation and for the
 * picker's all_branches). Runs inside the caller's withTenant
 * transaction, so RLS confines it to the caller's tenant.
 */
export async function fetchReportScopeMeta(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<{
  businessType: string | null;
  /** Effective bound branch for a non-owner (their row branch, or
   *  the main branch when the row carries none); the raw row value
   *  for the owner (who is never bound by it). */
  userBranchId: string | null;
  mainBranchId: string | null;
  branches: { id: string; name: string; is_active: boolean }[];
}> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  const user = await client.query<{
    branch_id: string | null;
    role_name: string | null;
  }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [userId],
  );
  const branches = await client.query<{
    id: string;
    name: string;
    is_active: boolean;
  }>("SELECT id, name, is_active FROM branches ORDER BY created_at, name");
  const mainBranchId = branches.rows[0]?.id ?? null;
  const rawBranchId = user.rows[0]?.branch_id ?? null;
  const isOwner = (user.rows[0]?.role_name ?? "").toLowerCase() === "owner";
  return {
    businessType: bt.rows[0]?.business_type ?? null,
    userBranchId: isOwner ? rawBranchId : (rawBranchId ?? mainBranchId),
    mainBranchId,
    branches: branches.rows,
  };
}
