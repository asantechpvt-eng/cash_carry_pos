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
import { parseBatchEditBody, parseBinCode } from "@/lib/retail-stock-counts";
import { updateBatchBinCode, updateBatchDetails } from "@/lib/retail-stock-counts-store";

// PATCH /api/retail/stock/batches — set or clear one batch's bin
// code (058, Wave 1 c5): { batchId, binCode }. Owner + supervisor.
//
// Batch edit (Stock direct purchase, owner Dec 7, 2026; MFG owner
// Dec 12, 2026): the same route also takes { batchId, costPaisa,
// expiryDate, mfgDate, binCode } — cost / expiry / MFG / bin
// metadata on the batch, audit-logged with before/after values. Quantity is NOT editable here: changing
// the quantity on hand is a stock movement and goes through the
// adjustment ledger (POST /api/retail/stock/adjustments) with a
// reason, so it is never a silent rewrite.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

export async function PATCH(req: Request) {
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
  const batchId = body.batchId ?? body.batch_id;
  if (!isUuid(batchId)) return badRequest("batchId must be a valid id");
  // A body carrying cost / expiry / MFG is a batch edit; a body with
  // only a bin code keeps the original bin-only path exactly.
  const isBatchEdit =
    "costPaisa" in body || "cost_paisa" in body ||
    "expiryDate" in body || "expiry_date" in body ||
    "mfgDate" in body || "mfg_date" in body;
  if (isBatchEdit) {
    const parsed = parseBatchEditBody(body as Record<string, unknown>);
    if ("error" in parsed) return badRequest(parsed.error);
    const outcome = await withTenant(session.tenantId, (client) =>
      updateBatchDetails(client, session, batchId, parsed),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : error(400, outcome.error);
    }
    return NextResponse.json({ batch: outcome.batch });
  }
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
