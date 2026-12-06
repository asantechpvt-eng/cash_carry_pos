import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import type { PoolClient } from "pg";
import {
  audit,
  badRequest,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  bakeryDeptSettingsPatchIsEmpty,
  parseBakeryDeptSettingsPatch,
  resolveBakeryDeptSettings,
  type BakeryDeptSettings,
  type BakeryDeptSettingsRow,
} from "@/lib/bakery-dept-settings";

// /api/retail/settings/bakery-dept — Bakery / department-store
// settings, part 2 (151, Phase B/D5): auto-transfer on completion
// (a SETTING ONLY in D5 — explicit transfer stays the default and
// no auto-transfer behaviour is wired), scheme scope and loyalty
// scope (chain|branch, default chain). Owner only, behind
// retail_catalog (the 035 gate runs first inside requireFeature),
// AND bakery / department_store only — these settings are
// meaningless for a plain retail tenant, which gets a 403 and
// never sees the card. Fixed tenant_settings columns, upserted on
// tenant_id like the Wave 2 settings route.

export const BAKERY_DEPT_SETTINGS_COLS =
  "bakery_auto_transfer_on_complete, dept_scheme_scope, dept_loyalty_scope";

async function bakeryDeptDenied(session: { tenantId: string }) {
  const businessType = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<{ business_type: string | null }>(
      "SELECT business_type FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    return res.rows[0]?.business_type ?? null;
  });
  if (businessType !== "bakery" && businessType !== "department_store") {
    return forbidden("Bakery / department-store settings apply only to bakery and department-store tenants");
  }
  return null;
}

async function readResolved(client: PoolClient, tenantId: string): Promise<BakeryDeptSettings> {
  const res = await client.query(
    `SELECT ${BAKERY_DEPT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveBakeryDeptSettings((res.rows[0] ?? null) as BakeryDeptSettingsRow | null);
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const typeDenied = await bakeryDeptDenied(session);
  if (typeDenied) return typeDenied;
  const settings = await withTenant(session.tenantId, (client) =>
    readResolved(client, session.tenantId),
  );
  return NextResponse.json({ settings });
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const typeDenied = await bakeryDeptDenied(session);
  if (typeDenied) return typeDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBakeryDeptSettingsPatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (bakeryDeptSettingsPatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(
      `SELECT ${BAKERY_DEPT_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
      [session.tenantId],
    );
    const cur = resolveBakeryDeptSettings(
      (current.rows[0] ?? null) as BakeryDeptSettingsRow | null,
    );
    const values: BakeryDeptSettings = {
      bakery_auto_transfer_on_complete:
        patch.bakery_auto_transfer_on_complete ?? cur.bakery_auto_transfer_on_complete,
      dept_scheme_scope: patch.dept_scheme_scope ?? cur.dept_scheme_scope,
      dept_loyalty_scope: patch.dept_loyalty_scope ?? cur.dept_loyalty_scope,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, bakery_auto_transfer_on_complete, dept_scheme_scope, dept_loyalty_scope)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id) DO UPDATE SET
         bakery_auto_transfer_on_complete = EXCLUDED.bakery_auto_transfer_on_complete,
         dept_scheme_scope = EXCLUDED.dept_scheme_scope,
         dept_loyalty_scope = EXCLUDED.dept_loyalty_scope,
         updated_at = now()`,
      [
        session.tenantId,
        values.bakery_auto_transfer_on_complete,
        values.dept_scheme_scope,
        values.dept_loyalty_scope,
      ],
    );
    await audit(client, session, "retail.settings.bakery-dept.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
