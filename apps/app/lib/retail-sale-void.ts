// DB access for voiding a retail sale (Retail POS C2) — kept OUT of
// lib/retail-sale-store.ts so the C1 sale-creation path stays
// untouched. Runs inside the caller's withTenant transaction, so RLS
// confines every read and write to the caller's tenant.
//
// A void is the exact inverse of the C1 create path:
//   * only a 'completed' sale can be voided (a void of a void is a
//     400, a missing sale a 404 — both plain outcome values, like the
//     create path, so the caller's transaction writes nothing);
//   * the header row is locked FOR UPDATE first, so two voids of the
//     same sale cannot both restore stock;
//   * every retail_sale_batches quantity is added back to its
//     ORIGINAL stock batch, MINUS what line returns already
//     restored (Candela C5: retail_sale_return_batches records
//     exactly which batches a return came from, so a void after a
//     partial return restores only the remainder — never
//     double-restores). Batches may have been partially consumed
//     by later sales — that is fine: the void returns this sale's
//     units to the batch they came out of, which is where FEFO will
//     find them again (the batch row still exists; 037 declares the
//     FK ON DELETE RESTRICT);
//   * a credit or partial sale's debt is reversed in the same
//     transaction: the credit_sale row the sale booked is offset by
//     a kind='adjustment' row of the negative amount, linked to the
//     sale, so the customer's outstanding returns to its pre-sale
//     value. After a partial return (C5) only the REMAINDER is
//     reversed: credit_sale amount + sale-linked adjustments (the
//     returns' reversals) − the returns' cash refunds (cash that
//     already left the till is not debt any more). Cash-only sales
//     booked no debt, so nothing is reversed for them;
//   * (DoE money train A) the loyalty points the sale EARNED are
//     reversed the same way: a type='adjust' row of the negative
//     amount, linked to the sale, clamped at the customer's live
//     balance — points already spent are not clawed, and the
//     balance never goes below zero. A sale that earned nothing
//     writes no ledger row;
//   * (DoE combined) the points the sale REDEEMED are returned in
//     FULL: a type='adjust' row of the positive amount, linked to
//     the sale — a voided sale no longer exists, so nothing the
//     customer spent on it stays spent. No balance clamp (this is
//     a credit, never a debit);
//   * the sale header flips to status 'void' in the same
//     transaction. Day-close aggregation (lib/retail-day-close.ts)
//     excludes voided sales from every money total and counts them
//     in the void stats, so no other row needs to change.
import type { PoolClient } from "pg";
import {
  fetchLoyaltyBalance,
  insertLoyaltyTx,
} from "@/lib/retail-loyalty-store";
import { voidCashRefundPaisa } from "@/lib/retail-day-close";
import { splitLegsFromStored } from "@/lib/retail-split";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export type VoidRetailSaleOutcome =
  | {
      saleId: string;
      totalPaisa: number;
      counterNo: number;
      cashierUserId: string;
      restoredBatches: number;
      restoredQty: number;
      /** Credit-ledger debt reversed by this void (0 for a cash-only
       *  sale): the credit_sale amount the sale booked, in paisa. */
      creditReversedPaisa: number;
      /** (DoE money train A) Loyalty points earned by this sale
       *  that the void took back off the customer's balance (0
       *  when the sale earned nothing, or the customer had already
       *  spent the points). */
      loyaltyPointsReversed: number;
      /** (DoE combined) Loyalty points the customer REDEEMED on
       *  this sale that the void gave back in full (0 when the
       *  sale redeemed nothing): a voided sale no longer exists,
       *  so nothing the customer spent on it stays spent. */
      loyaltyPointsReturned: number;
      /** (248, mix3 A) Cash handed back from the voiding drawer:
       *  cash that entered the drawer from this sale, less refunds
       *  earlier line returns already paid. Stamped on the sale
       *  row so drawer attribution partitions it forever. */
      voidCashRefundPaisa: number;
      /** (248) Branch the sale belongs to (branch-lock check). */
      branchId: string | null;
    }
  | { error: string; status: number };

/** (248, mix3 A) Who voided, from which till/branch — the
 *  paying drawer the cash refund leaves. */
export interface VoidActorStamp {
  userId: string;
  tillCounterNo: number | null;
  branchId: string | null;
}

/**
 * Void one completed sale: restore its stock and reverse the
 * credit-ledger debt the sale booked (if any). PIN verification
 * and the audit row are the route's job (they need the approver's
 * identity); this function owns only the sale + stock + ledger
 * writes. The reason is required (Candela C5) and is recorded on
 * the sale header.
 */
export async function voidRetailSale(
  client: PoolClient,
  saleId: string,
  reason: string,
  actor?: VoidActorStamp,
): Promise<VoidRetailSaleOutcome> {
  const saleRes = await client.query(
    "SELECT id, tenant_id, branch_id, customer_id, status, payment_method, total_paisa, amount_received_paisa, return_offset_paisa, split_legs, counter_no, cashier_user_id, returned_refund_paisa FROM retail_sales WHERE id = $1 FOR UPDATE",
    [saleId],
  );
  const sale = saleRes.rows[0];
  if (!sale) return { error: "Sale not found", status: 404 };
  if (sale.status === "void") {
    return { error: "This sale has already been voided", status: 400 };
  }
  if (sale.status !== "completed") {
    return { error: "Only a completed sale can be voided", status: 400 };
  }

  // The sale's FEFO record: every batch quantity it deducted.
  // Quantities are summed per batch in integer milli-units — the
  // same batch can appear under several items of one sale, and
  // fractional (weighted) quantities must not drift.
  const batchRes = await client.query(
    `SELECT rsb.batch_id AS batch_id, rsb.qty AS qty,
            COALESCE((SELECT SUM(rb.qty)
                        FROM retail_sale_return_batches rb
                        JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
                       WHERE ri.sale_item_id = rsb.sale_item_id
                         AND rb.batch_id = rsb.batch_id), 0) AS returned_qty
       FROM retail_sale_batches rsb
       JOIN retail_sale_items rsi ON rsi.id = rsb.sale_item_id
      WHERE rsi.sale_id = $1
      ORDER BY rsb.batch_id`,
    [saleId],
  );
  const milliByBatch = new Map<string, number>();
  for (const r of batchRes.rows) {
    const batchId = r.batch_id as string;
    // (C5) A partial return already put part of this batch back —
    // restore only what is still out.
    const remainingMilli = Math.max(
      Math.round(num(r.qty) * 1000) - Math.round(num(r.returned_qty) * 1000),
      0,
    );
    milliByBatch.set(
      batchId,
      (milliByBatch.get(batchId) ?? 0) + remainingMilli,
    );
  }
  // Restore in batch-id order (the read above sorted by it), so
  // concurrent voids lock stock_batches rows in a consistent order.
  let restoredMilli = 0;
  for (const [batchId, milli] of milliByBatch) {
    if (milli <= 0) continue;
    await client.query(
      `UPDATE stock_batches
          SET qty_on_hand = qty_on_hand + $2, updated_at = now()
        WHERE id = $1`,
      [batchId, milli / 1000],
    );
    restoredMilli += milli;
  }

  // (248, mix3 A) Stamp the paying drawer + the exact cash
  // refund in the same update that flips the status, so no
  // void can exist without its refund partition facts. No actor
  // (legacy callers/tests) stamps the sale's own counter/branch
  // — same-drawer, figures exactly as before.
  const voidCashRefund = voidCashRefundPaisa({
    payment_method: sale.payment_method as string,
    total_paisa: num(sale.total_paisa),
    amount_received_paisa:
      sale.amount_received_paisa === null ||
      sale.amount_received_paisa === undefined
        ? undefined
        : num(sale.amount_received_paisa),
    return_offset_paisa: num(sale.return_offset_paisa ?? 0),
    returned_refund_paisa: num(sale.returned_refund_paisa),
    split_legs: splitLegsFromStored(sale.split_legs),
  });
  await client.query(
    `UPDATE retail_sales SET status = 'void', void_reason = $2, updated_at = now(),
            voided_at = now(), voided_by = $3,
            void_till_counter_no = $4, void_branch_id = $5,
            void_cash_refund_paisa = $6
      WHERE id = $1`,
    [
      saleId,
      reason,
      actor?.userId ?? null,
      actor?.tillCounterNo ?? num(sale.counter_no),
      actor?.branchId ?? (sale.branch_id as string | null) ?? null,
      voidCashRefund,
    ],
  );

  // Credit (039): a credit sale booked its whole total on the
  // ledger, a partial sale its remainder — both as kind='credit_sale'
  // rows linked to this sale (lib/retail-sale-store.ts). Reverse
  // exactly that amount here, in the same transaction, or the
  // customer keeps owing money for a sale that no longer exists.
  // The reversal is a kind='adjustment' row of the negative amount:
  // payments are stored negative the same way
  // (lib/retail-credit-store.ts), and computeAging consumes negative
  // amounts FIFO-oldest-first, so the outstanding drops by exactly
  // the sale's debt and the ledger still reads plainly. A payment
  // the customer made against this sale in the meantime is a
  // separate ledger row and stays as it is — the void reverses the
  // sale's debt, not the customer's payments.
  let creditReversedPaisa = 0;
  const customerId = sale.customer_id as string | null;
  if (customerId) {
    const creditRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS credit_amount
         FROM credit_transactions
        WHERE sale_id = $1 AND kind = 'credit_sale'`,
      [saleId],
    );
    const creditAmount = num(creditRes.rows[0]?.credit_amount);
    // (C5) After a partial return only the REMAINDER of the debt
    // is reversed: the sale-linked adjustments are the returns'
    // credit reversals (negative), and the returns' cash refunds
    // (returned_refund_paisa on the header) are cash that already
    // left the till — not debt any more. Without both subtractions
    // a void after a return would double-reverse.
    const adjRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS reversed
         FROM credit_transactions
        WHERE sale_id = $1 AND kind = 'adjustment'`,
      [saleId],
    );
    const alreadyReversed = Math.min(num(adjRes.rows[0]?.reversed), 0);
    const refundedCash = num(sale.returned_refund_paisa);
    const remainder = Math.max(
      creditAmount + alreadyReversed - refundedCash,
      0,
    );
    if (remainder > 0) {
      await client.query(
        `INSERT INTO credit_transactions
           (tenant_id, customer_id, kind, amount_paisa, sale_id, note, created_by)
         VALUES ($1, $2, 'adjustment', $3, $4, $5, $6)`,
        [
          sale.tenant_id,
          customerId,
          -remainder,
          saleId,
          "Bill voided — amount removed from customer balance",
          sale.cashier_user_id,
        ],
      );
      creditReversedPaisa = remainder;
    }
  }

  // Loyalty (063, DoE money train A): a void is the exact inverse
  // of the sale — the points the sale EARNED come back off the
  // customer's balance, in the same transaction. The earn rows are
  // linked to the sale, so the reversal is exactly what this sale
  // earned, less any part already reversed (a void runs once per
  // sale, so that is normally zero). The claw is clamped at the
  // customer's LIVE balance: points the customer already spent are
  // not clawed, the balance never goes below zero, and a sale that
  // earned nothing — or a customer who spent it all — writes no
  // ledger row.
  //
  // (DoE combined) The points the customer REDEEMED on the sale
  // come back in FULL, in the same transaction: the sale no longer
  // exists, so nothing the customer spent on it stays spent — the
  // desi void does the same. Unlike the earn claw there is no
  // balance clamp (this is a credit, never a debit), and a partial
  // line return never touches loyalty (it only reads
  // loyalty_redeem_paisa for the refund split), so the full return
  // can never double-return through a return. The already-returned
  // check is only a guard against a double run.
  let loyaltyPointsReversed = 0;
  let loyaltyPointsReturned = 0;
  if (customerId) {
    const earnRes = await client.query(
      `SELECT COALESCE(SUM(points), 0) AS earned
         FROM retail_loyalty_transactions
        WHERE sale_id = $1 AND type = 'earn'`,
      [saleId],
    );
    const earned = num(earnRes.rows[0]?.earned);
    if (earned > 0) {
      const reversedRes = await client.query(
        `SELECT COALESCE(SUM(-points), 0) AS reversed
           FROM retail_loyalty_transactions
          WHERE sale_id = $1 AND type = 'adjust' AND points < 0`,
        [saleId],
      );
      const alreadyReversed = num(reversedRes.rows[0]?.reversed);
      const toReverse = Math.max(earned - alreadyReversed, 0);
      if (toReverse > 0) {
        const balance = await fetchLoyaltyBalance(client, customerId);
        const claw = Math.min(toReverse, Math.max(balance, 0));
        if (claw > 0) {
          await insertLoyaltyTx(client, {
            tenantId: sale.tenant_id as string,
            customerId,
            saleId,
            type: "adjust",
            points: -claw,
            paisaValue: 0,
            createdBy: sale.cashier_user_id as string,
          });
          loyaltyPointsReversed = claw;
        }
      }
    }
  }

  // (DoE combined) Redeemed points come back in full — see the
  // note above the earn block. The redeem rows are linked to the
  // sale, so the return is exactly what this sale redeemed, less
  // any part already returned (a void runs once per sale, so that
  // is normally zero).
  if (customerId) {
    const redeemRes = await client.query(
      `SELECT COALESCE(SUM(-points), 0) AS redeemed
         FROM retail_loyalty_transactions
        WHERE sale_id = $1 AND type = 'redeem'`,
      [saleId],
    );
    const redeemed = num(redeemRes.rows[0]?.redeemed);
    if (redeemed > 0) {
      const returnedRes = await client.query(
        `SELECT COALESCE(SUM(points), 0) AS returned
           FROM retail_loyalty_transactions
          WHERE sale_id = $1 AND type = 'adjust' AND points > 0`,
        [saleId],
      );
      const alreadyReturned = num(returnedRes.rows[0]?.returned);
      const toReturn = Math.max(redeemed - alreadyReturned, 0);
      if (toReturn > 0) {
        await insertLoyaltyTx(client, {
          tenantId: sale.tenant_id as string,
          customerId,
          saleId,
          type: "adjust",
          points: toReturn,
          paisaValue: 0,
          createdBy: sale.cashier_user_id as string,
        });
        loyaltyPointsReturned = toReturn;
      }
    }
  }

  return {
    saleId,
    totalPaisa: num(sale.total_paisa),
    counterNo: num(sale.counter_no),
    cashierUserId: sale.cashier_user_id as string,
    restoredBatches: milliByBatch.size,
    restoredQty: restoredMilli / 1000,
    creditReversedPaisa,
    loyaltyPointsReversed,
    loyaltyPointsReturned,
    voidCashRefundPaisa: voidCashRefund,
    branchId: (sale.branch_id as string | null) ?? null,
  };
}
