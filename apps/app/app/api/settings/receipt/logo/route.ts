import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  MAX_PHOTO_BYTES,
  deleteUploadedPhoto,
  sniffPhoto,
  storePhoto,
} from "@/lib/media";

// POST /api/settings/receipt/logo — multipart form-data with a "file"
// field: the receipt logo (Invoice Studio, 027). Stored on the media
// volume under the tenant's namespace, exactly like menu-item photos;
// tenant_settings.receipt_logo_url points at it and a previous upload
// is removed. The settings-write gate applies (owner + PIN-verified
// session): a logo is branding, and branding is the owner's call.
// DELETE clears the logo (the uploaded file goes with it).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return badRequest("Attach the logo as form field \"file\"");
  }
  if (file.size > MAX_PHOTO_BYTES) {
    return badRequest("Logo is too large — maximum 2 MB");
  }
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_PHOTO_BYTES) {
    return badRequest("Logo is too large — maximum 2 MB");
  }
  const kind = sniffPhoto(buf);
  if (!kind) {
    return badRequest("Logo must be a JPG, PNG or WebP image");
  }

  const previousUrl = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<{ receipt_logo_url: string | null }>(
      "SELECT receipt_logo_url FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    return res.rows[0]?.receipt_logo_url ?? null;
  });

  const publicPath = await storePhoto(session.tenantId, buf, kind.ext);
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `INSERT INTO tenant_settings (tenant_id, receipt_logo_url)
       VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET
         receipt_logo_url = EXCLUDED.receipt_logo_url,
         updated_at = now()
       RETURNING receipt_logo_url`,
      [session.tenantId, publicPath],
    );
    await audit(client, session, "settings.receipt_logo.update", "tenant_settings", session.tenantId, {
      logo_url: publicPath,
    });
    return res.rows[0];
  });
  if (previousUrl && previousUrl !== publicPath) {
    await deleteUploadedPhoto(previousUrl);
  }
  return NextResponse.json({ logo_url: row.receipt_logo_url });
}

export async function DELETE() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;

  const old = await withTenant(session.tenantId, async (client) => {
    const before = await client.query<{ receipt_logo_url: string | null }>(
      "SELECT receipt_logo_url FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    const url = before.rows[0]?.receipt_logo_url ?? null;
    if (url) {
      await client.query(
        "UPDATE tenant_settings SET receipt_logo_url = NULL, updated_at = now() WHERE tenant_id = $1",
        [session.tenantId],
      );
      await audit(client, session, "settings.receipt_logo.remove", "tenant_settings", session.tenantId, {
        logo_url: url,
      });
    }
    return url;
  });
  if (old) await deleteUploadedPhoto(old);
  return NextResponse.json({ logo_url: null });
}
