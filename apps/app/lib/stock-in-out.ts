// Stock in & out — the owner's per-ingredient In vs Out summary for
// a period, folded from the stock_movements ledger (the same rows
// the Movements tab lists raw). The server groups movements by
// ingredient + kind + direction; this module classifies each group
// onto the In or Out side, folds groups into per-ingredient rows,
// totals, and a where-it-came-from breakdown. No stock truth is
// computed here beyond that fold — the ledger is the truth.
//
// Kind → side mapping, taken from the writers in lib/inventory.ts
// and lib/inventory-extras.ts (every writer stamps value_paisa with
// the same sign as qty_delta, via movementValuePaisa):
//
//   kind            writer                              qty   side
//   purchase        PO receive / manual movement        +     In
//   reversal        refund reversal of a deduction      +     In
//   transfer_in     branch transfer, receiving leg      +     In
//   production_in   production run, output leg          +     In
//   deduction       sale finalize                       −     Out
//   wastage         manual movement                     −     Out
//   transfer_out    branch transfer, sending leg        −     Out
//   production_out  production run, input legs          −     Out
//   adjustment      manual movement                     ±     by sign
//   count_variance  stock-count close                   ±     by sign
//
// Canonical kinds are classified by kind; should a group's sign
// ever contradict its kind (no writer does this), the sign wins —
// that keeps the tie-outs below true under any input:
//   Σ rows net_qty        === Σ qty_delta over all groups
//   totals in − out value === Σ value_paisa over all groups
// because each group lands on exactly one side, once.

export interface InOutMovementGroup {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  kind: string;
  /** Signed SUM of qty_delta for the group (base units). */
  qty_delta: number;
  /** Signed SUM of value_paisa for the group (same sign as qty). */
  value_paisa: number;
}

export type InOutSide = "in" | "out";

const IN_KINDS = new Set(["purchase", "reversal", "transfer_in", "production_in"]);
const OUT_KINDS = new Set(["deduction", "wastage", "transfer_out", "production_out"]);

/** Which side a movement group belongs to. Canonical kinds classify
 *  by kind, sign-split kinds (adjustment, count_variance, anything
 *  unlisted) by their own sign; a zero group belongs to neither. */
export function movementSide(kind: string, qtyDelta: number): InOutSide | null {
  if (qtyDelta === 0) return null;
  const bySign: InOutSide = qtyDelta > 0 ? "in" : "out";
  if (IN_KINDS.has(kind)) return qtyDelta > 0 ? "in" : bySign;
  if (OUT_KINDS.has(kind)) return qtyDelta < 0 ? "out" : bySign;
  return bySign;
}

const BREAKDOWN_LABELS: Record<string, { in: string; out: string }> = {
  purchase: { in: "Purchases", out: "Purchases" },
  reversal: { in: "Returns", out: "Returns" },
  transfer_in: { in: "Transfers in", out: "Transfers in" },
  transfer_out: { in: "Transfers out", out: "Transfers out" },
  production_in: { in: "Production output", out: "Production output" },
  production_out: { in: "Production use", out: "Production use" },
  deduction: { in: "Sales", out: "Sales" },
  wastage: { in: "Wastage", out: "Wastage" },
  adjustment: { in: "Adjustments & counts", out: "Adjustments & counts" },
  count_variance: { in: "Adjustments & counts", out: "Adjustments & counts" },
};

/** Display order of the breakdown buckets within each side — the
 *  everyday sources first (purchases in, sales out). */
const BREAKDOWN_ORDER: Record<InOutSide, string[]> = {
  in: ["Purchases", "Returns", "Transfers in", "Production output", "Adjustments & counts", "Other"],
  out: ["Sales", "Wastage", "Transfers out", "Production use", "Adjustments & counts", "Other"],
};

function breakdownLabel(kind: string, side: InOutSide): string {
  return BREAKDOWN_LABELS[kind]?.[side] ?? "Other";
}

export interface InOutIngredientRow {
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  in_qty: number;
  in_value_paisa: number;
  out_qty: number;
  out_value_paisa: number;
  net_qty: number;
  net_value_paisa: number;
}

export interface InOutBreakdownEntry {
  side: InOutSide;
  label: string;
  value_paisa: number;
}

export interface StockInOutSummary {
  rows: InOutIngredientRow[];
  totals: {
    in_value_paisa: number;
    out_value_paisa: number;
    net_value_paisa: number;
    ingredient_lines: number;
  };
  breakdown: InOutBreakdownEntry[];
}

const q3 = (n: number) => Math.round(n * 1000) / 1000;

/** Fold grouped ledger rows into the card's summary. Rows show only
 *  ingredients that actually moved (in or out > 0), sorted by total
 *  movement value (in + out) descending, stable on ties. Totals and
 *  the breakdown fold EVERY group, so they tie to the raw ledger
 *  sums exactly. Input is not mutated. */
export function aggregateInOut(groups: InOutMovementGroup[]): StockInOutSummary {
  const byIngredient = new Map<string, InOutIngredientRow>();
  const buckets = new Map<string, InOutBreakdownEntry>();
  let totalInValue = 0;
  let totalOutValue = 0;

  for (const g of groups) {
    const side = movementSide(g.kind, g.qty_delta);
    if (!side) continue;
    const qty = Math.abs(g.qty_delta);
    const value = Math.abs(g.value_paisa);

    let row = byIngredient.get(g.ingredient_id);
    if (!row) {
      row = {
        ingredient_id: g.ingredient_id,
        ingredient_name: g.ingredient_name,
        unit: g.unit,
        in_qty: 0,
        in_value_paisa: 0,
        out_qty: 0,
        out_value_paisa: 0,
        net_qty: 0,
        net_value_paisa: 0,
      };
      byIngredient.set(g.ingredient_id, row);
    }
    if (side === "in") {
      row.in_qty = q3(row.in_qty + qty);
      row.in_value_paisa += value;
      totalInValue += value;
    } else {
      row.out_qty = q3(row.out_qty + qty);
      row.out_value_paisa += value;
      totalOutValue += value;
    }

    const label = breakdownLabel(g.kind, side);
    const key = `${side}:${label}`;
    const bucket = buckets.get(key) ?? { side, label, value_paisa: 0 };
    bucket.value_paisa += value;
    buckets.set(key, bucket);
  }

  const rows = [...byIngredient.values()]
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.in_qty > 0 || row.out_qty > 0)
    .map(({ row, index }) => ({
      row: {
        ...row,
        net_qty: q3(row.in_qty - row.out_qty),
        net_value_paisa: row.in_value_paisa - row.out_value_paisa,
      },
      index,
    }))
    .sort(
      (a, b) =>
        b.row.in_value_paisa + b.row.out_value_paisa -
          (a.row.in_value_paisa + a.row.out_value_paisa) || a.index - b.index,
    )
    .map(({ row }) => row);

  const breakdown = [...buckets.values()]
    .filter((b) => b.value_paisa !== 0)
    .sort(
      (a, b) =>
        (a.side === b.side ? 0 : a.side === "in" ? -1 : 1) ||
        BREAKDOWN_ORDER[a.side].indexOf(a.label) - BREAKDOWN_ORDER[b.side].indexOf(b.label),
    );

  return {
    rows,
    totals: {
      in_value_paisa: totalInValue,
      out_value_paisa: totalOutValue,
      net_value_paisa: totalInValue - totalOutValue,
      ingredient_lines: rows.length,
    },
    breakdown,
  };
}

/** The one-line where-it-came-from summary under the card's totals,
 *  e.g. "In: Purchases Rs 1,200 · Returns Rs 300 — Out: Sales
 *  Rs 900 · Wastage Rs 50". Empty string when nothing moved. */
export function formatBreakdownLine(
  breakdown: InOutBreakdownEntry[],
  fmtMoney: (paisa: number) => string,
): string {
  const parts: string[] = [];
  for (const side of ["in", "out"] as const) {
    const entries = breakdown.filter((b) => b.side === side);
    if (entries.length === 0) continue;
    const label = side === "in" ? "In" : "Out";
    parts.push(
      `${label}: ${entries.map((e) => `${e.label} ${fmtMoney(e.value_paisa)}`).join(" · ")}`,
    );
  }
  return parts.join(" — ");
}
