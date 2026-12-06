import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ACCOUNTING_DASHBOARD_ROLES } from "@/lib/finance-roles";
import { isGlancePreset, type GlancePreset } from "@/lib/owner-glance";
import { ownerGlance } from "@/lib/owner-glance-server";

// GET /api/owner-dashboard/glance?preset=today|week|month
// The Owner Clarity strip: live Sales / Stock in / Stock out /
// Expenses / Estimated profit for the period, plus the expenses
// breakdown. Same gate as the Accounting Dashboard itself — owner
// + accountant AND PIN-verified (ACCOUNTING_DASHBOARD_ROLES).
// Read-only; figures come from the canonical sources (Reports'
// dailySales, the stock_movements ledger, the recorded-expenses
// store — see lib/owner-glance-server.ts). The posted journal P&L
// is not touched and stays the official profit figure.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ACCOUNTING_DASHBOARD_ROLES, { pin: true });
  if (denied) return denied;

  const presetRaw = new URL(req.url).searchParams.get("preset") ?? "today";
  if (!isGlancePreset(presetRaw)) {
    return badRequest("preset must be today, week or month");
  }
  const preset = presetRaw as GlancePreset;

  const data = await withTenant(session.tenantId, (client) =>
    ownerGlance(client, preset),
  );
  return NextResponse.json(data);
}
