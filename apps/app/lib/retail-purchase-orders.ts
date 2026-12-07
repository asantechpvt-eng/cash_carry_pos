// Retail purchase orders (167, Phase 1 stock truth) — pure helpers.
// A PO records what was ordered from a supplier BEFORE goods arrive;
// receiving a PO raises a GRN through the existing GRN machinery
// (createGrn + receiveGrn), so stock lands through exactly one path
// and a purchase can never be double-counted.
//
// Status flow:
//   draft -> approved -> ordered -> partially_received -> received
//   (cancelled from draft / approved / ordered)
// Approval is tenant-customizable: when retail_po_approval_required
// is false, approve() is a pass-through straight to "ordered" — the
// button still shows, labelled so. Client-safe (no server imports).

export const PO_STATUSES = [
  "draft",
  "approved",
  "ordered",
  "partially_received",
  "received",
  "cancelled",
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export function isPoStatus(value: unknown): value is PoStatus {
  return (
    typeof value === "string" &&
    (PO_STATUSES as readonly string[]).includes(value)
  );
}

export const PO_STATUS_LABELS: Record<PoStatus, string> = {
  draft: "Draft",
  approved: "Approved",
  ordered: "Ordered",
  partially_received: "Partly received",
  received: "Received",
  cancelled: "Cancelled",
};

/** Statuses a PO may be cancelled from. A received PO is history —
 *  undo it with a purchase return, never by cancelling the order. */
export const PO_CANCELLABLE: readonly PoStatus[] = [
  "draft",
  "approved",
  "ordered",
];

export interface PoItemInput {
  productId: string;
  qty: number;
  costPaisa: number;
  batchNo?: string | null;
  expiryDate?: string | null;
}

export interface PoInput {
  supplierId?: string | null;
  supplierName: string;
  branchId?: string | null;
  note?: string | null;
  items: PoItemInput[];
}

function isUuidLike(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function parseQty(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value * 1000) / 1000;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n) && n > 0) return Math.round(n * 1000) / 1000;
  }
  return null;
}

function parseCostPaisa(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return null;
}

/** Parse + validate a PO create body. Error strings are plain
 *  English for the screen; the API maps them to 400. */
export function parsePoBody(
  body: unknown,
  today = new Date().toISOString().slice(0, 10),
): PoInput | { error: string } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Invalid purchase order body" };
  }
  const b = body as Record<string, unknown>;
  const supplierName =
    typeof b.supplierName === "string"
      ? b.supplierName.trim()
      : typeof b.supplier_name === "string"
        ? b.supplier_name.trim()
        : "";
  if (!supplierName) return { error: "Supplier name is required." };
  const supplierId =
    typeof b.supplierId === "string"
      ? b.supplierId
      : typeof b.supplier_id === "string"
        ? b.supplier_id
        : null;
  if (supplierId !== null && !isUuidLike(supplierId)) {
    return { error: "Supplier not found." };
  }
  const branchId =
    typeof b.branchId === "string"
      ? b.branchId
      : typeof b.branch_id === "string"
        ? b.branch_id
        : null;
  if (branchId !== null && !isUuidLike(branchId)) {
    return { error: "Branch not found." };
  }
  const note =
    typeof b.note === "string" && b.note.trim() !== "" ? b.note.trim() : null;
  const rawItems = b.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { error: "Add at least one item to the order." };
  }
  if (rawItems.length > 200) {
    return { error: "A purchase order holds at most 200 lines." };
  }
  const items: PoItemInput[] = [];
  for (const raw of rawItems) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "Each order line needs a product, quantity and cost." };
    }
    const r = raw as Record<string, unknown>;
    const productId =
      typeof r.productId === "string"
        ? r.productId
        : typeof r.product_id === "string"
          ? r.product_id
          : "";
    if (!isUuidLike(productId)) {
      return { error: "Each order line needs a valid product." };
    }
    const qty = parseQty(r.qty);
    if (qty === null) {
      return { error: "Each order line needs a quantity greater than 0." };
    }
    const costPaisa = parseCostPaisa(
      r.costPaisa ?? r.cost_paisa ?? r.cost,
    );
    if (costPaisa === null) {
      return { error: "Each order line needs a cost of 0 or more." };
    }
    const batchNo =
      typeof r.batchNo === "string"
        ? r.batchNo.trim() || null
        : typeof r.batch_no === "string"
          ? r.batch_no.trim() || null
          : null;
    // Expiry is OPTIONAL on every line (owner Dec 7, 2026 — same
    // rule as a GRN): a PO feeds stock through the GRN machinery,
    // so a line without an expiry receives a batch with no expiry.
    // A given date must be a real YYYY-MM-DD date, today or later.
    const rawExpiry = r.expiryDate ?? r.expiry_date;
    if (rawExpiry !== undefined && rawExpiry !== null && typeof rawExpiry !== "string") {
      return { error: "Expiry date must be YYYY-MM-DD." };
    }
    const expiryDate =
      typeof rawExpiry === "string" ? rawExpiry.trim() || null : null;
    if (expiryDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      return { error: "Expiry date must be YYYY-MM-DD." };
    }
    if (expiryDate !== null && expiryDate < today) {
      return { error: "Expiry date must be today or later — expired stock cannot be ordered." };
    }
    items.push({
      productId,
      qty,
      costPaisa,
      batchNo,
      expiryDate,
    });
  }
  return { supplierId, supplierName, branchId, note, items };
}

/** Line total = round(qty × cost_paisa); the PO total is the sum of
 *  its lines — the same rule GRNs use (lib/retail-stock), so a PO
 *  and the GRN raised from it can never disagree on money. */
export function poLineTotalPaisa(item: Pick<PoItemInput, "qty" | "costPaisa">): number {
  return Math.round(item.qty * item.costPaisa);
}

export function poTotalPaisa(items: readonly Pick<PoItemInput, "qty" | "costPaisa">[]): number {
  return items.reduce((s, i) => s + poLineTotalPaisa(i), 0);
}

/**
 * The status a PO lands in after a receive, from the lines' received
 * quantities. All lines fully received → "received"; some received →
 * "partially_received"; none → the status it already had (the caller
 * keeps "ordered" — a receive with nothing received is refused
 * before this is called).
 */
export function poStatusAfterReceive(
  lines: readonly { qty: number; qtyReceived: number }[],
): "partially_received" | "received" {
  const allDone = lines.every(
    (l) => Math.round(l.qtyReceived * 1000) >= Math.round(l.qty * 1000),
  );
  return allDone ? "received" : "partially_received";
}

/**
 * Next status for the Approve action. When approval is required the
 * draft becomes "approved" (a second step orders it); when the
 * tenant switched approval off, approve jumps straight to "ordered"
 * — one tap, no second step, and the screen says so.
 */
export function poStatusAfterApprove(approvalRequired: boolean): "approved" | "ordered" {
  return approvalRequired ? "approved" : "ordered";
}
