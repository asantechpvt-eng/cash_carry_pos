// Tests for the branch-transfer report helpers (Dec 8, 2026,
// owner order: Branch 1 → Branch 2 transfer record with a report
// in Reports AND in Stock, category-wise). Pure functions only —
// the SQL lives in fetchTransferReport and is proven by the
// staging drive, not here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeTransferRows,
  transferActorSideAllowed,
  transferCategoryLabel,
  transferLocationLabel,
} from "./retail-transfer.ts";

test("transfer category label: NULL / blank = No category, otherwise the category text", () => {
  assert.equal(transferCategoryLabel(null), "No category");
  assert.equal(transferCategoryLabel(""), "No category");
  assert.equal(transferCategoryLabel("   "), "No category");
  assert.equal(transferCategoryLabel("Tea"), "Tea");
  assert.equal(transferCategoryLabel("  Tea  "), "Tea");
});

test("transfer location label: the NULL Main Store is Branch 1's, a real location keeps its name", () => {
  assert.equal(
    transferLocationLabel(null, "Main Store", "Branch 1"),
    "Main Store — Branch 1",
  );
  assert.equal(
    transferLocationLabel("some-uuid", "Main Store — Branch 2", "Branch 2"),
    "Main Store — Branch 2",
  );
  assert.equal(
    transferLocationLabel("some-uuid", "Godown", "Branch 2"),
    "Godown",
  );
});

test("summarize transfer rows: distinct transfers, total qty, total value", () => {
  assert.deepEqual(
    summarizeTransferRows([
      { transfer_id: "t1", qty: 10, value_paisa: 450000 },
      { transfer_id: "t1", qty: 5, value_paisa: 100000 },
      { transfer_id: "t2", qty: 2, value_paisa: 0 },
    ]),
    { transfers: 2, qty: 17, value_paisa: 550000 },
  );
  assert.deepEqual(summarizeTransferRows([]), { transfers: 0, qty: 0, value_paisa: 0 });
});

test("branch lock sides: send from own branch only, receive into own only, cancel either side", () => {
  const B1 = "branch-1";
  const B2 = "branch-2";
  // Branch 2 staff, transfer Branch 1 -> Branch 2.
  assert.equal(transferActorSideAllowed("from", B1, B2, B2), false);
  assert.equal(transferActorSideAllowed("to", B1, B2, B2), true);
  assert.equal(transferActorSideAllowed("touch", B1, B2, B2), true);
  // Branch 1 staff, same transfer.
  assert.equal(transferActorSideAllowed("from", B1, B2, B1), true);
  assert.equal(transferActorSideAllowed("to", B1, B2, B1), false);
  // Same-branch transfer: own staff may do every side.
  assert.equal(transferActorSideAllowed("from", B1, B1, B1), true);
  assert.equal(transferActorSideAllowed("to", B1, B1, B1), true);
  assert.equal(transferActorSideAllowed("touch", B2, B2, B1), false);
});
