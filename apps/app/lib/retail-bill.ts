// Retail bill line ordering (Retail POS, Oct 2026) — the tally
// rule the owner asked for, in one pure place behind the Counter's
// bill state:
//
//   - A NEW line (scan, card click, list Add) is
//     appended at the BOTTOM of the bill.
//   - Adding a product+unit that is ALREADY in the bill increases
//     its quantity and MOVES the line to the bottom — the most
//     recently scanned / touched line is always last, so the
//     cashier can tally bags against the slip top-to-bottom.
//   - Quantity-stepper edits and line removal (updateBillLineQty)
//     never reorder the other lines.
//
// Every add path on the counter funnels through addBillLine, so
// the rule holds identically for the barcode scanner, the search
// box, the card grid and the list view (a card/list click adds
// 1 base unit directly — no dialog since Nov 2026).

export interface BillLineIdentity {
  key: string;
  productId: string;
  unitId: string | null;
  qty: number;
  /** (188, Candela D3/I3) Per-line salesperson (SP Code). Part of
   *  the merge identity: a scan merges only into a line carrying
   *  the SAME salesperson (both none, or the same id), so qty is
   *  never silently attributed to another salesperson. Absent
   *  (old held bills, item-wise OFF) reads as none — the merge
   *  rule is then exactly the pre-188 one. */
  salespersonId?: string | null;
  /** Line ka apna rate mode (owner Dec 16): wholesale line retail
   *  add se merge nahi hoti, apna mode preserve rehta hai. */
  rateMode?: "retail" | "wholesale";
  /** Unit price paisa — same price across rate modes merges
   *  (qty barhe, net exact); different price stays separate. */
  unitPricePaisa?: number;
  /** Net unit price after Default/manual discount — retail
   *  Rs 220 − Rs 20 discount = Rs 200 net; wholesale typed
   *  Rs 200 is the SAME net, so qty merges dono taraf. */
  netUnitPricePaisa?: number;
  /** Typed price override (wholesale price / grid Rate edit).
   *  Cross-mode same-net merge par incoming ka override hi
   *  rehta hai — wholesale typed Rs 200 merge ho to line
   *  Rs 200 wholesale (DISC 0), retail wapas add ho to
   *  override clear aur Default Discount restore. */
  priceOverridePaisa?: number | null;
  /** Manual/markdown Dis% — cross-mode merge par incoming
   *  ka, taake net exact rahe (purana manual % nayi price
   *  par dobara discount na de). */
  discountPercent?: number;
}

function sameNetPrice(
  a: BillLineIdentity,
  b: BillLineIdentity,
): boolean {
  const an = a.netUnitPricePaisa ?? a.unitPricePaisa;
  const bn = b.netUnitPricePaisa ?? b.unitPricePaisa;
  return an !== undefined && bn !== undefined && an === bn;
}

export const roundQty = (qty: number) => Math.round(qty * 1000) / 1000;

/** (Dec 30, 2026 — owner video: grid QTY "0.250" type karne par
 *  field 0.2 par atak gaya, teesra decimal andar nahi gaya aur
 *  total adhoori miqdar par bana) The text a qty box may hold
 *  while typing: an optional sign (return lines), digits, and
 *  ONE dot with AT MOST 3 decimal places — the 3dp the quantity
 *  columns store (numeric(14,3)). Half-typed shapes ("" / "-" /
 *  "." / "0.") are allowed so the cashier can keep typing; a
 *  4th decimal digit is refused at the keystroke, so the typed
 *  quantity is NEVER silently rounded or truncated into a
 *  different quantity later — what is typed is exactly what
 *  commits, displays, prints and deducts from stock. */
export function isQtyTextAllowed(
  text: string,
  allowNegative: boolean,
): boolean {
  return allowNegative
    ? /^-?\d*(\.\d{0,3})?$/.test(text)
    : /^\d*(\.\d{0,3})?$/.test(text);
}

/** The quantity a qty box's current text commits: a complete
 *  number only (half-typed shapes commit nothing yet). Zero is
 *  the caller's deliberate-remove signal, exactly as before. */
export function qtyFromText(text: string): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export interface AddBillLineOptions {
  /** (190, Candela D13 "Distinct Item") When true, an add NEVER
   *  merges: every scan starts its own line, even when the same
   *  product+unit+salesperson is already on the bill. Default
   *  false = the merge rule below (today's behaviour). The
   *  identity fields are untouched either way — a separate line
   *  still carries its own unit and salesperson. */
  separatePerScan?: boolean;
}

/** Add `incoming` to the bill under the scan-order tally rule.
 *  A product+unit already present merges into its line (quantities
 *  add, the EXISTING line object and key survive — only its qty
 *  grows) and the merged line moves to the bottom. A new
 *  product+unit appends at the bottom. The incoming line's own
 *  price is only used when it becomes a new line; a merge keeps
 *  the price the bill already carries (the counter reprices the
 *  whole bill on rate changes anyway). (188) The per-line
 *  salesperson is part of the identity (see BillLineIdentity).
 *  (190, Candela D13) With `separatePerScan` the merge never
 *  happens — the incoming line always appends as its own line. */
export function addBillLine<T extends BillLineIdentity>(
  lines: readonly T[],
  incoming: T,
  opts?: AddBillLineOptions,
): T[] {
  if (opts?.separatePerScan) return [...lines, incoming];
  const sameItem = (l: T) =>
    l.productId === incoming.productId &&
    l.unitId === incoming.unitId &&
    (l.salespersonId ?? null) === (incoming.salespersonId ?? null);
  // Merge PER MODE pehle (owner Dec 16): wholesale add hamesha
  // wholesale line mein, retail add retail line mein — bill par
  // dono mode ki lines hon to pehli milne wali cross-mode line
  // qty nahi kha sakti (retail line ka DISC wholesale add se
  // barh jata tha). Cross-mode same-net merge sirf tab, jab
  // apne mode ki line bill par hai hi nahi.
  let idx = lines.findIndex(
    (l) =>
      sameItem(l) &&
      (l.rateMode ?? "retail") === (incoming.rateMode ?? "retail"),
  );
  if (idx === -1) {
    idx = lines.findIndex(
      (l) =>
        sameItem(l) &&
        // Wholesale typed phir retail same item (owner Dec 16):
        // price bilkul same ho to qty merge, net exact wahi.
        // Price alag ho to separate line (warning counter par),
        // net kabhi average/reprice se nahi bigrega.
        sameNetPrice(l, incoming) &&
        l.qty > 0 &&
        incoming.qty > 0,
    );
  }
  if (idx === -1) return [...lines, incoming];
  const existing = lines[idx];
  const mergedQty = roundQty(existing.qty + incoming.qty);
  // (Dec 3, negative-qty returns) A merge that lands exactly on
  // zero cancels the line out — scanning a return line's product
  // back (or returning a sold line in full) removes it rather
  // than leaving a dead zero line on the bill.
  if (mergedQty === 0) {
    return [...lines.slice(0, idx), ...lines.slice(idx + 1)];
  }
  // Cross-mode same-net merge (owner Dec 16, 220 qty3 disc60):
  // retail line (220 − 20 Default Discount = 200 net) mein
  // wholesale typed 200 add ho to qty merge hoti thi lekin
  // line retail hi rehti thi — DISC 20×3 = 60 wholesale par
  // bhi dikhta tha. Net same hai, is liye merged line
  // INCOMING mode/price leti hai: wholesale par price 200
  // DISC 0, retail wapas add ho to price 220 aur Default
  // Discount restore — dono taraf net exact wahi. Same-mode
  // merge purani line bilkul waisi (override/Dis% preserve).
  const crossMode =
    (existing.rateMode ?? "retail") !== (incoming.rateMode ?? "retail");
  const merged: T = crossMode
    ? {
        ...existing,
        qty: mergedQty,
        rateMode: incoming.rateMode ?? "retail",
        unitPricePaisa: incoming.unitPricePaisa ?? existing.unitPricePaisa,
        netUnitPricePaisa:
          incoming.netUnitPricePaisa ?? existing.netUnitPricePaisa,
        priceOverridePaisa:
          incoming.priceOverridePaisa !== undefined
            ? incoming.priceOverridePaisa
            : existing.priceOverridePaisa,
        discountPercent:
          incoming.discountPercent !== undefined
            ? incoming.discountPercent
            : existing.discountPercent,
      }
    : { ...existing, qty: mergedQty };
  return [...lines.slice(0, idx), ...lines.slice(idx + 1), merged];
}

/** Existing same item+unit line at a DIFFERENT price/rate mode —
 *  counter warning ke liye: duplicate line alag rahegi taake net
 *  exact rahe (wholesale 800 + retail 1000 = 1800, average nahi). */
export function duplicateRateLine<T extends BillLineIdentity>(
  lines: readonly T[],
  incoming: T,
): T | null {
  if (incoming.qty <= 0) return null;
  return (
    lines.find(
      (l) =>
        l.productId === incoming.productId &&
        l.unitId === incoming.unitId &&
        (l.salespersonId ?? null) === (incoming.salespersonId ?? null) &&
        l.qty > 0 &&
        !sameNetPrice(l, incoming) &&
        ((l.rateMode ?? "retail") !== (incoming.rateMode ?? "retail") ||
          (l.unitPricePaisa !== undefined &&
            incoming.unitPricePaisa !== undefined &&
            l.unitPricePaisa !== incoming.unitPricePaisa)),
    ) ?? null
  );
}

/** Set one line's quantity from the stepper / qty field. A qty of
 *  zero or non-finite REMOVES the line. (Dec 3, owner order:
 *  "quantity mn minus likh sku or minus sy us item ki return add
 *  ho jay" — a NEGATIVE qty keeps the line as a RETURN line on
 *  the same bill, the exchange / replace flow: its total
 *  subtracts from the bill and the stock comes back at checkout.
 *  The counter sends it as a bill return, never as a negative
 *  sale item — the sale stores positive lines only, exactly as
 *  the mixed-bill rule (189) already does.) Either way the
 *  remaining lines keep their exact order — a tally in progress
 *  is never reshuffled by an edit. */
export function updateBillLineQty<T extends BillLineIdentity>(
  lines: readonly T[],
  key: string,
  qty: number,
): T[] {
  if (!Number.isFinite(qty) || qty === 0) {
    return lines.filter((l) => l.key !== key);
  }
  const rounded = roundQty(qty);
  if (rounded === 0) {
    return lines.filter((l) => l.key !== key);
  }
  return lines.map((l) => (l.key === key ? { ...l, qty: rounded } : l));
}

// ---------------------------------------------------------------------------
// Unit conversion + sell-by-amount (Candela completion T1, Nov 30
// 2026). Bill lines already carry unitId and decimal quantities
// end-to-end; these two pure helpers are the maths the counter's
// unit picker and Amount field run on. Stock always deducts in
// base units server-side (qty x factor_to_base), so a unit change
// keeps the BASE quantity constant and only re-expresses it.
// ---------------------------------------------------------------------------

/** Re-express a line quantity in a different unit of the same
 *  product, keeping the base-unit quantity constant: 10 kg
 *  (factor 1) -> 2 x 5kg Bag (factor 5). Rounded to the 3dp the
 *  columns store. A non-positive factor on either side (corrupt
 *  catalog data) leaves the quantity untouched rather than
 *  inventing one. */
export function convertLineUnitQty(
  qty: number,
  fromFactorToBase: number,
  toFactorToBase: number,
): number {
  if (
    !Number.isFinite(qty) ||
    !Number.isFinite(fromFactorToBase) ||
    !Number.isFinite(toFactorToBase) ||
    fromFactorToBase <= 0 ||
    toFactorToBase <= 0
  ) {
    return qty;
  }
  return roundQty((qty * fromFactorToBase) / toFactorToBase);
}

/** Sell-by-amount ("50 ki cheeni"): the quantity a typed rupee
 *  amount buys at the line's rate — amount / rate, rounded to
 *  3dp (the scale's gram precision). The line total then comes
 *  from the standard qty x rate checkout maths, so it can land
 *  a paisa or two off the typed amount when the division does
 *  not come out even at 3dp (Rs 50 at Rs 145/kg = 0.345 kg =
 *  Rs 50.03) — the same rounding a real scale produces. Null
 *  when the amount or rate cannot produce a quantity. */
export function qtyFromAmountPaisa(
  amountPaisa: number,
  unitPricePaisa: number,
): number | null {
  if (
    !Number.isFinite(amountPaisa) ||
    !Number.isFinite(unitPricePaisa) ||
    amountPaisa <= 0 ||
    unitPricePaisa <= 0
  ) {
    return null;
  }
  const qty = roundQty(amountPaisa / unitPricePaisa);
  return qty > 0 ? qty : null;
}

/** Total units in the bill — the "N Items" tally a cashier counts
 *  bags against (the sum of quantities, not the line count). */
export function totalBillUnits(
  lines: readonly { qty: number }[],
): number {
  return roundQty(lines.reduce((a, l) => a + l.qty, 0));
}

/** Display form for a bill quantity: whole numbers stay whole
 *  ("9"), weighted quantities keep their decimals without float
 *  noise ("2.5"). */
export function formatBillQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(roundQty(qty));
}

// ---------------------------------------------------------------------------
// Bill-level discount (Xona parity, Phase 2) — the discount the
// counter already carried was rupees-only. The same discount now
// takes a mode: a fixed rupees amount, or a percent of the
// subtotal. Either way the result is integer paisa, clamped so it
// can never exceed the subtotal and never go below zero; the server
// still receives one discountPaisa and re-clamps it the same way,
// so the preview and the stored bill agree. Percent input is
// clamped to 0–100; a non-numeric input discounts nothing.
// ---------------------------------------------------------------------------

export type BillDiscountMode = "rupees" | "percent";

/** Parse the discount the cashier typed: rupees are parsed as
 *  money (rupeesToPaisa, null on garbage); percent is a plain
 *  number 0–100. Returns null when the input is not a usable
 *  discount — the bill then carries no discount. */
export function parseBillDiscountInput(
  mode: BillDiscountMode,
  input: string,
  rupeesToPaisaFn: (value: unknown) => number | null,
): number | null {
  if (mode === "rupees") return rupeesToPaisaFn(input);
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(n, 100);
}

/** The bill discount in integer paisa. Percent is computed on the
 *  percent base and rounded to the nearest paisa; rupees pass
 *  through (already integer paisa). The result is clamped to
 *  [0, subtotal] — a discount can never make a bill negative.
 *
 *  (Dec 3, owner: "% allowed m off kia tha but phr b lga") The
 *  rail's "% Age Allowed" tick gates EVERY percentage discount:
 *  with `percentAllowed` false a percent-mode discount is 0,
 *  exactly like the customer % gate — a flat rupees discount is
 *  untouched (Candela: % Age gates percentage only). Absent/true
 *  keeps today's behaviour for older callers.
 *
 *  (Audit fix, Dec 6, 2026 — owner: "to ap b net pr lgao phr")
 *  The Receipt % applies on the NET after line-level discounts
 *  (manual Dis% AND scheme / Default Discount), Candela-matching
 *  — NOT on the gross. Callers pass that net as `percentBasePaisa`
 *  (see receiptPercentBasePaisa); absent, the percent falls back
 *  to the subtotal exactly as before. The flat rupees discount
 *  and its clamp are untouched. */
export function computeBillDiscountPaisa(args: {
  subtotalPaisa: number;
  /** Percent mode only: the base the percent applies on — the
   *  discountable net after line + scheme discounts. Absent =
   *  the subtotal (pre-Dec-6 behaviour). */
  percentBasePaisa?: number;
  mode: BillDiscountMode;
  /** Rupees mode: integer paisa (null = no discount). Percent mode:
   *  the percent number 0–100 (null = no discount). */
  value: number | null;
  /** "% Age Allowed" on this bill. Only consulted in percent mode. */
  percentAllowed?: boolean;
}): number {
  if (args.value === null || args.subtotalPaisa <= 0) return 0;
  if (args.mode === "percent") {
    if (args.percentAllowed === false) return 0;
    const base = Math.max(args.percentBasePaisa ?? args.subtotalPaisa, 0);
    return Math.min(
      Math.round((base * args.value) / 100),
      args.subtotalPaisa,
    );
  }
  // A flat rupees discount also cannot exceed what is left on the
  // discountable lines after their line and scheme discounts (the
  // percent base): typed above that, the payable would go negative
  // on screen while the stored discount clamped to the gross.
  return Math.min(
    Math.max(args.value, 0),
    args.subtotalPaisa,
    Math.max(args.percentBasePaisa ?? args.subtotalPaisa, 0),
  );
}

/** The Receipt % base (audit fix, Dec 6, 2026): what is left of
 *  the discountable lines after their own discounts — the manual
 *  per-line Dis% (already inside each line total) and the scheme /
 *  Default Discount saving. `discountableNetPaisa` is the sum of
 *  the discountable lines' totals (net of manual Dis%);
 *  `schemeDiscountPaisa` is the applied scheme saving (per-line +
 *  bundle). Never below zero. */
export function receiptPercentBasePaisa(args: {
  discountableNetPaisa: number;
  schemeDiscountPaisa: number;
}): number {
  return Math.max(
    args.discountableNetPaisa - args.schemeDiscountPaisa,
    0,
  );
}

/** Resolve the bill discount the SALE STORE applies from a sale
 *  body's discount fields — the server half of the % Age gate.
 *  The counter sends its mode (and, in percent mode, the typed
 *  percent) beside the computed paisa; the store recomputes a
 *  percent discount from the resolved discountable gross with the
 *  same pure math the preview used, and zeroes it outright when
 *  "% Age Allowed" is off — a % discount sent with the tick off
 *  can never land. Rupees (and older bodies with no mode) keep
 *  the clamped client figure, exactly as before. */
export function resolveBillDiscountPaisa(args: {
  /** Discountable gross (Not-For-Discount lines excluded). */
  subtotalPaisa: number;
  /** Percent mode only: the net base the percent applies on
   *  (receiptPercentBasePaisa — after line + scheme discounts;
   *  audit fix, Dec 6, 2026). Absent = the gross, as before. */
  percentBasePaisa?: number;
  /** The client's computed bill discount, integer paisa. */
  discountPaisa: number;
  mode?: BillDiscountMode;
  /** Percent mode only: the typed percent 0–100. */
  percent?: number | null;
  /** "% Age Allowed" on this bill. Only consulted in percent mode. */
  percentAllowed?: boolean;
}): number {
  if (args.mode === "percent") {
    if (args.percentAllowed === false) return 0;
    if (args.percent !== null && args.percent !== undefined) {
      return computeBillDiscountPaisa({
        subtotalPaisa: args.subtotalPaisa,
        percentBasePaisa: args.percentBasePaisa,
        mode: "percent",
        value: args.percent,
        percentAllowed: true,
      });
    }
  }
  return Math.min(
    Math.max(args.discountPaisa, 0),
    Math.max(args.subtotalPaisa, 0),
    Math.max(args.percentBasePaisa ?? args.subtotalPaisa, 0),
  );
}

// ---------------------------------------------------------------------------
// MultiSum (Candela/Safeshop counter, owner Dec 2 audit)
// ---------------------------------------------------------------------------

/** The minimal line shape MultiSum reads — the counter's CartLine
 *  satisfies it structurally. */
export interface MultiSumLine {
  productId: string;
  unitId: string | null;
  qty: number;
}

export interface MultiSum {
  /** How many bill lines carry this product. */
  lineCount: number;
  /** Total quantity across those lines, in BASE units (3dp). */
  baseQty: number;
  /** Total price across those lines — the sum of the lines' totals
   *  (net of per-line discounts, exactly what the grid's Total
   *  column shows for the item). */
  totalPaisa: number;
}

/** Candela's MultiSum Qty / MultiSum Price: for one product, the
 *  combined quantity (base units) and combined price of ALL its
 *  lines on the bill — the same item punched in pieces AND cartons
 *  reads as one figure, so the cashier sees how much of the item
 *  is already on the bill. `lineTotalsPaisa` is index-aligned with
 *  `lines` (the counter's lineMoney totals); a missing index reads
 *  as 0. `factorForUnit` maps a line's unit to its base factor
 *  (1 for the base unit / unknown units). Pure display maths — the
 *  bill itself is untouched. */
export function multiSumForProduct(
  lines: readonly MultiSumLine[],
  lineTotalsPaisa: readonly number[],
  productId: string,
  factorForUnit: (unitId: string | null) => number,
): MultiSum {
  let lineCount = 0;
  let baseQty = 0;
  let totalPaisa = 0;
  lines.forEach((line, i) => {
    if (line.productId !== productId) return;
    lineCount += 1;
    baseQty += line.qty * factorForUnit(line.unitId);
    totalPaisa += lineTotalsPaisa[i] ?? 0;
  });
  return { lineCount, baseQty: roundQty(baseQty), totalPaisa };
}
