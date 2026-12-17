// Offline retail billing (Wave 3 j1) — the retail counter's
// device-local sale outbox, mirroring the restaurant till's proven
// machinery (lib/outbox.ts): a sale the server has not acknowledged
// is never lost, silence is never read as success, and a hard server
// rejection is kept VISIBLE ("Needs attention") instead of being
// dropped or force-posted.
//
// =====================================================================
// WHAT THIS COVERS — AND WHAT IT DOES NOT (Wave 3 j2/j4, stated
// honestly):
//   COVERED: an internet outage at the shop AFTER the counter page
//   has loaded. The app shell and the catalog (with prices) are
//   already on the device, so the counter keeps selling: completed
//   bills are queued in this outbox with their client_ref, the
//   customer gets a receipt marked as offline-queued, and the queue
//   drains in order when connectivity returns. Server-down and
//   internet-down are the same thing from the counter's point of
//   view — both are handled by queue-and-sync.
//   NOT COVERED: there is NO local LAN server. A counter that has
//   never loaded the app cannot start selling (nothing to load the
//   catalog from), and stock figures shown while offline come from
//   the last loaded catalog snapshot — they are INDICATIVE only and
//   the counter banner says so ("Offline — stock levels may
//   differ"). The server remains the authority at sync: a queued
//   sale the server rejects (insufficient stock by then, a credit
//   limit now exceeded, …) lands in Needs Attention for a human.
//   Offline scope choices (documented decision): cash and card
//   sales queue freely. CREDIT sales queue too, but the server is
//   the credit-limit authority AT SYNC — an over-limit queued credit
//   sale lands in Needs Attention rather than posting. LOYALTY
//   REDEMPTION does not queue: redeeming points needs the live
//   balance, so the counter refuses redemption while offline
//   (earning still happens server-side at sync, as usual). PIN-gated
//   actions (voids, over-limit overrides) are NOT available offline.
// =====================================================================
//
// Idempotency: every bill gets its client_ref (UUID) BEFORE the
// first POST attempt. The server stores it on retail_sales (066,
// partial UNIQUE per tenant); a retry of the same bill — after a
// timeout, a reconnect, a browser restart — returns the ORIGINAL
// sale and never re-runs the sale transaction, so stock, credit and
// loyalty are never applied twice.
// This module imports nothing (like lib/outbox.ts) so node --test
// covers it directly and the counter shares the exact queue rules.

export interface RetailOfflinePreviewLine {
  name: string;
  unitName: string | null;
  qty: number;
  unitPricePaisa: number;
  lineTotalPaisa: number;
  /** (188, Candela D3/I3) The line's own SP Code for the offline
   *  slip; absent on ops queued before 188. */
  salespersonCode?: string | null;
}

/** Everything the counter needs to reprint the offline receipt and
 *  to show the queued bill honestly, snapshotted at sale time. */
export interface RetailOfflinePreview {
  totalPaisa: number;
  discountPaisa: number;
  paymentMethod: string;
  givenPaisa: number;
  changePaisa: number;
  customerName: string | null;
  counterNo: number;
  lines: RetailOfflinePreviewLine[];
}

export interface RetailOfflineSaleOp {
  /** Idempotency key — minted before the first POST, kept forever. */
  clientRef: string;
  kind: "retail_offline_sale";
  queuedAt: string;
  soldAt: string;
  /** (Mix audit Dec 17, C7) Who punched this bill, on which
   *  till, for which sale date — stamped at queue time so the
   *  drain posts it under the ORIGINAL cashier/till even when
   *  someone else is signed in when connectivity returns. The
   *  stamp also rides the body (queuedCashierUserId /
   *  queuedCounterNo / queuedSaleDate) for the server. */
  cashierUserId?: string | null;
  counterNo?: number;
  saleDate?: string;
  /** The exact POST /api/retail/sales body (carries clientRef). */
  body: Record<string, unknown>;
  preview: RetailOfflinePreview;
}

export interface QueuedRetailSale {
  op: RetailOfflineSaleOp;
  attempts: number;
  lastError: string | null;
  /** Hard-rejected at sync: kept, visible, out of auto-drains. */
  failed: boolean;
}

export interface ConfirmedRetailSale {
  clientRef: string;
  saleId: string | null;
  totalPaisa: number;
  /** True when the server reported this client_ref already existed
   *  (an earlier attempt had in fact landed). */
  duplicate: boolean;
  confirmedAt: string;
}

export interface RetailOutboxState {
  ops: QueuedRetailSale[];
  confirmed: ConfirmedRetailSale[];
  lastSyncAt: string | null;
}

export interface RetailOutboxStorage {
  load(): Promise<RetailOutboxState>;
  save(state: RetailOutboxState): Promise<void>;
}

const EMPTY: RetailOutboxState = { ops: [], confirmed: [], lastSyncAt: null };

export class RetailMemoryStorage implements RetailOutboxStorage {
  private state: RetailOutboxState = structuredClone(EMPTY);
  async load(): Promise<RetailOutboxState> {
    return structuredClone(this.state);
  }
  async save(state: RetailOutboxState): Promise<void> {
    this.state = structuredClone(state);
  }
}

const LS_KEY = "asantech.retail.outbox.v1";

export class RetailLocalStorageAdapter implements RetailOutboxStorage {
  private key: string;
  constructor(key: string = LS_KEY) {
    this.key = key;
  }
  async load(): Promise<RetailOutboxState> {
    try {
      if (typeof localStorage === "undefined") return structuredClone(EMPTY);
      const raw = localStorage.getItem(this.key);
      if (!raw) return structuredClone(EMPTY);
      const parsed = JSON.parse(raw) as RetailOutboxState;
      if (!parsed || !Array.isArray(parsed.ops)) return structuredClone(EMPTY);
      return {
        ops: parsed.ops,
        confirmed: Array.isArray(parsed.confirmed) ? parsed.confirmed : [],
        lastSyncAt: parsed.lastSyncAt ?? null,
      };
    } catch {
      return structuredClone(EMPTY);
    }
  }
  async save(state: RetailOutboxState): Promise<void> {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      // Quota failure: the in-memory queue still holds the ops for
      // this session; the counter banner counts from memory too.
    }
  }
}

export function newRetailClientRef(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---------------------------------------------------------------------------
// Sync verdicts — how one POST attempt's outcome is read.
// ---------------------------------------------------------------------------

export type RetailSyncVerdict =
  | { kind: "created"; saleId: string | null }
  | { kind: "duplicate"; saleId: string | null }
  | { kind: "rejected"; error: string }
  | { kind: "unreachable" };

/**
 * Classify one sale POST response. 201 = freshly created; 200 with
 * { duplicate: true } = the server already had this client_ref (the
 * original sale is returned); any 4xx = a hard rejection the server
 * decided on the merits (stock, credit limit, validation) — kept as
 * Needs Attention, never auto-retried; 5xx / no response at all =
 * unreachable, the op stays queued for the next drain.
 */
export function classifyRetailSyncResponse(
  status: number | null,
  payload: { duplicate?: unknown; sale?: { id?: unknown } | null; error?: unknown } | null,
): RetailSyncVerdict {
  if (status === null) return { kind: "unreachable" };
  const saleId =
    payload?.sale && typeof payload.sale.id === "string" ? payload.sale.id : null;
  if (status === 200 && payload?.duplicate === true) return { kind: "duplicate", saleId };
  if (status >= 200 && status < 300) return { kind: "created", saleId };
  if (status >= 400 && status < 500) {
    return {
      kind: "rejected",
      error:
        typeof payload?.error === "string" && payload.error
          ? payload.error
          : `The server rejected this sale (HTTP ${status})`,
    };
  }
  return { kind: "unreachable" };
}

export type RetailSaleTransport = (op: RetailOfflineSaleOp) => Promise<RetailSyncVerdict>;

export interface RetailSyncSummary {
  attempted: number;
  confirmed: number;
  duplicates: number;
  failed: number;
  transportError: boolean;
  remaining: number;
}

const MAX_CONFIRMED_KEPT = 50;

/** Stamp the punching cashier/till/date onto the queued body
 *  (C7). Idempotent: an already-stamped body keeps its stamp. */
export function stampRetailOfflineOp(
  op: RetailOfflineSaleOp,
): RetailOfflineSaleOp {
  const cashierUserId = op.cashierUserId ?? null;
  const counterNo = op.counterNo ?? op.preview.counterNo;
  const saleDate =
    op.saleDate ??
    (typeof op.body.saleDate === "string" ? op.body.saleDate : undefined);
  return {
    ...op,
    cashierUserId,
    counterNo,
    ...(saleDate ? { saleDate } : {}),
    body: {
      ...op.body,
      ...(cashierUserId && !op.body.queuedCashierUserId
        ? { queuedCashierUserId: cashierUserId }
        : {}),
      ...(op.body.queuedCounterNo === undefined
        ? { queuedCounterNo: counterNo }
        : {}),
      ...(saleDate && !op.body.queuedSaleDate
        ? { queuedSaleDate: saleDate }
        : {}),
    },
  };
}

export class RetailOutbox {
  private state: RetailOutboxState = structuredClone(EMPTY);
  private loaded = false;
  private draining: Promise<RetailSyncSummary> | null = null;
  private storage: RetailOutboxStorage;

  constructor(storage: RetailOutboxStorage) {
    this.storage = storage;
  }

  async init(): Promise<void> {
    if (this.loaded) return;
    this.state = await this.storage.load();
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await this.storage.save(this.state);
  }

  /** Queue a bill whose POST could not complete. The caller supplies
   *  the clientRef (minted before the first attempt). */
  async enqueue(op: RetailOfflineSaleOp): Promise<QueuedRetailSale> {
    await this.init();
    op = stampRetailOfflineOp(op);
    const existing = this.state.ops.find((q) => q.op.clientRef === op.clientRef);
    if (existing) return existing;
    const queued: QueuedRetailSale = { op, attempts: 0, lastError: null, failed: false };
    this.state.ops.push(queued);
    await this.persist();
    return queued;
  }

  async all(): Promise<QueuedRetailSale[]> {
    await this.init();
    return [...this.state.ops];
  }

  /** The Needs Attention list: hard-rejected sales, with the reason. */
  async needsAttention(): Promise<QueuedRetailSale[]> {
    await this.init();
    return this.state.ops.filter((q) => q.failed);
  }

  async confirmedList(): Promise<ConfirmedRetailSale[]> {
    await this.init();
    return [...this.state.confirmed];
  }

  async counts(): Promise<{ pending: number; failed: number; total: number; totalPaisa: number }> {
    await this.init();
    const pending = this.state.ops.filter((q) => !q.failed);
    return {
      pending: pending.length,
      failed: this.state.ops.length - pending.length,
      total: this.state.ops.length,
      totalPaisa: this.state.ops.reduce((a, q) => a + q.op.preview.totalPaisa, 0),
    };
  }

  /** Human action: put a Needs Attention sale back in the drain. */
  async retryFailed(clientRef: string): Promise<void> {
    await this.init();
    for (const q of this.state.ops) {
      if (q.op.clientRef === clientRef) {
        q.failed = false;
        q.lastError = null;
      }
    }
    await this.persist();
  }

  /** Human action: remove a Needs Attention sale from the queue.
   *  This is the ONLY way a queued sale leaves without a server
   *  acknowledgement, and it is always an explicit cashier choice. */
  async discard(clientRef: string): Promise<void> {
    await this.init();
    this.state.ops = this.state.ops.filter((q) => q.op.clientRef !== clientRef);
    await this.persist();
  }

  syncNow(transport: RetailSaleTransport): Promise<RetailSyncSummary> {
    if (this.draining) return this.draining;
    this.draining = this.drain(transport).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  /**
   * Drain IN ORDER, one sale at a time. A confirmed or duplicate
   * verdict removes the op and records it in the confirmed list; a
   * hard rejection marks it failed (Needs Attention) and the drain
   * CONTINUES with the next sale; an unreachable verdict STOPS the
   * drain — order is preserved and nothing behind a gap is posted.
   */
  private async drain(transport: RetailSaleTransport): Promise<RetailSyncSummary> {
    await this.init();
    const summary: RetailSyncSummary = {
      attempted: 0,
      confirmed: 0,
      duplicates: 0,
      failed: 0,
      transportError: false,
      remaining: this.state.ops.length,
    };
    const batch = this.state.ops.filter((q) => !q.failed);
    for (const queued of batch) {
      summary.attempted += 1;
      queued.attempts += 1;
      let verdict: RetailSyncVerdict;
      try {
        verdict = await transport(queued.op);
      } catch {
        verdict = { kind: "unreachable" };
      }
      if (verdict.kind === "unreachable") {
        summary.transportError = true;
        queued.lastError = "Server unreachable";
        await this.persist();
        break;
      }
      if (verdict.kind === "rejected") {
        queued.failed = true;
        queued.lastError = verdict.error;
        summary.failed += 1;
        await this.persist();
        continue;
      }
      // created | duplicate — the server has this sale; the op is done.
      this.state.ops = this.state.ops.filter(
        (q) => q.op.clientRef !== queued.op.clientRef,
      );
      this.state.confirmed = [
        {
          clientRef: queued.op.clientRef,
          saleId: verdict.saleId,
          totalPaisa: queued.op.preview.totalPaisa,
          duplicate: verdict.kind === "duplicate",
          confirmedAt: new Date().toISOString(),
        },
        ...this.state.confirmed,
      ].slice(0, MAX_CONFIRMED_KEPT);
      if (verdict.kind === "duplicate") summary.duplicates += 1;
      else summary.confirmed += 1;
      await this.persist();
    }
    this.state.lastSyncAt = new Date().toISOString();
    await this.persist();
    summary.remaining = this.state.ops.length;
    return summary;
  }
}
