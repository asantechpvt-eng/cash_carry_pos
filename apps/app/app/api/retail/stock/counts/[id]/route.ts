import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseCountEntryBody } from "@/lib/retail-stock-counts";
import { fetchCountDetail, saveCountEntry } from "@/lib/retail-stock-counts-store";

// /api/retail/stock/counts/[id] — count detail + counted-qty entry
// (057, Wave 1 c4). Owner + supervisor only. Blind counts hide the
// expected quantities in the detail response until finalization
// (handled in the store's view shaping).
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const count = await withTenant(session.tenantId, (client) => fetchCountDetail(client, id));
  if (!count) return notFound("Stock count not found");
  return NextResponse.json({ count });
}

// PATCH — save counted quantities: { lines: [{ lineId, countedQty }] }
export async function PATCH(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCountEntryBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    saveCountEntry(client, session, id, parsed.lines),
  );
  if ("error" in outcome) {
    return outcome.missing ? notFound(outcome.error) : error(400, outcome.error);
  }
  return NextResponse.json({ count: outcome.count });
}
