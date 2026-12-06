// Desi till — the panel Print bill button's gating (pure): when
// the button shows, and what a tap does. No new machinery lives
// here — the actions map onto the till's existing paths:
//
//   print-saved     → the guest check of the order already saved
//                     (the receipt read — exactly what the button
//                     has always done for a persisted order).
//   save-then-print → the draft is saved through the ordinary save
//                     path first (the same POST, the same kitchen
//                     tickets born with a first save), THEN its
//                     guest check opens — so the printed bill IS
//                     the pending order the customer pays later.
//   self-blocked    → a Self Order is armed but not yet sent: it
//                     belongs to the self-orders route (born
//                     PENDING for a cashier decision), never to the
//                     ordinary save — persisting it as a regular
//                     open order would corrupt that flow, so the
//                     tap explains instead of saving.
//   hidden          → nothing printable is on the panel.
//
// The saved-order branch deliberately ignores line count and mode,
// byte-for-byte the button's historic gate (a persisted, unpaid
// order shows the button — a self-armed or khata-armed resumed
// bill prints its saved bill, as it always has). Only the DRAFT
// branch is new: a draft needs at least one line, and the mode
// decides save-then-print vs the self-order explanation. Owner
// Khata needs no branch of its own: arming it on a draft only
// attaches the reserved customer, and the ordinary save carries
// that customerId like any other — it is listed as a mode so the
// matrix (and its tests) states that equivalence out loud.

/** How the panel's bill is armed: an ordinary bill, one carrying
 *  the Owner Khata customer, or a Self Order not yet sent. */
export type PrintBillMode = "normal" | "khata" | "self";

export type PrintBillAction =
  | "hidden"
  | "print-saved"
  | "save-then-print"
  | "self-blocked";

export interface PrintBillGate {
  /** Lines currently in the panel cart. */
  lineCount: number;
  /** The persisted order's status ("open" / "held" / "paid" / …),
   *  or null when the panel holds an unsaved draft. */
  savedStatus: string | null;
  mode: PrintBillMode;
}

export function printBillAction(gate: PrintBillGate): PrintBillAction {
  if (gate.savedStatus !== null) {
    return gate.savedStatus === "paid" ? "hidden" : "print-saved";
  }
  if (gate.lineCount <= 0) return "hidden";
  return gate.mode === "self" ? "self-blocked" : "save-then-print";
}
