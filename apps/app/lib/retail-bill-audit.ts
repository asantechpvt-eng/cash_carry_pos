// Deleted / Edited Bill Audit (owner Dec 9, 2026 "han bna do" —
// Nimbus copy 4/5) — pure logic. No DB, no server imports; the DB
// side is lib/retail-bill-audit-store.ts.
//
// How a bill can change here (whole sense, better than Nimbus):
// a completed bill is NEVER edited and NEVER deleted — the only
// ways to change it are Void (supervisor password + required reason,
// stock and credit reversed) and a line Return (required reason,
// stock restored, refund/credit split recorded). So this report
// is the complete record of every bill that stopped counting at
// its original amount:
//   * Voided — audit_log 'retail.sale.void' rows, plus void sales
//     with no audit row (older/imported) shown honestly with the
//     actor as unknown, never guessed.
//   * Return-adjusted — retail_sale_returns rows, with the bill's
//     net amount before and after that return.
//   * Deleted / Edited — no such path exists; if an audit row of
//     that kind ever appears it is listed here too, so the report
//     can never silently miss a bill change.

export const BILL_AUDIT_TYPES = [
  "voided",
  "return_adjusted",
  "deleted",
  "edited",
] as const;
export type BillAuditType = (typeof BILL_AUDIT_TYPES)[number];

export const BILL_AUDIT_TYPE_LABELS: Record<BillAuditType, string> = {
  voided: "Voided",
  return_adjusted: "Return-adjusted",
  deleted: "Deleted",
  edited: "Edited",
};

export function isBillAuditType(value: unknown): value is BillAuditType {
  return (
    typeof value === "string" &&
    (BILL_AUDIT_TYPES as readonly string[]).includes(value)
  );
}

/** Audit actions that change a bill, mapped to the report type. */
export const BILL_AUDIT_ACTION_TYPES: Record<string, BillAuditType> = {
  "retail.sale.void": "voided",
  "retail.sale.delete": "deleted",
  "retail.sale.deleted": "deleted",
  "retail.sale.edit": "edited",
  "retail.sale.update": "edited",
  "retail.sale.modified": "edited",
};

export interface BillAuditRow {
  /** Stable row key: "void:<auditId|saleId>", "return:<returnId>", … */
  id: string;
  type: BillAuditType;
  /** Sale id when the bill still exists (click opens it), else null. */
  sale_id: string | null;
  bill_ref: string;
  /** When the bill was originally made (ISO), null if unknown. */
  bill_at: string | null;
  /** When the void/return/edit happened (ISO). */
  changed_at: string;
  cashier_id: string | null;
  cashier_name: string | null;
  /** Who voided/returned/edited; null = not recorded (old rows). */
  actor_id: string | null;
  actor_name: string | null;
  /** Supervisor who approved with PIN (voids), when recorded. */
  approver_name: string | null;
  branch_id: string | null;
  branch_name: string | null;
  customer_name: string | null;
  items_count: number | null;
  /** Bill amount before the change (paisa); null = not recorded. */
  before_paisa: number | null;
  /** Bill amount after the change (paisa); null = not recorded. */
  after_paisa: number | null;
  /** after − before (paisa); null when either side is unknown. */
  difference_paisa: number | null;
  reason: string | null;
  /** Plain-words summary of what changed. */
  change_summary: string;
  payment_label: string | null;
  /** Return number (RET-n) for return-adjusted rows. */
  return_no: string | null;
  /** True when the row comes from a full before/after snapshot. */
  has_snapshot: boolean;
}

export interface BillAuditTotals {
  rows: number;
  voided_count: number;
  voided_paisa: number;
  return_count: number;
  return_paisa: number;
  deleted_count: number;
  deleted_paisa: number;
  edited_count: number;
  edited_difference_paisa: number;
  /** Total amount that stopped counting (voids + returns + deletes). */
  removed_paisa: number;
}

export function emptyBillAuditTotals(): BillAuditTotals {
  return {
    rows: 0,
    voided_count: 0,
    voided_paisa: 0,
    return_count: 0,
    return_paisa: 0,
    deleted_count: 0,
    deleted_paisa: 0,
    edited_count: 0,
    edited_difference_paisa: 0,
    removed_paisa: 0,
  };
}

/** Totals over a row set — the export and the tests share this. */
export function summarizeBillAuditTotals(
  rows: readonly BillAuditRow[],
): BillAuditTotals {
  const t = emptyBillAuditTotals();
  for (const r of rows) {
    t.rows += 1;
    const removed =
      r.before_paisa !== null && r.after_paisa !== null
        ? Math.max(r.before_paisa - r.after_paisa, 0)
        : 0;
    if (r.type === "voided") {
      t.voided_count += 1;
      t.voided_paisa += removed;
      t.removed_paisa += removed;
    } else if (r.type === "return_adjusted") {
      t.return_count += 1;
      t.return_paisa += removed;
      t.removed_paisa += removed;
    } else if (r.type === "deleted") {
      t.deleted_count += 1;
      t.deleted_paisa += removed;
      t.removed_paisa += removed;
    } else {
      t.edited_count += 1;
      t.edited_difference_paisa += r.difference_paisa ?? 0;
    }
  }
  return t;
}

export function differencePaisa(
  before: number | null,
  after: number | null,
): number | null {
  if (before === null || after === null) return null;
  return after - before;
}

/**
 * Plain-words summary for one change. Amounts stay in the money
 * columns; the summary says what happened to the bill and its
 * stock/money, in simple English.
 */
export function billChangeSummary(input: {
  type: BillAuditType;
  itemsCount: number | null;
  restoredQty?: number | null;
  creditReversedPaisa?: number | null;
  refundPaisa?: number | null;
  returnNo?: string | null;
  linesSummary?: string | null;
  editedSummary?: string | null;
}): string {
  if (input.type === "edited") {
    return input.editedSummary?.trim()
      ? input.editedSummary.trim()
      : "Bill edited";
  }
  if (input.type === "deleted") {
    return "Bill deleted — it no longer counts in sales";
  }
  if (input.type === "return_adjusted") {
    const parts: string[] = [];
    parts.push(
      input.returnNo ? `Return ${input.returnNo}` : "Items returned",
    );
    if (input.linesSummary?.trim()) parts.push(input.linesSummary.trim());
    if ((input.refundPaisa ?? 0) > 0) parts.push("cash refunded");
    if ((input.creditReversedPaisa ?? 0) > 0) {
      parts.push("customer balance reduced");
    }
    parts.push("stock put back");
    return parts.join(" · ");
  }
  const parts = ["Whole bill voided — stock put back"];
  if (input.itemsCount !== null && input.itemsCount > 0) {
    parts.push(
      `${input.itemsCount} ${input.itemsCount === 1 ? "item line" : "item lines"}`,
    );
  }
  if ((input.creditReversedPaisa ?? 0) > 0) {
    parts.push("customer balance reduced");
  }
  return parts.join(" · ");
}

/** "2 × TAPAL JAR 200G, 1 × DOUBLE STEAM RICE 1KG" from return lines. */
export function returnLinesSummary(
  lines: readonly { product_name: string; qty: number }[],
): string | null {
  if (lines.length === 0) return null;
  const shown = lines
    .slice(0, 3)
    .map((l) => `${trimQty(l.qty)} × ${l.product_name}`)
    .join(", ");
  return lines.length > 3 ? `${shown} +${lines.length - 3} more` : shown;
}

export function trimQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 1000) / 1000);
}

/**
 * What changed between two bill snapshots, in plain words — the
 * edit summary if an edit path is ever added, and the shape the
 * audit snapshot stores. Lines are matched by product name.
 */
export interface BillSnapshotLine {
  product_name: string;
  qty: number;
  unit_price_paisa: number;
  line_total_paisa: number;
}

export function editedBillSummary(
  before: readonly BillSnapshotLine[],
  after: readonly BillSnapshotLine[],
): string {
  const key = (l: BillSnapshotLine) => l.product_name.trim().toLowerCase();
  const beforeBy = new Map(before.map((l) => [key(l), l]));
  const afterBy = new Map(after.map((l) => [key(l), l]));
  const parts: string[] = [];
  for (const l of after) {
    const old = beforeBy.get(key(l));
    if (!old) {
      parts.push(`added ${trimQty(l.qty)} × ${l.product_name}`);
    } else if (old.qty !== l.qty) {
      parts.push(
        `${l.product_name} qty ${trimQty(old.qty)} → ${trimQty(l.qty)}`,
      );
    } else if (old.unit_price_paisa !== l.unit_price_paisa) {
      parts.push(`${l.product_name} price changed`);
    }
  }
  for (const l of before) {
    if (!afterBy.has(key(l))) {
      parts.push(`removed ${trimQty(l.qty)} × ${l.product_name}`);
    }
  }
  return parts.length > 0 ? parts.join("; ") : "Bill edited";
}
