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
//   * owner / supervisor → all branches + the consolidated total;
//                   may narrow to one branch / counter by request.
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
}

type SessionResult = { session: CounterSession } | { error: string };
type ScopeResult = { scope: ReportScope } | { error: string };

function parseCounterNo(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

/**
 * Resolve the counter session a cashier (or head-office user) works
 * at: the branch they are bound to plus the counter they picked.
 * A branch-bound cashier asking for another branch is refused with
 * the same plain message the sale store refuses a cross-branch sale
 * with (one message for "cannot sell / cannot work there"). Head-
 * office staff (owner/supervisor — `role`) may pick any branch even
 * when their user row carries a branch_id (the live owner row does):
 * the role, not the row, decides. The counter defaults to 1; a
 * non-integer or < 1 counter is an error, never a silent default.
 */
export function resolveCounterSession(args: {
  businessType: string | null;
  userBranchId: string | null;
  userId: string;
  requestedBranchId?: string | null;
  requestedCounterNo?: unknown;
  /** The actor's role (lowercase); owner/supervisor are never
   *  branch-bound. */
  role?: string | null;
}): SessionResult {
  const requested = args.requestedCounterNo ?? null;
  const parsed = parseCounterNo(requested);
  if (requested !== null && requested !== undefined && requested !== "" && parsed === null) {
    return { error: "Counter number must be a whole number of 1 or more" };
  }
  const counterNo = parsed ?? 1;
  const actorBranchId = effectiveActorBranchId(args.role ?? null, args.userBranchId);
  if (isBranchScopedBusinessType(args.businessType)) {
    const refused = crossBranchSaleRefused({
      businessType: args.businessType,
      requestedBranchId: args.requestedBranchId ?? null,
      cashierBranchId: args.userBranchId,
      role: args.role ?? null,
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
 * only their own branch (their user row's branch_id) and only their
 * own sales (cashier_user_id = self) — their branch/counter sales
 * by construction, since the sale store refuses a cross-branch sale
 * and records the counter on every sale. A cashier explicitly asking
 * for another branch is an error, not a silent re-scope.
 * Owner / supervisor see all branches and the consolidated total,
 * narrowed only by an explicit branch / counter request. Other roles
 * are refused.
 */
export function resolveReportScope(args: {
  role: string | null | undefined;
  businessType: string | null;
  userBranchId: string | null;
  userId: string;
  requestedBranchId?: string | null;
  requestedCounterNo?: unknown;
}): ScopeResult {
  const role = (args.role ?? "").toLowerCase();
  if (role !== "owner" && role !== "supervisor" && role !== "cashier") {
    return { error: "Not allowed for your role" };
  }
  const requestedCounter = args.requestedCounterNo ?? null;
  const parsedCounter = parseCounterNo(requestedCounter);
  if (requestedCounter !== null && requestedCounter !== undefined && requestedCounter !== "" && parsedCounter === null) {
    return { error: "Counter number must be a whole number of 1 or more" };
  }
  const counterNo = parsedCounter;
  if (role === "cashier") {
    const requested = args.requestedBranchId ?? null;
    if (
      requested !== null &&
      args.userBranchId !== null &&
      requested !== args.userBranchId
    ) {
      return {
        error:
          "Cashiers can only view their own branch — a cashier can only sell stock from their own branch",
      };
    }
    return {
      scope: {
        branchId: args.userBranchId,
        counterNo,
        cashierUserId: args.userId,
        cashierScoped: true,
      },
    };
  }
  return {
    scope: {
      branchId: args.requestedBranchId ?? null,
      counterNo,
      cashierUserId: null,
      cashierScoped: false,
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
  userBranchId: string | null;
  branches: { id: string; name: string; is_active: boolean }[];
}> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  const user = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [userId],
  );
  const branches = await client.query<{
    id: string;
    name: string;
    is_active: boolean;
  }>("SELECT id, name, is_active FROM branches ORDER BY name");
  return {
    businessType: bt.rows[0]?.business_type ?? null,
    userBranchId: user.rows[0]?.branch_id ?? null,
    branches: branches.rows,
  };
}
