import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { PERIOD_RE } from "@/lib/accounting";
import { fail, isFailure } from "@/lib/till";
import {
  fetchSalarySheet,
  generateSalarySheet,
} from "@/lib/payroll";

// GET /api/payroll/sheets?period= — sheet list (with lines for one
// sheet via ?id=).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): Payroll & HR is owner-only and
  // needs a PIN-verified session — salaries are the most private
  // data in the system.
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const id = q.get("id");
  const period = q.get("period");
  if (id !== null && !isUuid(id)) return badRequest("id is invalid");
  if (period !== null && !PERIOD_RE.test(period)) {
    return badRequest("period must be YYYY-MM");
  }
  const data = await withTenant(session.tenantId, async (client) => {
    if (id) {
      const sheet = await fetchSalarySheet(client, id);
      return { sheet };
    }
    const where: string[] = [];
    const values: unknown[] = [];
    if (period) { values.push(period); where.push(`s.period = $${values.length}`); }
    const res = await client.query(
      `SELECT s.id, s.branch_id, b.name AS branch_name, s.period, s.status,
              s.total_net_paisa, s.journal_entry_id, s.finalized_at,
              s.created_at, s.updated_at,
              (SELECT count(*)::int FROM salary_sheet_lines l WHERE l.sheet_id = s.id) AS lines
         FROM salary_sheets s
         LEFT JOIN branches b ON b.id = s.branch_id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY s.period DESC, s.created_at DESC`,
      values,
    );
    return { sheets: res.rows };
  });
  if (id && !data.sheet) return badRequest("Salary sheet not found");
  return NextResponse.json(data);
}

// POST /api/payroll/sheets — generate (or regenerate) the DRAFT sheet
// for a period. Body: { period, branchId? }.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (typeof body.period !== "string" || !PERIOD_RE.test(body.period)) {
    return badRequest("period must be YYYY-MM");
  }
  const branchId = body.branchId ?? null;
  if (branchId !== null && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }
  const result = await withTenant(session.tenantId, async (client) => {
    if (branchId) {
      const b = await client.query("SELECT id FROM branches WHERE id = $1", [branchId]);
      if (b.rowCount === 0) return fail(400, { error: "Branch not found" });
    }
    return generateSalarySheet(client, session, body.period as string, branchId);
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ sheet: result }, { status: 201 });
}
