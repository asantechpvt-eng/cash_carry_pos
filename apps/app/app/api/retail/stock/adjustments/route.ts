import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseAdjustmentBody } from "@/lib/retail-stock-counts";
import { createAdjustment, fetchAdjustments } from "@/lib/retail-stock-counts-store";

// /api/retail/stock/adjustments — the stock adjustment ledger
// (057, Wave 1 c4). Reads and writes are owner + supervisor only: a
// standalone adjustment moves stock and always names a reason.
const ROLES = ["owner", "supervisor", "stock_keeper", "cashier"] as const;

export async function GET() {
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
  const adjustments = await withTenant(session.tenantId, (client) => fetchAdjustments(client));
  return NextResponse.json({ adjustments });
}

export async function POST(req: Request) {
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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseAdjustmentBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    createAdjustment(client, session, parsed),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ adjustment: outcome.adjustment }, { status: 201 });
}
