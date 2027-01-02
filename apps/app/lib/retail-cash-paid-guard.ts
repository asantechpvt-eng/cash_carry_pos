// Cash Paid on an empty bill (owner Jan 2 2027: "Cash paid
// Khali cart pr na likh ho popup Ajay tb ....jb items add hon
// tb e cash paid likhna hota h").
//
// Cash Paid is the cash received against a bill — with no
// items on the bill there is nothing to pay, so the field
// must not accept typing at all. Every route that lands the
// cashier in the Cash Paid field checks this one decision:
// a click into the field, the Classic Slash cycle (Receipt
// Disc -> Cash Paid), the Classic Minus cycle (Barcode ->
// Cash Paid), and Tab / rail-Enter navigation (the field's
// own focus handler is the catch-all). On an empty cart the
// attempt earns the plain-English popup below and the
// keystroke never lands — the field stays empty. A bill
// with items behaves exactly as before: Cash Paid types
// normally and the End / Pay hisaab is untouched.

export function cashPaidEntryBlocked(lineCount: number): boolean {
  return lineCount <= 0;
}

export const CASH_PAID_EMPTY_CART_TITLE = "Cash Paid";

export const CASH_PAID_EMPTY_CART_MESSAGE =
  "The bill is empty. Add items first, then type Cash Paid.";
