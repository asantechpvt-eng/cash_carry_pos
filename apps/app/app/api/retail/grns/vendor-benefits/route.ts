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
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import { parseVendorBenefitBody, summarizeVendorBenefits } from "@/lib/retail-schemes";
import { fetchVendorBenefits, insertVendorBenefit } from "@/lib/retail-schemes-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Vendor scheme / benefit records on GRNs (061, Wave 2 b4) — the
// rebate-tracking layer. Recording only: nothing here moves stock.
// Behind retail_catalog (035 gate first). Reads owner/supervisor/
// cashier; writes owner/supervisor (the GRN roles).

const READ_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman", "accountant", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["purchase", "stock_view"]);
  if (permDenied) return permDenied;
  const benefits = await withTenant(session.tenantId, (client) => fetchVendorBenefits(client));
  const bySupplier = summarizeVendorBenefits(
    benefits.map((b) => ({
      supplier_name: String(b.supplier_name ?? ""),
      benefit_type: String(b.benefit_type ?? ""),
      amount_paisa: Number(b.amount_paisa ?? 0),
      qty: b.qty === null || b.qty === undefined ? null : Number(b.qty),
    })),
  );
  return NextResponse.json({ benefits, by_supplier: bySupplier });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseVendorBenefitBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    type Outcome = { benefit: Record<string, unknown> } | { error: string };
    const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
      const created = await insertVendorBenefit(client, session.tenantId, session.userId, parsed.benefit);
      if ("error" in created) return { error: created.error };
      await audit(client, session, "retail.grn.vendor_benefit", "retail_grn", parsed.benefit.grn_id, {
        benefit_type: parsed.benefit.benefit_type,
        amount_paisa: parsed.benefit.amount_paisa,
      });
      return created;
    });
    if ("error" in outcome) return badRequest(outcome.error);
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
