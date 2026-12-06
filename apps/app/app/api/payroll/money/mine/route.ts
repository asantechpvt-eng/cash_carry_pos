import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  forbidden,
  badRequest,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { PERIOD_RE } from "@/lib/accounting";
import { myMoneyView } from "@/lib/payroll";

const KARACHI_MONTH = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit",
});

// GET /api/payroll/money/mine?period=YYYY-MM — MY money: the
// signed-in staff member's OWN salary position for one month
// (owner order, Oct 22 2026: a staff member sees only his own
// salary, each deduction WITH its reason, his bonuses and his
// net). The figures are the salary sheet's own line — frozen
// when the month is finalized, the live computeSalaryLine
// otherwise — assembled by lib/payroll myMoneyView over the
// member's own rows only (lib/my-money does the labelling).
//
// Self-scoped like its "mine" siblings: there is no userId of
// anyone else to ask for — a foreign userId parameter is a loud
// 403, never a lookup. No PIN gate: this is the member's own
// data on his own signed-in session, the same pattern as My
// Advances / My Bonuses (the finance lockdown gates OTHER
// people's money, not a member's view of his own). Read-only:
// no write verb exists here.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const q = new URL(req.url).searchParams;
  const askedFor = q.get("userId");
  if (askedFor !== null && askedFor !== session.userId) {
    return forbidden("You can only view your own money");
  }
  const period = q.get("period") ?? KARACHI_MONTH.format(new Date());
  if (!PERIOD_RE.test(period)) return badRequest("period must be YYYY-MM");

  const money = await withTenant(session.tenantId, (client) =>
    myMoneyView(client, session.userId, period),
  );
  return NextResponse.json({ user_id: session.userId, period, money });
}
