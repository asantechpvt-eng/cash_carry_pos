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
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseCustomerTypeBody } from "@/lib/retail-customer-types";
import { listCustomerTypes } from "@/lib/retail-customer-types-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/customer-types (185, Candela completion T2) — the
// Candela Customer Types master: discount classes a customer can
// belong to (each with one flat discount %). The counter reads the
// list (GET, any counter role — the add-customer popup's picker);
// creating/editing is owner/supervisor only (a type carries money —
// a cashier must never invent a 50% class). Names are unique per
// tenant among live types, case-insensitive — a collision is a
// plain 409. Deactivation never deletes: customers keep their type
// reference, and the type simply stops being offered.
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const MANAGE_ROLES = ["owner", "supervisor"] as const;

async function gates(session: SessionClaims, roles: readonly string[]) {
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "customers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...roles]);
  if (denied) return denied;
  return null;
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, READ_ROLES);
  if (denied) return denied;
  const types = await withTenant(session.tenantId, (client) =>
    listCustomerTypes(client),
  );
  return NextResponse.json({ customerTypes: types });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, MANAGE_ROLES);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customers_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCustomerTypeBody(body);
  if (parsed.error) return badRequest(parsed.error);
  if (!parsed.name) return badRequest("Type name is required");

  try {
    const created = await withTenant(session.tenantId, async (client) => {
      const dup = await client.query(
        "SELECT id FROM retail_customer_types WHERE lower(name) = lower($1) AND is_active = true",
        [parsed.name],
      );
      if (dup.rows[0]) return { conflict: true } as const;
      // One default per tenant: setting this one clears the old.
      if (parsed.isDefault) {
        await client.query(
          "UPDATE retail_customer_types SET is_default = false, updated_at = now() WHERE is_default = true",
        );
      }
      const res = await client.query(
        `INSERT INTO retail_customer_types (tenant_id, name, discount_percent, is_default)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, discount_percent, is_default, is_active`,
        [session.tenantId, parsed.name, parsed.discountPercent ?? 0, parsed.isDefault ?? false],
      );
      const row = res.rows[0];
      await audit(client, session, "retail.customer_type.create", "retail_customer_type", row.id as string, {
        name: parsed.name,
        discount_percent: parsed.discountPercent ?? 0,
        is_default: parsed.isDefault ?? false,
      });
      return { type: row } as const;
    });
    if ("conflict" in created) {
      return NextResponse.json(
        { error: "A customer type with this name already exists" },
        { status: 409 },
      );
    }
    return NextResponse.json({ customerType: created.type }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
