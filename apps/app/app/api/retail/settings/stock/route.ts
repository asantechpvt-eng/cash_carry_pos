import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import type { PoolClient } from "pg";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  parseRetailPhase1Patch,
  resolveRetailPhase1Settings,
  retailPhase1PatchIsEmpty,
  type RetailPhase1Settings,
  type RetailPhase1SettingsRow,
} from "@/lib/retail-phase1-settings";
import { PHASE1_SETTINGS_COLS } from "@/lib/retail-phase1-settings-store";

// /api/retail/settings/stock — Phase 1 stock-truth settings (167):
// purchase-order approval on/off, reorder suggestions on/off +
// lead days, near-expiry markdown rule (off by default — manual
// markdown only until the owner turns the rule on). Owner-facing
// settings, behind retail_catalog (035 gate first). Stored as fixed
// tenant_settings columns, upserted on tenant_id like the other
// retail settings routes.
//
// FULL ACCESS for now (owner decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access) —
// roles come later, separately. Any role may read/change these
// settings until then; every change is audit-logged.
async function readResolved(client: PoolClient, tenantId: string): Promise<RetailPhase1Settings> {
  const res = await client.query(
    `SELECT ${PHASE1_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveRetailPhase1Settings(
    (res.rows[0] ?? null) as RetailPhase1SettingsRow | null,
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
  const parsed = parseRetailPhase1Patch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (retailPhase1PatchIsEmpty(parsed.patch)) {
    return badRequest("Provide at least one setting to update");
  }
  const patch = parsed.patch;
  const settings = await withTenant(session.tenantId, async (client) => {
    const current = await client.query(
      `SELECT ${PHASE1_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
      [session.tenantId],
    );
    const cur = resolveRetailPhase1Settings(
      (current.rows[0] ?? null) as RetailPhase1SettingsRow | null,
    );
    const values: RetailPhase1Settings = {
      retail_po_approval_required:
        patch.retail_po_approval_required ?? cur.retail_po_approval_required,
      retail_reorder_enabled:
        patch.retail_reorder_enabled ?? cur.retail_reorder_enabled,
      retail_reorder_lead_days:
        patch.retail_reorder_lead_days ?? cur.retail_reorder_lead_days,
      retail_markdown_enabled:
        patch.retail_markdown_enabled ?? cur.retail_markdown_enabled,
      retail_markdown_percent:
        patch.retail_markdown_percent ?? cur.retail_markdown_percent,
      retail_markdown_hours_before_expiry:
        patch.retail_markdown_hours_before_expiry ??
        cur.retail_markdown_hours_before_expiry,
      retail_expiry_warning_days:
        patch.retail_expiry_warning_days ?? cur.retail_expiry_warning_days,
    };
    // Placeholders must be tenant_id ($1) + one per PHASE1_SETTINGS_COLS
    // column (7 today -> $2..$8). Dec 8 2026: the 7th column
    // (retail_expiry_warning_days, migration 202) was added to the
    // column list but VALUES stayed at $1..$7, so every valid PATCH
    // 500d with "INSERT has more target columns than expressions"
    // (masked until then by the parser rejecting the UI's keys).
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, ${PHASE1_SETTINGS_COLS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id) DO UPDATE SET
         retail_po_approval_required = EXCLUDED.retail_po_approval_required,
         retail_reorder_enabled = EXCLUDED.retail_reorder_enabled,
         retail_reorder_lead_days = EXCLUDED.retail_reorder_lead_days,
         retail_markdown_enabled = EXCLUDED.retail_markdown_enabled,
         retail_markdown_percent = EXCLUDED.retail_markdown_percent,
         retail_markdown_hours_before_expiry = EXCLUDED.retail_markdown_hours_before_expiry,
         retail_expiry_warning_days = EXCLUDED.retail_expiry_warning_days,
         updated_at = now()`,
      [
        session.tenantId,
        values.retail_po_approval_required,
        values.retail_reorder_enabled,
        values.retail_reorder_lead_days,
        values.retail_markdown_enabled,
        values.retail_markdown_percent,
        values.retail_markdown_hours_before_expiry,
        values.retail_expiry_warning_days,
      ],
    );
    await audit(client, session, "retail.settings.stock.update", "tenant_settings", session.tenantId, { ...values });
    return readResolved(client, session.tenantId);
  });
  return NextResponse.json({ settings });
}
