// Source pins for the Dec 10 full-sweep purchase-return +
// voucher gaps (228). DB behaviour is proven by the staging
// drive; these pins stop the wiring being silently dropped.
// Run: node --test lib/retail-full-sweep-228.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("GRN post stamps location branch + journals Dr Inventory/Cr Payable", () => {
  const store = read("./retail-stock-store.ts");
  assert.match(store, /branch_id = COALESCE\(branch_id, \$3\)/);
  assert.match(store, /journalGrnPost/);
  const money = read("./retail-money-movement-store.ts");
  assert.match(money, /Purchase — \$\{args\.grnNo\}/);
  assert.match(money, /debitCode: ACCOUNT_CODES\.inventory,\s+creditCode: ACCOUNT_CODES\.supplierPayable/);
});

test("purchase return send journals + cancel reversal restores stock", () => {
  const store = read("./retail-returns-store.ts");
  assert.match(store, /journalPurchaseReturn\(/);
  assert.match(store, /export async function cancelPurchaseReturn/);
  assert.match(store, /delta: num\(line\.qty\)/);
  assert.match(store, /status = 'cancelled'/);
  assert.match(store, /retail\.purchase_return\.cancel/);
  // Return payable same branch as its GRN.
  assert.match(store, /scope\.branchId !== grnBranchId/);
});

test("day close + ACC day close carry Purchase Return entry by name", () => {
  for (const route of [
    "../app/api/retail/day-close/route.ts",
    "../app/api/retail/day-close/owner/route.ts",
  ]) {
    const s = read(route);
    assert.match(s, /'purchase_return', 'Purchase Return'/);
    assert.match(s, /purchase_returns_paisa/);
  }
});

test("voucher reverse branch lock + cash-to-bank movement + NULL branch All-only", () => {
  const store = read("./retail-accounts-store.ts");
  assert.match(store, /entryBranch !== lock\.boundBranchId/);
  assert.match(store, /kind, amount_paisa,[\s\S]*?'bank_deposit'/);
  assert.ok(!store.includes("e.branch_id IS NULL"));
  const route = read("../app/api/retail/accounts/transactions/route.ts");
  assert.match(route, /parsed\.branchId \?\? gate\.lock\.mainBranchId/);
  const ui = read("../app/retail/accounts/AccountsApp.tsx");
  // Owner Dec 12, 2026 (Roman Urdu sweep): the hint was "Debit = paisa gaya" —
  // now plain English.
  assert.match(ui, /Debit = money out/);
  assert.match(ui, /branchId: branchId \|\| undefined/);
  assert.match(ui, /bankId: bankId \|\| undefined/);
});

test("nested carton/pack barcode resolves fresh at counter + label unit price", () => {
  const store = read("./retail-sale-store.ts");
  assert.match(store, /SELECT product_id FROM product_units WHERE barcode = \$\{p\}/);
  assert.match(store, /SELECT product_id FROM product_units WHERE barcode ILIKE \$\{prefixParam\}/);
  const labels = read("../app/retail/stock/labels/LabelsApp.tsx");
  assert.match(labels, /labelPricePaisa\(product, code\)/);
  assert.match(labels, /unit\.retail_price_paisa/);
});
