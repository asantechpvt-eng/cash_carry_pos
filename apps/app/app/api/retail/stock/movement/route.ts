import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchProductMovement } from "@/lib/retail-stock-truth-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/retail/stock/movement?product_id=<uuid> — every stock
// movement for one product, newest first: GRN receipts (a PO
// receipt is labelled with its PO number), sales, voided sales
// (stock returned), adjustments, transfers in/out, purchase
// returns, karkhana use + production. Quantities are signed
// (+ in, − out). Behind retail_catalog. FULL ACCESS for now (owner
// decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const url = new URL(req.url);
  const productId = url.searchParams.get("product_id");
  if (!productId || !isUuid(productId)) {
    return badRequest("product_id is required");
  }
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const product = await client.query(
        "SELECT id, name, sku, base_unit FROM products WHERE id = $1",
        [productId],
      );
      if (product.rowCount === 0) return null;
      const movements = await fetchProductMovement(client, productId);
      // Current stock (owner Dec 7, 2026) — the product's present
      // on-hand right now, the same SUM(stock_batches.qty_on_hand)
      // the Stock screen totals, so the column always matches it.
      const stock = await client.query(
        "SELECT COALESCE(SUM(qty_on_hand), 0) AS stock FROM stock_batches WHERE product_id = $1",
        [productId],
      );
      return {
        product: {
          ...product.rows[0],
          current_stock: Number(stock.rows[0]?.stock ?? 0),
        },
        movements,
      };
    });
    if (!data) return notFound("Product not found");
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
