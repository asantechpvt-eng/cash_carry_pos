// DB access for retail stock locations + transfers (041) — shared by
// the /api/retail/locations and /api/retail/transfers routes. Every
// query runs inside the caller's withTenant transaction, so RLS
// confines all reads/writes to the caller's tenant and each state
// change is atomic: dispatch = every deduction + every allocation
// row + the status flip, or none of them; receive and in-transit
// cancel follow the same one-transaction rule.
//
// The pure rules (state machine, allocation and merge planning) live
// in lib/retail-transfer.ts; this file is only their DB execution.
//
// (Phase B/D3, spec §3.1/§3.4) Branch scoping for the two chain
// types: the draft-creation branch check resolves both sides'
// branches (different branches = the inter-branch flow; a godown →
// branch transfer is the same flow with a godown-kind location),
// a branch-bound actor may only touch transfers touching their own
// branch, and the list is filterable by branch (head office sees
// all). In-transit accounting is unchanged and was already correct:
// dispatch decrements the source branch, receive increments the
// destination ONLY on receive, cancel returns stock to the source
// branch's exact batch rows. Plain retail is unchecked, as before.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  branchOfLocation,
  effectiveActorBranchId,
  fetchMainBranchId,
  isBranchScopedBusinessType,
} from "@/lib/branch-stock";
import {
  batchesAtLocation,
  canTransferAction,
  planDispatchAllocation,
  planReceiveMerges,
  sameLocation,
  transferActorSideAllowed,
  transferFlowKind,
  type TransferActorSide,
  transferTouchesBranch as transferTouchesBranchPure,
  type LocationInput,
  type SourceBatch,
  type TransferInput,
} from "@/lib/retail-transfer";
import { weightedAverageCostPaisa } from "@/lib/retail-stock";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export type StoreOutcome<T> =
  | { value: T }
  | { error: string; status: number; missing?: boolean };

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

export interface LocationRow {
  id: string;
  name: string;
  kind: string;
  branch_id: string | null;
  branch_name: string | null;
  is_active: boolean;
  total_qty: number;
  batch_count: number;
  created_at: string;
  updated_at: string;
}

/** Every location plus the quantity tracked at it, and — separately —
 *  the main-store pool (batches whose location_id IS NULL). */
export async function fetchLocations(client: PoolClient) {
  const locations = await client.query(
    `SELECT l.id, l.name, l.kind, l.branch_id, b.name AS branch_name,
            l.is_active, l.created_at, l.updated_at,
            COALESCE(SUM(sb.qty_on_hand), 0) AS total_qty,
            COUNT(sb.id)::int AS batch_count
       FROM stock_locations l
       LEFT JOIN branches b ON b.id = l.branch_id
       LEFT JOIN stock_batches sb ON sb.location_id = l.id
      GROUP BY l.id, b.name
      ORDER BY l.kind, l.name`,
  );
  const main = await client.query(
    `SELECT COALESCE(SUM(qty_on_hand), 0) AS total_qty,
            COUNT(id)::int AS batch_count
       FROM stock_batches WHERE location_id IS NULL`,
  );
  const rows: LocationRow[] = locations.rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    kind: r.kind as string,
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
    is_active: Boolean(r.is_active),
    total_qty: num(r.total_qty),
    batch_count: num(r.batch_count),
    created_at: r.created_at as string,
    updated_at: r.updated_at as string,
  }));
  return {
    locations: rows,
    main_store: {
      total_qty: num(main.rows[0]?.total_qty),
      batch_count: num(main.rows[0]?.batch_count),
    },
  };
}

export async function createLocation(
  client: PoolClient,
  session: SessionClaims,
  input: LocationInput,
): Promise<StoreOutcome<LocationRow>> {
  if (input.branch_id) {
    const b = await client.query("SELECT id FROM branches WHERE id = $1", [
      input.branch_id,
    ]);
    if (b.rowCount === 0) return { error: "Branch not found", status: 400 };
  }
  const dup = await client.query(
    "SELECT id FROM stock_locations WHERE lower(name) = lower($1)",
    [input.name],
  );
  if (dup.rowCount) {
    return {
      error: `A location named "${input.name}" already exists`,
      status: 400,
    };
  }
  const res = await client.query(
    `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [session.tenantId, input.name, input.kind, input.branch_id],
  );
  const id = res.rows[0].id as string;
  await audit(client, session, "retail.location.create", "stock_location", id, {
    name: input.name,
    kind: input.kind,
    branch_id: input.branch_id,
  });
  const all = await fetchLocations(client);
  const row = all.locations.find((l) => l.id === id)!;
  return { value: row };
}

/** A location reference (id or NULL = main store) must resolve:
 *  NULL always resolves; an id must be an active location. */
async function locationExists(
  client: PoolClient,
  locationId: string | null,
): Promise<boolean> {
  if (locationId === null) return true;
  const res = await client.query(
    "SELECT id FROM stock_locations WHERE id = $1 AND is_active = true",
    [locationId],
  );
  return (res.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Transfers — reads
// ---------------------------------------------------------------------------

const TRANSFER_COLS = `t.id, t.transfer_no, t.from_location_id, t.to_location_id,
  fl.name AS from_location_name, tl.name AS to_location_name,
  COALESCE(fl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) AS from_branch_id,
  COALESCE(tl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) AS to_branch_id,
  t.status, t.created_by, t.dispatched_by, t.dispatched_at,
  t.received_by, t.received_at, t.created_at, t.updated_at`;

const TRANSFER_FROM = `stock_transfers t
  LEFT JOIN stock_locations fl ON fl.id = t.from_location_id
  LEFT JOIN stock_locations tl ON tl.id = t.to_location_id`;

function presentTransfer(row: Record<string, unknown>) {
  return {
    ...row,
    from_location_name:
      row.from_location_id === null
        ? "Main Store"
        : ((row.from_location_name as string | null) ?? "Unknown Location"),
    to_location_name:
      row.to_location_id === null
        ? "Main Store"
        : ((row.to_location_name as string | null) ?? "Unknown Location"),
  };
}

export async function fetchTransferDetail(client: PoolClient, transferId: string) {
  const head = await client.query(
    `SELECT ${TRANSFER_COLS} FROM ${TRANSFER_FROM} WHERE t.id = $1`,
    [transferId],
  );
  if (head.rowCount === 0) return null;
  const items = await client.query(
    `SELECT i.id, i.transfer_id, i.product_id,
            COALESCE(p.name, i.product_name) AS product_name,
            COALESCE(p.sku, i.product_sku) AS sku, p.base_unit, i.batch_id, i.qty,
            i.batch_no, i.expiry_date::text AS expiry_date,
            i.created_at, i.updated_at
       FROM stock_transfer_items i
       LEFT JOIN products p ON p.id = i.product_id
      WHERE i.transfer_id = $1 ORDER BY i.created_at, i.id`,
    [transferId],
  );
  const allocs = await client.query(
    `SELECT ab.id, ab.transfer_item_id, ab.batch_id, ab.qty,
            ab.batch_no, ab.expiry_date::text AS expiry_date, ab.cost_paisa
       FROM stock_transfer_batches ab
       JOIN stock_transfer_items i ON i.id = ab.transfer_item_id
      WHERE i.transfer_id = $1 ORDER BY ab.created_at, ab.id`,
    [transferId],
  );
  const allocsByItem = new Map<string, Record<string, unknown>[]>();
  for (const a of allocs.rows) {
    const row = {
      ...a,
      qty: num(a.qty),
      cost_paisa: num(a.cost_paisa),
    };
    const list = allocsByItem.get(a.transfer_item_id as string) ?? [];
    list.push(row);
    allocsByItem.set(a.transfer_item_id as string, list);
  }
  return {
    ...presentTransfer(head.rows[0]),
    items: items.rows.map((r) => ({
      ...r,
      qty: num(r.qty),
      allocations: allocsByItem.get(r.id as string) ?? [],
    })),
  };
}

/**
 * Branch visibility for one transfer (D3): does it touch the given
 * branch on either side? A NULL location is the Main Store, which is
 * the Main Branch's (branchOfLocation resolves that). Returns null
 * when the transfer does not exist. Head office (no branch on the
 * user row) never calls this — it sees all transfers.
 */
export async function transferTouchesBranch(
  client: PoolClient,
  tenantId: string,
  transferId: string,
  branchId: string,
): Promise<boolean | null> {
  const head = await client.query(
    `SELECT from_location_id, to_location_id FROM stock_transfers WHERE id = $1`,
    [transferId],
  );
  if (head.rowCount === 0) return null;
  const fromBranch = await branchOfLocation(
    client,
    tenantId,
    (head.rows[0].from_location_id as string | null) ?? null,
  );
  const toBranch = await branchOfLocation(
    client,
    tenantId,
    (head.rows[0].to_location_id as string | null) ?? null,
  );
  return transferTouchesBranchPure(fromBranch, toBranch, branchId);
}

/**
 * The actor rule for transfer writes (D3, spec §6): a branch-bound
 * user may only create / dispatch / receive / cancel a transfer
 * that touches their own branch. Head-office staff (owner /
 * supervisor — the role, not the user row) may act on any transfer,
 * even when their user row carries a branch_id (the live owner row
 * does). Returns an error outcome when refused, null when the actor
 * may proceed.
 */
async function actorTransferRefusal(
  client: PoolClient,
  session: SessionClaims,
  fromLocationId: string | null,
  toLocationId: string | null,
  side: TransferActorSide = "touch",
): Promise<{ error: string; status: number } | null> {
  // Restaurant / desi tenants are not branch-scoped: branch-bound
  // staff there keep the old, unchecked behaviour. (Retail IS
  // branch-scoped since Dec 8, 2026 — owner order: two branches.)
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  if (!isBranchScopedBusinessType(bt.rows[0]?.business_type ?? null)) {
    return null;
  }
  const user = await client.query<{
    branch_id: string | null;
    role_name: string | null;
  }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [session.userId],
  );
  const userBranchId = effectiveActorBranchId(
    user.rows[0]?.role_name ?? null,
    user.rows[0]?.branch_id ?? null,
    await fetchMainBranchId(client, session.tenantId),
  );
  if (userBranchId === null) return null;
  const fromBranch = await branchOfLocation(
    client,
    session.tenantId,
    fromLocationId,
  );
  const toBranch = await branchOfLocation(
    client,
    session.tenantId,
    toLocationId,
  );
  if (transferActorSideAllowed(side, fromBranch, toBranch, userBranchId)) {
    return null;
  }
  return {
    error:
      side === "from"
        ? "Only the owner can switch branches — you can only send stock from your own branch"
        : side === "to"
          ? "Only the owner can switch branches — you can only receive stock into your own branch"
          : "This transfer does not touch your branch — branch staff can only work on transfers for their own branch",
    status: 403,
  };
}

export async function fetchTransferList(
  client: PoolClient,
  opts?: {
    branchId?: string | null;
    q?: string;
    /** Date filter (owner Dec 17, 2026): shift-date bounds on
     *  created_at, in SQL before the LIMIT (same reason as the
     *  search). Null/absent = no bound (All time, the old view). */
    from?: string | null;
    to?: string | null;
  },
) {
  const branchId = opts?.branchId ?? null;
  // Search (Nov 2026): the list is capped at the 100 most recent,
  // so the search MUST run in SQL before the LIMIT — a client-side
  // filter over the loaded page would silently miss older transfers.
  // The pattern escapes LIKE wildcards in the query itself.
  const rawQ = opts?.q?.trim() ?? "";
  const pattern =
    rawQ === ""
      ? null
      : `%${rawQ.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const res = await client.query(
    `SELECT ${TRANSFER_COLS},
            (SELECT count(*)::int FROM stock_transfer_items i WHERE i.transfer_id = t.id) AS item_count,
            (SELECT COALESCE(SUM(i.qty), 0) FROM stock_transfer_items i WHERE i.transfer_id = t.id) AS total_qty
       FROM ${TRANSFER_FROM}
      WHERE ($1::uuid IS NULL
         OR COALESCE(fl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) = $1
         OR COALESCE(tl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) = $1)
        AND ($2::text IS NULL
         OR t.transfer_no ILIKE $2 ESCAPE '\\'
         OR COALESCE(fl.name, 'Main Store') ILIKE $2 ESCAPE '\\'
         OR COALESCE(tl.name, 'Main Store') ILIKE $2 ESCAPE '\\'
         OR t.status ILIKE $2 ESCAPE '\\')
        AND ($3::date IS NULL OR ${shiftDateSql("t.created_at")} >= $3::date)
        AND ($4::date IS NULL OR ${shiftDateSql("t.created_at")} <= $4::date)
      ORDER BY t.created_at DESC LIMIT 100`,
    [branchId, pattern, opts?.from ?? null, opts?.to ?? null],
  );
  return res.rows.map((r) => ({
    ...presentTransfer(r),
    item_count: num(r.item_count),
    total_qty: num(r.total_qty),
  }));
}

// ---------------------------------------------------------------------------
// Transfers — create (draft)
// ---------------------------------------------------------------------------

/**
 * Create a DRAFT transfer. transfer_no is per-tenant sequential
 * ('TRF-<n>'): locking the tenant's own row serialises numbering
 * inside this transaction (the GRN-038 pattern; the UNIQUE
 * (tenant_id, transfer_no) in 041 is the backstop). Creating a draft
 * changes NO stock — stock moves only at dispatch. A chosen batch
 * must belong to the line's product AND sit at the source location;
 * its batch_no / expiry are snapshotted onto the line.
 */
export async function createTransfer(
  client: PoolClient,
  session: SessionClaims,
  input: TransferInput,
): Promise<StoreOutcome<NonNullable<Awaited<ReturnType<typeof fetchTransferDetail>>>>> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [
    session.tenantId,
  ]);
  if (!(await locationExists(client, input.from_location_id))) {
    return { error: "Source location not found", status: 400 };
  }
  if (!(await locationExists(client, input.to_location_id))) {
    return { error: "Destination location not found", status: 400 };
  }
  if (sameLocation(input.from_location_id, input.to_location_id)) {
    return {
      error: "Source and destination locations must be different",
      status: 400,
    };
  }
  // Branch check (147, Phase B/D1; extended in D3): for the two
  // branch-scoped types, resolve each side's branch (a NULL
  // location is the Main Store, which is the Main Branch's) and
  // classify the flow — different branches = the inter-branch
  // flow, a godown → branch transfer being the same flow with a
  // godown-kind location. A bakery has ONE branch, so a transfer
  // between two different branches is refused for it; a department
  // store's cross-branch transfer IS the inter-branch flow and is
  // allowed (in-transit accounting unchanged). Retail is unchecked,
  // as before. A branch-bound creator may only create a transfer
  // touching their own branch (403 otherwise).
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  const businessType = (bt.rows[0]?.business_type ?? null) as string | null;
  if (isBranchScopedBusinessType(businessType)) {
    const fromBranch = await branchOfLocation(
      client,
      session.tenantId,
      input.from_location_id,
    );
    const toBranch = await branchOfLocation(
      client,
      session.tenantId,
      input.to_location_id,
    );
    if (fromBranch === null || toBranch === null) {
      return {
        error: "Transfer locations must belong to a branch",
        status: 400,
      };
    }
    if (
      businessType === "bakery" &&
      transferFlowKind(fromBranch, toBranch) === "inter_branch"
    ) {
      return {
        error:
          "A bakery has one branch — stock cannot be transferred between branches",
        status: 400,
      };
    }
    const refused = await actorTransferRefusal(
      client,
      session,
      input.from_location_id,
      input.to_location_id,
      "from",
    );
    if (refused) return refused;
  }
  for (const item of input.items) {
    const p = await client.query("SELECT id, name FROM products WHERE id = $1", [
      item.product_id,
    ]);
    if (p.rowCount === 0) {
      return { error: "One of the selected products no longer exists", status: 400 };
    }
    if (item.batch_id) {
      const b = await client.query(
        `SELECT id, batch_no, expiry_date::text AS expiry_date, location_id
           FROM stock_batches WHERE id = $1 AND product_id = $2`,
        [item.batch_id, item.product_id],
      );
      if (b.rowCount === 0) {
        return {
          error: `The selected batch does not belong to "${p.rows[0].name as string}"`,
          status: 400,
        };
      }
      if (!sameLocation(b.rows[0].location_id as string | null, input.from_location_id)) {
        return {
          error: `The selected batch for "${p.rows[0].name as string}" is not at the source location`,
          status: 400,
        };
      }
    }
  }

  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(transfer_no FROM 5))::bigint), 0) + 1 AS n
       FROM stock_transfers WHERE transfer_no ~ '^TRF-[0-9]+$'`,
  );
  const transferNo = `TRF-${seq.rows[0].n}`;
  const head = await client.query(
    `INSERT INTO stock_transfers
       (tenant_id, transfer_no, from_location_id, to_location_id, status, created_by)
     VALUES ($1, $2, $3, $4, 'draft', $5) RETURNING id`,
    [
      session.tenantId,
      transferNo,
      input.from_location_id,
      input.to_location_id,
      session.userId,
    ],
  );
  const transferId = head.rows[0].id as string;
  for (const item of input.items) {
    let batchNo: string | null = null;
    let expiryDate: string | null = null;
    if (item.batch_id) {
      const b = await client.query(
        `SELECT batch_no, expiry_date::text AS expiry_date
           FROM stock_batches WHERE id = $1`,
        [item.batch_id],
      );
      batchNo = (b.rows[0]?.batch_no as string) ?? null;
      expiryDate = (b.rows[0]?.expiry_date as string | null) ?? null;
    }
    await client.query(
      `INSERT INTO stock_transfer_items
         (tenant_id, transfer_id, product_id, batch_id, qty, batch_no, expiry_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        session.tenantId,
        transferId,
        item.product_id,
        item.batch_id,
        item.qty,
        batchNo,
        expiryDate,
      ],
    );
  }
  await audit(client, session, "retail.transfer.create", "stock_transfer", transferId, {
    transfer_no: transferNo,
    from_location_id: input.from_location_id,
    to_location_id: input.to_location_id,
    items: input.items.length,
  });
  return { value: (await fetchTransferDetail(client, transferId))! };
}

// ---------------------------------------------------------------------------
// Transfers — dispatch / receive / cancel
// ---------------------------------------------------------------------------

async function lockTransfer(client: PoolClient, transferId: string) {
  const res = await client.query(
    `SELECT id, transfer_no, from_location_id, to_location_id, status
       FROM stock_transfers WHERE id = $1 FOR UPDATE`,
    [transferId],
  );
  return res.rowCount ? res.rows[0] : null;
}

type TransferDetail = NonNullable<Awaited<ReturnType<typeof fetchTransferDetail>>>;

/**
 * Dispatch a draft transfer — in ONE transaction, in two phases:
 *   PLAN  — for each line, lock the source location's batches in
 *           FEFO order and plan the deduction (the chosen batch
 *           alone when one was picked, otherwise FEFO across the
 *           source location) against an in-memory copy of the pool,
 *           so two lines of the same product draw correctly from the
 *           shrinking pool. NO writes happen in this phase.
 *   APPLY — only when every line planned successfully: apply the
 *           deductions, record every slice in
 *           stock_transfer_batches, and flip the status to
 *           in_transit.
 * The two phases matter because withTenant COMMITS when its
 * callback returns normally: an insufficient-stock outcome (409)
 * returned after partial deductions would commit them. Planning
 * first means an error return has written nothing at all.
 */
export async function dispatchTransfer(
  client: PoolClient,
  session: SessionClaims,
  transferId: string,
): Promise<StoreOutcome<TransferDetail>> {
  const head = await lockTransfer(client, transferId);
  if (!head) return { error: "Transfer not found", status: 404, missing: true };
  if (!canTransferAction(head.status as string, "dispatch")) {
    return {
      error: `Transfer ${head.transfer_no as string} cannot be dispatched from its current status`,
      status: 409,
    };
  }
  // (D3) Branch-bound actors may only dispatch a transfer touching
  // their own branch; head office may dispatch any transfer.
  const dispatchRefused = await actorTransferRefusal(
    client,
    session,
    (head.from_location_id as string | null) ?? null,
    (head.to_location_id as string | null) ?? null,
    "from",
  );
  if (dispatchRefused) return dispatchRefused;
  const fromLocationId = (head.from_location_id as string | null) ?? null;
  const items = await client.query(
    `SELECT i.id, i.product_id, i.batch_id, i.qty,
            COALESCE(p.name, i.product_name) AS product_name
       FROM stock_transfer_items i LEFT JOIN products p ON p.id = i.product_id
      WHERE i.transfer_id = $1 ORDER BY i.created_at, i.id`,
    [transferId],
  );
  // PLAN phase — no writes. `remaining` tracks each batch's quantity
  // after the slices planned so far, so repeated lines of one
  // product share one shrinking pool even though the database rows
  // are not deducted yet.
  const remaining = new Map<string, number>();
  const planned: {
    item_id: string;
    allocations: ReturnType<typeof planDispatchAllocation>;
  }[] = [];
  for (const item of items.rows) {
    const batchesRes = await client.query(
      `SELECT id, batch_no, expiry_date::text AS expiry_date, qty_on_hand,
              cost_paisa, location_id, received_at
         FROM stock_batches
        WHERE product_id = $1 AND qty_on_hand > 0
          AND location_id IS NOT DISTINCT FROM $2
        ORDER BY expiry_date NULLS LAST, received_at, id
        FOR UPDATE`,
      [item.product_id, fromLocationId],
    );
    const sourceBatches: SourceBatch[] = batchesRes.rows.map((b) => {
      const id = b.id as string;
      if (!remaining.has(id)) remaining.set(id, num(b.qty_on_hand));
      return {
        id,
        batch_no: b.batch_no as string,
        expiry_date: (b.expiry_date as string | null) ?? null,
        qty_on_hand: remaining.get(id)!,
        cost_paisa: num(b.cost_paisa),
        location_id: (b.location_id as string | null) ?? null,
      };
    });
    // The query already filtered by location; batchesAtLocation is
    // the pure double-check the planning function is specified over.
    const atSource = batchesAtLocation(sourceBatches, fromLocationId);
    const plan = planDispatchAllocation(
      atSource,
      num(item.qty),
      (item.batch_id as string | null) ?? null,
    );
    if (!plan) {
      const available = atSource.reduce(
        (s, b) => Math.round((s + b.qty_on_hand) * 1000) / 1000,
        0,
      );
      return {
        error: `Insufficient stock for "${item.product_name as string}" at the source location: available ${available}, requested ${num(item.qty)}`,
        status: 409,
      };
    }
    for (const alloc of plan) {
      remaining.set(
        alloc.batch_id,
        Math.round((remaining.get(alloc.batch_id)! - alloc.qty) * 1000) / 1000,
      );
    }
    planned.push({ item_id: item.id as string, allocations: plan });
  }
  // APPLY phase — every line planned, so the deductions land whole.
  for (const { item_id, allocations } of planned) {
    for (const alloc of allocations!) {
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand - $2, updated_at = now()
          WHERE id = $1`,
        [alloc.batch_id, alloc.qty],
      );
      await client.query(
        `INSERT INTO stock_transfer_batches
           (tenant_id, transfer_item_id, batch_id, qty, batch_no, expiry_date, cost_paisa)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7)`,
        [
          session.tenantId,
          item_id,
          alloc.batch_id,
          alloc.qty,
          alloc.batch_no,
          alloc.expiry_date,
          alloc.cost_paisa,
        ],
      );
    }
  }
  await client.query(
    `UPDATE stock_transfers
        SET status = 'in_transit', dispatched_by = $1, dispatched_at = now(), updated_at = now()
      WHERE id = $2`,
    [session.userId, transferId],
  );
  await audit(client, session, "retail.transfer.dispatch", "stock_transfer", transferId, {
    transfer_no: head.transfer_no,
    items: items.rowCount,
  });
  return { value: (await fetchTransferDetail(client, transferId))! };
}

/**
 * Receive an in-transit transfer — in ONE transaction: every
 * dispatch allocation is recreated at the destination using the GRN
 * merge rule (038) extended with location: same product + batch_no +
 * expiry + destination location merges (quantities sum, latest cost
 * wins); otherwise a new batch is inserted AT the destination
 * location. Then the status flips to received.
 */
export async function receiveTransfer(
  client: PoolClient,
  session: SessionClaims,
  transferId: string,
): Promise<StoreOutcome<TransferDetail>> {
  const head = await lockTransfer(client, transferId);
  if (!head) return { error: "Transfer not found", status: 404, missing: true };
  if (!canTransferAction(head.status as string, "receive")) {
    return {
      error: `Transfer ${head.transfer_no as string} cannot be received from its current status`,
      status: 409,
    };
  }
  // (D3) Branch-bound actors may only receive a transfer touching
  // their own branch; head office may receive any transfer.
  const receiveRefused = await actorTransferRefusal(
    client,
    session,
    (head.from_location_id as string | null) ?? null,
    (head.to_location_id as string | null) ?? null,
    "to",
  );
  if (receiveRefused) return receiveRefused;
  const toLocationId = (head.to_location_id as string | null) ?? null;
  const allocs = await client.query(
    `SELECT ab.batch_id, ab.qty, ab.batch_no,
            ab.expiry_date::text AS expiry_date, ab.cost_paisa, i.product_id
       FROM stock_transfer_batches ab
       JOIN stock_transfer_items i ON i.id = ab.transfer_item_id
      WHERE i.transfer_id = $1 ORDER BY ab.created_at, ab.id`,
    [transferId],
  );
  const plans = planReceiveMerges(
    allocs.rows.map((a) => ({
      product_id: a.product_id as string,
      batch_id: a.batch_id as string,
      batch_no: a.batch_no as string,
      expiry_date: (a.expiry_date as string | null) ?? null,
      cost_paisa: num(a.cost_paisa),
      qty: num(a.qty),
    })),
    toLocationId,
  );
  for (const plan of plans) {
    const existing = await client.query(
      `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
        WHERE product_id = $1 AND batch_no = $2
          AND expiry_date IS NOT DISTINCT FROM $3::date
          AND location_id IS NOT DISTINCT FROM $4
        FOR UPDATE`,
      [plan.product_id, plan.batch_no, plan.expiry_date, plan.location_id],
    );
    if (existing.rowCount) {
      // (DoE combined) The merged cost is the WEIGHTED AVERAGE of
      // the pile on hand and the incoming quantity — same rule as
      // GRN merges (DoE money train A): a transfer at a new cost
      // never reprices the units already on the destination shelf.
      const oldQty = num(existing.rows[0].qty_on_hand);
      const oldCost = num(existing.rows[0].cost_paisa);
      const mergedCost = weightedAverageCostPaisa(
        oldQty,
        oldCost,
        plan.qty,
        plan.cost_paisa,
      );
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand + $1, cost_paisa = $2, updated_at = now()
          WHERE id = $3`,
        [plan.qty, mergedCost, existing.rows[0].id],
      );
    } else {
      await client.query(
        `INSERT INTO stock_batches
           (tenant_id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, location_id)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7)`,
        [
          session.tenantId,
          plan.product_id,
          plan.batch_no,
          plan.expiry_date,
          plan.qty,
          plan.cost_paisa,
          plan.location_id,
        ],
      );
    }
  }
  await client.query(
    `UPDATE stock_transfers
        SET status = 'received', received_by = $1, received_at = now(), updated_at = now()
      WHERE id = $2`,
    [session.userId, transferId],
  );
  await audit(client, session, "retail.transfer.receive", "stock_transfer", transferId, {
    transfer_no: head.transfer_no,
    allocations: allocs.rowCount,
  });
  return { value: (await fetchTransferDetail(client, transferId))! };
}

/**
 * Cancel a transfer from draft or in_transit. From draft nothing has
 * moved, so only the status flips. From in_transit, every dispatch
 * allocation is returned to its exact source batch row in the same
 * transaction (the batch rows still exist — stock_transfer_batches
 * holds them under a RESTRICT foreign key).
 */
export async function cancelTransfer(
  client: PoolClient,
  session: SessionClaims,
  transferId: string,
): Promise<StoreOutcome<TransferDetail>> {
  const head = await lockTransfer(client, transferId);
  if (!head) return { error: "Transfer not found", status: 404, missing: true };
  if (!canTransferAction(head.status as string, "cancel")) {
    return {
      error: `Transfer ${head.transfer_no as string} cannot be cancelled from its current status`,
      status: 409,
    };
  }
  // (D3) Branch-bound actors may only cancel a transfer touching
  // their own branch; head office may cancel any transfer.
  const cancelRefused = await actorTransferRefusal(
    client,
    session,
    (head.from_location_id as string | null) ?? null,
    (head.to_location_id as string | null) ?? null,
  );
  if (cancelRefused) return cancelRefused;
  let returned = 0;
  if (head.status === "in_transit") {
    const allocs = await client.query(
      `SELECT ab.batch_id, ab.qty
         FROM stock_transfer_batches ab
         JOIN stock_transfer_items i ON i.id = ab.transfer_item_id
        WHERE i.transfer_id = $1`,
      [transferId],
    );
    for (const a of allocs.rows) {
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand + $2, updated_at = now()
          WHERE id = $1`,
        [a.batch_id, num(a.qty)],
      );
      returned++;
    }
  }
  await client.query(
    `UPDATE stock_transfers SET status = 'cancelled', updated_at = now() WHERE id = $1`,
    [transferId],
  );
  await audit(client, session, "retail.transfer.cancel", "stock_transfer", transferId, {
    transfer_no: head.transfer_no,
    from_status: head.status,
    allocations_returned: returned,
  });
  return { value: (await fetchTransferDetail(client, transferId))! };
}

// ---------------------------------------------------------------------------
// Transfers — report (Dec 8, 2026, owner order: Branch 1 → Branch 2
// transfer record with a report in Reports AND in Stock, category-wise).
// One item-level row per transfer line, so the report and the Stock
// tab can filter by category and the download can match the screen
// row for row. Value comes from the dispatch allocations (qty ×
// cost); a draft has no allocations yet, so its value is 0 and its
// unit cost is null (the UI shows "—").
// ---------------------------------------------------------------------------

export interface TransferReportRow {
  transfer_id: string;
  transfer_no: string;
  created_at: string;
  created_date: string;
  dispatched_at: string | null;
  received_at: string | null;
  status: string;
  from_location_id: string | null;
  from_location_name: string;
  from_branch_id: string | null;
  from_branch_name: string;
  to_location_id: string | null;
  to_location_name: string;
  to_branch_id: string | null;
  to_branch_name: string;
  product_id: string;
  product_name: string;
  sku: string;
  category: string | null;
  qty: number;
  unit_cost_paisa: number | null;
  value_paisa: number;
}

export interface TransferReportFilters {
  /** NULL = all branches. */
  branchId?: string | null;
  /** PKT dates (YYYY-MM-DD); NULL = no date filter (all time). */
  from?: string | null;
  to?: string | null;
  /** "all" or one of the transfer statuses. */
  status?: string;
  /** "all", a category name, or "none" (no category). */
  category?: string;
  /** Matches transfer no / product name / SKU in SQL. */
  q?: string;
}

export interface TransferReportCategory {
  /** "none" when the product has no category. */
  value: string;
  label: string;
  rows: number;
}

const TRANSFER_REPORT_WHERE = `($1::uuid IS NULL
     OR COALESCE(fl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) = $1
     OR COALESCE(tl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) = $1)
    AND ($2::date IS NULL OR (t.created_at AT TIME ZONE 'Asia/Karachi')::date >= $2::date)
    AND ($3::date IS NULL OR (t.created_at AT TIME ZONE 'Asia/Karachi')::date <= $3::date)
    AND ($4::text IS NULL OR t.status = $4)
    AND ($6::text IS NULL OR t.transfer_no ILIKE $6 ESCAPE '\\' OR p.name ILIKE $6 ESCAPE '\\' OR p.sku ILIKE $6 ESCAPE '\\')`;

const TRANSFER_REPORT_FROM = `stock_transfers t
  JOIN stock_transfer_items i ON i.transfer_id = t.id
  JOIN products p ON p.id = i.product_id
  LEFT JOIN stock_locations fl ON fl.id = t.from_location_id
  LEFT JOIN stock_locations tl ON tl.id = t.to_location_id
  LEFT JOIN branches fb ON fb.id = fl.branch_id
  LEFT JOIN branches tb ON tb.id = tl.branch_id
  LEFT JOIN (
    SELECT transfer_item_id,
           SUM(qty * cost_paisa)::bigint AS value_paisa,
           CASE WHEN SUM(qty) > 0 THEN ROUND(SUM(qty * cost_paisa) / SUM(qty))::bigint ELSE NULL END AS unit_cost_paisa
      FROM stock_transfer_batches GROUP BY transfer_item_id
  ) ab ON ab.transfer_item_id = i.id`;

export async function fetchTransferReport(
  client: PoolClient,
  opts: TransferReportFilters = {},
): Promise<{
  rows: TransferReportRow[];
  categories: TransferReportCategory[];
  totals: { transfers: number; qty: number; value_paisa: number };
}> {
  const branchId = opts.branchId ?? null;
  const from = opts.from ?? null;
  const to = opts.to ?? null;
  const status = opts.status && opts.status !== "all" ? opts.status : null;
  const category = opts.category ?? "all";
  const rawQ = (opts.q ?? "").trim();
  const pattern =
    rawQ === "" ? null : `%${rawQ.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  // The category predicate is $5 and is applied to the rows query
  // only — the category bar counts run under the same filters
  // WITHOUT it, so picking a category never collapses the bar.
  // Both queries carry `($5::text IS NULL OR TRUE)`: when the
  // category is "all"/"none" $5 is NULL and otherwise unreferenced,
  // and Postgres refuses an untyped parameter (42P18, drive-caught).
  const categoryWhere =
    category === "all"
      ? "TRUE"
      : category === "none"
        ? "(p.category IS NULL OR btrim(p.category) = '')"
        : "p.category = $5";
  const rowsRes = await client.query(
    `SELECT t.id AS transfer_id, t.transfer_no,
            t.created_at, (t.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS created_date,
            t.dispatched_at, t.received_at, t.status,
            t.from_location_id, COALESCE(fl.name, 'Main Store') AS from_location_name,
            COALESCE(fl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) AS from_branch_id,
            COALESCE(fb.name, (SELECT name FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) AS from_branch_name,
            t.to_location_id, COALESCE(tl.name, 'Main Store') AS to_location_name,
            COALESCE(tl.branch_id, (SELECT id FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) AS to_branch_id,
            COALESCE(tb.name, (SELECT name FROM branches WHERE tenant_id = t.tenant_id ORDER BY is_active DESC, created_at, name LIMIT 1)) AS to_branch_name,
            i.product_id, p.name AS product_name, p.sku, p.category,
            i.qty,
            ab.unit_cost_paisa AS unit_cost_paisa,
            COALESCE(ab.value_paisa, 0) AS value_paisa
       FROM ${TRANSFER_REPORT_FROM}
      WHERE ${TRANSFER_REPORT_WHERE} AND ${categoryWhere}
        AND ($5::text IS NULL OR TRUE)
      ORDER BY t.created_at DESC, t.transfer_no, p.name`,
    [branchId, from, to, status, category === "all" || category === "none" ? null : category, pattern],
  );
  const catsRes = await client.query(
    `SELECT COALESCE(NULLIF(btrim(p.category), ''), 'No category') AS label,
            CASE WHEN p.category IS NULL OR btrim(p.category) = '' THEN 'none' ELSE p.category END AS value,
            COUNT(*)::int AS rows
       FROM ${TRANSFER_REPORT_FROM}
      WHERE ${TRANSFER_REPORT_WHERE} AND ($5::text IS NULL OR TRUE)
      GROUP BY label, value
      ORDER BY rows DESC, label`,
    [branchId, from, to, status, null, pattern],
  );
  const rows: TransferReportRow[] = rowsRes.rows.map((r) => ({
    transfer_id: r.transfer_id as string,
    transfer_no: r.transfer_no as string,
    created_at: r.created_at as string,
    created_date: r.created_date as string,
    dispatched_at: (r.dispatched_at as string | null) ?? null,
    received_at: (r.received_at as string | null) ?? null,
    status: r.status as string,
    from_location_id: (r.from_location_id as string | null) ?? null,
    from_location_name: r.from_location_name as string,
    from_branch_id: (r.from_branch_id as string | null) ?? null,
    from_branch_name: r.from_branch_name as string,
    to_location_id: (r.to_location_id as string | null) ?? null,
    to_location_name: r.to_location_name as string,
    to_branch_id: (r.to_branch_id as string | null) ?? null,
    to_branch_name: r.to_branch_name as string,
    product_id: r.product_id as string,
    product_name: r.product_name as string,
    sku: r.sku as string,
    category: (r.category as string | null) ?? null,
    qty: num(r.qty),
    unit_cost_paisa:
      r.unit_cost_paisa === null || r.unit_cost_paisa === undefined
        ? null
        : num(r.unit_cost_paisa),
    value_paisa: num(r.value_paisa),
  }));
  const categories: TransferReportCategory[] = catsRes.rows.map((r) => ({
    value: r.value as string,
    label: r.label as string,
    rows: num(r.rows),
  }));
  const totals = {
    transfers: new Set(rows.map((r) => r.transfer_id)).size,
    qty: Math.round(rows.reduce((s, r) => s + r.qty, 0) * 1000) / 1000,
    value_paisa: rows.reduce((s, r) => s + r.value_paisa, 0),
  };
  return { rows, categories, totals };
}
