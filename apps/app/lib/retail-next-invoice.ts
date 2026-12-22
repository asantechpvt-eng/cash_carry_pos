// Next invoice number on the till (owner Dec 22, 2026): the
// current invoice number that is running shows beside the
// Customer button, Classic + Cards, owner and counter alike.
//
// The number is SERVER truth only. A sale's invoice_no is
// assigned in the sale transaction as MAX(invoice_no)+1 per
// tenant+branch+counter (migration 244 unique index, advisory
// lock in createRetailSale), so the next number for THIS till
// is that same expression read back — never a client-side
// guess (last bill + 1 breaks when another bill lands on the
// same counter, an offline sync renumbers, or the branch /
// counter scope changes under the screen).
//
// Every value the client holds is scope-tagged with the branch
// + counter it was computed for. The till displays it ONLY
// while that scope is the scope on screen; a branch switch, a
// counter/session change or a stale in-flight response can
// never paint another counter's number. Unknown = show
// nothing, never a wrong number.

export interface NextInvoiceState {
  branchId: string;
  counterNo: number;
  nextInvoiceNo: number;
}

/** Parse a server payload (counter load or the lean refresh)
 *  into scope-tagged state. Anything malformed or unscoped is
 *  null — the till shows nothing rather than guessing. */
export function parseNextInvoiceState(data: {
  nextInvoiceNo?: unknown;
  nextInvoiceBranchId?: unknown;
  nextInvoiceCounterNo?: unknown;
} | null | undefined): NextInvoiceState | null {
  if (!data) return null;
  const nextInvoiceNo = Number(data.nextInvoiceNo);
  const counterNo = Number(data.nextInvoiceCounterNo);
  const branchId =
    typeof data.nextInvoiceBranchId === "string"
      ? data.nextInvoiceBranchId
      : "";
  if (
    !branchId ||
    !Number.isInteger(nextInvoiceNo) ||
    nextInvoiceNo < 1 ||
    !Number.isInteger(counterNo) ||
    counterNo < 1 ||
    counterNo > 99
  ) {
    return null;
  }
  return { branchId, counterNo, nextInvoiceNo };
}

/** The number to display for the scope on screen, or null when
 *  the held value belongs to another branch/counter (or none
 *  has landed yet). */
export function nextInvoiceForScope(
  state: NextInvoiceState | null,
  branchId: string,
  counterNo: number,
): number | null {
  if (!state) return null;
  if (state.branchId !== branchId || state.counterNo !== counterNo) {
    return null;
  }
  return state.nextInvoiceNo;
}

/** Plain till label, exactly as the owner asked to read it. */
export function nextInvoiceLabel(nextInvoiceNo: number): string {
  return `Invoice # ${nextInvoiceNo}`;
}
