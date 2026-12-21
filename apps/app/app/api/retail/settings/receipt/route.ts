import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import type { PoolClient } from "pg";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  parseRetailReceiptPatch,
  resolveRetailReceiptSettings,
  retailReceiptPatchIsEmpty,
  type RetailReceiptSettings,
  type RetailReceiptSettingsRow,
} from "@/lib/retail-receipt-settings";
import { RECEIPT_SETTINGS_COLS } from "@/lib/retail-receipt-settings-store";
import { demoGuard } from "@/lib/demo-guard";

// /api/retail/settings/receipt — retail receipt customisation
// (Xona parity Phase 6, migration 143).
//
// Storage: tenant_settings is a FIXED-COLUMN table (003), so the
// note / QR title / QR image are real columns —
// retail_receipt_thank_you_note, retail_receipt_qr_title,
// retail_receipt_qr_image_url. The LOGO is the tenant's existing
// receipt_logo_url (027, Invoice Studio): this route reads it but
// never writes it — logo upload/remove stays on the shared
// /api/settings/receipt/logo route, one logo store for the tenant.
//
// Owner only, behind requireFeature("retail_catalog") (which runs
// the 035 business-type gate first, so a restaurant tenant is a
// 403). GET reads the resolved settings (defaults applied); PATCH
// is a partial update — body keys may be the snake_case column
// names or their camelCase spellings, a nullable field sent as
// null (or an empty string) clears it, an absent key keeps the
// stored value.
//
// The QR image is an IMAGE ONLY: the settings screen states
// plainly that it connects to no payment service and holds no
// credential. No FBR/tax field lives here and none is implied.
async function readResolved(
  client: PoolClient,
  tenantId: string,
): Promise<RetailReceiptSettings> {
  const res = await client.query(
    `SELECT ${RECEIPT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveRetailReceiptSettings(
    (res.rows[0] ?? null) as RetailReceiptSettingsRow | null,
  );
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const settings = await withTenant(session.tenantId, (client) =>
    readResolved(client, session.tenantId),
  );
  return NextResponse.json({ settings });
}

export async function PATCH(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRetailReceiptPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailReceiptPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;

  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(
      `SELECT ${RECEIPT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
      [session.tenantId],
    );
    const cur = (current.rows[0] ?? null) as RetailReceiptSettingsRow | null;
    // Resolve the new STORED values: a patched key wins (null
    // clears back to the default), an absent key keeps the stored
    // value. The logo column is never written here.
    const values = {
      retail_receipt_thank_you_note:
        "retail_receipt_thank_you_note" in patch
          ? patch.retail_receipt_thank_you_note
          : (cur?.retail_receipt_thank_you_note ?? null),
      retail_receipt_qr_title:
        "retail_receipt_qr_title" in patch
          ? patch.retail_receipt_qr_title
          : (cur?.retail_receipt_qr_title ?? null),
      retail_receipt_qr_image_url:
        "retail_receipt_qr_image_url" in patch
          ? patch.retail_receipt_qr_image_url
          : (cur?.retail_receipt_qr_image_url ?? null),
      retail_receipt_shop_name:
        "retail_receipt_shop_name" in patch
          ? patch.retail_receipt_shop_name
          : (cur?.retail_receipt_shop_name ?? null),
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_receipt_thank_you_note, retail_receipt_qr_title, retail_receipt_qr_image_url, retail_receipt_shop_name)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_receipt_thank_you_note = EXCLUDED.retail_receipt_thank_you_note,
         retail_receipt_qr_title = EXCLUDED.retail_receipt_qr_title,
         retail_receipt_qr_image_url = EXCLUDED.retail_receipt_qr_image_url,
         retail_receipt_shop_name = EXCLUDED.retail_receipt_shop_name,
         updated_at = now()`,
      [
        session.tenantId,
        values.retail_receipt_thank_you_note,
        values.retail_receipt_qr_title,
        values.retail_receipt_qr_image_url,
        values.retail_receipt_shop_name,
      ],
    );
    await audit(client, session, "retail.settings.receipt.update", "tenant_settings", session.tenantId, {
      retail_receipt_thank_you_note: values.retail_receipt_thank_you_note,
      retail_receipt_qr_title: values.retail_receipt_qr_title,
      retail_receipt_qr_image_url: values.retail_receipt_qr_image_url,
      retail_receipt_shop_name: values.retail_receipt_shop_name,
    });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
