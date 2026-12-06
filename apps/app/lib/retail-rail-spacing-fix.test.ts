// Retail rail spacing redesign (Dec 2 2026, owner live screenshots
// after rail-premium shipped: "site cart m yrrr phr chezain jur gai
// hn" + "site cart dakhio kitna bura lg raha yrrr plzzz
// professional bnao candela ki trha"). The side cart becomes ONE
// compact professional totals block, Candela-style:
//   - the Pay row position: the spacing redesign moved it
//     DIRECTLY below Balance (top-anchored, flex-1 dropped) to
//     kill the void — SUPERSEDED Dec 2 ~15:11 (owner: "cash split
//     wala button nechy e achaa lg raha tha jaha phly tha"): the
//     Pay row pins back to the rail BOTTOM (mt-auto, scroll area
//     flex-1 again), spare space between Balance and the buttons;
//     the buttons (outside the scroll area, shrink-0) stay
//     visible in every state;
//   - input rows carry py-[3px] so the 36px (Classic h-9) / ~42px
//     (Cards inputCls) inputs have 3px of air above and below
//     instead of filling their rows edge-to-edge (the "glued"
//     look); text rows keep their 34px / 32px pitch;
//     (Dec 2 ~22:14 Candela-fields fit pass: the Classic rail
//     gained Candela's ticks + five fields + the F6/F8 figures,
//     so its totals run one step compact — 30px pitch, h-8
//     inputs, py-[2px] air — to keep the 1366/1280 no-scroll
//     fit. Cards (scrolling page) keeps py-[3px] / 32px.)
//   - Receipt Disc / Coupon (Classic) and Discount / Coupon
//     (Cards) inputs sit 10px apart (gap-2.5, was 6px gap-1.5)
//     and shrink gracefully (min-w-0) at narrow rail widths
//     instead of clipping the figure-column slot (rail-premium's
//     280px flag).
// Presentation only — zero-hide rows, the figure column, the dedup
// rule, the F8 band, Change 15px and every keyboard leg are
// untouched (pinned separately). Source assertions in the KKR
// style.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

test("rail spacing: Classic pay row pins to the rail bottom (Dec 2 ~15:11 owner order)", () => {
  assert.ok(
    classic.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"'),
    "the Pay row must pin to the rail bottom (mt-auto, shrink-0) — owner Dec 2 ~15:11: 'cash split wala button nechy e achaa lg raha tha jaha phly tha'",
  );
  assert.ok(
    !classic.includes('className="mt-2 shrink-0 space-y-1"'),
    "the spacing redesign's directly-below-Balance pay block must be gone (superseded by the owner's later order)",
  );
  assert.ok(
    classic.includes('className="flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto"') &&
      !classic.includes('className="flex min-h-0 flex-col gap-0 overflow-y-auto"'),
    "the scroll area must stretch (flex-1) so mt-auto pins the buttons to the bottom, keeping min-h-0 + overflow-y-auto",
  );
  // The pay block stays OUTSIDE the scroll area: the Cash button
  // renders after the scroll div closes (source order check).
  const scrollClose = classic.indexOf('className="mt-auto shrink-0 border-t border-line pt-1.5"');
  const cashBtn = classic.indexOf("onClick={onCashPay}");
  assert.ok(
    scrollClose > -1 && cashBtn > scrollClose,
    "the Cash button must live in the pay block below the scroll area (always visible)",
  );
});

test("rail spacing: Classic input rows have air (py-[2px], Dec 2 ~22:14 fit pass)", () => {
  for (const label of ["Receipt Disc", "Coupon", "Adjustment", "Cash Paid", "Redeem points"]) {
    const i = classic.indexOf(`>${label}</dt>`);
    assert.ok(i > -1, `the ${label} row must exist`);
    const rowStart = classic.lastIndexOf("<div", i);
    const row = classic.slice(rowStart, i);
    assert.ok(
      row.includes("py-[2px]"),
      `the ${label} input row must carry py-[2px] so its 32px input has air (Dec 2 ~22:14 Candela-fields fit pass: py-[3px]/h-9 -> py-[2px]/h-8), got: ${row.slice(0, 160)}`,
    );
    assert.ok(
      row.includes("min-h-[30px]"),
      `the ${label} row keeps the 30px pitch floor (Dec 2 ~22:14 fit pass: 34 -> 30px)`,
    );
  }
});

test("rail spacing: Classic Receipt Disc + Coupon inputs are separated and shrinkable", () => {
  const dds = classic.match(/className="flex min-w-0 items-center gap-2\.5"/g) ?? [];
  assert.ok(
    dds.length >= 2,
    `Receipt Disc + Coupon dd must run gap-2.5 with min-w-0, found ${dds.length}`,
  );
  assert.ok(
    classic.includes("h-8 w-[72px] min-w-0") && classic.includes("h-8 w-[84px] min-w-0"),
    "the Receipt Disc % / Rs inputs keep their widths but can shrink (min-w-0) at narrow rails (Dec 2 ~22:14 fit pass: h-9 -> h-8)",
  );
  assert.ok(
    classic.includes("h-8 w-[110px] min-w-0"),
    "the Coupon code input can shrink at narrow rails",
  );
  // The figure slots stay reserved + shrink-0 (the one figure column).
  const slots = classic.match(/min-w-\[64px\] shrink-0/g) ?? [];
  assert.ok(slots.length >= 2, `figure slots must stay shrink-0, found ${slots.length}`);
  assert.ok(
    !classic.includes('<dd className="flex items-center gap-1.5">'),
    "the old glued 6px-gap dd must be gone from the Classic rail",
  );
});

test("rail spacing: Cards input rows have air and separated figure slots", () => {
  for (const label of ["Discount", "Coupon", "Redeem points"]) {
    // The Discount dt wraps its label on its own line (mode toggle
    // follows); Coupon / Redeem points are inline.
    const i =
      label === "Discount"
        ? counterApp.indexOf('<dt className="text-muted">\n                Discount')
        : counterApp.indexOf(`>${label}</dt>`);
    assert.ok(i > -1, `the Cards ${label} row must exist`);
    const rowStart = counterApp.lastIndexOf("<div", i);
    const row = counterApp.slice(rowStart, i);
    assert.ok(
      row.includes("py-[3px]") && row.includes("min-h-[32px]"),
      `the Cards ${label} row must carry py-[3px] inside the 32px rhythm, got: ${row.slice(0, 160)}`,
    );
  }
  const dds = counterApp.match(/className="flex min-w-0 items-center gap-2\.5"/g) ?? [];
  assert.ok(dds.length >= 2, `Cards Discount + Coupon dd must run gap-2.5, found ${dds.length}`);
  const shrinkInputs = counterApp.match(/className=\{`\$\{inputCls\} min-w-0`\}/g) ?? [];
  assert.ok(
    shrinkInputs.length >= 2,
    `Cards Discount + Coupon inputs must be shrinkable (min-w-0), found ${shrinkInputs.length}`,
  );
  assert.ok(
    !counterApp.includes('<dd className="flex items-center gap-1.5">'),
    "the old glued 6px-gap dd must be gone from the Cards totals",
  );
});

test("rail spacing: rail-premium wins survive the redesign", () => {
  // Zero-hide rows, dedup, F8 figures — pinned in detail by
  // retail-rail-premium.test.ts; spot-check the load-bearing ones.
  assert.ok(classic.includes("{customerDiscPaisa > 0 && ("), "Customer Discount zero-hide survives");
  assert.ok(classic.includes("{gstPaisa > 0 && ("), "Sales Tax zero-hide survives");
  assert.ok(
    classic.includes("const showGrossTotal = subtotal !== total || netGrossPaisa !== subtotal;"),
    "the dedup rule survives",
  );
  assert.ok(classic.includes("{formatPaisa(total)}"), "NET TOTAL still renders the payable");
  assert.ok(counterApp.includes("{formatPaisa(netPayable)}"), "Cards Total Amount still renders the payable");
  assert.ok(
    classic.includes('aria-label="Bill discount in percent"') &&
      classic.includes('aria-label="Cash paid in rupees"') &&
      counterApp.includes('aria-label="Gift coupon code"'),
    "the keyboard-legged inputs keep their identities (refs/handlers untouched)",
  );
});
