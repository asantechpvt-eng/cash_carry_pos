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
import { createSaleReturn } from "@/lib/retail-sale-return-store";
import { fetchRetailSale } from "@/lib/retail-sale-store";
import { fetchBillSnapshot } from "@/lib/retail-bill-audit-store";
import { billChangeSummary, returnLinesSummary } from "@/lib/retail-bill-audit";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/sales/[id]/return (Candela C5, 173) — line returns
// against a completed bill, Candela-style: each returned line
// carries its qty, and the return carries a REQUIRED reason.
//
//   GET  -> { returns: [{ id, return_no, reason, total_paisa,
//           refund_paisa, credit_reversed_paisa, created_at,
//           items: [{ sale_item_id, qty, amount_paisa,
//                     product_name }] }] }
//   POST -> { reason, lines: [{ saleItemId, qty }] } creates one
//           return (201): stock goes back to the original batches,
//           the credit ledger reverses first (cash refunds the
//           rest), and the sale's returned_* totals accumulate.
//           The sale row itself is never rewritten.
const ROLES = ["owner", "supervisor", "cashier"] as const;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "returns");
  if (permDenied) return permDenied;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Sale not found");
  const returns = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT r.id, r.return_no, r.reason, r.total_paisa,
              r.refund_paisa, r.credit_reversed_paisa,
              r.gross_paisa, r.discount_paisa, r.created_at,
              ri.sale_item_id, ri.qty, ri.amount_paisa,
              i.product_name
         FROM retail_sale_returns r
         JOIN retail_sale_return_items ri ON ri.return_id = r.id
         JOIN retail_sale_items i ON i.id = ri.sale_item_id
        WHERE r.sale_id = $1
        ORDER BY r.created_at DESC, r.return_no DESC, ri.created_at ASC`,
      [id],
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
        sale_item_id: row.sale_item_id,
        qty: Number(row.qty),
        amount_paisa: Number(row.amount_paisa),
        product_name: row.product_name,
      });
    }
    return [...byId.values()];
  });
  return NextResponse.json({ returns });
}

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
  const permDenied = await requirePermission(session, "returns");
  if (permDenied) return permDenied;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Sale not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length === 0) {
    return badRequest("A reason is required for the return");
  }
  if (reason.length > 500) {
    return badRequest("Return reason must be at most 500 characters");
  }
  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    return badRequest("Choose at least one line to return");
  }
  const lines: { saleItemId: string; qty: number }[] = [];
  for (const line of body.lines as Record<string, unknown>[]) {
    if (
      !line ||
      typeof line.saleItemId !== "string" ||
      !isUuid(line.saleItemId) ||
      typeof line.qty !== "number" ||
      !Number.isFinite(line.qty) ||
      line.qty <= 0
    ) {
      return badRequest("Each returned line needs a valid item and a quantity above 0");
    }
    lines.push({ saleItemId: line.saleItemId, qty: line.qty });
  }

  try {
    type Outcome =
      | { error: string; status: number }
      | {
          ret: Awaited<ReturnType<typeof createSaleReturn>> & {
            returnId: string;
          };
          sale: Awaited<ReturnType<typeof fetchRetailSale>>;
        };
    const outcome: Outcome = await withTenant(
      session.tenantId,
      async (client) => {
        const result = await createSaleReturn(client, {
          saleId: id,
          reason,
          lines,
          createdBy: session.userId,
        });
        if ("error" in result) return result;
        // Deleted/Edited Bill Audit (Dec 9): snapshot + exact
        // before/after net amounts + plain-words line summary.
        // The snapshot is read after the return, so its net is
        // the AFTER amount; before = after + this return.
        const snapshot = await fetchBillSnapshot(client, id);
        const afterPaisa =
          snapshot && typeof snapshot.net_paisa === "number"
            ? snapshot.net_paisa
            : null;
        const lineRows = await client.query(
          `SELECT ri.qty, i.product_name
             FROM retail_sale_return_items ri
             JOIN retail_sale_returns r ON r.id = ri.return_id
             JOIN retail_sale_items i ON i.id = ri.sale_item_id
            WHERE r.return_no = $1 AND r.sale_id = $2
            ORDER BY ri.created_at ASC`,
          [result.returnNo, id],
        );
        await audit(client, session, "retail.sale.return", "retail_sale", id, {
          return_no: result.returnNo,
          total_paisa: result.totalPaisa,
          before_paisa:
            afterPaisa === null ? null : afterPaisa + result.totalPaisa,
          after_paisa: afterPaisa,
          branch_id: snapshot?.branch_id ?? null,
          customer_name: snapshot?.customer_name ?? null,
          items_count: snapshot?.items_count ?? null,
          payment_method: snapshot?.payment_method ?? null,
          change_summary: billChangeSummary({
            type: "return_adjusted",
            itemsCount: null,
            creditReversedPaisa: result.creditReversedPaisa,
            refundPaisa: result.refundPaisa,
            returnNo: result.returnNo,
            linesSummary: returnLinesSummary(
              lineRows.rows.map((l) => ({
                product_name: l.product_name as string,
                qty: Number(l.qty),
              })),
            ),
          }),
          snapshot,
          refund_paisa: result.refundPaisa,
          credit_reversed_paisa: result.creditReversedPaisa,
          restored_batches: result.restoredBatches,
          restored_qty: result.restoredQty,
          reason,
        });
        const sale = await fetchRetailSale(client, id);
        return { ret: result, sale };
      },
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json(
      { return: outcome.ret, sale: outcome.sale },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
