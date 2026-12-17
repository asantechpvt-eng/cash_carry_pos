// Oldest-first payment allocation (owner Dec 10, 2026 ~02:17:
// "kitna maal tha uski slip kitna maal lia tha jiski ye slip
// thi"). A supplier payment is allocated against the oldest
// outstanding purchases first; the Pay Supplier form, the slip
// and the ledger entry all show which GRN(s) the money settled,
// how much maal that was, what was already paid and what
// remains. Same sense for customer receipts against bills.
// Pure FIFO over ledger entries — no new table, figures always
// tie the ledger itself.

export interface AllocatableEntry {
  kind: string;
  /** Signed: purchase/bill positive, payment negative. */
  amount_paisa: number;
  ref?: string | null;
  grn_id?: string | null;
  sale_id?: string | null;
  created_at: string;
}

export interface OutstandingPurchase {
  ref: string;
  date: string;
  total_paisa: number;
  paid_paisa: number;
  remaining_paisa: number;
}

/** Outstanding purchases/bills after allocating every payment
 *  (and return) oldest-first. Entries may arrive newest-first. */
export function outstandingPurchases(
  entries: AllocatableEntry[],
  purchaseKinds: string[],
  paymentKinds: string[],
): OutstandingPurchase[] {
  // (Mix4 B) Sort by instant, never by String(created_at): pg
  // hands timestamptz back as Date objects, whose string form
  // starts with the weekday ("Mon Dec..." before "Wed Nov..."),
  // so a string sort settled newer bills before older ones.
  const at = (e: AllocatableEntry) =>
    new Date(e.created_at as string).getTime();
  const sorted = [...entries].sort((a, b) => at(a) - at(b));
  const purchases: OutstandingPurchase[] = [];
  let creditPool = 0; // payments/returns waiting to allocate
  for (const e of sorted) {
    if (purchaseKinds.includes(e.kind) && e.amount_paisa > 0) {
      purchases.push({
        ref: e.ref ?? "Opening balance",
        date: new Date(e.created_at as string).toISOString().slice(0, 10),
        total_paisa: e.amount_paisa,
        paid_paisa: 0,
        remaining_paisa: e.amount_paisa,
      });
    } else if (paymentKinds.includes(e.kind)) {
      creditPool += Math.abs(e.amount_paisa);
    }
    // Allocate the pool oldest-first after every entry so a
    // payment before a purchase (advance) still settles it.
    for (const p of purchases) {
      if (creditPool <= 0) break;
      const take = Math.min(p.remaining_paisa, creditPool);
      p.paid_paisa += take;
      p.remaining_paisa -= take;
      creditPool -= take;
    }
  }
  return purchases.filter((p) => p.remaining_paisa > 0);
}

export interface AllocationLine {
  ref: string;
  date: string;
  total_paisa: number;
  paid_before_paisa: number;
  allocated_paisa: number;
  remaining_after_paisa: number;
}

/** How a new payment of `amountPaisa` allocates oldest-first. */
export function allocatePayment(
  outstanding: OutstandingPurchase[],
  amountPaisa: number,
): AllocationLine[] {
  const lines: AllocationLine[] = [];
  let left = amountPaisa;
  for (const p of outstanding) {
    if (left <= 0) break;
    const take = Math.min(p.remaining_paisa, left);
    lines.push({
      ref: p.ref,
      date: p.date,
      total_paisa: p.total_paisa,
      paid_before_paisa: p.paid_paisa,
      allocated_paisa: take,
      remaining_after_paisa: p.remaining_paisa - take,
    });
    left -= take;
  }
  return lines;
}

export function allocationNoteSuffix(lines: AllocationLine[]): string {
  if (lines.length === 0) return "";
  return `Against ${lines.map((l) => l.ref).join(", ")}`;
}
