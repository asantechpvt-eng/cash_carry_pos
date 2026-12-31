// Offline outbox — the till's guarantee that a sale is never lost
// (Guarantee #1, master plan §2: "internet jaye to cashier ko pata bhi
// na chale... sync par koi order gum nahi — outbox + server
// acknowledgement").
//
// ONE module, two consumers:
//   * the browser till (apps/app/app/till) — queues sales when the
//     server is unreachable, drains them when it returns;
//   * the Phase 5 acceptance harness (scripts/phase5-offline.mjs) —
//     imports THIS file so the test exercises the real production
//     queue, not a copy of it.
// That is why this file imports NOTHING: no React, no "@/…" aliases, no
// DOM access except inside the localStorage adapter's guards. The op
// payload shapes are plain JSON mirroring @asantech/billing's inputs —
// the server re-derives every figure from them at sync time.
//
// Queue semantics:
//   * every op carries a client-generated UUID (clientRef) — the
//     server's idempotency key (orders.client_ref, migration 006);
//   * ops drain IN ORDER, in one batch per syncNow() call;
//   * an op leaves the queue ONLY on a server verdict of
//     "created"/"duplicate" — silence is never treated as success;
//   * a hard server rejection (bad totals, closed session, …) marks
//     the op FAILED: it stays in the queue, visible, excluded from
//     automatic drains until a human calls retryFailed(). Nothing is
//     ever silently dropped.

// ---------------------------------------------------------------------------
// Op payload — a sale exactly as sold, prices snapshotted at sale time.
// ---------------------------------------------------------------------------

export interface OfflineAddonSnapshot {
  id: string | null;
  name: string;
  pricePaisa: number;
  qty: number;
}

export interface OfflineLineSnapshot {
  itemId: string | null;
  dealId: string | null;
  /** The item's category, as sold (Promotions targeting). Optional —
   *  ops queued by older tills omit it (category campaigns then
   *  cannot match the line at sync, exactly as the till sold it). */
  categoryId?: string | null;
  variantId: string | null;
  name: string;
  variantName: string | null;
  /** Schema 043 (desi pack): the item's kitchen section as sold.
   *  Optional — ops queued by older tills omit it; the local
   *  kitchen slip then renders ungrouped, and the server ticket at
   *  sync groups from the menu row as it always did. */
  kitchenSection?: string | null;
  /** Item/deal/free-line base unit price in paisa, as sold. */
  basePricePaisa: number;
  /** Variant priced as base + delta: the delta in paisa, as sold. */
  variantDeltaPaisa: number;
  addons: OfflineAddonSnapshot[];
  qty: number;
  /** Tax profile rate for the line, as sold (e.g. "18" / "18.000"). */
  taxRatePercent: string | number;
  /** Schema 014: the line's prices included their tax, as sold.
   *  Optional — ops queued by older tills omit it (exclusive). */
  taxInclusive?: boolean;
  lineDiscountPaisa: number;
}

/** A promotion campaign definition, snapshotted as sold
 *  (Promotions). The op carries the AUTO campaigns the till's bill
 *  preview used, verbatim — the server feeds them back into the
 *  engine at sync so the sold totals reproduce exactly, and never
 *  re-judges their schedule (the deals behaviour, mirrored). Coded
 *  campaigns never appear here: a code rides couponCode, which the
 *  till refuses to queue offline at all, like coupons/loyalty. */
export interface OfflineCampaignSnapshot {
  /** The campaign's id as sold; the id may be dead by sync time
   *  (deleted) — attribution then keeps the name snapshot only. */
  id: string | null;
  name: string;
  kind: "percent" | "fixed";
  valuePercent?: string | number | null;
  valuePaisa?: number | null;
  targetType: "all" | "categories" | "items";
  targetIds: string[];
}

/** The billing engine's discount selection, as the till computed it. */
export type OfflineDiscountSelection =
  | {
      kind: "rule";
      rule: {
        id?: string | null;
        name: string;
        discountType: "percent" | "fixed";
        valuePercent?: string | number | null;
        valuePaisa?: number | null;
        minBillPaisa?: number;
        capPaisa?: number | null;
        requiresApproval?: boolean;
        isActive?: boolean;
        validFrom?: string | null;
        validTo?: string | null;
      };
    }
  | {
      kind: "manual";
      discountType: "percent" | "fixed";
      valuePercent?: string | number | null;
      valuePaisa?: number | null;
      name?: string;
    };

export interface OfflineServiceCharge {
  name: string;
  chargeType: "percent" | "fixed";
  valuePercent?: string | number | null;
  valuePaisa?: number | null;
}

export interface OfflinePayment {
  paymentMethodId: string | null;
  /** Snapshots, so a payment survives its method being renamed/deleted. */
  name: string;
  type: string;
  amountPaisa: number;
  tenderedPaisa: number;
}

export interface OfflineTotals {
  subtotalPaisa: number;
  discountTotalPaisa: number;
  serviceTotalPaisa: number;
  taxTotalPaisa: number;
  grandTotalPaisa: number;
}

export interface OfflineSaleOp {
  /** Idempotency key — generated on the till, unique per sale, forever. */
  clientRef: string;
  kind: "offline_sale";
  /** When the op entered the outbox (ISO). */
  queuedAt: string;
  /** When the sale actually happened on the till (ISO). The order is
   *  booked against THIS time's trading day, not the sync time's. */
  soldAt: string;
  branchId: string;
  tillSessionId: string;
  /** Schema 024: every counter type rides the outbox (delivery never
   *  does — it is refused before an op is built). */
  type: "dine_in" | "takeaway" | "service" | "drive_thru";
  tableId: string | null;
  customerId: string | null;
  /** Mandatory-customer: a brand-new customer captured OFFLINE (no
   *  server row exists yet, so no id can ride along). Name (+phone as
   *  typed) travel on the op; at sync the server matches-or-creates the
   *  customer record and links the order (lib/customers
   *  resolveOfflineCustomer). Null when a known customerId rides, or
   *  when nothing was captured (open/held ops may carry neither). */
  customerName?: string | null;
  customerPhone?: string | null;
  /** Schema 024: dine-in / service head-count snapshot. */
  guests: number | null;
  /** Schema 024: per-type detail snapshot (vehicle fields, pickup
   *  note + handled-by, service type + waiter), same shape the online
   *  path stores in orders.order_context. */
  context: {
    vehicle_token?: string;
    vehicle_number?: string;
    pickup_note?: string;
    handled_by_user_id?: string;
    service_type?: string;
    waiter_user_id?: string;
  } | null;
  /** What the cashier intended: a paid sale, a held order, or an open tab. */
  finalStatus: "open" | "held" | "paid";
  lines: OfflineLineSnapshot[];
  /** Promotions as sold: the auto campaigns in the till's preview +
   *  the tenant's stacking rule at sale time. Optional — ops queued
   *  by older tills omit both (no campaigns, 'highest'). */
  campaigns?: OfflineCampaignSnapshot[];
  promotionsStacking?: "highest" | "combine";
  discount: OfflineDiscountSelection | null;
  discountRuleId: string | null;
  discountReasonId: string | null;
  /** Supervisor password captured at the till for an approval discount. It is
   *  verified by the server at sync; the sale itself is never un-sold. */
  approvalPassword: string | null;
  serviceCharges: OfflineServiceCharge[];
  /** Schema 044 (Desi till): the per-bill percent overrides the sale
   *  was rung with, so sync re-prices the snapshot at the same rates
   *  and the stored order carries them. Optional — ops queued by
   *  older tills (and every non-Desi sale) omit both. */
  servicePercentOverride?: number | null;
  taxPercentOverride?: number | null;
  rounding: "none" | "nearest_rupee" | "nearest_5" | "nearest_10";
  soldTotals: OfflineTotals;
  /** Required when finalStatus is "paid"; null otherwise. */
  payments: OfflinePayment[] | null;
}

// ---------------------------------------------------------------------------
// Queue records + storage
// ---------------------------------------------------------------------------

export interface QueuedOp {
  op: OfflineSaleOp;
  attempts: number;
  /** Last server/transport error seen for this op (display only). */
  lastError: string | null;
  /** Hard-rejected by the server: kept, visible, out of auto-drains. */
  failed: boolean;
}

export interface OutboxState {
  ops: QueuedOp[];
  lastSyncAt: string | null;
}

export interface OutboxStorage {
  load(): Promise<OutboxState>;
  save(state: OutboxState): Promise<void>;
}

/** In-memory storage — the harness and tests. */
export class MemoryStorage implements OutboxStorage {
  private state: OutboxState = { ops: [], lastSyncAt: null };
  async load(): Promise<OutboxState> {
    return structuredClone(this.state);
  }
  async save(state: OutboxState): Promise<void> {
    this.state = structuredClone(state);
  }
}

const LS_KEY = "asantech.outbox.v1";

/** Browser storage (localStorage). Guarded so importing this module in
 *  Node (the harness) never touches a DOM global. */
export class LocalStorageAdapter implements OutboxStorage {
  constructor(private key: string = LS_KEY) {}
  async load(): Promise<OutboxState> {
    try {
      if (typeof localStorage === "undefined") return { ops: [], lastSyncAt: null };
      const raw = localStorage.getItem(this.key);
      if (!raw) return { ops: [], lastSyncAt: null };
      const parsed = JSON.parse(raw) as OutboxState;
      if (!parsed || !Array.isArray(parsed.ops)) return { ops: [], lastSyncAt: null };
      return { ops: parsed.ops, lastSyncAt: parsed.lastSyncAt ?? null };
    } catch {
      return { ops: [], lastSyncAt: null };
    }
  }
  async save(state: OutboxState): Promise<void> {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      // Quota/serialization failure: the in-memory queue still holds
      // the ops for this session; the till surfaces sync state so the
      // cashier is never told a lie about what is stored.
    }
  }
}

// ---------------------------------------------------------------------------
// Sync protocol — what the server answers per op.
// ---------------------------------------------------------------------------

export interface SyncResultItem {
  clientRef: string;
  status: "created" | "duplicate" | "error";
  orderId?: string;
  orderNumber?: number;
  priceVariancePaisa?: number;
  /** Machine code for errors (SESSION_CLOSED, TOTALS_INCONSISTENT, …). */
  code?: string;
  error?: string;
  /** false = hard rejection: never auto-retry this op. */
  retryable?: boolean;
}

export type SyncTransport = (ops: OfflineSaleOp[]) => Promise<SyncResultItem[]>;

export interface SyncSummary {
  attempted: number;
  created: number;
  duplicates: number;
  failed: number;
  /** Transport itself failed (still offline) — nothing was decided. */
  transportError: boolean;
  /** Ops still queued (pending + failed) after this drain. */
  remaining: number;
}

// ---------------------------------------------------------------------------
// The queue itself
// ---------------------------------------------------------------------------

export function newClientRef(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  // RFC 4122 v4 fallback from getRandomValues / Math.random.
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class Outbox {
  private state: OutboxState = { ops: [], lastSyncAt: null };
  private loaded = false;
  private draining: Promise<SyncSummary> | null = null;

  constructor(private storage: OutboxStorage) {}

  async init(): Promise<void> {
    if (this.loaded) return;
    this.state = await this.storage.load();
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await this.storage.save(this.state);
  }

  /** Queue a sale. The caller supplies everything except the identity
   *  fields (clientRef / queuedAt), which are minted here. */
  async enqueue(
    op: Omit<OfflineSaleOp, "clientRef" | "kind" | "queuedAt">,
  ): Promise<QueuedOp> {
    await this.init();
    const queued: QueuedOp = {
      op: { ...op, kind: "offline_sale", clientRef: newClientRef(), queuedAt: new Date().toISOString() },
      attempts: 0,
      lastError: null,
      failed: false,
    };
    this.state.ops.push(queued);
    await this.persist();
    return queued;
  }

  /** Test/advanced: queue a fully-formed op (the harness replays exact
   *  clientRefs to prove idempotency). */
  async enqueueRaw(op: OfflineSaleOp): Promise<QueuedOp> {
    await this.init();
    const existing = this.state.ops.find((q) => q.op.clientRef === op.clientRef);
    if (existing) return existing;
    const queued: QueuedOp = { op, attempts: 0, lastError: null, failed: false };
    this.state.ops.push(queued);
    await this.persist();
    return queued;
  }

  /** Amend a queued op IN PLACE — the offline progression of ONE
   *  sale (owner order, Oct 23 2026): a sale queued as "open" (its
   *  kitchen slip already printed from the local document) is later
   *  resumed on the same device and paid — still offline. The sale
   *  must stay ONE op under its ORIGINAL clientRef and soldAt: the
   *  clientRef is the server's idempotency key, so the amended op
   *  syncs exactly once, as the paid sale it became. Returns the
   *  amended record, or null when no op carries the ref (already
   *  synced away — the caller then treats the sale as new). */
  async amend(
    clientRef: string,
    patch: Partial<
      Pick<
        OfflineSaleOp,
        | "finalStatus"
        | "payments"
        | "lines"
        | "soldTotals"
        | "customerId"
        | "customerName"
        | "customerPhone"
        | "discount"
        | "discountRuleId"
        | "discountReasonId"
        | "approvalPassword"
        | "campaigns"
        | "promotionsStacking"
        | "servicePercentOverride"
        | "taxPercentOverride"
      >
    >,
  ): Promise<QueuedOp | null> {
    await this.init();
    const q = this.state.ops.find((x) => x.op.clientRef === clientRef);
    if (!q) return null;
    q.op = { ...q.op, ...patch };
    await this.persist();
    return q;
  }

  async all(): Promise<QueuedOp[]> {
    await this.init();
    return [...this.state.ops];
  }

  async pending(): Promise<QueuedOp[]> {
    await this.init();
    return this.state.ops.filter((q) => !q.failed);
  }

  async counts(): Promise<{ pending: number; failed: number; total: number; grandTotalPaisa: number }> {
    await this.init();
    const pending = this.state.ops.filter((q) => !q.failed);
    return {
      pending: pending.length,
      failed: this.state.ops.length - pending.length,
      total: this.state.ops.length,
      grandTotalPaisa: pending.reduce((a, q) => a + q.op.soldTotals.grandTotalPaisa, 0),
    };
  }

  async lastSyncAt(): Promise<string | null> {
    await this.init();
    return this.state.lastSyncAt;
  }

  /** Un-fail every hard-rejected op so the next drain retries it (the
   *  human action behind the till's "retry" affordance). */
  async retryFailed(): Promise<void> {
    await this.init();
    for (const q of this.state.ops) {
      q.failed = false;
      q.lastError = null;
    }
    await this.persist();
  }

  /**
   * Drain the queue IN ORDER through the transport. Concurrent calls
   * share one drain. Accepted ops are removed; hard rejections are
   * marked failed and kept; a transport failure leaves everything
   * queued and reports transportError.
   */
  syncNow(transport: SyncTransport): Promise<SyncSummary> {
    if (this.draining) return this.draining;
    this.draining = this.drain(transport).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async drain(transport: SyncTransport): Promise<SyncSummary> {
    await this.init();
    const batch = this.state.ops.filter((q) => !q.failed);
    const summary: SyncSummary = {
      attempted: batch.length,
      created: 0,
      duplicates: 0,
      failed: 0,
      transportError: false,
      remaining: this.state.ops.length,
    };
    if (batch.length === 0) return summary;

    let results: SyncResultItem[];
    try {
      results = await transport(batch.map((q) => q.op));
    } catch {
      summary.transportError = true;
      for (const q of batch) {
        q.attempts += 1;
        q.lastError = "Server unreachable";
      }
      await this.persist();
      summary.remaining = this.state.ops.length;
      return summary;
    }

    const byRef = new Map(results.map((r) => [r.clientRef, r]));
    const keep: QueuedOp[] = [];
    for (const q of this.state.ops) {
      const r = byRef.get(q.op.clientRef);
      if (!r || q.failed) {
        // Not in this batch (failed earlier) or the server gave no
        // verdict for it — either way it stays queued. No verdict is
        // never read as success.
        keep.push(q);
        continue;
      }
      q.attempts += 1;
      if (r.status === "created") {
        summary.created += 1;
        continue; // acknowledged by the server — leaves the queue
      }
      if (r.status === "duplicate") {
        summary.duplicates += 1;
        continue; // already on the server — leaves the queue
      }
      // status === "error"
      q.lastError = r.error ?? r.code ?? "Sync rejected";
      if (r.retryable === false) {
        q.failed = true;
        summary.failed += 1;
      }
      keep.push(q);
    }
    this.state.ops = keep;
    this.state.lastSyncAt = new Date().toISOString();
    await this.persist();
    summary.remaining = this.state.ops.length;
    return summary;
  }
}
