import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { parseTransferBody } from "@/lib/retail-transfer";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  createTransfer,
  fetchTransferList,
} from "@/lib/retail-transfer-store";
import { isIsoDate } from "@/lib/retail-date-filter";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail stock transfers (041, Retail POS C3). Gated on
// requireFeature("retail_catalog") like every retail stock route
// (038 note): the business-type gate (035) runs first inside it.
// Creating a transfer makes a DRAFT only — no stock moves until
// POST /api/retail/transfers/[id]/dispatch.
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

// GET /api/retail/transfers?branch=<id|all>&from=YYYY-MM-DD&to=YYYY-MM-DD
// — most recent first (max 100), each with item count and total
// quantity. from/to (Dec 17, 2026 date filter) are optional
// shift-date bounds on created_at; absent means All time. Detail:
// GET .../[id].
// (Phase B/D3) Branch visibility via resolveReportScope: a branch
// cashier / stock-keeper sees only transfers touching their branch
// (branch filter in SQL); head office sees all, or one branch with
// ?branch=<id>. Retail is branch-scoped since Dec 8, 2026 (owner
// order: two branches), so the list narrows per branch there too.
// Response carries branch_filter + all_branches for the picker.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "transfers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;

  const url = new URL(req.url);
  const branchParam = url.searchParams.get("branch");
  // Search (Nov 2026): ?q= matches transfer no / from / to / status
  // in SQL before the 100-row cap — see fetchTransferList.
  const qParam = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  if (
    (fromParam !== null && !isIsoDate(fromParam)) ||
    (toParam !== null && !isIsoDate(toParam)) ||
    (fromParam !== null && toParam !== null && fromParam > toParam)
  ) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
  }
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });

  const transfers = await withTenant(session.tenantId, (client) =>
    fetchTransferList(client, {
      branchId,
      q: qParam || undefined,
      from: fromParam,
      to: toParam,
    }),
  );
  return NextResponse.json({
    transfers,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}

// POST /api/retail/transfers — create a draft:
//   { fromLocationId?, toLocationId?,
//     items: [{ productId, qty, batchId? }] }
// An omitted/null location means the Main Store. The response carries
// the assigned per-tenant transfer_no ("TRF-<n>").
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "transfers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseTransferBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createTransfer(client, session, parsed),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ transfer: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
