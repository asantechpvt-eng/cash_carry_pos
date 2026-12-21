import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseSalesImportCsv } from "@/lib/retail-sales-import";
import { importSalesBills } from "@/lib/retail-sales-import-store";
import { todayInKarachi } from "@/lib/retail-sale";
import { pgErrorResponse } from "@/lib/pg-errors";
import { demoGuard } from "@/lib/demo-guard";

// POST /api/retail/sales/import (190, Candela completion T7 —
// Candela O2 "Load Sales CSV"). Body: { csv: string,
// deductStock?: boolean }. Historical bills land as completed
// sales flagged `imported` (see lib/retail-sales-import-store.ts
// for the safety rules). Owner/supervisor only — importing
// history is a migration task, never a cashier action. Behind
// requireFeature ("retail_catalog") + the sales module.

const WRITE_ROLES = ["owner", "supervisor"] as const;

export async function POST(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (typeof body.csv !== "string" || body.csv.trim() === "") {
    return badRequest("csv is required");
  }
  if (
    body.deductStock !== undefined &&
    typeof body.deductStock !== "boolean"
  ) {
    return badRequest("deductStock must be a boolean");
  }
  const parsed = parseSalesImportCsv(body.csv, todayInKarachi());
  if ("error" in parsed) return badRequest(parsed.error);
  if (parsed.bills.length === 0) {
    return badRequest(
      parsed.errors.length > 0
        ? `No importable bills — first problem: line ${parsed.errors[0].line}: ${parsed.errors[0].message}`
        : "No bills found in the CSV",
    );
  }
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const result = await importSalesBills(
        client,
        session.tenantId,
        session.userId,
        parsed.bills,
        { deductStock: body.deductStock === true },
      );
      await audit(client, session, "retail.sales.import", "retail_sale", session.tenantId, {
        bills: parsed.bills.length,
        imported: result.imported,
        skipped_existing: result.skippedExisting,
        skipped: result.skipped.length,
        deduct_stock: body.deductStock === true,
      });
      return result;
    });
    return NextResponse.json({
      ...outcome,
      rowErrors: parsed.errors,
    });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
