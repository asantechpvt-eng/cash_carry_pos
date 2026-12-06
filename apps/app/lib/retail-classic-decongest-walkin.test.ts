// Nov 29, 2026 ~03:48–03:49 — owner orders (live cashcarry
// screenshots):
// (1) "abe b filed conjuusted c hai" + "ye cart b text jura jura
//     sa h professional ni lg raga ....un professional lg ragha
//     h side cart" — the Classic fields AND the side cart (rail)
//     still read cramped. Decongest pass: header strip / entry
//     row / rail get breathing room (bigger gaps, 32px controls,
//     32px rail pitch, section hairlines) while keeping the
//     Nov 29 bordered professional look (1px line3 borders, 5px
//     radius, both themes) and the C1 fit (drive-measured).
// (2) "walking custimer by default value m likha ay" — the
//     walk-in name field comes PRE-FILLED with "Walking
//     Customer" as its actual value on a fresh bill (Classic +
//     Cards share the one CounterApp state). Overwriteable;
//     clearing falls back to "Walking Customer" exactly as
//     before; a saved customer attach still overrides.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

// --- (2) Walking Customer pre-filled default ---------------------
test("walk-in name: pre-filled \"Walking Customer\" value on a fresh bill", () => {
  assert.ok(
    counterApp.includes('useState("Walking Customer")'),
    "the walk-in name state must start pre-filled with \"Walking Customer\" (the actual value, not a placeholder)",
  );
  // Every fresh-bill reset restores the default: Clear Bill, the
  // post-completion reset, detaching a customer, and resuming a
  // held bill with no typed name.
  const resets = counterApp.match(/setWalkInName\("Walking Customer"\)/g) ?? [];
  assert.ok(
    resets.length >= 3,
    `clear / complete / detach must each restore the default, found ${resets.length}`,
  );
  assert.ok(
    counterApp.includes(
      'setWalkInName(bill.walkInName?.trim() ? bill.walkInName : "Walking Customer")',
    ),
    "a resumed held bill with no typed name must land on the default",
  );
  // The saved-customer attach still supersedes the typed label.
  assert.ok(
    counterApp.includes("if (selectedCustomer) setWalkInName(\"\");"),
    "attaching a saved customer still clears the walk-in label",
  );
  // Sending is unchanged: only for a no-customer bill, trimmed;
  // a cleared field sends nothing and the server prints
  // "Walking Customer" via the coalesce.
  assert.ok(
    counterApp.includes("...(!selectedCustomer && walkInName.trim()"),
    "the name is still sent only for a no-customer bill",
  );
  // Both views keep the editable field (placeholder stays as the
  // cleared-state hint).
  assert.ok(
    classic.includes('placeholder="Walking Customer"') &&
      classic.includes("onWalkInNameChange(e.target.value)"),
    "Classic keeps the editable walk-in field",
  );
  assert.ok(
    counterApp.includes('placeholder="Walking Customer"') &&
      counterApp.includes("setWalkInName(e.target.value)"),
    "Cards keeps the same editable walk-in field",
  );
});

// --- (1) Decongest: header strip + entry row ---------------------
test("decongest: header strip and entry row breathe (30px controls, wider gaps)", () => {
  assert.ok(
    classic.includes(
      'className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1 text-xs"',
    ),
    "the bill header strip runs wider gaps + padding (Nov 29 decongest; rail polish: py-0 + gap-y-0.5 fund the 34px rail pitch; Nov 30 ~23:12: desktop panel chrome back, py-1 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
  assert.ok(
    classic.includes(
      'className="relative border-b border-line px-3 py-0.5"',
    ) && classic.includes('className="flex items-center gap-3"'),
    "the entry row runs px-3 py-0.5 with gap-3 between fields (Dec 3 header-fit: tighter so the search field keeps its 300px minimum at 1280; Dec 3 search-height: py-1 -> py-0.5 funds 4 of the 6 extra px of the taller row)",
  );
  const entry40 = classic.match(/height: 40, minHeight: 40/g) ?? [];
  assert.ok(
    entry40.length >= 3 &&
      !classic.includes("height: 34, minHeight: 34") &&
      !classic.includes("height: 30, minHeight: 30"),
    `search + Qty + Price all stand 40px tall (Dec 3 owner order: "search field ki height thori c or bre honi chahye" — the whole entry row uniform at 40px, was search 34 / Qty+Price 30), found ${entry40.length} at 40px`,
  );
  assert.ok(
    classic.includes('className="classic-counter-root flex min-h-0 flex-1 flex-col gap-0.5 rounded-[8px] border border-line2 bg-panel shadow-sm"'),
    "the counter root keeps gap-0.5 between sections (fit funding)",
  );
});

// --- (1) Decongest: the rail (side cart) -------------------------
test("decongest: rail rows hold a 30px pitch with section hairlines", () => {
  const rows30 = classic.match(/min-h-\[30px\]/g) ?? [];
  assert.ok(
    rows30.length >= 10,
    `every rail totals row must hold the 30px pitch (Dec 2 ~22:14 Candela-fields fit pass: 34 -> 30px so the taller Candela rail fits 1366/1280 with no scrolling), found ${rows30.length}`,
  );
  assert.ok(
    !classic.includes('className="flex min-h-[34px]') && !classic.includes("min-h-[32px]"),
    "no 34px or 32px rail totals row may remain (Dec 2 ~22:14 fit pass: one compact 30px pitch)",
  );
  // Section hairlines: the dl top hairline, Receipt Disc now
  // separated from the totals group above it, Net Gross and
  // Cash Paid keep theirs, and the pinned buttons keep the
  // divider above them.
  assert.ok(
    classic.includes(
      '<div className="flex min-h-[30px] items-center justify-between gap-2 border-t border-line py-[2px]">\n              <dt className="shrink-0 text-faint">Receipt Disc</dt>',
    ),
    "Receipt Disc must carry a hairline above it (grouped sections, not one cramped list; Dec 2 spacing redesign: py-[2px] gives its inputs air — Dec 2 ~22:14 fit pass)",
  );
  assert.ok(
    classic.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"') &&
      !classic.includes('className="mt-2 shrink-0 space-y-1"'),
    "the pay buttons pin to the rail bottom (Dec 2 ~15:11, owner: 'cash split wala button nechy e achaa lg raha tha jaha phly tha' — supersedes the Dec 2 spacing redesign's directly-below-Balance placement)",
  );
  // Comfortably sized rail inputs (h-9 in 34px rows — rail polish).
  for (const needle of ["h-8 w-[72px]", "h-8 w-[84px]", "h-8 w-[80px]", "h-8 w-[150px]"]) {
    assert.ok(classic.includes(needle), `rail input ${needle} must be present`);
  }
  // NET TOTAL band stays prominent: 28px number, py-1.5.
  // (Dec 2 ~22:27: the F8 profit figure left the band for below
  // Balance, so the band is one fixed shape — no py-[3px]
  // profit-state switch any more.)
  assert.ok(
    classic.includes("whitespace-nowrap font-display text-[28px]") &&
      // (Dec 3) The band colour switches emerald/red on the
      // signed net — fixed py-1 either way.
      classic.includes("rounded-[5px] border px-3 py-1") &&
      classic.includes('"border-emerald-500/40 bg-emerald-500/10"') &&
      !classic.includes('? "py-[3px]" : "py-1.5"'),
    "the Net Total band keeps its fixed 28px number with py-1 (rail polish: comfortable band padding; Dec 2 ~22:27 F8 moved below Balance; Dec 2 ~22:14 fit pass py-1.5 -> py-1)",
  );
  // Rail padding: 16px sides / 12px top (rail polish Nov 29
  // ~05:16 — the owner's "text jura jura sa" complaint was the
  // 4px p-1 hug).
  assert.ok(
    classic.includes(
      'className="flex shrink-0 flex-col gap-0 overflow-hidden rounded-[5px] bg-inset/40 px-4 pt-1 pb-1"',
    ),
    "the rail aside runs px-4 pt-3 pb-2 (rail polish: 16px side padding, 12px top; Nov 30 ~23:12: desktop panel chrome back, pt-2 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
});
