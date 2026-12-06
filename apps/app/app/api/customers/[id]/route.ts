import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { CUSTOMER_COLUMNS, fetchCustomerStats, normalizePhone, parseDateOfBirth } from "@/lib/customers";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/customers/[id] — detail with totals and recent orders.
export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Customer not found");
  const data = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE c.id = $1`,
      [id],
    );
    if (!res.rows[0]) return null;
    const orders = await client.query(
      `SELECT id, order_number, trading_day, type, status, grand_total_paisa, created_at
         FROM orders WHERE customer_id = $1
        ORDER BY created_at DESC LIMIT 20`,
      [id],
    );
    // Canonical stats (paid visits / spent / last visit / top items) —
    // the same numbers the till recognition strip shows.
    const stats = await fetchCustomerStats(client, id);
    return { customer: res.rows[0], orders: orders.rows, stats };
  });
  if (!data) return notFound("Customer not found");
  return NextResponse.json(data);
}

// PUT /api/customers/[id] — edit. Changing the phone re-checks the
// duplicate wall: another live record with that number is a 409.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid customer id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = optString(body.name, 120);
    if (!name) return badRequest("name must be a non-empty string");
    fields.name = name;
  }
  if (body.phone !== undefined) {
    const phone = optString(body.phone, 40);
    if (!phone) return badRequest("phone must be a non-empty string");
    const normalized = normalizePhone(phone);
    if (!normalized) return badRequest("Phone number looks invalid");
    fields.phone = phone;
    fields.phone_normalized = normalized;
  }
  for (const [key, col, max] of [
    ["phone2", "phone2", 40],
    ["email", "email", 160],
    ["address", "address", 500],
    ["notes", "notes", 1000],
  ] as const) {
    if (body[key] !== undefined) {
      const v = optString(body[key], max);
      if (v === undefined) return badRequest(`${key} must be a string`);
      fields[col] = v;
    }
  }
  if (body.dateOfBirth !== undefined) {
    // Present key: a valid date sets it; null / "" clears it back to
    // unset (same "empty clears" convention as the optString fields).
    const dob = parseDateOfBirth(body.dateOfBirth);
    if (!dob.ok) {
      return NextResponse.json(
        {
          error: "Date of birth must be a real date (yyyy-mm-dd), not in the future, year 1900 or later",
          code: "INVALID_DATE_OF_BIRTH",
        },
        { status: 400 },
      );
    }
    fields.date_of_birth = dob.value;
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  // (185, Candela completion T2) Discount type / override percent /
  // group / member card. customerTypeId: a live type id, or
  // null/"" to clear back to no type. discountPercent: 0–100, or
  // null to clear the override (the type's percent applies again).
  if (body.customerTypeId !== undefined) {
    if (body.customerTypeId === null || body.customerTypeId === "") {
      fields.customer_type_id = null;
    } else if (isUuid(body.customerTypeId)) {
      fields.customer_type_id = body.customerTypeId;
    } else {
      return badRequest("customerTypeId must be a valid customer type id or empty to clear");
    }
  }
  if (body.discountPercent !== undefined) {
    if (body.discountPercent === null || body.discountPercent === "") {
      fields.discount_percent = null;
    } else {
      const n = Number(body.discountPercent);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return badRequest("discountPercent must be a number between 0 and 100, or empty to clear");
      }
      fields.discount_percent = Math.round(n * 100) / 100;
    }
  }
  for (const [key, col, max] of [
    ["groupName", "group_name", 80],
    ["cardNo", "card_no", 40],
  ] as const) {
    if (body[key] !== undefined) {
      const v = optString(body[key], max);
      if (v === undefined) return badRequest(`${key} must be a string`);
      fields[col] = v;
    }
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT id, merged_into_id FROM customers WHERE id = $1",
        [id],
      );
      if (!existing.rows[0]) return { status: 404 } as const;
      if (existing.rows[0].merged_into_id) {
        return { status: 400, err: "This record was merged into another customer and is read-only" } as const;
      }
      if (fields.phone_normalized) {
        const dup = await client.query(
          `SELECT id FROM customers
            WHERE phone_normalized = $1 AND merged_into_id IS NULL AND id <> $2`,
          [fields.phone_normalized, id],
        );
        if (dup.rows[0]) {
          return { status: 409, err: "Another customer already has this phone number" } as const;
        }
      }
      // (185) The picked type must be a live type of this tenant,
      // and a card number must be free among live records.
      if (fields.customer_type_id) {
        const type = await client.query(
          "SELECT id FROM retail_customer_types WHERE id = $1 AND is_active = true",
          [fields.customer_type_id],
        );
        if (!type.rows[0]) {
          return { status: 400, err: "That customer type does not exist" } as const;
        }
      }
      if (fields.card_no) {
        const holder = await client.query(
          `SELECT id FROM customers
            WHERE card_no = $1 AND merged_into_id IS NULL AND id <> $2`,
          [fields.card_no, id],
        );
        if (holder.rows[0]) {
          return { status: 409, err: "That card number is already issued to another customer" } as const;
        }
      }
      const { sets, values } = buildUpdate(fields);
      values.push(id);
      await client.query(
        `UPDATE customers SET ${sets.join(", ")}, updated_at = now() WHERE id = $${values.length}`,
        values,
      );
      await audit(client, session, "customer.update", "customer", id, fields);
      const full = await client.query(
        `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE c.id = $1`,
        [id],
      );
      return { status: 200, customer: full.rows[0] } as const;
    });
    if (result.status === 404) return notFound("Customer not found");
    if (result.status !== 200) {
      return NextResponse.json({ error: result.err }, { status: result.status });
    }
    return NextResponse.json({ customer: result.customer });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/customers/[id] — deactivate (orders keep their reference).
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid customer id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE customers SET is_active = false, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "customer.deactivate", "customer", id);
    }
    return res.rows[0] ?? null;
  });
  if (!row) return notFound("Customer not found");
  return NextResponse.json({ ok: true });
}
