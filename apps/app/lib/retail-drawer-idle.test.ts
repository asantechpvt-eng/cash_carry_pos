// Tests for lib/retail-drawer.ts + lib/retail-idle-lock.ts (165, Phase 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DRAWER_KICK_BYTES, shouldKickDrawer } from "./retail-drawer.ts";
import { idleLockDue } from "./retail-idle-lock.ts";

test("drawer kick bytes are the ESC/POS pulse command", () => {
  assert.deepEqual([...DRAWER_KICK_BYTES], [0x1b, 0x70, 0x00, 0x19, 0xfa]);
});

test("kick only on a completed online cash sale with drawer on and a printer", () => {
  const base = {
    saleMethod: "cash",
    saleCompletedOnline: true,
    drawerEnabled: true,
    printerName: "Receipt Printer",
  };
  assert.equal(shouldKickDrawer(base), true);
  assert.equal(shouldKickDrawer({ ...base, saleMethod: "card" }), false);
  assert.equal(shouldKickDrawer({ ...base, saleMethod: "jazzcash" }), false);
  assert.equal(shouldKickDrawer({ ...base, saleMethod: "credit" }), false);
  assert.equal(shouldKickDrawer({ ...base, saleCompletedOnline: false }), false);
  assert.equal(shouldKickDrawer({ ...base, drawerEnabled: false }), false);
  assert.equal(shouldKickDrawer({ ...base, printerName: null }), false);
  assert.equal(shouldKickDrawer({ ...base, printerName: "   " }), false);
  assert.equal(shouldKickDrawer({ ...base, saleMethod: null }), false);
});

test("idle lock: off at 0, due after the configured minutes, not before", () => {
  const now = 1_000_000_000;
  assert.equal(idleLockDue(now - 10 * 60_000, 0, now), false);
  assert.equal(idleLockDue(now - 29 * 60_000, 30, now), false);
  assert.equal(idleLockDue(now - 30 * 60_000, 30, now), true);
  assert.equal(idleLockDue(now - 31 * 60_000, 30, now), true);
  assert.equal(idleLockDue(now - 60_000, -5, now), false);
});
