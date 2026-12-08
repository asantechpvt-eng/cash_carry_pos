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
import { DATE_RE } from "@/lib/accounting";
import { fail, isFailure } from "@/lib/till";

// Tracked staff advances (staff pack, 031). A tracked advance is a
// BALANCE, not a one-month deduction: it stays open across salary
// sheets, each finalized sheet deducts min(outstanding, net) from it
// (oldest first), and the remainder carries forward — see
// lib/payroll.ts. This is deliberately separate from the 011
// payroll_adjustments 'advance' kind, which remains a flat per-month
// deduction with no balance.
//
// Gate: the payroll roles (lib/payroll-gate), PIN-verified — widened
// from owner-only with the Accounting Dashboard build; the
// supervisor/manager never sees advances (salary privacy). Edits and
// deletes live in advances/[id] and are locked once a finalized
// salary sheet has settled any part of an advance.

// GET /api/payroll/advances — every advance (newest first) with its
// settled/remaining split, plus the per-staff outstanding summary the
// Advances tab renders.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const data = await withTenant(session.tenantId, async (client) => {
    const advances = await client.query(
      `SELECT a.id, a.user_id, u.full_name, u.staff_code,
              a.amount_paisa,
              COALESCE(s.settled, 0)::bigint AS settled_paisa,
              (a.amount_paisa - COALESCE(s.settled, 0))::bigint AS remaining_paisa,
              a.given_on::text AS given_on, a.note, a.status,
              a.created_by, cb.full_name AS created_by_name,
              a.created_at
         FROM staff_advances a
         JOIN users u ON u.id = a.user_id
         LEFT JOIN users cb ON cb.id = a.created_by
         LEFT JOIN (
           SELECT advance_id, sum(amount_paisa) AS settled
             FROM staff_advance_settlements GROUP BY advance_id
         ) s ON s.advance_id = a.id
        ORDER BY a.given_on DESC, a.created_at DESC`,
    );
    const outstanding = await client.query(
      `SELECT a.user_id, u.full_name, u.staff_code,
              COALESCE(sum(a.amount_paisa - COALESCE(s.settled, 0)), 0)::bigint
                AS outstanding_paisa,
              count(*)::int AS open_advances
         FROM staff_advances a
         JOIN users u ON u.id = a.user_id
         LEFT JOIN (
           SELECT advance_id, sum(amount_paisa) AS settled
             FROM staff_advance_settlements GROUP BY advance_id
         ) s ON s.advance_id = a.id
        WHERE a.status = 'open'
        GROUP BY a.user_id, u.full_name, u.staff_code
       HAVING sum(a.amount_paisa - COALESCE(s.settled, 0)) > 0
        ORDER BY outstanding_paisa DESC, u.full_name`,
    );
    return { advances: advances.rows, outstanding: outstanding.rows };
  });
  return NextResponse.json(data);
}

// POST /api/payroll/advances — record an advance given to a staff
// member. Body: { userId, amountPaisa, givenOn?, note? }.
// Advances are date-based, not period-based: there is NO finalized-
// month refusal — an advance simply applies to the next finalized
// salary sheet from now on, in given_on order.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.userId)) return badRequest("userId is invalid");
  const amount = optInt(body.amountPaisa, -1, 1, 1_000_000_000);
  if (amount === null || amount <= 0) {
    return badRequest("amountPaisa must be a positive integer");
  }
  if (
    body.givenOn !== undefined &&
    (typeof body.givenOn !== "string" || !DATE_RE.test(body.givenOn))
  ) {
    return badRequest("givenOn must be YYYY-MM-DD");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note is invalid");
  const result = await withTenant(session.tenantId, async (client) => {
    const user = await client.query(
      `SELECT u.id,
              (u.is_active OR (u.email IS NULL AND u.role_id IS NULL)) AS is_active,
              COALESCE(p.employment_status, 'active') AS employment_status
         FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id
        WHERE u.id = $1`,
      [body.userId],
    );
    if (!user.rows[0]) return fail(404, { error: "Staff member not found" });
    if (!user.rows[0].is_active || user.rows[0].employment_status !== "active") {
      return fail(400, {
        error: "That staff account is deactivated — reactivate it before giving an advance",
        code: "USER_INACTIVE",
      });
    }
    const ins = await client.query(
      `INSERT INTO staff_advances
         (tenant_id, user_id, amount_paisa, given_on, note, created_by)
       VALUES ($1, $2, $3, COALESCE($4::date, (now() AT TIME ZONE 'Asia/Karachi')::date), $5, $6)
       RETURNING id, given_on::text AS given_on`,
      [
        session.tenantId,
        body.userId,
        amount,
        typeof body.givenOn === "string" ? body.givenOn : null,
        note,
        session.userId,
      ],
    );
    await audit(client, session, "payroll.advance_create", "staff_advance", ins.rows[0].id, {
      user_id: body.userId, amount_paisa: amount, given_on: ins.rows[0].given_on,
    });
    return { id: ins.rows[0].id as string };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ advance: result }, { status: 201 });
}
