// Mixed sale+return on one invoice (Candela completion T6,
// Candela L1) — the orchestrator. Runs inside the caller's
// withTenant transaction, so the new sale, the return records,
// the stock restore and the khata reversal are one atomic fact:
// any refusal below returns a plain outcome value with NOTHING
// written (the sale store's own rule — it writes nothing before
// every check has passed — is preserved by planning the return
// BEFORE the sale is created).
//
// Order inside the transaction:
//   1. Idempotency: a client_ref this tenant already has
//      returns the ORIGINAL sale (flagged duplicate) before
//      any return work — a retried offline mixed bill can
//      never double-return (the returns are already recorded;
//      re-validating them would rightly fail).
//   2. Plan the return (planMixedReturn): lock the original
//      sale, validate the lines, compute the refund value and
//      the khata reversal. No writes.
//   3. Create the sale with the mixed figures: it settles only
//      the NET payable (sale total − netted) and stores the
//      return totals on its row.
//   4. Record the return (createSaleReturn) linked to the new
//      sale, with the settlement the plan + sale agreed on:
//      khata reversal first, then netted, then cash back.
//      Stock goes back to the original batches exactly as a
//      standalone return does.
// A bill with no returns never reaches this file — the route
// calls createRetailSale directly, exactly as before.
import type { PoolClient } from "pg";
import type { RetailSaleInput, SyncSnapshot } from "./retail-sale.ts";
import {
  computeMixedSplit,
  type BillReturnGroup,
  type MixedReturnGroup,
} from "./retail-mixed-sale.ts";
import {
  createRetailSale,
  fetchRetailSale,
  lockRetailSaleClientRef,
  type CreateSaleOutcome,
} from "./retail-sale-store.ts";
import {
  createManualReturn,
  createSaleReturn,
  planManualReturn,
  planMixedReturn,
  type CreateManualReturnOutcome,
  type CreateSaleReturnOutcome,
} from "./retail-sale-return-store.ts";

export type CreateMixedSaleOutcome =
  | {
      sale: Record<string, unknown>;
      negativeStock?: Extract<CreateSaleOutcome, { sale: unknown }>["negativeStock"];
      mixed: ReturnType<typeof computeMixedSplit>;
      /** The recorded return (its number, split and lines) —
       *  the counter shapes the mixed receipt from it. */
      ret: Extract<CreateSaleReturnOutcome, { returnId: string }>;
    }
  | {
      sale: Record<string, unknown>;
      duplicate: true;
      /** Declared-absent so this branch unions cleanly with
       *  CreateSaleOutcome at the route (a replay settled
       *  nothing new). */
      negativeStock?: undefined;
      mixed?: undefined;
      ret?: undefined;
    }
  | { error: string; status: number; code?: string; shortPaisa?: number; overPaisa?: number; totalPaisa?: number; receivedPaisa?: number };

/**
 * Create a mixed bill: a new sale carrying return lines from
 * one completed bill. `returns` is the single original-bill
 * group (plan §1.11: return lines reference a completed bill's
 * lines — a return without its original bill is NOT offered;
 * the standalone return flow has the same rule).
 */
export async function createMixedSale(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string,
  input: RetailSaleInput,
  returns: MixedReturnGroup,
  opts?: {
    cashierRole?: string | null;
    requireOpenSession?: boolean;
    syncReplay?: SyncSnapshot;
  },
): Promise<CreateMixedSaleOutcome> {
  // 1. Idempotency first (066): the same client_ref returns the
  // original sale — the returns riding it were recorded with
  // it, so nothing may run again.
  if (input.clientRef) {
    await lockRetailSaleClientRef(client, tenantId, input.clientRef);
    const existing = await client.query(
      "SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1",
      [input.clientRef],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      const sale = await fetchRetailSale(client, existing.rows[0].id as string);
      if (sale) return { sale: { ...sale, duplicate: true }, duplicate: true };
    }
  }

  // 2. Plan the return — locks the original sale, validates,
  // computes. An error here refuses the whole bill with
  // nothing written.
  const plan = await planMixedReturn(client, {
    saleId: returns.saleId,
    lines: returns.lines,
    billCustomerId: input.customerId,
    syncReplayCreditReversedPaisa:
      opts?.syncReplay?.returnCreditReversedPaisa,
  });
  if ("error" in plan) return plan;
  if (opts?.syncReplay && plan.totalPaisa !== opts.syncReplay.returnTotalPaisa) {
    return {
      error: "Offline bill return total does not tie — bill parked for checking",
      status: 422,
    };
  }

  // 3. Create the sale. It settles the net payable and stores
  // the return totals; its own checks (stock, credit limit
  // against the post-reversal outstanding, tenders) all run
  // before any write, exactly as a plain sale.
  const saleOutcome = await createRetailSale(client, tenantId, cashierUserId, input, {
    cashierRole: opts?.cashierRole ?? null,
    requireOpenSession: opts?.requireOpenSession,
    syncReplay: opts?.syncReplay,
    mixedReturn: {
      returnTotalPaisa: plan.totalPaisa,
      creditReversedPaisa: plan.creditReversedPaisa,
    },
  });
  if ("error" in saleOutcome) return saleOutcome;
  // Defensive: createRetailSale re-checks idempotency itself —
  // a duplicate here means a concurrent first attempt landed
  // between step 1 and now; its returns are already recorded.
  if (saleOutcome.sale.duplicate === true) {
    return { sale: saleOutcome.sale, duplicate: true };
  }
  const mixed = saleOutcome.mixed;
  if (!mixed) {
    // Unreachable: mixedReturn was passed. Fail closed rather
    // than record a return against figures nobody agreed on.
    return { error: "The mixed bill could not be completed", status: 500 };
  }

  // 4. Record the return against the original bill, linked to
  // the new sale, with the settlement both sides agreed on.
  const retOutcome = await createSaleReturn(client, {
    saleId: returns.saleId,
    reason: returns.reason,
    lines: returns.lines,
    createdBy: cashierUserId,
    newSaleId: saleOutcome.sale.id as string,
    splitOverride: {
      creditReversedPaisa: mixed.creditReversedPaisa,
      nettedPaisa: mixed.nettedPaisa,
    },
    syncReplay: !!opts?.syncReplay,
  });
  if ("error" in retOutcome) {
    // The sale above was written in THIS transaction — the
    // caller must roll back. Returning the error as a value
    // would let the route commit the sale without its return,
    // so throw: withTenant rolls the whole bill back. (The
    // plan already validated under the same lock, so this is
    // a should-never-happen guard, not a flow.)
    throw new Error(
      `Mixed return recording failed after the sale was created: ${retOutcome.error}`,
    );
  }

  // The response sale carries the linked return (with the
  // original lines' names and prices) so the counter shapes
  // the mixed receipt from the response alone — the same shape
  // a reprint reads back through fetchRetailSale.
  const fetched = await fetchRetailSale(client, saleOutcome.sale.id as string);
  const saleWithReturns = {
    ...saleOutcome.sale,
    ...(fetched && "mixed_returns" in fetched
      ? { mixed_returns: fetched.mixed_returns }
      : {}),
  };

  return {
    sale: saleWithReturns,
    ...(saleOutcome.negativeStock
      ? { negativeStock: saleOutcome.negativeStock }
      : {}),
    mixed,
    ret: retOutcome,
  };
}

// ----------------------------------------------------------------------------
// (Dec 3, owner order) Bill returns — the negative-quantity lines
// typed into the counter grid ride the bill as a bill-less manual
// return (192) linked to the new sale. Same orchestration as
// createMixedSale, with planManualReturn / createManualReturn in
// place of the bill-referenced pair: idempotency first, plan (no
// writes), create the sale settling only the net payable, then
// record the return with the agreed split (khata first, netted,
// cash back) — stock into the newest batch, exactly as a
// standalone manual return restores it. A return-only bill is a
// zero-total sale carrying the return; the cash refund is the
// return value the bill could not absorb.
// ----------------------------------------------------------------------------

export type CreateBillReturnSaleOutcome =
  | {
      sale: Record<string, unknown>;
      negativeStock?: Extract<CreateSaleOutcome, { sale: unknown }>["negativeStock"];
      mixed: ReturnType<typeof computeMixedSplit>;
      /** The recorded return (its number, split and lines) —
       *  the counter shapes the mixed receipt from it. */
      ret: Extract<CreateManualReturnOutcome, { returnId: string }>;
    }
  | {
      sale: Record<string, unknown>;
      duplicate: true;
      negativeStock?: undefined;
      mixed?: undefined;
      ret?: undefined;
    }
  | { error: string; status: number; code?: string; shortPaisa?: number; overPaisa?: number; totalPaisa?: number; receivedPaisa?: number };

/**
 * Create a bill carrying negative-quantity return lines: a new
 * sale (possibly with no sale lines at all) plus one bill-less
 * return linked to it. The route refuses a body that carries
 * BOTH this group and a T6 `returns` group — one kind of return
 * per bill, so the settlement stays one plain story.
 */
export async function createBillReturnSale(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string,
  input: RetailSaleInput,
  billReturns: BillReturnGroup,
  opts?: {
    cashierRole?: string | null;
    requireOpenSession?: boolean;
    syncReplay?: SyncSnapshot;
  },
): Promise<CreateBillReturnSaleOutcome> {
  // 1. Idempotency first (066): the same client_ref returns the
  // original sale — the returns riding it were recorded with
  // it, so nothing may run again.
  if (input.clientRef) {
    await lockRetailSaleClientRef(client, tenantId, input.clientRef);
    const existing = await client.query(
      "SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1",
      [input.clientRef],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      const sale = await fetchRetailSale(client, existing.rows[0].id as string);
      if (sale) return { sale: { ...sale, duplicate: true }, duplicate: true };
    }
  }

  // 2. Plan the return — gates every line against the catalog,
  // computes the refund value and the khata reversal. An error
  // here refuses the whole bill with nothing written. The bill's
  // own rate gates the lines (a wholesale bill's return line is
  // priced at the wholesale catalog price the bill charges).
  const plan = await planManualReturn(client, {
    tenantId,
    lines: billReturns.lines,
    customerId: input.customerId,
    branchId: input.branchId,
    cashierRole: opts?.cashierRole ?? null,
    rateType: input.rateType === "wholesale" ? "wholesale" : "retail",
    syncReplay: !!opts?.syncReplay,
    syncReplayCreditReversedPaisa:
      opts?.syncReplay?.returnCreditReversedPaisa,
  });
  if ("error" in plan) return plan;
  if (opts?.syncReplay && plan.totalPaisa !== opts.syncReplay.returnTotalPaisa) {
    return {
      error: "Offline bill return total does not tie — bill parked for checking",
      status: 422,
    };
  }

  // 3. Create the sale. It settles the net payable and stores
  // the return totals; its own checks (stock, credit limit
  // against the post-reversal outstanding, tenders) all run
  // before any write, exactly as a plain sale.
  const saleOutcome = await createRetailSale(client, tenantId, cashierUserId, input, {
    cashierRole: opts?.cashierRole ?? null,
    requireOpenSession: opts?.requireOpenSession,
    syncReplay: opts?.syncReplay,
    mixedReturn: {
      returnTotalPaisa: plan.totalPaisa,
      creditReversedPaisa: plan.creditReversedPaisa,
    },
  });
  if ("error" in saleOutcome) return saleOutcome;
  // Defensive: createRetailSale re-checks idempotency itself —
  // a duplicate here means a concurrent first attempt landed
  // between step 1 and now; its returns are already recorded.
  if (saleOutcome.sale.duplicate === true) {
    return { sale: saleOutcome.sale, duplicate: true };
  }
  const mixed = saleOutcome.mixed;
  if (!mixed) {
    // Unreachable: mixedReturn was passed. Fail closed rather
    // than record a return against figures nobody agreed on.
    return { error: "The bill could not be completed", status: 500 };
  }

  // 4. Record the return, linked to the new sale, with the
  // settlement both sides agreed on.
  const retOutcome = await createManualReturn(client, {
    tenantId,
    reason: billReturns.reason,
    lines: billReturns.lines,
    customerId: input.customerId,
    branchId: input.branchId,
    createdBy: cashierUserId,
    cashierRole: opts?.cashierRole ?? null,
    rateType: input.rateType === "wholesale" ? "wholesale" : "retail",
    newSaleId: saleOutcome.sale.id as string,
    splitOverride: {
      creditReversedPaisa: mixed.creditReversedPaisa,
      nettedPaisa: mixed.nettedPaisa,
    },
    syncReplay: !!opts?.syncReplay,
  });
  if ("error" in retOutcome) {
    // The sale above was written in THIS transaction — the
    // caller must roll back (the createMixedSale rule).
    throw new Error(
      `Bill return recording failed after the sale was created: ${retOutcome.error}`,
    );
  }

  // The response sale carries the linked return (with the
  // lines' names and rates) so the counter shapes the mixed
  // receipt from the response alone — the same shape a reprint
  // reads back through fetchRetailSale.
  const fetched = await fetchRetailSale(client, saleOutcome.sale.id as string);
  const saleWithReturns = {
    ...saleOutcome.sale,
    ...(fetched && "mixed_returns" in fetched
      ? { mixed_returns: fetched.mixed_returns }
      : {}),
  };

  return {
    sale: saleWithReturns,
    ...(saleOutcome.negativeStock
      ? { negativeStock: saleOutcome.negativeStock }
      : {}),
    mixed,
    ret: retOutcome,
  };
}
