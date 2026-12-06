import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ACCOUNTING_DASHBOARD_ROLES } from "@/lib/finance-roles";
import { ownerPnl, type PnlPreset } from "@/lib/owner-pnl";
import { parseReportFilters } from "@/lib/reports";

// GET /api/owner-dashboard/pnl?preset=today|week|month|custom&from=&to=
// The LIVE Profit & Loss (Train 36B): Sales − Food cost = Gross
// profit − Expenses (manual + finalized salaries; stock purchases
// deliberately excluded — already inside Food cost) = Net. Same
// gate as the rest of the Accounting Dashboard: owner + accountant,
// PIN-verified. Read-only; the posted journal P&L stays the official
// record — this is the live picture, labelled as such in the UI.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ACCOUNTING_DASHBOARD_ROLES, { pin: true });
  if (denied) return denied;

  const q = new URL(req.url).searchParams;
  const presetRaw = q.get("preset") ?? "month";
  if (!["today", "week", "month", "custom"].includes(presetRaw)) {
    return badRequest("preset must be today, week, month or custom");
  }
  const preset = presetRaw as PnlPreset;

  let custom: { from: string; to: string } | null = null;
  if (preset === "custom") {
    const parsed = parseReportFilters(q);
    if ("error" in parsed) return badRequest(parsed.error);
    const { from, to } = parsed.filters;
    if (!from || !to) {
      return badRequest("A custom period needs both from and to dates");
    }
    if (from > to) return badRequest("from must be on or before to");
    custom = { from, to };
  }

  const data = await withTenant(session.tenantId, (client) =>
    ownerPnl(client, preset, custom),
  );
  return NextResponse.json(data);
}
