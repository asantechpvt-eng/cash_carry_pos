import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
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
} from "@/lib/discount-payload";

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid rule id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDiscountRuleBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE discount_rules SET
           name = $1, discount_type = $2, value_percent = $3, value_paisa = $4,
           min_bill_paisa = $5, cap_paisa = $6, requires_approval = $7,
           reason_id = $8, valid_from = $9, valid_to = $10, is_active = $11,
           updated_at = now()
         WHERE id = $12 RETURNING ${DISCOUNT_RULE_COLS}`,
        [
          parsed.name, parsed.discount_type, parsed.value_percent,
          parsed.value_paisa, parsed.min_bill_paisa, parsed.cap_paisa,
          parsed.requires_approval, parsed.reason_id, parsed.valid_from,
          parsed.valid_to, parsed.is_active, id,
        ],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "menu.discount_rule.update", "discount_rule", id, {
        name: parsed.name,
      });
      return res.rows[0];
    });
    if (!row) return notFound("Rule not found");
    return NextResponse.json({ rule: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid rule id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM discount_rules WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "menu.discount_rule.delete", "discount_rule", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Rule not found");
  return NextResponse.json({ ok: true });
}
