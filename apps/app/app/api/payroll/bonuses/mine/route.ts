import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const KARACHI_MONTH = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit",
});

// GET /api/payroll/bonuses/mine?month=YYYY-MM — MY bonuses,
// view-only (owner addition, Oct 19 2026), beside My Attendance and
// My Advances in the self area.
//
// Canonical source: payroll_adjustments kind='bonus' — the bonus
// rows Payroll & HR already records per member per period and the
// salary sheet already pays out as its "Bonus" line. This endpoint
// invents NO parallel bonus model; when the Accounting build's
// richer per-staff bonus records land, they will feed this same
// view. Self-scoped like its siblings: a foreign userId is a loud
// 403, and there is no write verb here.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const q = new URL(req.url).searchParams;
  const askedFor = q.get("userId");
  if (askedFor !== null && askedFor !== session.userId) {
    return forbidden("You can only view your own bonuses");
  }
  const month = q.get("month") ?? KARACHI_MONTH.format(new Date());
  if (!MONTH_RE.test(month)) return badRequest("month must be YYYY-MM");

  const data = await withTenant(session.tenantId, async (client) => {
    const rows = await client.query(
      `SELECT id, period, amount_paisa, note, created_at
         FROM payroll_adjustments
        WHERE user_id = $1 AND kind = 'bonus' AND period = $2
        ORDER BY created_at DESC`,
      [session.userId, month],
    );
    const total = await client.query<{ sum: string | number }>(
      `SELECT COALESCE(sum(amount_paisa), 0) AS sum
         FROM payroll_adjustments
        WHERE user_id = $1 AND kind = 'bonus'`,
      [session.userId],
    );
    return {
      bonuses: rows.rows.map((r) => ({
        id: r.id,
        period: r.period,
        amount_paisa: Number(r.amount_paisa),
        note: r.note,
        given_on: new Date(r.created_at).toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }),
      })),
      period_total_paisa: rows.rows.reduce((s, r) => s + Number(r.amount_paisa), 0),
      total_paisa: Number(total.rows[0]?.sum ?? 0),
    };
  });
  return NextResponse.json({ month, ...data });
}
