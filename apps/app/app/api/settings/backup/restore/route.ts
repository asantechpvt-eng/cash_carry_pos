import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { validateBackupFile } from "@/lib/backup";
import {
  applyRestore,
  assembleBackupZip,
  currentTenantIdentity,
  decodeBackupUpload,
  MAX_RESTORE_BYTES,
  verifyOwnPin,
  writeRestoredMedia,
  writeSafetySnapshotZip,
} from "@/lib/backup-server";
import { demoGuard } from "@/lib/demo-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/settings/backup/restore  (multipart: file, confirmName, pin)
 *
 * The restore is deliberately hard to trigger by accident:
 *   1. Owner role + PIN-verified session.
 *   2. The file must validate against THIS tenant (slug match). Both
 *      the current ZIP bundle and the older bare-JSON backup are
 *      accepted; anything else is refused with a plain message.
 *   3. The owner must type the restaurant's exact name AND re-enter
 *      their own PIN.
 *   4. BEFORE anything changes, the server writes a safety snapshot
 *      (a fresh ZIP backup of the current data, photos included) to
 *      the tenant media volume at <MEDIA_DIR>/<tenant>/backups/.
 *      If the snapshot cannot be written, the restore does not run.
 *      The snapshot stays downloadable from the result screen.
 *   5. The setup replace then runs in ONE transaction (see
 *      lib/backup-server.ts for the exact boundary: orders/invoice
 *      history are never touched; history-referenced rows are
 *      deactivated, not deleted; existing staff accounts untouched).
 *   6. Bundle photos are written back AFTER the transaction commits.
 * The restore is audit-logged with the per-section outcome.
 */
export async function POST(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return badRequest("Expected a file upload");
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return badRequest("Choose a backup file first");
  }
  if (file.size > MAX_RESTORE_BYTES) {
    return badRequest(
      `The file is larger than ${Math.round(MAX_RESTORE_BYTES / (1024 * 1024))} MB — too large for a backup file`,
    );
  }
  const confirmName = String(form.get("confirmName") ?? "").trim();
  const pin = String(form.get("pin") ?? "");
  if (!/^\d{4,6}$/.test(pin)) {
    return badRequest("Enter your PIN to confirm the restore");
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const decoded = decodeBackupUpload(bytes);
  if (!decoded.ok) {
    return NextResponse.json(
      { ok: false, errors: decoded.errors },
      { status: 400 },
    );
  }

  // Identity + PIN + name confirmation (read-only pass).
  const gate = await withTenant(session.tenantId, async (client) => {
    const identity = await currentTenantIdentity(client, session.tenantId);
    if (!identity) return { error: "tenant" as const };
    const pinCheck = await verifyOwnPin(client, session.userId, pin);
    if (pinCheck === "no-pin") return { error: "no-pin" as const };
    if (pinCheck === "wrong") return { error: "wrong-pin" as const };
    if (confirmName.toLowerCase() !== identity.name.trim().toLowerCase()) {
      return { error: "name-mismatch" as const, expected: identity.name };
    }
    return { identity };
  });
  if ("error" in gate) {
    if (gate.error === "wrong-pin") return forbidden("Incorrect PIN");
    if (gate.error === "no-pin") {
      return badRequest("No PIN is set on your account — set a PIN first");
    }
    if (gate.error === "name-mismatch") {
      return badRequest(
        `Type the restaurant name exactly as shown (${gate.expected}) to confirm`,
      );
    }
    return badRequest("Tenant not found");
  }

  const validation = validateBackupFile(decoded.decoded.value, gate.identity.slug);
  if (!validation.ok) {
    return NextResponse.json(
      { ok: false, errors: validation.errors },
      { status: 400 },
    );
  }

  // Safety snapshot FIRST — a fresh ZIP backup of the data as it is
  // now. If this write fails the restore never starts.
  const snapshot = await withTenant(session.tenantId, async (client) => {
    const assembled = await assembleBackupZip(client, session.tenantId);
    return writeSafetySnapshotZip(session.tenantId, assembled.zip);
  });

  // The replace itself — one transaction, audit row inside it.
  const result = await withTenant(session.tenantId, async (client) => {
    const applied = await applyRestore(
      client,
      session.tenantId,
      session.userId,
      validation.backup,
    );
    await audit(client, session, "backup.restored", "tenant", session.tenantId, {
      snapshot,
      exportedAt: validation.backup.exportedAt,
      sections: applied.sections,
      staffCreated: applied.staffCreated,
      staffSkipped: applied.staffSkipped,
      staffSkippedNoRole: applied.staffSkippedNoRole,
      employeeProfilesRestored: applied.employeeProfilesRestored,
      employeeProfilesSkipped: applied.employeeProfilesSkipped,
      bundleFormat: decoded.decoded.format,
      mediaInBundle: decoded.decoded.media.length,
    });
    return applied;
  });

  // Photos go back only after the data restore has committed.
  const media = await writeRestoredMedia(session.tenantId, decoded.decoded.media);

  return NextResponse.json({ ok: true, snapshot, result, media });
}
