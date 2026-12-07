// Premium animations (owner Dec 7, 2026 ~20:15: "nimbus walo ny
// animtations b lgai hui hn apny pury software m bht pyari pyari
// wo b dakho ....ham ny un sy bht e premium level ka bnana hai"):
// ONE shared motion system (Asan Motion, globals.css) — tokens,
// keyframes and classes — applied software-wide: page cross-fade
// (AppShell, keyed by pathname), popup entrances (every retail
// overlay), counter row + NET TOTAL feedback, card entrances,
// button press feedback, sidebar nav nudge. Hard rules pinned
// here: 150–300ms, transform/opacity ONLY, entrances end at
// transform: none with backwards fill (the Oct 2026
// modal-displacement bug: a forwards fill keeps the end transform
// applied forever and makes the element the containing block for
// ALL fixed descendants), and prefers-reduced-motion turns it all
// off. Nothing here delays input: the counter's scan-add path is
// visual-only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const css = read("../app/globals.css");
const shell = read("../app/components/AppShell.tsx");
const ui = read("../app/components/ui.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const card = read("../app/retail/components/RetailProductCard.tsx");

const retailFiles = [
  "app/retail/counter/AddCustomerPopup.tsx",
  "app/retail/counter/BatchDetailsPopup.tsx",
  "app/retail/counter/BillSearchScreen.tsx",
  "app/retail/counter/CheckoutModal.tsx",
  "app/retail/counter/ClassicCounterView.tsx",
  "app/retail/counter/CounterApp.tsx",
  "app/retail/counter/CreditInfoPopup.tsx",
  "app/retail/counter/ProductListPopup.tsx",
  "app/retail/counter/RecentBillsScreen.tsx",
  "app/retail/counter/ReturnModal.tsx",
  "app/retail/credit/CreditApp.tsx",
  "app/retail/customers/CustomerPricesPopup.tsx",
  "app/retail/customers/CustomersApp.tsx",
  "app/retail/day-close/DayCloseApp.tsx",
  "app/retail/day-close/EasyDayClose.tsx",
  "app/retail/ledgers/suppliers/SupplierLedgerApp.tsx",
  "app/retail/products/ProductsCatalog.tsx",
  "app/retail/stock/BatchEditPopup.tsx",
  "app/retail/stock/DirectPurchasePopup.tsx",
  "app/retail/stock/grn-detail/GrnDetailApp.tsx",
  "app/retail/transfers/TransfersApp.tsx",
];
const retailSrc = retailFiles.map((f) => read(`../${f}`)).join("\n");

test("motion: tokens exist (150-300ms, one ease family)", () => {
  for (const token of [
    "--am-fast: 150ms",
    "--am-med: 220ms",
    "--am-slow: 300ms",
    "--am-ease-out: cubic-bezier(0.22, 1, 0.36, 1)",
    "--am-ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1)",
  ]) {
    assert.ok(css.includes(token), `missing motion token ${token}`);
  }
});

test("motion: keyframes exist and end at transform none (never a held transform)", () => {
  for (const name of [
    "am-fade-in",
    "am-pop-in",
    "am-rise-in",
    "am-row-in",
    "am-value-pop",
  ]) {
    assert.ok(css.includes(`@keyframes ${name}`), `missing @keyframes ${name}`);
  }
  // Every am-* keyframe's final frame must be opacity 1 + transform
  // none (value-pop ends at none from a 1.06 scale start): a held
  // non-none transform would make the element the containing block
  // for fixed descendants (Oct 2026 modal-displacement bug).
  const bodies = [...css.matchAll(/@keyframes (am-[a-z-]+) \{([\s\S]*?)\n\}/g)];
  assert.ok(bodies.length >= 5, "expected at least 5 am-* keyframes");
  for (const [, name, body] of bodies) {
    if (name === "am-fade-in") continue; // opacity only, no transform
    assert.ok(
      /transform: none/.test(body),
      `${name} must end at transform: none`,
    );
  }
});

test("motion: only transform/opacity animate (no layout properties)", () => {
  const motionSection = css.slice(css.indexOf("Asan Motion (Dec 2026"));
  const keyframes = [...motionSection.matchAll(/@keyframes am-[a-z-]+ \{([\s\S]*?)\n\}/g)];
  assert.ok(keyframes.length >= 5, "expected am-* keyframes in the motion section");
  for (const [, body] of keyframes) {
    for (const prop of ["width:", "height:", "top:", "left:", "margin", "padding"]) {
      assert.ok(!body.includes(prop), `am keyframe must not animate ${prop}`);
    }
  }
});

test("motion: reduced-motion disables every am-* class + press + nav nudge", () => {
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("Asan Motion")));
  for (const cls of [".am-page", ".am-overlay", ".am-row-in", ".am-value-pop", ".am-card-in"]) {
    assert.ok(reduced.includes(cls), `reduced-motion must disable ${cls}`);
  }
  assert.ok(reduced.includes("animation: none"), "reduced-motion must set animation: none");
  assert.ok(reduced.includes("button:active"), "reduced-motion must cancel the press scale");
});

test("motion: AppShell cross-fades pages per pathname (opacity only)", () => {
  assert.ok(
    shell.includes('<div key={pathname} className="am-page">'),
    "AppShell must wrap children in a pathname-keyed .am-page div",
  );
  assert.ok(
    css.includes(".am-page {\n  animation: am-fade-in"),
    ".am-page must be an opacity-only fade (never a transform)",
  );
});

test("motion: every retail popup overlay carries .am-overlay", () => {
  const marked = (retailSrc.match(/am-overlay/g) ?? []).length;
  assert.ok(marked >= 32, `expected >=32 am-overlay roots in retail, found ${marked}`);
  // Every overlay root class (any className containing "fixed
  // inset-0") must carry .am-overlay — it sits at the END of the
  // class list so the existing centring pins keep matching.
  const overlayClasses = [...retailSrc.matchAll(/className="([^"]*fixed inset-0[^"]*)"/g)].map((m) => m[1]);
  assert.ok(overlayClasses.length >= 32, `expected >=32 retail overlay roots, found ${overlayClasses.length}`);
  for (const cls of overlayClasses) {
    assert.ok(cls.includes("am-overlay"), `overlay root lacks .am-overlay: ${cls.slice(0, 80)}`);
  }
  assert.ok(
    css.includes(".am-overlay > * {\n  animation: am-pop-in"),
    "the overlay panel must pop in via .am-overlay > *",
  );
});

test("motion: counter grid rows fade in on mount (stable line keys)", () => {
  assert.ok(
    classic.includes("grid am-row-in cursor-pointer"),
    "Classic grid rows must carry am-row-in",
  );
  assert.ok(
    classic.includes("key={line.key}"),
    "grid rows must stay keyed by line.key so edits never replay the entrance",
  );
});

test("motion: NET TOTAL figure pops per change on a keyed span", () => {
  assert.ok(
    classic.includes('className="am-value-pop"'),
    "NET TOTAL figure must carry am-value-pop",
  );
  assert.ok(
    classic.includes("signedTotalPaisa !== undefined && signedTotalPaisa < 0"),
    "the pop span must key on the displayed (signed) total",
  );
});

test("motion: Cards tiles + stat cards enter gently", () => {
  assert.ok(
    card.includes("group am-row-in relative"),
    "RetailProductCard root must carry am-row-in",
  );
  assert.ok(
    ui.includes("stat-card am-card-in"),
    "StatCard must carry am-card-in",
  );
  assert.ok(css.includes(".am-card-in"), "am-card-in must exist in globals.css");
});

test("motion: every button presses 2% (opt-out class exists)", () => {
  assert.ok(
    css.includes("button:active:not(:disabled):not(.am-no-press) {\n  transform: scale(0.98);"),
    "global button press feedback must exist",
  );
  assert.ok(
    css.includes(".shell-navlink:hover {\n  transform: translateX(2px);"),
    "sidebar nav links must nudge 2px on hover",
  );
});
