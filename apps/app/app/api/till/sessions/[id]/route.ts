import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  isUuid,
  notFound,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { sessionSummary } from "@/lib/till";

// GET /api/till/sessions/[id] — one session with its live drawer summary.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Session not found");
  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("SELECT * FROM till_sessions WHERE id = $1", [id]);
    if (res.rowCount === 0) return null;
    const row = res.rows[0];
    return { session: row, summary: await sessionSummary(client, row) };
  });
  if (!result) return notFound("Session not found");
  return NextResponse.json(result);
}
