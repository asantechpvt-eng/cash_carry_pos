// Section Profit & Loss — the pure arithmetic (owner order, Oct 22,
// 2026: "inventory ki sections wise profit or loss pta chalna chahye —
// kis section sy kitna profit h, kis section ny kitny pasy khrch
// kiye"). The server half (lib/section-pl-server.ts) fetches rows;
// everything that decides a figure lives here so it is unit-pinned.
//
// Definitions (exactly as ordered — the UI prints the short version
// under the report title):
//   Sales (kamai)   = paid-order line revenue for the period. A line
//                     belongs to the section that MAKES its dish: the
//                     dominant ingredient section of the dish's
//                     recipe (lib/recipe-sections.ts — Train 37's
//                     convention, reused, never re-derived here).
//                     Line revenue = the engine's line value after
//                     the line's own discount, minus the line's
//                     pro-rata share of the order-level discount.
//                     Service charge and tax are NOT section income.
//   Spend (kharcha) = food cost CONSUMED by paid sales in the period,
//                     per ingredient section — cogsReport's figures
//                     (the Ingredient Usage report's VALUE), grouped
//                     by each ingredient's own section, PLUS each
//                     order's non-stock "Other" recipe cost
//                     (order_other_cogs net) allocated across the
//                     order's lines pro-rata by line value, each line
//                     carrying its share to its dish's section. The
//                     snapshot total is allocated, never recomputed,
//                     so Σ Spend ties to cogsReport to the paisa.
//   Profit          = Sales − Spend (food-cost level only: rent,
//                     salaries and other expenses are NOT allocated
//                     to sections — no such data exists).
//   Unattributed    = lines whose dish has NO recipe (or a recipe
//                     with no dominant section, a deal line, or a
//                     deleted item) cannot be placed in any section:
//                     their revenue collects in the "No recipe — not
//                     in any section" row, NEVER spread across
//                     sections. A no-recipe dish itself consumes
//                     nothing computable (its food cost is 0); the
//                     row's spend is only the mirror image on the
//                     cost side — usage of ingredients that belong
//                     to no section, and Other-cost shares of
//                     unplaceable lines — so both totals still tie.

/** One order line, pre-attributed by the server: its value after the
 *  line's own discount (the base the order-level discount and the
 *  Other-cost allocation spread over), and the section it belongs
 *  to (null = unattributed). */
export interface SectionPlLineInput {
  net_paisa: number;
  section_id: string | null;
}

/** One order's contribution: its lines, the order-level discount
 *  still to spread over them, the order's AUTHORITATIVE merchandise
 *  revenue (subtotal − discount_total, what Reports book), and its
 *  net Other-cogs for the period (may be negative — a refund-period
 *  reversal with no charge in the same period). An order appears
 *  here when it is a paid order of the period OR carries Other-cogs
 *  activity in the period; `count_sales` says whether it earns
 *  revenue at all.
 *
 *  Why revenue is an input, not just Σ line values: on ordinary
 *  orders the lines sum to the order's revenue exactly and the
 *  allocation below returns them unchanged — but on tax-inclusive
 *  orders the stored subtotal is net of the extracted tax while the
 *  lines carry gross prices (verified on staging: the gap equals
 *  tax_total to the paisa), and a rare order has no lines at all.
 *  Spreading the authoritative revenue pro-rata by post-discount
 *  line value keeps the ordinary case exact AND the total tied to
 *  Reports in every case; a line-less order's revenue has nowhere
 *  to go but the unattributed row. */
export interface SectionPlOrderInput {
  count_sales: boolean;
  order_discount_paisa: number;
  order_revenue_paisa: number;
  other_cogs_paisa: number;
  lines: SectionPlLineInput[];
}

export interface SectionPlRow {
  /** Section id, or null for the Unattributed row. */
  section_id: string | null;
  name: string;
  sales_paisa: number;
  spend_paisa: number;
  profit_paisa: number;
  /** profit ÷ sales × 100, one decimal; null when sales is 0. */
  margin_percent: number | null;
  /** spend ÷ sales × 100, one decimal; null when sales is 0. */
  food_cost_percent: number | null;
}

export interface SectionPlReportData {
  /** Section rows + the Unattributed row, sorted by Sales desc. */
  rows: SectionPlRow[];
  totals: {
    sales_paisa: number;
    spend_paisa: number;
    profit_paisa: number;
    margin_percent: number | null;
    food_cost_percent: number | null;
  };
  unattributed_sales_paisa: number;
  /** Share of total sales that no section earned (0–100, 1 decimal). */
  unattributed_percent: number;
}

/** Split `total` across `weights` pro-rata, in integer paisa, so the
 *  shares sum to `total` EXACTLY (largest remainder takes the spare
 *  paisa, earliest index wins ties — deterministic). A negative
 *  total is split by magnitude and negated. All-zero (or empty)
 *  weights put the whole total on NO line: the caller routes that
 *  case to the unattributed bucket explicitly, so this returns
 *  zeros rather than inventing a home for the money. */
export function allocateProRata(total: number, weights: readonly number[]): number[] {
  const shares = weights.map(() => 0);
  if (total === 0 || weights.length === 0) return shares;
  const weightSum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (weightSum <= 0) return shares;
  const sign = total < 0 ? -1 : 1;
  const magnitude = Math.abs(total);
  const raw = weights.map((w) => (Math.max(0, w) / weightSum) * magnitude);
  const floors = raw.map((r) => Math.floor(r));
  let remainder = magnitude - floors.reduce((s, v) => s + v, 0);
  const byFraction = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of byFraction) {
    if (remainder <= 0) break;
    floors[i] += 1;
    remainder -= 1;
  }
  return floors.map((v) => sign * v);
}

function percent(part: number, whole: number): number | null {
  if (whole === 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

export const UNATTRIBUTED_NAME = "No recipe — not in any section";

/** Assemble the report from fetched pieces. `sections` fixes which
 *  section rows exist and their names (every section shows, even at
 *  zero — the owner scans his kitchen's structure); `stockSpend` is
 *  cogsReport's by-ingredient value grouped by ingredient section
 *  (section_id null = ingredients with no section). */
export function buildSectionPlReport(args: {
  sections: readonly { id: string; name: string }[];
  stockSpendBySection: ReadonlyMap<string | null, number>;
  orders: readonly SectionPlOrderInput[];
}): SectionPlReportData {
  const sales = new Map<string | null, number>();
  const otherSpend = new Map<string | null, number>();
  const bump = (m: Map<string | null, number>, k: string | null, v: number) =>
    m.set(k, (m.get(k) ?? 0) + v);

  for (const order of args.orders) {
    const nets = order.lines.map((l) => l.net_paisa);
    const discountShares = order.count_sales
      ? allocateProRata(order.order_discount_paisa, nets)
      : order.lines.map(() => 0);
    // Post-discount line values: the weights both remaining splits
    // (the order's authoritative revenue, its Other-cogs) use.
    const postDiscount = nets.map((n, i) => n - discountShares[i]);
    const revenueShares = order.count_sales
      ? allocateProRata(order.order_revenue_paisa, postDiscount)
      : order.lines.map(() => 0);
    const otherShares = allocateProRata(order.other_cogs_paisa, postDiscount);
    const weightSum = postDiscount.reduce((s, v) => s + Math.max(0, v), 0);
    order.lines.forEach((line, i) => {
      if (order.count_sales) bump(sales, line.section_id, revenueShares[i]);
      bump(otherSpend, line.section_id, otherShares[i]);
    });
    // An order with no value to spread over (no lines, or every
    // line free after discounts) leaves its remainders unplaced by
    // the allocations above: both belong to no section, so they
    // land in the unattributed bucket and both totals still tie.
    if (weightSum <= 0) {
      if (order.count_sales && order.order_revenue_paisa !== 0) {
        bump(sales, null, order.order_revenue_paisa);
      }
      if (order.other_cogs_paisa !== 0) {
        bump(otherSpend, null, order.other_cogs_paisa);
      }
    }
  }

  const rows: SectionPlRow[] = args.sections.map((s) => {
    const salesPaisa = sales.get(s.id) ?? 0;
    const spendPaisa =
      (args.stockSpendBySection.get(s.id) ?? 0) + (otherSpend.get(s.id) ?? 0);
    return {
      section_id: s.id,
      name: s.name,
      sales_paisa: salesPaisa,
      spend_paisa: spendPaisa,
      profit_paisa: salesPaisa - spendPaisa,
      margin_percent: percent(salesPaisa - spendPaisa, salesPaisa),
      food_cost_percent: percent(spendPaisa, salesPaisa),
    };
  });
  const unattrSales = sales.get(null) ?? 0;
  const unattrSpend =
    (args.stockSpendBySection.get(null) ?? 0) + (otherSpend.get(null) ?? 0);
  rows.push({
    section_id: null,
    name: UNATTRIBUTED_NAME,
    sales_paisa: unattrSales,
    spend_paisa: unattrSpend,
    profit_paisa: unattrSales - unattrSpend,
    margin_percent: percent(unattrSales - unattrSpend, unattrSales),
    food_cost_percent: percent(unattrSpend, unattrSales),
  });
  rows.sort((a, b) => b.sales_paisa - a.sales_paisa);

  const totalSales = rows.reduce((s, r) => s + r.sales_paisa, 0);
  const totalSpend = rows.reduce((s, r) => s + r.spend_paisa, 0);
  return {
    rows,
    totals: {
      sales_paisa: totalSales,
      spend_paisa: totalSpend,
      profit_paisa: totalSales - totalSpend,
      margin_percent: percent(totalSales - totalSpend, totalSales),
      food_cost_percent: percent(totalSpend, totalSales),
    },
    unattributed_sales_paisa: unattrSales,
    unattributed_percent: percent(unattrSales, totalSales) ?? 0,
  };
}
