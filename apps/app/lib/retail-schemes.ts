// Retail schemes / promotions — pure evaluation logic (061, Wave 2 b4).
// No DB, no server imports, so lib/retail-schemes.test.ts covers it
// with node --test, and the counter preview, the schemes screen and
// the sale store all share exactly one rule set:
//
//   * A scheme is ACTIVE when is_active is true and `now` falls inside
//     its optional window [starts_at, ends_at).
//   * NO STACKING: for each bill line, at most ONE scheme contributes
//     — the one worth the most paisa to that line (buy_x_get_y value
//     counts as free units × the line's unit price). A bundle scheme
//     is bill-level: it competes with nothing per line, but a line
//     used by a winning bundle still keeps its own per-line scheme
//     only if the bundle does not claim it — to stay deterministic
//     and explainable, bundles are evaluated FIRST and the lines they
//     consume (the complete sets) are excluded from per-line schemes;
//     leftover quantities on those lines still qualify.
//   * percent_off rounds each line's discount DOWN to whole paisa.
//   * flat_off is per matching line, capped at that line's total —
//     EXCEPT a product's Default Discount (config.defaultDiscount,
//     owner Dec 13: "quantity brhany sy discount b to per item k
//     hisb sy brhna chahye tha na?"): that amount is PER ITEM
//     (Retaillion MAXUNITDISCRS, the net-unit-price displays and
//     the return saving all read it per unit), so it scales with
//     quantity — Rs 30 off × qty 3 = Rs 90 off, capped at the
//     line total. Promotion flat_off / Happy Hours flat stay
//     per line, exactly as their screens label them.
//   * buy_x_get_y free quantity = floor(qty / buyQty) × getQty, and
//     never more than the line qty itself. Free units are EXTRA
//     units added at Rs 0 (buy 2 get 1: pay for 2, take 3).
//   * (Dec 9, owner "han bna do" — Nimbus copy 2/5) buy_x_get_y on
//     a CATEGORY pools the quantities of every line in that
//     category: buy X from the category, the CHEAPEST item(s) are
//     free (extra units at Rs 0). It only applies when the free
//     value beats the per-line discounts the bought quantity would
//     otherwise earn — best for the customer, never a surprise.
//   * (Dec 9) happy_hours: percent or flat off an item, a category
//     or the whole bill, only inside its days + time window
//     (Asia/Karachi). Outside the window it applies nothing.
//   * (Dec 9) config.branchId scopes any scheme to one branch;
//     absent = every branch. A branch-scoped scheme never applies
//     when the bill's branch is unknown or different (fail closed).
// Interaction order (one rule set, counter preview = server):
//   manual line Dis% first → bundle sets → category Buy X Get Y →
//   best single scheme per leftover line (Default Discount /
//   percent / flat / Happy Hours / product Buy X Get Y — biggest
//   saving wins, never stacked on the same quantity) → receipt %
//   on the net after schemes → customer % / coupon / loyalty.
// Wholesale bills run the same engine on the typed wholesale
// price: percent/Happy Hours come off the typed price and free
// units are valued at it — EXCEPT a product's Default Discount
// never applies on a wholesale bill (owner Dec 15: "wholesale
// select default discount na lage price khud kam" — the typed
// wholesale price is already the reduced price, so the standing
// retail discount must not come off it a second time). Returns: a free unit refunds Rs 0; a
// paid unit refunds what was paid for it (the scheme is not
// clawed back).
//
// Money is integer paisa; quantities numeric with at most 3dp.

export const SCHEME_TYPES = ["buy_x_get_y", "bundle", "percent_off", "flat_off", "happy_hours"] as const;
export type SchemeType = (typeof SCHEME_TYPES)[number];

export function isSchemeType(value: unknown): value is SchemeType {
  return typeof value === "string" && (SCHEME_TYPES as readonly string[]).includes(value);
}

export interface SchemeConfig {
  productId?: string | null;
  unitId?: string | null;
  category?: string | null;
  buyQty?: number;
  getQty?: number;
  percent?: number;
  amountPaisa?: number;
  discountPaisa?: number;
  discountPercent?: number;
  lines?: { productId: string; qty: number }[];
  /** (Dec 9) Branch scope: only this branch runs the scheme.
   *  Absent/null = every branch. */
  branchId?: string | null;
  /** (Dec 9) Happy Hours days of week, 0 = Sunday … 6 = Saturday
   *  (Asia/Karachi). */
  happyDays?: number[];
  /** (Dec 9) Happy Hours window start "HH:MM" (Asia/Karachi,
   *  inclusive). A window whose end is before its start runs
   *  past midnight into the next day. */
  happyFrom?: string;
  /** (Dec 9) Happy Hours window end "HH:MM" (Asia/Karachi,
   *  exclusive). */
  happyTo?: string;
  /** (Dec 2, owner order) True when this scheme is the product's
   *  standing Default Discount — the one set from Product
   *  Definition. The marker lives in config JSON (no migration);
   *  the product form finds its scheme by it, and a Promotion-page
   *  edit round-trips it (parseSchemeBody whitelists it). */
  defaultDiscount?: boolean;
}

export interface RetailScheme {
  id: string;
  name: string;
  type: SchemeType;
  config: SchemeConfig;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  /** Row creation time (ISO) when the store provides it — the
   *  default-discount resolution's oldest-first tiebreak. Absent
   *  on hand-built schemes (tests, previews). */
  created_at?: string;
}

export interface SchemeBillLine {
  productId: string;
  unitId: string | null;
  category: string | null;
  qty: number;
  /** (owner Dec 14) Base units in ONE of this line's units — a
   *  nested child unit (500G of a 1KG parent) is 0.5, a carton
   *  of 12 is 12. Absent = 1 (the base unit itself). A flat
   *  Default Discount is per BASE item, so it divides/scales by
   *  this factor: Rs 100 off the 1KG parent = Rs 50 off its
   *  500G child, Rs 25 off a 250G child. */
  factorToBase?: number;
  unitPricePaisa: number;
  lineTotalPaisa: number;
  /** Line ka apna mode (owner Dec 16): F7 wholesale par add hui
   *  line wholesale hi rehti hai, baad mein retail item add ho to
   *  us par Default Discount nahi lagta. Absent = bill rateType. */
  rateType?: "retail" | "wholesale";
}

/** Switch + date window only (no Happy Hours time check). The
 *  counter payload ships Happy Hours schemes on this rule so the
 *  indicator can light up when the window opens mid-shift; the
 *  evaluation itself always runs isSchemeActiveAt. */
export function isSchemeDateActiveAt(scheme: RetailScheme, now: Date): boolean {
  if (!scheme.is_active) return false;
  if (scheme.starts_at && now.getTime() < Date.parse(scheme.starts_at)) return false;
  if (scheme.ends_at && now.getTime() >= Date.parse(scheme.ends_at)) return false;
  return true;
}

const KARACHI_WEEKDAY: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};
const karachiClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** The Asia/Karachi day (0 = Sunday) and minutes since midnight
 *  for an instant — the Happy Hours clock, identical on the
 *  counter (any device timezone) and the server. */
export function karachiDayMinutes(now: Date): { day: number; minutes: number } {
  let day = 0;
  let hour = 0;
  let minute = 0;
  for (const part of karachiClock.formatToParts(now)) {
    if (part.type === "weekday") day = KARACHI_WEEKDAY[part.value] ?? 0;
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
  }
  return { day, minutes: hour * 60 + minute };
}

function happyMinutes(value: string | undefined): number | null {
  if (typeof value !== "string") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** True when `now` (Asia/Karachi) is inside the scheme's Happy
 *  Hours days + window. Non-Happy-Hours schemes: always true.
 *  A malformed window never applies (fail closed). */
export function isHappyHoursActiveAt(scheme: RetailScheme, now: Date): boolean {
  if (scheme.type !== "happy_hours") return true;
  const days = scheme.config.happyDays ?? [];
  const from = happyMinutes(scheme.config.happyFrom);
  const to = happyMinutes(scheme.config.happyTo);
  if (days.length === 0 || from === null || to === null || from === to) return false;
  const { day, minutes } = karachiDayMinutes(now);
  if (from < to) return days.includes(day) && minutes >= from && minutes < to;
  // Overnight window (e.g. Fri 22:00 → 02:00): the evening part
  // belongs to the listed day, the after-midnight part to the
  // day before.
  if (minutes >= from) return days.includes(day);
  if (minutes < to) return days.includes((day + 6) % 7);
  return false;
}

export function isSchemeActiveAt(scheme: RetailScheme, now: Date): boolean {
  return isSchemeDateActiveAt(scheme, now) && isHappyHoursActiveAt(scheme, now);
}

/** (Dec 9) The Happy Hours schemes live right now for a branch —
 *  the counter indicator's list. */
export function activeHappyHours(
  schemes: readonly RetailScheme[],
  now: Date,
  branchId?: string | null,
): RetailScheme[] {
  return schemes.filter(
    (s) =>
      s.type === "happy_hours" &&
      isSchemeActiveAt(s, now) &&
      (!s.config.branchId || s.config.branchId === branchId),
  );
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function rsText(paisa: number): string {
  const rs = paisa / 100;
  return `Rs ${Number.isInteger(rs) ? rs : rs.toFixed(2)}`;
}
function timeText(value: string | undefined): string {
  const mins = happyMinutes(value);
  if (mins === null) return value ?? "?";
  const h24 = Math.floor(mins / 60);
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mins % 60).padStart(2, "0")} ${suffix}`;
}

/** (Dec 9) One plain-English line saying exactly what a scheme
 *  does — the Promotion list, the create-form preview and the
 *  counter all read the same words. */
export function describeScheme(
  scheme: Pick<RetailScheme, "type" | "config">,
  opts?: { productName?: string | null; branchName?: string | null },
): string {
  const c = scheme.config;
  const target = c.productId
    ? (opts?.productName ?? "selected item")
    : c.category
      ? `category ${c.category}`
      : "whole bill";
  let text: string;
  switch (scheme.type) {
    case "buy_x_get_y":
      text = c.productId
        ? `Buy ${c.buyQty ?? "?"} get ${c.getQty ?? "?"} free on ${target} — free units are extra, at Rs 0`
        : `Buy ${c.buyQty ?? "?"} from ${c.category ? `category ${c.category}` : "the bill"} get ${c.getQty ?? "?"} free — cheapest item free, extra at Rs 0`;
      break;
    case "happy_hours": {
      const off =
        typeof c.percent === "number"
          ? `${c.percent}% off`
          : `${rsText(c.amountPaisa ?? 0)} off each item line`;
      const days = (c.happyDays ?? []).map((d) => DAY_NAMES[d] ?? "?").join(", ");
      text = `Happy Hours: ${off} on ${target}, ${days} ${timeText(c.happyFrom)}–${timeText(c.happyTo)}`;
      break;
    }
    case "percent_off":
      text = `${c.percent ?? 0}% off ${target}`;
      break;
    case "flat_off":
      text =
        c.defaultDiscount === true
          ? `${rsText(c.amountPaisa ?? 0)} off per item (${target})`
          : `${rsText(c.amountPaisa ?? 0)} off each item line (${target})`;
      break;
    case "bundle": {
      const parts = (c.lines ?? []).map((l) => `${l.qty} item(s)`).join(" + ");
      const disc =
        c.discountPaisa !== undefined
          ? rsText(c.discountPaisa)
          : `${c.discountPercent ?? 0}%`;
      text = `${parts} together → ${disc} off per set`;
      break;
    }
  }
  if (c.branchId) text += ` · ${opts?.branchName ?? "one branch only"}`;
  return text;
}

function targetMatches(scheme: RetailScheme, line: SchemeBillLine): boolean {
  const c = scheme.config;
  if (c.productId) return c.productId === line.productId;
  if (c.category) return c.category === line.category;
  return true; // no target = whole bill
}

export interface SchemeFreeLine {
  productId: string;
  unitId: string | null;
  qty: number;
  /** Value of the free units at the bill line's price (reporting). */
  valuePaisa: number;
  schemeId: string;
  /** (Dec 9) The scheme's name — the counter free line and the
   *  stored sale line carry it, so the saving is never anonymous. */
  schemeName: string;
}

export interface SchemeApplication {
  schemeId: string;
  schemeName: string;
  /** Discount paisa credited to the bill (excludes free-line value
   *  for buy_x_get_y, which is carried on the free lines). */
  discountPaisa: number;
  freeValuePaisa: number;
}

export interface SchemeEvaluation {
  /** Discount paisa per bill-line index (per-line schemes only). */
  lineDiscountsPaisa: number[];
  /** (Dec 9) Winning scheme name per bill-line index (the scheme
   *  behind lineDiscountsPaisa, or the category Buy X Get Y that
   *  consumed the line); null when no scheme touched the line. */
  lineSchemeNames: (string | null)[];
  /** Bill-level discount from bundle schemes. */
  bundleDiscountPaisa: number;
  /** Total discount paisa (lines + bundles), capped at the subtotal. */
  totalDiscountPaisa: number;
  freeLines: SchemeFreeLine[];
  applications: SchemeApplication[];
}

/** Free quantity a buy_x_get_y scheme grants for a purchased qty. */
export function freeQtyFor(buyQty: number, getQty: number, purchasedQty: number): number {
  if (buyQty <= 0 || getQty <= 0 || purchasedQty < buyQty) return 0;
  const free = Math.floor(purchasedQty / buyQty) * getQty;
  return Math.min(free, purchasedQty);
}

/** (owner Dec 13) A flat_off scheme's discount for `qty` units of
 *  a line worth `effectiveTotalPaisa`: a Default Discount amount
 *  is per item, so it multiplies by quantity; a promotion
 *  flat_off is per line, once. Both cap at the line total, so a
 *  discount can never exceed what the line is worth. */
function flatOffDiscountPaisa(
  scheme: RetailScheme,
  qty: number,
  effectiveTotalPaisa: number,
  factorToBase = 1,
): number {
  const amt = scheme.config.amountPaisa ?? 0;
  if (amt <= 0 || qty <= 0) return 0;
  const factor =
    Number.isFinite(factorToBase) && factorToBase > 0 ? factorToBase : 1;
  const raw =
    scheme.config.defaultDiscount === true
      ? Math.round(amt * qty * factor)
      : amt;
  return Math.min(raw, effectiveTotalPaisa);
}

export function evaluateSchemes(
  lines: readonly SchemeBillLine[],
  schemes: readonly RetailScheme[],
  now: Date,
  opts?: { branchId?: string | null; rateType?: "retail" | "wholesale" },
): SchemeEvaluation {
  const active = schemes.filter(
    (s) =>
      isSchemeActiveAt(s, now) &&
      (!s.config.branchId || s.config.branchId === (opts?.branchId ?? null)) &&
      // (owner Dec 15) Wholesale: the typed price is already
      // reduced — a product's Default Discount never applies.
      // Bill wholesale ho aur koi line apna mode na de to purana
      // rule; line mode diya ho to per-line check neeche hota hai.
      !(opts?.rateType === "wholesale" && s.config.defaultDiscount === true &&
        !lines.some((l) => l.rateType === "retail")),
  );
  const lineDiscounts = lines.map(() => 0);
  const defaultDiscountBlocked = (scheme: RetailScheme, line: SchemeBillLine) =>
    scheme.config.defaultDiscount === true &&
    (line.rateType ?? opts?.rateType) === "wholesale";
  const freeLines: SchemeFreeLine[] = [];
  const apps = new Map<string, SchemeApplication>();
  const appFor = (s: RetailScheme): SchemeApplication => {
    let a = apps.get(s.id);
    if (!a) {
      a = { schemeId: s.id, schemeName: s.name, discountPaisa: 0, freeValuePaisa: 0 };
      apps.set(s.id, a);
    }
    return a;
  };
  // Quantities still available for per-line schemes (bundles consume
  // complete sets first).
  const remainingQty = lines.map((l) => l.qty);
  const lineSchemeNames: (string | null)[] = lines.map(() => null);

  // --- Bundles (bill-level) -------------------------------------------
  let bundleDiscount = 0;
  for (const scheme of active) {
    if (scheme.type !== "bundle") continue;
    const rawSetLines = scheme.config.lines ?? [];
    if (rawSetLines.length === 0) continue;
    // The same product listed twice needs the summed quantity;
    // checking each entry against the same pool would grant a set
    // the bill does not contain.
    const needByProduct = new Map<string, number>();
    for (const need of rawSetLines) {
      needByProduct.set(
        need.productId,
        (needByProduct.get(need.productId) ?? 0) + need.qty,
      );
    }
    const setLines = [...needByProduct].map(([productId, qty]) => ({
      productId,
      qty,
    }));
    let sets = Infinity;
    for (const need of setLines) {
      const have = lines
        .map((l, i) => (l.productId === need.productId ? remainingQty[i] : 0))
        .reduce((a, b) => a + b, 0);
      sets = Math.min(sets, Math.floor(have / need.qty));
    }
    if (!Number.isFinite(sets) || sets <= 0) continue;
    // Value of one set at bill prices (cheapest matching line price),
    // and its net value after each line's manual discount: a bundle
    // discount can never exceed what the set is actually worth.
    let setValue = 0;
    let setNetValue = 0;
    for (const need of setLines) {
      const matching = lines.filter((l) => l.productId === need.productId);
      const prices = matching.map((l) => l.unitPricePaisa);
      if (prices.length) setValue += Math.min(...prices) * need.qty;
      const netRates = matching
        .filter((l) => l.qty > 0)
        .map((l) => l.lineTotalPaisa / l.qty);
      if (netRates.length) setNetValue += Math.min(...netRates) * need.qty;
    }
    let perSet = 0;
    if (typeof scheme.config.discountPaisa === "number") perSet = scheme.config.discountPaisa;
    else if (typeof scheme.config.discountPercent === "number") {
      perSet = Math.floor((setValue * scheme.config.discountPercent) / 100);
    }
    perSet = Math.min(perSet, Math.floor(setNetValue));
    if (perSet <= 0) continue;
    // Consume the sets from the remaining quantities.
    for (const need of setLines) {
      let toTake = need.qty * sets;
      for (let i = 0; i < lines.length && toTake > 0; i++) {
        if (lines[i].productId !== need.productId) continue;
        const take = Math.min(remainingQty[i], toTake);
        remainingQty[i] -= take;
        toTake -= take;
      }
    }
    const total = perSet * sets;
    bundleDiscount += total;
    appFor(scheme).discountPaisa += total;
  }

  // --- Category Buy X Get Y (Dec 9): pooled quantities, cheapest
  // free. Runs after bundles, before per-line schemes; the bought
  // quantity is consumed so it cannot also earn a per-line scheme.
  // Best-for-customer guard: if the free value does not beat the
  // per-line discounts the bought quantity would have earned, the
  // scheme is skipped and the lines keep their own discounts.
  const bestPerLineValue = (i: number, qty: number): number => {
    if (qty <= 0) return 0;
    const line = lines[i];
    const effectiveTotal = Math.round(line.unitPricePaisa * qty);
    const netTotal =
      line.qty > 0 ? Math.round((line.lineTotalPaisa * qty) / line.qty) : 0;
    let best = 0;
    for (const scheme of active) {
      if (scheme.type === "bundle") continue;
      if (defaultDiscountBlocked(scheme, line)) continue;
      if (scheme.type === "buy_x_get_y" && !scheme.config.productId) continue;
      if (!targetMatches(scheme, line)) continue;
      if (scheme.type === "buy_x_get_y") {
        if (scheme.config.unitId && scheme.config.unitId !== line.unitId) continue;
        const free = freeQtyFor(scheme.config.buyQty ?? 0, scheme.config.getQty ?? 0, qty);
        best = Math.max(best, Math.round(free * line.unitPricePaisa));
      } else if (scheme.type === "percent_off" || scheme.type === "happy_hours") {
        if (typeof scheme.config.percent === "number" && scheme.config.percent > 0) {
          best = Math.max(
            best,
            Math.min(
              Math.floor((effectiveTotal * scheme.config.percent) / 100),
              netTotal,
            ),
          );
        } else if (scheme.type === "happy_hours" && (scheme.config.amountPaisa ?? 0) > 0) {
          // Flat per line: only forgone when the whole remaining
          // line is consumed (a leftover still earns it).
          if (qty >= remainingQty[i]) {
            best = Math.max(
              best,
              Math.min(scheme.config.amountPaisa ?? 0, effectiveTotal, netTotal),
            );
          }
        }
      } else if (scheme.type === "flat_off") {
        // (owner Dec 13) A Default Discount is per item: the
        // forgone saving for a consumed quantity is amount ×
        // that quantity, even when a leftover stays. A promotion
        // flat_off is per line — only forgone when the whole
        // remaining line is consumed.
        if (scheme.config.defaultDiscount === true || qty >= remainingQty[i]) {
          best = Math.max(
            best,
            flatOffDiscountPaisa(
              scheme,
              qty,
              Math.min(effectiveTotal, netTotal),
              line.factorToBase,
            ),
          );
        }
      }
    }
    return best;
  };
  for (const scheme of active) {
    if (scheme.type !== "buy_x_get_y" || scheme.config.productId) continue;
    const buyQty = scheme.config.buyQty ?? 0;
    const getQty = scheme.config.getQty ?? 0;
    if (buyQty <= 0 || getQty <= 0) continue;
    const pool = lines
      .map((l, i) => ({ l, i }))
      .filter(
        ({ l, i }) =>
          remainingQty[i] > 0 &&
          (!scheme.config.category || l.category === scheme.config.category),
      );
    const totalQty = pool.reduce((a, { i }) => a + remainingQty[i], 0);
    const groups = Math.floor(totalQty / buyQty);
    if (groups <= 0) continue;
    const freeTotal = Math.min(groups * getQty, totalQty);
    if (freeTotal <= 0) continue;
    // Cheapest units are the free ones (extra units at Rs 0).
    const cheapestFirst = [...pool].sort(
      (a, b) => a.l.unitPricePaisa - b.l.unitPricePaisa || a.i - b.i,
    );
    const freeAlloc: { i: number; qty: number; value: number }[] = [];
    let freeLeft = freeTotal;
    for (const { l, i } of cheapestFirst) {
      if (freeLeft <= 0) break;
      const qty = Math.min(remainingQty[i], freeLeft);
      if (qty <= 0) continue;
      freeAlloc.push({ i, qty, value: Math.round(qty * l.unitPricePaisa) });
      freeLeft -= qty;
    }
    const freeValue = freeAlloc.reduce((a, f) => a + f.value, 0);
    if (freeValue <= 0) continue;
    // The bought quantity is consumed from the most expensive
    // lines first (those are the ones being paid for).
    const dearestFirst = [...pool].sort(
      (a, b) => b.l.unitPricePaisa - a.l.unitPricePaisa || a.i - b.i,
    );
    const consumeAlloc: { i: number; qty: number }[] = [];
    let buyLeft = groups * buyQty;
    for (const { i } of dearestFirst) {
      if (buyLeft <= 0) break;
      const qty = Math.min(remainingQty[i], buyLeft);
      if (qty <= 0) continue;
      consumeAlloc.push({ i, qty });
      buyLeft -= qty;
    }
    const forgone = consumeAlloc.reduce(
      (a, c) =>
        a +
        Math.max(
          bestPerLineValue(c.i, remainingQty[c.i]) -
            bestPerLineValue(c.i, remainingQty[c.i] - c.qty),
          0,
        ),
      0,
    );
    if (freeValue <= forgone) continue;
    for (const c of consumeAlloc) {
      remainingQty[c.i] -= c.qty;
      if (!lineSchemeNames[c.i]) lineSchemeNames[c.i] = scheme.name;
    }
    for (const f of freeAlloc) {
      freeLines.push({
        productId: lines[f.i].productId,
        unitId: lines[f.i].unitId,
        qty: f.qty,
        valuePaisa: f.value,
        schemeId: scheme.id,
        schemeName: scheme.name,
      });
    }
    appFor(scheme).freeValuePaisa += freeValue;
  }

  // --- Per-line schemes: best single scheme per line ------------------
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const qty = remainingQty[i];
    if (qty <= 0) continue;
    const effectiveTotal = Math.round(line.unitPricePaisa * qty);
    // A money-off scheme cannot take more than the net left after
    // the manual line discount, however large its face value is.
    const netTotal =
      line.qty > 0 ? Math.round((line.lineTotalPaisa * qty) / line.qty) : 0;
    let bestDiscount = 0;
    let bestFree: { scheme: RetailScheme; qty: number; value: number } | null = null;
    let bestScheme: RetailScheme | null = null;
    for (const scheme of active) {
      if (scheme.type === "bundle") continue;
      if (defaultDiscountBlocked(scheme, line)) continue;
      // Category / whole-bill Buy X Get Y ran pooled above.
      if (scheme.type === "buy_x_get_y" && !scheme.config.productId) continue;
      if (!targetMatches(scheme, line)) continue;
      if (scheme.type === "buy_x_get_y") {
        if (scheme.config.unitId && scheme.config.unitId !== line.unitId) continue;
        const free = freeQtyFor(scheme.config.buyQty ?? 0, scheme.config.getQty ?? 0, qty);
        const value = Math.round(free * line.unitPricePaisa);
        if (value > bestDiscount) {
          bestDiscount = value;
          bestScheme = scheme;
          bestFree = { scheme, qty: free, value };
        }
      } else if (scheme.type === "percent_off") {
        const pct = scheme.config.percent ?? 0;
        if (pct <= 0) continue;
        const d = Math.min(
          Math.floor((effectiveTotal * pct) / 100),
          netTotal,
        );
        if (d > bestDiscount) {
          bestDiscount = d;
          bestScheme = scheme;
          bestFree = null;
        }
      } else if (scheme.type === "flat_off") {
        const d = flatOffDiscountPaisa(
          scheme,
          qty,
          Math.min(effectiveTotal, netTotal),
          line.factorToBase,
        );
        if (d <= 0) continue;
        if (d > bestDiscount) {
          bestDiscount = d;
          bestScheme = scheme;
          bestFree = null;
        }
      } else if (scheme.type === "happy_hours") {
        // Inside its window only (isSchemeActiveAt already ran):
        // percent of the line, or flat off the line — competing
        // as the best single scheme like every other type.
        let d = 0;
        if (typeof scheme.config.percent === "number" && scheme.config.percent > 0) {
          d = Math.min(
            Math.floor((effectiveTotal * scheme.config.percent) / 100),
            netTotal,
          );
        } else if ((scheme.config.amountPaisa ?? 0) > 0) {
          d = Math.min(
            scheme.config.amountPaisa ?? 0,
            effectiveTotal,
            netTotal,
          );
        }
        if (d > bestDiscount) {
          bestDiscount = d;
          bestScheme = scheme;
          bestFree = null;
        }
      }
    }
    if (!bestScheme) continue;
    lineSchemeNames[i] = bestScheme.name;
    if (bestFree) {
      freeLines.push({
        productId: line.productId,
        unitId: line.unitId,
        qty: bestFree.qty,
        valuePaisa: bestFree.value,
        schemeId: bestScheme.id,
        schemeName: bestScheme.name,
      });
      appFor(bestScheme).freeValuePaisa += bestFree.value;
    } else {
      lineDiscounts[i] = bestDiscount;
      appFor(bestScheme).discountPaisa += bestDiscount;
    }
  }

  const subtotal = lines.reduce((a, l) => a + l.lineTotalPaisa, 0);
  const raw = lineDiscounts.reduce((a, b) => a + b, 0) + bundleDiscount;
  return {
    lineDiscountsPaisa: lineDiscounts,
    lineSchemeNames,
    bundleDiscountPaisa: bundleDiscount,
    totalDiscountPaisa: Math.min(raw, subtotal),
    freeLines,
    applications: [...apps.values()].filter((a) => a.discountPaisa > 0 || a.freeValuePaisa > 0),
  };
}

// ---------------------------------------------------------------------------
// Request-body parsing (POST/PATCH /api/retail/schemes)
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}
function isQty(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1_000_000 &&
    Math.abs(v * 1000 - Math.round(v * 1000)) <= 1e-6;
}
function isPaisa(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

export interface SchemeInput {
  name: string;
  type: SchemeType;
  config: SchemeConfig;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
}

export function parseSchemeBody(
  body: Record<string, unknown>,
  partial = false,
): { scheme: Partial<SchemeInput> } | { error: string } {
  const out: Partial<SchemeInput> = {};
  if (body.name !== undefined || !partial) {
    if (typeof body.name !== "string" || body.name.trim() === "" || body.name.length > 120) {
      return { error: "Scheme name is required (up to 120 characters)" };
    }
    out.name = body.name.trim();
  }
  if (body.type !== undefined || !partial) {
    if (!isSchemeType(body.type)) {
      return { error: "type must be buy_x_get_y, bundle, percent_off, flat_off or happy_hours" };
    }
    out.type = body.type;
  }
  const type = (out.type ?? (partial ? undefined : undefined)) as SchemeType | undefined;
  if (body.config !== undefined || !partial) {
    const raw = (body.config ?? {}) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "config must be an object" };
    }
    const cfg: SchemeConfig = {};
    if (raw.productId !== undefined && raw.productId !== null && raw.productId !== "") {
      if (!isUuid(raw.productId)) return { error: "config.productId must be a valid id" };
      cfg.productId = raw.productId;
    }
    if (raw.unitId !== undefined && raw.unitId !== null && raw.unitId !== "") {
      if (!isUuid(raw.unitId)) return { error: "config.unitId must be a valid id" };
      cfg.unitId = raw.unitId;
    }
    if (raw.category !== undefined && raw.category !== null && raw.category !== "") {
      if (typeof raw.category !== "string" || raw.category.length > 80) {
        return { error: "config.category must be text up to 80 characters" };
      }
      cfg.category = raw.category;
    }
    // (Dec 2) The product Default Discount marker — whitelisted so a
    // Promotion-page edit of the scheme keeps its link to the
    // product form. Only `true` is stored; anything else is absent.
    if (raw.defaultDiscount !== undefined && raw.defaultDiscount !== null) {
      if (typeof raw.defaultDiscount !== "boolean") {
        return { error: "config.defaultDiscount must be a boolean" };
      }
      if (raw.defaultDiscount) cfg.defaultDiscount = true;
    }
    if (raw.branchId !== undefined && raw.branchId !== null && raw.branchId !== "") {
      if (!isUuid(raw.branchId)) return { error: "config.branchId must be a valid id" };
      cfg.branchId = raw.branchId;
    }
    const t = type ?? (isSchemeType(body.type) ? body.type : null);
    if (t === "buy_x_get_y") {
      if (!isQty(raw.buyQty) || !isQty(raw.getQty)) {
        return { error: "Buy X Get Y needs buyQty and getQty above 0" };
      }
      if (cfg.productId && cfg.category) {
        return { error: "Buy X Get Y is on one item or one category, not both" };
      }
      cfg.buyQty = raw.buyQty; cfg.getQty = raw.getQty;
    } else if (t === "happy_hours") {
      const days = raw.happyDays;
      if (
        !Array.isArray(days) || days.length === 0 || days.length > 7 ||
        !days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
      ) {
        return { error: "Happy Hours needs at least one day of the week" };
      }
      cfg.happyDays = [...new Set(days as number[])].sort((a, b) => a - b);
      const from = happyMinutes(raw.happyFrom as string);
      const to = happyMinutes(raw.happyTo as string);
      if (from === null || to === null || from === to) {
        return { error: "Happy Hours needs a start and end time (HH:MM), different from each other" };
      }
      cfg.happyFrom = raw.happyFrom as string;
      cfg.happyTo = raw.happyTo as string;
      const hasPct = raw.percent !== undefined && raw.percent !== null;
      const hasAmt = raw.amountPaisa !== undefined && raw.amountPaisa !== null;
      if (hasPct === hasAmt) {
        return { error: "Happy Hours needs exactly one of percent or amountPaisa" };
      }
      if (hasPct) {
        if (typeof raw.percent !== "number" || raw.percent <= 0 || raw.percent > 100) {
          return { error: "Happy Hours percent must be above 0 and at most 100" };
        }
        cfg.percent = raw.percent;
      } else {
        if (!isPaisa(raw.amountPaisa) || raw.amountPaisa === 0) {
          return { error: "Happy Hours amountPaisa must be above 0" };
        }
        cfg.amountPaisa = raw.amountPaisa;
      }
      if (cfg.productId && cfg.category) {
        return { error: "Happy Hours is on one item, one category, or the whole bill" };
      }
    } else if (t === "percent_off") {
      if (typeof raw.percent !== "number" || raw.percent <= 0 || raw.percent > 100) {
        return { error: "Percent off needs a percent above 0 and at most 100" };
      }
      cfg.percent = raw.percent;
    } else if (t === "flat_off") {
      if (!isPaisa(raw.amountPaisa) || raw.amountPaisa === 0) {
        return { error: "Flat off needs amountPaisa above 0" };
      }
      cfg.amountPaisa = raw.amountPaisa;
    } else if (t === "bundle") {
      if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > 20) {
        return { error: "A bundle needs 1 to 20 product lines" };
      }
      const bundleLines: { productId: string; qty: number }[] = [];
      for (const l of raw.lines as Record<string, unknown>[]) {
        if (!l || typeof l !== "object" || !isUuid(l.productId) || !isQty(l.qty)) {
          return { error: "Each bundle line needs a valid productId and qty above 0" };
        }
        bundleLines.push({ productId: l.productId, qty: l.qty });
      }
      cfg.lines = bundleLines;
      const hasPaisa = raw.discountPaisa !== undefined && raw.discountPaisa !== null;
      const hasPct = raw.discountPercent !== undefined && raw.discountPercent !== null;
      if (hasPaisa === hasPct) {
        return { error: "A bundle needs exactly one of discountPaisa or discountPercent" };
      }
      if (hasPaisa) {
        if (!isPaisa(raw.discountPaisa) || raw.discountPaisa === 0) {
          return { error: "Bundle discountPaisa must be above 0" };
        }
        cfg.discountPaisa = raw.discountPaisa as number;
      } else {
        if (typeof raw.discountPercent !== "number" || raw.discountPercent <= 0 || raw.discountPercent > 100) {
          return { error: "Bundle discountPercent must be above 0 and at most 100" };
        }
        cfg.discountPercent = raw.discountPercent;
      }
    }
    out.config = cfg;
  }
  for (const key of ["starts_at", "ends_at"] as const) {
    const raw = body[key === "starts_at" ? "startsAt" : "endsAt"] ?? body[key];
    if (raw !== undefined) {
      if (raw === null || raw === "") out[key] = null;
      else if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) out[key] = new Date(raw).toISOString();
      else return { error: `${key} must be a valid date/time or empty` };
    } else if (!partial) out[key] = null;
  }
  if (out.starts_at && out.ends_at && Date.parse(out.ends_at) <= Date.parse(out.starts_at)) {
    return { error: "ends_at must be after starts_at" };
  }
  if (body.is_active !== undefined || (body as Record<string, unknown>).isActive !== undefined) {
    const v = body.is_active ?? (body as Record<string, unknown>).isActive;
    if (typeof v !== "boolean") return { error: "is_active must be a boolean" };
    out.is_active = v;
  } else if (!partial) out.is_active = true;
  return { scheme: out };
}

// ---------------------------------------------------------------------------
// Product Default Discount (Dec 2, owner order: "han product
// defination m b honi chahye") — a standing per-product discount set
// in Product Definition, backed by ONE dedicated flat_off /
// percent_off scheme scoped to the product. The scheme carries
// config.defaultDiscount = true so the form finds it again; a plain
// Promotion-page flat_off / percent_off scheme for the product is
// adopted the same way (owner refinement Dec 2 ~18:44: "agr schemes
// bna dyn to phr product defination m wo show hogi field?").
// Buy-X-Get-Y and bundle schemes are promotions, not simple
// discounts — they never populate the field.
// ---------------------------------------------------------------------------

/** The discount value a product's default-discount scheme carries:
 *  flat paisa off, or a percent off. Null = no default discount. */
export type DefaultDiscountValue =
  | { type: "flat_off"; amountPaisa: number }
  | { type: "percent_off"; percent: number };

/** The dedicated scheme's name — created schemes only; an adopted
 *  Promotion-page scheme keeps the name its maker gave it. Scheme
 *  names cap at 120 chars (parseSchemeBody). */
export function defaultDiscountSchemeName(productName: string): string {
  const name = `Default discount — ${productName.trim()}`;
  return name.length > 120 ? name.slice(0, 120).trimEnd() : name;
}

/** A scheme the Default Discount field can show: a simple money-off
 *  scheme (flat or percent). Buy-X-Get-Y / bundle never qualify. */
export function isSimpleDiscountScheme(scheme: RetailScheme): boolean {
  return scheme.type === "flat_off" || scheme.type === "percent_off";
}

/**
 * The ONE scheme behind a product's Default Discount field.
 * Candidates: simple discount schemes scoped to this product
 * (config.productId). Preference, in order:
 *   1. marked (config.defaultDiscount) + active
 *   2. unmarked + active (a Promotion-page scheme — adopted)
 *   3. marked + inactive (deactivated from the form or the page)
 *   4. unmarked + inactive
 * Oldest (created_at, then id) wins inside a tier, so the choice is
 * stable across reads. The read path shows the value only for
 * tiers 1–2 (an inactive scheme applies nothing at the counter);
 * the write path updates the resolved scheme in place either way.
 */
export function resolveProductDefaultDiscountScheme(
  schemes: readonly RetailScheme[],
  productId: string,
): RetailScheme | null {
  const tier = (s: RetailScheme): number => {
    const marked = s.config.defaultDiscount === true;
    if (marked && s.is_active) return 1;
    if (!marked && s.is_active) return 2;
    if (marked) return 3;
    return 4;
  };
  const candidates = schemes.filter(
    (s) => isSimpleDiscountScheme(s) && s.config.productId === productId,
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const byTier = tier(a) - tier(b);
    if (byTier !== 0) return byTier;
    const byCreated = (a.created_at ?? "").localeCompare(b.created_at ?? "");
    if (byCreated !== 0) return byCreated;
    return a.id.localeCompare(b.id);
  });
  return candidates[0];
}

/** (owner Dec 6) Every product's standing Default Discount in one
 *  map, resolved from a scheme list with the same tier rule as
 *  the single-product read (resolveProductDefaultDiscountScheme).
 *  Only ACTIVE resolutions land in the map — an inactive scheme
 *  applies nothing anywhere, so no surface may show its saving.
 *  Used by the counter catalog so every price display can show
 *  the net (discounted) price for a Default-Discount item. */
export function resolveDefaultDiscountByProduct(
  schemes: readonly RetailScheme[],
): Map<string, DefaultDiscountValue> {
  // (speed-46810, owner Dec 8 "Software slow bht ho gya h") Single
  // pass, grouped by product. The old shape called
  // resolveProductDefaultDiscountScheme once per product, and that
  // filters the WHOLE scheme list each time — with 27,210 imported
  // default-discount schemes that is ~740M synchronous iterations
  // on every counter load, blocking the Node event loop (the
  // post-swap wedge: next-server at 100% CPU answering nothing).
  // Same tier rule, same oldest-first tiebreak, O(n) total.
  const tier = (s: RetailScheme): number => {
    const marked = s.config.defaultDiscount === true;
    if (marked && s.is_active) return 1;
    if (!marked && s.is_active) return 2;
    if (marked) return 3;
    return 4;
  };
  const best = new Map<string, RetailScheme>();
  for (const s of schemes) {
    if (!isSimpleDiscountScheme(s) || !s.config.productId) continue;
    const prev = best.get(s.config.productId);
    if (!prev) {
      best.set(s.config.productId, s);
      continue;
    }
    const byTier = tier(s) - tier(prev);
    const wins =
      byTier < 0 ||
      (byTier === 0 &&
        ((s.created_at ?? "") < (prev.created_at ?? "") ||
          ((s.created_at ?? "") === (prev.created_at ?? "") && s.id < prev.id)));
    if (wins) best.set(s.config.productId, s);
  }
  const out = new Map<string, DefaultDiscountValue>();
  for (const [productId, resolved] of best) {
    if (!resolved.is_active) continue;
    const value = defaultDiscountValueOf(resolved);
    if (value) out.set(productId, value);
  }
  return out;
}

/** (speed-46810) The schemes that can affect a counter slice: scoped
 *  to one of the slice's products, to one of its categories, a
 *  bundle touching a slice product, or bill-level (no product /
 *  category / bundle lines). Everything else — at Alkareem scale
 *  ~27k standing default discounts for products NOT in the slice —
 *  stays server-side; shipping them made every counter response
 *  ~8.5 MB. The client merges slices by scheme id, so an item
 *  found by search/scan brings its schemes with it. */
export function schemesForSlice(
  schemes: readonly RetailScheme[],
  productIds: ReadonlySet<string>,
  categories: ReadonlySet<string>,
): RetailScheme[] {
  return schemes.filter((s) => {
    const c = s.config;
    if (c.productId) return productIds.has(c.productId);
    if (c.category) return categories.has(c.category);
    if (c.lines && c.lines.length > 0) {
      return c.lines.some((l) => productIds.has(l.productId));
    }
    return true;
  });
}

/** (owner Dec 6) The catalog payload's default_discount shape
 *  ({ type: "flat_off", amount_paisa } | { type: "percent_off",
 *  percent } — the product-detail / counter-catalog wire shape)
 *  as a DefaultDiscountValue, or null when absent/unusable.
 *  Client displays convert through here so every surface runs
 *  the same saving maths. */
export function defaultDiscountValueFromPayload(
  payload:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null
    | undefined,
): DefaultDiscountValue | null {
  if (!payload) return null;
  if (payload.type === "flat_off") {
    return Number.isInteger(payload.amount_paisa) && payload.amount_paisa > 0
      ? { type: "flat_off", amountPaisa: payload.amount_paisa }
      : null;
  }
  return Number.isFinite(payload.percent) &&
    payload.percent > 0 &&
    payload.percent <= 100
    ? { type: "percent_off", percent: payload.percent }
    : null;
}

/** (owner Dec 6) What ONE unit of a Default-Discount item saves:
 *  flat_off takes the flat amount off (capped at the unit price —
 *  the scheme engine caps at the line total, and one unit is the
 *  smallest line), percent_off takes the floored percent — the
 *  same maths evaluateSchemes runs for a one-unit line, so a
 *  displayed net price always matches what the counter charges
 *  for a single piece. */
export function defaultDiscountUnitSavingPaisa(
  unitPricePaisa: number,
  value: DefaultDiscountValue | null | undefined,
  factorToBase = 1,
): number {
  if (!value || unitPricePaisa <= 0) return 0;
  if (value.type === "flat_off") {
    const factor =
      Number.isFinite(factorToBase) && factorToBase > 0 ? factorToBase : 1;
    return Math.min(
      Math.round(Math.max(Math.trunc(value.amountPaisa), 0) * factor),
      unitPricePaisa,
    );
  }
  const pct = value.percent;
  if (!(pct > 0)) return 0;
  return Math.floor((unitPricePaisa * pct) / 100);
}

/** (owner Dec 6) The price a customer actually pays for one unit
 *  of a Default-Discount item (unit price − its saving). Every
 *  customer-facing price display uses this so the discount is
 *  dynamic across the whole software, not just the bill grid. */
export function netUnitPriceAfterDefaultDiscount(
  unitPricePaisa: number,
  value: DefaultDiscountValue | null | undefined,
  factorToBase = 1,
): number {
  return (
    unitPricePaisa -
    defaultDiscountUnitSavingPaisa(unitPricePaisa, value, factorToBase)
  );
}

/** Net unit identity when a manual line discount and a Default
 *  Discount both apply. The sale engine takes the manual percent
 *  and a percent Default Discount from the same gross price, then
 *  caps the Default Discount at the net left. Taking the percent
 *  Default Discount from the after-manual price instead would
 *  overstate the net and could merge a different wholesale rate
 *  as though it were the same money. */
export function netUnitPriceAfterManualAndDefaultDiscount(args: {
  unitPricePaisa: number;
  manualDiscountPercent: number;
  value: DefaultDiscountValue | null | undefined;
  factorToBase?: number;
}): number {
  const price = Math.max(Math.trunc(args.unitPricePaisa), 0);
  const manualPercent = Math.min(
    Math.max(args.manualDiscountPercent, 0),
    100,
  );
  const afterManual = Math.round((price * (100 - manualPercent)) / 100);
  const saving = Math.min(
    defaultDiscountUnitSavingPaisa(
      price,
      args.value,
      args.factorToBase ?? 1,
    ),
    afterManual,
  );
  return afterManual - saving;
}

/** (owner Dec 6 ~17:18, negative-qty return lines) The
 *  Default-Discount saving carried by ONE negative-qty (return)
 *  bill line: the per-unit saving (the same figure
 *  defaultDiscountUnitSavingPaisa gives a sale line of one piece)
 *  times the returned quantity, capped at the line's gross
 *  magnitude so a refund can never go below zero. A return gives
 *  back what the customer actually paid — net of the discount —
 *  so the counter grid's DISC column shows this saving and the
 *  line TOTAL is −(net unit price × |qty|), exactly the mirror
 *  of the sale line. Positive-qty lines return 0 (their saving
 *  comes from evaluateSchemes, never from here). The billReturns
 *  wire rate is the net unit price
 *  (netUnitPriceAfterDefaultDiscount), which the return store's
 *  own default-rate resolution computes identically, so preview,
 *  wire and stored refund agree to the paisa. */
export function billReturnLineSavingPaisa(args: {
  /** The line's rate (its Price override when set, else the
   *  resolved line price) — the same rate the wire carries. */
  unitPricePaisa: number;
  /** The signed bill quantity (negative for a return line). */
  qty: number;
  value: DefaultDiscountValue | null | undefined;
  factorToBase?: number;
}): number {
  if (!(args.qty < 0) || !(args.unitPricePaisa > 0)) return 0;
  const unitSaving = defaultDiscountUnitSavingPaisa(
    args.unitPricePaisa,
    args.value,
    args.factorToBase ?? 1,
  );
  if (unitSaving <= 0) return 0;
  const returnedQty = Math.abs(args.qty);
  return Math.min(
    Math.round(unitSaving * returnedQty),
    Math.round(args.unitPricePaisa * returnedQty),
  );
}

/** The discount value a scheme carries, or null when it is not a
 *  simple discount / carries no usable value. */
export function defaultDiscountValueOf(
  scheme: RetailScheme,
): DefaultDiscountValue | null {
  if (scheme.type === "flat_off") {
    const amt = scheme.config.amountPaisa;
    return typeof amt === "number" && Number.isInteger(amt) && amt > 0
      ? { type: "flat_off", amountPaisa: amt }
      : null;
  }
  if (scheme.type === "percent_off") {
    const pct = scheme.config.percent;
    return typeof pct === "number" && Number.isFinite(pct) && pct > 0 && pct <= 100
      ? { type: "percent_off", percent: pct }
      : null;
  }
  return null;
}

/** The scheme input the product save writes for a default discount:
 *  scoped to the product, marked, active, no window (a standing
 *  discount, not a dated promotion). */
export function buildDefaultDiscountSchemeInput(
  productId: string,
  productName: string,
  value: DefaultDiscountValue,
): SchemeInput {
  return {
    name: defaultDiscountSchemeName(productName),
    type: value.type,
    config:
      value.type === "flat_off"
        ? { productId, amountPaisa: value.amountPaisa, defaultDiscount: true }
        : { productId, percent: value.percent, defaultDiscount: true },
    starts_at: null,
    ends_at: null,
    is_active: true,
  };
}

/**
 * Per-bill-line scheme discounts aligned to the FULL bill lines, for
 * the counter's per-item display ("discount is item pr itna mila").
 * The evaluation runs over the discountable lines only (Not For
 * Discount lines filtered out — the server's rule), so its
 * lineDiscountsPaisa is indexed by the filtered list; this maps it
 * back. The applied total is clamped by the caller (manual + bill
 * discounts can leave less room than the evaluation promised), so
 * the per-line figures are allocated in line order against what
 * actually applied, bundle discount first (bundles are bill-level,
 * never shown per line). In the normal case — no clamp bite — the
 * figures are exactly the evaluation's.
 */
export function alignLineSchemeDiscounts(
  lines: readonly { notForDiscount: boolean }[],
  evaluation: SchemeEvaluation | null,
  appliedTotalPaisa: number,
): number[] {
  const out = lines.map(() => 0);
  if (!evaluation) return out;
  let budget = Math.max(appliedTotalPaisa - evaluation.bundleDiscountPaisa, 0);
  let filteredIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].notForDiscount) continue;
    const evaluated = evaluation.lineDiscountsPaisa[filteredIndex] ?? 0;
    filteredIndex++;
    if (evaluated <= 0 || budget <= 0) continue;
    const shown = Math.min(evaluated, budget);
    out[i] = shown;
    budget -= shown;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vendor benefits (061) — parsing + supplier totals
// ---------------------------------------------------------------------------

export const VENDOR_BENEFIT_TYPES = ["free_qty", "discount", "rebate_due"] as const;
export type VendorBenefitType = (typeof VENDOR_BENEFIT_TYPES)[number];

export function isVendorBenefitType(v: unknown): v is VendorBenefitType {
  return typeof v === "string" && (VENDOR_BENEFIT_TYPES as readonly string[]).includes(v);
}

export interface VendorBenefitInput {
  grn_id: string;
  benefit_type: VendorBenefitType;
  description: string;
  amount_paisa: number;
  qty: number | null;
}

export function parseVendorBenefitBody(
  body: Record<string, unknown>,
): { benefit: VendorBenefitInput } | { error: string } {
  const grnId = body.grnId ?? body.grn_id;
  if (!isUuid(grnId)) return { error: "grnId must be a valid id" };
  if (!isVendorBenefitType(body.benefitType ?? body.benefit_type)) {
    return { error: "benefitType must be free_qty, discount or rebate_due" };
  }
  const description = body.description === undefined || body.description === null ? "" : body.description;
  if (typeof description !== "string" || description.length > 300) {
    return { error: "description must be text up to 300 characters" };
  }
  let amount = 0;
  const rawAmount = body.amountPaisa ?? body.amount_paisa;
  if (rawAmount !== undefined && rawAmount !== null) {
    if (!isPaisa(rawAmount)) return { error: "amountPaisa must be a non-negative whole amount in paisa" };
    amount = rawAmount;
  }
  let qty: number | null = null;
  if (body.qty !== undefined && body.qty !== null) {
    if (typeof body.qty !== "number" || !Number.isFinite(body.qty) || body.qty < 0) {
      return { error: "qty must be a non-negative number" };
    }
    qty = body.qty;
  }
  return {
    benefit: {
      grn_id: grnId,
      benefit_type: (body.benefitType ?? body.benefit_type) as VendorBenefitType,
      description: description.trim(),
      amount_paisa: amount,
      qty,
    },
  };
}

export interface VendorBenefitRow {
  supplier_name: string;
  benefit_type: string;
  amount_paisa: number;
  qty: number | null;
}

export interface SupplierBenefitTotals {
  supplier_name: string;
  records: number;
  discount_paisa: number;
  rebate_due_paisa: number;
  free_qty: number;
}

/** Group vendor benefit rows into per-supplier rebate-tracking totals. */
export function summarizeVendorBenefits(
  rows: readonly VendorBenefitRow[],
): SupplierBenefitTotals[] {
  const bySupplier = new Map<string, SupplierBenefitTotals>();
  for (const row of rows) {
    const key = row.supplier_name || "(no supplier named)";
    let t = bySupplier.get(key);
    if (!t) {
      t = { supplier_name: key, records: 0, discount_paisa: 0, rebate_due_paisa: 0, free_qty: 0 };
      bySupplier.set(key, t);
    }
    t.records += 1;
    if (row.benefit_type === "discount") t.discount_paisa += Number(row.amount_paisa);
    if (row.benefit_type === "rebate_due") t.rebate_due_paisa += Number(row.amount_paisa);
    if (row.benefit_type === "free_qty") t.free_qty += Number(row.qty ?? 0);
  }
  return [...bySupplier.values()].sort((a, b) => a.supplier_name.localeCompare(b.supplier_name));
}
