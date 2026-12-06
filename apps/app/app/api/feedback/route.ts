import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  getFeedbackAdmin,
  isFeedbackPeriod,
  type FeedbackPeriod,
} from "@/lib/feedback";

// GET /api/feedback?period=today|week|month|all&q=text — the admin
// Feedback page's one read: period stats (computed from the same
// table the list shows, so the two can never disagree) + the newest
// 500 rows in the period, optionally searched. Feedback is collected
// publicly but read ONLY here — owner/supervisor, behind the
// platform "feedback" feature switch.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "feedback");
  if (featureDenied) return featureDenied;

  const url = new URL(req.url);
  const periodParam = url.searchParams.get("period") ?? "month";
  if (!isFeedbackPeriod(periodParam)) {
    return badRequest("period must be today, week, month or all");
  }
  const period: FeedbackPeriod = periodParam;
  const qRaw = url.searchParams.get("q");
  const search = qRaw && qRaw.trim() ? qRaw.trim().slice(0, 100) : null;

  const payload = await withTenant(session.tenantId, async (client) => {
    const tenantRes = await client.query<{ name: string; slug: string }>(
      "SELECT name, slug FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    const { stats, rows } = await getFeedbackAdmin(client, period, search);
    return {
      tenant: tenantRes.rows[0] ?? { name: "", slug: "" },
      stats,
      rows,
    };
  });
  return NextResponse.json(payload);
}
