// Server-shared receipt holding (Candela final, 179) — the shared
// half of the C5 device-local hold (173).
//
// C5 kept the hold device-local deliberately (offline-safe) and
// recorded server-shared holding as owed. This module is the owed
// part: the API stores the FULL HeldBill payload as JSON in
// retail_held_receipts, the cap is enforced SERVER-side
// (advisory-locked count-then-insert — the client is never
// trusted on the cap), and the counter merges server holds with
// its pending local holds in one strip.
//
// The server never interprets the bill: it stores it and hands it
// back verbatim. The counter's existing resumeHeld reprice logic
// still runs on resume, exactly as for a local hold.
//
// The pure helpers at the bottom (merge / cap math) are shared by
// the counter and the tests: a hold made on device A must be
// retrievable on device B (same tenant), and a local hold that is
// still waiting to sync must never be hidden by the server list.
import type { PoolClient } from "pg";

/** Held-bill cap per tenant (owner Nov 30: 5 — was Candela's 2). */
export const HELD_RECEIPT_CAP = 5;

/** One row of retail_held_receipts, bill already parsed. */
export interface ServerHeldReceipt {
  id: string;
  bill: Record<string, unknown>;
  heldBy: string | null;
  deviceKey: string | null;
  createdAt: string;
}

export interface CreateHeldReceiptInput {
  tenantId: string;
  branchId: string | null;
  heldBy: string | null;
  deviceKey: string | null;
  bill: Record<string, unknown>;
}

export type CreateHeldReceiptOutcome =
  | { hold: ServerHeldReceipt; existing?: boolean }
  | { error: string; status: number };

// ---------------------------------------------------------------------------
// Bill validation — the server accepts only a well-formed HeldBill.
// The shape mirrors CounterApp's HeldBill (lines + discount +
// customer + tender + salesperson + bank + note + adjustment +
// type + copies + stickers). Unknown fields are dropped; every C5
// field is normalised with the same defaults readHeld uses, so a
// round-trip returns the bill the counter held, field for field.
// ---------------------------------------------------------------------------

const TENDERS = [
  "cash",
  "card",
  "jazzcash",
  "easypaisa",
  "bank_transfer",
  "cod",
  "udhaar",
] as const;
// (Nov 30: Auto removed from the counter toggle.) New held bills
// carry only "retail" / "wholesale"; legacy payloads may still
// carry "auto" (or the older "distributor") — those resolve at
// this boundary the way Auto used to: wholesale when the bill's
// customer is a wholesale/distributor type, else retail. A
// missing or invalid value resolves the same way.
const RATE_MODES = ["retail", "wholesale"] as const;
const PAYMENT_STATUSES = ["paid", "unpaid", "partial"] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function optString(v: unknown, max = 2000): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") return undefined;
  return v.slice(0, max);
}

function optInt(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isInteger(v)) return undefined;
  if (v < min || v > max) return undefined;
  return v;
}

/**
 * Validate + normalise a HeldBill payload. Returns { error } on any
 * structural problem (empty lines, a line without a product, a bad
 * quantity or price); otherwise the normalised bill, ready to store
 * as the row's jsonb and to hand back verbatim on GET.
 */
export function parseHeldBill(
  body: unknown,
): { bill: Record<string, unknown> } | { error: string } {
  if (!isRecord(body)) return { error: "bill must be an object" };
  if (typeof body.id !== "string" || body.id.length === 0) {
    return { error: "bill id is required" };
  }
  if (
    !Array.isArray(body.lines) ||
    body.lines.length === 0 ||
    body.lines.length > 200
  ) {
    return { error: "A held bill needs at least one line" };
  }
  const lines: Record<string, unknown>[] = [];
  for (const raw of body.lines) {
    if (!isRecord(raw)) return { error: "Each held line must be an object" };
    if (typeof raw.productId !== "string" || raw.productId.length === 0) {
      return { error: "Each held line needs a product" };
    }
    // A negative quantity is a typed return line riding the bill;
    // it must survive the server round-trip like any other line.
    if (
      typeof raw.qty !== "number" ||
      !Number.isFinite(raw.qty) ||
      raw.qty === 0 ||
      Math.abs(raw.qty) > 1_000_000 ||
      Math.abs(Math.abs(raw.qty) * 1000 - Math.round(Math.abs(raw.qty) * 1000)) >
        1e-6
    ) {
      return { error: "Each held line needs a quantity other than 0" };
    }
    if (
      typeof raw.unitPricePaisa !== "number" ||
      !Number.isInteger(raw.unitPricePaisa) ||
      raw.unitPricePaisa < 0
    ) {
      return { error: "Each held line needs a price in paisa" };
    }
    const discountPercent =
      typeof raw.discountPercent === "number" &&
      raw.discountPercent >= 0 &&
      raw.discountPercent <= 100
        ? raw.discountPercent
        : 0;
    const priceOverridePaisa =
      typeof raw.priceOverridePaisa === "number" &&
      Number.isInteger(raw.priceOverridePaisa) &&
      raw.priceOverridePaisa >= 0
        ? raw.priceOverridePaisa
        : null;
    lines.push({
      ...raw,
      discountPercent,
      priceOverridePaisa,
    });
  }
  const bill: Record<string, unknown> = {
    id: body.id,
    savedAt:
      typeof body.savedAt === "string" ? body.savedAt : new Date().toISOString(),
    lines,
    discountInput:
      typeof body.discountInput === "string" ? body.discountInput : "",
    discountMode: body.discountMode === "percent" ? "percent" : "rupees",
    counterNo:
      typeof body.counterNo === "number" &&
      Number.isInteger(body.counterNo) &&
      body.counterNo >= 1
        ? body.counterNo
        : 1,
    customer: isRecord(body.customer) ? body.customer : null,
    rateMode:
      typeof body.rateMode === "string" &&
      (RATE_MODES as readonly string[]).includes(body.rateMode)
        ? body.rateMode
        : isRecord(body.customer) &&
            (body.customer.customer_type === "wholesale" ||
              body.customer.customer_type === "distributor")
          ? "wholesale"
          : "retail",
    tender:
      typeof body.tender === "string" &&
      (TENDERS as readonly string[]).includes(body.tender)
        ? body.tender
        : "cash",
    paymentStatus:
      typeof body.paymentStatus === "string" &&
      (PAYMENT_STATUSES as readonly string[]).includes(body.paymentStatus)
        ? body.paymentStatus
        : "paid",
    givenRupees: typeof body.givenRupees === "string" ? body.givenRupees : "",
    // The walk-in label and the two per-bill ticks are part of the
    // bill: dropping them on the server round-trip resumed the
    // bill with percentage discounts and credit choices the
    // cashier had switched off.
    ...(typeof body.walkInName === "string"
      ? { walkInName: body.walkInName.slice(0, 200) }
      : {}),
    ...(typeof body.customerDiscountAllowed === "boolean"
      ? { customerDiscountAllowed: body.customerDiscountAllowed }
      : {}),
    ...(typeof body.creditAllowed === "boolean"
      ? { creditAllowed: body.creditAllowed }
      : {}),
  };
  const salespersonId = optString(body.salespersonId, 64);
  if (salespersonId !== undefined) bill.salespersonId = salespersonId;
  const salesperson = optString(body.salesperson, 200);
  if (salesperson !== undefined) bill.salesperson = salesperson;
  const paymentBankId = optString(body.paymentBankId, 64);
  if (paymentBankId !== undefined) bill.paymentBankId = paymentBankId;
  const additionalNote = optString(body.additionalNote, 2000);
  if (additionalNote !== undefined) bill.additionalNote = additionalNote;
  const receiptAdjustmentInput = optString(body.receiptAdjustmentInput, 64);
  if (receiptAdjustmentInput !== undefined) {
    bill.receiptAdjustmentInput = receiptAdjustmentInput;
  }
  const receiptAdjustmentNote = optString(body.receiptAdjustmentNote, 2000);
  if (receiptAdjustmentNote !== undefined) {
    bill.receiptAdjustmentNote = receiptAdjustmentNote;
  }
  // (190, Candela completion T7) The applied coupon rides the
  // hold — the server re-evaluates it at sale time, so the code
  // is all that needs to survive the round-trip.
  const couponCode = optString(body.couponCode, 40);
  if (couponCode !== undefined) bill.couponCode = couponCode;
  bill.receiptType = body.receiptType === "duplicate" ? "duplicate" : "primary";
  const receiptCopies = optInt(body.receiptCopies, 1, 5);
  if (receiptCopies !== undefined) bill.receiptCopies = receiptCopies;
  if (typeof body.printStickers === "boolean") {
    bill.printStickers = body.printStickers;
  }
  // (189, Candela completion T6) Mixed bill: the return lines
  // riding the held bill + the original sale's figures the
  // counter estimates the refund from. Kept together — lines
  // without their context (or the reverse) are dropped, so a
  // resumed bill never shows return lines it cannot price.
  const returnLines = parseHeldReturnLines(body.returnLines);
  const returnContext = parseHeldReturnContext(body.returnSaleContext);
  const returnSaleId = optString(body.returnSaleId, 64);
  if (returnLines && returnContext && returnSaleId) {
    bill.returnLines = returnLines;
    bill.returnSaleContext = returnContext;
    bill.returnSaleId = returnSaleId;
    const returnReason = optString(body.returnReason, 500);
    if (returnReason !== undefined) bill.returnReason = returnReason;
    const returnBillRef = optString(body.returnBillRef, 32);
    if (returnBillRef !== undefined) bill.returnBillRef = returnBillRef;
    const returnCustomerId = optString(body.returnCustomerId, 64);
    if (returnCustomerId !== undefined) {
      bill.returnCustomerId = returnCustomerId;
    }
  }
  return { bill };
}

/** A finite number in a sane range, else undefined (held-bill
 *  return fields — the server re-derives every figure at sale
 *  time, so these are display estimates only). */
function optNum(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  if (v < min || v > max) return undefined;
  return v;
}

/** The mixed bill's return lines (189): each names an original
 *  bill's line with the qty being returned. Any structural
 *  problem drops the whole group (never a partial return). */
function parseHeldReturnLines(
  v: unknown,
): Record<string, unknown>[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > 100) return undefined;
  const out: Record<string, unknown>[] = [];
  for (const raw of v) {
    if (!isRecord(raw)) return undefined;
    const saleItemId = optString(raw.saleItemId, 64);
    const name = optString(raw.name, 300);
    const unitPricePaisa = optInt(raw.unitPricePaisa, 0, 100_000_000_000);
    const qty = optNum(raw.qty, 0.001, 1_000_000);
    const remainingQty = optNum(raw.remainingQty, 0, 1_000_000);
    if (
      !saleItemId ||
      !name ||
      unitPricePaisa === undefined ||
      qty === undefined ||
      remainingQty === undefined
    ) {
      return undefined;
    }
    out.push({
      key: optString(raw.key, 64) ?? saleItemId,
      saleItemId,
      name,
      unitName: optString(raw.unitName, 100) ?? null,
      unitPricePaisa,
      qty,
      remainingQty,
    });
  }
  return out;
}

/** The original sale's figures the counter runs the refund-share
 *  maths on (189) — header discount/tax + every stored line.
 *  Display estimates only; the sale transaction re-derives the
 *  exact refund from the database. */
function parseHeldReturnContext(
  v: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(v)) return undefined;
  const headerDiscountPaisa = optInt(v.headerDiscountPaisa, 0, 100_000_000_000);
  const headerTaxPaisa = optInt(v.headerTaxPaisa, 0, 100_000_000_000);
  if (headerDiscountPaisa === undefined || headerTaxPaisa === undefined) {
    return undefined;
  }
  if (!Array.isArray(v.lines) || v.lines.length === 0 || v.lines.length > 200) {
    return undefined;
  }
  const lines: Record<string, unknown>[] = [];
  for (const raw of v.lines) {
    if (!isRecord(raw)) return undefined;
    const id = optString(raw.id, 64);
    const qty = optNum(raw.qty, 0, 1_000_000);
    const lineTotalPaisa = optInt(raw.lineTotalPaisa, 0, 100_000_000_000);
    const lineDiscountPaisa = optInt(raw.lineDiscountPaisa, 0, 100_000_000_000);
    const taxPaisa = optInt(raw.taxPaisa, 0, 100_000_000_000);
    const alreadyReturnedQty = optNum(raw.alreadyReturnedQty, 0, 1_000_000);
    const schemeDiscountPaisa = optInt(
      raw.schemeDiscountPaisa,
      0,
      100_000_000_000,
    );
    if (
      !id ||
      qty === undefined ||
      lineTotalPaisa === undefined ||
      lineDiscountPaisa === undefined ||
      taxPaisa === undefined ||
      alreadyReturnedQty === undefined
    ) {
      return undefined;
    }
    lines.push({
      id,
      qty,
      lineTotalPaisa,
      lineDiscountPaisa,
      ...(schemeDiscountPaisa !== undefined ? { schemeDiscountPaisa } : {}),
      taxPaisa,
      alreadyReturnedQty,
      ...(typeof raw.discountable === "boolean"
        ? { discountable: raw.discountable }
        : {}),
    });
  }
  const loyaltyRedeemPaisa = optInt(v.loyaltyRedeemPaisa, 0, 100_000_000_000);
  const receiptAdjustmentPaisa =
    typeof v.receiptAdjustmentPaisa === "number" &&
    Number.isInteger(v.receiptAdjustmentPaisa) &&
    Math.abs(v.receiptAdjustmentPaisa) <= 100_000_000_000
      ? v.receiptAdjustmentPaisa
      : undefined;
  return {
    headerDiscountPaisa,
    headerTaxPaisa,
    taxInclusive: v.taxInclusive === true,
    ...(loyaltyRedeemPaisa !== undefined ? { loyaltyRedeemPaisa } : {}),
    ...(receiptAdjustmentPaisa !== undefined
      ? { receiptAdjustmentPaisa }
      : {}),
    lines,
  };
}

function rowToHold(r: {
  id: string;
  bill: Record<string, unknown>;
  held_by: string | null;
  device_key: string | null;
  created_at: string | Date;
}): ServerHeldReceipt {
  return {
    id: r.id,
    bill: r.bill,
    heldBy: r.held_by ?? null,
    deviceKey: r.device_key ?? null,
    createdAt:
      r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  };
}

export async function countHeldReceipts(
  client: PoolClient,
  tenantId: string,
): Promise<number> {
  const res = await client.query(
    "SELECT count(*)::int AS n FROM retail_held_receipts WHERE tenant_id = $1",
    [tenantId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

/** Owner Dec 19, 2026: "koi bhi bill pending mein para ho to
 *  shift close na ho sake" — ANY held bill still pending blocks
 *  Shift Close. The cashier clears the held bills first
 *  (Alt+T, resume or discard), then the shift can close. */
export function heldBillsShiftCloseMessage(count: number): string {
  return count === 1
    ? "1 held bill is still pending. Clear it first (Alt+T — resume or discard), then close the shift."
    : `${count} held bills are still pending. Clear them first (Alt+T — resume or discard), then close the shift.`;
}

export class HeldBillsPendingError extends Error {
  readonly status = 409;
  readonly heldBillsPending: number;
  readonly payload: { error: string; held_bills_pending: number };
  constructor(count: number) {
    super(heldBillsShiftCloseMessage(count));
    this.name = "HeldBillsPendingError";
    this.heldBillsPending = count;
    this.payload = {
      error: heldBillsShiftCloseMessage(count),
      held_bills_pending: count,
    };
  }
}

/**
 * (252, owner Dec 19, 2026) The held-bill close block is the
 * owner's setting: "setting mn option ho hold bill k bgr b
 * shift/day close krny ka ta k owner udr sy is feature ko on
 * off kr sky". Default ON — a missing settings row or a NULL
 * (pre-migration) value reads ON, never opt-in. Only an
 * explicit owner OFF lets a close succeed with held bills
 * still pending; the bills stay safe for the next session.
 */
export async function blockCloseWithHeldBillsEnabled(
  client: PoolClient,
  tenantId: string,
): Promise<boolean> {
  const res = await client.query(
    `SELECT retail_block_close_with_held_bills
       FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  const value = res.rows[0]?.retail_block_close_with_held_bills;
  return value === undefined || value === null ? true : value === true;
}

/**
 * Shift Close guard (owner Dec 19, 2026). Takes the same
 * tenant advisory lock hold creation takes, inside the caller's
 * transaction, so a hold cannot slip in between the count and
 * the close commit. Throws HeldBillsPendingError (409) while
 * any held bill is pending and the owner setting (252) is ON;
 * held bills are never auto-deleted. Setting OFF: the close
 * succeeds and the held bills remain pending, untouched.
 */
export async function assertNoHeldBillsForShiftClose(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    [`retail-held-receipts:${tenantId}`],
  );
  if (!(await blockCloseWithHeldBillsEnabled(client, tenantId))) return;
  const pending = await countHeldReceipts(client, tenantId);
  if (pending > 0) throw new HeldBillsPendingError(pending);
}

/** The row already holding this bill id, if any — the (181) dedup lookup. */
async function findHeldReceiptByBill(
  client: PoolClient,
  tenantId: string,
  billId: string,
): Promise<ServerHeldReceipt | null> {
  const res = await client.query(
    `SELECT id, bill, held_by, device_key, created_at
       FROM retail_held_receipts
      WHERE tenant_id = $1 AND bill_id = $2`,
    [tenantId, billId],
  );
  return res.rows.length > 0 ? rowToHold(res.rows[0]) : null;
}

/**
 * Create a server hold. The cap is enforced HERE (count first,
 * 409 when the tenant already holds 2) — never trust the client's
 * strip count: two counters holding at once must not both slip
 * past the cap.
 *
 * (181, Candela combined) Dedup by bill id, BEFORE the cap check:
 * a hold POST whose response was lost mid-flight leaves the bill
 * open on the counter while the server row already exists, and the
 * retry (syncHolds pushing the pending local hold, same bill id)
 * must return that row — not insert a second one, and not 409
 * when the server is already full, because the row it is retrying
 * is the one filling the slot. The INSERT carries ON CONFLICT DO
 * NOTHING as the race guard for two counters holding the same bill
 * in the same instant; a 0-row insert re-reads and returns the row
 * the other side made.
 */
export async function createHeldReceipt(
  client: PoolClient,
  input: CreateHeldReceiptInput,
): Promise<CreateHeldReceiptOutcome> {
  const billId =
    typeof input.bill.id === "string" ? (input.bill.id as string) : "";
  // Serialize this tenant's hold creation inside the caller's
  // transaction. Without it, two counters can both count four
  // holds and both insert, leaving six despite the cap of five.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    [`retail-held-receipts:${input.tenantId}`],
  );
  if (billId) {
    const dup = await findHeldReceiptByBill(client, input.tenantId, billId);
    if (dup) return { hold: dup, existing: true };
  }
  const existing = await countHeldReceipts(client, input.tenantId);
  if (existing >= HELD_RECEIPT_CAP) {
    return {
      error:
        "Only 5 bills can be held at a time — resume or discard one first.",
      status: 409,
    };
  }
  const insert = async () =>
    client.query(
      `INSERT INTO retail_held_receipts (tenant_id, branch_id, held_by, device_key, bill)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (tenant_id, bill_id) DO NOTHING
       RETURNING id, bill, held_by, device_key, created_at`,
      [
        input.tenantId,
        input.branchId,
        input.heldBy,
        input.deviceKey,
        JSON.stringify(input.bill),
      ],
    );
  const res = await insert();
  if (res.rows.length > 0) return { hold: rowToHold(res.rows[0]) };
  // Lost the race to a concurrent hold of the same bill — return
  // the row it made instead of erroring.
  if (billId) {
    const raced = await findHeldReceiptByBill(client, input.tenantId, billId);
    if (raced) return { hold: raced, existing: true };
  }
  // The row vanished between the conflict and the re-lookup (another
  // counter resumed it in the same instant) — one retry, then give
  // up plainly rather than looping.
  const retry = await insert();
  if (retry.rows.length > 0) return { hold: rowToHold(retry.rows[0]) };
  return {
    error: "Could not hold this bill — try again.",
    status: 409,
  };
}

/** This tenant's holds, newest first — what every counter's strip shows. */
export async function listHeldReceipts(
  client: PoolClient,
  tenantId: string,
): Promise<ServerHeldReceipt[]> {
  const res = await client.query(
    `SELECT id, bill, held_by, device_key, created_at
       FROM retail_held_receipts
      WHERE tenant_id = $1
      ORDER BY created_at DESC`,
    [tenantId],
  );
  return res.rows.map(rowToHold);
}

/**
 * Discard a hold. Tenant-scoped: another tenant's id deletes
 * nothing, so the caller gets a 404 and learns nothing about it.
 * The DELETE itself is the atomic claim (181): RETURNING reports
 * whether a row existed, so a resume that deletes 0 rows knows the
 * hold is already gone on another counter and must never restore
 * the bill. Returns true when a row was deleted.
 */
export async function deleteHeldReceipt(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<boolean> {
  const res = await client.query(
    "DELETE FROM retail_held_receipts WHERE tenant_id = $1 AND id = $2 RETURNING id",
    [tenantId, id],
  );
  return (res.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Client merge (pure — shared by CounterApp and the tests).
//
// The strip shows ONE list: server holds first (newest first, as
// the API returns them), then local holds still waiting to sync.
// A local hold whose push already landed is dropped from the local
// side (its bill id matches a server row's embedded bill id), so a
// reload between the POST and the local write never shows it twice.
// The total — server + pending local — is what the cap counts.
// ---------------------------------------------------------------------------

export interface HeldEntry<T extends { id: string }> {
  /** The bill itself (a HeldBill on the client). */
  bill: T;
  /** Server row id when this entry came from the server, else null. */
  serverId: string | null;
  /** True when this entry lives only on this device so far. */
  pendingSync: boolean;
}

export function mergeHeldEntries<T extends { id: string }>(
  server: ServerHeldReceipt[],
  local: T[],
  // (179) Holds the strip already knows are on the server but that
  // the GET snapshot predates — a hold made on this counter while
  // this sync was in flight. Without them the merge drops a
  // just-made hold back to [0/2]: the GET list does not contain it
  // yet, and the strip's own copy carries a serverId so it is not
  // a pending local either. Known-server entries are newest first.
  knownServer: ServerHeldReceipt[] = [],
): HeldEntry<T>[] {
  const known = knownServer.filter(
    (k) =>
      !server.some(
        (s) => (s.bill as { id?: unknown }).id === (k.bill as { id?: unknown }).id,
      ),
  );
  const allServer = [...known, ...server];
  const merged: HeldEntry<T>[] = allServer.map((s) => ({
    bill: s.bill as T,
    serverId: s.id,
    pendingSync: false,
  }));
  const serverBillIds = new Set(allServer.map((s) => {
    const b = s.bill as { id?: unknown };
    return typeof b.id === "string" ? b.id : "";
  }));
  for (const bill of local) {
    // Already on the server (push landed, local write not yet
    // cleared) — the server entry above already shows it.
    if (serverBillIds.has(bill.id)) continue;
    merged.push({ bill, serverId: null, pendingSync: true });
  }
  return merged;
}

/** True while the strip has a free slot (server + pending-local under the cap). */
export function canHoldMore(totalHeld: number): boolean {
  return totalHeld < HELD_RECEIPT_CAP;
}

// ---------------------------------------------------------------------------
// Synchronously-tracked server holds.
//
// e2d261de passed the strip's own server holds (heldRef) into the
// merge as known-server — but heldRef only updates when React
// renders, so a merge running between a hold's POST and the next
// render still read a stale ref and dropped the just-made hold back
// to [0/2] (drive runs 2-3: server row exists, strip stays [0/2];
// a warm re-probe then shows the hold at once). The counter
// therefore tracks the server holds IT created in a ref updated
// synchronously in the same block as setHeld — never via render.
// A resumed/discarded hold is removed from the same ref at once,
// so no merge can resurrect it either (heldRef lags the same way).
//
// The timestamp bounds the trick: an entry only forces its way
// into the strip when the GET snapshot predates it (created after
// the GET was sent). An entry created BEFORE the GET was sent and
// still absent was deleted on another counter — it is pruned, never
// resurrected, so a hold another counter already resumed can never
// come back here and be sold twice.
// ---------------------------------------------------------------------------

export interface KnownServerHold {
  receipt: ServerHeldReceipt;
  /** Date.now() when this counter's hold POST returned 201. */
  createdAtMs: number;
}

export function splitKnownServerHolds(
  known: KnownServerHold[],
  server: ServerHeldReceipt[],
  getSentAtMs: number,
): { kept: KnownServerHold[]; force: ServerHeldReceipt[] } {
  const serverBillIds = new Set(
    server.map((s) => (s.bill as { id?: unknown }).id),
  );
  const kept: KnownServerHold[] = [];
  const force: ServerHeldReceipt[] = [];
  for (const k of known) {
    const billId = (k.receipt.bill as { id?: unknown }).id;
    if (serverBillIds.has(billId)) {
      // On the server already — the GET list carries it; keep
      // tracking it, but the merge does not need it forced in.
      kept.push(k);
      continue;
    }
    if (k.createdAtMs > getSentAtMs) {
      // Created after this GET was sent: the snapshot predates the
      // hold, so force it into the strip.
      kept.push(k);
      force.push(k.receipt);
      continue;
    }
    // Created before this GET was sent and still absent: another
    // counter resumed or discarded it — prune, never resurrect.
  }
  return { kept, force };
}
