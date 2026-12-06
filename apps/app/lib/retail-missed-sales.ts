// Retail missed sales (Candela O6, Dec 1 T3) — a customer asked
// for an item the shop could not sell (not stocked, or out of
// stock); the cashier records it from the Product List popup so
// purchasing sees the demand. Pure: no DB, no server imports, so
// lib/retail-missed-sales.test.ts covers this file directly with
// node --test. The rows live in retail_missed_sales (migration
// 186); the API route validates through parseMissedSaleBody.

export interface MissedSaleInput {
  /** The product asked for — free text as typed (the popup
   *  prefills it from the search box). Required. */
  productName: string;
  /** How many the customer wanted. Decimal like every retail
   *  quantity (numeric(14,3)); defaults to 1 when omitted. */
  qty: number;
  /** Optional note ("customer will come tomorrow", …). */
  note: string | null;
  /** The catalog product, when the miss was against a known
   *  item (out of stock). Null for an unstocked ask. */
  productId: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME = 200;
const MAX_NOTE = 500;

/** Round to the numeric(14,3) grid every retail quantity uses. */
export function roundMissedQty(qty: number): number {
  return Math.round(qty * 1000) / 1000;
}

/** Validate a missed-sale POST body. Returns the parsed input or
 *  a plain error message (professional English — it reaches the
 *  cashier). */
export function parseMissedSaleBody(body: Record<string, unknown>): {
  input?: MissedSaleInput;
  error?: string;
} {
  const productName =
    typeof body.productName === "string" ? body.productName.trim() : "";
  if (!productName) return { error: "Product name is required" };
  if (productName.length > MAX_NAME) {
    return { error: "Product name is too long" };
  }

  let qty = 1;
  if (body.qty !== undefined && body.qty !== null && body.qty !== "") {
    const n = Number(body.qty);
    if (!Number.isFinite(n) || n <= 0) {
      return { error: "Quantity must be more than zero" };
    }
    qty = roundMissedQty(n);
    if (qty <= 0) return { error: "Quantity must be more than zero" };
  }

  let note: string | null = null;
  if (typeof body.note === "string" && body.note.trim()) {
    note = body.note.trim();
    if (note.length > MAX_NOTE) return { error: "Note is too long" };
  }

  let productId: string | null = null;
  if (typeof body.productId === "string" && body.productId.trim()) {
    if (!UUID_RE.test(body.productId.trim())) {
      return { error: "Invalid product" };
    }
    productId = body.productId.trim();
  }

  return { input: { productName, qty, note, productId } };
}

/** One missed-sale row as the APIs return it. */
export interface MissedSaleRow {
  id: string;
  product_id: string | null;
  product_name: string;
  qty: string;
  note: string | null;
  cashier_name: string | null;
  branch_id: string | null;
  created_at: string;
}
