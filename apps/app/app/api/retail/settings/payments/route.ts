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
  parseRetailPaymentPatch,
  resolveRetailPaymentSettings,
  retailPaymentPatchIsEmpty,
  type RetailPaymentSettings,
  type RetailPaymentSettingsRow,
} from "@/lib/retail-payment-settings";
import { PAYMENT_SETTINGS_COLS } from "@/lib/retail-payment-settings-store";

// /api/retail/settings/payments — counter payment toggles (088,
// Xona parity Phase 2): Card, JazzCash and EasyPaisa on the Retail
// Counter. Owner only, behind retail_catalog (the 035 gate runs
// first inside requireFeature). Fixed tenant_settings columns,
// upserted on tenant_id like the Wave 1/2/3 routes. All three
// default OFF: cash + udhaar (credit) are never gated, so a tenant
// that never opens this card sees no change at all.

async function readResolved(client: PoolClient, tenantId: string): Promise<RetailPaymentSettings> {
  const res = await client.query(`SELECT ${PAYMENT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return resolveRetailPaymentSettings((res.rows[0] ?? null) as RetailPaymentSettingsRow | null);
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
  const settings = await withTenant(session.tenantId, (client) => readResolved(client, session.tenantId));
  return NextResponse.json({ settings });
}

export async function PATCH(req: Request) {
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
  const parsed = parseRetailPaymentPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailPaymentPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(`SELECT ${PAYMENT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`, [session.tenantId]);
    const cur = resolveRetailPaymentSettings((current.rows[0] ?? null) as RetailPaymentSettingsRow | null);
    const values: RetailPaymentSettings = {
      retail_card_payments_enabled: patch.retail_card_payments_enabled ?? cur.retail_card_payments_enabled,
      retail_jazzcash_enabled: patch.retail_jazzcash_enabled ?? cur.retail_jazzcash_enabled,
      retail_easypaisa_enabled: patch.retail_easypaisa_enabled ?? cur.retail_easypaisa_enabled,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, retail_card_payments_enabled, retail_jazzcash_enabled,
          retail_easypaisa_enabled)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_card_payments_enabled = EXCLUDED.retail_card_payments_enabled,
         retail_jazzcash_enabled = EXCLUDED.retail_jazzcash_enabled,
         retail_easypaisa_enabled = EXCLUDED.retail_easypaisa_enabled,
         updated_at = now()`,
      [session.tenantId, values.retail_card_payments_enabled, values.retail_jazzcash_enabled,
       values.retail_easypaisa_enabled],
    );
    await audit(client, session, "retail.settings.payments.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
