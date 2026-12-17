import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  createManualReturn,
  type CreateManualReturnOutcome,
} from "@/lib/retail-sale-return-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/returns/manual (192, owner order Dec 2, 2026:
// "Return m ham khud b koi item add kr k return kr skyn bill k
// bgr b") — bill-less returns: the cashier adds items directly
// (product + unit + qty + rate) under ONE required reason. No
// original bill is referenced (retail_sale_returns.sale_id is
// NULL); stock goes back into the product's newest batch in the
// counter's branch scope, and the refund settles khata-first
// when a customer is attached, else cash — the standalone
// return's split.
//
//   POST -> { reason, customerId?, branchId?,
//             lines: [{ productId, unitId?, qty, ratePaisa }] }
//           creates one manual return (201).
//   GET  -> { returns: [...] } the tenant's recent manual
//           returns (newest first, capped) with their lines —
//           the display surface for bill-less returns (they
//           have no sale to hang off the per-sale GET).
const ROLES = ["owner", "supervisor", "cashier", "salesman"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "returns");
  if (permDenied) return permDenied;

  const returns = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT r.id, r.return_no, r.reason, r.total_paisa,
              r.refund_paisa, r.credit_reversed_paisa,
              r.gross_paisa, r.discount_paisa, r.created_at,
              ri.product_id, ri.product_name, ri.unit_label,
              ri.rate_paisa, ri.qty, ri.amount_paisa,
              p.name AS live_product_name
         FROM retail_sale_returns r
         JOIN retail_sale_return_items ri ON ri.return_id = r.id
         LEFT JOIN products p ON p.id = ri.product_id
        WHERE r.sale_id IS NULL
        ORDER BY r.created_at DESC, r.return_no DESC, ri.created_at ASC
        LIMIT 300`,
    );
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of res.rows) {
      const rid = row.id as string;
      let entry = byId.get(rid);
      if (!entry) {
        entry = {
          id: rid,
          return_no: row.return_no,
          reason: row.reason,
          total_paisa: Number(row.total_paisa),
          refund_paisa: Number(row.refund_paisa),
          credit_reversed_paisa: Number(row.credit_reversed_paisa),
          gross_paisa: Number(row.gross_paisa),
          discount_paisa: Number(row.discount_paisa),
          created_at: row.created_at,
          items: [],
        };
        byId.set(rid, entry);
      }
      (entry.items as Record<string, unknown>[]).push({
        product_id: row.product_id,
        // The snapshot taken at return time wins; the live name
        // is only a fallback for rows written without one.
        product_name: row.product_name ?? row.live_product_name ?? "Item",
        unit_label: row.unit_label,
        rate_paisa: row.rate_paisa === null ? null : Number(row.rate_paisa),
        qty: Number(row.qty),
        amount_paisa: Number(row.amount_paisa),
      });
    }
    return [...byId.values()];
  });
  return NextResponse.json({ returns });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "returns");
  if (permDenied) return permDenied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length === 0) {
    return badRequest("A reason is required for the return");
  }
  if (reason.length > 500) {
    return badRequest("Return reason must be at most 500 characters");
  }
  const customerId =
    typeof body.customerId === "string" && isUuid(body.customerId)
      ? body.customerId
      : null;
  if (body.customerId != null && customerId === null) {
    return badRequest("Invalid customer");
  }
  const branchId =
    typeof body.branchId === "string" && isUuid(body.branchId)
      ? body.branchId
      : null;
  if (body.branchId != null && branchId === null) {
    return badRequest("Invalid branch");
  }
  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    return badRequest("Add at least one item to return");
  }
  const lines: {
    productId: string;
    unitId: string | null;
    qty: number;
    ratePaisa: number;
  }[] = [];
  for (const line of body.lines as Record<string, unknown>[]) {
    if (
      !line ||
      typeof line.productId !== "string" ||
      !isUuid(line.productId) ||
      typeof line.qty !== "number" ||
      !Number.isFinite(line.qty) ||
      line.qty <= 0 ||
      typeof line.ratePaisa !== "number" ||
      !Number.isFinite(line.ratePaisa) ||
      line.ratePaisa < 0
    ) {
      return badRequest(
        "Each returned item needs a product, a quantity above 0 and a rate of 0 or more",
      );
    }
    const unitId =
      typeof line.unitId === "string" && isUuid(line.unitId)
        ? line.unitId
        : null;
    if (line.unitId != null && unitId === null) {
      return badRequest("Invalid unit on a returned item");
    }
    lines.push({
      productId: line.productId,
      unitId,
      qty: line.qty,
      ratePaisa: Math.trunc(line.ratePaisa),
    });
  }

  try {
    const role = await sessionRole(session);
    const outcome: CreateManualReturnOutcome = await withTenant(
      session.tenantId,
      async (client) => {
        const result = await createManualReturn(client, {
          tenantId: session.tenantId,
          reason,
          lines,
          customerId,
          branchId,
          createdBy: session.userId,
          cashierRole: role,
        });
        if ("error" in result) return result;
        await audit(
          client,
          session,
          "retail.sale.return.manual",
          "retail_sale_return",
          result.returnId,
          {
            return_no: result.returnNo,
            total_paisa: result.totalPaisa,
            refund_paisa: result.refundPaisa,
            credit_reversed_paisa: result.creditReversedPaisa,
            restored_batches: result.restoredBatches,
            restored_qty: result.restoredQty,
            customer_id: customerId,
            reason,
          },
        );
        return result;
      },
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ return: outcome }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
