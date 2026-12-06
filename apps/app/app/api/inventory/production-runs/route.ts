import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, readJson } from "@/lib/api";
import { parseQty } from "@/lib/inventory";
import {
  fetchProductionRuns,
  inventoryGate,
  runProduction,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/inventory/production-runs — run history with the computed
// output unit cost of each run, newest first.
export async function GET() {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const runs = await withTenant(session.tenantId, (client) =>
    fetchProductionRuns(client),
  );
  return NextResponse.json({ productionRuns: runs });
}

// POST /api/inventory/production-runs — make stock:
//   { recipeId, branchId, batches }
// Every input must be in stock in that branch for qty x batches, or
// the whole run is refused (plain 400 naming the short ingredient,
// nothing written). On success, in one transaction: production_out
// movements for the inputs, one production_in for the output at the
// computed unit cost, and the run row. See lib/inventory-extras.ts
// for the costing rule.
export async function POST(req: Request) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.recipeId)) return badRequest("recipeId is required");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const batches = parseQty(body.batches, {});
  if (batches === null) {
    return badRequest("batches must be above 0 (up to 3 decimals)");
  }
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [body.branchId],
      );
      if (branch.rowCount === 0) {
        return { ok: false as const, error: "Branch not found (or inactive)" };
      }
      return runProduction(client, session, {
        recipeId: body.recipeId as string,
        branchId: body.branchId as string,
        batches,
      });
    });
    if (!result.ok) return badRequest(result.error);
    return NextResponse.json({ productionRun: result.run }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
