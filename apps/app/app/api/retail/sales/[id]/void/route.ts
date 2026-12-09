import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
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
import { verifySupervisorPin } from "@/lib/pin";
import { voidRetailSale } from "@/lib/retail-sale-void";
import { fetchRetailSale } from "@/lib/retail-sale-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/sales/[id]/void — void one completed retail sale.
// Body: { pin, reason }
//
// Same discipline as the restaurant till void
// (app/api/till/orders/[id]/void): the PIN must belong to an ACTIVE
// owner or supervisor of this tenant (lib/pin.ts verifySupervisorPin)
// and that approver is named in the audit row — a void without a
// person attached can never exist here. The session role gate only
// decides who may ASK (the counter roles); the PIN decides who
// APPROVED. The reason is required (Candela C5) and is recorded on
// the sale header + the audit row.
//
// In ONE transaction: the sale flips to status 'void' and every
// retail_sale_batches quantity is added back to its original stock
// batch (lib/retail-sale-void.ts). A voided sale drops out of every
// day-close money total and is counted in the void stats instead.
const ROLES = ["owner", "supervisor", "cashier"] as const;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "void_bill");
  if (permDenied) return permDenied;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Sale not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const pin = body.pin;
  if (typeof pin !== "string" || pin.length === 0) {
    return badRequest("A supervisor PIN is required to void a sale");
  }
  const reason =
    typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length === 0) {
    return badRequest("A reason is required to void a sale");
  }
  if (reason.length > 500) {
    return badRequest("Void reason must be at most 500 characters");
  }

  try {
    // (D2 note) The outcome type is declared explicitly, not
    // inferred: a withTenant callback returning a success/error
    // union infers optional properties, and the `"error" in
    // outcome` narrowing below then reads status as `number |
    // undefined` — tsc failed on this line at HEAD 1f57b221 (the
    // D1 "tsc clean" claim was inaccurate; verified by stashing).
    // The annotation is type-only; runtime behaviour is unchanged.
    // The cash-counts route declares its Outcome the same way.
    type Outcome =
      | { error: string; status: number }
      | { sale: Awaited<ReturnType<typeof fetchRetailSale>> };
    const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
      const approver = await verifySupervisorPin(client, pin);
      if (!approver) {
        return { error: "Incorrect supervisor PIN", status: 401 };
      }
      const result = await voidRetailSale(client, id, reason);
      if ("error" in result) return result;
      await audit(client, session, "retail.sale.void", "retail_sale", id, {
        total_paisa: result.totalPaisa,
        counter_no: result.counterNo,
        cashier_user_id: result.cashierUserId,
        approved_by: approver.userId,
        approver_name: approver.fullName,
        restored_batches: result.restoredBatches,
        restored_qty: result.restoredQty,
        credit_reversed_paisa: result.creditReversedPaisa,
        loyalty_points_reversed: result.loyaltyPointsReversed,
        loyalty_points_returned: result.loyaltyPointsReturned,
        reason,
      });
      const sale = await fetchRetailSale(client, id);
      return { sale };
    });
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ sale: outcome.sale });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
