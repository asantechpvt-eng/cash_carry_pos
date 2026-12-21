import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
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
  resolveColorSchemeDefaults,
  validateColorSchemeInput,
  type ColorSchemeValue,
} from "@/lib/color-scheme";

// /api/retail/settings/color-scheme — the Color Scheme builder
// (owner order, 8 Dec 2026: the retail owner builds the light +
// dark colour scheme himself from Settings -> System Configuration).
//
// Storage: tenant_settings.color_scheme (schema 200), a jsonb
// object { light: {...}, dark: {...} } with any subset of the eight
// #rrggbb fields per mode. NULL = no custom scheme (the current
// Alkareem look).
//
// Owner only (owner order 21 Dec 2026: themes owner select kare;
// counter/supervisor change kare to 403, settings tick ho tab bhi),
// behind requireFeature("retail_catalog") (which runs
// the 035 business-type gate first, so a restaurant tenant is a
// 403). GET reads the resolved scheme (defaults filled) plus
// whether a custom scheme is saved. PATCH is a single-field
// partial update — `colorScheme` (or snake_case `color_scheme`):
// an object saves it (validated strictly in lib/color-scheme.ts),
// an explicit null resets to the default look, an absent key keeps
// the stored value.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const stored = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<{ color_scheme: unknown }>(
      "SELECT color_scheme FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    return (res.rows[0]?.color_scheme ?? null) as unknown;
  });
  return NextResponse.json({
    scheme: resolveColorSchemeDefaults(stored),
    saved: stored !== null && stored !== undefined,
  });
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const raw =
    body.colorScheme !== undefined ? body.colorScheme : body.color_scheme;
  // Absent key keeps the stored value (the retail PATCH convention).
  if (raw === undefined) {
    const stored = await withTenant(session.tenantId, async (client) => {
      const res = await client.query<{ color_scheme: unknown }>(
        "SELECT color_scheme FROM tenant_settings WHERE tenant_id = $1",
        [session.tenantId],
      );
      return (res.rows[0]?.color_scheme ?? null) as unknown;
    });
    return NextResponse.json({
      scheme: resolveColorSchemeDefaults(stored),
      saved: stored !== null && stored !== undefined,
    });
  }
  const parsed = validateColorSchemeInput(raw);
  if ("error" in parsed) return badRequest(parsed.error);
  const next: ColorSchemeValue | null = parsed.scheme;
  const saved = await withTenant(session.tenantId, async (client) => {
    await client.query(
      `INSERT INTO tenant_settings (tenant_id, color_scheme)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (tenant_id) DO UPDATE SET
         color_scheme = EXCLUDED.color_scheme,
         updated_at = now()`,
      [session.tenantId, next === null ? null : JSON.stringify(next)],
    );
    await audit(
      client,
      session,
      "retail.settings.color_scheme.update",
      "tenant_settings",
      session.tenantId,
      { color_scheme_saved: next !== null },
    );
    return next;
  });
  return NextResponse.json({
    scheme: resolveColorSchemeDefaults(saved),
    saved: saved !== null,
  });
}
