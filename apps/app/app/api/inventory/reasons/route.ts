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
import {
  normalizeStockReasons,
  validateStockReasonsInput,
} from "@/lib/stock-reasons";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET/PUT /api/inventory/reasons — the tenant's quick-pick reasons for
// wastage / stock adjustments (Train 40, G10; schema 075).
//
// Stored as tenant_settings.stock_reason_chips (jsonb array); NULL
// reads as the product defaults (lib/stock-reasons.ts), so a tenant
// that never opens Settings → Stock Reasons still gets chips in the
// forms. The list is labels only: a tapped chip fills the form's
// reason box with exactly that text, free text stays allowed, and the
// movement write path (POST /api/inventory/movements) is untouched.
// Owner/supervisor — the same gate as every other inventory endpoint.
const MANAGERS = ["owner", "supervisor"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, MANAGERS);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const reasons = await withTenant(session.tenantId, async (client) => {
    const res = await client.query<{ stock_reason_chips: unknown }>(
      "SELECT stock_reason_chips FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    return normalizeStockReasons(res.rows[0]?.stock_reason_chips);
  });
  return NextResponse.json({ reasons });
}

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, MANAGERS);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const validation = validateStockReasonsInput(body.reasons);
  if (!validation.ok) return badRequest(validation.error);
  try {
    await withTenant(session.tenantId, async (client) => {
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, stock_reason_chips)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id) DO UPDATE
           SET stock_reason_chips = EXCLUDED.stock_reason_chips,
               updated_at = now()`,
        [session.tenantId, JSON.stringify(validation.value)],
      );
      await audit(client, session, "inventory.reasons.update", "tenant_settings", null, {
        reasons: validation.value,
      });
    });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
  return NextResponse.json({ reasons: validation.value });
}
