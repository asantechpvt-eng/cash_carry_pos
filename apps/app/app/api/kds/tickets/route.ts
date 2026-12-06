import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, requireSession, unauthorized, requireFeature, requireRestaurantTenant } from "@/lib/api";
import { fetchTicketDetails } from "@/lib/kot";

const ACTIVE_STATUSES = ["new", "acknowledged", "preparing", "ready"];
const ALL_STATUSES = [...ACTIVE_STATUSES, "served", "cancelled"];

// GET /api/kds/tickets?branchId=&stationId=&status=
// The KDS board's data. Default: the live board (new/acknowledged/
// preparing/ready). Pass status=served (etc.) for history, or
// status=all. Every ticket carries its line snapshots and a `stale`
// flag (older than the tenant's kds_stale_minutes, food outstanding).
//
// ORDER (audit fix, Oct 2026 — Full Audit v2 HIGH-1): newest first.
// The feed used to return the OLDEST `limit` tickets, so once 200+
// tickets sat active, today's slips never reached the board at all
// (the cap kept Oct 22–23 debris, zero of today). The cap now keeps
// the NEWEST work — today's tickets are always in the page. The
// board's KDS columns re-sort oldest-first client-side (KdsApp
// `visible`), so the kitchen's FIFO queue order is unchanged; the
// paper slip list sorts newest-first itself (lib/kds-paper).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const stationId = q.get("stationId");
  const status = q.get("status");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (stationId !== null && !isUuid(stationId)) return badRequest("stationId is invalid");
  if (status !== null && status !== "all" && !ALL_STATUSES.includes(status)) {
    return badRequest(`status must be one of: ${ALL_STATUSES.join(", ")}, all`);
  }
  const limitRaw = Number(q.get("limit") ?? 200);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 200;

  const tickets = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (branchId) { values.push(branchId); where.push(`t.branch_id = $${values.length}`); }
    if (stationId) { values.push(stationId); where.push(`t.station_id = $${values.length}`); }
    if (status === null) {
      values.push(ACTIVE_STATUSES);
      where.push(`t.status = ANY($${values.length})`);
    } else if (status !== "all") {
      values.push(status);
      where.push(`t.status = $${values.length}`);
    }
    values.push(limit);
    const ids = await client.query<{ id: string }>(
      `SELECT t.id FROM kot_tickets t
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY t.created_at DESC LIMIT $${values.length}`,
      values,
    );
    // Batch fetch (audit fix, Oct 2026 — M-1): one detail read for
    // the whole page, field-for-field the old per-ticket loop's
    // shape — see fetchTicketDetails in lib/kot.ts.
    return fetchTicketDetails(
      client,
      ids.rows.map((r) => r.id),
    );
  });
  return NextResponse.json({ tickets });
}
