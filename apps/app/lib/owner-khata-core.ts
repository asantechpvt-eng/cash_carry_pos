// Owner khata — pure helpers (no database, no framework imports beyond
// the role vocabulary), so the unit suite can pin the money math and
// the permission matrix directly. The DB side lives in owner-khata.ts
// and re-exports everything here.
//
// Owner's flow (Oct 19, 2026): when the owner treats a friend, the bill
// goes on HIS OWN khata. Unlike staff self orders there is NO pending
// state — the owner's instruction IS the authority, so the bill records
// immediately as a normal paid sale, charged to a dedicated tender
// "Owner Khata". The tender is credit-flagged, so the existing pay
// chokepoint books the amount as a 'due' on the khata of a reserved
// customer row — "Owner (Personal Khata)" — and the khata balance is
// always SUM(due) − SUM(payment) over khata_entries (010), never a
// stored balance column. Expected cash is unaffected (the tender is
// type 'other', never 'cash') and the day posting picks the amount up
// as Khata Receivable through the is_credit join, like any khata sale.
//
// Anti-abuse: only owner + cashier may use the tender (the owner
// himself, or the cashier on his instruction). Every bill permanently
// records who rang it (the payment row's created_by), and when a
// CASHIER charges it the owner is notified immediately
// (owner_khata_charged) — nothing on the owner's name can hide.

/** The dedicated tender's exact display name (payment_methods row). */
export const OWNER_KHATA_TENDER_NAME = "Owner Credit";

/** The reserved customer's exact name (customers row, is_owner_khata). */
export const OWNER_KHATA_CUSTOMER_NAME = "Owner (Personal Credit)";

/**
 * Who may charge a bill to the owner's khata: the owner himself, or a
 * cashier acting on his instruction. Supervisor/waiter/kitchen/rider
 * may NOT — a charge on the owner's name is limited to exactly the two
 * roles the owner named.
 */
export const OWNER_KHATA_ROLES = ["owner", "cashier"] as const;

export function canUseOwnerKhata(role: string | null | undefined): boolean {
  return role === "owner" || role === "cashier";
}

/** Who may open the owner-khata record surfaces (totals + record row). */
export function canViewOwnerKhata(role: string | null | undefined): boolean {
  return role === "owner" || role === "supervisor";
}

/**
 * The owner is alerted the moment a CASHIER charges his khata — never
 * for his own charges (he is standing there ringing them himself).
 */
export function shouldNotifyOwnerForKhataCharge(
  payerRole: string | null | undefined,
): boolean {
  return payerRole === "cashier";
}

/**
 * The reserved customer's phone anchor: a normalized-form digit string
 * derived deterministically from the tenant id. The 92000… range is
 * not an allocated subscriber range, so it can never collide with a
 * real customer's number (and the (tenant, phone) unique index stays
 * safe). It is an internal anchor, never dialed.
 */
export function ownerKhataReservedPhone(tenantId: string): string {
  const hex = String(tenantId).replace(/[^0-9a-f]/gi, "");
  let digits = "";
  for (let i = 0; i + 1 < hex.length && digits.length < 7; i += 2) {
    digits += String(parseInt(hex.slice(i, i + 2), 16) % 10);
  }
  return "92000" + digits.padEnd(7, "0");
}

/** One khata ledger row, as the balance sees it (khata_entries shape). */
export interface KhataEntryLike {
  kind: "due" | "payment";
  amount_paisa: number | string;
}

export interface OwnerKhataTotals {
  /** Everything ever charged to the khata (kind 'due'). */
  charged_paisa: number;
  /**
   * Everything credited back (kind 'payment'): owner settlements AND
   * void/refund reversals — the record never edits old bills, it only
   * ever appends the other way.
   */
  settled_paisa: number;
  /** charged − settled; what the owner currently owes his own till. */
  outstanding_paisa: number;
}

/** Balance math over khata entries — the ONE definition (SQL mirrors it). */
export function summarizeOwnerKhata(
  entries: readonly KhataEntryLike[],
): OwnerKhataTotals {
  let charged = 0;
  let settled = 0;
  for (const e of entries) {
    // pg returns bigint/numeric sums as strings — coerce like payroll.
    const amt = typeof e.amount_paisa === "string"
      ? Number.parseInt(e.amount_paisa, 10) || 0
      : e.amount_paisa;
    if (e.kind === "due") charged += amt;
    else settled += amt;
  }
  return {
    charged_paisa: charged,
    settled_paisa: settled,
    outstanding_paisa: charged - settled,
  };
}

/** The owner-alert text for a cashier charge (producer + tests share it). */
export function ownerKhataChargeNotice(
  amountText: string,
  cashierName: string,
  orderNumber: number | string,
): { title: string; body: string } {
  return {
    title: "Bill charged to Owner Credit",
    body: `${cashierName} charged ${amountText} to your credit (Order #${orderNumber}). If this was not on your instruction, check with your cashier.`,
  };
}
