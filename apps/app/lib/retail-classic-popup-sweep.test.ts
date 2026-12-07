// Popup sweep + rail polish pins (owner orders Nov 29
// ~05:16-05:37): the side cart stops hugging its edges (16px
// side padding, 34px pitch); every counter popup opens centred
// with small Candela-like fonts; Bill Search drops Profit in
// Bill and gains Candela-style arrow selection; Recent Bills
// (KKR pattern) joins the function bar on F9.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
// (185, Candela completion T2) The add-customer popup is ONE shared
// component now (Classic + Cards).
const addCustomerPopup = read("../app/retail/counter/AddCustomerPopup.tsx");
const billSearch = read("../app/retail/counter/BillSearchScreen.tsx");
const recentBills = read("../app/retail/counter/RecentBillsScreen.tsx");
const checkout = read("../app/retail/counter/CheckoutModal.tsx");
const returnModal = read("../app/retail/counter/ReturnModal.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

// The five function-bar panels share one container: it must be a
// centred modal (fixed + backdrop), never the old bottom-right
// corner card.
test("popup sweep: function-bar panels open centred, not corner-anchored", () => {
  const start = classic.indexOf("{openPanel && (");
  assert.ok(start > -1, "the openPanel block must exist");
  const block = classic.slice(start, start + 1600);
  assert.ok(
    block.includes("fixed inset-0 z-50 flex items-center justify-center bg-black/60"),
    "the panel container must be a centred fixed modal with backdrop",
  );
  assert.ok(
    block.includes('aria-modal="true"'),
    "the panel modal must declare aria-modal",
  );
  assert.ok(
    !classic.includes("absolute bottom-full right-0"),
    "the old bottom-right corner popover must be gone",
  );
  // Backdrop click closes; the card stops propagation.
  assert.ok(
    block.includes("onClick={() => setOpenPanel(null)}"),
    "backdrop click must close the panel",
  );
  assert.ok(
    block.includes("onClick={(e) => e.stopPropagation()}"),
    "clicks inside the card must not close it",
  );
});

// Small dense fields inside the panels: the shared inputCls /
// btnCls (48px/14px via the retail shell) must not be used
// inside the panel block; the local compact classes must be.
test("popup sweep: panels use local compact fields, not the 48px shell classes", () => {
  assert.ok(
    classic.includes("const panelFieldCls =") &&
      classic.includes("const panelPrimaryBtn ="),
    "the local compact panel classes must exist",
  );
  const start = classic.indexOf("{openPanel && (");
  const end = classic.indexOf('role="toolbar"', start);
  const block = classic.slice(start, end);
  assert.ok(
    !block.includes("className={inputCls}") && !block.includes("className={btnCls}"),
    "no shell-inflated inputCls/btnCls may remain inside the panels",
  );
  assert.ok(
    block.includes("panelFieldCls") && block.includes("panelPrimaryBtn"),
    "the panels must use the compact local classes",
  );
});

// Add customer: truly centred (items-center, was items-start)
// and compact fields. (Dec 2026, Asan Motion) The overlay also
// carries .am-overlay (entrance fade) at the end of its class
// list — centring is unchanged, the pin keeps guarding it.
test("popup sweep: add-customer modal is centred with compact fields", () => {
  assert.ok(
    addCustomerPopup.includes(
      'className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"',
    ),
    "the add-customer modal must centre vertically (items-center)",
  );
  assert.ok(
    !classic.includes("items-start justify-center overflow-y-auto") &&
      !addCustomerPopup.includes("items-start justify-center overflow-y-auto"),
    "no top-anchored modal may remain in Classic",
  );
  const start = addCustomerPopup.indexOf('aria-label="Add customer"');
  const block = addCustomerPopup.slice(start, start + 6000);
  assert.ok(
    !block.includes("className={inputCls}"),
    "add-customer fields must use the compact local class, not inputCls",
  );
});

// Bill Search: Profit in Bill is gone from the render (owner
// Nov 29 ~05:36 supersedes Nov 27); the API field stays in the
// type as the server-gated contract only.
test("bill search: Profit in Bill is not rendered (owner Nov 29)", () => {
  assert.ok(
    !billSearch.includes(">Profit in Bill<"),
    "the Profit in Bill label must not render in Bill Search",
  );
  assert.ok(
    !billSearch.includes("showProfit"),
    "the showProfit gate must be gone from Bill Search",
  );
  assert.ok(
    billSearch.includes("profit_paisa: number | null;"),
    "the API field stays in the detail type (server gate unchanged)",
  );
  assert.ok(
    !classic.includes("canViewMargin={canViewMargin}"),
    "Classic must not forward the margin gate to Bill Search any more",
  );
});

// Bill Search selection: arrows move the selection, the detail
// follows, the selected row carries the prominent highlight.
test("bill search: Candela-style arrow selection + prominent highlight", () => {
  assert.ok(
    billSearch.includes('e.key !== "ArrowDown" && e.key !== "ArrowUp"'),
    "ArrowUp/ArrowDown must drive the bill selection",
  );
  assert.ok(
    billSearch.includes("scrollIntoView({ block: \"nearest\" })"),
    "the selected bill must scroll into view while arrowing",
  );
  assert.ok(
    billSearch.includes("bg-emerald-500/20"),
    "the selected bill row must carry the prominent emerald highlight",
  );
  assert.ok(
    billSearch.includes("setSelectedIdx(0)"),
    "the first bill must auto-select after a search",
  );
});

// Recent Bills: today's bills from the existing summary API,
// latest first, existing surfaces for the actions, F9 in the
// function bar.
test("recent bills: today's list from the summary API + F9 entry", () => {
  assert.ok(
    recentBills.includes("/api/retail/sales?summary=1&from=${today}&to=${today}&limit=50"),
    "Recent Bills must read today's bills (latest 50) from the existing summary API",
  );
  assert.ok(
    recentBills.includes("new Date(b.created_at).getTime() - new Date(a.created_at).getTime()"),
    "Recent Bills must sort latest first",
  );
  for (const label of ['"Paid"', '"Unpaid"', '"Void"', '"Returned"']) {
    assert.ok(recentBills.includes(label), `status label ${label} must exist`);
  }
  assert.ok(
    recentBills.includes("fixed inset-0 z-50 flex items-center justify-center"),
    "Recent Bills must be a centred modal",
  );
  assert.ok(
    classic.includes("RecentBillsScreen") && classic.includes('e.key !== "F9"'),
    "Classic must render Recent Bills and toggle it on F9",
  );
  assert.ok(
    classic.includes("Recent Bills"),
    "the function bar must carry the Recent Bills button",
  );
  assert.ok(
    classic.includes("setVoidTarget(row)"),
    "Recent Bills Void must reuse the Return panel's void form",
  );
});

// The already-centred modals stay centred.
test("popup sweep: checkout + return modals stay centred", () => {
  assert.ok(
    checkout.includes("fixed inset-0") && checkout.includes("items-center justify-center"),
    "CheckoutModal must stay a centred modal",
  );
  assert.ok(
    returnModal.includes("fixed inset-0") && returnModal.includes("items-center justify-center"),
    "ReturnModal must stay a centred modal",
  );
  assert.ok(
    counterApp.includes("Till locked") && counterApp.includes("items-center justify-center"),
    "the idle-lock overlay stays centred",
  );
});
