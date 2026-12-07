import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchTopSelling } from "@/lib/retail-top-selling-store";

// GET /api/retail/reports/top-selling?days=7|30|90&limit=20 — the
// Top Selling ranking (Phase 5, Xona parity). Owner/supervisor
// only, gated on retail_counter (035 business-type gate first).
//
// Ranked by REVENUE over the window's completed sales, with units
// sold, bills, average price and profit per product. Profit is the
// gross profit ESTIMATE (revenue − lines at current product cost,
// the lib/retail-dashboard.ts convention) and is named
// "Profit (est.)" on screen and in exports.
const ROLES = ["owner", "supervisor"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const daysRaw = params.get("days") ?? "30";
  const days = Number(daysRaw);
  if (!["7", "30", "90"].includes(daysRaw) || !Number.isInteger(days)) {
    return badRequest("days must be 7, 30 or 90");
  }
  const limitRaw = params.get("limit") ?? "20";
  const limit = Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return badRequest("limit must be between 1 and 100");
  }
  // Premium filters (owner Dec 7, 2026): ?department=<uuid>|general
  // narrows the ranking to one department.
  const department = params.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }

  const report = await withTenant(session.tenantId, (client) =>
    fetchTopSelling(client, { days, limit, departmentId: department ?? null }),
  );

  return NextResponse.json(report);
}
