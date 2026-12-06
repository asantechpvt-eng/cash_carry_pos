// Order cart-edit seal (audit H-1) — pure helpers, no I/O.
//
// The cart PUT (PUT /api/till/orders/[id]) seals an order once the
// kitchen is cooking THIS cart: rewriting it underneath them is
// refused (400 KITCHEN_IN_PROGRESS — void and re-ring instead), with
// one customer-only exception (lib/customer-attach). The seal used to
// count EVERY ticket in a cooking state — including paper-mode
// tickets, which are acknowledged by the SYSTEM at birth
// (acknowledged_via = 'paper_mode', schema 050) because a kitchen
// with no screen can never acknowledge anything. On a paper tenant
// every order was therefore sealed from the moment it was rung, and
// the owner's standing rule "Change resumes the same order" was dead:
// a saved paper order's quantities could never be corrected, only
// voided and re-rung (audit finding H-1, Oct 2026).
//
// The rule now: a ticket seals the cart only when a PERSON
// acknowledged it — acknowledged_via = 'user', or NULL (pre-050 rows:
// before the column existed, a ticket could only reach a cooking
// state through a person's acknowledgement, so history keeps its
// seal). A paper_mode ticket never seals: nobody has seen it, the
// printed slip is the kitchen's working copy, and a change reprints
// as an UPDATED slip. KDS behaviour is byte-identical — a KDS ticket
// is never paper_mode, so the seal trips exactly when it always did.

export interface EditLockTicket {
  status: string;
  /** Schema 050: 'user' | 'paper_mode' | null (pre-050 rows). */
  acknowledged_via?: string | null;
}

/** Ticket states in which the kitchen is working the cart (the same
 *  set the PUT's guard has always used). */
export const COOKING_TICKET_STATUSES: readonly string[] = [
  "acknowledged",
  "preparing",
  "ready",
  "served",
];

/** Does this ONE ticket seal its order's cart against edits? Only a
 *  real (human) acknowledgement seals — a paper-mode auto-ack is the
 *  system talking to itself and seals nothing. */
export function ticketSealsCart(ticket: EditLockTicket): boolean {
  if (!COOKING_TICKET_STATUSES.includes(ticket.status)) return false;
  return ticket.acknowledged_via !== "paper_mode";
}

/** The kitchen half of the PUT's seal: any sealing ticket locks the
 *  whole cart. */
export function cartSealedByTickets(tickets: EditLockTicket[]): boolean {
  return tickets.some(ticketSealsCart);
}

export type OrderEditSeal =
  | { sealed: false }
  | { sealed: true; reason: "order_status" | "kitchen" };

/** The full edit decision the PUT applies, as one pure function (the
 *  route keeps its own early order-status refusal for message
 *  compatibility and consults cartSealedByTickets for the kitchen
 *  half; this composition is the specification the tests pin):
 *  an order is editable only while open/held (a paid, voided or
 *  refunded order is history) and only while no ticket seals it. */
export function orderEditSeal(input: {
  orderStatus: string;
  tickets: EditLockTicket[];
}): OrderEditSeal {
  if (input.orderStatus !== "open" && input.orderStatus !== "held") {
    return { sealed: true, reason: "order_status" };
  }
  if (cartSealedByTickets(input.tickets)) {
    return { sealed: true, reason: "kitchen" };
  }
  return { sealed: false };
}
