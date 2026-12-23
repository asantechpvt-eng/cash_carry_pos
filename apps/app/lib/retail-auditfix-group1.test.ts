// Audit fix group 1 (Dec 15, 2026) — source pins for the four
// till bugs whose behaviour lives in components / DB stores that
// node --test cannot mount: DISC% digit-by-digit, duplicate bill
// guard, session-closed sale block, counter search speed. The
// pure maths behind DISC% and the session refusal are unit-tested
// in retail-checkout.test.ts / retail-day-close-easy.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const counterApp = read("../app/retail/counter/CounterApp.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const discPercentInput = read(
  "../app/retail/counter/LineDiscountPercentInput.tsx",
);
const saleStore = read("./retail-sale-store.ts");
const mixedStore = read("./retail-mixed-sale-store.ts");
const salesRoute = read("../app/api/retail/sales/route.ts");
const counterRoute = read("../app/api/retail/counter/route.ts");

test("DISC% is raw-text-while-focused in Classic and Cards", () => {
  // The component keeps the typed text while focused and only
  // resyncs to the live total on blur — "2" then "20" can never
  // snap back to the scheme percent and append into "50".
  assert.match(discPercentInput, /const \[text, setText\] = useState<string \| null>\(null\)/);
  assert.match(discPercentInput, /value=\{text \?\? liveText\}/);
  assert.match(discPercentInput, /onBlur=\{\(\) => setText\(null\)\}/);
  assert.match(classic, /<LineDiscountPercentInput/);
  assert.match(counterApp, /<LineDiscountPercentInput/);
  // No derived-value DISC% input remains in either view.
  assert.doesNotMatch(classic, /value=\{formatDiscountPercent\(/);
  assert.doesNotMatch(counterApp, /value=\{formatDiscountPercent\(/);
  // The handler converts typed TOTAL percent via the tested helper.
  assert.match(counterApp, /manualDiscountPercentFromTotal\(\{/);
});

test("duplicate bill: one stable key per bill + synchronous in-flight guard", () => {
  assert.match(counterApp, /const saleInFlightRef = useRef\(false\)/);
  assert.match(counterApp, /if \(saleInFlightRef\.current\) return "failed";/);
  assert.match(
    counterApp,
    /const clientRef = pendingClientRef\.current \?\? newRetailClientRef\(\);/,
  );
  // Cleared only when the bill lands or queues offline.
  assert.ok(
    (counterApp.match(/pendingClientRef\.current = null;/g) ?? []).length >= 2,
  );
});

test("duplicate bill: server serializes same-key submits and returns same bill", () => {
  assert.match(saleStore, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)/);
  // Lock runs BEFORE the client_ref lookup in the plain sale and
  // in both return-carrying orchestrators.
  for (const src of [saleStore, mixedStore]) {
    const lockAt = src.indexOf("lockRetailSaleClientRef(client");
    const lookupAt = src.indexOf(
      '"SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1"',
    );
    assert.ok(lockAt >= 0 && lookupAt > lockAt);
  }
  assert.equal(
    (mixedStore.match(/lockRetailSaleClientRef\(client/g) ?? []).length,
    2,
  );
  assert.match(saleStore, /duplicate: true/);
});

test("session gate: counter sale POST requires an open session", () => {
  // All three sale shapes from the counter route carry the gate.
  assert.equal(
    (salesRoute.match(/requireOpenSession: true/g) ?? []).length,
    3,
  );
  assert.equal(
    (mixedStore.match(/requireOpenSession: opts\?\.requireOpenSession/g) ?? [])
      .length,
    2,
  );
  // Gate sits after the idempotent replay (landed bill re-ask is
  // not new punching) and refuses 409 with the plain message.
  const replayAt = saleStore.indexOf("duplicate: true");
  const gateAt = saleStore.indexOf("counterSessionSaleRefusal(");
  assert.ok(replayAt >= 0 && gateAt > replayAt);
  assert.match(saleStore, /if \(refusal\) return \{ error: refusal, status: 409 \};/);
  // Current-shift bills only: back-dated entry keeps old rules.
  assert.match(saleStore, /if \(input\.saleDate >= shiftDate\)/);
});

test("counter search: exact-first bounded reads, no ORDER BY CASE sort", () => {
  assert.doesNotMatch(saleStore, /ORDER BY CASE WHEN barcode/);
  assert.match(saleStore, /barcode = \$1 OR sku = \$1/);
  assert.match(saleStore, /retailProductSearchPatterns\(opts\.q\)/);
  assert.match(saleStore, /AND id <> ALL\(\$\$\{restValues\.length\}\)/);
  // Branch-price overrides scoped to the search slice, merged
  // client-side instead of shipping the whole branch set.
  assert.match(counterRoute, /WHERE branch_id = \$1 AND product_id = ANY\(\$2\)/);
  // (speed Dec 18) The merge runs once inside the shared
  // fetchCounterSlice every slice path (search, Enter-add,
  // lookup, popups) funnels through.
  assert.ok(
    (counterApp.match(/mergeBranchPriceOverrides\(data\.branchPriceOverrides\)/g) ?? [])
      .length >= 1,
  );
  assert.ok(counterApp.includes("const fetchCounterSlice = useCallback("));
});
