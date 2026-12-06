import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseServiceChargeBody } from "@/lib/charge-payload";

const COLS = `id, name, charge_type, value_percent, value_paisa, applies_to,
  is_active, sort_order, created_at, updated_at`;

// GET/POST /api/settings/service-charges
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLS} FROM service_charges ORDER BY sort_order, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ serviceCharges: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseServiceChargeBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO service_charges
           (tenant_id, name, charge_type, value_percent, value_paisa, applies_to, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${COLS}`,
        [
          session.tenantId, parsed.name, parsed.charge_type, parsed.value_percent,
          parsed.value_paisa, parsed.applies_to, parsed.is_active, parsed.sort_order,
        ],
      );
      await audit(client, session, "settings.service_charge.create", "service_charge", res.rows[0].id, {
        name: parsed.name, charge_type: parsed.charge_type,
      });
      return res.rows[0];
    });
    return NextResponse.json({ serviceCharge: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
