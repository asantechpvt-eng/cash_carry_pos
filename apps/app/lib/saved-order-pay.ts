// Saved Orders — paying from the list (pure flow logic).
//
// The Desi Saved Orders list pays an order IN PLACE: the row's Pay
// runs a small two-step flow in the list's own context — the
// customer step first when the order carries no customer (the
// owner's mandatory-customer rule: the step moved earlier, it was
// never dropped), then the tender step — and the paid receipt
// presents the moment the payment lands. The panel is never loaded
// with the order, so a bill being rung on the panel survives a
// list payment untouched. This module holds the flow's one pure
// decision: which step a saved order enters at, judged on the
// order's own record (its detail payload — never the panel's
// state, which belongs to a different bill entirely).

/** The two steps of the list payment flow, in order. */
export type SavedOrderPayStep = "customer" | "tender";

/** The customer attached to an order, as the detail payload
 *  carries it: the resolved customer object when the route sent
 *  one, else the bare column. Null when the order has none. */
export function savedOrderCustomerId(order: {
  customer_id?: string | null;
  customer?: { id: string } | null;
}): string | null {
  return order.customer?.id ?? order.customer_id ?? null;
}

/** Where the list's Pay flow starts for this order: an order with
 *  a customer goes straight to the tender step; an order without
 *  one stops at the customer step first — attach (or create) the
 *  customer there, and the flow continues to payment on its own.
 *  Cancelling the customer step charges nothing and changes
 *  nothing: the order stays saved, exactly as it was. */
export function savedOrderPayStep(order: {
  customer_id?: string | null;
  customer?: { id: string } | null;
}): SavedOrderPayStep {
  return savedOrderCustomerId(order) ? "tender" : "customer";
}
