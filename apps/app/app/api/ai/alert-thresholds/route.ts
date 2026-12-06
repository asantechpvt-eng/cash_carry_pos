import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { alertThresholds } from "@/lib/ai/alerts";

// GET /api/ai/alert-thresholds — the tenant's Smart Alert limits
// (owner/supervisor + PIN, the same read gate as Theft Radar).
// PUT — owner-only + PIN (settings writes). The radar's own limits
// stay in /api/reports/theft-radar/thresholds and reorder levels in
// Inventory; this endpoint owns only the two alert-specific numbers:
// kds_stale_minutes (005) and alert_long_session_hours (023).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const thresholds = await withTenant(session.tenantId, (client) =>
    alertThresholds(client, session.tenantId),
  );
  return NextResponse.json({ thresholds });
}

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const optRange = (
    value: unknown,
    min: number,
    max: number,
  ): number | null | undefined => {
    if (value === undefined) return undefined;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    ) {
      return null;
    }
    return value;
  };
  const kdsStale = optRange(body.kdsStaleMinutes, 1, 240);
  if (kdsStale === null) {
    return badRequest("kdsStaleMinutes must be an integer between 1 and 240");
  }
  const longSession = optRange(body.longSessionHours, 1, 168);
  if (longSession === null) {
    return badRequest("longSessionHours must be an integer between 1 and 168");
  }

  const thresholds = await withTenant(session.tenantId, async (client) => {
    const current = await alertThresholds(client, session.tenantId);
    const next = {
      kds_stale_minutes: kdsStale ?? current.kds_stale_minutes,
      long_session_hours: longSession ?? current.long_session_hours,
    };
    await client.query(
      `INSERT INTO tenant_settings (tenant_id, kds_stale_minutes, alert_long_session_hours)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET
         kds_stale_minutes = EXCLUDED.kds_stale_minutes,
         alert_long_session_hours = EXCLUDED.alert_long_session_hours,
         updated_at = now()`,
      [session.tenantId, next.kds_stale_minutes, next.long_session_hours],
    );
    await audit(client, session, "ai.alert_thresholds", "tenant_settings", session.tenantId, {
      ...next,
    });
    return next;
  });
  return NextResponse.json({ thresholds });
}
