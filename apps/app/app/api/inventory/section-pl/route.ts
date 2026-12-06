import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireRole, requireSession, unauthorized, requireFeature } from "@/lib/api";
import { sectionPlReport, type PeriodFilters } from "@/lib/inventory";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { parseReportFilters } from "@/lib/reports";

// GET /api/inventory/section-pl?from=&to=&branchId= — Section Profit
// & Loss: per kitchen section, the sales its dishes earned and the
// food cost they consumed in the period (lib/section-pl.ts has the
// definitions; lib/inventory.ts sectionPlReport does the fetching).
//
// This is PROFIT — the money book — so the gate is the finance one,
// not the inventory one: ACCOUNTING_BOOKS_ROLES (owner + accountant)
// with PIN, exactly like /api/accounting/*. A supervisor runs the
// floor and sees stock values elsewhere in Inventory, but never
// this: the refusal is the plain figure-free 403 requireRole
// returns, and the Inventory tab that reads this route is only
// rendered for the same two roles.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const f: PeriodFilters = {
    from: parsed.filters.from,
    to: parsed.filters.to,
    branchId: parsed.filters.branchId,
  };
  const report = await withTenant(session.tenantId, (client) =>
    sectionPlReport(client, f),
  );
  return NextResponse.json({ sectionPl: report });
}
