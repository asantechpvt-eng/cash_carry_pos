import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseAddonGroupBody } from "@/lib/addon-payload";
import { fetchGroupDetail, replaceAddons } from "@/lib/addon-store";

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid addon group id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseAddonGroupBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE addon_groups SET name = $1, min_select = $2, max_select = $3,
           sort_order = $4, updated_at = now() WHERE id = $5 RETURNING id`,
        [parsed.name, parsed.min_select, parsed.max_select, parsed.sort_order, id],
      );
      if (res.rowCount === 0) return null;
      await replaceAddons(client, session.tenantId, id, parsed);
      await audit(client, session, "menu.addon_group.update", "addon_group", id, { name: parsed.name });
      return fetchGroupDetail(client, id);
    });
    if (!detail) return notFound("Addon group not found");
    return NextResponse.json({ addonGroup: detail });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid addon group id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM addon_groups WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "menu.addon_group.delete", "addon_group", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Addon group not found");
  return NextResponse.json({ ok: true });
}
