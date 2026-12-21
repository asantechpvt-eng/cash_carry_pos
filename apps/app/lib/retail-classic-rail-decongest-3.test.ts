// Retail Classic rail de-congest ROUND 4 (Nov 23 2026): round 3's
// stretch funding broke the function bar — the root's 703px
// min-height overflowed its 640px overflow-hidden parent by 63px
// and the bar (Up / Down / F4 / Exit…) was laid out at y 732-768
// but never painted (probe-proven by elementFromPoint). Round 4
// funds the 30px pitch from WITHIN the parent instead: parent
// 8rem -> 7rem (+16px, measured slack), root gaps 4px -> 2px,
// header / bill-header / entry / strip / function-bar paddings
// tightened, NET TOTAL band 56 -> 40px (py-[6px], 28px number kept),
// Cash Paid h-8 -> h-7, scale box 32 -> 30px, buttons divider
// pt-2 -> pt-1. Every totals row is still min-h-[30px] with 12px
// text, hairlines separate the five groups, the rail defaults to
// 360px, and the bottom strip wraps at ANY width. The C1 fit
// (overBy 0 at 1366 + 1280) is re-proved by the drive, not here.
// The rail also re-clamps whenever its row resizes (sidebar
// open/close, viewport resize) — the mount-only clamp left the
// grid at 571px with the sidebar open at 1280. Source assertions
// in the KKR style.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const globals = read("../app/globals.css");

const railStart = classic.indexOf("<aside");
const railEnd = classic.indexOf("</aside>", railStart);
assert.ok(railStart > -1 && railEnd > railStart, "rail <aside> must exist");
const rail = classic.slice(railStart, railEnd);

// The row <div> that holds a given <dt> label (walk back from the label).
// Labels may sit on their own line inside a multi-line <dt> (Customer
// Discount carries a title attribute), so match with whitespace
// tolerance, like the round-2 dtClassOf helper. (Nov 30: the Net
// Total <dt> also carries the F8 profit <span> after its label, so
// the match runs lazily to the first </dt> — identical for every
// other label, whose </dt> follows immediately.)
const rowOf = (label: string) => {
  const m = new RegExp(`>\\s*${label}[\\s\\S]*?</dt>`).exec(rail);
  if (!m) return null;
  const rowStart = rail.lastIndexOf('<div className="flex', m.index);
  if (rowStart === -1) return null;
  return rail.slice(rowStart, m.index + m[0].length);
};

test("rail round 3: every totals row holds a 30px pitch (min-h-[30px], centred)", () => {
  // (Dec 2 ~22:14 Candela-fields fit pass: the rail gained
  // Candela's ticks + five fields + the F6/F8 figures, so the
  // totals pitch runs 34 -> 30px to keep the 1366/1280
  // no-scroll fit — supersedes the Nov 29 polish pitch where
  // they conflict; rows stay centred, hairlines unchanged.)
  for (const label of [
    "Gross Total",
    "Customer Discount",
    "Receipt Disc",
    "Net Gross Total",
    "Adjustment",
    "Cash Paid",
    "Balance",
  ]) {
    const row = rowOf(label);
    assert.ok(row !== null, `the ${label} row must exist`);
    assert.ok(row.includes("min-h-[30px]"), `the ${label} row must be min-h-[30px] (Dec 2 ~22:14 fit pass: 34 -> 30px pitch), got: ${row.slice(0, 120)}`);
    assert.ok(row.includes("items-center"), `the ${label} row must centre its content vertically`);
  }
  // Sales Tax uses a dynamic label ({gstLabel ?? "Sales Tax"}) — match
  // its row by the gstPaisa value instead.
  const gst = rail.indexOf("formatPaisa(gstPaisa)");
  assert.ok(gst > -1, "the Sales Tax value must exist");
  const gstRowStart = rail.lastIndexOf('<div className="flex', gst);
  const gstRow = rail.slice(gstRowStart, gst);
  assert.ok(gstRow.includes("min-h-[30px]"), "the Sales Tax row must be min-h-[30px] (Dec 2 ~22:14 fit pass)");
  // Net Total band: 28px number + py-1 padding (Dec 2 ~22:14 fit pass).
  const net = rowOf("Net Total");
  assert.ok(net !== null, "the Net Total row must exist");
  assert.ok(net.includes("min-h-[30px]"), "the Net Total band must be min-h-[30px] (Dec 2 ~22:14 fit pass)");
  assert.ok(net.includes("px-3 py-1"), "the Net Total band must run py-1 (Dec 2 ~22:14 fit pass; Nov 30 header-fields had py-1.5, 28px number kept)");
  // The pitch is the row height, not a gap utility — no space-y anywhere.
  assert.ok(!rail.includes("space-y-[2px]"), "no 2px space-y may remain in the rail");
});

test("rail round 3: hairlines separate the totals groups", () => {
  // Group 1 starts at the <dl>'s own top border; groups 2 and 4
  // open with a border-t on their first row; group 3 is the Net
  // Total band (emerald border). (Nov 27: the weighing-scale box
  // group was removed by owner order — four groups remain.)
  assert.ok(
    rail.includes('<dl className="mt-1 border-t border-line'),
    "group 1 (Gross / Customer Disc / Receipt Disc) opens at the <dl> hairline",
  );
  const netGross = rowOf("Net Gross Total");
  assert.ok(netGross !== null && netGross.includes("border-t border-line"), "group 2 (Net Gross / Adjustment / Sales Tax) must open with a hairline");
  assert.ok(
    !rail.includes("Weighing scale (serial)"),
    "the weighing-scale box group must be gone (Nov 27 owner order)",
  );
  const net = rowOf("Net Total");
  assert.ok(net !== null && net.includes("border-emerald-500/40"), "group 3 (NET TOTAL) keeps its emerald band border");
  const cash = rowOf("Cash Paid");
  assert.ok(cash !== null && cash.includes("border-t border-line"), "group 4 (Cash Paid / Balance) must open with a hairline");
});

test("rail round 3: Receipt Disc inputs roomy, Cash Paid h-8, 12px row text", () => {
  assert.ok(rail.includes("h-8 w-[72px]"), "the Receipt Disc % input must be h-8 and 72px wide (Dec 2 ~22:14 fit pass: h-9 -> h-8 in 30px rows)");
  assert.ok(rail.includes("h-8 w-[84px]"), "the Receipt Disc Rs input must be h-8 and 84px wide (Dec 2 ~22:14 fit pass)");
  assert.ok(rail.includes("h-8 w-[80px]"), "the Adjustment input must be h-8 (Dec 2 ~22:14 fit pass)");
  assert.ok(rail.includes("h-8 w-[150px]"), "the Cash Paid input must be h-8 (Dec 2 ~22:14 fit pass: rows are 30px now, so the 32px input fits the pitch)");
  assert.ok(
    rail.includes('<dl className="mt-1 border-t border-line text-xs leading-[20px]">'),
    "the totals rows must run 12px text (text-xs) — the air is padding, not font (Dec 3 premium pass: mt-1 air above the totals group)",
  );
  assert.ok(!rail.includes('text-sm leading-[18px]">'), "no 14px totals <dl> may remain");
});

test("rail round 3: default width 400px, reset respects the grid floor", () => {
  assert.ok(
    classic.includes("RAIL_WIDTH_DEFAULT = 400"),
    "the default rail width must be 400px (Dec 3: wider by default on the laptop)",
  );
  assert.ok(
    classic.includes("clampRailWidth(RAIL_WIDTH_DEFAULT, getMaxRailWidth())"),
    "reset must clamp the 400px default to the live ceiling (Dec 3: the ceiling leaves the grid its visible columns' true minimum — 512px for the default six — so the grid never clips a column)",
  );
  assert.ok(
    classic.includes('title="Reset totals panel width to default (400px)"'),
    "the reset button must say 400px",
  );
  assert.ok(
    classic.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"') &&
      !classic.includes('className="mt-2 shrink-0 space-y-1"'),
    "the pay buttons pin to the rail bottom (Dec 2 ~15:11, owner: 'cash split wala button nechy e achaa lg raha tha jaha phly tha' — supersedes the Dec 2 spacing redesign's directly-below-Balance placement; Dec 3 ~01:39: Print + Split + Cash in ONE line)",
  );
});

test("rail round 4: the rail re-clamps whenever its row resizes (sidebar open/close)", () => {
  // Round 3 clamped only once, on mount: it ran at 1366 (ceiling
  // 432, no clamp) and the later resize to 1280 kept the 360px rail,
  // and opening the sidebar (row 1220 -> 965) never re-clamped at
  // all — the grid fell to 571px (drive F6). A ResizeObserver on the
  // row must re-clamp on every width change, restoring the STORED
  // width when space allows (never persisting the clamp itself).
  assert.ok(
    classic.includes("new ResizeObserver(reclamp)"),
    "a ResizeObserver must watch the flex row and re-clamp the rail width on every resize",
  );
  assert.ok(
    classic.includes("ro.observe(row)"),
    "the observer must observe the rail row (railRowRef)",
  );
  assert.ok(
    classic.includes("setRailWidth(clampRailWidth(readRailWidth(), getMaxRailWidth()))"),
    "the re-clamp must restore the stored width clamped to the live ceiling (Dec 3: the ceiling leaves the grid its visible columns' true minimum)",
  );
  assert.ok(
    classic.includes("rowWidth - gridMinWidthRef.current - 34"),
    "the ceiling must subtract the full 34px overhead (two gap-3 + splitter) — round 3's 22 under-counted by 12px and left the grid 6px short at 1280",
  );
  assert.ok(
    !classic.includes("rowWidth - gridMinWidthRef.current - 22") &&
      !classic.includes("const GRID_MIN_WIDTH"),
    "the old 22px overhead and the fixed GRID_MIN_WIDTH floor must be gone (Dec 3: dynamic visible-columns floor)",
  );
});

test("rail round 4: height funding — root fits INSIDE the parent, never stretches past it", () => {
  assert.ok(
    classic.includes('className="classic-counter-root flex min-h-0 flex-1 flex-col gap-0.5 rounded-[8px] border border-line2 bg-panel shadow-sm"'),
    "the counter root must carry the classic-counter-root class with 2px gaps (was gap-1)",
  );
  // The round-3 stretch rule is GONE: a min-height past the parent's
  // overflow-hidden box clipped the function bar. globals.css must
  // carry no height rule for this class at all.
  assert.ok(
    !globals.includes("min-height: calc(100dvh - 65px);"),
    "the round-3 root stretch (100dvh - 65px = 703px) must be gone — it overflowed the 656px parent and clipped the function bar",
  );
  assert.ok(
    !globals.includes("margin-top: -16px;"),
    "the wrapper-padding breakout margins must be gone with the stretch",
  );
  assert.ok(
    globals.includes("Never stretch this root"),
    "globals.css must record the round-4 rule: the root never stretches past its parent",
  );
  // The funding trims are Classic-only and small: parent 8rem -> 7rem
  // (CounterApp), entry 38 -> 34px, bill header / strip py-1 -> py-0.5.
  // Rail polish Nov 29 took the parent to 6.5rem and the trims to
  // py-0 / 30px entry to fund the 34px rail pitch.
  const counterApp = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(
    counterApp.includes("lg:h-[calc(100dvh-5.5rem)]"),
    "the Classic container must be 100dvh-5.5rem (was 8rem, then 7rem, 6.5rem — compact retail header Nov 30 freed 16px of shell height for the counter; the wrapper still ends inside the 768 viewport)",
  );
  assert.ok(
    classic.includes('className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#414b58]'),
    "the back arrow is a 24px navy rounded-md button with an SVG chevron (Dec 3 owner order: better design)",
  );
  assert.ok(
    classic.includes('className="relative border-b border-line px-3 py-0.5"'),
    "the entry row section must run py-0.5 (was py-1, then py-0.5; rail polish Nov 29 took it to py-0 to fund the rail) — 5px radius Nov 29; panel border/bg/shadow restored (defined box, still 5px); Nov 30 ~23:12: desktop panel chrome back, py-1 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged; Dec 3 search-height: py-1 -> py-0.5 funds 4 of the 6 extra px of the 40px entry row",
  );
  assert.ok(
    classic.includes("height: 40, minHeight: 40"),
    "the entry inputs must be 40px tall (rail polish Nov 29: 32 -> 30 funds the 34px rail pitch; Dec 3 owner order: the whole entry row uniform at 40px — \"search field ki height thori c or bre honi chahye\")",
  );
});

test("rail round 3: ONE strip — print group flows inline (Nov 30 merge)", () => {
  assert.ok(
    classic.includes('<div className="flex flex-nowrap items-center gap-x-3">') &&
      !classic.includes("basis-full flex-wrap items-center gap-x-4"),
    "the print group flows inline in the one merged strip, nowrap (Nov 30 merge; Dec 13 owner: bottom bar set on every screen, never wrap/scatter)",
  );
  assert.ok(
    !classic.includes('className="flex min-w-[190px] flex-1 items-center gap-1.5"'),
    "Comments must keep its 190px minimum",
  );
  assert.ok(
    !classic.includes('className="flex min-w-[330px] flex-1 items-center gap-1.5"'),
    "Additional Comments must keep its proven 330px minimum (the brief's 310px was 1px short — drive K3/K8)",
  );
  assert.ok(
    !classic.includes('placeholder="Add note on bill..."') &&
      !classic.includes('placeholder="More notes for the receipt..."'),
    "comment inputs removed from the Classic strip Nov 30 ~19:03 (owner order)",
  );
});
