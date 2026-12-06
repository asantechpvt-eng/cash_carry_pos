import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ACCOUNTING_DASHBOARD_ROLES } from "@/lib/finance-roles";
import {
  ownerDashboard,
  type OwnerPeriodPreset,
} from "@/lib/owner-dashboard";
import { parseReportFilters } from "@/lib/reports";

// GET /api/owner-dashboard?preset=today|week|month|custom&from=&to=
// The Accounting Dashboard — the cross-branch money view. Owner +
// accountant AND PIN-verified (ACCOUNTING_DASHBOARD_ROLES, the
// payroll posture: this page carries the whole business's profit
// picture, so a supervisor session never sees it; the accountant
// unlocks with their own PIN). Read-only: every figure comes from
// the canonical report/COGS/journal sources (see
// lib/owner-dashboard.ts for the per-figure provenance).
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
  const preset = presetRaw as OwnerPeriodPreset;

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
    ownerDashboard(client, preset, custom),
  );
  return NextResponse.json(data);
}
