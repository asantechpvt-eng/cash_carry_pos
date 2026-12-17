import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission, hasPermission } from "@/lib/retail-permissions";
import { parseGrnDraftPatchBody } from "@/lib/retail-stock";
import {
  fetchGrnDetail,
  fetchGrnLineProductInfo,
  fetchGrnPoHistory,
  updateGrnDraft,
} from "@/lib/retail-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { fetchReportScopeMeta } from "@/lib/retail-counter-session";
import { isBranchScopedBusinessType } from "@/lib/branch-stock";

// GET /api/retail/grns/[id] (172, Candela C4) — the full GRN detail:
// header + lines (with the C4 depth), PO history, and per-line
// product facts (retail price, on-hand, average cost, packs).
// PATCH /api/retail/grns/[id] — edit a DRAFT GRN's header (and
// per-line comments). A received GRN is immutable — only a draft
// may be edited, so what posts is exactly what was recorded.
// Margin gate (C4/C5 rule): margin columns (R Price / Margin /
// Margin %) are visible to owner/supervisor roles only, never to a
// cashier. The response carries can_view_margin, and when it is
// false the retail prices are withheld server-side, so a cashier
// client cannot render a margin from them. The line purchase cost
// itself was never hidden (the pre-C4 detail already returned it).
const READ_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman", "accountant", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid GRN id");
  const role = await sessionRole(session);
  const canViewMargin =
    (role === "owner" || role === "supervisor") &&
    (await hasPermission(session, "profit_view"));
  // (Mix4 A) Branch lock: a bound reader sees only their own
  // branch's GRN (NULL-branch = Main Branch) — anything else is
  // a 404, matching the transfer / purchase-return detail. The
  // list was locked; the detail by id was not, so Branch 1 staff
  // could read Branch 2's supplier, costs and totals. History
  // and line stock facts are scoped to the same branch.
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  const boundBranchId =
    role !== "owner" &&
    isBranchScopedBusinessType(meta.businessType) &&
    meta.userBranchId !== null
      ? meta.userBranchId
      : null;
  const data = await withTenant(session.tenantId, async (client) => {
    const grn = await fetchGrnDetail(client, id);
    if (!grn) return null;
    if (
      boundBranchId !== null &&
      ((grn.branch_id as string | null) ?? meta.mainBranchId) !== boundBranchId
    ) {
      return null;
    }
    const poHistory = await fetchGrnPoHistory(client, id, {
      branchId: boundBranchId,
    });
    const productIds = (grn.items as { product_id: string }[]).map((i) => i.product_id);
    const lineInfo = await fetchGrnLineProductInfo(client, productIds, {
      branchId: boundBranchId,
      tenantId: session.tenantId,
    });
    return { grn, poHistory, lineInfo };
  });
  if (!data) return notFound("GRN not found");
  // Withhold retail prices from roles that may not see margins.
  const lineInfo: Record<string, unknown> = {};
  for (const [productId, info] of data.lineInfo.entries()) {
    lineInfo[productId] = canViewMargin
      ? info
      : { ...info, retail_price_paisa: null };
  }
  return NextResponse.json({
    grn: data.grn,
    po_history: data.poHistory,
    line_info: lineInfo,
    can_view_margin: canViewMargin,
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid GRN id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseGrnDraftPatchBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      updateGrnDraft(client, session, id, parsed.patch),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({ grn: outcome.grn });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
