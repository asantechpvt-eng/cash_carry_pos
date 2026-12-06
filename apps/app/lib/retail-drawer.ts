// Cash drawer kick — pure logic (165, Phase 2). Client-safe
// (no server imports).
//
// The kick is an ESC/POS pulse command sent as a raw print to the
// cashier (invoice) printer through QZ Tray: ESC p m t1 t2 opens the
// drawer attached to the printer. The command itself is pure bytes;
// the QZ call lives in lib/qz-client.ts (kickCashDrawer) and never
// throws — no drawer, no QZ, no printer name all degrade to a
// silent no-op, because hardware absence is normal and a sale must
// never fail over it.

/** ESC/POS drawer-kick bytes: ESC p 0 25 250 (pin 0, 25ms on, 250ms off). */
export const DRAWER_KICK_BYTES: readonly number[] = [0x1b, 0x70, 0x00, 0x19, 0xfa];

/**
 * Should this sale kick the drawer? Only a completed ONLINE cash
 * sale, only when the owner switched the drawer on, only when the
 * shop has a cashier printer name configured. Every other case —
 * card, JazzCash, credit, offline queue, drawer off, no printer —
 * is a plain no.
 */
export function shouldKickDrawer(opts: {
  saleMethod: string | null | undefined;
  saleCompletedOnline: boolean;
  drawerEnabled: boolean;
  printerName: string | null | undefined;
}): boolean {
  if (!opts.saleCompletedOnline) return false;
  if (opts.saleMethod !== "cash") return false;
  if (!opts.drawerEnabled) return false;
  if (!opts.printerName || opts.printerName.trim() === "") return false;
  return true;
}
