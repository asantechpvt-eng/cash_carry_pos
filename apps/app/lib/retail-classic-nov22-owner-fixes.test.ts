// Owner-reported fixes, Nov 22 2026 — batch (b) train.
// Fix 4: toolbar removed in Classic, controls folded into the
// Classic header (Branch select display fix included).
// Fix 5: View button per held-bill row (read-only preview).
// Fix 6: held-bill notice banner dismissible (× + 8s auto-dismiss,
// resume/discard clear it at once, never reappears).
// Fix 7: entry row rebalanced (Qty compact, Item ID widest, Name
// sized to the resolved name).
// Fix 8 (Net Total 28px) is pinned in retail-candela-c1-counter.test.ts;
// fixes 1–3 (banner shop name, branch display root cause, checkout
// fit) are pinned there and in retail-checkout.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

// --- Fix 4: toolbar gone in Classic, controls in the header --------
test("nov22 fix4: Classic header carries the toolbar controls (CounterApp passes them in)", () => {
  for (const prop of [
    "branches={branches}",
    "onBranchIdChange={(id) => { if (canSwitchBranch) setBranchId(id); }}",
    "canSwitchBranch={canSwitchBranch}",
    "onOpenSidebar={toggleRetailSidebar}",
    "view={view}",
    "onViewChange={changeView}",
  ]) {
    assert.ok(
      counterApp.includes(prop),
      `CounterApp must pass ${prop} into ClassicCounterView`,
    );
  }
  assert.ok(
    classic.includes("branches: BranchRow[];"),
    "the view must take the branches CounterApp already fetched (no new fetch)",
  );
  assert.ok(
    classic.includes('aria-label="Branch"'),
    "the Classic header strip must carry the Branch select near Invoice #",
  );
  assert.ok(
    classic.includes("onChange={(e) => { if (canSwitchBranch) onBranchIdChange(e.target.value); }}"),
    "the header Branch select must change the counter's branch",
  );
  assert.ok(
    classic.includes('style={{ width: 104, height: 24, minHeight: 24, fontSize: 12, padding: "0 8px" }}'),
    "the header Branch select must be compact (26px) with inline padding 0 6px — the branch-display fix",
  );
  // The toolbar's own select (Cards/List) carries the same fix.
  assert.ok(
    counterApp.includes('padding: "0 8px"'),
    "the toolbar Branch select and Counter No. input must carry inline padding 0 8px (same clipping fix)",
  );
  assert.ok(
    !classic.includes("value={counterNo}"),
    "Classic must NOT carry an editable Counter No. input — it is already in the header as Invoice # Counter N",
  );
});

// --- Fix 5: Held Bills View -----------------------------------------
test("nov22 fix5: each held-bill row has a View button with a read-only item preview", () => {
  assert.ok(
    classic.includes("viewedHeldId"),
    "the view must track which held bill is being previewed",
  );
  assert.ok(
    classic.includes('aria-expanded={viewedHeldId === bill.id}'),
    "each held row must carry a View button that expands that bill only",
  );
  assert.ok(
    classic.includes('aria-label="Held bill preview"'),
    "the expanded preview must be labelled as a read-only preview",
  );
  assert.ok(
    classic.includes("formatBillQty(l.qty)"),
    "the preview must show each line's qty",
  );
  assert.ok(
    classic.includes("formatPaisa(l.unitPricePaisa)"),
    "the preview must show each line's rate",
  );
  assert.ok(
    classic.includes("Total"),
    "the preview must show the bill total (same heldTotal as the row)",
  );
  // Resume / Discard stay on the same row — viewing changes
  // nothing about the hold itself.
  const heldBlock = classic.slice(
    classic.indexOf('{openPanel === "held" && ('),
  );
  assert.ok(heldBlock.includes("Resume"), "Resume must stay on the row");
  assert.ok(heldBlock.includes("Discard"), "Discard must stay on the row");
  assert.ok(
    classic.includes('if (openPanel !== "held") setViewedHeldId(null);'),
    "the preview must clear whenever the panel closes or switches",
  );
});

// --- Fix 6: dismissible notice banner -------------------------------
test("nov22 fix6: notice banner dismisses by ×, by itself after 8s, and at once on resume/discard", () => {
  assert.ok(
    counterApp.includes("setTimeout(() => setNotice(null), 8000)"),
    "CounterApp must auto-dismiss every notice after 8 seconds",
  );
  assert.ok(
    counterApp.includes("onDismissNotice={() => setNotice(null)}"),
    "CounterApp must pass the dismiss handler into ClassicCounterView",
  );
  assert.ok(
    classic.includes('aria-label="Dismiss message"'),
    "the Classic top bar must carry a × close button",
  );
  // (Dec 3, owner: "koi b bar ay to cross b ay sath" — EVERY bar
  // carries a ×, errors included; this supersedes the Nov 22
  // "× only for a notice" rule. Errors still never auto-dismiss —
  // only the notice has the 8s timer above.)
  assert.ok(
    classic.includes("if (errorMsg) onDismissError?.();"),
    "the × must dismiss an errorMsg bar via onDismissError",
  );
  assert.ok(
    classic.includes("else if (entryError) setEntryError(null);"),
    "the × must dismiss an entryError bar",
  );
  assert.ok(
    classic.includes("else onDismissNotice();"),
    "the × must call onDismissNotice for a notice bar",
  );
  // Cards/List rendering carries the same ×.
  assert.ok(
    counterApp.includes('onClick={() => setNotice(null)}'),
    "the Cards/List notice must carry the same × dismiss",
  );
  // Resume clears the held-bill banner at once (unless lines were
  // dropped, which replaces it with a new dropped-lines notice);
  // discard clears it unconditionally.
  const resumeBlock = counterApp.slice(
    counterApp.indexOf("const resumeHeld"),
    counterApp.indexOf("const discardHeld"),
  );
  assert.ok(
    resumeBlock.includes("setNotice(null);"),
    "resumeHeld must clear the held-bill banner at once when nothing was dropped",
  );
  const discardBlock = counterApp.slice(
    counterApp.indexOf("const discardHeld"),
    counterApp.indexOf("const billBody"),
  );
  assert.ok(
    discardBlock.includes("setNotice(null);"),
    "discardHeld must clear the held-bill banner at once",
  );
  // No re-set path for the same held bill: the hold sets the notice
  // once, and nothing re-sets that same message after a dismiss.
  // (179) Two hold paths now, each setting its own notice once
  // inside holdCurrent: the server-shared hold (online) and the
  // device-local fallback (offline, pending sync).
  const holdBlock = counterApp.slice(
    counterApp.indexOf("const holdCurrent"),
    counterApp.indexOf("const resumeHeld"),
  );
  assert.ok(
    holdBlock.includes("Bill held — shared with this shop's counters."),
    "the online hold must set its shared notice once, in holdCurrent",
  );
  assert.ok(
    holdBlock.includes(
      "Bill held on this device — it will sync to the other counters",
    ),
    "the offline hold must set its pending-sync notice once, in holdCurrent",
  );
});

// --- Fix 10: resizable grid / rail split ----------------------------
test("nov22 fix10: visible splitter drags the rail width (clamped, persisted, resettable)", () => {
  assert.ok(
    classic.includes('role="separator"'),
    "a visible splitter must sit between the bill grid and the totals rail",
  );
  assert.ok(
    classic.includes('aria-orientation="vertical"'),
    "the splitter must be a vertical separator",
  );
  assert.ok(
    classic.includes("Resize totals panel — drag to change width, double-click to reset"),
    "the splitter must say it drags and double-click resets",
  );
  assert.ok(
    classic.includes("onMouseDown={startRailDrag}"),
    "the splitter must start a mouse drag",
  );
  assert.ok(
    classic.includes("onDoubleClick={resetRailWidth}"),
    "double-clicking the splitter must reset the width",
  );
  assert.ok(
    classic.includes("cursor-col-resize"),
    "the splitter must show the col-resize affordance",
  );
  // Defaults stay exactly as now; clamp keeps both columns usable.
  // Round 3: the default was 360px (was 340) — the owner asked for a
  // roomier rail; the clamp still protected the grid at 1280 (346px,
  // round 4 — rowWidth 1220 - 840 grid - 34 overhead).
  // (Dec 3 ~01:34-01:36, owner: wider default + drag-wider rail)
  // Default 400px, ceiling 600px, and the grid floor is now the
  // visible columns' true minimum (gridMinWidthFor) — the fixed
  // 840px floor is what capped the rail at 346px on a 1280 laptop.
  assert.ok(
    classic.includes("RAIL_WIDTH_DEFAULT = 400"),
    "the default rail width must be 400px (Dec 3: wider by default on the laptop)",
  );
  assert.ok(
    classic.includes("RAIL_WIDTH_MIN = 280"),
    "the rail floor must be 280px — narrower clips the 28px Net Total band and the row inputs",
  );
  assert.ok(
    classic.includes("RAIL_WIDTH_MAX = 600"),
    "the rail ceiling must be 600px (Dec 3: the owner could not drag it wider on the laptop)",
  );
  assert.ok(
    classic.includes("gridMinWidthFor(visibleColumns)") &&
      !classic.includes("GRID_MIN_WIDTH = 840"),
    "the grid floor must be computed from the visible columns (gridMinWidthFor) — the fixed 840px floor is gone",
  );
  assert.ok(
    classic.includes("rowWidth - gridMinWidthRef.current - 34"),
    "the live ceiling must be min(600, rowWidth - visible-columns grid minimum - two gaps - splitter) — round 4: the old 22 under-counted by one gap",
  );
  assert.ok(
    classic.includes("asantech.retail.classic-rail-width.v2"),
    "the width must persist per device in localStorage (v2: every device takes the new 400px default)",
  );
  assert.ok(
    classic.includes("localStorage.setItem(\n        RAIL_WIDTH_KEY,"),
    "the dragged width must be saved when the drag ends",
  );
  assert.ok(
    classic.includes("localStorage.removeItem(RAIL_WIDTH_KEY)"),
    "reset must clear the persisted width",
  );
  // The rail takes the state width; the grid takes the rest.
  assert.ok(
    classic.includes("style={{ width: railWidth }}"),
    "the rail aside must take the dragged width",
  );
  assert.ok(
    !classic.includes("w-[340px]"),
    "the rail must no longer carry a hardcoded 340px class",
  );
  assert.ok(
    !classic.includes("RAIL_WIDTH_DEFAULT = 340") &&
      !classic.includes("RAIL_WIDTH_DEFAULT = 360"),
    "the old 340px/360px defaults must be gone (Dec 3: 400px)",
  );
  assert.ok(
    classic.includes('className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[5px] bg-inset/40"'),
    "the bill grid must stay flex-1 min-w-0 (takes the rest; Nov 30 ~23:12: desktop panel chrome back; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
  // Reset control in the rail header + keyboard twin.
  assert.ok(
    classic.includes('aria-label="Reset totals panel width"'),
    "a reset control must sit in the rail header",
  );
  assert.ok(
    classic.includes("onClick={resetRailWidth}"),
    "the reset control must reset the width",
  );
  assert.ok(
    classic.includes('onKeyDown={onRailSplitterKeyDown}'),
    "the splitter must also resize from the keyboard",
  );
});
// --- Fix 7: entry row rebalance (Nov 27 redesign; Dec 2 owner
// order merged Barcode + Name/Code into ONE entry field and the
// readout now shows the SELECTED item — Candela flow) ------------
test("nov22 fix7: entry row — one merged entry field flex, Qty compact, Price 108px, selected-item readout capped", () => {
  assert.ok(
    classic.includes("style={{ marginTop: 0, width: 72, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0 }}"),
    "Qty is a compact 72px number input (Dec 2 owner add-on: visible spinner arrows need the extra width; was 64px text) — 40px tall since Dec 3 (was 30px since the rail polish; owner order: the whole entry row uniform at 40px)",
  );
  assert.ok(
    classic.includes('className={`${inputCls} counter-entry-focus min-w-0 flex-1`}') &&
      classic.includes('placeholder="Scan barcode or search by name"'),
    "the ONE merged entry field (Dec 2 order) takes the flex share — barcode scans and name search share it",
  );
  assert.ok(
    !classic.includes("width: 250, height: 30"),
    "the old fixed-250px Barcode field is gone (merged Dec 2)",
  );
  // Selected-item readout: a display span (not an input) +
  // ellipsis + full name on hover. Since Dec 2 it names the
  // SELECTED item (Candela flow — the item Qty/Price are about
  // to add). (Dec 2 ~21:46 owner add-on — "ye field choti kro
  // discount tk ho field") The readout is a fixed 200px whose
  // right edge lands on the grid's DISC column (trailing
  // spacer absorbs the rail-side width; Hold/Return sit right
  // after it) — supersedes the flex-1 share.
  const readout = classic.indexOf('shrink-0 truncate rounded-[5px] border border-line2 bg-inset/60');
  assert.ok(readout > -1, "the selected-item readout must exist in the entry row");
  const readoutSpan = classic.slice(readout, readout + 400);
  assert.ok(
    readoutSpan.includes("title={entryPick ? entryPick.product.name : undefined}"),
    "the full selected name must be available on hover when truncated",
  );
  assert.ok(
    readoutSpan.includes("style={{ width: 200 }}"),
    "the readout is a fixed 200px ending at the grid's DISC column (Dec 2 ~21:46 owner add-on)",
  );
  // Price is a compact 92px input (Dec 2: the ONE price field —
  // editable in Wholesale, read-only readout in Retail); Hold /
  // Return stay where they are.
  assert.ok(
    classic.includes("style={{ marginTop: 0, width: 108, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0 }}"),
    "Price is a compact 108px input (the one price field; 40px since Dec 3 — was 30px since the rail polish; 92 -> 108 Dec 2 so the Wholesale 'Type price' hint fits untruncated)",
  );
  assert.ok(classic.includes("Hold"), "Hold must stay in the entry row");
  assert.ok(classic.includes("Return"), "Return must stay in the entry row");
});
