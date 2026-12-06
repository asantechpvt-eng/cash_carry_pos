// Supplier payments due (T9 advanced, 3.6) — pure FIFO math.
// No DB, no server imports, so lib/retail-payments-due.test.ts
// can cover it directly.
//
// The supplier ledger (lib/retail-supplier-ledger-store.ts) is a
// running balance per supplier — it never says WHICH GRN is still
// unpaid. This module answers that the same way the ageing
// reports do: oldest purchase first. Payments and purchase
// returns (both stored as positive magnitudes by the ledger
// store's boundary rule) settle the oldest posted GRNs first;
// whatever is left on a GRN is its unpaid balance. A GRN is DUE
// when it still has an unpaid balance and its due_date falls on
// or before today + windowDays (overdue GRNs included — they are
// the most due of all). GRNs without a due_date never appear:
// no date was promised, so nothing is "due".

export interface DueGrnFact {
  id: string;
  grn_no: string;
  /** Supplier uuid, or null for an unlinked free-text GRN. */
  supplier_id: string | null;
  supplier_name: string;
  /** YYYY-MM-DD, or null = no promised date. */
  due_date: string | null;
  total_cost_paisa: number;
  /** Posted (or created) date YYYY-MM-DD — FIFO order. */
  at: string;
}

export interface DueCreditFact {
  /** Supplier uuid the payment/return settles (payments are
   *  always linked; returns may carry a name only). */
  supplier_id: string | null;
  supplier_name: string;
  /** Positive magnitude (payment or return value). */
  amount_paisa: number;
}

export interface PaymentDueRow {
  grn_id: string;
  grn_no: string;
  supplier_id: string | null;
  supplier_name: string;
  due_date: string;
  /** Days until due; negative = overdue by that many days. */
  days_until_due: number;
  overdue: boolean;
  grn_total_paisa: number;
  unpaid_paisa: number;
}

export interface PaymentsDueReport {
  rows: PaymentDueRow[];
  count: number;
  total_unpaid_paisa: number;
  overdue_count: number;
  window_days: number;
}

function daysBetween(fromDate: string, toDate: string): number {
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function supplierKey(id: string | null, name: string): string {
  return id ?? `unlinked:${name}`;
}

/**
 * The payments-due list. `today` is YYYY-MM-DD (tenant calendar).
 * Credits settle oldest GRNs first per supplier; a credit larger
 * than all GRNs simply leaves every GRN paid (the surplus is the
 * ledger's business, not this list's). Opening balances and
 * manual adjustments are NOT GRNs and never appear here — they
 * carry no due date.
 */
export function buildPaymentsDue(args: {
  grns: readonly DueGrnFact[];
  credits: readonly DueCreditFact[];
  today: string;
  windowDays?: number;
}): PaymentsDueReport {
  const windowDays = args.windowDays ?? 7;

  const creditBySupplier = new Map<string, number>();
  for (const c of args.credits) {
    const key = supplierKey(c.supplier_id, c.supplier_name);
    creditBySupplier.set(key, (creditBySupplier.get(key) ?? 0) + Math.max(0, c.amount_paisa));
  }

  const grnsBySupplier = new Map<string, DueGrnFact[]>();
  for (const g of args.grns) {
    const key = supplierKey(g.supplier_id, g.supplier_name);
    const list = grnsBySupplier.get(key) ?? [];
    list.push(g);
    grnsBySupplier.set(key, list);
  }

  const rows: PaymentDueRow[] = [];
  for (const [key, list] of grnsBySupplier) {
    const sorted = [...list].sort(
      (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
    );
    let creditLeft = creditBySupplier.get(key) ?? 0;
    for (const g of sorted) {
      const settled = Math.min(creditLeft, Math.max(0, g.total_cost_paisa));
      creditLeft -= settled;
      const unpaid = Math.max(0, g.total_cost_paisa) - settled;
      if (unpaid <= 0 || g.due_date === null) continue;
      const daysUntil = daysBetween(args.today, g.due_date);
      if (daysUntil > windowDays) continue;
      rows.push({
        grn_id: g.id,
        grn_no: g.grn_no,
        supplier_id: g.supplier_id,
        supplier_name: g.supplier_name,
        due_date: g.due_date,
        days_until_due: daysUntil,
        overdue: daysUntil < 0,
        grn_total_paisa: g.total_cost_paisa,
        unpaid_paisa: unpaid,
      });
    }
  }

  rows.sort(
    (a, b) =>
      a.due_date.localeCompare(b.due_date) ||
      b.unpaid_paisa - a.unpaid_paisa ||
      a.supplier_name.localeCompare(b.supplier_name),
  );
  return {
    rows,
    count: rows.length,
    total_unpaid_paisa: rows.reduce((s, r) => s + r.unpaid_paisa, 0),
    overdue_count: rows.filter((r) => r.overdue).length,
    window_days: windowDays,
  };
}
