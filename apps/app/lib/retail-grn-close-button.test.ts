// Dec 2, 2026 — owner complaint (live screenshot of
// /retail/stock/purchase-counter): "ye screen close krny k otion
// ni h yrrr arrow py click krny pr stock page pr pohnch jta" —
// the purchase/GRN entry screens had no Close option, and the
// purchase counter's navy ← hard link dumped him on the Stock
// page. Every GRN entry screen now carries one clear Close (✕)
// returning to the Goods Received Note list (/retail/purchases);
// the PageHeader ← stays the sidebar toggle (owner rule Nov 9).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const purchaseCounter = read(
  "../app/retail/stock/purchase-counter/PurchaseCounterApp.tsx",
);
const receive = read("../app/retail/stock/receive/ReceiveApp.tsx");
const grnDetail = read("../app/retail/stock/grn-detail/GrnDetailApp.tsx");

const CLOSE_LABEL = 'label="Close — back to Goods Received Notes"';
const CLOSE_PUSH = 'router.push("/retail/purchases")';

test("purchase counter: Close (✕) to the GRN list, no ← hard link to Stock", () => {
  assert.ok(
    purchaseCounter.includes("DialogCloseButton") &&
      purchaseCounter.includes(CLOSE_PUSH) &&
      purchaseCounter.includes(CLOSE_LABEL),
    "the purchase counter entry strip must carry the Close (✕) to /retail/purchases",
  );
  assert.ok(
    !purchaseCounter.includes('aria-label="Back to Stock"') &&
      !purchaseCounter.includes('href="/retail/stock"'),
    "the navy ← hard link to /retail/stock must be gone from the purchase counter",
  );
  assert.ok(
    purchaseCounter.includes(
      '<Link href="/retail/purchases" className={btnCls}>\n              Back to Goods Received Notes',
    ),
    "the done screen's exit must land on the Goods Received Note list",
  );
});

test("receive wizard: Close (✕) returns to the screen it was opened from (owner Dec 24, 2026)", () => {
  // Owner Dec 24, 2026 supersedes the Dec 2 fixed-link rule for
  // the Add Purchase popup: "jahan se popup open kiya wahi
  // screen aani chahiye cross par" — the popup is opened from
  // Stock, the GRN list and the Purchase Counter, so the ✕ goes
  // back through history and only falls back to the GRN list on
  // a direct land. (Purchase Counter + GRN Detail keep the
  // fixed GRN-list close above.)
  assert.ok(
    receive.includes("DialogCloseButton") &&
      receive.includes("onClose={closeToOrigin}") &&
      receive.includes('label="Close — back to the previous screen"'),
    "the wizard header Close (✕) must return to the previous screen",
  );
  assert.ok(
    receive.includes("router.back()") &&
      receive.includes('router.push("/retail/purchases")'),
    "closeToOrigin goes back in-app and falls back to the GRN list on a direct land",
  );
  assert.ok(
    !receive.includes('onClose={() => router.push("/retail/purchases")}'),
    "the old fixed-link close on the Add Purchase popup must be gone",
  );
  assert.ok(
    receive.includes(
      '<Link href="/retail/purchases" className="mr-2 text-xs text-muted transition hover:text-ink">Cancel and return to Goods Received Notes</Link>',
    ),
    "the wizard cancel link must return to the Goods Received Note list",
  );
  assert.ok(
    !receive.includes("Cancel and return to Stock"),
    "the old cancel-to-Stock wording must be gone",
  );
  // The held screen keeps "Back to Stock": the GRN Hold drafts
  // list lives on the Stock screen, so it is a functional
  // pointer, not an exit.
  assert.ok(
    receive.includes('<Link href="/retail/stock" className={btnCls}>Back to Stock</Link>'),
    "the held screen keeps its Back to Stock pointer to the GRN Hold list",
  );
});

test("grn detail: Close (✕) on every header state, to the GRN list", () => {
  assert.ok(
    grnDetail.includes("DialogCloseButton") &&
      grnDetail.includes(CLOSE_PUSH) &&
      grnDetail.includes(CLOSE_LABEL),
    "the GRN detail must define the Close (✕) to /retail/purchases",
  );
  assert.equal(
    grnDetail.split("actions={closeToGrnList}").length - 1,
    4,
    "all four GRN detail headers (no-GRN, error, loading, main) carry the Close",
  );
});
