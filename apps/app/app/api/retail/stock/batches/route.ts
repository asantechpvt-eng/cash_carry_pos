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
import { parseBinCode } from "@/lib/retail-stock-counts";
import { updateBatchBinCode } from "@/lib/retail-stock-counts-store";

// PATCH /api/retail/stock/batches — set or clear one batch's bin
// code (058, Wave 1 c5): { batchId, binCode }. Owner + supervisor.
const ROLES = ["owner", "supervisor"] as const;

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const batchId = body.batchId ?? body.batch_id;
  if (!isUuid(batchId)) return badRequest("batchId must be a valid id");
  const parsed = parseBinCode("binCode" in body ? body.binCode : body.bin_code);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    updateBatchBinCode(client, session, batchId, parsed.bin_code),
  );
  if ("error" in outcome) {
    return outcome.missing ? notFound(outcome.error) : error(400, outcome.error);
  }
  return NextResponse.json({ batch: outcome.batch });
}
