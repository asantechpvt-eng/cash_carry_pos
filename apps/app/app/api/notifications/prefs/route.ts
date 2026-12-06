import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { validatePrefsInput } from "@/lib/notification-kinds";
import {
  getNotificationPrefs,
  putNotificationPrefs,
} from "@/lib/notifications";

// GET /api/notifications/prefs — the caller's own notification
// preferences (absent row = everything on).
// PUT /api/notifications/prefs — replace them. The body is strictly
// validated (lib/notification-kinds.validatePrefsInput): unknown
// kinds, unknown keys or non-boolean switches are a 400, never a
// silent partial write. Prefs govern ONLY the toast popup and the
// sound — the bell row is always recorded.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const prefs = await withTenant(session.tenantId, (client) =>
    getNotificationPrefs(client, session.tenantId, session.userId),
  );
  return NextResponse.json({ prefs });
}

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const prefs = validatePrefsInput(body);
  if (!prefs) {
    return badRequest(
      "prefs must be { muted?: boolean, kinds?: { <kind>: { toast?: boolean, sound?: boolean } } }",
    );
  }
  await withTenant(session.tenantId, (client) =>
    putNotificationPrefs(client, session.tenantId, session.userId, prefs),
  );
  return NextResponse.json({ prefs });
}
