import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseAddonGroupBody } from "@/lib/addon-payload";
import { fetchGroupDetail, replaceAddons } from "@/lib/addon-store";

// GET /api/menu/addon-groups — reusable addon groups with their addons.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const groups = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("SELECT id FROM addon_groups ORDER BY sort_order, name");
    const out = [];
    for (const row of res.rows) out.push(await fetchGroupDetail(client, row.id));
    return out;
  });
  return NextResponse.json({ addonGroups: groups });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseAddonGroupBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO addon_groups (tenant_id, name, min_select, max_select, sort_order)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [session.tenantId, parsed.name, parsed.min_select, parsed.max_select, parsed.sort_order],
      );
      const groupId = res.rows[0].id as string;
      await replaceAddons(client, session.tenantId, groupId, { ...parsed, addons: parsed.addons ?? [] });
      await audit(client, session, "menu.addon_group.create", "addon_group", groupId, { name: parsed.name });
      return fetchGroupDetail(client, groupId);
    });
    return NextResponse.json({ addonGroup: detail }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
