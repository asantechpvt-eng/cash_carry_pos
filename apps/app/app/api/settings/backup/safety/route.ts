import { NextResponse } from "next/server";
import {
  badRequest,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { listSafetySnapshots, readSafetySnapshot } from "@/lib/backup-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/settings/backup/safety            → the safety snapshots
 *   kept on the server for this tenant (newest first).
 * GET /api/settings/backup/safety?name=…     → download one snapshot.
 *
 * Owner + PIN-verified session. A safety snapshot is a full backup
 * (ZIP bundle, or JSON for snapshots taken before the ZIP format), so
 * it is gated exactly like the backup export. Names are validated
 * strictly server-side — a name can never point outside the tenant's
 * own backups folder.
 */
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;

  const name = new URL(req.url).searchParams.get("name");
  if (!name) {
    const snapshots = await listSafetySnapshots(session.tenantId);
    return NextResponse.json({ ok: true, snapshots });
  }
  const data = await readSafetySnapshot(session.tenantId, name);
  if (!data) return badRequest("That safety copy was not found");
  return new NextResponse(new Uint8Array(data), {
    status: 200,
    headers: {
      "Content-Type": name.endsWith(".zip")
        ? "application/zip"
        : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
