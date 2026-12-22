// Cash-short block (owner Dec 15, 2026): cash kam ho to bill End
// nahi hoga — English popup WITH SOUND, sirf "Payment short" aur
// short amount saaf, popup mein KOI button nahi (Esc / click
// outside band). No rounding tolerance: ek paisa kam bhi short hai.
// Credit / PARTIAL explicit flow unchanged — ye sirf PAID cash aur
// split legs kam honay par lagta hai.

/** Short amount in paisa, 0 when payment covers the bill.
 *  received null = nothing typed = 0 in hand. */
export function paymentShortPaisa(
  totalPaisa: number,
  receivedPaisa: number | null,
): number {
  const received = receivedPaisa ?? 0;
  return Math.max(totalPaisa - received, 0);
}

/** Cash Paid not typed at all (owner Dec 22, 2026): End/Pay on a
 *  cash bill must never complete with an empty Cash Paid field —
 *  empty is NOT exact payment. Exact-charge tenders (Bank, Card,
 *  JazzCash, EasyPaisa, COD) and full credit never need Cash Paid. */
export function isCashPaidMissing(args: {
  method: string;
  paymentStatus: string;
  totalPaisa: number;
  receivedPaisa: number | null;
}): boolean {
  return (
    args.method === "cash" &&
    (args.paymentStatus === "paid" || args.paymentStatus === "partial") &&
    args.totalPaisa > 0 &&
    args.receivedPaisa === null
  );
}

/** PAID cash sale short? Partial/credit explicit flows never. */
export function isCashShortPaid(args: {
  method: string;
  paymentStatus: string;
  totalPaisa: number;
  receivedPaisa: number | null;
}): boolean {
  return (
    args.method === "cash" &&
    args.paymentStatus === "paid" &&
    args.totalPaisa > 0 &&
    paymentShortPaisa(args.totalPaisa, args.receivedPaisa) > 0
  );
}

/** Split legs short of the bill (typed legs total below payable).
 *  Nothing typed at all is not a short payment — it is no payment
 *  entered yet, and keeps its own plain message. */
export function splitShortPaisa(
  totalPaisa: number,
  legsTotalPaisa: number,
): number {
  if (!(legsTotalPaisa > 0)) return 0;
  return Math.max(totalPaisa - legsTotalPaisa, 0);
}

/** Cash zyada (owner Dec 15, 2026): extra cash diff max Rs 4,999
 *  allow (change wapas), us se zyada block — typing ghalti guard.
 *  Bill Rs 2,005 cash Rs 7,004 (diff 4,999) allow, Rs 7,005
 *  (diff 5,000) block. Boundary exact, no tolerance. */
export const MAX_CASH_OVER_PAISA = 499900;

export function paymentOverPaisa(
  totalPaisa: number,
  receivedPaisa: number | null,
): number {
  const received = receivedPaisa ?? 0;
  return Math.max(received - totalPaisa, 0);
}

export function isCashOverPaid(args: {
  method: string;
  paymentStatus: string;
  totalPaisa: number;
  receivedPaisa: number | null;
}): boolean {
  return (
    args.method === "cash" &&
    args.paymentStatus === "paid" &&
    args.totalPaisa > 0 &&
    paymentOverPaisa(args.totalPaisa, args.receivedPaisa) >
      MAX_CASH_OVER_PAISA
  );
}

/** Split legs total over the bill by more than Rs 4,999. */
export function splitOverPaisa(
  totalPaisa: number,
  legsTotalPaisa: number,
): number {
  const over = Math.max(legsTotalPaisa - totalPaisa, 0);
  return over > MAX_CASH_OVER_PAISA ? over : 0;
}
