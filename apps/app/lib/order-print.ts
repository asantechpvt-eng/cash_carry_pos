// Order-detail print (the shared OrderDetailView's own action):
// which slip an order prints, and under what label. The mapping is
// the safety rule of the whole feature:
//
//   open / held → the guest-check BILL (PreBillSlip): stamped
//                 "BILL — NOT A PAID RECEIPT", no payments, no FBR
//                 block — the only slip that may invite payment,
//                 and only for an order that is genuinely unpaid.
//   paid        → the stored RECEIPT (ReceiptSlip): the order's
//                 own figures, its payments, and its STORED FBR
//                 invoice number — a reprint, never a new document.
//   voided / refunded / rejected — and any other stored status →
//                 the stored RECEIPT as well: the slip's status
//                 badge prints the stored state (VOIDED /
//                 REFUNDED / …), the stored payments and FBR block
//                 ride along exactly as recorded, and nothing on
//                 it invites payment. An unknown status therefore
//                 can NEVER fall through to the pay-at-the-counter
//                 bill.
//
// Printing itself is a pure read of GET /api/till/orders/[id]/
// receipt — the same read the till's receipt screen and the Orders
// board reprint have always used — so a print can never allocate
// an FBR number, re-price the bill, or mutate the order.

export type OrderPrintKind = "bill" | "receipt";

export interface OrderPrintChoice {
  kind: OrderPrintKind;
  /** The print action's button label. */
  label: string;
  /** The slip preview overlay's title for this order number. */
  overlayTitle: (orderNumber: number) => string;
}

export function orderPrintChoice(status: string): OrderPrintChoice {
  const s = (status ?? "").trim().toLowerCase();
  if (s === "open" || s === "held") {
    return {
      kind: "bill",
      label: "Print bill",
      overlayTitle: (n) => `Bill — order #${n} (not paid)`,
    };
  }
  return {
    kind: "receipt",
    label: "Print receipt",
    overlayTitle: (n) => `Receipt — order #${n} (reprint)`,
  };
}
