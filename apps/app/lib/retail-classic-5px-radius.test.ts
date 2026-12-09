// Nov 29, 2026 — owner order (live cashcarry Classic screenshot):
// "warper to abe b h or fiell k border radieus b wasy e hn mn kaha
// tha 5px krny hn hr button or hr feild ka border radius" +
// "bar code ki field choti kro bar code ki fiald bht lmbi h" +
// "classic m cnadela type look ni bnai apny abe b" — the wrapper
// is still there and the fields' border radius is unchanged; he
// had ordered 5px border radius on EVERY button and EVERY field.
// The Candela-type LOOK on top of the C1 structure: flat fields
// directly on the surface (wrapper flattened, no box-in-box, no
// pill backgrounds), a flat dense grid with zebra rows, header
// text vertically centred, barcode field compact. Colorscheme
// stays AsanTech. Classic only; Cards/List untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const globals = read("../app/globals.css");
const ui = read("../app/components/ui.tsx");
const billSearch = read("../app/retail/counter/BillSearchScreen.tsx");

// --- 5px on every button and field ------------------------------
test("5px radius: the Classic-scoped CSS rule covers every button/field", () => {
  assert.ok(
    globals.includes(
      ".classic-counter-root button,\n.classic-counter-root input,\n.classic-counter-root select,\n.classic-counter-root textarea {\n  border-radius: 5px;\n  border-width: 1px;\n  border-style: solid;\n  border-color: var(--color-line3);\n}",
    ),
    "globals.css must carry the Classic-scoped 5px rule for buttons/inputs/selects/textareas — radius 5px AND a clear 1px solid line3 border (Nov 29 ~01:30 owner complaint: the flattened look washed out in the light theme, \"sari bordering khrm kr di h\")",
  );
  assert.ok(
    ui.includes('"mt-1 w-full rounded-xl border border-line bg-inset'),
    "the shared inputCls stays rounded-xl — the 10px standard is untouched for every other screen (the scope is Classic-only)",
  );
});

test("5px radius: non-form elements carry rounded-[5px] in their own classes", () => {
  for (const needle of [
    // (Dec 3) The Net Total band's colour switches emerald/red on
    // the signed net — the 5px radius + emerald state stay.
    // (Dec 6, Alkareem branding) The positive state's emerald
    // literals moved into the .net-total-band class (brand vars
    // with the same emerald defaults) — the surface is the class.
    "rounded-[5px] border px-3 py-1",
    '"net-total-band"',
    'className="my-4 w-[min(1100px,96vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"',
  ]) {
    assert.ok(
      classic.includes(needle) || billSearch.includes(needle),
      `missing 5px surface: ${needle}`,
    );
  }
  assert.ok(
    !classic.includes("rounded-2xl"),
    "no 10px panel radius may remain anywhere in Classic",
  );
});

// --- Desktop panels, bordered fields (Nov 29 + Nov 30 orders) --
// Nov 29 ~01:30 the owner rejected a sweep that removed ALL
// bordering ("sari bordering khrm kr di") — fields must stay
// clearly bordered. Nov 30 ~18:51 he ordered the SECTION panels
// flat ("box k and box wala scene ni chahye") — then Nov 30
// ~23:12, seeing the live result, he reversed it ("apny
// bordering bilkul khtm kr di h … desktop app ka classic view
// dakho wesa bnao"): the strips / entry row / grid container /
// rail / bottom strip carry the desktop-app Classic panel
// chrome again — one clear 1px line2 border + panel bg +
// subtle shadow per panel, 5px radius, no nested double-boxes;
// every field and button keeps its 1px line3 border.
// (SUPERSEDED Dec 1, design train: on the owner's screen the
// per-panel borders still read as box-in-box ("phr box k andr
// box wala scene kr dia h", Dec 1 ~03:16). The desktop Classic
// is ONE card containing the whole counter — the root now
// carries the only border + card bg + shadow, the strips carry
// hairline dividers, the grid + rail a subtle tint. Fields keep
// their borders exactly as Nov 29 ordered.)
test("desktop panels: ONE card root, divider strips, fields keep their borders", () => {
  for (const panel of [
    'className="classic-counter-root flex min-h-0 flex-1 flex-col gap-0.5 rounded-[8px] border border-line2 bg-panel shadow-sm"',
    // (Dec 2 ~22:31, owner order) The top bar strip
    // ("flex items-center justify-between gap-3 border-b
    // border-line px-4 py-0") is REMOVED — its className is
    // pinned ABSENT in the gone list below.
    'className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1 text-xs"',
    '<section className="relative border-b border-line px-3 py-0.5">',
    'className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[5px] bg-inset/40"',
    'className="flex shrink-0 flex-col gap-0 overflow-hidden rounded-[5px] bg-inset/40 px-4 pt-1 pb-1"',
    'className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-line py-0 pl-24 pr-2 text-xs min-[1700px]:gap-x-5"',
    'className="flex flex-wrap items-center gap-1.5 min-[1400px]:gap-2"',
  ]) {
    assert.ok(classic.includes(panel), `section must sit in the one card: ${panel}`);
  }
  // The per-panel bordered forms (Nov 30) and the old heavy/flat
  // forms stay gone — ONE level of definition.
  for (const gone of [
    // (Dec 2 ~22:31, owner order) the top bar itself is gone.
    'className="flex items-center justify-between gap-3 border-b border-line px-4 py-0"',
    'className="flex items-center justify-between gap-3 rounded-[5px] border border-line2 bg-panel px-4 py-0 shadow-sm"',
    'className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[5px] border border-line2 bg-panel px-4 py-1 text-xs shadow-sm"',
    '<section className="relative rounded-[5px] border border-line2 bg-panel px-4 py-1 shadow-sm">',
    'className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[5px] border border-line2 bg-panel shadow-sm"',
    'className="flex shrink-0 flex-col gap-0 overflow-hidden rounded-[5px] border border-line2 bg-panel px-4 pt-2 pb-1.5 shadow-sm"',
    'className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[5px] border border-line2 bg-panel py-0 pl-28 pr-3 text-xs shadow-sm min-[1400px]:gap-x-5"',
    'className="flex items-center justify-between gap-3 px-4 py-0"',
    'className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-xs"',
    '<section className="relative px-4 py-1.5">',
    'className="flex min-w-0 flex-1 flex-col overflow-hidden"',
    'className="flex shrink-0 flex-col gap-0 overflow-hidden px-4 pt-3 pb-1.5"',
    'className="flex flex-wrap items-center gap-x-5 gap-y-1 py-0 pl-28 pr-3 text-xs"',
    "rounded-[5px] border border-line bg-panel px-4 py-0 shadow-md",
    "rounded-[5px] border border-line bg-panel px-3 py-0 text-xs shadow-md",
    "relative rounded-[5px] border border-line bg-panel px-4 py-1.5 shadow-md",
    "overflow-hidden rounded-[5px] border border-line bg-panel shadow-md",
    "overflow-hidden rounded-[5px] border border-line bg-panel px-4 pt-3 pb-1.5 shadow-md",
    "rounded-[5px] border border-line bg-panel py-0 pl-28 pr-3 shadow-md",
    "rounded-2xl border border-line bg-panel px-2 py-0 shadow-md",
    "rounded-2xl border border-line bg-panel px-3 py-0.5 text-xs shadow-md",
    "relative rounded-2xl border border-line bg-panel px-3 py-0.5 shadow-md",
    "overflow-hidden rounded-2xl border border-line bg-panel shadow-md",
    "overflow-hidden rounded-2xl border border-line bg-panel p-1 shadow-md",
    "rounded-2xl border border-line bg-panel py-0.5 pl-28 pr-3 shadow-md",
  ]) {
    assert.ok(!classic.includes(gone), `per-panel/flat/heavy section form must stay gone: ${gone}`);
  }
  // Fields and control groups KEEP their borders (Nov 29 order).
  for (const kept of [
    "rounded-[5px] border border-line bg-inset p-0 shadow-sm",
    "rounded-[5px] border border-line bg-panel p-0.5 shadow-sm",
  ]) {
    assert.ok(classic.includes(kept), `control-group bordering stays: ${kept}`);
  }
});

// --- One merged entry field takes the flex share (Dec 2) ----------
test("entry row: one merged entry field keeps the flex share", () => {
  assert.ok(
    classic.includes('className={`${inputCls} counter-entry-focus min-w-0 flex-1`}') &&
      classic.includes('placeholder="Scan barcode or search by name"'),
    "the ONE merged entry field (Dec 2 owner order) takes the flex share — barcode scans and name search share it",
  );
  assert.ok(
    !classic.includes("width: 250, height: 30") &&
      !classic.includes('placeholder="Scan or type barcode"') &&
      !classic.includes('placeholder="Name or code"'),
    "the old fixed-250px Barcode field and the separate Name/Code field are gone (merged Dec 2)",
  );
});

// --- Candela grid: zebra rows ------------------------------------
test("grid: zebra rows on odd lines, selection still wins", () => {
  assert.ok(
    classic.includes('lineIndex % 2 === 1') &&
      classic.includes('"bg-inset/40 hover:bg-raised/60"'),
    "odd bill lines carry the zebra tint (hover still applies)",
  );
  assert.ok(
    classic.includes('selected\n                        ? "bg-sky-500/[0.07]"'),
    "the selected line keeps its sky tint over the zebra",
  );
});

// --- Header strip text vertically centred ------------------------
test("header strip: field rows centre vertically, not baseline", () => {
  assert.ok(
    classic.includes('<p className="flex shrink-0 items-center gap-2">\n          <span className="text-muted">Salesperson</span>'),
    "Salesperson row centres vertically",
  );
  assert.ok(
    !classic.includes('<p className="flex shrink-0 items-baseline gap-1.5">'),
    "no header-strip field row may sit on the baseline (text stuck to the top)",
  );
});
