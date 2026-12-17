// DB access for retail purchase orders (167, Phase 1 stock truth).
// A PO records what was ordered from a supplier BEFORE goods arrive.
// Receiving a PO raises a GRN through the existing GRN machinery
// (createGrn + receiveGrn + postGrn in lib/retail-stock-store.ts) inside the
// SAME transaction, so stock lands through exactly one path and a
// purchase can never be double-counted: the GRN row carries po_id,
// the PO lines carry qty_received, and the PO status flips in the
// same commit as the stock_batches merges.
// Every query runs inside the caller's withTenant transaction, so
// RLS confines all reads/writes to the caller's tenant.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { todayInKarachi } from "@/lib/customers";
import { audit } from "@/lib/api";
import {
  createGrn,
  postGrn,
  receiveGrn,
  resolveDefaultGrnLocationId,
} from "@/lib/retail-stock-store";
import { shiftDateSql } from "@/lib/retail-shift-time";
import {
  PO_CANCELLABLE,
  poStatusAfterApprove,
  poStatusAfterReceive,
  poTotalPaisa,
  type PoInput,
  type PoStatus,
} from "@/lib/retail-purchase-orders";

export interface PoLine {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  base_unit: string;
  qty: number;
  qty_received: number;
  cost_paisa: number;
  batch_no: string | null;
  expiry_date: string | null;
  line_total_paisa: number;
}

export interface PoSummary {
  id: string;
  po_no: string;
  supplier_id: string | null;
  supplier_name: string;
  branch_id: string | null;
  status: PoStatus;
  note: string | null;
  total_cost_paisa: number;
  received_cost_paisa: number;
  item_count: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines: PoLine[];
  /** GRNs raised by receiving this PO (grn_no + status). */
  grns: { id: string; grn_no: string; status: string }[];
}

const PO_COLS =
  "id, branch_id, supplier_id, supplier_name, po_no, status, note, total_cost_paisa, created_by, created_at, updated_at";

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

async function fetchPoDetail(client: PoolClient, poId: string): Promise<PoSummary | null> {
  const head = await client.query(
    `SELECT ${PO_COLS} FROM retail_purchase_orders WHERE id = $1`,
    [poId],
  );
  if (head.rowCount === 0) return null;
  const h = head.rows[0];
  const linesRes = await client.query(
    `SELECT l.id, l.product_id, COALESCE(p.name, l.product_name) AS product_name,
            COALESCE(p.sku, l.product_sku) AS sku, p.base_unit,
            l.qty, l.qty_received, l.cost_paisa, l.batch_no,
            l.expiry_date::text AS expiry_date
       FROM retail_purchase_order_items l
       LEFT JOIN products p ON p.id = l.product_id
      WHERE l.po_id = $1 ORDER BY l.created_at, l.id`,
    [poId],
  );
  const lines: PoLine[] = linesRes.rows.map((r) => ({
    id: r.id as string,
    product_id: r.product_id as string,
    product_name: r.product_name as string,
    sku: r.sku as string,
    base_unit: r.base_unit as string,
    qty: Number(r.qty),
    qty_received: Number(r.qty_received),
    cost_paisa: Number(r.cost_paisa),
    batch_no: (r.batch_no as string | null) ?? null,
    expiry_date: (r.expiry_date as string | null) ?? null,
    line_total_paisa: Math.round(Number(r.qty) * Number(r.cost_paisa)),
  }));
  const grnsRes = await client.query(
    `SELECT id, grn_no, status FROM retail_grns WHERE po_id = $1 ORDER BY created_at, id`,
    [poId],
  );
  const receivedCost = lines.reduce(
    (s, l) => s + Math.round(l.qty_received * l.cost_paisa),
    0,
  );
  return {
    id: h.id as string,
    po_no: h.po_no as string,
    supplier_id: (h.supplier_id as string | null) ?? null,
    supplier_name: h.supplier_name as string,
    branch_id: (h.branch_id as string | null) ?? null,
    status: h.status as PoStatus,
    note: (h.note as string | null) ?? null,
    total_cost_paisa: Number(h.total_cost_paisa),
    received_cost_paisa: receivedCost,
    item_count: lines.length,
    created_by: h.created_by as string,
    created_at: h.created_at as string,
    updated_at: h.updated_at as string,
    lines,
    grns: grnsRes.rows.map((r) => ({
      id: r.id as string,
      grn_no: r.grn_no as string,
      status: r.status as string,
    })),
  };
}

export async function createPo(
  client: PoolClient,
  session: SessionClaims,
  input: PoInput,
): Promise<{ po: PoSummary } | { error: string }> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [session.tenantId]);
  if (input.supplierId) {
    const s = await client.query("SELECT id FROM suppliers WHERE id = $1", [input.supplierId]);
    if (s.rowCount === 0) return { error: "Supplier not found" };
  }
  if (input.branchId) {
    const b = await client.query("SELECT id FROM branches WHERE id = $1", [input.branchId]);
    if (b.rowCount === 0) return { error: "Branch not found" };
  }
  for (const item of input.items) {
    const p = await client.query("SELECT id FROM products WHERE id = $1", [item.productId]);
    if (p.rowCount === 0) return { error: "One of the selected products no longer exists" };
  }
  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(po_no FROM 4))::bigint), 0) + 1 AS n
       FROM retail_purchase_orders WHERE po_no ~ '^PO-[0-9]+$'`,
  );
  const poNo = `PO-${seq.rows[0].n}`;
  const total = poTotalPaisa(input.items);
  const head = await client.query(
    `INSERT INTO retail_purchase_orders
       (tenant_id, branch_id, supplier_id, supplier_name, po_no, status, note, total_cost_paisa, created_by)
     VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8) RETURNING id`,
    [
      session.tenantId,
      input.branchId ?? null,
      input.supplierId ?? null,
      input.supplierName,
      poNo,
      input.note ?? null,
      total,
      session.userId,
    ],
  );
  const poId = head.rows[0].id as string;
  for (const item of input.items) {
    await client.query(
      `INSERT INTO retail_purchase_order_items
         (tenant_id, po_id, product_id, qty, cost_paisa, batch_no, expiry_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [session.tenantId, poId, item.productId, item.qty, item.costPaisa, item.batchNo ?? null, item.expiryDate ?? null],
    );
  }
  await audit(client, session, "retail.po.create", "retail_purchase_order", poId, {
    po_no: poNo,
    supplier_name: input.supplierName,
    total_cost_paisa: total,
    items: input.items.length,
  });
  return { po: (await fetchPoDetail(client, poId)) as PoSummary };
}

export async function fetchPoList(
  client: PoolClient,
  opts: {
    status?: PoStatus | null;
    search?: string | null;
    limit?: number;
    /** Date filter (owner Dec 17, 2026): shift-date bounds on
     *  created_at, applied in SQL before the LIMIT — a client-side
     *  filter over the capped page would silently miss older
     *  orders. Null/absent = no bound (All time, the old view). */
    from?: string | null;
    to?: string | null;
  },
): Promise<PoSummary[]> {
  const values: unknown[] = [];
  const where: string[] = [];
  if (opts.status) {
    values.push(opts.status);
    where.push(`status = $${values.length}`);
  }
  if (opts.search) {
    values.push(`%${opts.search}%`);
    where.push(`(po_no ILIKE $${values.length} OR supplier_name ILIKE $${values.length})`);
  }
  if (opts.from) {
    values.push(opts.from);
    where.push(`${shiftDateSql("created_at")} >= $${values.length}::date`);
  }
  if (opts.to) {
    values.push(opts.to);
    where.push(`${shiftDateSql("created_at")} <= $${values.length}::date`);
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  values.push(limit);
  const res = await client.query(
    `SELECT id FROM retail_purchase_orders
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
    values,
  );
  const out: PoSummary[] = [];
  for (const r of res.rows) {
    const detail = await fetchPoDetail(client, r.id as string);
    if (detail) out.push(detail);
  }
  return out;
}

export async function getPo(
  client: PoolClient,
  poId: string,
): Promise<PoSummary | null> {
  return fetchPoDetail(client, poId);
}

async function lockPo(
  client: PoolClient,
  poId: string,
): Promise<{ id: string; po_no: string; status: PoStatus } | null> {
  const res = await client.query(
    `SELECT id, po_no, status FROM retail_purchase_orders WHERE id = $1 FOR UPDATE`,
    [poId],
  );
  if (res.rowCount === 0) return null;
  return res.rows[0] as { id: string; po_no: string; status: PoStatus };
}

export async function approvePo(
  client: PoolClient,
  session: SessionClaims,
  poId: string,
  approvalRequired: boolean,
): Promise<{ po: PoSummary } | { error: string; missing?: boolean }> {
  const locked = await lockPo(client, poId);
  if (!locked) return { error: "Purchase order not found", missing: true };
  if (locked.status !== "draft") {
    return { error: `Only a draft order can be approved — this one is ${locked.status}` };
  }
  const next = poStatusAfterApprove(approvalRequired);
  await client.query(
    `UPDATE retail_purchase_orders SET status = $1, updated_at = now() WHERE id = $2`,
    [next, poId],
  );
  await audit(client, session, "retail.po.approve", "retail_purchase_order", poId, {
    po_no: locked.po_no,
    status: next,
    approval_required: approvalRequired,
  });
  return { po: (await fetchPoDetail(client, poId)) as PoSummary };
}

export async function markPoOrdered(
  client: PoolClient,
  session: SessionClaims,
  poId: string,
): Promise<{ po: PoSummary } | { error: string; missing?: boolean }> {
  const locked = await lockPo(client, poId);
  if (!locked) return { error: "Purchase order not found", missing: true };
  if (locked.status !== "approved") {
    return { error: `Only an approved order can be marked as ordered — this one is ${locked.status}` };
  }
  await client.query(
    `UPDATE retail_purchase_orders SET status = 'ordered', updated_at = now() WHERE id = $1`,
    [poId],
  );
  await audit(client, session, "retail.po.order", "retail_purchase_order", poId, {
    po_no: locked.po_no,
    status: "ordered",
  });
  return { po: (await fetchPoDetail(client, poId)) as PoSummary };
}

export async function cancelPo(
  client: PoolClient,
  session: SessionClaims,
  poId: string,
): Promise<{ po: PoSummary } | { error: string; missing?: boolean }> {
  const locked = await lockPo(client, poId);
  if (!locked) return { error: "Purchase order not found", missing: true };
  if (!PO_CANCELLABLE.includes(locked.status)) {
    return { error: `A ${locked.status} order cannot be cancelled — undo a received order with a purchase return` };
  }
  await client.query(
    `UPDATE retail_purchase_orders SET status = 'cancelled', updated_at = now() WHERE id = $1`,
    [poId],
  );
  await audit(client, session, "retail.po.cancel", "retail_purchase_order", poId, {
    po_no: locked.po_no,
    status: "cancelled",
  });
  return { po: (await fetchPoDetail(client, poId)) as PoSummary };
}

/** A PO-receive step failure after writes began — thrown so the
 *  caller's transaction rolls back whole; the route maps it to
 *  a plain 400. */
export class PoReceiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoReceiveError";
  }
}

export interface PoReceiveLine {
  lineId: string;
  qtyReceived: number;
}

/**
 * Receive (part of) a PO. In ONE transaction: lock the PO, validate
 * every line against what is still outstanding, raise a GRN for the
 * received quantities through createGrn, receive it through
 * receiveGrn and post it through postGrn in the same transaction
 * (180: a PO receipt is goods that physically arrived against an
 * order, so record + post happen together here — the standalone
 * GRN wizard splits them, but a PO receive still lands stock in
 * one action), link the GRN to the PO, advance qty_received, and
 * flip the PO status. Any failure rolls the whole receive back —
 * stock and PO can never disagree.
 */
export async function receivePo(
  client: PoolClient,
  session: SessionClaims,
  poId: string,
  input: { lines: PoReceiveLine[]; locationId?: string | null },
): Promise<{ po: PoSummary; grnNo: string } | { error: string; missing?: boolean }> {
  const locked = await lockPo(client, poId);
  if (!locked) return { error: "Purchase order not found", missing: true };
  if (locked.status !== "ordered" && locked.status !== "partially_received") {
    return { error: `Only an ordered purchase order can be received — this one is ${locked.status}` };
  }
  const detail = (await fetchPoDetail(client, poId)) as PoSummary;
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    return { error: "Choose what arrived before receiving" };
  }
  const byId = new Map(detail.lines.map((l) => [l.id, l]));
  // (Mix4 A) Aggregate duplicate entries for one PO line before
  // the outstanding check: [{10}, {10}] against 10 outstanding
  // each passed alone and received 20 (Rs 10,000 of stock and
  // payable against a Rs 5,000 order).
  const wantedByLine = new Map<string, number>();
  for (const req of input.lines) {
    const line = byId.get(req.lineId);
    if (!line) return { error: "One of the received lines no longer exists" };
    const qty = Math.round(Number(req.qtyReceived) * 1000) / 1000;
    if (!Number.isFinite(qty) || qty <= 0) {
      return { error: `Line ${line.product_name}: received quantity must be above 0` };
    }
    wantedByLine.set(req.lineId, round3((wantedByLine.get(req.lineId) ?? 0) + qty));
  }
  const received: { line: PoLine; qty: number }[] = [];
  for (const [lineId, qty] of wantedByLine) {
    const line = byId.get(lineId)!;
    const remaining = round3(line.qty - line.qty_received);
    if (qty > remaining) {
      return {
        error: `Line ${line.product_name}: only ${remaining} ${line.base_unit} is still outstanding`,
      };
    }
    received.push({ line, qty });
  }
  // (Mix4 A) Default the receiving location to the PO branch's
  // main store (the GRN Receive flow's rule). Without it a
  // location-less receive failed at post AFTER create+receive,
  // and withTenant committed that received-but-unposted GRN —
  // a retry raised a second GRN and posting the orphan later
  // doubled stock and payable.
  let locationId = input.locationId ?? null;
  if (!locationId) {
    const resolved = await resolveDefaultGrnLocationId(
      client,
      session,
      detail.branch_id,
    );
    locationId = resolved.locationId;
    if (resolved.branchScoped && !locationId) {
      return {
        error:
          "No main store location found for this branch — choose a receiving location before receiving",
      };
    }
  }
  // Raise the GRN through the existing machinery — same validation,
  // same batch merge, same audit trail as a manual GRN.
  const grn = await createGrn(client, session, {
    supplier_name: detail.supplier_name,
    supplier_id: detail.supplier_id,
    branch_id: detail.branch_id,
    items: received.map(({ line, qty }) => ({
      product_id: line.product_id,
      qty,
      cost_paisa: line.cost_paisa,
      batch_no: line.batch_no,
      expiry_date: line.expiry_date,
      // MFG defaults to the receive day, same as a manual GRN
      // (parseGrnBody) — the batch always has an MFG to print.
      mfg_date: todayInKarachi(),
    })),
  });
  // Any step failure THROWS so withTenant rolls the whole
  // receive back — returning the error would commit the GRN
  // rows already written (see above).
  if ("error" in grn) throw new PoReceiveError(grn.error);
  const receivedGrn = await receiveGrn(client, session, grn.grn.id);
  if ("error" in receivedGrn) throw new PoReceiveError(receivedGrn.error);
  // (180) Post in the same transaction — a PO receipt lands stock
  // at once, exactly as it did when receive posted stock itself.
  const postedGrn = await postGrn(client, session, grn.grn.id, {
    locationId,
  });
  if ("error" in postedGrn) throw new PoReceiveError(postedGrn.error);
  await client.query(
    `UPDATE retail_grns SET po_id = $1 WHERE id = $2`,
    [poId, grn.grn.id],
  );
  for (const { line, qty } of received) {
    await client.query(
      `UPDATE retail_purchase_order_items
          SET qty_received = qty_received + $1, updated_at = now()
        WHERE id = $2`,
      [qty, line.id],
    );
  }
  const after = (await fetchPoDetail(client, poId)) as PoSummary;
  const next = poStatusAfterReceive(
    after.lines.map((l) => ({ qty: l.qty, qtyReceived: l.qty_received })),
  );
  await client.query(
    `UPDATE retail_purchase_orders SET status = $1, updated_at = now() WHERE id = $2`,
    [next, poId],
  );
  await audit(client, session, "retail.po.receive", "retail_purchase_order", poId, {
    po_no: locked.po_no,
    grn_no: receivedGrn.grn.grn_no,
    status: next,
    lines: received.length,
  });
  return {
    po: (await fetchPoDetail(client, poId)) as PoSummary,
    grnNo: receivedGrn.grn.grn_no,
  };
}
