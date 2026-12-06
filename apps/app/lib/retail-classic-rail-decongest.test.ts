// Retail Classic rail de-congest (owner report Nov 22 2026) —
// the right totals rail read as one packed block with a real bill
// (Basmati Rice 5kg, Rs 50,001,545): rows edge-to-edge, the huge
// total filling its whole row against the label, the 50px
// weighing-scale box the fat row. Visual-only change: no numbers,
// no logic, Net Total stays 28px biggest. Source assertions in
// the KKR style — the drive re-proves the measured geometry live.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
// (185, Candela completion T2) The add-customer popup is ONE shared
// component now (Classic + Cards).
const addCustomerPopup = read("../app/retail/counter/AddCustomerPopup.tsx");

// The rail slice (aside .. </aside>) so the assertions below cannot
// match the header or the bill grid by accident.
const railStart = classic.indexOf('<aside');
const railEnd = classic.indexOf('</aside>', railStart);
assert.ok(railStart > -1 && railEnd > railStart, "rail <aside> must exist");
const rail = classic.slice(railStart, railEnd);

test("rail de-congest: rows breathe — 30px pitch rows + hairline above the totals block (round 3 supersedes the 2px gaps)", () => {
  // Round 3 (owner: the 2px gaps were too subtle — rows still sat at
  // ~20px pitch on his live screen): every totals row is min-h-[30px]
  // with 12px text, and the <dl> carries no space-y at all — the
  // pitch IS the row height. The hairline above the block stays.
  assert.ok(
    rail.includes('<dl className="mt-1 border-t border-line text-xs leading-[20px]">'),
    "the totals <dl> must run no space-y, 12px text, hairline above the block (Dec 3 premium pass: mt-1 air above)",
  );
  assert.ok(
    !rail.includes('space-y-[2px]'),
    "the round-2 2px-gap <dl> must be gone",
  );
  // The gaps are paid back inside the rail (compact scale box +
  // aside gap 0), never from the bill grid — the drive re-measures
  // the C1 fit live; the aside must not have grown a gap back.
  assert.ok(
    rail.includes('flex shrink-0 flex-col gap-0 overflow-hidden'),
    "the aside must run gap-0 (the hairline + row gaps are paid back here)",
  );
});

test("rail de-congest: plain-row labels are faint so the values stand out", () => {
  // For each label, find its <dt> tag and assert that tag carries
  // text-faint (the multi-line Customer Discount dt has a title
  // attribute and its text on its own line, so match the label
  // with surrounding whitespace, not a flat string).
  const dtClassOf = (label: string) => {
    // (Nov 30: the Net Total <dt> also carries the F8 profit
    // <span> after its label — match lazily to the first </dt>,
    // identical for every other label.)
    const m = new RegExp(`>\\s*${label}[\\s\\S]*?</dt>`).exec(rail);
    if (!m) return null;
    const open = rail.lastIndexOf("<dt", m.index);
    return open === -1 ? null : rail.slice(open, m.index + m[0].length);
  };
  for (const label of [
    "Gross Total",
    "Customer Discount",
    "Net Gross Total",
    "Receipt Disc",
    "Adjustment",
    "Cash Paid",
    "Balance",
  ]) {
    const tag = dtClassOf(label);
    assert.ok(tag !== null, `the ${label} <dt> must exist`);
    assert.ok(tag.includes("text-faint"), `the ${label} label must be text-faint, got: ${tag}`);
    assert.ok(!tag.includes("text-muted"), `the ${label} label must no longer be text-muted`);
  }
  // (Dec 2 ~22:14, owner order) The one-line On Hand summary is
  // replaced by the Candela fields block: "On Hand Qty" is a
  // plain-row label (faint, like the totals labels) and its
  // value sits in the bold value box — the value stands out,
  // the label recedes, same de-congest rule. Net Total stays
  // emerald.
  assert.ok(
    rail.includes('<dt className="shrink-0 text-xs text-faint">On Hand Qty</dt>'),
    "the On Hand Qty field label is faint like the other plain-row labels",
  );
  // (Dec 3) The label follows the band colour: emerald on a
  // normal bill, red when the signed net is negative.
  assert.ok(
    rail.includes('"text-emerald-300"') &&
      rail.includes('"text-red-300"') &&
      rail.includes("Net Total"),
    "the Net Total label stays emerald on its band (Nov 30: the F8 profit span follows the label inside the same <dt>; Dec 3: red on a negative signed net)",
  );
});

test("rail de-congest: plain rows keep a gap from long values — gap-2 + nowrap values", () => {
  for (const label of ["Gross Total", "Net Gross Total", "Balance"]) {
    const i = rail.indexOf(`>${label}</dt>`);
    assert.ok(i > -1, `${label} row must exist`);
    const rowStart = rail.lastIndexOf('<div className="flex', i);
    const row = rail.slice(rowStart, i + 60);
    assert.ok(row.includes("gap-2"), `${label} row must carry gap-2 so a huge value never touches its label`);
  }
  assert.ok(
    rail.includes('<dd className="tnum whitespace-nowrap font-semibold text-ink">'),
    "plain money values must be whitespace-nowrap (never wrap into the label)",
  );
});

test("rail de-congest: weighing-scale box removed (Nov 27 owner order)", () => {
  assert.ok(
    !rail.includes("Weighing scale (serial)"),
    "the scale row must be gone from the Classic rail (Nov 27 owner order)",
  );
  assert.ok(
    !rail.includes("Connect scale"),
    "the Connect scale button must be gone from the Classic rail",
  );
  assert.ok(
    !rail.includes('<div className="flex min-h-[30px] flex-col justify-center rounded-xl border border-line px-2.5 py-0">'),
    "the scale box container must be gone with the row",
  );
});

test("rail de-congest: Net Total prominence untouched — 28px on its band (rail polish: py-2 padding)", () => {
  assert.ok(
    rail.includes(
      "tnum whitespace-nowrap font-display text-[28px] font-extrabold leading-none",
    ),
    "Net Total must still render at 28px extrabold (Dec 2 ~22:27: the F8 profit figure left the band, so the total is a fixed 28px — the Dec 1 23px-while-profit-shows switch is gone)",
  );
  assert.ok(
    // (Dec 3) Colour switches on the signed net; py-1 fixed.
    rail.includes("rounded-[5px] border px-3 py-1") &&
      rail.includes('"border-emerald-500/40 bg-emerald-500/10"') &&
      !rail.includes('? "py-[3px]" : "py-1.5"'),
    "the Net Total band must run a fixed py-1 (rail polish Nov 29: comfortable band padding, 28px number kept; was py-[6px] since round 4; Dec 2 ~22:27 F8 moved below Balance; Dec 2 ~22:14 fit pass py-1.5 -> py-1)",
  );
  assert.ok(
    !rail.includes("border-emerald-500/40 bg-emerald-500/10 px-3 py-0.5"),
    "the old py-0.5 band must be gone",
  );
});

// --- Round 4 (round 3's stretch funding clipped the function bar):
// every totals row is min-h-[30px]; Receipt Disc / Adjustment inputs
// h-5 -> h-7, Cash Paid h-5 -> h-7, Put on credit py-2 -> py-1 with
// a divider above the pinned buttons, aside p-1.5 -> p-1. The
// loyalty Redeem input stays h-5 (a control inside a 30px row —
// its height never set the pitch). Net Total band py-0.5 ->
// py-[6px] (28px number kept; round 3's py-[14px] made the band
// 56px and broke the C1 fit). The drive re-proves the C1 fit.
test("rail de-congest round 3: 30px rows + tall inputs + divider + p-1 aside", () => {
  // The always-rendered rail input rows: Receipt Disc % + Rs (h-7),
  // Adjustment (h-7), Cash Paid (h-7). Redeem (conditional) stays h-5.
  for (const [h, w] of [["h-8", "w-[72px]"], ["h-8", "w-[84px]"], ["h-8", "w-[80px]"], ["h-8", "w-[150px]"]]) {
    assert.ok(
      rail.includes(`${h} ${w}`),
      `rail input ${w} must be ${h} (round 3)`,
    );
    assert.ok(!rail.includes(`h-5 ${w}`), `rail input ${w} must not still be h-5`);
  }
  assert.ok(rail.includes("h-8 w-[110px]"), "the conditional Redeem input is h-8 like the other rail inputs (Dec 2 ~22:14 fit pass: h-9 -> h-8; was h-5 before Nov 29)");
  // The strip's copies input (w-[44px]) is NOT a rail row — leave it.
  // (It lives in the bottom strip, outside the <aside>, so check it
  // against the whole file, not the rail slice.)
  assert.ok(classic.includes("w-[30px]") && classic.includes('aria-label="More copies"'), "the copies input is 30px with always-visible arrows (Nov 30 owner order)");
  // Pay row: Split keeps py-1, with a divider above the pinned
  // buttons (border-t + pt-1 on the mt-auto block — the divider
  // is funded by the py-1 trim, not new height). (Nov 30: the
  // separate Put on credit button is gone — Pay carries credit.)
  assert.ok(
    rail.includes('shrink-0 rounded-xl border px-3 py-[5px] text-sm font-bold'),
    "Split must run py-[5px] (Dec 3 ~01:39: one-line bottom row — Print, Split, Cash; Cash py-2 a touch taller)",
  );
  assert.ok(
    !/Put on credit\s*<\/button>/.test(rail) && !rail.includes("onPutOnCredit"),
    "no standalone Put on credit button may remain in the rail (Nov 30)",
  );
  assert.ok(
    rail.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"') &&
      !rail.includes('className="mt-2 shrink-0 space-y-1"'),
    "the pay buttons pin to the rail bottom (Dec 2 ~15:11, owner: 'cash split wala button nechy e achaa lg raha tha jaha phly tha' — supersedes the Dec 2 spacing redesign's directly-below-Balance placement)",
  );
  // RAIL POLISH (owner Nov 29 ~05:16: "text left right top jura
  // jura sa ... conjusted sa"): the aside padding went p-1 (4px)
  // -> px-4 pt-3 pb-2 (16px sides / 12px top) so labels and
  // values no longer hug the panel edges.
  assert.ok(
    rail.includes('overflow-hidden rounded-[5px] bg-inset/40 px-4 pt-1 pb-1'),
    "the rail aside must run px-4 pt-3 pb-2 (rail polish Nov 29 — 16px side padding, 12px top; was p-1; Nov 30 ~23:12: desktop panel chrome back, pt-2 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
  // The Net Total band is a fixed py-1.5 now (28px number kept;
  // rail polish Nov 29 gave the band comfortable padding, was
  // py-[6px]; Dec 2 ~22:27: the F8 profit figure left the band,
  // so the py-[3px] profit-state switch is gone).
  assert.ok(
    // (Dec 3) Colour switches on the signed net; py-1 fixed.
    rail.includes("rounded-[5px] border px-3 py-1") &&
      rail.includes('"border-emerald-500/40 bg-emerald-500/10"') &&
      !rail.includes('? "py-[3px]" : "py-1.5"'),
    "the Net Total band must run a fixed py-1 (rail polish Nov 29; Dec 2 ~22:27 F8 moved below Balance; Dec 2 ~22:14 fit pass py-1.5 -> py-1)",
  );
});

// --- Round 2 (first staging drive, J3): the Add button was 48px
// (.retail-shell .btn-primary forces min-height 48px) while Cancel
// (btnGhostCls, min-h-10) was 40px — equal heights needed Cancel
// to grow to 48px. POPUP SWEEP (owner Nov 29 ~05:23: small
// Candela-like fonts in every counter popup): both buttons now
// use the local compact classes (panelPrimaryBtn / panelGhostBtn,
// py-1.5 text-xs) so they match at the compact height instead.
test("Add Customer footer: Add and Cancel share the compact height (popup sweep)", () => {
  // The popup is its own component file (185), so this checks it whole.
  assert.ok(
    addCustomerPopup.includes("`${panelPrimaryBtn} shrink-0 whitespace-nowrap`"),
    "the popup Add must use the compact primary class, nowrap + shrink-0",
  );
  assert.ok(
    addCustomerPopup.includes("`${panelGhostBtn} shrink-0 whitespace-nowrap`"),
    "the popup Cancel must use the compact ghost class so both footer buttons match",
  );
});
