// Retail Classic de-congest batch (Nov 22) — grid row, sidebar
// toggle, Add Customer footer, entry NAME/PRICE preview, bottom
// strip. Source-level pins for the five fixes that shipped with
// the rail de-congest on branch retail-classic-rail-decongest:
// the browser drive proves the rendered behaviour; these tests
// pin the code so a later edit cannot silently revert a fix.
// Run: node --test lib/retail-classic-decongest-batch.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
// (185, Candela completion T2) The add-customer popup is ONE shared
// component now (Classic + Cards) — its design invariants are
// pinned against AddCustomerPopup.tsx.
const addCustomerPopup = read("../app/retail/counter/AddCustomerPopup.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const appShell = read("../app/components/AppShell.tsx");
const ui = read("../app/components/ui.tsx");
const shellNav = read("./retail-shell-nav.ts");
const customersApp = read("../app/retail/customers/CustomersApp.tsx");

// --- Grid row (item 2): columns rebalanced from measured widths --
// (Dec 1, Candela completion T3) The columns are data now
// (GRID_COLUMNS + the Columns chooser): the widths pin against
// the array, and the template is an inline gridTemplateColumns
// built from the visible columns — with nothing hidden it is
// byte-identical to the old GRID_COLS class.
test("grid: Total 104px / Rate 92px, funded by Name min 92 / Unit 72 / Qty 56 (Margin columns removed Nov 27)", () => {
  for (const w of [
    'width: "28px"',
    'width: "minmax(92px,1fr)"',
    'width: "72px"',
    'width: "92px"',
    'width: "56px"',
    'width: "52px"',
    'width: "104px"',
    'width: "120px"',
  ]) {
    assert.ok(
      classic.includes(w),
      `GRID_COLUMNS must carry the rebalanced widths (Total 104, Rate 92 — first pass at 88 left the rate 1px short, drive G3; Margin 88 + Margin % 56 removed Nov 27, owner order; Unit 40 -> 72 Nov 30 T1 for the per-line unit picker; Code 88 -> 104 Dec 1 — a 13-digit barcode filled 88px edge-to-edge and read as glued to the name, owner live screenshot; Item ID 104 -> 120 + right-aligned Dec 2 ~22:43 — with Item ID on, Total's value ran into the left-aligned code, owner: "item id ka design to thk sy lgao"): missing ${w}`,
    );
  }
  assert.ok(
    classic.includes("gridTemplateColumns"),
    "the grid template is an inline gridTemplateColumns built from the visible columns (Dec 1 T3 column chooser)",
  );
  assert.ok(
    classic.includes("gridMinWidthFor(visibleColumns)") &&
      !classic.includes("const GRID_MIN_WIDTH = 840;"),
    "the grid floor is computed from the visible columns (Dec 3: the fixed 840px floor capped the rail at 346px on a 1280 laptop — the owner could not drag it wider; the true minimum for the default six columns is 512px)",
  );
});

test("grid: value cells never wrap (whitespace-nowrap on Total / U.Dist)", () => {
  // (Dec 1, Candela completion T3) U.Dist is a typeable input
  // now (UnitDiscountInput) — its old nowrap readout span is
  // gone; the Total value cell keeps its nowrap span.
  // (Dec 3) The Total cell's colour switches red on a return
  // line — the nowrap shape stays.
  assert.ok(
    classic.includes(
      "tnum whitespace-nowrap text-right text-sm font-bold",
    ) && classic.includes('isReturn ? "text-red-300" : "text-ink"'),
    "missing nowrap Total cell",
  );
  assert.ok(
    classic.includes("<UnitDiscountInput"),
    "U.Dist must be the typeable UnitDiscountInput (Dec 1 T3)",
  );
  assert.ok(
    !classic.includes(
      'className="tnum whitespace-nowrap text-right text-xs text-muted"',
    ),
    "the old U.Dist readout span must be gone (Dec 1 T3)",
  );
});

test("grid: compact desktop-app rows (Nov 30 — py-0, h-[22px] inputs, no Stock sub-line)", () => {
  // Supersedes the Nov 22 py-1.5 breathing room: the owner wants
  // 15-20 single-line rows on one screen like the desktop app.
  // (Staging drive Nov 30 measured 14 fully-visible rows at
  // py-px/h-6 — py-0 + h-[22px] takes the row to 23px.)
  assert.ok(
    classic.includes("border-b border-line px-2 py-0"),
    "bill rows must use py-0 (compact single-line rows)",
  );
  assert.ok(
    !classic.includes("Stock {formatBillQty(product.stock_qty)}"),
    "no Stock sub-line under the product name in bill rows",
  );
  assert.ok(
    classic.includes("block truncate text-sm font-semibold leading-[18px]"),
    "product name is single-line (truncate), never two lines",
  );
  assert.equal(
    classic.split("tnum h-[22px] w-full").length - 1,
    5,
    "Price / Qty / Disc / U.Dist / Disc % inputs run h-[22px] inside the compact rows (U.Dist became an input Dec 1, T3; the Disc amount input joined Dec 2, Candela grid columns)",
  );
});

// --- Sidebar toggle (item 3): the arrow opens once, then closes --
// The toggle belongs to the COUNTER's back arrow only (owner
// rules 9 + 22 Nov 2026). PageHeader back NAVIGATES to the parent
// page instead (owner order, 8 Dec 2026) and must NOT call the
// toggle — see sidebar-scroll.test.ts for the navigation pin.
test("sidebar: counter back arrow is a toggle event, not a one-way open", () => {
  assert.equal(
    shellNav.includes('RETAIL_TOGGLE_SIDEBAR_EVENT = "asan:retail-toggle-sidebar"'),
    true,
    "toggle event name must be pinned",
  );
  assert.ok(
    shellNav.includes("export function toggleRetailSidebar(): void"),
    "toggleRetailSidebar helper must exist",
  );
  assert.ok(!shellNav.includes("showRetailSidebar"), "one-way show helper must be gone");
  assert.ok(!shellNav.includes("asan:retail-show-sidebar"), "one-way show event must be gone");
  assert.ok(
    counterApp.includes("toggleRetailSidebar"),
    "CounterApp must call toggleRetailSidebar",
  );
  assert.ok(!counterApp.includes("showRetailSidebar"), "CounterApp must not call the old one-way helper");
  assert.ok(
    !ui.includes("toggleRetailSidebar"),
    "ui.tsx (PageHeader) must not call toggleRetailSidebar — its back navigates",
  );
  assert.ok(
    counterApp.includes("onOpenSidebar={toggleRetailSidebar}"),
    "CounterApp must pass the toggle into ClassicCounterView",
  );
});

test("sidebar: AppShell flips the override only on sidebar-less retail pages, and the header toggle hides an override-shown sidebar", () => {
  assert.ok(
    appShell.includes("RETAIL_TOGGLE_SIDEBAR_EVENT"),
    "AppShell must listen for the toggle event",
  );
  assert.ok(
    appShell.includes("setRetailSidebarShown((shown) => !shown)"),
    "AppShell must flip the override on the toggle event",
  );
  assert.ok(
    appShell.includes("const onSidebarToggle = () => {"),
    "AppShell must route the header toggle through onSidebarToggle",
  );
  assert.ok(
    appShell.includes("setRetailSidebarShown(false);"),
    "onSidebarToggle must clear the override to hide the sidebar",
  );
  assert.ok(
    appShell.includes('document.documentElement.dataset.sidebar !== "collapsed"'),
    "onSidebarToggle must only hide an EXPANDED override-shown sidebar (a collapsed rail still expands)",
  );
  assert.ok(
    appShell.includes("onClick={onSidebarToggle}"),
    "the header toggle button must use onSidebarToggle, not the raw collapse toggle",
  );
});

// --- Add Customer footer (item 4): buttons row + hint line -------
test("add-customer footer: buttons on their own row, hint as its own full-width line below", () => {
  const footer = addCustomerPopup.slice(addCustomerPopup.indexOf("Footer (owner report Nov 22)"));
  assert.ok(footer.length > 500, "footer comment block must exist");
  assert.ok(
    footer.includes('className="mt-3 flex flex-col gap-2"'),
    "footer must stack: buttons row, then hint line (popup sweep Nov 29: mt-5 -> mt-3, denser popup)",
  );
  assert.ok(
    footer.includes('className="flex items-center gap-2"'),
    "buttons must sit in their own row",
  );
  assert.ok(
    footer.includes('className={`${panelPrimaryBtn} shrink-0 whitespace-nowrap`'),
    "Add customer must be nowrap + shrink-0 so its label can never wrap (popup sweep Nov 29: compact local class instead of the shell's 48px btn-primary)",
  );
  assert.ok(
    footer.includes('className={`${panelGhostBtn} shrink-0 whitespace-nowrap`'),
    "Cancel must be nowrap + shrink-0 like Add, on the matching compact ghost class so both buttons share one height (popup sweep Nov 29)",
  );
  assert.ok(
    footer.includes('<p className="text-xs leading-relaxed text-muted">'),
    "the hint must be its own full-width line below the buttons, not a span squeezed beside them",
  );
  assert.ok(
    customersApp.includes('className={`${btnCls} shrink-0 whitespace-nowrap`'),
    "Customers page form must carry the same footer fix",
  );
});

// --- Candela entry flow (Dec 2 order, supersedes Nov 28) -----------
test("entry candela-flow: one merged field; Enter selects; Qty/Price commit the add", () => {
  assert.ok(
    classic.includes("const pickEntry = (") &&
      classic.includes("const addPick = () => {"),
    "select (pickEntry) and add (addPick) must be the two shared paths of the Dec 2 flow",
  );
  assert.ok(
    classic.includes("onEntrySubmit(pick.code, pickQty, pricePaisa)"),
    "the add commits the selected item at the typed qty (Wholesale typed price as the override; Retail null = default price)",
  );
  assert.ok(
    classic.includes('if (rateMode === "wholesale" && entryPriceText !== null) {') &&
      classic.includes("readOnly={!priceEditable}"),
    "the Price field is ON only in Wholesale (owner order); in Retail it is a read-only readout and the default price applies",
  );
  assert.ok(
    classic.includes('placeholder="Scan barcode or search by name"') &&
      !classic.includes('placeholder="Scan or type barcode"') &&
      !classic.includes('placeholder="Name or code"'),
    "barcode + search-name are ONE field (Dec 2 order)",
  );
  assert.ok(
    classic.includes("{entryPick") &&
      classic.includes("entryPick.product.name"),
    "the readout must render the SELECTED item's name",
  );
  assert.ok(
    classic.includes("pickEntry(p, null, entryCodeFor(p));"),
    "a dropdown pick SELECTS the item and moves to Qty (Dec 2 flow)",
  );
  assert.ok(
    !classic.includes("const tryAdd = (") &&
      !classic.includes("boundLine") &&
      !classic.includes("const resolveProduct = (") &&
      !classic.includes("addResolved"),
    "the Nov 28 enter-adds/bound-line machinery and the old resolve-then-add path must be gone",
  );
});

// --- Bottom strip (item 6): comments get real minimum widths -----
test("bottom strip: comment inputs get real minimum widths (Comments 190px, Additional 330px)", () => {
  assert.ok(
    !classic.includes('className="flex min-w-[190px] flex-1 items-center gap-1.5"'),
    "Comments label must floor at 190px (input ~120px, placeholder needs 111px)",
  );
  assert.ok(
    !classic.includes('className="flex min-w-[330px] flex-1 items-center gap-1.5"'),
    "Additional Comments label must floor at 330px (input ~191px; placeholder 156px text + 26px chrome = 182px — first pass at 310px left the input 181px, 1px short, drive K3/K8)",
  );
  assert.ok(
    classic.includes('className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1 text-xs"'),
    "the strip keeps its one flex-wrap row structure (wrap, not a rebuild — round 4: py-0.5 + gap-y-0.5 fund the rail fit; Nov 29: 5px radius + gap-x-5 breathing room; Nov 29 ~01:30 owner complaint: panel border/bg/shadow restored — defined box, still 5px; rail polish Nov 29 ~05:16: py-0 + gap-y-0.5 fund the 34px rail pitch; Nov 30 ~23:12 owner: desktop panel chrome back — line2 border + panel bg + subtle shadow, py-1 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
});
