// Section offline — the section member's device-local snapshot and
// demand outbox, mirroring the waiter's proven machinery
// (lib/waiter-offline.ts) and the till's queue rules (lib/outbox.ts).
// Owner order, 25 Oct 2026: offline must work PERFECTLY for section
// staff too (and the false-offline strip must never lie — see
// lib/connectivity.ts). A section member's main screen is My Section:
// the section's stock + usage + demands + templates + ingredient
// list, the stock-count list, and raising demands. So:
//
//   * SNAPSHOT — a versioned localStorage snapshot of the last good
//     My Section payload + counts list, refreshed on every
//     successful online load, read when the network fails. The
//     screen renders the cached section instead of an error, with
//     the stale notice — "No data" never appears when data exists
//     on the device.
//   * DEMAND OUTBOX — a demand composed offline is queued on the
//     device with a clientRef and sent on reconnect. The server
//     dedupes on the key (migration 086: stock_demands.client_ref),
//     so a replay answers duplicate and the demand is raised
//     exactly once. Drain rules mirror the till: an op leaves the
//     queue ONLY on created/duplicate; a retryable failure stops
//     the drain and stays unfailed; a hard server rejection is
//     kept visible (failed + reason) and out of auto-drains.
//   * COUNT DRAFT — quantities typed into an open stock count are
//     kept in a device-local draft per count, so an offline reload
//     (or a dead fetch mid-count) never loses the member's typed
//     work; the draft clears when the count saves.
//
// This module imports nothing at runtime except type-only shapes,
// so node --test covers it directly.

export const SECTION_SNAPSHOT_KEY = "asantech.section.snapshot.v1";
export const SECTION_DEMAND_OUTBOX_KEY = "asantech.section.demand-outbox.v1";
export const SECTION_COUNT_DRAFT_PREFIX = "asantech.section.count-draft.v1:";
export const RIDER_SNAPSHOT_KEY = "asantech.rider.snapshot.v1";
export const DEMANDS_SNAPSHOT_KEY = "asantech.demands.snapshot.v1";

// ---------------------------------------------------------------------------
// Snapshot — the last good My Section payload + counts list.
// ---------------------------------------------------------------------------

export interface SectionSnapshot {
  version: 1;
  savedAt: number;
  /** The My Section payload as the API returned it (opaque here —
   *  the screen re-reads it with its own shape). */
  data: unknown;
  /** The counts list as the API returned it. */
  counts: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isArrayField(v: unknown): boolean {
  return v === undefined || Array.isArray(v);
}

/** Structural check: a snapshot is usable when it is a v1 record
 *  whose data looks like a My Section payload (object, with array
 *  fields where present) and whose counts are an array when
 *  present. Anything else is discarded, never rendered. */
export function parseSectionSnapshot(raw: unknown): SectionSnapshot | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.savedAt !== "number") return null;
  const data = raw.data;
  if (data !== null && data !== undefined) {
    if (!isRecord(data)) return null;
    if (
      !isArrayField(data.all_ingredients) ||
      !isArrayField(data.demands) ||
      !isArrayField(data.templates) ||
      !isArrayField(data.items)
    ) {
      return null;
    }
  }
  const counts = raw.counts;
  if (counts !== null && counts !== undefined && !Array.isArray(counts)) {
    return null;
  }
  return {
    version: 1,
    savedAt: raw.savedAt,
    data: data ?? null,
    counts: counts ?? null,
  };
}

export function readSectionSnapshot(): SectionSnapshot | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(SECTION_SNAPSHOT_KEY);
    if (!raw) return null;
    return parseSectionSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeSectionSnapshot(s: SectionSnapshot): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SECTION_SNAPSHOT_KEY, JSON.stringify(s));
  } catch {
    // Quota failure: the screen still holds the live data for this
    // session; the next online load simply has nothing cached.
  }
}

export function patchSectionSnapshot(
  patch: Partial<Pick<SectionSnapshot, "data" | "counts">>,
): void {
  const prev = readSectionSnapshot();
  writeSectionSnapshot({
    version: 1,
    savedAt: Date.now(),
    data: patch.data !== undefined ? patch.data : (prev?.data ?? null),
    counts: patch.counts !== undefined ? patch.counts : (prev?.counts ?? null),
  });
}

// ---------------------------------------------------------------------------
// Demand outbox — one queued demand per device-op, exactly once.
// ---------------------------------------------------------------------------

export interface SectionDemandLine {
  ingredientId: string;
  qty: number;
  urgency: string;
}

export interface SectionDemandOp {
  clientRef: string;
  lines: SectionDemandLine[];
  note: string | null;
  createdAt: number;
  /** Hard-rejected by the server: kept, visible, out of auto-drains. */
  failed?: boolean;
  /** Last server/transport reason (display only). */
  reason?: string | null;
}

export interface SectionDemandOutboxState {
  ops: SectionDemandOp[];
}

export interface SectionDemandOutboxStorage {
  load(): Promise<SectionDemandOutboxState>;
  save(state: SectionDemandOutboxState): Promise<void>;
}

export class SectionDemandMemoryStorage implements SectionDemandOutboxStorage {
  private state: SectionDemandOutboxState = { ops: [] };
  async load(): Promise<SectionDemandOutboxState> {
    return structuredClone(this.state);
  }
  async save(state: SectionDemandOutboxState): Promise<void> {
    this.state = structuredClone(state);
  }
}

/** Browser storage (localStorage). Guarded so importing this module
 *  in Node (tests) never touches a DOM global. */
export class SectionDemandLocalStorageAdapter
  implements SectionDemandOutboxStorage
{
  private key: string;
  constructor(key: string = SECTION_DEMAND_OUTBOX_KEY) {
    this.key = key;
  }
  async load(): Promise<SectionDemandOutboxState> {
    try {
      if (typeof localStorage === "undefined") return { ops: [] };
      const raw = localStorage.getItem(this.key);
      if (!raw) return { ops: [] };
      const parsed = JSON.parse(raw) as SectionDemandOutboxState;
      if (!parsed || !Array.isArray(parsed.ops)) return { ops: [] };
      return { ops: parsed.ops };
    } catch {
      return { ops: [] };
    }
  }
  async save(state: SectionDemandOutboxState): Promise<void> {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      // Quota failure: the in-memory queue still holds the ops for
      // this session; the screen surfaces sync state so the member
      // is never told a lie about what is stored.
    }
  }
}

export function newSectionClientRef(): string {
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

/** A demand op is sendable when it has 1-50 lines, each with an
 *  ingredient id and a finite quantity above 0 (the server's own
 *  parseDemandLines rule). */
export function isSendableDemandOp(op: SectionDemandOp): boolean {
  if (!op || typeof op.clientRef !== "string" || op.clientRef.length === 0) {
    return false;
  }
  if (!Array.isArray(op.lines) || op.lines.length < 1 || op.lines.length > 50) {
    return false;
  }
  return op.lines.every(
    (l) =>
      l &&
      typeof l.ingredientId === "string" &&
      l.ingredientId.length > 0 &&
      typeof l.qty === "number" &&
      Number.isFinite(l.qty) &&
      l.qty > 0 &&
      typeof l.urgency === "string" &&
      l.urgency.length > 0,
  );
}

export type SectionDemandSendResult =
  | { ok: true; duplicate?: boolean }
  | { ok: false; retryable: boolean; reason: string };

export interface SectionDemandDrainSummary {
  attempted: number;
  created: number;
  duplicates: number;
  failed: number;
  /** Transport itself failed (still offline) — nothing was decided. */
  transportError: boolean;
  /** Ops still queued (pending + failed) after this drain. */
  remaining: number;
}

/** The demand outbox: enqueue while offline, drain in order on
 *  reconnect. One drain at a time; an empty queue is a no-op. */
export class SectionDemandOutbox {
  private state: SectionDemandOutboxState = { ops: [] };
  private loaded = false;
  private draining: Promise<SectionDemandDrainSummary> | null = null;
  private storage: SectionDemandOutboxStorage;

  constructor(storage: SectionDemandOutboxStorage) {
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

  list(): SectionDemandOp[] {
    return structuredClone(this.state.ops);
  }

  async enqueue(
    op: Omit<SectionDemandOp, "createdAt"> & { createdAt?: number },
  ): Promise<SectionDemandOp> {
    await this.init();
    const full: SectionDemandOp = {
      ...op,
      createdAt: op.createdAt ?? Date.now(),
    };
    this.state.ops.push(full);
    await this.persist();
    return structuredClone(full);
  }

  async retryFailed(): Promise<void> {
    await this.init();
    for (const op of this.state.ops) {
      if (op.failed) {
        op.failed = false;
        op.reason = null;
      }
    }
    await this.persist();
  }

  async discard(clientRef: string): Promise<void> {
    await this.init();
    this.state.ops = this.state.ops.filter((o) => o.clientRef !== clientRef);
    await this.persist();
  }

  /** Drain in order. An op leaves ONLY on created/duplicate. A
   *  retryable failure (network / 409 / 5xx) stops the drain and
   *  stays unfailed. A hard rejection (4xx validation) is marked
   *  failed with its reason, stays visible, and the drain moves on
   *  to the next op. */
  drain(
    send: (op: SectionDemandOp) => Promise<SectionDemandSendResult>,
  ): Promise<SectionDemandDrainSummary> {
    if (this.draining) return this.draining;
    this.draining = this.runDrain(send).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async runDrain(
    send: (op: SectionDemandOp) => Promise<SectionDemandSendResult>,
  ): Promise<SectionDemandDrainSummary> {
    await this.init();
    const summary: SectionDemandDrainSummary = {
      attempted: 0,
      created: 0,
      duplicates: 0,
      failed: 0,
      transportError: false,
      remaining: 0,
    };
    for (const op of [...this.state.ops]) {
      if (op.failed) continue;
      summary.attempted += 1;
      let result: SectionDemandSendResult;
      try {
        result = await send(op);
      } catch (e) {
        result = {
          ok: false,
          retryable: true,
          reason: e instanceof Error ? e.message : "Send failed",
        };
      }
      if (result.ok) {
        if (result.duplicate) summary.duplicates += 1;
        else summary.created += 1;
        this.state.ops = this.state.ops.filter(
          (o) => o.clientRef !== op.clientRef,
        );
        await this.persist();
        continue;
      }
      if (result.retryable) {
        summary.transportError = true;
        break;
      }
      summary.failed += 1;
      const target = this.state.ops.find((o) => o.clientRef === op.clientRef);
      if (target) {
        target.failed = true;
        target.reason = result.reason;
      }
      await this.persist();
    }
    summary.remaining = this.state.ops.length;
    return summary;
  }
}

// ---------------------------------------------------------------------------
// Count draft — quantities typed into an open stock count, kept on
// the device per count so an offline reload never loses the work.
// ---------------------------------------------------------------------------

export interface SectionCountDraft {
  inputs: Record<string, string>;
  modes: Record<string, string>;
  savedAt: number;
}

export function readCountDraft(countId: string): SectionCountDraft | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(SECTION_COUNT_DRAFT_PREFIX + countId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SectionCountDraft;
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.inputs || typeof parsed.inputs !== "object") return null;
    return {
      inputs: parsed.inputs,
      modes:
        parsed.modes && typeof parsed.modes === "object" ? parsed.modes : {},
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function writeCountDraft(
  countId: string,
  draft: Omit<SectionCountDraft, "savedAt"> & { savedAt?: number },
): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      SECTION_COUNT_DRAFT_PREFIX + countId,
      JSON.stringify({ ...draft, savedAt: draft.savedAt ?? Date.now() }),
    );
  } catch {
    // Quota failure: the screen still holds the typed values for
    // this session.
  }
}

export function clearCountDraft(countId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(SECTION_COUNT_DRAFT_PREFIX + countId);
  } catch {
    // Already gone or unreachable — nothing to do.
  }
}

// ---------------------------------------------------------------------------
// Rider snapshot — the rider's own deliveries, cached on the device
// so a dead fetch never blanks the board. Same rule as the section
// snapshot: stale data with a plain notice beats an empty screen.
// The rider's transitions (picked up / delivered) are server
// actions and are NOT queued offline — a money/COD state change
// must never be decided without the server answering.
// ---------------------------------------------------------------------------

export interface RiderSnapshot {
  version: 1;
  savedAt: number;
  orders: unknown;
}

export function parseRiderSnapshot(raw: unknown): RiderSnapshot | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.savedAt !== "number") return null;
  if (!Array.isArray(raw.orders)) return null;
  if (
    !raw.orders.every(
      (o) => isRecord(o) && typeof o.order_id === "string" && o.order_id.length > 0,
    )
  ) {
    return null;
  }
  return { version: 1, savedAt: raw.savedAt, orders: raw.orders };
}

export function readRiderSnapshot(): RiderSnapshot | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(RIDER_SNAPSHOT_KEY);
    if (!raw) return null;
    return parseRiderSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeRiderSnapshot(orders: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      RIDER_SNAPSHOT_KEY,
      JSON.stringify({ version: 1, savedAt: Date.now(), orders }),
    );
  } catch {
    // Quota failure: the screen still holds the live rows for this
    // session; the next offline visit simply has nothing cached.
  }
}

// ---------------------------------------------------------------------------
// Demands snapshot — the /demands screen's last good payload (the
// purchaser / owner / accountant's demand book). Same rule as the
// section snapshot: stale data with a plain notice beats an empty
// screen. Decisions and receives are server actions and are NOT
// queued offline — they must never be decided without the server
// answering.
// ---------------------------------------------------------------------------

export interface DemandsSnapshot {
  version: 1;
  savedAt: number;
  demands: unknown;
  sections: unknown;
  ingredients: unknown;
  lowStock: unknown;
  templates: unknown;
}

export function parseDemandsSnapshot(raw: unknown): DemandsSnapshot | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.savedAt !== "number") return null;
  if (!Array.isArray(raw.demands)) return null;
  for (const field of ["sections", "ingredients", "lowStock", "templates"] as const) {
    const v = raw[field];
    if (v !== null && v !== undefined && !Array.isArray(v)) return null;
  }
  return {
    version: 1,
    savedAt: raw.savedAt,
    demands: raw.demands,
    sections: raw.sections ?? null,
    ingredients: raw.ingredients ?? null,
    lowStock: raw.lowStock ?? null,
    templates: raw.templates ?? null,
  };
}

export function readDemandsSnapshot(): DemandsSnapshot | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(DEMANDS_SNAPSHOT_KEY);
    if (!raw) return null;
    return parseDemandsSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeDemandsSnapshot(s: Omit<DemandsSnapshot, "version" | "savedAt">): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      DEMANDS_SNAPSHOT_KEY,
      JSON.stringify({ ...s, version: 1, savedAt: Date.now() }),
    );
  } catch {
    // Quota failure: the screen still holds the live data for this
    // session; the next offline visit simply has nothing cached.
  }
}
