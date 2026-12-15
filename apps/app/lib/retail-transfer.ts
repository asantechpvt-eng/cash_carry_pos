// Pure retail stock-location + transfer logic (041, Retail POS C3) —
// location / transfer payload parsing, the transfer state machine,
// dispatch allocation planning (specific batch or FEFO) and the
// destination merge planning. No DB and no server imports, mirroring
// lib/retail-stock.ts / lib/retail-sale.ts, so
// lib/retail-transfer.test.ts can cover it directly with node --test.
// The DB side lives in lib/retail-transfer-store.ts.
//
// Quantities are base units with at most 3 decimal places (the
// numeric(14,3) columns); allocation arithmetic runs in integer
// milli-units so fractional (weighted) quantities cannot drift —
// the same discipline as allocateFefo in lib/retail-sale.ts.
//
// LOCATION SEMANTICS (the phase scope, stated honestly — see
// docs/retail-locations-design.md): a stock_batches row's location
// is its location_id, and NULL means the tenant's main store.
// Locations are a tracking + transfer layer in this phase: counter
// sales (037 FEFO) and GRN receive (038) do NOT filter by location —
// sales sell from the pooled stock across all locations, and a GRN
// lands in the main store. A transfer is how stock is formally
// moved between locations; on receive, the batches are recreated at
// the destination location.

import { parseQty } from "./retail-stock.ts";

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

export const LOCATION_KINDS = ["store", "godown"] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export function isLocationKind(value: unknown): value is LocationKind {
  return (
    typeof value === "string" &&
    (LOCATION_KINDS as readonly string[]).includes(value)
  );
}

/** Two location references are the same place — NULL (main store)
 *  matches only NULL, never a real location id. */
export function sameLocation(
  a: string | null,
  b: string | null,
): boolean {
  return a === b;
}

/** Human label for a location reference: NULL is the main store. */
export function locationLabel(
  locationId: string | null,
  names: ReadonlyMap<string, string>,
): string {
  if (locationId === null) return "Main Store";
  return names.get(locationId) ?? "Unknown Location";
}

export interface LocationInput {
  name: string;
  kind: LocationKind;
  branch_id: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidValue(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Parse a POST /api/retail/locations body:
 *   { name, kind: "store" | "godown", branchId? }
 */
export function parseLocationBody(
  body: Record<string, unknown>,
): LocationInput | { error: string } {
  const rawName = body.name;
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    return { error: "Location name is required" };
  }
  const name = rawName.trim();
  if (name.length > 120) return { error: "Location name is too long" };
  if (!isLocationKind(body.kind)) {
    return { error: "Location type must be Store or Warehouse" };
  }
  let branch_id: string | null = null;
  const rawBranch = body.branchId ?? body.branch_id;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    if (!isUuidValue(rawBranch)) return { error: "branchId must be a valid id" };
    branch_id = rawBranch;
  }
  return { name, kind: body.kind, branch_id };
}

// ---------------------------------------------------------------------------
// Transfer state machine
// ---------------------------------------------------------------------------

export const TRANSFER_STATUSES = [
  "draft",
  "in_transit",
  "received",
  "cancelled",
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export type TransferAction = "dispatch" | "receive" | "cancel";

/**
 * The state machine (041):
 *   draft      --dispatch--> in_transit
 *   in_transit --receive-->  received
 *   draft      --cancel-->   cancelled
 *   in_transit --cancel-->   cancelled (stock returns to the source)
 * received and cancelled are terminal — no action leaves them.
 */
export function canTransferAction(
  status: string,
  action: TransferAction,
): boolean {
  if (action === "dispatch") return status === "draft";
  if (action === "receive") return status === "in_transit";
  return status === "draft" || status === "in_transit";
}

/** The status an action lands in, or null when the action is not
 *  allowed from the current status. */
export function nextTransferStatus(
  status: string,
  action: TransferAction,
): TransferStatus | null {
  if (!canTransferAction(status, action)) return null;
  if (action === "dispatch") return "in_transit";
  if (action === "receive") return "received";
  return "cancelled";
}

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  draft: "Draft",
  in_transit: "In Transit",
  received: "Received",
  cancelled: "Cancelled",
};

// ---------------------------------------------------------------------------
// Branch flow (Phase B/D3, spec §3.1/§3.4)
// ---------------------------------------------------------------------------

export type TransferFlowKind = "same_branch" | "inter_branch";

/**
 * Which flow a transfer is, from the two sides' resolved branches
 * (NULL location = the Main Branch's store, resolved by the store
 * via branchOfLocation — a null here means "could not resolve",
 * which the store refuses before this is ever consulted):
 *   different branches → the inter-branch flow (department_store);
 *   same branch → the within-branch flow. A godown → branch
 *   transfer is the same flow with a godown-kind location on one
 *   side — the kind does not change the flow, the branches do.
 * A bakery has one branch, so its transfers are always same_branch
 * (a cross-branch draft is refused at creation).
 */
export function transferFlowKind(
  fromBranchId: string | null,
  toBranchId: string | null,
): TransferFlowKind {
  if (
    fromBranchId !== null &&
    toBranchId !== null &&
    fromBranchId !== toBranchId
  ) {
    return "inter_branch";
  }
  return "same_branch";
}

/** Does this transfer touch the given branch on either side?
 *  Branch visibility for transfers (spec §3.1/§6): a branch
 *  cashier / stock-keeper sees only transfers touching their
 *  branch; head office (no branch) sees all. */
export function transferTouchesBranch(
  fromBranchId: string | null,
  toBranchId: string | null,
  branchId: string,
): boolean {
  return fromBranchId === branchId || toBranchId === branchId;
}

/**
 * Branch lock (owner Dec 8, 2026 ~14:46): which side of a transfer
 * a branch-bound staff member may act on. Creating / dispatching
 * sends stock OUT, so the From side must be their own branch —
 * Branch 2 staff can never send Branch 1 stock. Receiving brings
 * stock IN, so the To side must be their own branch. Cancelling
 * only undoes, so either side touching their branch is enough.
 * The owner is never bound (the store passes no bound branch).
 */
export type TransferActorSide = "from" | "to" | "touch";
export function transferActorSideAllowed(
  side: TransferActorSide,
  fromBranchId: string | null,
  toBranchId: string | null,
  branchId: string,
): boolean {
  if (side === "from") return fromBranchId === branchId;
  if (side === "to") return toBranchId === branchId;
  return transferTouchesBranch(fromBranchId, toBranchId, branchId);
}

// ---------------------------------------------------------------------------
// Transfer creation payload
// ---------------------------------------------------------------------------

export interface TransferItemInput {
  product_id: string;
  qty: number;
  /** A specific source batch the sender chose, or null for FEFO. */
  batch_id: string | null;
}

export interface TransferInput {
  /** NULL = main store. */
  from_location_id: string | null;
  /** NULL = main store. */
  to_location_id: string | null;
  items: TransferItemInput[];
}

function parseLocationRef(
  value: unknown,
  field: string,
): string | null | { error: string } {
  if (value === undefined || value === null || value === "") return null;
  if (!isUuidValue(value)) return { error: `${field} must be a valid id` };
  return value;
}

/**
 * Parse a POST /api/retail/transfers body:
 *   { fromLocationId?, toLocationId?,
 *     items: [{ productId, qty, batchId? }] }
 * An omitted / null location means the main store. Source and
 * destination must differ (two main-store references also count as
 * the same place).
 */
export function parseTransferBody(
  body: Record<string, unknown>,
): TransferInput | { error: string } {
  const from = parseLocationRef(
    body.fromLocationId ?? body.from_location_id,
    "fromLocationId",
  );
  if (typeof from === "object" && from !== null) return from;
  const to = parseLocationRef(
    body.toLocationId ?? body.to_location_id,
    "toLocationId",
  );
  if (typeof to === "object" && to !== null) return to;
  const from_location_id = from as string | null;
  const to_location_id = to as string | null;
  if (sameLocation(from_location_id, to_location_id)) {
    return { error: "Source and destination locations must be different" };
  }
  if (
    !Array.isArray(body.items) ||
    body.items.length === 0 ||
    body.items.length > 100
  ) {
    return { error: "items must be a non-empty array (max 100)" };
  }
  const items: TransferItemInput[] = [];
  for (let i = 0; i < body.items.length; i++) {
    const raw = body.items[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `Line ${i + 1}: each item must be an object` };
    }
    const product_id = raw.productId ?? raw.product_id;
    if (!isUuidValue(product_id)) {
      return { error: `Line ${i + 1}: productId is required` };
    }
    const qty = parseQty(raw.qty);
    if (qty === null) {
      return {
        error: `Line ${i + 1}: quantity must be above 0 (up to 3 decimals, in base units)`,
      };
    }
    let batch_id: string | null = null;
    const rawBatch = raw.batchId ?? raw.batch_id;
    if (rawBatch !== undefined && rawBatch !== null && rawBatch !== "") {
      if (!isUuidValue(rawBatch)) {
        return { error: `Line ${i + 1}: batchId must be a valid id` };
      }
      batch_id = rawBatch;
    }
    items.push({ product_id, qty, batch_id });
  }
  return { from_location_id, to_location_id, items };
}

// ---------------------------------------------------------------------------
// Dispatch allocation planning
// ---------------------------------------------------------------------------

export interface SourceBatch {
  id: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number;
  /** NULL = main store. */
  location_id: string | null;
}

export interface PlannedAllocation {
  batch_id: string;
  batch_no: string;
  expiry_date: string | null;
  cost_paisa: number;
  qty: number;
}

/** Batches that sit at a location (NULL matches the main store). */
export function batchesAtLocation(
  batches: readonly SourceBatch[],
  locationId: string | null,
): SourceBatch[] {
  return batches.filter((b) => sameLocation(b.location_id, locationId));
}

/**
 * Plan one line's dispatch deduction from the batches at the SOURCE
 * location (the caller passes them in FEFO order — expiry NULLS LAST,
 * received_at — and already location-filtered, or use
 * batchesAtLocation first):
 *   - a chosen batch (specificBatchId) is the ONLY source, and it
 *     must be among the source batches and hold enough on its own;
 *   - otherwise FEFO across the source batches.
 * Returns the allocations, or null when the source cannot cover the
 * quantity — the dispatch is then refused whole (409) and nothing is
 * written. Arithmetic runs in integer milli-units.
 */
export function planDispatchAllocation(
  sourceBatches: readonly SourceBatch[],
  requiredQty: number,
  specificBatchId: string | null,
): PlannedAllocation[] | null {
  let remainingMilli = Math.round(requiredQty * 1000);
  if (remainingMilli <= 0) return [];
  const pool = specificBatchId
    ? sourceBatches.filter((b) => b.id === specificBatchId)
    : sourceBatches;
  if (specificBatchId && pool.length === 0) return null;
  const out: PlannedAllocation[] = [];
  for (const batch of pool) {
    if (remainingMilli <= 0) break;
    const availableMilli = Math.round(Number(batch.qty_on_hand) * 1000);
    if (availableMilli <= 0) continue;
    const takeMilli = Math.min(availableMilli, remainingMilli);
    out.push({
      batch_id: batch.id,
      batch_no: batch.batch_no,
      expiry_date: batch.expiry_date,
      cost_paisa: batch.cost_paisa,
      qty: takeMilli / 1000,
    });
    remainingMilli -= takeMilli;
  }
  return remainingMilli <= 0 ? out : null;
}

/** Total quantity across batches, in base units (3dp-exact). */
export function totalSourceQty(batches: readonly SourceBatch[]): number {
  const milli = batches.reduce(
    (sum, b) => sum + Math.round(Number(b.qty_on_hand) * 1000),
    0,
  );
  return milli / 1000;
}

export interface TransferReportRowLike {
  transfer_id: string;
  qty: number;
  value_paisa: number;
}

/**
 * Display label for a product category (the Retaillion CAT text on
 * products.category): NULL / blank = "No category". The transfers
 * report + Stock transfers tab group by this label, and the client
 * sends "none" back for it (see fetchTransferReport).
 */
export function transferCategoryLabel(category: string | null): string {
  const t = (category ?? "").trim();
  return t.length > 0 ? t : "No category";
}

/**
 * Display label for a transfer location. The NULL location IS
 * Branch 1's "Main Store" (the pooled location predates branches),
 * so it is labelled with its branch — otherwise Branch 1's Main
 * Store and Branch 2's "Main Store — Branch 2" look identical in
 * the report, the Stock tab and the export. A real location already
 * carries its own name (Branch 2's is "Main Store — Branch 2"),
 * so it is shown as-is.
 */
export function transferLocationLabel(
  locationId: string | null,
  locationName: string,
  branchName: string,
): string {
  return locationId === null ? `${locationName} — ${branchName}` : locationName;
}

/**
 * Totals over transfer-report rows: distinct transfers, total
 * quantity, total value (paisa). Draft transfers carry no
 * allocations, so their value_paisa is 0 and they add nothing to
 * the value total — the unit-cost column shows "—" for them.
 */
export function summarizeTransferRows(
  rows: readonly TransferReportRowLike[],
): { transfers: number; qty: number; value_paisa: number } {
  const transfers = new Set<string>();
  let qty = 0;
  let value = 0;
  for (const r of rows) {
    transfers.add(r.transfer_id);
    qty += r.qty;
    value += r.value_paisa;
  }
  return {
    transfers: transfers.size,
    qty: Math.round(qty * 1000) / 1000,
    value_paisa: value,
  };
}

// ---------------------------------------------------------------------------
// Receive merge planning — the GRN merge rule (038), plus location.
// ---------------------------------------------------------------------------

export interface DestinationBatchKey {
  product_id: string;
  batch_no: string;
  expiry_date: string | null;
  location_id: string | null;
}

/** The identity a received quantity merges under at a destination:
 *  same product + batch number + expiry + location (NULL-safe on
 *  both nullable parts) — the GRN rule of lib/retail-stock.ts with
 *  the destination location added. */
export function sameDestinationBatch(
  a: DestinationBatchKey,
  b: DestinationBatchKey,
): boolean {
  return (
    a.product_id === b.product_id &&
    a.batch_no === b.batch_no &&
    a.expiry_date === b.expiry_date &&
    sameLocation(a.location_id, b.location_id)
  );
}

export interface ReceiveMergePlan extends DestinationBatchKey {
  qty: number;
  /** Weighted-average cost per base unit across the allocations
   *  merged into this plan (DoE combined — the old "last
   *  allocation wins" repriced the plan to the newest cost). */
  cost_paisa: number;
}

/**
 * Collapse dispatch allocations into one planned stock addition per
 * destination batch key, so two allocations that share a key land as
 * a single merge into (or insert of) one destination batch — exactly
 * how planBatchMerges collapses GRN lines in lib/retail-stock.ts.
 * The merged cost is the WEIGHTED AVERAGE of the allocations' costs
 * (DoE combined — same rule as GRN merges, DoE money train A), with
 * the exact value accumulated so the average is rounded once, not
 * once per allocation.
 */
export function planReceiveMerges(
  allocations: readonly (PlannedAllocation & { product_id: string })[],
  toLocationId: string | null,
): ReceiveMergePlan[] {
  const plans: ReceiveMergePlan[] = [];
  // Exact accumulated value per key (Σ qty × cost, unrounded) so
  // the merged cost is the true weighted average with one rounding
  // at the end — not a chain of rounded averages drifting a paisa
  // per allocation (same shape as planBatchMerges).
  const values = new Map<ReceiveMergePlan, number>();
  for (const alloc of allocations) {
    const key: DestinationBatchKey = {
      product_id: alloc.product_id,
      batch_no: alloc.batch_no,
      expiry_date: alloc.expiry_date,
      location_id: toLocationId,
    };
    const existing = plans.find((p) => sameDestinationBatch(p, key));
    if (existing) {
      const value = (values.get(existing) ?? 0) + alloc.qty * alloc.cost_paisa;
      values.set(existing, value);
      existing.qty = Math.round((existing.qty + alloc.qty) * 1000) / 1000;
      existing.cost_paisa =
        existing.qty > 0 ? Math.max(0, Math.round(value / existing.qty)) : alloc.cost_paisa;
    } else {
      const plan: ReceiveMergePlan = { ...key, qty: alloc.qty, cost_paisa: alloc.cost_paisa };
      plans.push(plan);
      values.set(plan, alloc.qty * alloc.cost_paisa);
    }
  }
  return plans;
}
