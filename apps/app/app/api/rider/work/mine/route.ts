import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireRestaurantTenant,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { getRiderWork } from "@/lib/rider-work-server";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const KARACHI_MONTH = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit",
});

// GET /api/rider/work/mine?month=YYYY-MM — MY deliveries &
// earnings, view-only (owner addition, Oct 19 2026: the rider is a
// full staff member; the work block fits HIS job). Strictly
// self-scoped — the proven rider-privacy rule: figures are bound to
// session.userId in SQL; naming another rider is a loud 403 and a
// rider sees ZERO of another rider's data. A settled day shows its
// immutable settlement snapshot; nothing here can change anything.
// Non-riders get { is_rider: false } so the account page can hide
// the card quietly.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;

  const q = new URL(req.url).searchParams;
  const askedFor = q.get("userId");
  if (askedFor !== null && askedFor !== session.userId) {
    return forbidden("You can only view your own deliveries");
  }
  const month = q.get("month") ?? KARACHI_MONTH.format(new Date());
  if (!MONTH_RE.test(month)) return badRequest("month must be YYYY-MM");

  if (session.role !== "rider") {
    return NextResponse.json({ is_rider: false });
  }
  const view = await withTenant(session.tenantId, (client) =>
    getRiderWork(client, session.userId, month),
  );
  return NextResponse.json({ is_rider: true, ...view });
}
