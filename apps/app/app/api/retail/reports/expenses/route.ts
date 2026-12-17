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
import { currentShiftDate } from "@/lib/retail-shift-time";
import { resolveReportBranch } from "@/lib/retail-report-route";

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
  const permDenied = await requirePermission(session, "report:expenses");
  if (permDenied) return permDenied;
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

  // (Dec 12, owner: Reports shortcut) manual=1 keeps the
  // Expenses page's definition — AUTO categories (Salaries, Stock
  // Purchases) excluded — so the report the button lands on shows
  // the SAME figures as the page for the same range. Without it
  // the report keeps its all-rows view, unchanged.
  const manualOnly = params.get("manual") === "1";

  const result = await withTenant(session.tenantId, async (client) => {
    const list = await fetchRetailExpenses(client, { from, to, manualOnly, branchId: branch.branchId });
    // (223, owner Dec 10) Till Receiving in the same report: cash
    // in at the counter without a bill/khata, same rows the drawer
    // and My Today read — one value everywhere.
    const recRes = await client.query(
      `SELECT m.id, m.kind, m.business_date::text AS business_date,
              m.counter_no, m.amount_paisa, m.note, m.party_name,
              m.payment_method, rb.name AS bank_name,
              CASE WHEN h.id IS NOT NULL THEN 'Head Office — ' || h.name
                   WHEN a.code = '3000' THEN 'ACC Account'
                   ELSE COALESCE(a.name, 'Other Income') END AS type_name,
              b.name AS branch_name, u.full_name AS created_by_name,
              m.created_at
         FROM retail_cash_movements m
         LEFT JOIN branches b ON b.id = m.branch_id
         LEFT JOIN users u ON u.id = m.created_by
         LEFT JOIN accounts a ON a.id = m.account_head_id
         LEFT JOIN retail_banks rb ON rb.id = m.bank_id
         LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
        WHERE m.kind IN ('receiving', 'owner_cash_out')
          AND m.business_date >= $1::date AND m.business_date <= $2::date
          AND ($3::uuid IS NULL OR m.branch_id = $3)
        ORDER BY m.business_date DESC, m.created_at DESC`,
      [from, to, branch.branchId],
    );
    const receiving = recRes.rows.map((r) => ({
      id: r.id as string,
      kind: r.kind as string,
      business_date: r.business_date as string,
      counter_no: Number(r.counter_no),
      amount_paisa: Number(r.amount_paisa),
      type_name: (r.type_name as string | null) ?? null,
      party_name: (r.party_name as string | null) ?? null,
      payment_method: (r.payment_method as string | null) ?? "cash",
      bank_name: (r.bank_name as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      created_by_name: (r.created_by_name as string | null) ?? null,
    }));
    return {
      ...list,
      receiving,
      receiving_total_paisa: receiving
        .filter((r) => r.kind === "receiving")
        .reduce((sum, r) => sum + r.amount_paisa, 0),
      owner_cash_out_total_paisa: receiving
        .filter((r) => r.kind === "owner_cash_out")
        .reduce((sum, r) => sum + r.amount_paisa, 0),
    };
  });

  return NextResponse.json({ from, to, ...result });
}
