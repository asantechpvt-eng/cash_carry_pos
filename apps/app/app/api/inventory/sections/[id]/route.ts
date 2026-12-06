import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  readJson,
  reqString,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";

// PUT /api/inventory/sections/[id] — rename / activate / deactivate a
// section (069). Deactivation never deletes: ingredients and staff
// keep their assignment history, demands keep their section name.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Section id is invalid");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const sets: string[] = [];
  const values: unknown[] = [id];
  if (body.name !== undefined) {
    const name = reqString(body.name, 60);
    if (!name) return badRequest("Section name is required");
    values.push(name);
    sets.push(`name = $${values.length}`);
  }
  const isActive = optBool(body.isActive);
  if (isActive !== undefined) {
    values.push(isActive);
    sets.push(`is_active = $${values.length}`);
  }
  if (sets.length === 0) return badRequest("Nothing to update");
  try {
    const section = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE inventory_sections
            SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $1
          RETURNING id, name, is_active, sort_order`,
        values,
      );
      if (!res.rows[0]) return null;
      await audit(client, session, "inventory.section_update", "inventory_section", id, {
        fields: sets.map((s) => s.split(" ")[0]),
      });
      return res.rows[0];
    });
    if (!section) return notFound("Section not found");
    return NextResponse.json({ section });
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
