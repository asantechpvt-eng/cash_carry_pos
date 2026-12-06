import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import {
  DISCOUNT_RULE_COLS,
  parseDiscountRuleBody,
  type DiscountRuleInput,
} from "@/lib/discount-payload";

function params(r: DiscountRuleInput) {
  return [
    r.name, r.discount_type, r.value_percent, r.value_paisa, r.min_bill_paisa,
    r.cap_paisa, r.requires_approval, r.reason_id, r.valid_from, r.valid_to,
    r.is_active,
  ];
}

// GET/POST /api/menu/discount-rules
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${DISCOUNT_RULE_COLS} FROM discount_rules ORDER BY name`,
    );
    return res.rows;
  });
  return NextResponse.json({ rules: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDiscountRuleBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO discount_rules
           (tenant_id, name, discount_type, value_percent, value_paisa,
            min_bill_paisa, cap_paisa, requires_approval, reason_id,
            valid_from, valid_to, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING ${DISCOUNT_RULE_COLS}`,
        [session.tenantId, ...params(parsed)],
      );
      await audit(client, session, "menu.discount_rule.create", "discount_rule", res.rows[0].id, {
        name: parsed.name,
        discount_type: parsed.discount_type,
        value_percent: parsed.value_percent,
        value_paisa: parsed.value_paisa,
      });
      return res.rows[0];
    });
    return NextResponse.json({ rule: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
