import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseGrnBody } from "@/lib/retail-stock";
import { createGrn, postGrn, receiveGrn } from "@/lib/retail-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";

// POST /api/retail/stock/direct-purchase — direct purchase from
// the Stock screen (owner Dec 7, 2026), the KKR inventory
// QuickPurchase pattern mapped to retail: one popup, one save,
// stock in immediately — no separate receiving step.
//
// It is only a front end to the ONE existing GRN writer: in ONE
// withTenant transaction the call creates a draft GRN
// (createGrn), receives it (receiveGrn) and posts it (postGrn),
// so the purchase lands in the GRN store, the supplier history
// and the stock batches exactly like any other purchase — same
// batch merge / weighted-average cost / FEFO behaviour, same
// audit entries (retail.grn.create + .receive + .post), and the
// supplier payable moves at posting like every GRN. Any step
// failing throws, which rolls the whole transaction back — a
// failed direct purchase never leaves a draft behind.
//
// Body: the GRN body (parseGrnBody) — { supplierName,
// supplierId?, branchId?, billNo?, items: [{ productId, qty,
// costPaisa | cost, batchNo?, expiryDate? }] } — plus an optional
// locationId: REQUIRED for bakery / department_store tenants at
// posting (same rule as POST .../grns/[id]/post); the popup
// offers the receiving-location picker there. Retail requires it
// too since Dec 8, 2026 (Branch Switcher — retail is
// branch-scoped). Expiry is optional
// on every line (owner Dec 7, 2026): a blank line saves with no
// expiry; a given date must be today or later. Owner +
// supervisor only, like every other GRN write.
const WRITE_ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

/** A step failure inside the transaction: thrown so withTenant
 *  rolls everything back; the outer catch turns it into a 400. */
class DirectPurchaseError extends Error {}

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
  const parsed = parseGrnBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const rawLocation = body.locationId ?? body.location_id;
  const locationId =
    typeof rawLocation === "string" && rawLocation.trim() !== ""
      ? rawLocation.trim()
      : null;
  if (locationId && !isUuid(locationId)) return badRequest("locationId must be a valid id");
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const created = await createGrn(client, session, parsed);
      if ("error" in created) throw new DirectPurchaseError(created.error);
      const received = await receiveGrn(client, session, created.grn.id);
      if ("error" in received) throw new DirectPurchaseError(received.error);
      const posted = await postGrn(client, session, created.grn.id, { locationId });
      if ("error" in posted) throw new DirectPurchaseError(posted.error);
      return { grn: posted.grn };
    });
    return NextResponse.json({ grn: outcome.grn }, { status: 201 });
  } catch (err) {
    if (err instanceof DirectPurchaseError) return badRequest(err.message);
    if (err instanceof MoneyJournalError) return badRequest(err.message);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
