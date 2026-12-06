import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  reqString,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  ensureDefaultSections,
  fetchSections,
} from "@/lib/section-inventory-server";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET/POST /api/inventory/sections — the tenant's kitchen sections
// (069, desi pack). Owner/supervisor manage the list; the first read
// seeds the eight defaults for a desi tenant that has none yet.
const MANAGERS = ["owner", "supervisor"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, MANAGERS);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const includeInactive =
    new URL(req.url).searchParams.get("includeInactive") === "true";
  const sections = await withTenant(session.tenantId, async (client) => {
    await ensureDefaultSections(client, session.tenantId);
    return fetchSections(client, includeInactive);
  });
  return NextResponse.json({ sections });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, MANAGERS);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 60);
  if (!name) return badRequest("Section name is required");
  try {
    const section = await withTenant(session.tenantId, async (client) => {
      await ensureDefaultSections(client, session.tenantId);
      const res = await client.query(
        `INSERT INTO inventory_sections (tenant_id, name, sort_order)
         VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), -1) + 1
                            FROM inventory_sections))
         RETURNING id, name, is_active, sort_order`,
        [session.tenantId, name],
      );
      await audit(client, session, "inventory.section_create", "inventory_section", String(res.rows[0].id), { name });
      return res.rows[0];
    });
    return NextResponse.json({ section }, { status: 201 });
  } catch (err) {
    const pg = pgErrorResponse(err);
    if (pg) return pg;
    throw err;
  }
}
