// Table status — the pure state model behind every table box and
// table label the cashier and waiter see: is this table FREE, is a
// bill still RUNNING on it (Occupied), is it parked (Held), or has
// the table asked for its bill (Bill requested)? No new order state
// lives here — the model reads the same order rows the tills and
// the waiter floor already load (status, table link, running total,
// start time, bill-requested flag) and derives one state per table,
// always expressed as BOTH a kind (which drives the colour) and
// words (state + running total + elapsed time), never colour alone.
import type { OrderRow } from "./client.ts";
import { formatPaisa } from "./money.ts";

/** The four states a table box can show. "bill_requested" is the
 *  loudest: the table is waiting on the cashier, so it outranks a
 *  plain occupied table wherever both could apply. */
export type TableStateKind = "free" | "occupied" | "held" | "bill_requested";

/** The order fields the table state reads. OrderRow satisfies this,
 *  and so does the waiter floor's per-table order shape
 *  (WaiterTableOrder) — one model serves both surfaces. */
export interface TableOrderLite {
  status: string;
  grand_total_paisa: number;
  created_at: string;
  bill_requested?: boolean | null;
}

export interface TableOccupancy {
  kind: TableStateKind;
  /** Unpaid orders counted on the table. A paid order never counts
   *  (owner rule, Oct 24 2026: paid means the table is free) — see
   *  summarizeTableOrders. */
  orderCount: number;
  /** Combined running total of the counted orders, in paisa. */
  totalPaisa: number;
  /** ISO start of the OLDEST counted order — the table has been
   *  busy at least this long. Null when the table is free. */
  oldestCreatedAt: string | null;
  /** Order numbers of the counted orders, oldest first. */
  orderNumbers: number[];
}

/** The shared "no orders here" value every free table reads as. */
export const FREE_TABLE_OCCUPANCY: TableOccupancy = {
  kind: "free",
  orderCount: 0,
  totalPaisa: 0,
  oldestCreatedAt: null,
  orderNumbers: [],
};

/** Does this order row keep its table busy for the TILL surfaces?
 *  A rung, unpaid dine-in order: status 'open' (still being served)
 *  or 'held' (parked via Hold), linked to a table. Paid, voided,
 *  refunded and rejected orders are record — the table is free the
 *  moment the bill settles or dies. PENDING STAFF SELF ORDERS never
 *  occupy: they are not sales yet (no KOT, no bill) and wait in the
 *  Staff Self Orders queue for a cashier decision — the same rule
 *  the till's Saved Orders list applies (lib/saved-orders). */
export function isTableOccupyingOrder(order: OrderRow): boolean {
  return (
    (order.status === "open" || order.status === "held") &&
    order.type === "dine_in" &&
    order.table_id !== null &&
    order.table_id !== "" &&
    order.self_status !== "pending"
  );
}

/** The state of ONE table from the orders that belong on it.
 *  Callers pass an already-scoped set: the tills pass a table's
 *  occupying orders (isTableOccupyingOrder), the waiter floor
 *  passes the server's per-table set (open/held). ONLY unpaid
 *  orders occupy: a paid order in the set is ignored entirely —
 *  owner rule, Oct 24 2026 ("paid means free"), which supersedes
 *  the old kitchen-paper-mode carve-out where a paid-but-unserved
 *  order kept its table Occupied. A table carrying only paid
 *  orders therefore reads Free, and a paid order's total never
 *  inflates the running figure.
 *  Precedence: an OPEN order with the bill requested makes the
 *  whole table "Bill requested"; otherwise any open order makes
 *  it Occupied; a table carrying ONLY held orders is Held. A bill
 *  flag on a held or paid order does NOT raise the state —
 *  nobody is waiting at a parked or settled table. */
export function summarizeTableOrders(
  orders: (TableOrderLite & { order_number?: number })[],
): TableOccupancy {
  const counted = orders.filter(
    (o) => o.status === "open" || o.status === "held",
  );
  if (counted.length === 0) return FREE_TABLE_OCCUPANCY;
  const sorted = [...counted].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  );
  const billAsked = sorted.some(
    (o) => o.status === "open" && o.bill_requested === true,
  );
  const anyRunning = sorted.some((o) => o.status === "open");
  return {
    kind: billAsked ? "bill_requested" : anyRunning ? "occupied" : "held",
    orderCount: sorted.length,
    totalPaisa: sorted.reduce((sum, o) => sum + (o.grand_total_paisa || 0), 0),
    oldestCreatedAt: sorted[0].created_at,
    orderNumbers: sorted
      .map((o) => o.order_number)
      .filter((n): n is number => typeof n === "number"),
  };
}

/** Per-table state for a whole branch from the till's loaded order
 *  rows. Only busy tables get an entry — a table absent from the
 *  map is Free (read it with tableOccupancyFor). */
export function deriveTableOccupancy(
  orders: OrderRow[],
): Map<string, TableOccupancy> {
  const byTable = new Map<string, OrderRow[]>();
  for (const order of orders) {
    if (!isTableOccupyingOrder(order)) continue;
    const tableId = order.table_id as string;
    const list = byTable.get(tableId);
    if (list) list.push(order);
    else byTable.set(tableId, [order]);
  }
  const out = new Map<string, TableOccupancy>();
  for (const [tableId, list] of byTable) {
    out.set(tableId, summarizeTableOrders(list));
  }
  return out;
}

/** One table's state, Free when the map has no entry for it. */
export function tableOccupancyFor(
  occupancyByTable: Map<string, TableOccupancy>,
  tableId: string,
): TableOccupancy {
  return occupancyByTable.get(tableId) ?? FREE_TABLE_OCCUPANCY;
}

/** "Just now" / "25 min" / "1 h" / "2 h 5 min" — how long since an
 *  ISO timestamp, against a supplied clock (the tills' 30 s tick).
 *  Clock skew or an unparseable stamp reads "Just now", never a
 *  negative or NaN duration. */
export function formatElapsed(createdAt: string, nowMs: number): string {
  const start = Date.parse(createdAt);
  if (!Number.isFinite(start)) return "Just now";
  const diffMs = nowMs - start;
  if (diffMs < 60_000) return "Just now";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`;
}

/** The state word itself — the box always carries the words, the
 *  colour is only the emphasis. */
export function tableStateWord(kind: TableStateKind): string {
  switch (kind) {
    case "bill_requested":
      return "Bill requested";
    case "occupied":
      return "Occupied";
    case "held":
      return "Held";
    case "free":
      return "Free";
  }
}

/** The figures under the state word: "Rs 5,432 · 25 min", with the
 *  order count leading when a table carries more than one bill
 *  ("2 orders · Rs 9,100 · 40 min"). Null for a free table (its
 *  detail line is the seat count, which the surface owns). */
export function tableOccupancyDetail(
  occupancy: TableOccupancy,
  nowMs: number,
): string | null {
  if (occupancy.kind === "free" || occupancy.oldestCreatedAt === null) {
    return null;
  }
  const parts: string[] = [];
  if (occupancy.orderCount > 1) parts.push(`${occupancy.orderCount} orders`);
  parts.push(formatPaisa(occupancy.totalPaisa));
  parts.push(formatElapsed(occupancy.oldestCreatedAt, nowMs));
  return parts.join(" · ");
}

/** One-line state for compact surfaces (the standard till's table
 *  select options): "Free" / "Occupied · Rs 5,432 · 25 min" /
 *  "Bill requested · Rs 5,432 · 25 min" / "Held · …". */
export function tableOccupancyLabel(
  occupancy: TableOccupancy,
  nowMs: number,
): string {
  const word = tableStateWord(occupancy.kind);
  const detail = tableOccupancyDetail(occupancy, nowMs);
  return detail ? `${word} · ${detail}` : word;
}
