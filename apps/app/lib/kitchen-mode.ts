// Kitchen handling mode (schema 050) — pure helpers, no I/O.
//
// A tenant runs its kitchen one of two ways:
//   "kds"   — a kitchen screen exists. Tickets are born "new" and a
//             person acknowledges them on the KDS; start/ready/serve
//             chain behind that acknowledgement. This is the DEFAULT
//             and the pre-050 behaviour, unchanged.
//   "paper" — the kitchen has NO screen. Tickets are acknowledged
//             automatically at creation (acknowledged_via =
//             'paper_mode', acknowledged_by stays NULL — the system
//             never invents a kitchen user), the kitchen works from
//             printed slips, and serving does not need the kitchen
//             chain: a serve may start from any post-ack state.
//
// The DB read lives in lib/kot.ts (fetchKitchenMode); everything here
// is decision logic the routes and tests share.

export const KITCHEN_MODES = ["kds", "paper"] as const;
export type KitchenMode = (typeof KITCHEN_MODES)[number];

export const DEFAULT_KITCHEN_MODE: KitchenMode = "kds";

/** Stored/unknown values collapse to the safe default: "kds". Only
 *  the exact string "paper" turns paper mode on. */
export function normalizeKitchenMode(value: unknown): KitchenMode {
  return value === "paper" ? "paper" : "kds";
}

export function validateKitchenModeInput(
  value: unknown,
): { mode: KitchenMode } | { error: string } {
  if (value === "kds" || value === "paper") return { mode: value };
  return {
    error: `kitchenMode must be one of: ${KITCHEN_MODES.join(", ")}`,
  };
}

/** In paper mode a serve is the one human hand-off that remains (the
 *  waiter carried the food out), so it may start from any state the
 *  ticket can be in after its automatic acknowledgement. In kds mode
 *  this helper is never consulted — TICKET_TRANSITIONS rules alone. */
export const PAPER_SERVE_FROM: readonly string[] = [
  "acknowledged",
  "preparing",
  "ready",
];

export function paperServeAllowedFrom(status: string): boolean {
  return PAPER_SERVE_FROM.includes(status);
}

/** Should switching the setting sweep the tenant's outstanding "new"
 *  tickets into auto-acknowledged? Only a real kds -> paper change:
 *  re-saving "paper" over "paper" must not pretend a new sweep, and
 *  switching back to "kds" never un-acknowledges anything. */
export function isPaperModeSweep(from: unknown, to: unknown): boolean {
  return normalizeKitchenMode(from) !== "paper" && normalizeKitchenMode(to) === "paper";
}
