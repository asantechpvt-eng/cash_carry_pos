// Evening leftover / spoilage write-off — pure rules (164, Bakery P1,
// research A16). Client-safe (no server imports).
//
// At closing the owner looks at what finished goods are still on the
// shelf and writes them off with a reason. A write-off deducts the
// batch through the existing adjustment ledger (reason
// 'leftover_spoilage') and records one row here — the bake plan reads
// on-hand stock, so a write-off lowers tomorrow's suggestion and the
// loop learns. A write-off never edits history: it is a new record
// with a reason, never a change to an old one.

export const LEFTOVER_REASONS = [
  "Stale",
  "Damaged",
  "Expired",
  "Unsold",
  "Other",
] as const;

export type LeftoverReason = (typeof LEFTOVER_REASONS)[number];

export function isLeftoverReason(value: unknown): value is LeftoverReason {
  return (
    typeof value === "string" &&
    (LEFTOVER_REASONS as readonly string[]).includes(value)
  );
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export interface LeftoverWriteoffInput {
  writeoffDate: string;
  productId: string;
  batchId: string | null;
  qty: number;
  reason: string;
}

export type ParsedLeftoverBody =
  | { writeoff: LeftoverWriteoffInput }
  | { error: string };

/**
 * Parse a leftover write-off body: { writeoffDate: "YYYY-MM-DD",
 * productId, batchId?, qty, reason }. The reason is free text from
 * the list above (or the owner's own words) — the screen offers the
 * list and lets the owner type. batchId is optional: without it the
 * store writes off FEFO (oldest batch first).
 */
export function parseLeftoverBody(
  body: Record<string, unknown>,
): ParsedLeftoverBody {
  const writeoffDate =
    typeof body.writeoffDate === "string"
      ? body.writeoffDate
      : typeof body.writeoff_date === "string"
        ? body.writeoff_date
        : null;
  if (!writeoffDate || !DATE_RE.test(writeoffDate)) {
    return { error: "writeoffDate must be a date in YYYY-MM-DD format" };
  }
  const d = new Date(`${writeoffDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== writeoffDate) {
    return { error: "writeoffDate must be a valid date" };
  }
  const productId =
    typeof body.productId === "string"
      ? body.productId
      : typeof body.product_id === "string"
        ? body.product_id
        : null;
  if (!productId || !isUuid(productId)) {
    return { error: "A write-off needs a valid product" };
  }
  const batchId =
    typeof body.batchId === "string"
      ? body.batchId
      : typeof body.batch_id === "string"
        ? body.batch_id
        : null;
  if (batchId !== null && !isUuid(batchId)) {
    return { error: "batchId must be a valid batch id" };
  }
  const qty = body.qty;
  if (
    typeof qty !== "number" ||
    !Number.isFinite(qty) ||
    qty <= 0 ||
    Math.round(qty * 1000) !== qty * 1000
  ) {
    return { error: "qty must be a quantity greater than zero, with at most 3 decimal places" };
  }
  const reasonRaw = body.reason;
  if (typeof reasonRaw !== "string" || reasonRaw.trim().length === 0) {
    return { error: "A write-off needs a reason — pick one (Stale, Damaged, Expired, Unsold) or write your own" };
  }
  const reason = reasonRaw.trim().slice(0, 200);
  return {
    writeoff: { writeoffDate, productId, batchId, qty, reason },
  };
}
