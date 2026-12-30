// Record sync receivers (owner Dec 22, 2026): purchase
// returns, stock adjustments/counts/transfers, held bills and
// session opens recorded offline land on live here, exact and
// once. Same rules as the money receivers: the row keeps its
// offline UUID (re-push = duplicate, nothing changes), figures
// land as stored, the journal leg re-posts through the same
// helper the live route uses, and a conflict parks or logs —
// never a silent overwrite or a double stock move.

import { OfflineSyncParkError } from "./offline-master-sync.ts";

interface QueryClient {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}

export const RECORD_SYNC_ENTITIES = [
  "purchase_return",
  "stock_adjustment",
  "stock_count",
  "stock_transfer",
  "held_receipt",
  "session_open",
] as const;

export interface RecordSyncDeps {
  journalPurchaseReturn: (
    client: never,
    session: { tenantId: string; userId: string; pinVerified: boolean; role: string | null },
    args: {
      returnId: string; returnNo: string; supplierName: string;
      amountPaisa: number; entryDate: string; branchId: string | null;
    },
  ) => Promise<{ journalEntryId: string | null } | { status: number; payload: { error?: string } }>;
  journalPurchaseReturnReversal: RecordSyncDeps["journalPurchaseReturn"];
  audit: (
    client: never,
    session: { tenantId: string; userId: string; pinVerified: boolean; role: string | null },
    action: string,
    entityType: string,
    entityId: string | null,
    details?: Record<string, unknown>,
  ) => Promise<void>;
}

export interface RecordSyncOutcome {
  duplicate: boolean;
  id: string;
  note?: string;
  conflict?: {
    entity: string; entityId: string; winner: string;
    winnerAt: string | null; loserAt: string | null;
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : null);
const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown, max = 1000) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const ts = (v: unknown) => {
  // pg returns timestamptz as JS Date objects, not strings — the
  // string-only parse made every live-row comparison NaN and the
  // newer-wins guard silently never fired (owner Dec 27, 2026,
  // same root cause as offline-master-sync).
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const n = Date.parse(typeof v === "string" ? v : "");
  return Number.isFinite(n) ? n : NaN;
};

interface Ctx {
  tenantId: string;
  syncUserId: string;
  deps: RecordSyncDeps;
}
const sessionFor = (ctx: Ctx, userId: string) => ({
  tenantId: ctx.tenantId, userId, pinVerified: false, role: null,
});

async function actor(
  client: QueryClient, ctx: Ctx, candidate: unknown,
): Promise<string> {
  const id = uuid(candidate);
  if (id) {
    const r = await client.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [ctx.tenantId, id],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (r.rows[0]) return String(r.rows[0].id);
  }
  return ctx.syncUserId;
}

async function productExists(client: QueryClient, ctx: Ctx, productId: string) {
  const r = await client.query(
    `SELECT id, cost_paisa FROM products WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [ctx.tenantId, productId],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return r.rows[0] ?? null;
}

/**
 * Deduct qty from live batches FEFO (named batch first when it
 * exists on live). Stock floors at zero: if live already sold
 * part of it, the shortfall is returned for the conflict log
 * instead of driving a batch negative or stranding the money.
 */
async function deductStock(
  client: QueryClient,
  ctx: Ctx,
  productId: string,
  qty: number,
  opts: { batchId?: string | null; locationId?: string | null } = {},
): Promise<number> {
  let remaining = qty;
  if (opts.batchId) {
    const b = await client.query(
      `SELECT id, qty_on_hand FROM stock_batches
        WHERE tenant_id = $1 AND id = $2 AND product_id = $3 FOR UPDATE`,
      [ctx.tenantId, opts.batchId, productId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (b.rows[0]) {
      const take = Math.min(remaining, Math.max(0, num(b.rows[0].qty_on_hand)));
      if (take > 0) {
        await client.query(
          `UPDATE stock_batches SET qty_on_hand = qty_on_hand - $1, updated_at = now() WHERE id = $2`,
          [take, b.rows[0].id],
        );
        remaining -= take;
      }
    }
  }
  if (remaining > 0) {
    const batches = await client.query(
      `SELECT id, qty_on_hand FROM stock_batches
        WHERE tenant_id = $1 AND product_id = $2 AND qty_on_hand > 0
          AND ($3::uuid IS NULL OR location_id IS NOT DISTINCT FROM $3::uuid)
        ORDER BY expiry_date NULLS LAST, received_at, id FOR UPDATE`,
      [ctx.tenantId, productId, opts.locationId ?? null],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    for (const b of batches.rows) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Math.max(0, num(b.qty_on_hand)));
      if (take <= 0) continue;
      await client.query(
        `UPDATE stock_batches SET qty_on_hand = qty_on_hand - $1, updated_at = now() WHERE id = $2`,
        [take, b.id],
      );
      remaining -= take;
    }
  }
  return remaining;
}

/** Add qty back into a batch pile (merge by identity, like GRN). */
async function addStock(
  client: QueryClient,
  ctx: Ctx,
  productId: string,
  qty: number,
  opts: {
    batchId?: string | null; locationId?: string | null;
    batchNo?: string | null; expiryDate?: string | null; costPaisa?: number;
  } = {},
) {
  if (qty <= 0) return;
  if (opts.batchId) {
    const b = await client.query(
      `SELECT id FROM stock_batches WHERE tenant_id = $1 AND id = $2 AND product_id = $3 FOR UPDATE`,
      [ctx.tenantId, opts.batchId, productId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (b.rows[0]) {
      await client.query(
        `UPDATE stock_batches SET qty_on_hand = qty_on_hand + $1, updated_at = now() WHERE id = $2`,
        [qty, b.rows[0].id],
      );
      return;
    }
  }
  const batchNo = opts.batchNo?.trim() || "NO-BATCH";
  const existing = await client.query(
    `SELECT id FROM stock_batches
      WHERE tenant_id = $1 AND product_id = $2 AND batch_no = $3
        AND expiry_date IS NOT DISTINCT FROM $4::date
        AND location_id IS NOT DISTINCT FROM $5::uuid
      ORDER BY received_at, id LIMIT 1 FOR UPDATE`,
    [ctx.tenantId, productId, batchNo, opts.expiryDate ?? null, opts.locationId ?? null],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  if (existing.rows[0]) {
    await client.query(
      `UPDATE stock_batches SET qty_on_hand = qty_on_hand + $1, updated_at = now() WHERE id = $2`,
      [qty, existing.rows[0].id],
    );
    return;
  }
  const prod = await productExists(client, ctx, productId);
  await client.query(
    `INSERT INTO stock_batches
       (tenant_id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, location_id)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7)`,
    [
      ctx.tenantId, productId, batchNo, opts.expiryDate ?? null, qty,
      Math.trunc(opts.costPaisa ?? num(prod?.cost_paisa)), opts.locationId ?? null,
    ],
  );
}

async function ensureSupplier(
  client: QueryClient, ctx: Ctx,
  supplierId: string | null, name: string, phone: string | null,
): Promise<string | null> {
  if (supplierId) {
    const r = await client.query(
      `SELECT id FROM suppliers WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [ctx.tenantId, supplierId],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (r.rows[0]) return String(r.rows[0].id);
  }
  const byName = await client.query(
    `SELECT id FROM suppliers
      WHERE tenant_id = $1 AND lower(btrim(name)) = lower(btrim($2)) LIMIT 1`,
    [ctx.tenantId, name],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  if (byName.rows[0]) return String(byName.rows[0].id);
  if (!supplierId) return null;
  await client.query(
    `INSERT INTO suppliers (id, tenant_id, name, phone) VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO NOTHING`,
    [supplierId, ctx.tenantId, name, phone],
  ).catch(() => {});
  return supplierId;
}

// ---------------------------------------------------------------- purchase return

async function receivePurchaseReturn(
  client: QueryClient, ctx: Ctx, p: Record<string, unknown>,
): Promise<RecordSyncOutcome> {
  const id = uuid(p.id);
  const lines = Array.isArray(p.lines) ? (p.lines as Record<string, unknown>[]) : [];
  if (!id || !lines.length || !["sent", "cancelled"].includes(String(p.status))) {
    throw new OfflineSyncParkError("This offline purchase return is incomplete — parked for checking");
  }
  for (const line of lines) {
    const productId = uuid(line.productId);
    if (!productId || num(line.qty) <= 0 || !(await productExists(client, ctx, productId))) {
      throw new OfflineSyncParkError(
        "This offline purchase return carries a product that is not on the live server — parked for checking",
      );
    }
  }
  const existing = (
    await client.query(
      `SELECT id, status, return_no, total_claim_paisa, journal_entry_id
         FROM retail_purchase_returns WHERE id = $1 LIMIT 1`,
      [id],
    )
  ).rows[0] as Record<string, unknown> | undefined;
  const supplierName = str(p.supplierName, 200) ?? "Supplier";
  const claim = Math.trunc(num(p.totalClaimPaisa));
  const branchId = uuid(p.branchId);
  const entryDate =
    (typeof p.sentAt === "string" ? p.sentAt.slice(0, 10) : null) ??
    (typeof p.createdAt === "string" ? p.createdAt.slice(0, 10) : null) ??
    new Date().toISOString().slice(0, 10);
  const actorId = await actor(client, ctx, p.sentBy ?? p.createdBy);
  const session = sessionFor(ctx, actorId);

  const applyStock = async (direction: 1 | -1) => {
    let shortfall = 0;
    for (const line of lines) {
      const productId = uuid(line.productId) as string;
      if (direction < 0) {
        shortfall += await deductStock(client, ctx, productId, num(line.qty), {
          batchId: uuid(line.batchId),
        });
      } else {
        await addStock(client, ctx, productId, num(line.qty), {
          batchId: uuid(line.batchId),
          costPaisa: Math.trunc(num(line.costPaisa)),
        });
      }
    }
    return shortfall;
  };

  if (existing) {
    if (existing.status === p.status && num(existing.total_claim_paisa) === claim) {
      return { duplicate: true, id, note: String(existing.return_no) };
    }
    if (existing.status === "sent" && p.status === "cancelled") {
      await applyStock(1);
      const reversal = await ctx.deps.journalPurchaseReturnReversal(
        client as never, session,
        { returnId: id, returnNo: String(existing.return_no), supplierName, amountPaisa: claim, entryDate, branchId },
      );
      if ("status" in reversal) {
        throw new OfflineSyncParkError(reversal.payload?.error ?? "The purchase return reversal could not be journalled — parked for checking");
      }
      await client.query(
        `UPDATE retail_purchase_returns SET status = 'cancelled', updated_at = now() WHERE id = $1`,
        [id],
      );
      return { duplicate: false, id, note: String(existing.return_no) };
    }
    if (existing.status === "cancelled" && p.status === "sent") {
      const shortfall = await applyStock(-1);
      const journal = await ctx.deps.journalPurchaseReturn(
        client as never, session,
        { returnId: id, returnNo: String(existing.return_no), supplierName, amountPaisa: claim, entryDate, branchId },
      );
      if ("status" in journal) {
        throw new OfflineSyncParkError(journal.payload?.error ?? "The purchase return could not be journalled — parked for checking");
      }
      await client.query(
        `UPDATE retail_purchase_returns
            SET status = 'sent', journal_entry_id = $2, updated_at = now() WHERE id = $1`,
        [id, journal.journalEntryId],
      );
      return {
        duplicate: false, id, note: String(existing.return_no),
        ...(shortfall > 0
          ? { conflict: { entity: "purchase_return", entityId: id, winner: "live-stock-floor", winnerAt: null, loserAt: null } }
          : {}),
      };
    }
    throw new OfflineSyncParkError(
      "This offline purchase return already exists on live with different figures — parked for checking",
    );
  }

  const supplierId = await ensureSupplier(
    client, ctx, uuid(p.supplierId), supplierName, str(p.supplierPhone, 40),
  );
  let returnNo = str(p.returnNo, 40) ?? "RTV-1";
  const clash = await client.query(
    `SELECT id FROM retail_purchase_returns WHERE tenant_id = $1 AND return_no = $2 LIMIT 1`,
    [ctx.tenantId, returnNo],
  );
  if (clash.rows[0]) {
    const seq = await client.query(
      `SELECT COALESCE(MAX((substring(return_no FROM 5))::bigint), 0) + 1 AS n
         FROM retail_purchase_returns
        WHERE tenant_id = $1 AND return_no ~ '^RTV-[0-9]+$'`,
      [ctx.tenantId],
    );
    returnNo = `RTV-${seq.rows[0].n}`;
  }
  let journalEntryId: string | null = null;
  let shortfall = 0;
  if (p.status === "sent") {
    shortfall = await applyStock(-1);
    const journal = await ctx.deps.journalPurchaseReturn(
      client as never, session,
      { returnId: id, returnNo, supplierName, amountPaisa: claim, entryDate, branchId },
    );
    if ("status" in journal) {
      throw new OfflineSyncParkError(journal.payload?.error ?? "The purchase return could not be journalled — parked for checking");
    }
    journalEntryId = journal.journalEntryId;
  }
  await client.query(
    `INSERT INTO retail_purchase_returns
       (id, tenant_id, supplier_id, supplier_name, return_no, status,
        total_claim_paisa, created_by, sent_by, sent_at, branch_id,
        journal_entry_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11,$12,
             COALESCE($13::timestamptz, now()), COALESCE($14::timestamptz, now()))`,
    [
      id, ctx.tenantId, supplierId, supplierName, returnNo, p.status, claim,
      await actor(client, ctx, p.createdBy), actorId,
      typeof p.sentAt === "string" ? p.sentAt : null, branchId, journalEntryId,
      typeof p.createdAt === "string" ? p.createdAt : null,
      typeof p.updatedAt === "string" ? p.updatedAt : null,
    ],
  );
  for (const line of lines) {
    await client.query(
      `INSERT INTO retail_purchase_return_lines
         (id, tenant_id, return_id, product_id, batch_id, qty, cost_paisa,
          claim_paisa, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
               COALESCE($9::timestamptz, now()), COALESCE($10::timestamptz, now()))
       ON CONFLICT (id) DO NOTHING`,
      [
        uuid(line.id), ctx.tenantId, id, uuid(line.productId),
        uuid(line.batchId), num(line.qty), Math.trunc(num(line.costPaisa)),
        Math.trunc(num(line.claimPaisa)),
        typeof line.createdAt === "string" ? line.createdAt : null,
        typeof line.updatedAt === "string" ? line.updatedAt : null,
      ],
    ).catch(async () => {
      // batch_id may name an offline-only batch: keep the line,
      // drop only the batch link.
      await client.query(
        `INSERT INTO retail_purchase_return_lines
           (id, tenant_id, return_id, product_id, batch_id, qty, cost_paisa, claim_paisa)
         VALUES ($1,$2,$3,$4,NULL,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [uuid(line.id), ctx.tenantId, id, uuid(line.productId), num(line.qty),
         Math.trunc(num(line.costPaisa)), Math.trunc(num(line.claimPaisa))],
      );
    });
  }
  await ctx.deps.audit(client as never, session, "retail.purchase_return.sync", "retail_purchase_return", id, {
    return_no: returnNo, total_claim_paisa: claim, status: p.status,
    ...(shortfall > 0 ? { stock_shortfall: shortfall } : {}),
  }).catch(() => {});
  return {
    duplicate: false, id, note: returnNo,
    ...(shortfall > 0
      ? { conflict: { entity: "purchase_return", entityId: id, winner: "live-stock-floor", winnerAt: null, loserAt: null } }
      : {}),
  };
}

// ---------------------------------------------------------------- stock records

async function receiveStockAdjustment(
  client: QueryClient, ctx: Ctx, p: Record<string, unknown>,
): Promise<RecordSyncOutcome> {
  const id = uuid(p.id);
  const productId = uuid(p.productId);
  const delta = num(p.qtyDelta);
  if (!id || !productId || delta === 0) {
    throw new OfflineSyncParkError("This offline stock adjustment is incomplete — parked for checking");
  }
  const existing = await client.query(
    `SELECT id FROM retail_stock_adjustments WHERE id = $1 LIMIT 1`, [id],
  );
  if (existing.rows[0]) return { duplicate: true, id };
  if (!(await productExists(client, ctx, productId))) {
    throw new OfflineSyncParkError("This offline stock adjustment names a product that is not on the live server — parked for checking");
  }
  let shortfall = 0;
  if (delta > 0) {
    await addStock(client, ctx, productId, delta, {
      batchId: uuid(p.batchId), locationId: uuid(p.locationId),
    });
  } else {
    shortfall = await deductStock(client, ctx, productId, -delta, {
      batchId: uuid(p.batchId), locationId: uuid(p.locationId),
    });
  }
  await client.query(
    `INSERT INTO retail_stock_adjustments
       (id, tenant_id, product_id, batch_id, location_id, count_id, qty_delta,
        reason_code, note, created_by, approved_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12::timestamptz, now()))`,
    [
      id, ctx.tenantId, productId,
      // batch/count links only when they exist on live
      uuid(p.batchId), uuid(p.locationId), uuid(p.countId), delta,
      str(p.reasonCode, 40) ?? "correction", str(p.note, 500),
      await actor(client, ctx, p.createdBy),
      p.approvedBy ? await actor(client, ctx, p.approvedBy) : null,
      typeof p.createdAt === "string" ? p.createdAt : null,
    ],
  ).catch(async () => {
    await client.query(
      `INSERT INTO retail_stock_adjustments
         (id, tenant_id, product_id, batch_id, location_id, count_id, qty_delta,
          reason_code, note, created_by, created_at)
       VALUES ($1,$2,$3,NULL,$4,NULL,$5,$6,$7,$8,COALESCE($9::timestamptz, now()))`,
      [id, ctx.tenantId, productId, uuid(p.locationId), delta,
       str(p.reasonCode, 40) ?? "correction", str(p.note, 500),
       await actor(client, ctx, p.createdBy),
       typeof p.createdAt === "string" ? p.createdAt : null],
    );
  });
  return {
    duplicate: false, id,
    ...(shortfall > 0
      ? { conflict: { entity: "stock_adjustment", entityId: id, winner: "live-stock-floor", winnerAt: null, loserAt: null } }
      : {}),
  };
}

async function receiveStockCount(
  client: QueryClient, ctx: Ctx, p: Record<string, unknown>,
): Promise<RecordSyncOutcome> {
  const id = uuid(p.id);
  if (!id) throw new OfflineSyncParkError("This offline stock count is incomplete — parked for checking");
  const existing = await client.query(
    `SELECT id FROM retail_stock_counts WHERE id = $1 LIMIT 1`, [id],
  );
  if (existing.rows[0]) return { duplicate: true, id };
  await client.query(
    `INSERT INTO retail_stock_counts
       (id, tenant_id, location_id, count_type, status, created_by,
        finalized_by, finalized_at, created_at, updated_at)
     VALUES ($1,$2,$3,$4,'finalized',$5,$6,$7::timestamptz,
             COALESCE($8::timestamptz, now()), COALESCE($9::timestamptz, now()))`,
    [
      id, ctx.tenantId, uuid(p.locationId),
      p.countType === "cycle" ? "cycle" : "full",
      await actor(client, ctx, p.createdBy),
      p.finalizedBy ? await actor(client, ctx, p.finalizedBy) : null,
      typeof p.finalizedAt === "string" ? p.finalizedAt : null,
      typeof p.createdAt === "string" ? p.createdAt : null,
      typeof p.updatedAt === "string" ? p.updatedAt : null,
    ],
  );
  const lines = Array.isArray(p.lines) ? (p.lines as Record<string, unknown>[]) : [];
  for (const line of lines) {
    await client.query(
      `INSERT INTO retail_stock_count_lines
         (id, tenant_id, count_id, product_id, batch_id, expected_qty,
          counted_qty, variance_qty, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
               COALESCE($9::timestamptz, now()), COALESCE($10::timestamptz, now()))
       ON CONFLICT (id) DO NOTHING`,
      [
        uuid(line.id), ctx.tenantId, id, uuid(line.productId), uuid(line.batchId),
        num(line.expectedQty),
        line.countedQty === null || line.countedQty === undefined ? null : num(line.countedQty),
        line.varianceQty === null || line.varianceQty === undefined ? null : num(line.varianceQty),
        typeof line.createdAt === "string" ? line.createdAt : null,
        typeof line.updatedAt === "string" ? line.updatedAt : null,
      ],
    ).catch(() => {});
  }
  return { duplicate: false, id };
}

async function receiveStockTransfer(
  client: QueryClient, ctx: Ctx, p: Record<string, unknown>,
): Promise<RecordSyncOutcome> {
  const id = uuid(p.id);
  const status = String(p.status ?? "");
  const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : [];
  const batches = Array.isArray(p.batches) ? (p.batches as Record<string, unknown>[]) : [];
  if (!id || !items.length || !["in_transit", "received", "cancelled"].includes(status)) {
    throw new OfflineSyncParkError("This offline stock transfer is incomplete — parked for checking");
  }
  for (const item of items) {
    const productId = uuid(item.productId);
    if (!productId || !(await productExists(client, ctx, productId))) {
      throw new OfflineSyncParkError("This offline stock transfer names a product that is not on the live server — parked for checking");
    }
  }
  const existing = (
    await client.query(
      `SELECT id, status, transfer_no FROM stock_transfers WHERE id = $1 LIMIT 1`, [id],
    )
  ).rows[0] as Record<string, unknown> | undefined;
  const prev = existing ? String(existing.status) : null;
  if (prev === status) return { duplicate: true, id, note: String(existing?.transfer_no ?? "") };

  const fromLocationId = uuid(p.fromLocationId);
  const toLocationId = uuid(p.toLocationId);
  // Allocation slices are the exact stock that moved; fall back
  // to item lines when a transfer carries no allocation record.
  const slices = batches.length
    ? batches.map((b) => {
        const item = items.find((i) => i.id === b.transferItemId);
        return {
          productId: uuid(item?.productId) as string,
          batchId: uuid(b.batchId), qty: num(b.qty),
          batchNo: str(b.batchNo, 100), expiryDate: str(b.expiryDate, 10),
          costPaisa: Math.trunc(num(b.costPaisa)),
        };
      })
    : items.map((i) => ({
        productId: uuid(i.productId) as string,
        batchId: uuid(i.batchId), qty: num(i.qty),
        batchNo: str(i.batchNo, 100), expiryDate: str(i.expiryDate, 10),
        costPaisa: 0,
      }));

  let shortfall = 0;
  const dispatch = async () => {
    for (const s of slices) {
      shortfall += await deductStock(client, ctx, s.productId, s.qty, {
        batchId: s.batchId, locationId: fromLocationId,
      });
    }
  };
  const receive = async () => {
    for (const s of slices) {
      await addStock(client, ctx, s.productId, s.qty, {
        locationId: toLocationId, batchNo: s.batchNo,
        expiryDate: s.expiryDate, costPaisa: s.costPaisa,
      });
    }
  };
  const undispatch = async () => {
    for (const s of slices) {
      await addStock(client, ctx, s.productId, s.qty, {
        batchId: s.batchId, locationId: fromLocationId,
        batchNo: s.batchNo, expiryDate: s.expiryDate, costPaisa: s.costPaisa,
      });
    }
  };
  const unreceive = async () => {
    for (const s of slices) {
      shortfall += await deductStock(client, ctx, s.productId, s.qty, {
        locationId: toLocationId,
      });
    }
  };

  if (!existing) {
    let transferNo = str(p.transferNo, 40) ?? "TRF-1";
    const clash = await client.query(
      `SELECT id FROM stock_transfers WHERE tenant_id = $1 AND transfer_no = $2 LIMIT 1`,
      [ctx.tenantId, transferNo],
    );
    if (clash.rows[0]) transferNo = `${transferNo}-OFF`;
    await client.query(
      `INSERT INTO stock_transfers
         (id, tenant_id, transfer_no, from_location_id, to_location_id, status,
          created_by, dispatched_by, dispatched_at, received_by, received_at,
          created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11::timestamptz,
               COALESCE($12::timestamptz, now()), COALESCE($13::timestamptz, now()))`,
      [
        id, ctx.tenantId, transferNo, fromLocationId, toLocationId, status,
        await actor(client, ctx, p.createdBy),
        p.dispatchedBy ? await actor(client, ctx, p.dispatchedBy) : null,
        typeof p.dispatchedAt === "string" ? p.dispatchedAt : null,
        p.receivedBy ? await actor(client, ctx, p.receivedBy) : null,
        typeof p.receivedAt === "string" ? p.receivedAt : null,
        typeof p.createdAt === "string" ? p.createdAt : null,
        typeof p.updatedAt === "string" ? p.updatedAt : null,
      ],
    );
    for (const item of items) {
      await client.query(
        `INSERT INTO stock_transfer_items
           (id, tenant_id, transfer_id, product_id, batch_id, qty, batch_no,
            expiry_date, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,
                 COALESCE($9::timestamptz, now()), COALESCE($10::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING`,
        [
          uuid(item.id), ctx.tenantId, id, uuid(item.productId), uuid(item.batchId),
          num(item.qty), str(item.batchNo, 100), str(item.expiryDate, 10),
          typeof item.createdAt === "string" ? item.createdAt : null,
          typeof item.updatedAt === "string" ? item.updatedAt : null,
        ],
      ).catch(() => {});
    }
    for (const b of batches) {
      await client.query(
        `INSERT INTO stock_transfer_batches
           (id, tenant_id, transfer_item_id, batch_id, qty, batch_no,
            expiry_date, cost_paisa, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,COALESCE($9::timestamptz, now()))
         ON CONFLICT (id) DO NOTHING`,
        [
          uuid(b.id), ctx.tenantId, uuid(b.transferItemId), uuid(b.batchId),
          num(b.qty), str(b.batchNo, 100) ?? "NO-BATCH", str(b.expiryDate, 10),
          Math.trunc(num(b.costPaisa)),
          typeof b.createdAt === "string" ? b.createdAt : null,
        ],
      ).catch(() => {});
    }
    if (status === "in_transit") await dispatch();
    if (status === "received") { await dispatch(); await receive(); }
    // cancelled before ever syncing: stock already came back
    // offline, live never moved — record only.
    return {
      duplicate: false, id, note: transferNo,
      ...(shortfall > 0
        ? { conflict: { entity: "stock_transfer", entityId: id, winner: "live-stock-floor", winnerAt: null, loserAt: null } }
        : {}),
    };
  }

  if (prev === "in_transit" && status === "received") await receive();
  else if (prev === "in_transit" && status === "cancelled") await undispatch();
  else if (prev === "received" && status === "cancelled") { await unreceive(); await undispatch(); }
  else {
    throw new OfflineSyncParkError(
      `This offline stock transfer moved from ${prev} to ${status} — parked for checking`,
    );
  }
  await client.query(
    `UPDATE stock_transfers
        SET status = $2, received_by = $3, received_at = $4::timestamptz,
            updated_at = COALESCE($5::timestamptz, now())
      WHERE id = $1`,
    [
      id, status,
      p.receivedBy ? await actor(client, ctx, p.receivedBy) : null,
      typeof p.receivedAt === "string" ? p.receivedAt : null,
      typeof p.updatedAt === "string" ? p.updatedAt : null,
    ],
  );
  return {
    duplicate: false, id, note: String(existing.transfer_no),
    ...(shortfall > 0
      ? { conflict: { entity: "stock_transfer", entityId: id, winner: "live-stock-floor", winnerAt: null, loserAt: null } }
      : {}),
  };
}

// ---------------------------------------------------------------- held + session

async function receiveHeldReceipt(
  client: QueryClient, ctx: Ctx, action: string, p: Record<string, unknown>,
): Promise<RecordSyncOutcome> {
  const id = uuid(p.id);
  if (!id) throw new OfflineSyncParkError("This offline held bill is incomplete — parked for checking");
  const existing = (
    await client.query(
      `SELECT id, updated_at FROM retail_held_receipts WHERE id = $1 LIMIT 1`, [id],
    )
  ).rows[0] as Record<string, unknown> | undefined;
  if (action === "delete" || p.deleted === true) {
    if (!existing) return { duplicate: true, id };
    const deletedAt = typeof p.deletedAt === "string" ? p.deletedAt : null;
    if (deletedAt && ts(existing.updated_at) > ts(deletedAt)) {
      return {
        duplicate: true, id,
        conflict: { entity: "held_receipt", entityId: id, winner: "live", winnerAt: String(existing.updated_at), loserAt: deletedAt },
      };
    }
    await client.query(`DELETE FROM retail_held_receipts WHERE id = $1`, [id]);
    return { duplicate: false, id };
  }
  const updatedAt = typeof p.updatedAt === "string" ? p.updatedAt : null;
  if (existing && updatedAt && ts(existing.updated_at) > ts(updatedAt)) {
    return {
      duplicate: true, id,
      conflict: { entity: "held_receipt", entityId: id, winner: "live", winnerAt: String(existing.updated_at), loserAt: updatedAt },
    };
  }
  const heldBy = p.heldBy ? await actor(client, ctx, p.heldBy) : null;
  await client.query(
    `INSERT INTO retail_held_receipts
       (id, tenant_id, branch_id, held_by, device_key, bill, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()),COALESCE($8::timestamptz, now()))
     ON CONFLICT (id) DO UPDATE
        SET branch_id = EXCLUDED.branch_id, held_by = EXCLUDED.held_by,
            device_key = EXCLUDED.device_key, bill = EXCLUDED.bill,
            updated_at = EXCLUDED.updated_at`,
    [
      id, ctx.tenantId, uuid(p.branchId), heldBy, str(p.deviceKey, 200),
      JSON.stringify(p.bill ?? {}),
      typeof p.createdAt === "string" ? p.createdAt : null, updatedAt,
    ],
  );
  return { duplicate: false, id };
}

async function receiveSessionOpen(
  client: QueryClient, ctx: Ctx, p: Record<string, unknown>,
): Promise<RecordSyncOutcome> {
  const id = uuid(p.id);
  const counterNo = Math.trunc(num(p.counterNo));
  const businessDate = str(p.businessDate, 10);
  if (!id || counterNo < 1 || counterNo > 99 || !businessDate) {
    throw new OfflineSyncParkError("This offline session open is incomplete — parked for checking");
  }
  const branchId = uuid(p.branchId);
  // (Owner Dec 30, 2026) The session's own identity comes first:
  // a row with THIS id already here is this session (a re-sync),
  // whatever state the bucket's other rows are in.
  const ownRow = (
    await client.query(
      `SELECT id, counted_cash_paisa, float_paisa, updated_at
         FROM retail_cash_counts WHERE id = $1 LIMIT 1`,
      [id],
    )
  ).rows[0] as Record<string, unknown> | undefined;
  if (ownRow && (ownRow.counted_cash_paisa === null || ownRow.counted_cash_paisa === undefined)) {
    const updatedAt = typeof p.updatedAt === "string" ? p.updatedAt : null;
    if (updatedAt && ts(ownRow.updated_at) > ts(updatedAt)) {
      return {
        duplicate: true, id: String(ownRow.id),
        conflict: { entity: "session_open", entityId: id, winner: "live", winnerAt: String(ownRow.updated_at), loserAt: updatedAt },
      };
    }
    await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $2, counted_by = $3, note = $4,
              opened_at = COALESCE(opened_at, $5::timestamptz),
              opened_by = COALESCE(opened_by, $6),
              updated_at = COALESCE($7::timestamptz, now())
        WHERE id = $1`,
      [
        ownRow.id, Math.trunc(num(p.floatPaisa)),
        p.countedBy ? await actor(client, ctx, p.countedBy) : null,
        str(p.note, 500),
        typeof p.openedAt === "string" ? p.openedAt : null,
        p.openedBy ? await actor(client, ctx, p.openedBy) : null,
        updatedAt,
      ],
    );
    return { duplicate: false, id: String(ownRow.id) };
  }
  if (ownRow) {
    // This session itself is already closed here; a re-sent
    // open never reopens it.
    return { duplicate: true, id: String(ownRow.id), note: "session already closed on live" };
  }
  // Origin (owner Dec 24, migration 261): an offline session
  // lives in its OWN bucket (origin='offline') — it never
  // merges into the live bucket for the same counter and date.
  const bucket = (
    await client.query(
      `SELECT id, counted_cash_paisa, float_paisa, updated_at
         FROM retail_cash_counts
        WHERE tenant_id = $1 AND counter_no = $2 AND business_date = $3::date
          AND branch_id IS NOT DISTINCT FROM $4
          AND origin = 'offline'
        ORDER BY created_at DESC LIMIT 1`,
      [ctx.tenantId, counterNo, businessDate, branchId],
    )
  ).rows[0] as Record<string, unknown> | undefined;
  if (bucket) {
    // Close already on live: the open is superseded, never
    // reopen a closed drawer by sync.
    if (bucket.counted_cash_paisa !== null && bucket.counted_cash_paisa !== undefined) {
      // (Owner Dec 30, 2026) EXCEPT when the payload carries
      // the session's real open stamp: that session genuinely
      // ran on its own computer, and a counted row written on
      // THIS computer (the owner's blind bulk clear) must not
      // erase it. The open row lands beside the counted row —
      // the pending-day rules treat the day as still open and
      // settle the real session row, never the blind row.
      if (typeof p.openedAt === "string" && p.openedAt) {
        await client.query(
          `INSERT INTO retail_cash_counts
             (id, tenant_id, branch_id, counter_no, business_date, float_paisa,
              counted_by, note, opened_at, opened_by, created_at, updated_at, origin)
           VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9::timestamptz,$10,
                   COALESCE($11::timestamptz, now()), COALESCE($12::timestamptz, now()), 'offline')`,
          [
            id, ctx.tenantId, branchId, counterNo, businessDate,
            Math.trunc(num(p.floatPaisa)),
            p.countedBy ? await actor(client, ctx, p.countedBy) : null,
            str(p.note, 500),
            p.openedAt,
            p.openedBy ? await actor(client, ctx, p.openedBy) : null,
            typeof p.createdAt === "string" ? p.createdAt : null,
            typeof p.updatedAt === "string" ? p.updatedAt : null,
          ],
        );
        return { duplicate: false, id };
      }
      return { duplicate: true, id: String(bucket.id), note: "session already closed on live" };
    }
    const updatedAt = typeof p.updatedAt === "string" ? p.updatedAt : null;
    if (updatedAt && ts(bucket.updated_at) > ts(updatedAt)) {
      return {
        duplicate: true, id: String(bucket.id),
        conflict: { entity: "session_open", entityId: id, winner: "live", winnerAt: String(bucket.updated_at), loserAt: updatedAt },
      };
    }
    await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $2, counted_by = $3, note = $4,
              updated_at = COALESCE($5::timestamptz, now())
        WHERE id = $1`,
      [
        bucket.id, Math.trunc(num(p.floatPaisa)),
        p.countedBy ? await actor(client, ctx, p.countedBy) : null,
        str(p.note, 500), updatedAt,
      ],
    );
    return { duplicate: false, id: String(bucket.id) };
  }
  await client.query(
    `INSERT INTO retail_cash_counts
       (id, tenant_id, branch_id, counter_no, business_date, float_paisa,
        counted_by, note, opened_at, opened_by, created_at, updated_at, origin)
     VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9::timestamptz,$10,
             COALESCE($11::timestamptz, now()), COALESCE($12::timestamptz, now()), 'offline')`,
    [
      id, ctx.tenantId, branchId, counterNo, businessDate,
      Math.trunc(num(p.floatPaisa)),
      p.countedBy ? await actor(client, ctx, p.countedBy) : null,
      str(p.note, 500),
      typeof p.openedAt === "string" ? p.openedAt : null,
      p.openedBy ? await actor(client, ctx, p.openedBy) : null,
      typeof p.createdAt === "string" ? p.createdAt : null,
      typeof p.updatedAt === "string" ? p.updatedAt : null,
    ],
  );
  return { duplicate: false, id };
}

export async function receiveOfflineRecord(
  client: QueryClient,
  args: {
    tenantId: string;
    syncUserId: string;
    entity: string;
    action: string;
    payload: Record<string, unknown>;
    deps: RecordSyncDeps;
  },
): Promise<RecordSyncOutcome> {
  const ctx: Ctx = { tenantId: args.tenantId, syncUserId: args.syncUserId, deps: args.deps };
  // Same silence as the master receiver: sync-applied deletes
  // never enter the live tombstone log (migration 265).
  await client
    .query("SELECT set_config('app.sync_tombstone_mute', '1', true)")
    .catch(() => {});
  const p = args.payload ?? {};
  switch (args.entity) {
    case "purchase_return": return receivePurchaseReturn(client, ctx, p);
    case "stock_adjustment": return receiveStockAdjustment(client, ctx, p);
    case "stock_count": return receiveStockCount(client, ctx, p);
    case "stock_transfer": return receiveStockTransfer(client, ctx, p);
    case "held_receipt": return receiveHeldReceipt(client, ctx, args.action, p);
    case "session_open": return receiveSessionOpen(client, ctx, p);
    default:
      throw new OfflineSyncParkError(`entity-not-yet-supported:${args.entity}`);
  }
}
