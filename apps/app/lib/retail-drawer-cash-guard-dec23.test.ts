// Drawer cash-out guard (owner Dec 23, 2026): Counter 2's
// My Today showed Cash In Rs 4,135 with Rs 35,000 of cash
// salary expenses recorded on top — "Cash you should have"
// read −Rs 31,365, money the drawer never held. Every
// cash-out (expense, supplier payment, Head Office / owner
// cash out, cash refund) must be refused when it exceeds
// the cash in that counter's drawer, with the plain-English
// popup "Your drawer does not have this much cash."
// Run: node --test --import ./test-loader.mjs lib/retail-drawer-cash-guard-dec23.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawerCashOutDecision } from "./retail-drawer-guard-store.ts";

test("screenshot figures: Rs 15,000 salary expense on Rs 4,135 drawer is refused", () => {
  assert.equal(
    drawerCashOutDecision({ amountPaisa: 1_500_000, expectedPaisa: 413_500 }),
    "Your drawer does not have this much cash. Cash in drawer: Rs 4,135.",
  );
});

test("screenshot figures: Rs 20,000 salary expense is refused too", () => {
  assert.equal(
    drawerCashOutDecision({ amountPaisa: 2_000_000, expectedPaisa: 413_500 }),
    "Your drawer does not have this much cash. Cash in drawer: Rs 4,135.",
  );
});

test("an amount that fits the drawer passes, exact fit passes", () => {
  assert.equal(
    drawerCashOutDecision({ amountPaisa: 400_000, expectedPaisa: 413_500 }),
    null,
  );
  assert.equal(
    drawerCashOutDecision({ amountPaisa: 413_500, expectedPaisa: 413_500 }),
    null,
  );
  assert.equal(
    drawerCashOutDecision({ amountPaisa: 413_501, expectedPaisa: 413_500 }),
    "Your drawer does not have this much cash. Cash in drawer: Rs 4,135.",
  );
});

test("negative drawer refuses everything and reads Rs 0", () => {
  assert.equal(
    drawerCashOutDecision({ amountPaisa: 100, expectedPaisa: -3_136_500 }),
    "Your drawer does not have this much cash. Cash in drawer: Rs 0.",
  );
});

test("edit: the old amount already inside the figure is added back", () => {
  // Drawer expected Rs 4,135 already subtracts the old
  // Rs 15,000 expense; raising it to Rs 19,135 fits exactly,
  // Rs 19,136 does not.
  assert.equal(
    drawerCashOutDecision({
      amountPaisa: 1_913_500,
      expectedPaisa: 413_500,
      alreadyCountedPaisa: 1_500_000,
    }),
    null,
  );
  assert.equal(
    drawerCashOutDecision({
      amountPaisa: 1_913_501,
      expectedPaisa: 413_500,
      alreadyCountedPaisa: 1_500_000,
    }),
    "Your drawer does not have this much cash. Cash in drawer: Rs 19,135.",
  );
});

test("every cash-out entry point carries the server guard", () => {
  const expense = readFileSync("lib/retail-expenses-store.ts", "utf8");
  assert.match(expense, /drawerCashOutError\(client, \{\s*businessDate: input\.expenseDate/);
  const supplier = readFileSync(
    "app/api/retail/ledgers/suppliers/[supplierId]/payments/route.ts",
    "utf8",
  );
  assert.match(supplier, /drawerCashOutError/);
  const returns = readFileSync("lib/retail-sale-return-store.ts", "utf8");
  assert.equal(returns.split("drawerCashOutError").length - 1, 3); // import + sale return + manual return
  const movements = readFileSync(
    "app/api/retail/cash/movements/route.ts",
    "utf8",
  );
  assert.match(movements, /Your drawer does not have this much cash/);
  const edit = readFileSync("app/api/retail/expenses/[id]/route.ts", "utf8");
  assert.match(edit, /drawerCashOutError/);
});
