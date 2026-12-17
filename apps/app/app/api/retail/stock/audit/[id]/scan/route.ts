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
import { scanAuditLine } from "@/lib/retail-audit-store";

// POST /api/retail/stock/audit/[id]/scan — barcode-scan audit
// (owner Dec 8, 2026, option 3): scan a barcode/SKU and the item's
// audit line comes back, ready for its physical count. A line
// already in this audit is returned as-is (no duplicate row); a
// new product gets a fresh line. An unknown barcode is a plain
// 404 ("Item not found") — the audit list is untouched.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const barcode = body.barcode ?? body.sku;
  if (typeof barcode !== "string" || barcode.trim() === "") {
    return badRequest("barcode is required");
  }
  const outcome = await withTenant(session.tenantId, (client) =>
    scanAuditLine(client, session, id, barcode),
  );
  if ("error" in outcome) {
    return error(outcome.notFound ? 404 : 400, outcome.error);
  }
  return NextResponse.json({ line: outcome.line, existed: outcome.existed });
}
