import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import {
  fetchGrnLastCosts,
  fetchGrnLineProductInfo,
} from "@/lib/retail-stock-store";
import { fetchReportScopeMeta } from "@/lib/retail-counter-session";
import { isBranchScopedBusinessType } from "@/lib/branch-stock";

// GET /api/retail/grns/product-info?ids=<uuid>,<uuid>,…
// (DOE audit sweep, Nov 24 2026 — GRN #21 product detail): per-line
// product facts for the receive wizard's "Show detail" expander —
// the same facts the saved GRN detail shows (on-hand stock,
// weighted average cost, pack sizes) plus the last POSTED cost
// per product (180: the cost from when stock landed, not from a
// merely received GRN). One call for all lines; the wizard caches it.
// At most 100 ids; unknown ids are simply absent from the reply.
const READ_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman", "accountant", "karigar"] as const;
const MAX_IDS = 100;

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
  const raw = (new URL(req.url).searchParams.get("ids") ?? "").trim();
  if (!raw) return badRequest("ids is required");
  const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return badRequest("ids is required");
  if (ids.length > MAX_IDS) return badRequest(`At most ${MAX_IDS} product ids`);
  if (ids.some((id) => !isUuid(id))) return badRequest("ids must be UUIDs");
  // (Mix4 A) Bound staff see only their branch's on-hand, cost
  // and last purchase cost.
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  const role = await sessionRole(session);
  const boundBranchId =
    role !== "owner" &&
    isBranchScopedBusinessType(meta.businessType) &&
    meta.userBranchId !== null
      ? meta.userBranchId
      : null;
  const data = await withTenant(session.tenantId, async (client) => ({
    lineInfo: await fetchGrnLineProductInfo(client, ids, {
      branchId: boundBranchId,
      tenantId: session.tenantId,
    }),
    lastCosts: await fetchGrnLastCosts(client, ids, undefined, {
      branchId: boundBranchId,
    }),
  }));
  const line_info: Record<string, unknown> = {};
  for (const [productId, info] of data.lineInfo.entries()) {
    line_info[productId] = info;
  }
  return NextResponse.json({ line_info, last_costs: data.lastCosts });
}
