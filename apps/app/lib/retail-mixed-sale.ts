// Mixed sale+return on one invoice (Candela completion T6,
// Candela L1) — the pure netting maths behind a bill that carries
// BOTH new sale lines and return lines from one completed bill.
// No DB, no server imports, so lib/retail-mixed-sale.test.ts
// covers this file directly with node --test, and the sale store,
// the return store and the counter preview share exactly one set
// of rules.
//
// The storage shape (plan §1.11, migration 189): the new sale
// stores ONLY its positive lines — total_paisa is the sale total,
// exactly as a plain sale — and the returns are ordinary return
// records (lib/retail-sale-return-store.ts) linked to the new sale
// (retail_sale_returns.new_sale_id). The return lines' refund
// shares come from lib/retail-sale-returns.ts, unchanged: a
// return gives back only what the customer actually paid for the
// line (discounted share included). This module decides only how
// the return's VALUE is settled against the new bill:
//
//   1. credit reversed first — the part of the return value that
//      reduces the customer's outstanding khata (the standalone
//      return's own rule, decided by the return store from the
//      live outstanding);
//   2. netted — the next part offsets the new bill's payable
//      (the customer pays that much less);
//   3. cash refund — whatever is left is handed back in cash.
//
// So a return of Rs 145 on a new bill of Rs 320 nets fully: the
// customer pays Rs 175. A return of Rs 320 on a new bill of
// Rs 145 nets Rs 145 and hands back Rs 175 cash. The new bill's
// payable (what the chosen payment method settles) is therefore
// never negative: netPayable = saleTotal − netted.
//
// Money is integer paisa everywhere.

/** The settlement of one mixed bill's returns against its sale. */
export interface MixedSplit {
  /** The sale total (positive lines only, after every discount,
   *  tax and the receipt adjustment) — what the sale row stores
   *  as total_paisa. */
  saleTotalPaisa: number;
  /** The returns' total refund value (what the customer gets
   *  back for the returned lines, per lib/retail-sale-returns). */
  returnTotalPaisa: number;
  /** The part of the return value that reversed the customer's
   *  outstanding (decided by the return store, capped at the
   *  live outstanding; 0 for a walk-in). */
  creditReversedPaisa: number;
  /** The part of the return value that offset this bill's
   *  payable — the customer pays this much less. */
  nettedPaisa: number;
  /** The part handed back in cash (the return value exceeded
   *  what the bill could absorb). */
  cashRefundPaisa: number;
  /** What the chosen payment method settles on this bill:
   *  saleTotal − netted. Never negative. */
  netPayablePaisa: number;
  /** The return value that touched this bill's money at all
   *  (netted + cash refund = returnTotal − creditReversed) —
   *  stored on the sale as return_offset_paisa so day-close and
   *  the reports net the bill without joining the return
   *  tables. */
  returnOffsetPaisa: number;
}

/**
 * Split a mixed bill's return value into credit-reversed /
 * netted / cash-refund, and derive the bill's net payable.
 * Inputs are clamped to sane ranges (a corrupt caller can never
 * produce a negative payable or a refund larger than the
 * return): creditReversed is capped at the return total, the
 * netted part at the sale total, and every figure floors at 0.
 */
export function computeMixedSplit(args: {
  saleTotalPaisa: number;
  returnTotalPaisa: number;
  creditReversedPaisa: number;
}): MixedSplit {
  const saleTotalPaisa = Math.max(Math.trunc(args.saleTotalPaisa) || 0, 0);
  const returnTotalPaisa = Math.max(Math.trunc(args.returnTotalPaisa) || 0, 0);
  const creditReversedPaisa = Math.min(
    Math.max(Math.trunc(args.creditReversedPaisa) || 0, 0),
    returnTotalPaisa,
  );
  const returnOffsetPaisa = returnTotalPaisa - creditReversedPaisa;
  const nettedPaisa = Math.min(returnOffsetPaisa, saleTotalPaisa);
  const cashRefundPaisa = returnOffsetPaisa - nettedPaisa;
  return {
    saleTotalPaisa,
    returnTotalPaisa,
    creditReversedPaisa,
    nettedPaisa,
    cashRefundPaisa,
    netPayablePaisa: saleTotalPaisa - nettedPaisa,
    returnOffsetPaisa,
  };
}

/** One return group on a mixed bill, as the counter sends it:
 *  the original completed bill, the required reason, and the
 *  lines to take back (original sale item id + qty). Exactly one
 *  original bill per mixed bill (the counter picks one bill to
 *  return from — plan §1.11's "a completed bill's lines"). */
export interface MixedReturnGroup {
  saleId: string;
  reason: string;
  lines: { saleItemId: string; qty: number }[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Parse the optional `returns` field of a create-sale body:
 *  { saleId, reason, lines: [{ saleItemId, qty }] }. Absent (or
 *  null) = a plain sale, exactly as before — the field is
 *  optional so older clients and the advance-order path are
 *  untouched. Returns null for "no returns", the group, or a
 *  plain-English error. The deep rules (completed bill, qty ≤
 *  remaining, reason recorded) are the return store's job —
 *  this only shapes the request. */
export function parseMixedReturns(
  raw: unknown,
): MixedReturnGroup | null | { error: string } {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "returns must be an object with saleId, reason and lines" };
  }
  const group = raw as Record<string, unknown>;
  if (!isUuid(group.saleId)) {
    return { error: "returns.saleId must be a valid bill id" };
  }
  const reason = typeof group.reason === "string" ? group.reason.trim() : "";
  if (reason.length === 0) {
    return { error: "A reason is required for the return" };
  }
  if (reason.length > 500) {
    return { error: "Return reason must be at most 500 characters" };
  }
  if (!Array.isArray(group.lines) || group.lines.length === 0) {
    return { error: "Choose at least one line to return" };
  }
  if (group.lines.length > 200) {
    return { error: "A single return cannot have more than 200 lines" };
  }
  const lines: { saleItemId: string; qty: number }[] = [];
  for (const rawLine of group.lines) {
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) {
      return { error: "Each returned line must be an object" };
    }
    const line = rawLine as Record<string, unknown>;
    if (!isUuid(line.saleItemId)) {
      return { error: "Each returned line needs a valid saleItemId" };
    }
    const qty = line.qty;
    if (
      typeof qty !== "number" ||
      !Number.isFinite(qty) ||
      qty <= 0 ||
      Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6
    ) {
      return {
        error: "Each returned line quantity must be above 0 (up to 3 decimals)",
      };
    }
    lines.push({ saleItemId: line.saleItemId, qty });
  }
  return { saleId: group.saleId, reason, lines };
}

// ----------------------------------------------------------------------------
// (Dec 3, owner order) Bill returns — the negative-quantity lines
// typed straight into the counter grid ("quantity mn minus likh
// sku or minus sy us item ki return add ho jay ... replace kr k
// dyni ho customer ko to ham udr new item b ad kr k order pay kr
// skyn"). A line whose qty the cashier typed negative rides the
// SAME bill as a return: the sale still stores only its positive
// lines (the 189 storage shape, unchanged), and the negative
// lines become one bill-less manual return (192) linked to the
// new sale — restocked into the newest batch, settled khata-first
// then netted then cash, exactly like a T6 return. No original
// bill is referenced: the goods simply come back at the counter
// rate on the line (the line's own price + Dis%).
// ----------------------------------------------------------------------------

/** One negative-qty line of a bill, as the counter sends it:
 *  the product (+ unit), the returned quantity (positive — the
 *  minus lives on the bill line, not here), the line's rate and
 *  its discount percent. */
export interface BillReturnLine {
  productId: string;
  /** Stored name snapshot (offline sync replay of a product
   *  deleted on live since punching). */
  productName?: string | null;
  unitId: string | null;
  /** Stored unit snapshot for offline replay if the unit was
   *  deleted or its factor edited on live since punching. */
  unitLabel?: string | null;
  factorToBase?: number;
  qty: number;
  ratePaisa: number;
  discountPercent: number;
}

/** The bill's negative-qty return group. The reason is optional
 *  on the wire (the counter has no reason box for a typed minus)
 *  — absent/blank records the default below. */
export interface BillReturnGroup {
  reason: string;
  lines: BillReturnLine[];
}

export const BILL_RETURN_DEFAULT_REASON =
  "Counter return — negative quantity line";

/** Parse the optional `billReturns` field of a create-sale body:
 *  { reason?, lines: [{ productId, unitId?, qty, ratePaisa,
 *  discountPercent? }] }. Absent (or null) = no negative-qty
 *  lines, exactly as before. Returns null for "none", the group,
 *  or a plain-English error. Product/unit existence and the
 *  price-edit gates are the return store's job — this only
 *  shapes the request (the same split parseMixedReturns makes). */
export function parseBillReturns(
  raw: unknown,
): BillReturnGroup | null | { error: string } {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "billReturns must be an object with lines" };
  }
  const group = raw as Record<string, unknown>;
  const reasonRaw = typeof group.reason === "string" ? group.reason.trim() : "";
  if (reasonRaw.length > 500) {
    return { error: "Return reason must be at most 500 characters" };
  }
  const reason = reasonRaw.length > 0 ? reasonRaw : BILL_RETURN_DEFAULT_REASON;
  if (!Array.isArray(group.lines) || group.lines.length === 0) {
    return { error: "Choose at least one line to return" };
  }
  if (group.lines.length > 200) {
    return { error: "A single return cannot have more than 200 lines" };
  }
  const lines: BillReturnLine[] = [];
  for (const rawLine of group.lines) {
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) {
      return { error: "Each returned line must be an object" };
    }
    const line = rawLine as Record<string, unknown>;
    if (!isUuid(line.productId)) {
      return { error: "Each returned line needs a valid productId" };
    }
    let unitId: string | null = null;
    if (line.unitId !== undefined && line.unitId !== null) {
      if (!isUuid(line.unitId)) {
        return { error: "unitId must be a valid id" };
      }
      unitId = line.unitId;
    }
    const qty = line.qty;
    if (
      typeof qty !== "number" ||
      !Number.isFinite(qty) ||
      qty <= 0 ||
      Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6
    ) {
      return {
        error: "Each returned line quantity must be above 0 (up to 3 decimals)",
      };
    }
    if (
      typeof line.ratePaisa !== "number" ||
      !Number.isInteger(line.ratePaisa) ||
      line.ratePaisa < 0
    ) {
      return {
        error: "Each returned line ratePaisa must be a non-negative whole amount in paisa",
      };
    }
    let discountPercent = 0;
    if (line.discountPercent !== undefined && line.discountPercent !== null) {
      if (
        typeof line.discountPercent !== "number" ||
        !Number.isFinite(line.discountPercent) ||
        line.discountPercent < 0 ||
        line.discountPercent > 100
      ) {
        return {
          error: "Each returned line discountPercent must be a number between 0 and 100",
        };
      }
      discountPercent = line.discountPercent;
    }
    lines.push({
      productId: line.productId,
      ...(typeof line.productName === "string"
        ? { productName: line.productName }
        : {}),
      unitId,
      ...(typeof line.unitLabel === "string"
        ? { unitLabel: line.unitLabel }
        : {}),
      ...(typeof line.factorToBase === "number" &&
      Number.isFinite(line.factorToBase) &&
      line.factorToBase > 0
        ? { factorToBase: line.factorToBase }
        : {}),
      qty,
      ratePaisa: line.ratePaisa,
      discountPercent,
    });
  }
  return { reason, lines };
}
