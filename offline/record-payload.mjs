// Exact stored payloads for the record sync paths added with
// sync customization (owner Dec 22, 2026): purchase returns,
// stock adjustments/counts/transfers, held bills and session
// opens recorded offline replay on live with the same UUID, so
// re-push dedupes and the delta pull upserts by the same id —
// stock, claim and drawer can never double. Pure builders, like
// offline/money-payload.mjs; the queue scans live in
// offline/record-queue.mjs and the receivers in
// apps/app/lib/offline-record-sync.ts.

const iso = (v) => (v == null ? null : new Date(v).toISOString());
const num = (v) => (v == null ? null : Number(v));

export function buildPurchaseReturnSyncPayload(head, lines) {
  return {
    id: head.id,
    returnNo: head.return_no,
    status: head.status,
    supplierId: head.supplier_id ?? null,
    supplierName: head.supplier_name,
    supplierPhone: head.sup_phone ?? null,
    totalClaimPaisa: num(head.total_claim_paisa),
    branchId: head.branch_id ?? null,
    createdBy: head.created_by ?? null,
    sentBy: head.sent_by ?? null,
    sentAt: iso(head.sent_at),
    reason: head.reason ?? null,
    grnId: head.grn_id ?? null,
    createdAt: iso(head.created_at),
    updatedAt: iso(head.updated_at),
    lines: (lines ?? []).map((l) => ({
      id: l.id,
      productId: l.product_id,
      batchId: l.batch_id ?? null,
      qty: num(l.qty),
      costPaisa: num(l.cost_paisa),
      claimPaisa: num(l.claim_paisa),
      grnItemId: l.grn_item_id ?? null,
      createdAt: iso(l.created_at),
      updatedAt: iso(l.updated_at),
    })),
  };
}

export function buildStockAdjustmentSyncPayload(row) {
  return {
    id: row.id,
    productId: row.product_id,
    batchId: row.batch_id ?? null,
    locationId: row.location_id ?? null,
    countId: row.count_id ?? null,
    qtyDelta: num(row.qty_delta),
    reasonCode: row.reason_code,
    note: row.note ?? null,
    createdBy: row.created_by ?? null,
    approvedBy: row.approved_by ?? null,
    createdAt: iso(row.created_at),
  };
}

export function buildStockCountSyncPayload(head, lines) {
  return {
    id: head.id,
    status: head.status,
    countType: head.count_type ?? head.type ?? null,
    branchId: head.branch_id ?? null,
    locationId: head.location_id ?? null,
    note: head.note ?? null,
    createdBy: head.created_by ?? null,
    finalizedBy: head.finalized_by ?? null,
    finalizedAt: iso(head.finalized_at),
    createdAt: iso(head.created_at),
    updatedAt: iso(head.updated_at),
    lines: (lines ?? []).map((l) => ({
      id: l.id,
      productId: l.product_id,
      batchId: l.batch_id ?? null,
      expectedQty: num(l.expected_qty),
      countedQty: num(l.counted_qty),
      varianceQty: num(l.variance_qty),
      createdAt: iso(l.created_at),
      updatedAt: iso(l.updated_at),
    })),
  };
}

export function buildStockTransferSyncPayload(head, items, batches) {
  return {
    id: head.id,
    transferNo: head.transfer_no,
    fromLocationId: head.from_location_id ?? null,
    toLocationId: head.to_location_id ?? null,
    status: head.status,
    createdBy: head.created_by ?? null,
    dispatchedBy: head.dispatched_by ?? null,
    dispatchedAt: iso(head.dispatched_at),
    receivedBy: head.received_by ?? null,
    receivedAt: iso(head.received_at),
    createdAt: iso(head.created_at),
    updatedAt: iso(head.updated_at),
    items: (items ?? []).map((i) => ({
      id: i.id,
      productId: i.product_id,
      batchId: i.batch_id ?? null,
      qty: num(i.qty),
      batchNo: i.batch_no ?? null,
      expiryDate: i.expiry_date_text ?? i.expiry_date ?? null,
      createdAt: iso(i.created_at),
      updatedAt: iso(i.updated_at),
    })),
    batches: (batches ?? []).map((b) => ({
      id: b.id,
      transferItemId: b.transfer_item_id,
      batchId: b.batch_id,
      qty: num(b.qty),
      batchNo: b.batch_no,
      expiryDate: b.expiry_date_text ?? b.expiry_date ?? null,
      costPaisa: num(b.cost_paisa),
      createdAt: iso(b.created_at),
    })),
  };
}

export function buildHeldReceiptSyncPayload(row) {
  return {
    id: row.id,
    branchId: row.branch_id ?? null,
    heldBy: row.held_by ?? null,
    deviceKey: row.device_key ?? null,
    bill: row.bill,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function buildHeldReceiptDeleteSyncPayload(id, deletedAt) {
  return { id, deleted: true, deletedAt: iso(deletedAt) ?? new Date().toISOString() };
}

export function buildSessionOpenSyncPayload(row) {
  return {
    id: row.id,
    branchId: row.branch_id ?? null,
    counterNo: num(row.counter_no),
    businessDate: row.business_date_text ?? String(row.business_date ?? "").slice(0, 10),
    floatPaisa: num(row.float_paisa),
    countedBy: row.counted_by ?? null,
    note: row.note ?? null,
    // (Owner Dec 30, 2026) The session's real open stamp travels
    // with it. Before this, the receiving computer got a shell
    // row with opened_at NULL: its "still open session" checks
    // (opened_at IS NOT NULL) could never see the counter's real
    // shift, so MAIN called the day closed from its own counted
    // row while the counter's shift was still running — the
    // pending-day contradiction that stranded the owner three
    // times. Older payloads without these fields keep the old
    // shell behaviour.
    openedAt: iso(row.opened_at),
    openedBy: row.opened_by ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}
