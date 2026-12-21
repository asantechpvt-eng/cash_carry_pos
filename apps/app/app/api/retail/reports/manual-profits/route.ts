import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermissions } from "@/lib/retail-permissions";
import { parseManualProfitInput } from "@/lib/retail-manual-profits";
import {
  fetchManualProfits,
  insertManualProfit,
} from "@/lib/retail-manual-profits-store";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { resolveReportBranch } from "@/lib/retail-report-route";

// /api/retail/reports/manual-profits (Phase 5, Xona parity):
// hand-entered profit the till did not capture. Owner/supervisor
// only, gated on retail_counter (035 business-type gate first).
//
// GET ?from=&to= — the record list, newest first (defaults to the
// current calendar month). POST { profitDate, source, note?,
// amount | amountPaisa } — adds one record; the list is append-only
// (no edit/delete), so what the owner entered stays as entered.
// Other income never touches the journal or the sales totals.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

async function gate(session: NonNullable<Awaited<ReturnType<typeof requireSession>>>) {
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  return requirePermissions(session, ["reports_view", "profit_view", "report:manual-profits"]);
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;

  const params = new URL(req.url).searchParams;
  const today = currentShiftDate();
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !isRealDate(from)) {
    return badRequest("from must be a valid date in YYYY-MM-DD format");
  }
  if (!DATE_RE.test(to) || !isRealDate(to)) {
    return badRequest("to must be a valid date in YYYY-MM-DD format");
  }
  if (from > to) return badRequest("from must be on or before to");

  const records = await withTenant(session.tenantId, (client) =>
    fetchManualProfits(client, { from, to }, branch.branchId),
  );
  return NextResponse.json({
    from,
    to,
    records,
    totals: {
      count: records.length,
      total_paisa: records.reduce((s, r) => s + r.amount_paisa, 0),
    },
  });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;

  const branch = await resolveReportBranch(session, null);
  if ("denied" in branch) return branch.denied;
  const body = await readJson(req);
  const parsed = parseManualProfitInput(body);
  if ("error" in parsed) return badRequest(parsed.error);

  const record = await withTenant(session.tenantId, async (client) => {
    const created = await insertManualProfit(client, {
      input: parsed.input,
      tenantId: session.tenantId,
      branchId: branch.branchId,
      userId: session.userId,
    });
    await audit(client, session, "retail.manual_profit.create", "retail_manual_profit", created.id, {
      profit_date: parsed.input.profit_date,
      source: parsed.input.source,
      amount_paisa: parsed.input.amount_paisa,
    });
    return created;
  });
  return NextResponse.json({ record }, { status: 201 });
}
