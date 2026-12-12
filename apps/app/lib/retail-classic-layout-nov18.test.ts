// Retail Classic layout batch (Nov 18 2026) — port of the KKR Classic
// layout adjustments (owner, Nov 18 2026). Source/CSS assertions in the
// KKR style: each of the 6 items is either applied here or pinned as
// measured N/A (with the numbers from the staging BEFORE probe, Nov 18:
// 1366x768 + 1280x768 + 1920x1080 + 1366-collapsed, real Chromium).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const appShell = read("../app/components/AppShell.tsx");
const globalsCss = read("../app/globals.css");

// Item 1 — left edge: ALREADY SOLVED in retail, no port needed. The
// collapsed-sidebar rule zeroes the shell padding (BEFORE probe:
// shellMainPaddingLeft "0px" expanded AND collapsed, content left edge
// 30px = the intended Xona gutter, not a sidebar strip). Pin the rule
// so a future globals.css edit cannot silently re-introduce the gap.
test("item 1 (left edge): retail-no-sidebar zeroes shell padding", () => {
  assert.match(
    globalsCss,
    /\.retail-shell\.retail-no-sidebar\s+\.shell-main[^{]*\{[^}]*padding-left:\s*0/,
    "globals.css must keep the .retail-shell.retail-no-sidebar .shell-main { padding-left: 0 } rule",
  );
  assert.ok(
    appShell.includes('retail-no-sidebar'),
    "AppShell must keep the retail-no-sidebar marker on the shell root",
  );
});

// Item 2 — right panel top: DOES NOT APPLY. Retail Classic has no
// sticky panel (no "sticky" anywhere in the file); the rail is an
// in-flow flex child of the same row as the bill grid, so their tops
// are aligned by construction (BEFORE probe: railTopMinusBillTop 0 at
// every width, gridTopMinusEntryBottom 8 = the flex gap only).
test("item 2 (panel top): rail is an in-flow flex child, never sticky", () => {
  assert.ok(!classic.includes("sticky"), "ClassicCounterView must not use sticky positioning");
  // (Nov 22, resizable rail) The aside keeps its in-flow flex
  // shape — only its width is state-driven now (style width, 340
  // default) instead of a hardcoded w-[340px] class.
  assert.match(
    classic,
    /<aside\s+style=\{\{ width: railWidth \}\}\s+className="flex shrink-0 flex-col/,
    "rail aside must stay an in-flow flex child (no top offset)",
  );
});

// Item 3 — right rail compact: ALREADY SATISFIED, no code change. The
// empty middle gap KKR had does not exist in retail: the rail content
// (stock box + totals ≈ 445px) always exceeds the scroll viewport
// below ~1162px viewport height, so Cash already sits 12px below the
// scroll area at every measured size (BEFORE probe: railGapVisible 12
// at 1366/1280/1920, empty and filled). Removing flex-1/mt-auto would
// be a no-op below that height. The rail keeps its pinned-bottom
// design — same as KKR, which also pins Pay at the bottom by design
// (Round 22). The opposite problem (totals clipped at 1366x768: scroll
// viewport 0px, Net Total not visible without rail scrolling) is a
// separate short-screen-fit port item (KKR d89efc8c), not this batch.
// C1 UPDATE (Nov 21 2026, Candela batch C1): the rail IS reworked
// there — the stock box becomes a one-line summary, the totals go
// Candela order, the chips move to the bottom strip, and the scroll
// gap tightens 3 -> 2. The pinned-bottom design itself is unchanged
// (mt-auto stays), and the C1 test file pins the new rail.
// C1 FIT FIX (Nov 21 2026, staging): the first C1 build clipped Net
// Total inside an 80px scroll window — the rail rows tighten again
// (scroll gap-2 -> gap-1, pinned space-y-2 -> space-y-1.5) so the
// ~300px rail fits the ~370px middle row with no scrolling.
// RAIL RECLAIM (Nov 22 2026, batch (b) drive): the 28px Net Total
// band + the 14px totals rows left the fresh rail 13px over, so the
// gaps tighten once more (scroll gap-1 -> gap-0, pinned space-y-1.5
// -> space-y-1) with dl leading 18px + band py-0.5. The pinned-bottom
// design itself is unchanged (flex-1 + min-h-0 + mt-auto all stay),
// and the drive re-proves the fit live at 1366 + 1280.
// SPACING REDESIGN (Dec 2 2026, owner: "site cart dakhio kitna bura
// lg raha ... professional bnao candela ki trha"): the pinned-bottom
// design was superseded (void between Balance and Cash) — the Pay
// row moved directly below Balance. SUPERSEDED AGAIN (Dec 2 ~15:11,
// owner: "cash split wala button nechy e achaa lg raha tha jaha phly
// tha"): the Pay row pins back to the rail BOTTOM (mt-auto) and the
// scroll area stretches (flex-1) again; spare space falls between
// Balance and the buttons. The buttons stay outside the scroll area
// so they remain visible in every state.
test("item 3 (rail compact): Cash pins to the rail bottom (Dec 2 ~15:11)", () => {
  assert.ok(
    classic.includes('className="flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto"') &&
      !classic.includes('className="flex min-h-0 flex-col gap-0 overflow-y-auto"'),
    "rail scroll area stretches (flex-1) so the Pay row pins to the bottom, keeping min-h-0 + overflow-y-auto (Dec 2 ~15:11 owner order — supersedes the spacing redesign's hug-the-totals scroll area)",
  );
  assert.ok(
    classic.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"') &&
      !classic.includes('className="mt-2 shrink-0 space-y-1"'),
    "rail actions pin to the rail bottom (Dec 2 ~15:11, owner: 'cash split wala button nechy e achaa lg raha tha jaha phly tha' — supersedes the Dec 2 spacing redesign's directly-below-Balance placement)",
  );
});

// Item 4 — status indicator to top header: the connectivity pill lives
// in the AppShell header next to "Session unlocked" on /retail/counter
// only, driven by the AppShell `offline` state (the same
// connectivity-verdict bus as the offline banner — pill + banner can
// never contradict). KKR ref: aaf165e9.
test("item 4 (header pill): ONLINE pill in the AppShell header on /retail/counter", () => {
  assert.ok(
    appShell.includes('const isRetailCounter = pathname === "/retail/counter"'),
    "AppShell must gate the pill on pathname === '/retail/counter'",
  );
  const pill = appShell.indexOf("{isRetailCounter && (");
  assert.ok(pill > -1, "AppShell must render the pill only for the retail counter");
  const pillBlock = appShell.slice(pill, pill + 600);
  assert.ok(pillBlock.includes("● Online"), "pill must show ● Online");
  assert.ok(pillBlock.includes("● Offline"), "pill must show ● Offline");
  assert.ok(pillBlock.includes("text-[11px]"), "pill must be 11px (KKR aaf165e9)");
  assert.ok(pillBlock.includes("offline"), "pill must be driven by the offline state");
});

// Item 5 — smaller bar fonts: view-switcher buttons, Branch and
// Counter No. labels 14px -> 12px; Branch select + Counter input 14px
// -> 12px via inline fontSize (a Tailwind class would lose to the
// unlayered .field-inset 14px rule in globals.css). Heights unchanged.
// KKR ref: aaf165e9 (Classic Table/Type labels + selects + switcher
// 12px -> 11px; retail stops at 12px — one notch down from 14px).
// C1 UPDATE (Nov 21 2026, Candela batch C1): the toolbar compacts
// further for the one-screen fit — switcher buttons py-1.5 -> py-1,
// Branch select + Counter input gain an explicit 32px height
// (was ~40px from inputCls py-2.5). Fonts stay 12px.
test("item 5 (bar fonts): switcher + Branch/Counter at 12px", () => {
  assert.ok(
    counterApp.includes("px-2.5 py-1 text-xs font-semibold text-white"),
    "active switcher button must be text-xs (12px) (Dec 3 header-fit: px-3.5 -> px-2.5)",
  );
  assert.ok(
    counterApp.includes("px-2.5 py-1 text-xs font-semibold text-muted"),
    "inactive switcher button must be text-xs (12px)",
  );
  assert.ok(
    counterApp.includes('<label className="flex items-center gap-2 text-xs text-muted">'),
    "Branch / Counter No. labels must be text-xs (12px)",
  );
  assert.ok(
    counterApp.includes("style={{ marginTop: 0, width: 150, height: 32, minHeight: 32, fontSize: 12, padding: \"0 8px\" }}"),
    "Branch select must be 12px via inline fontSize, really 32px tall (C1 fit fix 2: inline minHeight beats the 48px field-inset rule) — plus inline padding 0 8px (Nov 22 branch-display fix: the 12px field-inset padding clipped 'Main Branch' to '... - .') (Dec 3 header-fit: 190 -> 150 wide)",
  );
  assert.ok(
    counterApp.includes("style={{ marginTop: 0, width: 64, height: 32, minHeight: 32, fontSize: 12, padding: \"0 8px\" }}"),
    "Counter input must be 12px via inline fontSize, really 32px tall (C1 fit fix 2: inline minHeight beats the 48px field-inset rule) — same inline padding fix",
  );
});

// Item 6 — drawer/popup buttons: the function-bar buttons and the
// held / sales-return panel row buttons go 13/14px -> 12px
// (px-1.5 py-1). KKR ref: 79cd17d1 (Recent Orders drawer rows
// 13px -> 12px, min-h-9). Primary actions (Checkout modal,
// add-customer popup, Void bill) stay at their current sizes.
test("item 6 (drawer/popup buttons): bar + panel row buttons at 12px", () => {
  assert.ok(
    classic.includes(
      '"rounded-lg border border-line bg-panel px-[3px] py-1 text-[10.5px] max-[1300px]:px-[2px] max-[1300px]:text-[10px] font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 min-[1400px]:px-1 min-[1400px]:text-[11px] min-[1700px]:px-1.5 min-[1700px]:text-xs"',
    ),
    // Dec 5 responsive fix (owner laptop screenshots): the pin's
    // INTENT was "the strip stays one line at 1280", but at 12px
    // the 16-button strip wrapped ("Shift Close / Exit" dropped).
    // barBtn steps to 11px below 1400px (12px kept at 1400px+)
    // so the strip holds one line at 1280/1366 again.
    "barBtn must be text-[11px] px-1 py-1 below 1400px, text-xs px-1.5 at 1400px+ (Dec 5: 11px below 1400 so the strip stays one line at 1280)",
  );
  assert.ok(!classic.includes("text-[13px]"), "no 13px button text must remain in ClassicCounterView");
  assert.ok(
    classic.includes("const panelBtn ="),
    "a local compact panelBtn class must exist for the panel row buttons",
  );
  assert.ok(
    classic.includes("min-h-[26px]"),
    "panelBtn must carry min-h-7 (popup sweep Nov 29: denser Candela-like panel rows; was min-h-9, KKR 79cd17d1)",
  );
  const panelUses = classic.match(/className=\{panelBtn\}/g) ?? [];
  assert.equal(
    panelUses.length,
    12,
    `exactly 12 panel row buttons must use panelBtn (Tr. Search Print x2, held View, Resume, Discard, return Print, return Return, return Add to bill (189), return Void, void-form Cancel, Recent Bills A4 + Bill Search A4 (Dec 12, owner A4 Sales Invoice)), got ${panelUses.length}`,
  );
});
