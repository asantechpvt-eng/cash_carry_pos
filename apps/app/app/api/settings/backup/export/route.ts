import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { assembleBackupZip, verifyOwnPin } from "@/lib/backup-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/settings/backup/export  { pin }
 * Owner-only, PIN-verified session, and the PIN is re-checked against
 * the owner's own PIN hash in the body — downloading the restaurant's
 * entire dataset is a deliberate, confirmed act. The export is
 * assembled under RLS for the session tenant only, and the download
 * is audit-logged.
 *
 * The download is a ZIP bundle: data.json (the full dataset — staff
 * rows identity-only; password/PIN hashes and the FBR token are NEVER
 * in it) + media/ with the tenant's uploaded item photos.
 */
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const pin = typeof body.pin === "string" ? body.pin : "";
  if (!/^\d{4,6}$/.test(pin)) {
    return badRequest("Enter your PIN to download the backup");
  }

  const out = await withTenant(session.tenantId, async (client) => {
    const check = await verifyOwnPin(client, session.userId, pin);
    if (check === "no-pin") return { denied: "no-pin" as const };
    if (check === "wrong") return { denied: "wrong" as const };
    const assembled = await assembleBackupZip(client, session.tenantId);
    await audit(client, session, "backup.exported", "tenant", session.tenantId, {
      sections: assembled.summary,
      bytes: assembled.zip.length,
      media: assembled.mediaCount,
      mediaMissing: assembled.mediaMissing,
      format: "zip",
    });
    const slug =
      (assembled.file.tenant as { slug: string }).slug ?? "restaurant";
    return {
      zip: assembled.zip,
      filename: `asantech-backup-${slug}-${new Date().toISOString().slice(0, 10)}.zip`,
      summary: assembled.summary,
      mediaCount: assembled.mediaCount,
    };
  });
  if ("denied" in out) {
    return out.denied === "no-pin"
      ? badRequest("No PIN is set on your account — set a PIN first")
      : forbidden("Incorrect PIN");
  }
  return new NextResponse(new Uint8Array(out.zip), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${out.filename}"`,
      "Cache-Control": "no-store",
      "X-Backup-Orders": String(out.summary.historyOrders),
      "X-Backup-Media": String(out.mediaCount),
    },
  });
}
