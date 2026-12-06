import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { countUnread, markNotificationsRead } from "@/lib/notifications";

// POST /api/notifications/read { id? } — mark one of the caller's own
// notifications read, or ALL of them when id is omitted. The update
// is scoped by user_id in SQL: a foreign id marks nothing.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const id = body.id ?? null;
  if (id !== null && !isUuid(id)) return badRequest("id must be a notification id");
  const result = await withTenant(session.tenantId, async (client) => {
    const marked = await markNotificationsRead(
      client,
      session.tenantId,
      session.userId,
      id as string | null,
    );
    const unread = await countUnread(client, session.tenantId, session.userId);
    return { marked, unread };
  });
  return NextResponse.json(result);
}
