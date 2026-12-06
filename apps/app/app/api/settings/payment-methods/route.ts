import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  optBool,
  optInt,
  readJson,
  reqString,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";

const COLS = "id, name, type, is_active, is_credit, is_staff_self, is_owner_khata, sort_order, created_at, updated_at";
const TYPES = ["cash", "card", "wallet", "bank", "other"] as const;

// GET/POST /api/settings/payment-methods
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLS} FROM payment_methods ORDER BY sort_order, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ paymentMethods: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Payment method name is required");
  const type = body.type ?? "other";
  if (!TYPES.includes(type as (typeof TYPES)[number])) {
    return badRequest(`type must be one of: ${TYPES.join(", ")}`);
  }
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO payment_methods (tenant_id, name, type, is_active, is_credit, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLS}`,
        [session.tenantId, name, type, optBool(body.isActive) ?? true, optBool(body.isCredit) ?? false, sortOrder],
      );
      await audit(client, session, "settings.payment_method.create", "payment_method", res.rows[0].id, { name, type });
      return res.rows[0];
    });
    return NextResponse.json({ paymentMethod: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
