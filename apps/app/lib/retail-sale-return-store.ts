// DB access for returning lines of a retail sale (Candela C5) —
// kept OUT of lib/retail-sale-store.ts so the sale-creation path
// stays untouched. Runs inside the caller's withTenant transaction,
// so RLS confines every read and write to the caller's tenant.
//
// A return is a partial inverse of the create path:
//   * only a 'completed' sale can be returned (a return of a void
//     is a 400, a missing sale a 404 — both plain outcome values,
//     like the void path, so the caller's transaction writes
//     nothing);
//   * the header row is locked FOR UPDATE first, so two returns of
//     the same sale cannot both restore the same stock;
//   * the reason is required (Candela's return-reason rule) and is
//     recorded on the return header;
//   * the refund per line is computed by lib/retail-sale-returns.ts
//     from the STORED line figures (never re-derived from prices or
//     rates), so a full return of every line reconciles exactly to
//     the bill total;
//   * stock goes back to the ORIGINAL batches, in FEFO order, capped
//     per batch by (original qty - already returned from that
//     batch). retail_sale_batches itself is NEVER mutated (the
//     stock-truth movement log reads it); retail_sale_return_batches
//     records exactly which batches the returned stock came from,
//     so a later void restores only the remainder;
//   * credit: a credit or partial sale's outstanding remainder is
//     reversed first (kind='adjustment', negative, linked to the
//     sale — the same shape the void uses); whatever is left of the
//     return total is cash handed back. A cash/card sale refunds
//     cash in full. The customer's aggregate outstanding stays
//     exact even when they paid part of the debt in the meantime
//     (payments are separate ledger rows; the reversal is capped at
//     the sale's remaining debt, never below zero);
//   * the sale header is NEVER rewritten — only the denormalized
//     returned_* totals accumulate, so day-close / consolidated
//     reports net returns without joining the return tables.
import type { PoolClient } from "pg";
import { nestedDisplayName } from "./retail-barcodes.ts";
import {
  computeManualReturn,
  computeSaleReturn,
  validateManualReturnRequest,
  validateReturnRequest,
  type ManualReturnComputation,
  type ManualReturnLineRequest,
  type ReturnLineRequest,
  type ReturnableSaleLine,
} from "./retail-sale-returns.ts";
import { todayInKarachi } from "./customers.ts";
import { assertRetailMonthOpen } from "./retail-month-close-store.ts";
import {
  branchBatchWhereClause,
  effectiveActorBranchId,
  fetchMainBranchId,
  resolveBranchStockScope,
  resolveEntryBranchId,
} from "./branch-stock.ts";
import { ensureTillCounterNo } from "./retail-till-identity-store.ts";
import { currentShiftDate } from "./retail-shift-time.ts";
import { fetchShiftSettings } from "./retail-shift-settings-store.ts";
import { drawerCashOutError } from "./retail-drawer-guard-store.ts";
import { resolveUnitPricePaisa } from "./retail-sale.ts";
import { canRoleEditPrice } from "./retail-counter-settings.ts";
import { fetchRetailCounterSettings } from "./retail-counter-settings-store.ts";
import { fetchActiveSchemesForSlice } from "./retail-schemes-store.ts";
import { fetchRetailWave2Settings } from "./retail-wave2-settings-store.ts";
import {
  netUnitPriceAfterDefaultDiscount,
  resolveDefaultDiscountByProduct,
} from "./retail-schemes.ts";

/**
 * (Mixfix A4/A8, Dec 17) The stamp a return refund carries: the
 * actor's till identity ensured BEFORE the insert (a first entry
 * stamped NULL and retro-moved), and the branch of the actor's
 * open till session today — not the user-row branch, which sent
 * an owner's Branch-1 refund into Branch 2's Counter History.
 * Explicit branch (the carrying bill / picked branch) wins, then
 * session, then user row, then the fallback (original sale
 * branch), then main. Never NULL while a branch exists.
 */
async function resolveReturnStamp(
  client: PoolClient,
  input: {
    tenantId: string;
    createdBy: string;
    explicitBranchId?: string | null;
    fallbackBranchId?: string | null;
  },
): Promise<{ tillCounterNo: number | null; branchId: string | null }> {
  const tillCounterNo = await ensureTillCounterNo(
    client,
    input.tenantId,
    input.createdBy,
  );
  let sessionBranchId: string | null = null;
  if (!input.explicitBranchId && tillCounterNo !== null) {
    const shift = await fetchShiftSettings(client);
    const date = currentShiftDate(new Date(), shift);
    const res = await client.query<{ branch_id: string | null }>(
      `SELECT branch_id FROM retail_cash_counts
        WHERE tenant_id = $1 AND business_date = $2::date AND counter_no = $3
        ORDER BY (counted_cash_paisa IS NULL) DESC, created_at DESC
        LIMIT 1`,
      [input.tenantId, date, tillCounterNo],
    );
    sessionBranchId = res.rows[0]?.branch_id ?? null;
  }
  const user = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [input.createdBy],
  );
  return {
    tillCounterNo,
    branchId: resolveEntryBranchId({
      lockedBranchId: input.explicitBranchId ?? null,
      sessionBranchId,
      userBranchId: user.rows[0]?.branch_id ?? null,
      mainBranchId:
        input.fallbackBranchId ??
        (await fetchMainBranchId(client, input.tenantId)),
    }),
  };
}

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface CreateSaleReturnInput {
  saleId: string;
  /** Reason for the return — required, recorded on the return. */
  reason: string;
  lines: ReturnLineRequest[];
  /** The staff user recording the return. */
  createdBy: string;
  /** (189, Candela completion T6) The mixed bill that carries
   *  this return (retail_sale_returns.new_sale_id). Null/absent
   *  = a standalone return, exactly as before. */
  newSaleId?: string | null;
  /** (189) The mixed settlement decided by the mixed-sale
   *  orchestrator (lib/retail-mixed-sale-store.ts) from the same
   *  reads this function would make, inside the same
   *  transaction: how much of the return value reversed the
   *  customer's outstanding, and how much netted against the
   *  new bill's payable. The cash refund is the remainder.
   *  Absent = the standalone split (credit first, the rest
   *  cash), exactly as before. */
  splitOverride?: { creditReversedPaisa: number; nettedPaisa: number };
  /** (Mix audit Dec 17) Trusted offline-sync replay: the return
   *  already happened offline; month-close does not strand it. */
  syncReplay?: boolean;
}

export type CreateSaleReturnOutcome =
  | {
      returnId: string;
      returnNo: string;
      saleId: string;
      /** The required reason, carried so the POST response can
       *  shape the return slip without a re-read. */
      reason: string;
      /** The row's created_at (ISO) — the slip's timestamp. */
      createdAt: string;
      /** The per-line computed amounts (the slip's lines). */
      lines: {
        saleItemId: string;
        qty: number;
        grossPaisa: number;
        discountPaisa: number;
        taxPaisa: number;
        amountPaisa: number;
      }[];
      totalPaisa: number;
      /** Cash handed back at the counter. */
      refundPaisa: number;
      /** Outstanding reversed on the customer's ledger. */
      creditReversedPaisa: number;
      /** (189) The part of the return value that offset the
       *  mixed bill's payable instead of leaving as cash. 0 on
       *  a standalone return. */
      nettedPaisa: number;
      /** (189) The mixed bill that carried this return, or
       *  null for a standalone return. */
      newSaleId: string | null;
      grossPaisa: number;
      discountPaisa: number;
      restoredBatches: number;
      restoredQty: number;
    }
  | { error: string; status: number };

/**
 * Return lines of a completed sale: record the return, restore the
 * stock to the original batches, and split the refund between cash
 * and the credit ledger. PIN verification and the audit row are the
 * route's job; this function owns only the sale + stock + ledger
 * writes.
 */
export async function createSaleReturn(
  client: PoolClient,
  input: CreateSaleReturnInput,
): Promise<CreateSaleReturnOutcome> {
  const reason = input.reason.trim();
  if (reason.length === 0) {
    return { error: "A reason is required for the return", status: 400 };
  }
  if (input.lines.length === 0) {
    return { error: "Choose at least one line to return", status: 400 };
  }
  // Month closing (183): a return is dated today — refused
  // inside a closed month. Replay of an offline return is not
  // a new return: it lands with its stored figures.
  const monthClosed = input.syncReplay
    ? null
    : await assertRetailMonthOpen(client, todayInKarachi());
  if (monthClosed) return { error: monthClosed, status: 409 };

  const saleRes = await client.query(
    `SELECT id, tenant_id, customer_id, status, payment_method,
            subtotal_paisa, discount_paisa, total_paisa, tax_paisa,
            tax_inclusive, loyalty_redeem_paisa, receipt_adjustment_paisa, branch_id
       FROM retail_sales WHERE id = $1 FOR UPDATE`,
    [input.saleId],
  );
  const sale = saleRes.rows[0];
  if (!sale) return { error: "Sale not found", status: 404 };
  if (sale.status === "void") {
    return { error: "A voided sale cannot be returned", status: 400 };
  }
  if (sale.status !== "completed") {
    return { error: "Only a completed sale can be returned", status: 400 };
  }

  // The sale's lines with what earlier returns already took, plus
  // the discountable snapshot (176): the return pool allocates the
  // bill discount across discountable lines only.
  const itemsRes = await client.query(
    `SELECT i.id, i.qty, i.factor_to_base, i.base_qty,
            i.line_total_paisa, i.discount_paisa, i.tax_paisa,
            i.scheme_discount_paisa,
            i.not_for_discount,
            COALESCE((SELECT SUM(ri.qty) FROM retail_sale_return_items ri
                       WHERE ri.sale_item_id = i.id), 0) AS returned_qty
       FROM retail_sale_items i
      WHERE i.sale_id = $1
      ORDER BY i.created_at ASC, i.id ASC`,
    [input.saleId],
  );
  const lines: ReturnableSaleLine[] = itemsRes.rows.map((r) => ({
    id: r.id as string,
    qty: num(r.qty),
    lineTotalPaisa: num(r.line_total_paisa),
    lineDiscountPaisa: num(r.discount_paisa),
    // (194, owner Dec 6) The line's own scheme saving — the
    // refund takes it off this line (see computeSaleReturn).
    schemeDiscountPaisa: num(r.scheme_discount_paisa),
    taxPaisa: num(r.tax_paisa),
    alreadyReturnedQty: num(r.returned_qty),
    discountable: r.not_for_discount !== true,
  }));
  const validationError = validateReturnRequest(
    {
      headerDiscountPaisa: num(sale.discount_paisa),
      headerTaxPaisa: num(sale.tax_paisa),
      taxInclusive: sale.tax_inclusive === true,
      loyaltyRedeemPaisa: num(sale.loyalty_redeem_paisa ?? 0),
      receiptAdjustmentPaisa: num(sale.receipt_adjustment_paisa ?? 0),
      lines,
    },
    input.lines,
  );
  if (validationError) return { error: validationError, status: 400 };

  const computed = computeSaleReturn(
    {
      headerDiscountPaisa: num(sale.discount_paisa),
      headerTaxPaisa: num(sale.tax_paisa),
      taxInclusive: sale.tax_inclusive === true,
      loyaltyRedeemPaisa: num(sale.loyalty_redeem_paisa ?? 0),
      receiptAdjustmentPaisa: num(sale.receipt_adjustment_paisa ?? 0),
      lines,
    },
    input.lines,
  );
  if (computed.totalPaisa <= 0) {
    return { error: "This return has no amount to refund", status: 400 };
  }

  // The refund split: the CUSTOMER's aggregate outstanding — not
  // just this sale's rows. A customer who already paid part of the
  // debt in cash must get the overpaid part back as cash, not as a
  // khata credit: e.g. a Rs 680 credit sale, Rs 500 paid, Rs 660 of
  // goods returned → Rs 180 reverses the remaining debt and Rs 480
  // comes back in cash (they kept Rs 20 of goods and net-paid
  // Rs 20). The aggregate is the only frame in which the split is
  // exact, because payments land on the customer's khata (FIFO),
  // not on one sale. Cash/card sales booked no debt, so they refund
  // cash in full; a partial sale (cash + credit remainder) reverses
  // from its remaining balance first, the rest is cash back.
  let creditReversedPaisa = 0;
  let nettedPaisa = 0;
  const customerId = sale.customer_id as string | null;
  if (input.splitOverride) {
    // (189, Candela completion T6) Mixed bill: the orchestrator
    // already decided the settlement from this transaction's
    // reads (the original sale is locked above, so the return
    // quantities cannot have moved; the outstanding read is the
    // same one the standalone path makes). Use it verbatim —
    // recomputing here could disagree with the net payable the
    // new sale was already created with. The split must still
    // reconcile to the computed total.
    creditReversedPaisa = Math.trunc(input.splitOverride.creditReversedPaisa);
    nettedPaisa = Math.trunc(input.splitOverride.nettedPaisa);
    if (
      creditReversedPaisa < 0 ||
      nettedPaisa < 0 ||
      creditReversedPaisa + nettedPaisa > computed.totalPaisa
    ) {
      return { error: "The return settlement does not add up", status: 400 };
    }
  } else if (customerId) {
    const outstandingRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS outstanding
         FROM credit_transactions
        WHERE customer_id = $1`,
      [customerId],
    );
    const outstanding = Math.max(
      num(outstandingRes.rows[0]?.outstanding),
      0,
    );
    creditReversedPaisa = Math.min(computed.totalPaisa, outstanding);
  }
  // The cash handed back: what the return value leaves after
  // the khata reversal and (on a mixed bill) the netting
  // against the new bill's payable. Standalone: netted is 0,
  // so this is exactly the pre-189 figure.
  const refundPaisa = computed.totalPaisa - creditReversedPaisa - nettedPaisa;

  // Return number: RET-<n> per tenant, MAX()+1 (same as ASM/OPEN).
  const noRes = await client.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(return_no FROM 5) AS INTEGER)), 0) + 1 AS next_no
       FROM retail_sale_returns WHERE tenant_id = $1`,
    [sale.tenant_id],
  );
  const returnNo = `RET-${num(noRes.rows[0]?.next_no)}`;

  const stamp = await resolveReturnStamp(client, {
    tenantId: sale.tenant_id as string,
    createdBy: input.createdBy,
    fallbackBranchId: (sale.branch_id as string | null) ?? null,
  });
  // (Owner Dec 23, 2026) A cash refund bigger than the cash
  // in this counter's drawer is refused — the drawer cannot
  // hand back money it does not have. Offline replays land
  // with their stored figures (already guarded where they
  // were recorded), so they are not re-blocked here.
  if (!input.syncReplay && refundPaisa > 0 && stamp.tillCounterNo) {
    const shift = await fetchShiftSettings(client);
    const drawerError = await drawerCashOutError(client, {
      businessDate: currentShiftDate(new Date(), shift),
      counterNo: stamp.tillCounterNo,
      branchId: stamp.branchId,
      amountPaisa: refundPaisa,
    });
    if (drawerError) return { error: drawerError, status: 400 };
  }
  const returnRes = await client.query(
    `INSERT INTO retail_sale_returns
       (tenant_id, sale_id, return_no, reason, total_paisa,
        refund_paisa, credit_reversed_paisa, gross_paisa,
        discount_paisa, created_by, new_sale_id, netted_paisa,
        till_counter_no, branch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id, created_at`,
    [
      sale.tenant_id,
      input.saleId,
      returnNo,
      reason,
      computed.totalPaisa,
      refundPaisa,
      creditReversedPaisa,
      computed.grossPaisa,
      computed.discountPaisa,
      input.createdBy,
      // (189) The mixed bill carrying this return (null =
      // standalone) and the part of the value that netted
      // against its payable.
      input.newSaleId ?? null,
      nettedPaisa,
      stamp.tillCounterNo,
      stamp.branchId,
    ],
  );
  const returnId = returnRes.rows[0].id as string;

  // Per-line return rows + stock restore, in FEFO order.
  let restoredBatches = 0;
  let restoredMilli = 0;
  for (const line of computed.lines) {
    const itemRes = await client.query(
      `INSERT INTO retail_sale_return_items
         (tenant_id, return_id, sale_item_id, qty, amount_paisa)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        sale.tenant_id,
        returnId,
        line.saleItemId,
        line.qty,
        line.amountPaisa,
      ],
    );
    const returnItemId = itemRes.rows[0].id as string;

    const item = lines.find((l) => l.id === line.saleItemId);
    const itemRow = itemsRes.rows.find((r) => r.id === line.saleItemId);
    if (!item || !itemRow) continue;
    // Batches are in BASE units; the return qty is in the line's
    // sell unit — convert with the line's factor.
    const factor = num(itemRow.factor_to_base) || 1;
    let restoreMilli = Math.round(line.qty * factor * 1000);
    if (restoreMilli <= 0) continue;

    const batchRes = await client.query(
      `SELECT rsb.batch_id AS batch_id, rsb.qty AS qty,
              COALESCE((SELECT SUM(rb.qty)
                          FROM retail_sale_return_batches rb
                          JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
                         WHERE ri.sale_item_id = rsb.sale_item_id
                           AND rb.batch_id = rsb.batch_id), 0) AS returned_qty
         FROM retail_sale_batches rsb
        WHERE rsb.sale_item_id = $1
        ORDER BY rsb.created_at ASC, rsb.id ASC`,
      [line.saleItemId],
    );
    for (const b of batchRes.rows) {
      if (restoreMilli <= 0) break;
      const availableMilli = Math.max(
        Math.round(num(b.qty) * 1000) - Math.round(num(b.returned_qty) * 1000),
        0,
      );
      const takeMilli = Math.min(restoreMilli, availableMilli);
      if (takeMilli <= 0) continue;
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand + $2, updated_at = now()
          WHERE id = $1`,
        [b.batch_id, takeMilli / 1000],
      );
      await client.query(
        `INSERT INTO retail_sale_return_batches
           (tenant_id, return_item_id, batch_id, qty)
         VALUES ($1, $2, $3, $4)`,
        [sale.tenant_id, returnItemId, b.batch_id, takeMilli / 1000],
      );
      restoredBatches += 1;
      restoredMilli += takeMilli;
      restoreMilli -= takeMilli;
    }
  }

  // Credit reversal (same shape the void uses): a negative
  // kind='adjustment' row linked to the sale, so the customer's
  // outstanding drops by exactly the reversed amount.
  if (creditReversedPaisa > 0 && customerId) {
    await client.query(
      `INSERT INTO credit_transactions
         (tenant_id, customer_id, kind, amount_paisa, sale_id, note, created_by)
       VALUES ($1, $2, 'adjustment', $3, $4, $5, $6)`,
      [
        sale.tenant_id,
        customerId,
        -creditReversedPaisa,
        input.saleId,
        `Return ${returnNo} — amount removed from customer balance`,
        input.createdBy,
      ],
    );
  }

  // Denormalized returned totals on the sale header (the sale row
  // itself is never rewritten — these accumulate).
  await client.query(
    `UPDATE retail_sales
        SET returned_paisa = returned_paisa + $2,
            returned_refund_paisa = returned_refund_paisa + $3,
            returned_credit_paisa = returned_credit_paisa + $4,
            returned_gross_paisa = returned_gross_paisa + $5,
            returned_discount_paisa = returned_discount_paisa + $6,
            updated_at = now()
      WHERE id = $1`,
    [
      input.saleId,
      computed.totalPaisa,
      refundPaisa,
      creditReversedPaisa,
      computed.grossPaisa,
      computed.discountPaisa,
    ],
  );

  return {
    returnId,
    returnNo,
    saleId: input.saleId,
    // (173, Candela C5) The receipt shaper (shapeReturnReceipt)
    // needs the reason, the creation time and the per-line
    // amounts — the POST response carries them so the counter
    // can print the return slip from the response alone.
    reason: input.reason,
    createdAt:
      returnRes.rows[0].created_at instanceof Date
        ? returnRes.rows[0].created_at.toISOString()
        : typeof returnRes.rows[0].created_at === "string"
          ? returnRes.rows[0].created_at
          : new Date().toISOString(),
    lines: computed.lines,
    totalPaisa: computed.totalPaisa,
    refundPaisa,
    creditReversedPaisa,
    // (189) The mixed settlement, carried so the mixed-bill
    // receipt can show the netting without a re-read.
    nettedPaisa,
    newSaleId: input.newSaleId ?? null,
    grossPaisa: computed.grossPaisa,
    discountPaisa: computed.discountPaisa,
    restoredBatches,
    restoredQty: restoredMilli / 1000,
  };
}

/** (189, Candela completion T6) Plan a return that will ride a
 *  mixed bill: lock the original sale, validate the lines and
 *  compute the refund value + the khata-reversal figure —
 *  WITHOUT writing anything. The mixed orchestrator
 *  (lib/retail-mixed-sale-store.ts) sizes the new bill's net
 *  payable from this plan, creates the sale, then records the
 *  return with createSaleReturn + splitOverride. The FOR UPDATE
 *  lock is held to the end of the caller's transaction, so the
 *  quantities cannot move between the plan and the write; a
 *  plan error means the whole mixed bill is refused with
 *  nothing written. The customer rule lives here too: a return
 *  whose original bill belongs to a customer may only ride a
 *  bill for that same customer (the khata reversal and the
 *  netting must land in one customer context). */
export type MixedReturnPlan =
  | {
      saleId: string;
      customerId: string | null;
      /** The return's total refund value (computeSaleReturn). */
      totalPaisa: number;
      /** The part that will reverse the customer's outstanding
       *  (the standalone rule: min(total, live outstanding)). */
      creditReversedPaisa: number;
    }
  | { error: string; status: number };

export async function planMixedReturn(
  client: PoolClient,
  input: {
    saleId: string;
    lines: ReturnLineRequest[];
    /** The new bill's customer (null = walk-in). */
    billCustomerId: string | null;
    /** (Mix audit Dec 17) Offline replay: the khata reversal as
     *  stored offline wins over today's live outstanding, so the
     *  net payable ties with the stored given/split figures. */
    syncReplayCreditReversedPaisa?: number;
  },
): Promise<MixedReturnPlan> {
  if (input.lines.length === 0) {
    return { error: "Choose at least one line to return", status: 400 };
  }
  const saleRes = await client.query(
    `SELECT id, tenant_id, customer_id, status,
            subtotal_paisa, discount_paisa, total_paisa, tax_paisa,
            tax_inclusive, loyalty_redeem_paisa, receipt_adjustment_paisa
       FROM retail_sales WHERE id = $1 FOR UPDATE`,
    [input.saleId],
  );
  const sale = saleRes.rows[0];
  if (!sale) return { error: "Sale not found", status: 404 };
  if (sale.status === "void") {
    return { error: "A voided sale cannot be returned", status: 400 };
  }
  if (sale.status !== "completed") {
    return { error: "Only a completed sale can be returned", status: 400 };
  }
  const customerId = sale.customer_id as string | null;
  if (customerId && customerId !== input.billCustomerId) {
    return {
      error:
        "The returned bill belongs to a customer — attach that customer to this bill first",
      status: 400,
    };
  }
  const itemsRes = await client.query(
    `SELECT i.id, i.qty, i.factor_to_base, i.base_qty,
            i.line_total_paisa, i.discount_paisa, i.tax_paisa,
            i.scheme_discount_paisa,
            i.not_for_discount,
            COALESCE((SELECT SUM(ri.qty) FROM retail_sale_return_items ri
                       WHERE ri.sale_item_id = i.id), 0) AS returned_qty
       FROM retail_sale_items i
      WHERE i.sale_id = $1
      ORDER BY i.created_at ASC, i.id ASC`,
    [input.saleId],
  );
  const lines: ReturnableSaleLine[] = itemsRes.rows.map((r) => ({
    id: r.id as string,
    qty: num(r.qty),
    lineTotalPaisa: num(r.line_total_paisa),
    lineDiscountPaisa: num(r.discount_paisa),
    // (194, owner Dec 6) The line's own scheme saving — the
    // refund takes it off this line (see computeSaleReturn).
    schemeDiscountPaisa: num(r.scheme_discount_paisa),
    taxPaisa: num(r.tax_paisa),
    alreadyReturnedQty: num(r.returned_qty),
    discountable: r.not_for_discount !== true,
  }));
  const saleInput = {
    headerDiscountPaisa: num(sale.discount_paisa),
    headerTaxPaisa: num(sale.tax_paisa),
    taxInclusive: sale.tax_inclusive === true,
    loyaltyRedeemPaisa: num(sale.loyalty_redeem_paisa ?? 0),
    receiptAdjustmentPaisa: num(sale.receipt_adjustment_paisa ?? 0),
    lines,
  };
  const validationError = validateReturnRequest(saleInput, input.lines);
  if (validationError) return { error: validationError, status: 400 };
  const computed = computeSaleReturn(saleInput, input.lines);
  if (computed.totalPaisa <= 0) {
    return { error: "This return has no amount to refund", status: 400 };
  }
  // The khata reversal, by the standalone rule: the customer's
  // aggregate outstanding, capped at the return value.
  let creditReversedPaisa = 0;
  if (input.syncReplayCreditReversedPaisa !== undefined) {
    creditReversedPaisa = Math.min(
      Math.max(Math.trunc(input.syncReplayCreditReversedPaisa), 0),
      computed.totalPaisa,
    );
  } else if (customerId) {
    const outstandingRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS outstanding
         FROM credit_transactions
        WHERE customer_id = $1`,
      [customerId],
    );
    const outstanding = Math.max(num(outstandingRes.rows[0]?.outstanding), 0);
    creditReversedPaisa = Math.min(computed.totalPaisa, outstanding);
  }
  return {
    saleId: input.saleId,
    customerId,
    totalPaisa: computed.totalPaisa,
    creditReversedPaisa,
  };
}

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) returns — owner order Dec 2, 2026:
// "Return m ham khud b koi item add kr k return kr skyn bill k
// bgr b". The cashier adds items directly on the return form
// (product + unit + qty + rate); there is no original bill, so
// the header's sale_id is NULL and each line anchors on the
// product itself (the 192 exactly-one-anchor CHECK).
//
// The maths is computeManualReturn (lib/retail-sale-returns.ts):
// the entered rate IS the refund rate. It defaults to the
// product's current retail price for the chosen unit
// (resolveUnitPricePaisa — the catalog price, no customer/branch/
// tier context: a bill-less return has no bill to inherit them
// from); a DIFFERENT rate is a price change and rides the same
// two gates a sale's typed rate rides (the product's Allow Price
// Change flag + the T4 per-user price-edit right), with the same
// floating-price exemption (the entered price IS the price).
//
// Settlement mirrors the standalone bill-referenced return: a
// customer-attached manual return reverses the customer's khata
// first (credit_transactions, sale_id NULL — the column has
// been nullable since 039), capped at the live outstanding; the
// rest is cash handed back. Walk-in (no customer) refunds cash
// in full.
//
// Stock goes back into the product's NEWEST batch in the
// counter's branch scope (the goods coming back are the most
// recently stocked ones, and the newest batch is where the next
// FEFO sale will draw from last — the restored units stay
// traceable to one batch). A product with no batch in scope
// gets a synthetic 'RETURN' carrier batch (the T4 OVERSELL
// pattern: batch_no 'RETURN', the product's cost), so the
// restore always has a real batch to point at and
// retail_sale_return_batches records it exactly as a
// bill-referenced restore does. A branch-scoped counter whose
// branch has no stock location at all cannot receive stock —
// refused plainly, mirroring the oversell carrier's rule.
// ----------------------------------------------------------------------------

export interface CreateManualReturnInput {
  tenantId: string;
  /** Reason for the return — required, recorded on the return. */
  reason: string;
  lines: ManualReturnLineRequest[];
  /** The customer taking the goods back, when one is attached —
   *  their khata absorbs the refund first. Null = walk-in. */
  customerId?: string | null;
  /** The counter's branch (stock scope for the restore). */
  branchId?: string | null;
  /** The staff user recording the return. */
  createdBy: string;
  /** The recording user's role, for the T4 price-edit gate.
   *  Absent/null = ungated (internal callers), like the sale
   *  store's cashierRole. */
  cashierRole?: string | null;
  /** (Dec 3, negative-qty return lines) The bill that carries
   *  this return (retail_sale_returns.new_sale_id) — the typed-
   *  minus lines ride a sale exactly as a T6 return does. Null/
   *  absent = a standalone manual return, exactly as before. */
  newSaleId?: string | null;
  /** (Dec 3) The mixed settlement decided by the bill-return
   *  orchestrator (lib/retail-mixed-sale-store.ts): how much of
   *  the return value reversed the customer's outstanding, and
   *  how much netted against the carrying bill's payable. The
   *  cash refund is the remainder. Absent = the standalone split
   *  (khata first, the rest cash), exactly as before. */
  splitOverride?: { creditReversedPaisa: number; nettedPaisa: number };
  /** (Dec 3) The carrying bill's rate, so a return line typed on
   *  a wholesale bill is gated against the wholesale catalog
   *  price (the price the bill itself charges), not retail.
   *  Absent = "retail", exactly as before. */
  rateType?: "retail" | "wholesale";
  /** (Mix audit Dec 17) Trusted offline-sync replay: stored
   *  rate/figures land as punched; month-close, branch-actor
   *  and price-edit gates do not strand the return. */
  syncReplay?: boolean;
}

export type CreateManualReturnOutcome =
  | {
      returnId: string;
      returnNo: string;
      /** Always null — a manual return has no original bill. */
      saleId: null;
      reason: string;
      createdAt: string;
      customerId: string | null;
      /** The per-line computed amounts + snapshots (the slip's
       *  lines). */
      lines: {
        productId: string;
        productName: string;
        unitLabel: string | null;
        qty: number;
        ratePaisa: number;
        amountPaisa: number;
      }[];
      totalPaisa: number;
      /** Cash handed back at the counter. */
      refundPaisa: number;
      /** Outstanding reversed on the customer's ledger. */
      creditReversedPaisa: number;
      /** (Dec 3) The part of the return value that offset the
       *  carrying bill's payable instead of leaving as cash. 0
       *  on a standalone manual return. */
      nettedPaisa: number;
      /** (Dec 3) The bill that carried this return, or null for
       *  a standalone manual return. */
      newSaleId: string | null;
      grossPaisa: number;
      discountPaisa: number;
      restoredBatches: number;
      restoredQty: number;
    }
  | { error: string; status: number };

/** One manual-return line resolved against the live catalog —
 *  the shape both the plan (no writes) and the record path run
 *  on, so the two can never disagree about a line's gates. */
interface ManualResolvedLine {
  productId: string | null;
  productName: string;
  unitId: string | null;
  unitLabel: string | null;
  factorToBase: number;
  qty: number;
  ratePaisa: number;
  discountPercent: number;
  costPaisa: number;
}

type ResolveManualReturnResult =
  | {
      resolved: ManualResolvedLine[];
      computed: ManualReturnComputation;
      stockScope: Awaited<ReturnType<typeof resolveBranchStockScope>>;
    }
  | { error: string; status: number };

/** Resolve + gate every manual-return line against the live
 *  catalog and compute the refund — NO writes. Shared by
 *  createManualReturn (which then records) and planManualReturn
 *  (Dec 3, the bill-return orchestrator sizes the carrying
 *  bill's net payable from the plan before the sale is created,
 *  exactly as planMixedReturn does for T6). A refused line
 *  writes nothing either way. */
async function resolveManualReturnLines(
  client: PoolClient,
  args: {
    tenantId: string;
    lines: ManualReturnLineRequest[];
    branchId: string | null;
    cashierRole: string | null;
    rateType: "retail" | "wholesale";
    syncReplay?: boolean;
  },
): Promise<ResolveManualReturnResult> {
  const counterSettings = await fetchRetailCounterSettings(client);
  // (owner Dec 6) The default return rate is what the customer
  // actually paid for one piece — net of the item's standing
  // Default Discount, resolved from the SAME active schemes the
  // sale transaction evaluates (and only while schemes are
  // enabled, exactly as at sale time). The counter's starting
  // rate computes the identical figure, so the default never
  // trips the price-edit gates below.
  const wave2 = await fetchRetailWave2Settings(client);
  const defaultDiscountByProduct = wave2.retail_schemes_enabled
    ? resolveDefaultDiscountByProduct(
        await fetchActiveSchemesForSlice(
          client,
          new Date(),
          [...new Set(args.lines.map((l) => l.productId))],
          [],
        ),
      )
    : new Map();
  const stockScope = await resolveBranchStockScope(
    client,
    args.tenantId,
    args.branchId,
  );
  // A branch-scoped counter whose branch has no stock location
  // cannot receive returned stock anywhere (the oversell
  // carrier's rule) — refused BEFORE any write, so the caller's
  // transaction never commits a partial return.
  if (
    stockScope.scoped &&
    stockScope.locationIds.length === 0 &&
    !stockScope.includeNullPool
  ) {
    return {
      error: "This branch has no stock location to receive the returned stock",
      status: 400,
    };
  }

  // Resolve + gate every line against the live catalog first, so
  // a refused line writes nothing.
  const resolved: ManualResolvedLine[] = [];
  for (const line of args.lines) {
    const productRes = await client.query(
      `SELECT id, name, base_unit, retail_price_paisa,
              wholesale_price_paisa, cost_paisa,
              allow_price_change, floating_price, not_for_discount
         FROM products WHERE id = $1 ${args.syncReplay ? "" : "AND is_active = true"}`,
      [line.productId],
    );
    if (productRes.rowCount === 0 && !args.syncReplay) {
      return {
        error: "An item on this return was not found or is inactive",
        status: 400,
      };
    }
    // Replay with the product deleted on live: snapshot name +
    // stored rate, no product link, no stock restore.
    const productMissing = productRes.rowCount === 0;
    const p = productMissing
      ? {
          id: line.productId,
          name: line.productName ?? "Item",
          base_unit: null,
          retail_price_paisa: line.ratePaisa,
          wholesale_price_paisa: line.ratePaisa,
          cost_paisa: 0,
          allow_price_change: true,
          floating_price: false,
          not_for_discount: false,
        }
      : productRes.rows[0];
    const productName =
      args.syncReplay && line.productName ? line.productName : (p.name as string);
    let unit: {
      id: string;
      unit_name: string;
      factor_to_base: number;
      retail_price_paisa: number | null;
      wholesale_price_paisa: number | null;
    } | null = null;
    if (line.unitId) {
      const unitRes = await client.query(
        `SELECT id, unit_name, factor_to_base, retail_price_paisa,
                wholesale_price_paisa
           FROM product_units WHERE id = $1 AND product_id = $2`,
        [line.unitId, line.productId],
      );
      if (unitRes.rowCount === 0 && !args.syncReplay) {
        return {
          error: `The selected unit does not belong to "${productName}"`,
          status: 400,
        };
      }
      const u = unitRes.rows[0];
      unit = !u ? null : {
        id: u.id as string,
        unit_name: u.unit_name as string,
        factor_to_base: num(u.factor_to_base),
        retail_price_paisa:
          u.retail_price_paisa === null ? null : num(u.retail_price_paisa),
        wholesale_price_paisa:
          u.wholesale_price_paisa === null
            ? null
            : num(u.wholesale_price_paisa),
      };
    }
    // Replay restores stock by the factor stored on the return,
    // even if the unit was deleted or edited on live afterwards.
    const factorToBase =
      args.syncReplay && line.factorToBase
        ? line.factorToBase
        : unit
          ? unit.factor_to_base
          : 1;
    if (!(factorToBase > 0)) {
      return { error: `"${productName}" has an invalid unit factor`, status: 400 };
    }
    const catalogRate = resolveUnitPricePaisa(
      {
        retail_price_paisa: num(p.retail_price_paisa),
        wholesale_price_paisa: num(p.wholesale_price_paisa),
      },
      unit,
      args.rateType,
    );
    // (owner Dec 15: "return jis rate sale usi rate return") The
    // default return rate is the LAST SALE rate for this
    // product+unit — net paid per piece on the most recent
    // non-void sale line — even if today's price moved. The
    // counter starts at the identical figure (last_sale_rates),
    // so the default never trips the price-edit gates below.
    const lastSale = await client.query(
      `SELECT ROUND((i.line_total_paisa - i.scheme_discount_paisa)
                    / NULLIF(i.qty, 0))::bigint AS rate_paisa
         FROM retail_sale_items i
         JOIN retail_sales s ON s.id = i.sale_id
        WHERE i.product_id = $1 AND i.unit_id IS NOT DISTINCT FROM $2
          AND i.qty > 0 AND s.status <> 'void'
        ORDER BY s.created_at DESC, i.created_at DESC
        LIMIT 1`,
      [line.productId, unit ? unit.id : null],
    );
    const lastSaleRate =
      (lastSale.rowCount ?? 0) > 0 ? num(lastSale.rows[0].rate_paisa) : null;
    // Never sold: today's price net of the Default Discount
    // (Dec 6) — but never on a wholesale return, where the
    // typed price was already reduced (Dec 15).
    const defaultRate =
      lastSaleRate ??
      (p.not_for_discount === true || args.rateType === "wholesale"
        ? catalogRate
        : netUnitPriceAfterDefaultDiscount(
            catalogRate,
            defaultDiscountByProduct.get(line.productId),
            factorToBase,
          ));
    const ratePaisa = Math.trunc(line.ratePaisa);
    const floatingPrice = p.floating_price === true;
    // A rate different from the catalog default is a price
    // change — the same two gates a sale's typed rate rides
    // (170 flag + 187 per-user right), floating-price exempt.
    if (!args.syncReplay && ratePaisa !== defaultRate && !floatingPrice) {
      if (p.allow_price_change === false) {
        return {
          error: `"${productName}" does not allow a price change — return it at its price ${defaultRate} paisa or remove the changed rate.`,
          status: 400,
        };
      }
      if (
        args.cashierRole != null &&
        !canRoleEditPrice(args.cashierRole, counterSettings)
      ) {
        return {
          error: `Price changes are not allowed for cashiers — ask a supervisor to change the return rate of "${productName}".`,
          status: 400,
        };
      }
    }
    resolved.push({
      productId: productMissing ? null : line.productId,
      productName: nestedDisplayName(
        productName,
        args.syncReplay && line.unitLabel ? line.unitLabel : unit?.unit_name,
      ),
      unitId: unit ? unit.id : null,
      unitLabel:
        args.syncReplay && line.unitLabel
          ? line.unitLabel
          : unit
            ? unit.unit_name
            : ((p.base_unit as string | null) ?? null),
      factorToBase,
      qty: line.qty,
      ratePaisa,
      // (170, Candela C2) A Not For Discount product's return
      // line never carries a Dis% — the same force the sale
      // store applies to its lines.
      discountPercent:
        !args.syncReplay && p.not_for_discount === true
          ? 0
          : (line.discountPercent ?? 0),
      costPaisa: num(p.cost_paisa),
    });
  }

  const computed = computeManualReturn(
    resolved.map((l, i) => ({
      productId: l.productId ?? args.lines[i].productId,
      unitId: l.unitId,
      qty: l.qty,
      ratePaisa: l.ratePaisa,
      discountPercent: l.discountPercent,
    })),
  );
  if (computed.totalPaisa <= 0) {
    return { error: "This return has no amount to refund", status: 400 };
  }
  return { resolved, computed, stockScope };
}

/** (Dec 3, negative-qty return lines) Plan a bill-less return:
 *  validate the lines and compute the refund value + the khata
 *  reversal — WITHOUT writing anything. The bill-return
 *  orchestrator (lib/retail-mixed-sale-store.ts) sizes the
 *  carrying bill's net payable from this plan, creates the sale,
 *  then records the return with createManualReturn +
 *  splitOverride — the planMixedReturn pattern, for lines with
 *  no original bill. */
export type ManualReturnPlan =
  | {
      customerId: string | null;
      /** The return's total refund value (computeManualReturn). */
      totalPaisa: number;
      /** The part that will reverse the customer's outstanding
       *  (the standalone rule: min(total, live outstanding)). */
      creditReversedPaisa: number;
    }
  | { error: string; status: number };

export async function planManualReturn(
  client: PoolClient,
  input: {
    tenantId: string;
    lines: ManualReturnLineRequest[];
    /** The carrying bill's customer (null = walk-in). */
    customerId?: string | null;
    branchId?: string | null;
    cashierRole?: string | null;
    rateType?: "retail" | "wholesale";
    syncReplay?: boolean;
    syncReplayCreditReversedPaisa?: number;
  },
): Promise<ManualReturnPlan> {
  if (input.lines.length === 0) {
    return { error: "Add at least one item to return", status: 400 };
  }
  const shapeError = validateManualReturnRequest(input.lines);
  if (shapeError) return { error: shapeError, status: 400 };
  const customerId = input.customerId ?? null;
  if (customerId) {
    const custRes = await client.query(
      `SELECT id FROM customers WHERE id = $1`,
      [customerId],
    );
    if (custRes.rowCount === 0) {
      return { error: "Customer not found", status: 400 };
    }
  }
  const planned = await resolveManualReturnLines(client, {
    tenantId: input.tenantId,
    lines: input.lines,
    branchId: input.branchId ?? null,
    cashierRole: input.cashierRole ?? null,
    rateType: input.rateType ?? "retail",
    syncReplay: input.syncReplay,
  });
  if ("error" in planned) return planned;
  // The khata reversal, by the standalone rule: the customer's
  // aggregate outstanding, capped at the return value. Replay
  // uses the stored offline reversal so figures tie exact.
  let creditReversedPaisa = 0;
  if (input.syncReplayCreditReversedPaisa !== undefined) {
    creditReversedPaisa = Math.min(
      Math.max(Math.trunc(input.syncReplayCreditReversedPaisa), 0),
      planned.computed.totalPaisa,
    );
  } else if (customerId) {
    const outstandingRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS outstanding
         FROM credit_transactions
        WHERE customer_id = $1`,
      [customerId],
    );
    const outstanding = Math.max(num(outstandingRes.rows[0]?.outstanding), 0);
    creditReversedPaisa = Math.min(planned.computed.totalPaisa, outstanding);
  }
  return {
    customerId,
    totalPaisa: planned.computed.totalPaisa,
    creditReversedPaisa,
  };
}

export async function createManualReturn(
  client: PoolClient,
  input: CreateManualReturnInput,
): Promise<CreateManualReturnOutcome> {
  const reason = input.reason.trim();
  if (reason.length === 0) {
    return { error: "A reason is required for the return", status: 400 };
  }
  if (input.lines.length === 0) {
    return { error: "Add at least one item to return", status: 400 };
  }
  const shapeError = validateManualReturnRequest(input.lines);
  if (shapeError) return { error: shapeError, status: 400 };
  // Month closing (183): a return is dated today — refused
  // inside a closed month (the same gate as createSaleReturn).
  const monthClosed = input.syncReplay
    ? null
    : await assertRetailMonthOpen(client, todayInKarachi());
  if (monthClosed) return { error: monthClosed, status: 409 };

  const customerId = input.customerId ?? null;
  if (customerId) {
    const custRes = await client.query(
      `SELECT id FROM customers WHERE id = $1`,
      [customerId],
    );
    if (custRes.rowCount === 0) {
      return { error: "Customer not found", status: 400 };
    }
  }

  // (Dec 8, 2026 — branch-wise stock) A branch-bound recorder may
  // only restore stock into THEIR OWN branch: an explicit other
  // branch is a plain 403, never a silent restore into the wrong
  // branch. Head-office staff (owner/supervisor — the role, not the
  // user row) may return into any branch.
  if (input.branchId && !input.syncReplay) {
    const actor = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [input.createdBy],
    );
    const actorBranchId = effectiveActorBranchId(
      actor.rows[0]?.role_name ?? null,
      actor.rows[0]?.branch_id ?? null,
      await fetchMainBranchId(client, input.tenantId),
    );
    if (actorBranchId !== null && actorBranchId !== input.branchId) {
      return {
        error: "This return belongs to another branch — a cashier can only return stock into their own branch",
        status: 403,
      };
    }
  }

  // Resolve + gate every line against the live catalog first, so
  // a refused line writes nothing (the shared helper — the same
  // gates planManualReturn ran for a carried return).
  const planned = await resolveManualReturnLines(client, {
    tenantId: input.tenantId,
    lines: input.lines,
    branchId: input.branchId ?? null,
    cashierRole: input.cashierRole ?? null,
    rateType: input.rateType ?? "retail",
    syncReplay: input.syncReplay,
  });
  if ("error" in planned) return planned;
  const { resolved, computed, stockScope } = planned;

  // The refund split (the standalone rule): the customer's
  // aggregate outstanding first, the rest cash. No customer =
  // cash in full. (Dec 3) A carried return (negative-qty lines on
  // a bill) uses the orchestrator's agreed split instead — khata
  // reversal first, then netted against the bill, then cash —
  // the createSaleReturn splitOverride rule, verbatim.
  let creditReversedPaisa = 0;
  let nettedPaisa = 0;
  if (input.splitOverride) {
    creditReversedPaisa = Math.trunc(input.splitOverride.creditReversedPaisa);
    nettedPaisa = Math.trunc(input.splitOverride.nettedPaisa);
    if (
      creditReversedPaisa < 0 ||
      nettedPaisa < 0 ||
      creditReversedPaisa + nettedPaisa > computed.totalPaisa
    ) {
      return { error: "The return settlement does not add up", status: 400 };
    }
  } else if (customerId) {
    const outstandingRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS outstanding
         FROM credit_transactions
        WHERE customer_id = $1`,
      [customerId],
    );
    const outstanding = Math.max(num(outstandingRes.rows[0]?.outstanding), 0);
    creditReversedPaisa = Math.min(computed.totalPaisa, outstanding);
  }
  const refundPaisa = computed.totalPaisa - creditReversedPaisa - nettedPaisa;

  // Return number: RET-<n> per tenant, MAX()+1 (same as ASM/OPEN
  // and the bill-referenced path — one shared sequence).
  const noRes = await client.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(return_no FROM 5) AS INTEGER)), 0) + 1 AS next_no
       FROM retail_sale_returns WHERE tenant_id = $1`,
    [input.tenantId],
  );
  const returnNo = `RET-${num(noRes.rows[0]?.next_no)}`;

  const stamp = await resolveReturnStamp(client, {
    tenantId: input.tenantId,
    createdBy: input.createdBy,
    explicitBranchId: input.branchId ?? null,
  });
  // (Owner Dec 23, 2026) Same drawer rule as a bill return:
  // a cash refund bigger than the drawer's cash is refused.
  if (!input.syncReplay && refundPaisa > 0 && stamp.tillCounterNo) {
    const shift = await fetchShiftSettings(client);
    const drawerError = await drawerCashOutError(client, {
      businessDate: currentShiftDate(new Date(), shift),
      counterNo: stamp.tillCounterNo,
      branchId: stamp.branchId,
      amountPaisa: refundPaisa,
    });
    if (drawerError) return { error: drawerError, status: 400 };
  }
  const returnRes = await client.query(
    `INSERT INTO retail_sale_returns
       (tenant_id, sale_id, return_no, reason, total_paisa,
        refund_paisa, credit_reversed_paisa, gross_paisa,
        discount_paisa, created_by, new_sale_id, netted_paisa,
        till_counter_no, branch_id)
     VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id, created_at`,
    [
      input.tenantId,
      returnNo,
      reason,
      computed.totalPaisa,
      refundPaisa,
      creditReversedPaisa,
      computed.grossPaisa,
      computed.discountPaisa,
      input.createdBy,
      // (Dec 3) The carrying bill + the netted part — NULL / 0 on
      // a standalone manual return, exactly as before.
      input.newSaleId ?? null,
      nettedPaisa,
      stamp.tillCounterNo,
      stamp.branchId,
    ],
  );
  const returnId = returnRes.rows[0].id as string;

  // Per-line return rows + stock restore into the newest batch
  // in scope (or a synthetic RETURN carrier).
  let restoredBatches = 0;
  let restoredMilli = 0;
  for (let i = 0; i < resolved.length; i += 1) {
    const line = resolved[i];
    const amountPaisa = computed.lines[i].amountPaisa;
    const itemRes = await client.query(
      `INSERT INTO retail_sale_return_items
         (tenant_id, return_id, sale_item_id, product_id,
          product_name, unit_label, rate_paisa, factor_to_base,
          qty, amount_paisa)
       VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        input.tenantId,
        returnId,
        line.productId,
        line.productName,
        line.unitLabel,
        line.ratePaisa,
        line.factorToBase,
        line.qty,
        amountPaisa,
      ],
    );
    const returnItemId = itemRes.rows[0].id as string;

    // Batches are in BASE units; the return qty is in the sell
    // unit — convert with the line's factor (the same milli
    // arithmetic the bill-referenced restore uses).
    const restoreMilli = Math.round(line.qty * line.factorToBase * 1000);
    if (restoreMilli <= 0 || !line.productId) continue;

    const clause = branchBatchWhereClause(stockScope, 2);
    const batchRes = await client.query(
      `SELECT id FROM stock_batches
        WHERE product_id = $1${clause.sql}
        ORDER BY received_at DESC, created_at DESC, id DESC
        LIMIT 1
        FOR UPDATE`,
      [line.productId, ...clause.params],
    );
    let batchId = batchRes.rows[0]?.id as string | undefined;
    if (!batchId) {
      const locationId = stockScope.scoped
        ? (stockScope.locationIds[0] ?? null)
        : null;
      const ins = await client.query(
        `INSERT INTO stock_batches (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
         VALUES ($1, $2, 'RETURN', 0, $3, $4) RETURNING id`,
        [input.tenantId, line.productId, line.costPaisa, locationId],
      );
      batchId = ins.rows[0].id as string;
    }
    await client.query(
      `UPDATE stock_batches
          SET qty_on_hand = qty_on_hand + $2, updated_at = now()
        WHERE id = $1`,
      [batchId, restoreMilli / 1000],
    );
    await client.query(
      `INSERT INTO retail_sale_return_batches
         (tenant_id, return_item_id, batch_id, qty)
       VALUES ($1, $2, $3, $4)`,
      [input.tenantId, returnItemId, batchId, restoreMilli / 1000],
    );
    restoredBatches += 1;
    restoredMilli += restoreMilli;
  }

  // Khata credit (same shape the void + bill-referenced return
  // use): a negative kind='adjustment' row, sale_id NULL — a
  // manual return reverses no particular bill's debt, it credits
  // the customer's ledger.
  if (creditReversedPaisa > 0 && customerId) {
    await client.query(
      `INSERT INTO credit_transactions
         (tenant_id, customer_id, kind, amount_paisa, sale_id, note, created_by)
       VALUES ($1, $2, 'adjustment', $3, NULL, $4, $5)`,
      [
        input.tenantId,
        customerId,
        -creditReversedPaisa,
        `Manual return ${returnNo}: credit reversed`,
        input.createdBy,
      ],
    );
  }

  return {
    returnId,
    returnNo,
    saleId: null,
    reason: input.reason,
    createdAt:
      returnRes.rows[0].created_at instanceof Date
        ? returnRes.rows[0].created_at.toISOString()
        : typeof returnRes.rows[0].created_at === "string"
          ? returnRes.rows[0].created_at
          : new Date().toISOString(),
    customerId,
    lines: resolved.map((l, i) => ({
      productId: l.productId ?? "",
      productName: l.productName,
      unitLabel: l.unitLabel,
      qty: l.qty,
      ratePaisa: l.ratePaisa,
      amountPaisa: computed.lines[i].amountPaisa,
    })),
    totalPaisa: computed.totalPaisa,
    refundPaisa,
    creditReversedPaisa,
    nettedPaisa,
    newSaleId: input.newSaleId ?? null,
    grossPaisa: computed.grossPaisa,
    discountPaisa: computed.discountPaisa,
    restoredBatches,
    restoredQty: restoredMilli / 1000,
  };
}
