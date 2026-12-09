import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchRetailExpenses } from "@/lib/retail-expenses-store";

// GET /api/retail/reports/expenses?from=YYYY-MM-DD&to=YYYY-MM-DD —
// the retail Expenses report (Phase 5, Xona parity): the shop's
// expenses with their categories, read-only. Owner/supervisor only,
// gated on retail_counter (035 business-type gate first).
//
// This is a READ-ONLY retail view over the shared expenses table
// (the same rows /api/accounting/expenses lists). It changes nothing
// about restaurant expenses: creating, editing and voiding stay on
// the accounting API with its PIN gate. Voided rows stay listed for
// the audit trail but are excluded from the totals — the books keep
// the trail and P&L comes from the journal, where a void nets to
// zero. Defaults to the current calendar month.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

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
  const permDenied = await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const today = todayInTenantTz();
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !isRealDate(from)) {
    return badRequest("from must be a valid date in YYYY-MM-DD format");
  }
  if (!DATE_RE.test(to) || !isRealDate(to)) {
    return badRequest("to must be a valid date in YYYY-MM-DD format");
  }
  if (from > to) return badRequest("from must be on or before to");

  const { expenses, by_category, total_paisa } = await withTenant(
    session.tenantId,
    (client) => fetchRetailExpenses(client, { from, to }),
  );

  return NextResponse.json({ from, to, expenses, by_category, total_paisa });
}
