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
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchReportScopeMeta, resolveReportScope } from "@/lib/retail-counter-session";
import { currentShiftDate, shiftDateSql } from "@/lib/retail-shift-time";

// GET /api/retail/reports/owner-capital?from&to&branch=<id|all>[&format=csv]
// — ACC Account Report (owner Dec 10, 2026 ~01:38-01:39, exact
// name). Date-wise ACC Account in / Head Office out, against
// what, with a running total:
//   Capital in   — expense paid by ACC Account, supplier payment
//                  by ACC Account, counter Receiving
//   Head Office — customer receipt into ACC Account (owner took
//                  the shop's money), Head Office from counter
// Every row is the same entry Account Transactions / Account Heads
// read (journal-backed), so figures tie everywhere. Owner /
// supervisor only; a cashier gets 403. Export = screen (same rows).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "report:owner-capital");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const today = currentShiftDate();
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from/to must be YYYY-MM-DD");
  }
  if (from > to) return badRequest("from must be on or before to");
  const branchParam = params.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    parsedBranch.branchId !== null &&
    !meta.branches.some((b) => b.id === parsedBranch.branchId)
  ) {
    return badRequest("Unknown branch");
  }
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: parsedBranch.branchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = scoped.scope.branchId;

  const result = await withTenant(session.tenantId, async (client) => {
    const branchVal = branchId;
    const res = await client.query(
      `SELECT * FROM (
         SELECT e.expense_date::text AS date, e.created_at,
                'capital_in' AS direction, 'Expense' AS against_type,
                a.name AS against_name, e.note, e.paid_by AS person,
                e.amount_paisa, b.name AS branch_name,
                u.full_name AS recorded_by
           FROM expenses e
           JOIN accounts a ON a.id = e.account_id
           LEFT JOIN branches b ON b.id = e.branch_id
           LEFT JOIN users u ON u.id = e.created_by
          WHERE e.status = 'active' AND e.paid_from = 'owner_pocket'
            AND e.expense_date >= $1::date AND e.expense_date <= $2::date
            AND ($3::uuid IS NULL OR e.branch_id = $3)
         UNION ALL
         SELECT ${shiftDateSql("t.created_at")}::text,
                t.created_at, 'capital_in', 'Supplier payment',
                sup.name, t.note, t.capital_person, -t.amount_paisa, b.name, u.full_name
           FROM supplier_transactions t
           JOIN suppliers sup ON sup.id = t.supplier_id
           LEFT JOIN branches b ON b.id = t.branch_id
           LEFT JOIN users u ON u.id = t.created_by
          WHERE t.kind = 'payment' AND t.payment_method = 'owner_pocket'
            AND ${shiftDateSql("t.created_at")} >= $1::date
            AND ${shiftDateSql("t.created_at")} <= $2::date
            AND ($3::uuid IS NULL OR t.branch_id = $3)
         UNION ALL
         SELECT m.business_date::text, m.created_at, 'capital_in',
                'Cash receiving',
                CASE WHEN h.id IS NOT NULL THEN 'Head Office — ' || h.name ELSE 'ACC Account' END,
                m.note, m.party_name, m.amount_paisa, b.name, u.full_name
           FROM retail_cash_movements m
           JOIN accounts a ON a.id = m.account_head_id AND a.code = '3000'
           LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
           LEFT JOIN branches b ON b.id = m.branch_id
           LEFT JOIN users u ON u.id = m.created_by
          WHERE m.kind = 'receiving'
            AND m.business_date >= $1::date AND m.business_date <= $2::date
            AND ($3::uuid IS NULL OR m.branch_id = $3)
         UNION ALL
         -- (Dec 11, owner ~11:07) Expense paid FROM a Head Office
         -- account: the journal credits Owner's Equity (3000), so
         -- the equity view reads it as capital in — against
         -- 'Expense', name 'head (Head Office — account)'. The
         -- Head Office ledger shows the same row as Paid Out.
         SELECT e.expense_date::text, e.created_at, 'capital_in',
                'Expense',
                a.name || ' (Head Office — ' || h.name || ')',
                e.note, e.paid_to, e.amount_paisa, b.name, u.full_name
           FROM expenses e
           JOIN accounts a ON a.id = e.account_id
           JOIN h_office_accounts h ON h.id = e.h_office_account_id
           LEFT JOIN branches b ON b.id = e.branch_id
           LEFT JOIN users u ON u.id = e.created_by
          WHERE e.status = 'active' AND e.paid_from = 'h_office'
            AND e.expense_date >= $1::date AND e.expense_date <= $2::date
            AND ($3::uuid IS NULL OR e.branch_id = $3)
         UNION ALL
         SELECT ${shiftDateSql("t.created_at")}::text,
                t.created_at, 'drawings_out', 'Customer receipt',
                c.name, t.note, t.capital_person, -t.amount_paisa, b.name, u.full_name
           FROM credit_transactions t
           JOIN customers c ON c.id = t.customer_id
           LEFT JOIN branches b ON b.id = t.branch_id
           LEFT JOIN users u ON u.id = t.created_by
          WHERE t.kind = 'payment' AND t.payment_method = 'owner_pocket'
            AND ${shiftDateSql("t.created_at")} >= $1::date
            AND ${shiftDateSql("t.created_at")} <= $2::date
            AND ($3::uuid IS NULL OR t.branch_id = $3)
         UNION ALL
         -- (227) Receiving by ACC Account: bande ne pocket se rakha,
         -- drawer/bank untouched — drawings side, naam ke saath.
         SELECT m.business_date::text, m.created_at, 'drawings_out',
                'Receiving',
                CASE WHEN a.code = '3000' THEN 'ACC Account'
                     ELSE COALESCE(a.name, 'Other Income') END,
                m.note, m.party_name, m.amount_paisa, b.name, u.full_name
           FROM retail_cash_movements m
           LEFT JOIN accounts a ON a.id = m.account_head_id
           LEFT JOIN branches b ON b.id = m.branch_id
           LEFT JOIN users u ON u.id = m.created_by
          WHERE m.kind = 'receiving' AND m.payment_method = 'owner_pocket'
            AND m.business_date >= $1::date AND m.business_date <= $2::date
            AND ($3::uuid IS NULL OR m.branch_id = $3)
         UNION ALL
         SELECT m.business_date::text, m.created_at, 'drawings_out',
                'Head Office', 'Head Office',
                m.note, m.party_name, m.amount_paisa, b.name, u.full_name
           FROM retail_cash_movements m
           LEFT JOIN branches b ON b.id = m.branch_id
           LEFT JOIN users u ON u.id = m.created_by
          WHERE m.kind = 'owner_cash_out'
            AND m.business_date >= $1::date AND m.business_date <= $2::date
            AND ($3::uuid IS NULL OR m.branch_id = $3)
       ) rows
       ORDER BY date ASC, created_at ASC`,
      [from, to, branchVal],
    );
    const personParam = params.get("person")?.trim() || null;
    const personTotals = new Map<string, { person: string; capital_in_paisa: number; drawings_out_paisa: number; net_paisa: number }>();
    for (const r of res.rows) {
      const person = ((r.person as string | null) ?? "").trim() || "—";
      const t = personTotals.get(person) ?? { person, capital_in_paisa: 0, drawings_out_paisa: 0, net_paisa: 0 };
      const amt = Number(r.amount_paisa);
      if (r.direction === "capital_in") { t.capital_in_paisa += amt; t.net_paisa += amt; }
      else { t.drawings_out_paisa += amt; t.net_paisa -= amt; }
      personTotals.set(person, t);
    }
    const filtered = personParam
      ? res.rows.filter((r) => (((r.person as string | null) ?? "").trim() || "—") === personParam)
      : res.rows;
    let running = 0;
    let capitalIn = 0;
    let drawingsOut = 0;
    const rows = filtered.map((r) => {
      const amount = Number(r.amount_paisa);
      if (r.direction === "capital_in") {
        capitalIn += amount;
        running += amount;
      } else {
        drawingsOut += amount;
        running -= amount;
      }
      return {
        date: r.date as string,
        direction: r.direction as string,
        against_type: r.against_type as string,
        against_name: (r.against_name as string | null) ?? null,
        person: ((r.person as string | null) ?? "").trim() || null,
        note: (r.note as string | null) ?? null,
        amount_paisa: amount,
        running_total_paisa: running,
        branch_name: (r.branch_name as string | null) ?? null,
        recorded_by: (r.recorded_by as string | null) ?? null,
      };
    });
    return { rows, capitalIn, drawingsOut, running, personTotals: [...personTotals.values()].sort((a, b) => a.person.localeCompare(b.person)) };
  });

  if (params.get("format") === "csv") {
    const lines = [
      "Date,Type,Against,Name,Person,Note,Branch,Recorded by,Capital In (Rs),Head Office (Rs),Running Total (Rs)",
      ...result.rows.map((r) =>
        [
          r.date,
          r.direction === "capital_in" ? "ACC Account" : "Head Office",
          r.against_type,
          r.against_name ?? "",
          r.person ?? "",
          r.note ?? "",
          r.branch_name ?? "",
          r.recorded_by ?? "",
          r.direction === "capital_in" ? (r.amount_paisa / 100).toFixed(2) : "",
          r.direction === "drawings_out" ? (r.amount_paisa / 100).toFixed(2) : "",
          (r.running_total_paisa / 100).toFixed(2),
        ]
          .map(csvCell)
          .join(","),
      ),
      [
        "", "", "", "Total", "", "", "", "",
        (result.capitalIn / 100).toFixed(2),
        (result.drawingsOut / 100).toFixed(2),
        (result.running / 100).toFixed(2),
      ]
        .map(csvCell)
        .join(","),
    ];
    return new Response(lines.join("\n"), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="owner-capital-report-${from}-${to}.csv"`,
      },
    });
  }

  return NextResponse.json({
    from,
    to,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
    rows: result.rows,
    capital_in_paisa: result.capitalIn,
    drawings_out_paisa: result.drawingsOut,
    net_paisa: result.running,
    person_totals: result.personTotals,
  });
}
