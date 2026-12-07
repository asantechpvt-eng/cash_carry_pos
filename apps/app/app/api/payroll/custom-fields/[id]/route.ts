import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";

type Ctx = { params: Promise<{ id: string }> };

// DELETE /api/payroll/custom-fields/[id] — remove an owner-defined
// employee field. Its per-employee values go with it (ON DELETE
// CASCADE); the field disappears from the add/edit forms at once.
export async function DELETE(_req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("A valid field id is required");
  const removed = await withTenant(session.tenantId, async (client) => {
    const found = await client.query<{ label: string }>(
      "SELECT label FROM employee_custom_fields WHERE id = $1",
      [id],
    );
    if (found.rowCount === 0) return null;
    await client.query("DELETE FROM employee_custom_fields WHERE id = $1", [id]);
    await audit(client, session, "payroll.custom_field_delete", "employee_custom_fields", id, {
      label: found.rows[0].label,
    });
    return found.rows[0].label;
  });
  if (removed === null) return notFound("Field not found");
  return NextResponse.json({ ok: true, removed });
}
