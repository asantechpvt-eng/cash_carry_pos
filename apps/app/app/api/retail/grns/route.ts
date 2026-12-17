import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { parseGrnBody, parseRetailBranchParam } from "@/lib/retail-stock";
import { createGrn, fetchGrnList } from "@/lib/retail-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail GRNs (038, Retail POS C1 stock). Every route is behind
// requireFeature("retail_catalog"), whose check runs the business-type
// gate FIRST (035): a restaurant tenant gets a 403 here even if a
// tenant_features row claims the module is on. Stock belongs to the
// catalog/inventory side of the retail pack, so retail_catalog is the
// one gate used consistently across all GRN and stock routes.

const READ_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman", "accountant", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

// GET /api/retail/grns?branch=<id|all> — most recent notes first
// (max 100), each with its item count. Full lines: GET the receive
// flow / fetchGrnDetail.
// (Phase B/D3) Branch visibility via resolveReportScope: a branch
// cashier / stock-keeper sees only their branch's GRNs; head office
// sees all, or one branch with ?branch=<id>. Retail IS branch-scoped
// since Dec 8, 2026, so the list narrows for retail too. Response
// carries branch_filter + all_branches for the picker.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["purchase", "stock_view"]);
  if (permDenied) return permDenied;

  const url = new URL(req.url);
  const branchParam = url.searchParams.get("branch");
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

  const grns = await withTenant(session.tenantId, (client) =>
    fetchGrnList(client, { branchId }),
  );
  return NextResponse.json({
    grns,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}

// POST /api/retail/grns — create a DRAFT note with its items:
//   { supplierName, supplierId?, branchId?,
//     items: [{ productId, qty, costPaisa | cost, batchNo?, expiryDate, mfgDate }] }
// expiryDate is OPTIONAL on every line (owner Dec 7, 2026) — a
// blank line saves with no expiry; a given date must be today or
// later (lib/retail-stock.parseGrnBody enforces that). mfgDate is
// OPTIONAL too (owner Dec 12, 2026 sticker MFG) — a blank line
// defaults to the GRN date; a given date must be today or earlier
// and on or before the expiry. Creating a draft changes NO stock. Stock lands only when the draft is received
// and then posted (POST /api/retail/grns/[id]/receive, then POST
// /api/retail/grns/[id]/post). The response carries the
// assigned per-tenant grn_no ("GRN-<n>").
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseGrnBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createGrn(client, session, parsed),
    );
    if ("error" in outcome) return badRequest(outcome.error);
    return NextResponse.json({ grn: outcome.grn }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
