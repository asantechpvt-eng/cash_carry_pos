import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  MAX_PHOTO_BYTES,
  deleteUploadedPhoto,
  sniffPhoto,
  storePhoto,
} from "@/lib/media";

// POST /api/retail/settings/receipt/qr — multipart form-data with
// a "file" field: the "Scan to Pay" QR image for retail receipts
// (Xona parity Phase 6, migration 143). Stored on the media volume
// under the tenant's namespace, exactly like menu-item photos and
// the receipt logo; tenant_settings.retail_receipt_qr_image_url
// points at it and a previous upload is removed. DELETE clears the
// QR image (the uploaded file goes with it).
//
// The image is an IMAGE ONLY: it is printed on receipts for
// customers to scan. It connects to no payment service, holds no
// credential, and no payment field is accepted here — the settings
// screen says so plainly.
//
// Owner only, behind requireFeature("retail_catalog") (035
// business-type gate first, so a restaurant tenant is a 403) —
// the same gate as the receipt settings PATCH route.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return badRequest("Attach the QR image as form field \"file\"");
  }
  if (file.size > MAX_PHOTO_BYTES) {
    return badRequest("QR image is too large — maximum 2 MB");
  }
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_PHOTO_BYTES) {
    return badRequest("QR image is too large — maximum 2 MB");
  }
  const kind = sniffPhoto(buf);
  if (!kind) {
    return badRequest("QR image must be a JPG, PNG or WebP image");
  }

  const previousUrl = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<{ retail_receipt_qr_image_url: string | null }>(
      "SELECT retail_receipt_qr_image_url FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    return res.rows[0]?.retail_receipt_qr_image_url ?? null;
  });

  const publicPath = await storePhoto(session.tenantId, buf, kind.ext);
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `INSERT INTO tenant_settings (tenant_id, retail_receipt_qr_image_url)
       VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_receipt_qr_image_url = EXCLUDED.retail_receipt_qr_image_url,
         updated_at = now()
       RETURNING retail_receipt_qr_image_url`,
      [session.tenantId, publicPath],
    );
    await audit(client, session, "retail.settings.receipt_qr.update", "tenant_settings", session.tenantId, {
      qr_image_url: publicPath,
    });
    return res.rows[0];
  });
  if (previousUrl && previousUrl !== publicPath) {
    await deleteUploadedPhoto(previousUrl);
  }
  return NextResponse.json({ qr_image_url: row.retail_receipt_qr_image_url });
}

export async function DELETE() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;

  const old = await withTenant(session.tenantId, async (client) => {
    const before = await client.query<{ retail_receipt_qr_image_url: string | null }>(
      "SELECT retail_receipt_qr_image_url FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    const url = before.rows[0]?.retail_receipt_qr_image_url ?? null;
    if (url) {
      await client.query(
        "UPDATE tenant_settings SET retail_receipt_qr_image_url = NULL, updated_at = now() WHERE tenant_id = $1",
        [session.tenantId],
      );
      await audit(client, session, "retail.settings.receipt_qr.remove", "tenant_settings", session.tenantId, {
        qr_image_url: url,
      });
    }
    return url;
  });
  if (old) await deleteUploadedPhoto(old);
  return NextResponse.json({ qr_image_url: null });
}
