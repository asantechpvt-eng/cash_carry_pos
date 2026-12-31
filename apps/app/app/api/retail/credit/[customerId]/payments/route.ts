import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  forbidden,
  isUuid,
  notFound,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
  resolveEntryBranchId,
} from "@/lib/branch-stock";
import { resolveCloseBranchId } from "@/lib/retail-cash-counts-store";
import {
  customerExists,
  fetchCustomerLedger,
  fetchOutstanding,
  insertCreditEntry,
} from "@/lib/retail-credit-store";
import { parseCreditAmountPaisa, parsePaymentDate } from "@/lib/retail-credit";
import {
  PAYMENT_METHOD_LABELS,
  parsePaymentMethod,
} from "@/lib/retail-payment-method";
import {
  MoneyJournalError,
  fetchBankBalances,
  journalCustomerReceipt,
  resolvePaymentBankId,
} from "@/lib/retail-money-movement-store";
import { isFailure, reverseJournalEntry } from "@/lib/accounting";
import { pgErrorResponse } from "@/lib/pg-errors";
import {
  closedDrawerBucketError,
  crossBranchMoneyError,
} from "@/lib/retail-drawer-guard-store";
import { currentShiftDate, shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  allocatePayment,
  allocationNoteSuffix,
  outstandingPurchases,
} from "@/lib/retail-payment-allocation";

type Ctx = { params: Promise<{ customerId: string }> };


// POST /api/retail/credit/[customerId]/payments — record money
// received from the customer against their outstanding balance.
// Body: { amountPaisa | amount (rupees), method?, bankId?, note?,
// date?, branchId? }.
//
// (213, owner Dec 9: "Bank sy cash _ nhi horha supplier payment
// krny sy") The method and bank are now REAL money facts, not a
// note: the row stores payment_method + bank_id and a journal is
// posted (Dr Cash-or-Bank / Cr Khata Receivable), so a bank
// receipt increases the bank balance everywhere it is read (A-21,
// A-27, bank balances) and only a cash receipt enters the drawer
// in Shift Close. `date` is the payment's business date (past allowed,
// future refused; absent = today). A payment may not exceed the
// payable. Staff are bound to their own branch (branch lock).
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const amountPaisa = parseCreditAmountPaisa(body);
  if (amountPaisa === null) {
    return badRequest("A payment amount is required (amountPaisa or amount in rupees)");
  }
  const method = parsePaymentMethod(body.method);
  if (method === null) return badRequest("Unknown payment method");
  // (Dec 11, owner) ACC Account is no longer a payment method —
  // owner money goes through a named Head Office account. The
  // parse still recognises the old label so old rows read, but
  // no NEW receipt may use it.
  if (method === "owner_pocket") {
    return badRequest("ACC Account is no longer a payment method — use Cash, Bank Transfer, Card or Cheque, or record it in a Head Office account.");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");
  const capitalPerson = optString(body.capitalPerson, 120);
  if (capitalPerson === undefined) return badRequest("capitalPerson must be a string");
  const parsedDate = parsePaymentDate(body);
  if ("error" in parsedDate) return badRequest(parsedDate.error);
  // Undated = the current shift date (01:30 AM belongs to
  // yesterday's shift), so the journal date, the drawer bucket
  // and the ledger activity all name the same day.
  const entryDate = parsedDate.date ?? currentShiftDate();
  const rawBranch =
    (body as Record<string, unknown>).branchId ??
    (body as Record<string, unknown>).branch_id;

  try {
    const role = await sessionRole(session);
    const outcome = await withTenant(session.tenantId, async (client) => {
      // (Mix4 B) Serialize receipts for one customer: two
      // simultaneous posts both read the same outstanding and
      // both passed the cap, overpaying the customer balance and posting
      // the journal twice. The lock makes the second post
      // re-read the balance the first one left.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `retail-customer-payment:${customerId}`,
      ]);
      const sup = await client.query<{ name: string }>(
        "SELECT name FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [customerId],
      );
      if (!sup.rowCount) {
        return { error: "Customer not found", status: 404 } as const;
      }
      const payable = await fetchOutstanding(client, customerId);
      if (payable <= 0) {
        return {
          error: "This customer has no outstanding balance to pay against.",
          status: 400,
        } as const;
      }
      if (amountPaisa > payable) {
        return {
          error: `Payment of Rs ${(amountPaisa / 100).toLocaleString("en-PK")} is more than the outstanding balance of Rs ${(payable / 100).toLocaleString("en-PK")}.`,
          status: 400,
        } as const;
      }
      const lock = await fetchActorBranchLock(
        client,
        session.tenantId,
        session.userId,
        role,
      );
      const refused = branchLockRefused(
        lock,
        typeof rawBranch === "string" ? rawBranch : null,
      );
      if (refused) return { error: refused, status: 403 } as const;
      const lockedId = lockedBranchId(
        lock,
        typeof rawBranch === "string" ? rawBranch : null,
      );
      if (lockedId !== null) {
        const br = await client.query(
          "SELECT id FROM branches WHERE id = $1 AND is_active = true",
          [lockedId],
        );
        if (!br.rowCount) return { error: "Unknown branch", status: 400 } as const;
      }
      // (Mixfix A2/A4, Dec 17) Ensure the till identity BEFORE
      // the insert (first entry stamped NULL and retro-moved),
      // and never stamp a NULL branch while a branch exists: an
      // owner page payment with no branch picked vanished from
      // every branch drawer. Session branch -> user branch ->
      // main branch, like the cash-movements fix.
      const tillCounterNo = await ensureTillCounterNo(
        client,
        session.tenantId,
        session.userId,
      );
      const branch = {
        branchId: resolveEntryBranchId({
          lockedBranchId: lockedId,
          sessionBranchId:
            lockedId === null && tillCounterNo !== null
              ? await resolveCloseBranchId(
                  client,
                  session.tenantId,
                  entryDate,
                  tillCounterNo,
                )
              : null,
          userBranchId: lock.userBranchId,
          mainBranchId: lock.mainBranchId,
        }),
      };
      const bank = await resolvePaymentBankId(
        client,
        method,
        (body as Record<string, unknown>).bankId ??
          (body as Record<string, unknown>).bank_id,
      );
      if ("error" in bank) {
        return { error: bank.error, status: 400 } as const;
      }
      // (Mix4 B) A cash receipt dated into an already-counted
      // session rewrites that closed day's drawer — the same
      // retro edit the delete guard refuses. Re-open first.
      if (method === "cash") {
        const closedError = await closedDrawerBucketError(client, {
          businessDate: parsedDate.date ?? currentShiftDate(),
          counterNo: tillCounterNo,
          branchId: branch.branchId,
        });
        if (closedError) return { error: closedError, status: 409 } as const;
      }
      const ledgerBefore = await fetchCustomerLedger(client, customerId);
      const allocations = allocatePayment(
        outstandingPurchases(
          (ledgerBefore?.entries ?? []).map((e) => ({
            ...e,
            ref: e.kind === "opening" ? "Opening balance" : e.kind === "adjustment" ? "Adjustment" : `Bill ${((e.created_at as unknown) instanceof Date ? (e.created_at as unknown as Date).toISOString() : String(e.created_at)).slice(0, 10)}`,
          })),
          ["credit_sale", "opening", "adjustment"],
          ["payment", "adjustment"],
        ),
        amountPaisa,
      );
      const entryNote =
        [
          `Payment by ${PAYMENT_METHOD_LABELS[method]}${bank.bankName ? ` — ${bank.bankName}` : ""}`,
          allocationNoteSuffix(allocations) || null,
          note,
        ]
          .filter(Boolean)
          .join(" — ") || null;
      const next = await insertCreditEntry(client, {
        tenantId: session.tenantId,
        customerId,
        kind: "payment",
        amountPaisa: -amountPaisa,
        note: entryNote,
        createdBy: session.userId,
        branchId: branch.branchId,
        createdAt: parsedDate.createdAt,
        paymentMethod: method,
        capitalPerson: null,
        bankId: bank.bankId,
        tillCounterNo,
      });
      const journal = await journalCustomerReceipt(client, session, {
        txId: next.id,
        customerName: sup.rows[0].name,
        method,
        bankName: bank.bankName,
        capitalPerson: null,
        amountPaisa,
        entryDate,
        branchId: branch.branchId,
      });
      if (isFailure(journal)) throw new MoneyJournalError(journal);
      await client.query(
        "UPDATE credit_transactions SET journal_entry_id = $2 WHERE id = $1",
        [next.id, journal.journalEntryId],
      );
      await audit(client, session, "retail.credit.payment", "customer", customerId, {
        amount_paisa: amountPaisa,
        outstanding_paisa: next.outstanding_paisa,
        payment_method: method,
        bank_id: bank.bankId,
        bank_name: bank.bankName,
        branch_id: branch.branchId,
        till_counter_no: tillCounterNo,
        ...(parsedDate.date ? { payment_date: parsedDate.date } : {}),
      });
      const bankBalances = await fetchBankBalances(client);
      return {
        tx_id: next.id,
        allocations,
        outstanding_paisa: next.outstanding_paisa,
        payment_method: method,
        bank_id: bank.bankId,
        bank_name: bank.bankName,
        bank_balances: bankBalances,
      } as const;
    });
    if ("error" in outcome) {
      const message = outcome.error ?? "The payment could not be recorded.";
      if (outcome.status === 404) return notFound(message);
      if (outcome.status === 403) return forbidden(message);
      if (outcome.status === 409) return error(409, message);
      return badRequest(message);
    }
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    if (err instanceof MoneyJournalError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/retail/credit/[customerId]/payments?txId=
// — undo one recorded payment exactly: the journal is reversed
// (bank/cash balance restored) and the ledger row removed, so the
// payable returns to what it was. Owner/supervisor only.
export async function DELETE(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
  const txId = new URL(req.url).searchParams.get("txId");
  if (!txId || !isUuid(txId)) return badRequest("txId is required");
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      if (!(await customerExists(client, customerId))) {
        return { error: "Customer not found", status: 404 } as const;
      }
      const shift = await fetchShiftSettings(client);
      const tx = await client.query<{
        amount_paisa: string;
        payment_method: string | null;
        bank_id: string | null;
        journal_entry_id: string | null;
        branch_id: string | null;
        till_counter_no: number | null;
        business_date: string;
      }>(
        `SELECT amount_paisa, payment_method, bank_id, journal_entry_id,
                branch_id, till_counter_no,
                ${shiftDateSql("created_at", shift)}::text AS business_date
           FROM credit_transactions
          WHERE id = $1 AND customer_id = $2 AND kind = 'payment'
          FOR UPDATE`,
        [txId, customerId],
      );
      if (!tx.rowCount) {
        return { error: "Payment not found", status: 404 } as const;
      }
      const row = tx.rows[0];
      // (Mix3 A) Branch lock + closed-session guard: deleting a
      // cash payment after its session was counted rewrote the
      // closed day's drawer hisaab; staff also never touch
      // another branch's money.
      const branchError = await crossBranchMoneyError(client, {
        tenantId: session.tenantId,
        userId: session.userId,
        role: await sessionRole(session),
        entryBranchId: row.branch_id,
      });
      if (branchError) return { error: branchError, status: 403 } as const;
      if ((row.payment_method ?? "cash") === "cash") {
        const closedError = await closedDrawerBucketError(client, {
          businessDate: String(row.business_date).slice(0, 10),
          counterNo: row.till_counter_no,
          branchId: row.branch_id,
        });
        if (closedError) return { error: closedError, status: 409 } as const;
      }
      if (row.journal_entry_id) {
        const reversal = await reverseJournalEntry(
          client,
          session,
          row.journal_entry_id,
          { requirePassword: false, memo: "Customer payment deleted — reversal" },
        );
        if (isFailure(reversal)) throw new MoneyJournalError(reversal);
      }
      await client.query("DELETE FROM credit_transactions WHERE id = $1", [txId]);
      const payable = await fetchOutstanding(client, customerId);
      await audit(client, session, "retail.credit.payment.delete", "customer", customerId, {
        tx_id: txId,
        amount_paisa: Math.abs(Number(row.amount_paisa)),
        payment_method: row.payment_method,
        bank_id: row.bank_id,
        outstanding_paisa: payable,
      });
      return { outstanding_paisa: payable } as const;
    });
    if ("error" in outcome) {
      const message = outcome.error ?? "The payment could not be deleted.";
      if (outcome.status === 404) return notFound(message);
      if (outcome.status === 403) return forbidden(message);
      if (outcome.status === 409) return error(409, message);
      return badRequest(message);
    }
    return NextResponse.json(outcome);
  } catch (err) {
    if (err instanceof MoneyJournalError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
