import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { validateBackupFile } from "@/lib/backup";
import {
  currentTenantIdentity,
  decodeBackupUpload,
  MAX_RESTORE_BYTES,
} from "@/lib/backup-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/settings/backup/restore/validate  (multipart: file)
 * Owner + PIN session. Parses and validates the uploaded backup
 * against THIS tenant (format, version, slug match, internal
 * references, no credential material) and returns the per-section
 * counts the owner confirms on the summary screen. Nothing is written.
 */
export async function POST(req: Request) {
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

  const bytes = Buffer.from(await file.arrayBuffer());
  const decoded = decodeBackupUpload(bytes);
  if (!decoded.ok) {
    return NextResponse.json({ ok: false, errors: decoded.errors }, { status: 400 });
  }
  const identity = await withTenant(session.tenantId, (client) =>
    currentTenantIdentity(client, session.tenantId),
  );
  if (!identity) return badRequest("Tenant not found");
  const result = validateBackupFile(decoded.decoded.value, identity.slug);
  if (!result.ok) {
    return NextResponse.json({ ok: false, errors: result.errors }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    tenantName: identity.name,
    tenantSlug: identity.slug,
    fileTenantName: result.backup.tenant.name,
    exportedAt: result.backup.exportedAt,
    summary: result.backup.summary,
    bundleFormat: decoded.decoded.format,
    mediaInBundle: decoded.decoded.media.length,
  });
}
