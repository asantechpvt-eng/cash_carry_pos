import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  isUuid,
  notFound,
  requireBakeryOrDepartmentTenant,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { deleteRosterEntry } from "@/lib/staff-roster-store";

// DELETE /api/staff/roster/[id] — remove one shift. The roster is
// a working plan, not money: deleting a shift is allowed and needs
// no void reason. Bakery + department-store tenants only; full
// access for now, no role gate.
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireBakeryOrDepartmentTenant(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return notFound("Shift not found");
  const removed = await withTenant(session.tenantId, (client) => deleteRosterEntry(client, id));
  if (!removed) return notFound("Shift not found");
  return NextResponse.json({ ok: true });
}
