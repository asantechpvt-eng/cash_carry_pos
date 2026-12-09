import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  optString,
  readJson,
  reqString,
  requireSession,
  unauthorized,
  error,
  requireFeature,
} from "@/lib/api";
import {
  CUSTOMER_COLUMNS,
  normalizePhone,
  parseDateOfBirth,
  phoneCandidates,
} from "@/lib/customers";
import { requirePermission } from "@/lib/retail-permissions";

// GET /api/customers?q=&limit= — search the shared customer database.
// q matches names (substring, case-insensitive) and phones in ANY typed
// format: "0300", "+92 300…", "92300…" all find the same record — this
// is the lookup NOSH's POS failed at. Merged records never appear.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const query = (q.get("q") ?? "").trim();
  const limitRaw = Number(q.get("limit") ?? 50);
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 50;

  const rows = await withTenant(session.tenantId, async (client) => {
    const values: unknown[] = [];
    let where = "c.merged_into_id IS NULL AND c.is_active = true";
    if (query) {
      const clauses: string[] = [];
      values.push(`%${query}%`);
      clauses.push(`c.name ILIKE $${values.length}`);
      // (185, Candela completion T2) Member card: a scanned/typed
      // card number in the counter's customer field finds its
      // customer the same way a name or phone does.
      clauses.push(`c.card_no ILIKE $${values.length}`);
      for (const cand of phoneCandidates(query)) {
        values.push(`%${cand}%`);
        clauses.push(`c.phone_normalized LIKE $${values.length}`);
      }
      where += ` AND (${clauses.join(" OR ")})`;
    }
    values.push(limit);
    const res = await client.query(
      `SELECT ${CUSTOMER_COLUMNS} FROM customers c
        WHERE ${where}
        ORDER BY c.name LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ customers: rows });
}

// POST /api/customers — create. A phone that already exists is a 409
// naming the existing record (the till then attaches THAT customer —
// one database, no duplicates).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, [
    "owner", "supervisor", "cashier", "waiter", "salesman", "accountant",
  ]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customers_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Customer name is required");
  // Owner Dec 9: sirf Name lazmi — phone optional. A given phone
  // must still be valid and unique; no phone = no duplicate check.
  const phoneRaw = optString(body.phone, 40);
  if (phoneRaw === undefined) return badRequest("phone must be a string");
  const normalized = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (phoneRaw && !normalized) return badRequest("Phone number looks invalid");
  const phone2 = optString(body.phone2, 40);
  if (phone2 === undefined) return badRequest("phone2 must be a string");
  const whatsapp = optString(body.whatsapp, 40);
  if (whatsapp === undefined) return badRequest("whatsapp must be a string");
  const email = optString(body.email, 160);
  if (email === undefined) return badRequest("email must be a string");
  const address = optString(body.address, 500);
  if (address === undefined) return badRequest("address must be a string");
  const city = optString(body.city, 80);
  if (city === undefined) return badRequest("city must be a string");
  const notes = optString(body.notes, 1000);
  if (notes === undefined) return badRequest("notes must be a string");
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
  // (185, Candela completion T2) Discount type / group / member
  // card ride along at create. All optional; a type id must name a
  // live type of this tenant (checked inside the transaction), and
  // a card number must be free (409 naming the holder, like the
  // phone wall). When no type is picked, the tenant's DEFAULT type
  // applies if one is set — Candela's new-customer behaviour.
  const customerTypeId = optString(body.customerTypeId, 64);
  if (customerTypeId === undefined) return badRequest("customerTypeId must be a string");
  const groupName = optString(body.groupName, 80);
  if (groupName === undefined) return badRequest("groupName must be a string");
  const cardNo = optString(body.cardNo, 40);
  if (cardNo === undefined) return badRequest("cardNo must be a string");

  const result = await withTenant(session.tenantId, async (client) => {
    if (normalized) {
      const existing = await client.query(
        `SELECT ${CUSTOMER_COLUMNS} FROM customers c
          WHERE c.phone_normalized = $1 AND c.merged_into_id IS NULL`,
        [normalized],
      );
      if (existing.rows[0]) {
        return { conflict: existing.rows[0] } as const;
      }
    }
    let resolvedTypeId: string | null = null;
    if (customerTypeId) {
      const type = await client.query(
        "SELECT id FROM retail_customer_types WHERE id = $1 AND is_active = true",
        [customerTypeId],
      );
      if (!type.rows[0]) return { badType: true } as const;
      resolvedTypeId = type.rows[0].id as string;
    } else {
      const def = await client.query(
        "SELECT id FROM retail_customer_types WHERE is_default = true AND is_active = true LIMIT 1",
      );
      resolvedTypeId = (def.rows[0]?.id as string | undefined) ?? null;
    }
    if (cardNo) {
      const holder = await client.query(
        `SELECT ${CUSTOMER_COLUMNS} FROM customers c
          WHERE c.card_no = $1 AND c.merged_into_id IS NULL`,
        [cardNo],
      );
      if (holder.rows[0]) return { cardConflict: holder.rows[0] } as const;
    }
    const res = await client.query(
      `INSERT INTO customers
         (tenant_id, name, phone, phone_normalized, phone2, whatsapp, email, address, city, notes, date_of_birth,
          customer_type_id, group_name, card_no)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING id`,
      [
        session.tenantId, name, phoneRaw, normalized, phone2, whatsapp, email, address, city, notes, dob.value,
        resolvedTypeId, groupName, cardNo,
      ],
    );
    const id = res.rows[0].id as string;
    await audit(client, session, "customer.create", "customer", id, {
      name,
      ...(resolvedTypeId ? { customer_type_id: resolvedTypeId } : {}),
      ...(groupName ? { group_name: groupName } : {}),
      ...(cardNo ? { card_no: cardNo } : {}),
    });
    const full = await client.query(
      `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE c.id = $1`,
      [id],
    );
    return { customer: full.rows[0] } as const;
  });
  if ("conflict" in result) {
    return NextResponse.json(
      {
        error: "A customer with this phone number already exists",
        code: "CUSTOMER_PHONE_EXISTS",
        customer: result.conflict,
      },
      { status: 409 },
    );
  }
  if ("badType" in result) {
    return badRequest("That customer type does not exist");
  }
  if ("cardConflict" in result) {
    return NextResponse.json(
      {
        error: "That card number is already issued to another customer",
        code: "CUSTOMER_CARD_EXISTS",
        customer: result.cardConflict,
      },
      { status: 409 },
    );
  }
  return NextResponse.json({ customer: result.customer }, { status: 201 });
}
