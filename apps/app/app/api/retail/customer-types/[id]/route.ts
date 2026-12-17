import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseCustomerTypeBody } from "@/lib/retail-customer-types";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// PATCH /api/retail/customer-types/[id] (185, Candela completion
// T2) — rename, change the discount %, set/clear the default, or
// deactivate (isActive false). Owner/supervisor only. Setting
// isDefault clears the tenant's previous default in the same
// transaction. Deactivating a type never touches customers who
// carry it — they keep the reference; the type just stops being
// offered, and a deactivated type's percent still resolves for
// existing customers (the sale reads the row, not the picker).
export async function PATCH(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "customers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customers_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Customer type not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCustomerTypeBody(body);
  if (parsed.error) return badRequest(parsed.error);
  if (
    parsed.name === undefined &&
    parsed.discountPercent === undefined &&
    parsed.isDefault === undefined &&
    parsed.isActive === undefined
  ) {
    return badRequest("Provide name, discountPercent, isDefault or isActive to update");
  }

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT id FROM retail_customer_types WHERE id = $1",
        [id],
      );
      if (!existing.rows[0]) return { status: 404 } as const;
      if (parsed.name !== undefined) {
        const dup = await client.query(
          "SELECT id FROM retail_customer_types WHERE lower(name) = lower($1) AND is_active = true AND id <> $2",
          [parsed.name, id],
        );
        if (dup.rows[0]) return { status: 409 } as const;
      }
      if (parsed.isDefault) {
        await client.query(
          "UPDATE retail_customer_types SET is_default = false, updated_at = now() WHERE is_default = true AND id <> $1",
          [id],
        );
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      if (parsed.name !== undefined) {
        values.push(parsed.name);
        sets.push(`name = $${values.length}`);
      }
      if (parsed.discountPercent !== undefined) {
        values.push(parsed.discountPercent);
        sets.push(`discount_percent = $${values.length}`);
      }
      if (parsed.isDefault !== undefined) {
        values.push(parsed.isDefault);
        sets.push(`is_default = $${values.length}`);
      }
      if (parsed.isActive !== undefined) {
        values.push(parsed.isActive);
        sets.push(`is_active = $${values.length}`);
      }
      values.push(id);
      const res = await client.query(
        `UPDATE retail_customer_types SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${values.length}
          RETURNING id, name, discount_percent, is_default, is_active`,
        values,
      );
      await audit(client, session, "retail.customer_type.update", "retail_customer_type", id, {
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.discountPercent !== undefined ? { discount_percent: parsed.discountPercent } : {}),
        ...(parsed.isDefault !== undefined ? { is_default: parsed.isDefault } : {}),
        ...(parsed.isActive !== undefined ? { is_active: parsed.isActive } : {}),
      });
      return { status: 200, type: res.rows[0] } as const;
    });
    if (outcome.status === 404) return notFound("Customer type not found");
    if (outcome.status === 409) {
      return NextResponse.json(
        { error: "A customer type with this name already exists" },
        { status: 409 },
      );
    }
    return NextResponse.json({ customerType: outcome.type });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
