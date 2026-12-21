import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { fetchStockHealth } from "@/lib/retail-stock-health-store";
import {
  parseDeadDaysParam,
  parsePageParams,
  parseWindowDaysParam,
} from "@/lib/retail-stock-health";
import { resolveRetailWave1Settings } from "@/lib/retail-wave1-settings";

// GET /api/retail/reports/stock-health — dead stock, slow/fast
// movers, stock ageing and the rule-based suggested reorder
// (060, Wave 1 c6/c7). Owner + supervisor only, gated on
// retail_counter (the reports family gate, as in reports/sales).
//
// (Owner Dec 8, dead-stock report) The dead-stock list is a
// working list: ?dead_days= picks the idle threshold (1..3650,
// default the tenant setting), ?category= narrows to one
// category ("" = all, "__none__" = no category), ?q= searches
// name/SKU, and ?page=&page_size= pages the dead list (100/page
// default) so a 46k-product catalog stays usable. The totals
// (dead_stock_total, dead_stock_value_paisa) and the chip-bar
// counts (category_counts) always describe the filtered dead
// set, not just the page. Search + category narrow every section
// (owner Dec 14, 2026 specific slice); ?window_days=7|30|90 sets
// the per-day average window for reorder + movers.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["report:stock-health", "report:inventory-ageing-purchase", "report:inventory-ageing-sale"]);
  if (permDenied) return permDenied;
  const url = new URL(req.url);
  // Last-sold date range (optional, inclusive): ?from=&to= narrow
  // the dead/slow lists to products last sold in the range.
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  if (
    (from !== "" && (!DATE_RE.test(from) || !isRealDate(from))) ||
    (to !== "" && (!DATE_RE.test(to) || !isRealDate(to))) ||
    (from !== "" && to !== "" && from > to)
  ) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  // Branch lock (owner Dec 8): only the owner may pick a branch or
  // all branches; a supervisor is bound to their own branch and an
  // explicit cross-branch / "all" request is refused.
  const branchParam = url.searchParams.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
  const branchId = lockedBranchId(branchLock, branchParam);
  if (
    branchId !== null &&
    !branchLock.branches.some((b) => b.id === branchId && b.is_active)
  ) {
    return badRequest("Unknown branch");
  }
  const report = await withTenant(session.tenantId, async (client) => {
    const settingsRes = await client.query(
      `SELECT retail_tier_pricing_enabled, retail_blind_counts_enabled,
              retail_dead_stock_days, retail_forecast_lead_days
         FROM tenant_settings LIMIT 1`,
    );
    const settings = resolveRetailWave1Settings(settingsRes.rows[0] ?? null);
    const deadDays = parseDeadDaysParam(
      url.searchParams.get("dead_days"),
      settings.retail_dead_stock_days,
    );
    const { page, pageSize } = parsePageParams(
      url.searchParams.get("page"),
      url.searchParams.get("page_size"),
    );
    return fetchStockHealth(client, settings, undefined, {
      deadDays,
      category: url.searchParams.get("category") ?? "",
      q: url.searchParams.get("q") ?? "",
      page: url.searchParams.get("page") === null ? undefined : page,
      pageSize,
      lastSoldFrom: from,
      lastSoldTo: to,
      branchId,
      windowDays: parseWindowDaysParam(url.searchParams.get("window_days")),
      mainBranchId: branchLock.mainBranchId,
    });
  });
  return NextResponse.json({ report });
}
