// Waiter offline — the waiter tablet's device-local order outbox,
// snapshot and local slip, mirroring the till's proven machinery
// (lib/outbox.ts + the TillApp snapshot) and the retail counter's
// second outbox (lib/retail-offline.ts). Owner order, Oct 25 2026
// ("offline b chlna chahye waiter k pas b yrr ye"): the waiter
// must keep working with no connection — tables + menu from the
// last load, orders taken and sent to the kitchen, queued on the
// device, synced exactly once when the internet returns.
//
// DESIGN (what is reused, what is new):
//   * REUSED — the till's queue rules (outbox.ts): a clientRef
//     idempotency key per op, drain in order, an op leaves the
//     queue ONLY on a server verdict of created/duplicate, a hard
//     server rejection is kept visible and out of auto-drains,
//     silence is never read as success.
//   * REUSED — the till's snapshot pattern (TillApp): a versioned
//     localStorage snapshot of everything the screen needs to
//     render (menu, charges, settings, tables, history), refreshed
//     on every successful online boot, read when the network fails.
//   * REUSED — the till's local slip (lib/offline-slip.ts): a
//     queued order's kitchen slip is built on the device from the
//     op's own snapshots, marked OFFLINE · QUEUED, with the same
//     billing engine the server replays at sync.
//   * NEW — the op itself. A waiter order is an UNPAID dine-in
//     order, not a sale: its lines carry NO prices the server
//     must honour (the waiter rings menu items at menu prices
//     only — validateWaiterLines refuses client prices), so the
//     op's lines are ids + quantities, and the server re-prices
//     them from the live menu at sync via the SAME prepareOrder /
//     persistNewOrder the online create route runs. The op DOES
//     carry price snapshots — but only for the DEVICE: the local
//     slip, the queued order's displayed total, the queue strip.
//     A menu price that moves in the queue window therefore shows
//     on the local slip at the old price and books at the new one;
//     the slip says OFFLINE · QUEUED, and the bill the guest pays
//     is always the stored one. (The till avoids this by
//     snapshotting sold totals the server must honour — a paid
//     sale's money already changed hands. A waiter order is
//     unpaid, so there is no sold total to protect.)
//   * NEW — two op kinds. A create carries its rounds
//     (round 1 opens the order; later rounds sent while still
//     offline AMEND the queued op — one op, one clientRef, one
//     order at sync, exactly like the till's amend()). A round
//     on an order that ALREADY synced needs its own op
//     (waiter_round), deduplicated server-side by the round's
//     clientRef stamped on its kot_tickets (migration 086).
//   * NEW — the sync endpoint is POST /api/waiter/orders/sync
//     (one batch, per-op verdicts). It reuses the online routes'
//     own machinery: findBranchOpenSession (an order still needs
//     the cashier's open drawer — a 409 online, a RETRYABLE
//     refusal at sync, never a hard fail), resolveOfflineCustomer
//     (a name+phone captured offline match-or-creates at sync,
//     like the till), resolveCreatorWaiterId (the waiter name
//     stamps automatically, picked waiter still wins).
//
// This module imports nothing at runtime except the billing
// engine and type-only shapes (like lib/offline-slip.ts), so
// node --test covers it directly.

import { computeBill, type BillInput, type BillResult } from "@asantech/billing";
import type { KotSlipBanner, KotSlipDoc } from "../app/components/PrintSlips.ts";
import type {
  AddonGroupRow,
  BranchRow,
  CategoryRow,
  ItemRow,
  OrderItemRow,
  OrderRow,
  ServiceChargeRow,
  TaxProfileRow,
  TenantSettingsRow,
  WaiterFloor,
  WaiterTableOrder,
} from "./client.ts";
import type { SyncResultItem } from "./outbox.ts";
import { OFFLINE_ORDER_LABEL } from "./offline-slip.ts";

// ---------------------------------------------------------------------------
// Op payload — a waiter order exactly as rung, prices snapshotted for
// the DEVICE ONLY (see the header: the server re-prices from the menu).
// ---------------------------------------------------------------------------

export interface WaiterOpAddon {
  id: string;
  name: string;
  pricePaisa: number;
  qty: number;
}

export interface WaiterOpLine {
  itemId: string;
  variantId: string | null;
  /** Plain item name (no variant suffix — the variant rides its own
   *  field, exactly like the server's name_snapshot /
   *  variant_name_snapshot pair). */
  name: string;
  /** Resolved variant name: the variant's name, "Regular" for the
   *  base price of an item WITH variants (the waiter-flow rule),
   *  null when the item has no variants at all. */
  variantName: string | null;
  basePricePaisa: number;
  variantDeltaPaisa: number;
  addons: WaiterOpAddon[];
  qty: number;
  taxRatePercent: string | number;
  taxInclusive?: boolean;
  /** Schema 043: the item's kitchen section as rung — the local
   *  slip groups under section headings when it is carried. */
  kitchenSection?: string | null;
}

/** The op's own totals, computed on the device from the snapshots
 *  (the same engine the server replays at sync) — display only.
 *  The server NEVER trusts these; it re-prices from the menu. */
export interface WaiterOpTotals {
  subtotalPaisa: number;
  discountTotalPaisa: number;
  serviceTotalPaisa: number;
  taxTotalPaisa: number;
  grandTotalPaisa: number;
}

export interface WaiterOrderOp {
  kind: "waiter_order";
  /** Idempotency key — minted on the device, unique per order,
   *  forever. The server stores it on orders.client_ref (006). */
  clientRef: string;
  queuedAt: string;
  /** When the first round was sent on the device (ISO). The order
   *  is BOOKED at sync time (its trading day is the sync day —
   *  the order does not exist before then); soldAt is the slip's
   *  fired-at and the audit's record of when the guest ordered. */
  soldAt: string;
  branchId: string;
  tableId: string;
  tableName: string;
  /** One entry per sent round, in send order. Round 1 opens the
   *  order; a round sent while still offline appends here (the
   *  amend path), so the order stays ONE op under its original
   *  clientRef and syncs exactly once. */
  rounds: WaiterOpLine[][];
  customerId: string | null;
  /** A brand-new customer captured offline (no server row yet):
   *  name (+phone) ride the op and sync match-or-creates them,
   *  exactly like the till's offline customer capture. */
  customerName: string | null;
  customerPhone: string | null;
  reservationId: string | null;
  soldTotals: WaiterOpTotals;
  /** == soldTotals.grandTotalPaisa — kept flat for the queue
   *  strip and the login resume card (lib/local-session). */
  totalPaisa: number;
}

export interface WaiterRoundOp {
  kind: "waiter_round";
  /** Idempotency key — minted on the device, unique per round,
   *  forever. The server stamps it on the round's kot_tickets
   *  (migration 086) and answers duplicate on a replay. */
  clientRef: string;
  queuedAt: string;
  soldAt: string;
  orderId: string;
  orderNumber: number;
  /** Client-side only (the server's parse drops it — the round
   *  syncs through its order's branch): the queue strip filters
   *  queued rounds per branch with this. Optional because the
   *  server-side parse never carries it. */
  branchId?: string;
  tableId: string;
  tableName: string;
  lines: WaiterOpLine[];
  /** This round's own totals (display only — the server
   *  re-prices the whole order at sync). */
  soldTotals: WaiterOpTotals;
  totalPaisa: number;
}

export type WaiterOfflineOp = WaiterOrderOp | WaiterRoundOp;

// ---------------------------------------------------------------------------
// Billing input — the op's snapshots through the same engine the
// server replays at sync (and the on-screen bill already uses).
// ---------------------------------------------------------------------------

/** The billing engine's view of a set of rounds: every line of
 *  every round, in send order. Service charges + rounding ride
 *  from the caller's snapshot (the same mapping WaiterApp's
 *  pendingBill uses for one round). */
export function waiterRoundsBillInput(
  rounds: WaiterOpLine[][],
  opts: {
    serviceCharges: BillInput["serviceCharges"];
    rounding: BillInput["rounding"];
  },
): BillInput {
  return {
    lines: rounds.flat().map((l): BillInput["lines"][number] => ({
      name: l.name,
      qty: l.qty,
      basePricePaisa: l.basePricePaisa,
      variantDeltaPaisa: l.variantDeltaPaisa,
      addons: l.addons.map((a) => ({ name: a.name, pricePaisa: a.pricePaisa, qty: a.qty })),
      taxRatePercent: l.taxRatePercent,
      taxInclusive: l.taxInclusive === true,
    })),
    discount: null,
    serviceCharges: opts.serviceCharges,
    rounding: opts.rounding,
  };
}

export function waiterOpTotals(
  rounds: WaiterOpLine[][],
  opts: {
    serviceCharges: BillInput["serviceCharges"];
    rounding: BillInput["rounding"];
  },
): WaiterOpTotals {
  const bill = computeBill(waiterRoundsBillInput(rounds, opts));
  return {
    subtotalPaisa: bill.subtotalPaisa,
    discountTotalPaisa: bill.discountTotalPaisa,
    serviceTotalPaisa: bill.serviceTotalPaisa,
    taxTotalPaisa: bill.taxTotalPaisa,
    grandTotalPaisa: bill.grandTotalPaisa,
  };
}

/** The lines as the SERVER must see them: ids + quantities only.
 *  validateWaiterLines refuses client prices outright (a waiter
 *  rings menu items at menu prices only), so the snapshots are
 *  stripped here, at the one place that talks to the server. */
export function waiterOpServerLines(lines: WaiterOpLine[]): {
  itemId: string;
  variantId: string | null;
  qty: number;
  addons: { id: string; qty: number }[];
}[] {
  return lines.map((l) => ({
    itemId: l.itemId,
    variantId: l.variantId,
    qty: l.qty,
    addons: l.addons.map((a) => ({ id: a.id, qty: a.qty })),
  }));
}

/** Build a waiter_order op from the pending cart's snapshot lines.
 *  The clientRef is the CALLER's: sendRound mints it once and
 *  puts the SAME ref on the online create request AND on the
 *  queued op, so a create that DID land (response lost) replays
 *  as a duplicate, never a second order. Totals ride the same
 *  billing opts the panel's pendingBill uses. */
export function buildWaiterOrderOp(args: {
  clientRef: string;
  branchId: string;
  tableId: string;
  tableName: string;
  rounds: WaiterOpLine[][];
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  reservationId: string | null;
  billing: {
    serviceCharges: BillInput["serviceCharges"];
    rounding: BillInput["rounding"];
  };
}): WaiterOrderOp {
  const soldTotals = waiterOpTotals(args.rounds, args.billing);
  const now = new Date().toISOString();
  return {
    kind: "waiter_order",
    clientRef: args.clientRef,
    queuedAt: now,
    soldAt: now,
    branchId: args.branchId,
    tableId: args.tableId,
    tableName: args.tableName,
    rounds: args.rounds,
    customerId: args.customerId,
    customerName: args.customerName,
    customerPhone: args.customerPhone,
    reservationId: args.reservationId,
    soldTotals,
    totalPaisa: soldTotals.grandTotalPaisa,
  };
}

/** Build a waiter_round op for a round on a REAL order, sent when
 *  the network failed. Same clientRef discipline as the order op:
 *  the ref rides the online rounds request first, so a round that
 *  DID land replays as a duplicate (its tickets are already
 *  stamped, migration 086). */
export function buildWaiterRoundOp(args: {
  clientRef: string;
  orderId: string;
  orderNumber: number;
  branchId: string;
  tableId: string;
  tableName: string;
  lines: WaiterOpLine[];
  billing: {
    serviceCharges: BillInput["serviceCharges"];
    rounding: BillInput["rounding"];
  };
}): WaiterRoundOp {
  const soldTotals = waiterOpTotals([args.lines], args.billing);
  const now = new Date().toISOString();
  return {
    kind: "waiter_round",
    clientRef: args.clientRef,
    queuedAt: now,
    soldAt: now,
    orderId: args.orderId,
    orderNumber: args.orderNumber,
    branchId: args.branchId,
    tableId: args.tableId,
    tableName: args.tableName,
    lines: args.lines,
    soldTotals,
    totalPaisa: soldTotals.grandTotalPaisa,
  };
}

// ---------------------------------------------------------------------------
// Op validation — the wire shape is untrusted JSON until proven
// otherwise. The sync route runs this before touching the database;
// a malformed op is a hard rejection (retryable: false), never a
// silent drop — the device keeps it visible under "Needs attention".
// ---------------------------------------------------------------------------

function isUuid(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  );
}

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

/** A parse failure — a separate type (not the WaiterOpParse
 *  union) so the `"error" in x` narrowing in the parse helpers
 *  excludes it cleanly: the success member `{ op }` carries no
 *  `error` key, so a bare union never narrows. */
export type WaiterOpParseError = { error: string; code: string };
export type WaiterOpParse =
  | { op: WaiterOfflineOp }
  | WaiterOpParseError;

function bad(msg: string, code = "BAD_OP"): WaiterOpParseError {
  return { error: msg, code };
}

function parseLine(raw: unknown, at: string): WaiterOpLine | WaiterOpParseError {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad(`${at}: must be an object`);
  }
  const l = raw as Record<string, unknown>;
  const fail = (msg: string) => bad(`${at}: ${msg}`);
  if (!isUuid(l.itemId)) return fail("itemId is required");
  if (l.variantId !== undefined && l.variantId !== null && !isUuid(l.variantId)) {
    return fail("variantId is invalid");
  }
  if (typeof l.name !== "string" || l.name.length === 0 || l.name.length > 160) {
    return fail("name is required");
  }
  if (l.variantName !== undefined && l.variantName !== null && typeof l.variantName !== "string") {
    return fail("variantName is invalid");
  }
  if (!isIntIn(l.basePricePaisa, 0, 100_000_000)) return fail("basePricePaisa is invalid");
  if (!isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)) {
    return fail("variantDeltaPaisa is invalid");
  }
  if (!isIntIn(l.qty, 1, 999)) return fail("qty must be an integer between 1 and 999");
  const tax = l.taxRatePercent;
  if (!(typeof tax === "string" || typeof tax === "number") || !Number.isFinite(Number(tax))) {
    return fail("taxRatePercent is invalid");
  }
  const addons: WaiterOpAddon[] = [];
  const rawAddons = l.addons ?? [];
  if (!Array.isArray(rawAddons)) return fail("addons must be an array");
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) {
      return fail("addon entries must be objects");
    }
    const a = rawAddon as Record<string, unknown>;
    if (!isUuid(a.id)) return fail("addon id is required");
    if (typeof a.name !== "string" || a.name.length === 0) return fail("addon name is required");
    if (!isIntIn(a.pricePaisa, 0, 100_000_000)) return fail("addon pricePaisa is invalid");
    if (!isIntIn(a.qty ?? 1, 1, 99)) return fail("addon qty is invalid");
    addons.push({
      id: a.id as string,
      name: a.name as string,
      pricePaisa: a.pricePaisa as number,
      qty: (a.qty as number | undefined) ?? 1,
    });
  }
  return {
    itemId: l.itemId as string,
    variantId: (l.variantId as string | null) ?? null,
    name: l.name as string,
    variantName: (l.variantName as string | null) ?? null,
    basePricePaisa: l.basePricePaisa as number,
    variantDeltaPaisa: (l.variantDeltaPaisa as number | undefined) ?? 0,
    addons,
    qty: l.qty as number,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    kitchenSection:
      typeof l.kitchenSection === "string" ? (l.kitchenSection as string) : null,
  };
}

function parseRounds(raw: unknown): WaiterOpLine[][] | WaiterOpParseError {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
    return bad("rounds must be a non-empty array (max 50)");
  }
  const rounds: WaiterOpLine[][] = [];
  for (let r = 0; r < raw.length; r++) {
    const rawRound = raw[r];
    if (!Array.isArray(rawRound) || rawRound.length === 0 || rawRound.length > 100) {
      return bad(`Round ${r + 1}: lines must be a non-empty array (max 100)`);
    }
    const lines: WaiterOpLine[] = [];
    for (let i = 0; i < rawRound.length; i++) {
      const line = parseLine(rawRound[i], `Round ${r + 1} line ${i + 1}`);
      if ("error" in line) return line;
      lines.push(line);
    }
    rounds.push(lines);
  }
  return rounds;
}

function parseTotals(raw: unknown): WaiterOpTotals | WaiterOpParseError {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("soldTotals is required");
  }
  const t = raw as Record<string, unknown>;
  for (const k of [
    "subtotalPaisa",
    "discountTotalPaisa",
    "serviceTotalPaisa",
    "taxTotalPaisa",
    "grandTotalPaisa",
  ]) {
    if (!isIntIn(t[k], 0, 1_000_000_000)) return bad(`soldTotals.${k} is invalid`);
  }
  return {
    subtotalPaisa: t.subtotalPaisa as number,
    discountTotalPaisa: t.discountTotalPaisa as number,
    serviceTotalPaisa: t.serviceTotalPaisa as number,
    taxTotalPaisa: t.taxTotalPaisa as number,
    grandTotalPaisa: t.grandTotalPaisa as number,
  };
}

/** Validate one op from the wire. The client builds ops through
 *  the constructors below (already valid); the server runs this on
 *  every op it is asked to sync. */
export function parseWaiterOp(raw: unknown): WaiterOpParse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("Each op must be an object");
  }
  const o = raw as Record<string, unknown>;
  if (!isUuid(o.clientRef)) return bad("clientRef must be a UUID");
  const queuedAt = typeof o.queuedAt === "string" ? o.queuedAt : new Date().toISOString();
  const soldAt = typeof o.soldAt === "string" ? new Date(o.soldAt) : null;
  if (!soldAt || Number.isNaN(soldAt.getTime())) return bad("soldAt must be an ISO timestamp");
  if (soldAt.getTime() > Date.now() + 5 * 60_000) return bad("soldAt is in the future");
  const totals = parseTotals(o.soldTotals);
  if ("error" in totals) return totals;
  if (o.kind === "waiter_order") {
    if (!isUuid(o.branchId)) return bad("branchId is required");
    if (!isUuid(o.tableId)) return bad("tableId is required");
    if (typeof o.tableName !== "string" || o.tableName.length === 0) {
      return bad("tableName is required");
    }
    const rounds = parseRounds(o.rounds);
    if ("error" in rounds) return rounds;
    if (o.customerId !== undefined && o.customerId !== null && !isUuid(o.customerId)) {
      return bad("customerId is invalid");
    }
    if (o.reservationId !== undefined && o.reservationId !== null && !isUuid(o.reservationId)) {
      return bad("reservationId is invalid");
    }
    const customerName =
      typeof o.customerName === "string" && o.customerName.trim()
        ? o.customerName.trim().slice(0, 120)
        : null;
    const customerPhone =
      typeof o.customerPhone === "string" && o.customerPhone.trim()
        ? o.customerPhone.trim().slice(0, 40)
        : null;
    return {
      op: {
        kind: "waiter_order",
        clientRef: o.clientRef as string,
        queuedAt,
        soldAt: soldAt.toISOString(),
        branchId: o.branchId as string,
        tableId: o.tableId as string,
        tableName: o.tableName as string,
        rounds,
        customerId: (o.customerId as string | null) ?? null,
        customerName,
        customerPhone,
        reservationId: (o.reservationId as string | null) ?? null,
        soldTotals: totals,
        totalPaisa: totals.grandTotalPaisa,
      },
    };
  }
  if (o.kind === "waiter_round") {
    if (!isUuid(o.orderId)) return bad("orderId is required");
    if (!isIntIn(o.orderNumber, 0, 1_000_000)) return bad("orderNumber is invalid");
    if (!isUuid(o.tableId)) return bad("tableId is required");
    if (typeof o.tableName !== "string" || o.tableName.length === 0) {
      return bad("tableName is required");
    }
    const rounds = parseRounds([o.lines]);
    if ("error" in rounds) return rounds;
    return {
      op: {
        kind: "waiter_round",
        clientRef: o.clientRef as string,
        queuedAt,
        soldAt: soldAt.toISOString(),
        orderId: o.orderId as string,
        orderNumber: o.orderNumber as number,
        tableId: o.tableId as string,
        tableName: o.tableName as string,
        lines: rounds[0],
        soldTotals: totals,
        totalPaisa: totals.grandTotalPaisa,
      },
    };
  }
  return bad("kind is invalid");
}

// ---------------------------------------------------------------------------
// Queue records + storage (mirrors lib/outbox.ts / lib/retail-offline.ts)
// ---------------------------------------------------------------------------

export interface QueuedWaiterOp {
  op: WaiterOfflineOp;
  attempts: number;
  /** Last server/transport error seen for this op (display only). */
  lastError: string | null;
  /** Hard-rejected by the server: kept, visible, out of auto-drains. */
  failed: boolean;
}

export interface WaiterOutboxState {
  ops: QueuedWaiterOp[];
  lastSyncAt: string | null;
}

export interface WaiterOutboxStorage {
  load(): Promise<WaiterOutboxState>;
  save(state: WaiterOutboxState): Promise<void>;
}

export class WaiterMemoryStorage implements WaiterOutboxStorage {
  private state: WaiterOutboxState = { ops: [], lastSyncAt: null };
  async load(): Promise<WaiterOutboxState> {
    return structuredClone(this.state);
  }
  async save(state: WaiterOutboxState): Promise<void> {
    this.state = structuredClone(state);
  }
}

export const WAITER_OUTBOX_KEY = "asantech.waiter.outbox.v1";

/** Browser storage (localStorage). Guarded so importing this module
 *  in Node (tests) never touches a DOM global. */
export class WaiterLocalStorageAdapter implements WaiterOutboxStorage {
  private key: string;
  constructor(key: string = WAITER_OUTBOX_KEY) {
    this.key = key;
  }
  async load(): Promise<WaiterOutboxState> {
    try {
      if (typeof localStorage === "undefined") return { ops: [], lastSyncAt: null };
      const raw = localStorage.getItem(this.key);
      if (!raw) return { ops: [], lastSyncAt: null };
      const parsed = JSON.parse(raw) as WaiterOutboxState;
      if (!parsed || !Array.isArray(parsed.ops)) return { ops: [], lastSyncAt: null };
      return { ops: parsed.ops, lastSyncAt: parsed.lastSyncAt ?? null };
    } catch {
      return { ops: [], lastSyncAt: null };
    }
  }
  async save(state: WaiterOutboxState): Promise<void> {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      // Quota failure: the in-memory queue still holds the ops for
      // this session; the screen surfaces sync state so the waiter
      // is never told a lie about what is stored.
    }
  }
}

export function newWaiterClientRef(): string {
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

export type WaiterSyncTransport = (ops: WaiterOfflineOp[]) => Promise<SyncResultItem[]>;

export interface WaiterSyncSummary {
  attempted: number;
  created: number;
  duplicates: number;
  failed: number;
  /** Transport itself failed (still offline) — nothing was decided. */
  transportError: boolean;
  /** Ops still queued (pending + failed) after this drain. */
  remaining: number;
  /** Server order ids created/duplicated by this drain, per
   *  clientRef — the caller swaps its local orders for the real
   *  ones with these. */
  resolved: { clientRef: string; orderId: string; orderNumber: number }[];
}

export class WaiterOutbox {
  private state: WaiterOutboxState = { ops: [], lastSyncAt: null };
  private loaded = false;
  private draining: Promise<WaiterSyncSummary> | null = null;
  private storage: WaiterOutboxStorage;

  constructor(storage: WaiterOutboxStorage) {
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

  /** Queue a waiter order (first round) or a round on an already-
   *  synced order. The caller supplies everything except the
   *  identity fields (clientRef / queuedAt), minted here. */
  async enqueue(
    op: Omit<WaiterOrderOp, "clientRef" | "queuedAt"> | Omit<WaiterRoundOp, "clientRef" | "queuedAt">,
  ): Promise<QueuedWaiterOp> {
    await this.init();
    const queued: QueuedWaiterOp = {
      op: {
        ...op,
        clientRef: newWaiterClientRef(),
        queuedAt: new Date().toISOString(),
      } as WaiterOfflineOp,
      attempts: 0,
      lastError: null,
      failed: false,
    };
    this.state.ops.push(queued);
    await this.persist();
    return queued;
  }

  /** Test/advanced: queue a fully-formed op (the harness replays
   *  exact clientRefs to prove idempotency). */
  async enqueueRaw(op: WaiterOfflineOp): Promise<QueuedWaiterOp> {
    await this.init();
    const existing = this.state.ops.find((q) => q.op.clientRef === op.clientRef);
    if (existing) return existing;
    const queued: QueuedWaiterOp = { op, attempts: 0, lastError: null, failed: false };
    this.state.ops.push(queued);
    await this.persist();
    return queued;
  }

  /** Append a round to a QUEUED waiter order, in place — the
   *  offline progression of ONE order (the till's amend()): a
   *  round sent while the order is still queued joins its op
   *  under the ORIGINAL clientRef, so the order stays one op and
   *  syncs exactly once, with all its rounds. The caller
   *  recomputes the op's totals over all rounds and passes them.
   *  Returns the amended record, or null when no queued order
   *  carries the ref (already synced away — the caller then
   *  queues a waiter_round op instead). */
  async amendOrder(
    clientRef: string,
    round: WaiterOpLine[],
    soldTotals: WaiterOpTotals,
  ): Promise<QueuedWaiterOp | null> {
    await this.init();
    const q = this.state.ops.find(
      (x) => x.op.clientRef === clientRef && x.op.kind === "waiter_order",
    );
    if (!q || q.op.kind !== "waiter_order") return null;
    q.op = {
      ...q.op,
      rounds: [...q.op.rounds, round],
      soldTotals,
      totalPaisa: soldTotals.grandTotalPaisa,
    };
    await this.persist();
    return q;
  }

  async all(): Promise<QueuedWaiterOp[]> {
    await this.init();
    return [...this.state.ops];
  }

  async pending(): Promise<QueuedWaiterOp[]> {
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
      grandTotalPaisa: pending.reduce((a, q) => a + q.op.totalPaisa, 0),
    };
  }

  async lastSyncAt(): Promise<string | null> {
    await this.init();
    return this.state.lastSyncAt;
  }

  /** Un-fail every hard-rejected op so the next drain retries it
   *  (the human action behind the queue strip's "Retry held"). */
  async retryFailed(): Promise<void> {
    await this.init();
    for (const q of this.state.ops) {
      q.failed = false;
      q.lastError = null;
    }
    await this.persist();
  }

  /** Human action: remove a hard-rejected op from the queue. The
   *  ONLY way a queued order leaves without a server
   *  acknowledgement, and always an explicit waiter choice — the
   *  order is abandoned, never silently dropped (the waiter is
   *  told so in plain words at the tap). */
  async discard(clientRef: string): Promise<void> {
    await this.init();
    this.state.ops = this.state.ops.filter((q) => q.op.clientRef !== clientRef);
    await this.persist();
  }

  /**
   * Drain the queue IN ORDER through the transport (one batch per
   *  call; the server processes ops in array order, so a round op
   *  behind its order op lands after it). Concurrent calls share
   *  one drain. Accepted ops are removed; hard rejections are
   *  marked failed and kept; retryable refusals stay pending with
   *  their reason; a transport failure leaves everything queued
   *  and reports transportError.
   */
  syncNow(transport: WaiterSyncTransport): Promise<WaiterSyncSummary> {
    if (this.draining) return this.draining;
    this.draining = this.drain(transport).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async drain(transport: WaiterSyncTransport): Promise<WaiterSyncSummary> {
    await this.init();
    const batch = this.state.ops.filter((q) => !q.failed);
    const summary: WaiterSyncSummary = {
      attempted: batch.length,
      created: 0,
      duplicates: 0,
      failed: 0,
      transportError: false,
      remaining: this.state.ops.length,
      resolved: [],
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
    const keep: QueuedWaiterOp[] = [];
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
      if (r.status === "created" || r.status === "duplicate") {
        if (r.status === "created") summary.created += 1;
        else summary.duplicates += 1;
        if (r.orderId) {
          summary.resolved.push({
            clientRef: q.op.clientRef,
            orderId: r.orderId,
            orderNumber: r.orderNumber ?? 0,
          });
        }
        continue; // acknowledged by the server — leaves the queue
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

// ---------------------------------------------------------------------------
// Snapshot — everything the waiter screen needs to render, versioned
// in localStorage (the till's snapshot pattern, waiter-shaped).
// Refreshed on every successful online boot; read when the network
// fails, so the screen renders the last load instead of an empty
// "No tables yet" over data the device already holds.
// ---------------------------------------------------------------------------

export const WAITER_SNAPSHOT_KEY = "asantech.waiter.snapshot.v1";

/** One row of the waiter's own history (GET /api/waiter/orders) —
 *  the shape WaiterApp renders, cached per branch. */
export interface WaiterSnapshotHistoryRow {
  id: string;
  order_number: number;
  table_id: string | null;
  table_name: string | null;
  status: string;
  grand_total_paisa: number;
  bill_requested: boolean;
  paid_at: string | null;
  created_at: string;
  kitchen: { state: string; acknowledged: boolean };
}

export interface WaiterSnapshot {
  savedAt: string;
  branches: BranchRow[];
  categories: CategoryRow[];
  items: ItemRow[];
  addonGroups: AddonGroupRow[];
  charges: ServiceChargeRow[];
  taxProfiles: TaxProfileRow[];
  settings: TenantSettingsRow | null;
  floorsByBranch: Record<string, WaiterFloor[]>;
  historyByBranch: Record<string, WaiterSnapshotHistoryRow[]>;
  /** The signed-in waiter's name + id, for the local slip's
   *  waiter line and the queued order's attribution when /api/me
   *  cannot be reached (the boot identity is the same source the
   *  shell renders from). */
  myName: string | null;
  myUserId: string | null;
}

export function readWaiterSnapshot(): WaiterSnapshot | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(WAITER_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WaiterSnapshot;
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeWaiterSnapshot(s: WaiterSnapshot): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(WAITER_SNAPSHOT_KEY, JSON.stringify(s));
  } catch {
    /* quota — the in-memory screen still works for this shift */
  }
}

/** Merge a partial snapshot over the stored one (the per-branch
 *  floors/history maps merge by branch, everything else replaces)
 *  — the shape WaiterApp's loaders write: a live load refreshes
 *  only its own branch's rows, never wipes the other branches'. */
export function patchWaiterSnapshot(
  patch: Partial<Omit<WaiterSnapshot, "floorsByBranch" | "historyByBranch">> & {
    floorsByBranch?: Record<string, WaiterFloor[]>;
    historyByBranch?: Record<string, WaiterSnapshotHistoryRow[]>;
  },
): void {
  const cur = readWaiterSnapshot();
  const base: WaiterSnapshot = cur ?? {
    savedAt: "",
    branches: [],
    categories: [],
    items: [],
    addonGroups: [],
    charges: [],
    taxProfiles: [],
    settings: null,
    floorsByBranch: {},
    historyByBranch: {},
    myName: null,
    myUserId: null,
  };
  writeWaiterSnapshot({
    ...base,
    ...patch,
    savedAt: new Date().toISOString(),
    floorsByBranch: { ...base.floorsByBranch, ...(patch.floorsByBranch ?? {}) },
    historyByBranch: { ...base.historyByBranch, ...(patch.historyByBranch ?? {}) },
  });
}

/** Whether the snapshot holds cached FLOORS for this branch —
 *  the only thing that makes a failed tables load a "cached"
 *  load. Branches/menu alone do NOT count: the boot patch writes
 *  branches + menu before loadTables runs, so on a first-ever
 *  visit a tables failure would otherwise be misclassified as
 *  cached (the Retry button's F1 bug, Oct 25 2026) — the waiter
 *  would see a stale notice over an empty grid and no way back. */
export function hasCachedFloorsForBranch(
  snap: WaiterSnapshot | null | undefined,
  branchId: string,
): boolean {
  const floors = snap?.floorsByBranch?.[branchId];
  return !!floors && floors.length > 0;
}

// ---------------------------------------------------------------------------
// Local slip — the kitchen-slip document for a queued round, built on
// the device from the round's own snapshots (the till's
// localSlipDocFromOp, waiter-shaped). One ticket, the whole round;
// priced from the snapshots via the billing engine; marked
// OFFLINE · QUEUED in place of an order number (the server assigns
// the real number at sync). `bill` is the round's own bill — the
// caller computes it over the round's lines (the same pendingBill
// the panel already shows), so the slip and the panel can never
// disagree on a price.
// ---------------------------------------------------------------------------

export function localWaiterSlipDoc(
  roundLines: WaiterOpLine[],
  bill: BillResult,
  opts: {
    clientRef: string;
    round: number;
    tableName: string | null;
    waiterName: string | null;
    soldAt: string;
    banner: KotSlipBanner | null;
  },
): KotSlipDoc {
  const grouped = roundLines.some((l) => l.kitchenSection !== undefined);
  return {
    orderId: `local:${opts.clientRef}`,
    orderNumber: 0,
    orderLabel: OFFLINE_ORDER_LABEL,
    orderType: "dine_in",
    tableName: opts.tableName,
    deliveryAddress: null,
    waiterName: opts.waiterName,
    banner: opts.banner,
    reprint: false,
    tickets: [
      {
        stationName: "Kitchen",
        round: opts.round,
        firedAt: opts.soldAt,
        groupByKitchenSection: grouped || undefined,
        items: roundLines.map((l, i) => ({
          qty: l.qty,
          name: l.name,
          variant: l.variantName,
          addons: l.addons.map((a) => ({ name: a.name, qty: a.qty })),
          kitchenSection: l.kitchenSection,
          unitPricePaisa:
            bill.lines[i]?.unitPricePaisa ??
            l.basePricePaisa + l.variantDeltaPaisa,
        })),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Local order — the synthetic OrderRow a queued order renders as in
// the panel, the floor grid and history, until the sync swaps it for
// the real server order (the drain's `resolved` list). The id is
// `local:<clientRef>`; every consumer that would fetch it must
// branch on that prefix instead (WaiterApp does). order_number 0
// renders as OFFLINE · QUEUED, never as "#0".
// ---------------------------------------------------------------------------

export function localOrderRowFromOp(
  op: WaiterOrderOp,
  opts: {
    waiterName: string | null;
    customer: { id: string; name: string; phone: string } | null;
    bill: BillResult;
  },
): OrderRow {
  const flat = op.rounds.flat();
  return {
    id: `local:${op.clientRef}`,
    branch_id: op.branchId,
    till_session_id: "",
    order_number: 0,
    trading_day: op.soldAt.slice(0, 10),
    type: "dine_in",
    table_id: op.tableId,
    table_name: op.tableName,
    status: "open",
    subtotal_paisa: op.soldTotals.subtotalPaisa,
    discount_total_paisa: op.soldTotals.discountTotalPaisa,
    service_total_paisa: op.soldTotals.serviceTotalPaisa,
    tax_total_paisa: op.soldTotals.taxTotalPaisa,
    grand_total_paisa: op.soldTotals.grandTotalPaisa,
    service_breakdown: [],
    tax_breakdown: [],
    discount_rule_id: null,
    discount_reason_id: null,
    discount_name: null,
    discount_approved_by: null,
    created_by: "",
    paid_at: null,
    created_at: op.soldAt,
    created_by_name: opts.waiterName,
    waiter_name: opts.waiterName,
    customer_id: op.customerId,
    customer: opts.customer
      ? { id: opts.customer.id, name: opts.customer.name, phone: opts.customer.phone }
      : null,
    bill_requested: false,
    tickets: [],
    kitchen: { state: "in_kitchen", acknowledged: false },
    items: flat.map((l, i) => {
      // kot_round per line: the round the line was sent in.
      let round = 1;
      let seen = 0;
      for (let r = 0; r < op.rounds.length; r++) {
        seen += op.rounds[r].length;
        if (i < seen) {
          round = r + 1;
          break;
        }
      }
      const billLine = opts.bill.lines[i];
      return {
        id: `local:${op.clientRef}:${round}:${i}`,
        name_snapshot: l.name,
        variant_name_snapshot: l.variantName,
        qty: l.qty,
        line_total_paisa:
          billLine?.netPaisa ??
          (l.basePricePaisa + l.variantDeltaPaisa) * l.qty,
        kot_round: round,
        is_voided: false,
      } as OrderItemRow;
    }),
    payments: [],
    voids: [],
  };
}

// ---------------------------------------------------------------------------
// Customer cache — the waiter's own small cache of customers he has
// seen (search results, selections, quick-creates) so the picker
// keeps working OFFLINE. Same shape + cap as the till's cache
// (asantech.till.customers.v1); a different key, because this device
// is the waiter's, not the till PC's. Convenience only: the server
// stays the truth and every attach is re-validated at sync.
// ---------------------------------------------------------------------------

export const WAITER_CUSTOMER_CACHE_KEY = "asantech.waiter.customers.v1";
const WAITER_CUSTOMER_CACHE_MAX = 300;

export interface WaiterCachedCustomer {
  id: string;
  name: string;
  phone: string;
}

export function readWaiterCustomerCache(): WaiterCachedCustomer[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(WAITER_CUSTOMER_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as WaiterCachedCustomer[]) : [];
    return Array.isArray(parsed)
      ? parsed.filter((c) => c && c.id && c.name)
      : [];
  } catch {
    return [];
  }
}

export function cacheWaiterCustomers(rows: WaiterCachedCustomer[]): void {
  if (rows.length === 0) return;
  try {
    if (typeof localStorage === "undefined") return;
    const freshIds = new Set(rows.map((r) => r.id));
    const rest = readWaiterCustomerCache().filter((c) => !freshIds.has(c.id));
    localStorage.setItem(
      WAITER_CUSTOMER_CACHE_KEY,
      JSON.stringify([...rows, ...rest].slice(0, WAITER_CUSTOMER_CACHE_MAX)),
    );
  } catch {
    /* quota — the online picker still works */
  }
}

export function searchWaiterCustomerCache(q: string): WaiterCachedCustomer[] {
  const needle = q.trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  return readWaiterCustomerCache().filter((c) => {
    if (needle && c.name.toLowerCase().includes(needle)) return true;
    if (digits && c.phone.replace(/\D/g, "").includes(digits)) return true;
    return false;
  });
}

// ---------------------------------------------------------------------------
// Display helpers — the floor grid + history merge the queued ops
// with the server's rows, so a queued order is visible everywhere a
// server order is (never silently absent while it waits to sync).
// ---------------------------------------------------------------------------

/** A queued order as a table-card row: order_number 0 renders as
 *  OFFLINE · QUEUED (the card reads the `queued` flag, never the
 *  number). */
export function queuedTableOrder(op: WaiterOrderOp): WaiterTableOrder & { queued: true } {
  return {
    id: `local:${op.clientRef}`,
    order_number: 0,
    grand_total_paisa: op.totalPaisa,
    bill_requested: false,
    status: "open",
    line_count: op.rounds.flat().length,
    created_at: op.soldAt,
    queued: true,
  };
}
