import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { listCustomFields } from "@/lib/payroll";
import { parseCustomFieldCreate } from "@/lib/payroll-custom-fields";

// GET /api/payroll/custom-fields — the tenant's active owner-defined
// employee fields (migration 199), in form order.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const fields = await withTenant(session.tenantId, (client) => listCustomFields(client));
  return NextResponse.json({ fields });
}

// POST /api/payroll/custom-fields — the owner adds his own field to
// the employee form: { label, fieldType: text|number|date|select,
// options?: string[] } (options only for select). The label is unique
// per tenant; a duplicate is a loud 409.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  const parsed = parseCustomFieldCreate(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const field = await withTenant(session.tenantId, async (client) => {
      const dupe = await client.query(
        "SELECT id FROM employee_custom_fields WHERE tenant_id = $1 AND label = $2",
        [session.tenantId, parsed.label],
      );
      if ((dupe.rowCount ?? 0) > 0) return { conflict: true as const };
      const order = await client.query<{ next_order: string }>(
        `SELECT coalesce(max(sort_order), -1) + 1 AS next_order
           FROM employee_custom_fields WHERE tenant_id = $1`,
        [session.tenantId],
      );
      const res = await client.query(
        `INSERT INTO employee_custom_fields (tenant_id, label, field_type, options, sort_order)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         RETURNING id, label, field_type, options, sort_order`,
        [
          session.tenantId,
          parsed.label,
          parsed.fieldType,
          JSON.stringify(parsed.options),
          Number(order.rows[0].next_order),
        ],
      );
      const row = res.rows[0];
      await audit(client, session, "payroll.custom_field_create", "employee_custom_fields", row.id as string, {
        label: parsed.label,
        field_type: parsed.fieldType,
      });
      return { conflict: false as const, field: row };
    });
    if (field.conflict) {
      return NextResponse.json(
        { error: `A field named "${parsed.label}" already exists`, code: "FIELD_TAKEN" },
        { status: 409 },
      );
    }
    return NextResponse.json({ field: field.field }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && /duplicate key/i.test(err.message)) {
      return NextResponse.json(
        { error: `A field named "${parsed.label}" already exists`, code: "FIELD_TAKEN" },
        { status: 409 },
      );
    }
    throw err;
  }
}
