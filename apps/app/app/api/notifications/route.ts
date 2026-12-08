import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireSession, sessionRole, unauthorized } from "@/lib/api";
import {
  countUnread,
  getNotificationPrefs,
  listNotifications,
  pruneOldNotifications,
} from "@/lib/notifications";
import { runNotificationSweeps } from "@/lib/notification-sweeps";

// GET /api/notifications?limit=30 — the signed-in user's own bell:
// newest rows + unread count + resolved prefs (the client needs the
// prefs to decide toast/sound for live arrivals).
//
// The read also DRIVES the sweeps (reservation-soon + the Smart
// Alerts fan-out): no cron exists in this stack, so the bell poll is
// the heartbeat — dedupe keys make repeat runs no-ops. A sweep
// failure must never fail the read, hence the guard. Retention: on a
// throttled basis (1-in-20 reads) the caller's rows older than 30
// days are pruned.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const limitRaw = Number(new URL(req.url).searchParams.get("limit") ?? 30);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
    : 30;
  const role = await sessionRole(session);

  const data = await withTenant(session.tenantId, async (client) => {
    try {
      // SAVEPOINT: withTenant runs one transaction, so a sweep SQL
      // error would abort it and fail the read below even though the
      // catch continues — the bell must never 500 because a sweep
      // broke (Dec 8 2026: the expiry sweep's untyped $2 aborted the
      // read). Roll back to the savepoint on failure so the read
      // below still runs in a healthy transaction.
      await client.query("SAVEPOINT notification_sweep");
      await runNotificationSweeps(client, session.tenantId, {
        userId: session.userId,
        role,
      });
      await client.query("RELEASE SAVEPOINT notification_sweep");
    } catch (err) {
      await client
        .query("ROLLBACK TO SAVEPOINT notification_sweep")
        .catch(() => undefined);
      console.error("[notifications] sweep failed (read continues):", err);
    }
    if (Math.random() < 1 / 20) {
      try {
        await pruneOldNotifications(client, session.tenantId, session.userId);
      } catch {
        /* retention is best-effort */
      }
    }
    const [notifications, unread, prefs] = await Promise.all([
      listNotifications(client, session.tenantId, session.userId, limit),
      countUnread(client, session.tenantId, session.userId),
      getNotificationPrefs(client, session.tenantId, session.userId),
    ]);
    return { notifications, unread, prefs };
  });
  return NextResponse.json(data);
}
