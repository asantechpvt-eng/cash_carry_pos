import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optInt,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { PERIOD_RE } from "@/lib/accounting";
import { fail, isFailure } from "@/lib/till";
import { isEmployeeMonthFinalized } from "@/lib/payroll";

const KINDS = ["advance", "fine", "bonus"] as const;

// GET /api/payroll/adjustments?period=YYYY-MM (&userId=)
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
  const period = q.get("period");
  const userId = q.get("userId");
  if (period !== null && !PERIOD_RE.test(period)) {
    return badRequest("period must be YYYY-MM");
  }
  if (userId !== null && !isUuid(userId)) return badRequest("userId is invalid");
  const adjustments = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (period) { values.push(period); where.push(`a.period = $${values.length}`); }
    if (userId) { values.push(userId); where.push(`a.user_id = $${values.length}`); }
    const res = await client.query(
      `SELECT a.id, a.user_id, u.full_name, a.period, a.kind, a.amount_paisa,
              a.note, a.created_by, a.created_at,
              -- Locked once the employee's sheet for that month is
              -- finalized (the record has settled into history) —
              -- drives the tab's Edit/Delete affordances; the [id]
              -- route enforces the same rule server-side.
              EXISTS (
                SELECT 1 FROM salary_sheet_lines l
                  JOIN salary_sheets s ON s.id = l.sheet_id
                 WHERE l.user_id = a.user_id AND s.period = a.period
                   AND s.status = 'finalized'
              ) AS locked
         FROM payroll_adjustments a
         JOIN users u ON u.id = a.user_id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY a.created_at DESC LIMIT 500`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ adjustments });
}

// POST /api/payroll/adjustments — { userId, period, kind, amountPaisa, note? }.
// A month sealed by a finalized salary sheet refuses new adjustments
// (409 SHEET_FINALIZED): the frozen sheet is the record, and changing
// its inputs afterwards would make it a lie.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.userId)) return badRequest("userId is required");
  if (typeof body.period !== "string" || !PERIOD_RE.test(body.period)) {
    return badRequest("period must be YYYY-MM");
  }
  if (!KINDS.includes(body.kind as (typeof KINDS)[number])) {
    return badRequest(`kind must be one of: ${KINDS.join(", ")}`);
  }
  const amount = optInt(body.amountPaisa, -1, 1, 1_000_000_000);
  if (amount === null || amount <= 0) {
    return badRequest("amountPaisa must be a positive integer");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note is invalid");

  const result = await withTenant(session.tenantId, async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1", [body.userId]);
    if (user.rowCount === 0) return fail(400, { error: "User not found" });
    if (await isEmployeeMonthFinalized(client, body.userId as string, body.period as string)) {
      return fail(409, {
        error: `The salary sheet for ${body.period} is finalized — adjustments for that month are closed`,
        code: "SHEET_FINALIZED",
      });
    }
    const res = await client.query(
      `INSERT INTO payroll_adjustments
         (tenant_id, user_id, period, kind, amount_paisa, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, created_at`,
      [
        session.tenantId, body.userId, body.period, body.kind,
        amount, note, session.userId,
      ],
    );
    await audit(client, session, "payroll.adjustment_add", "user", body.userId as string, {
      period: body.period, kind: body.kind, amount_paisa: amount,
    });
    return { adjustment: { id: res.rows[0].id, ...body, created_at: res.rows[0].created_at } };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
