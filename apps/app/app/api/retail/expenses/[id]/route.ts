import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { DATE_RE, isFailure } from "@/lib/accounting";
import {
  updateExpense,
  voidExpense,
  type ExpenseRow,
  type PaidFrom,
} from "@/lib/expenses";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";
import { priceToPaisa } from "@/lib/money";
import { sessionRole } from "@/lib/api";
import {
  closedDrawerBucketError,
  crossBranchMoneyError,
  drawerCashOutError,
} from "@/lib/retail-drawer-guard-store";
import { hOfficeBalanceError } from "@/lib/retail-h-office-store";
import { bankBalanceError } from "@/lib/retail-bank-guard-store";

// PUT / DELETE /api/retail/expenses/[id] — the Expenses page's
// Edit and Delete (owner Dec 12, 2026: the premium page must let
// the owner fix a wrong expense and void one, with the books
// reversing — not silently rewriting).
//
// Same gates as the page itself (retail_counter feature, expenses
// module + permission) PLUS owner/supervisor only: a cashier may
// record an expense (POST) but only the owner or a supervisor may
// change or void one — the till-expense cancel precedent. No PIN
// prompt: retail APIs do not use PIN gates (PIN is only the till
// unlock); the role + permission gate is the retail rule here.
//
// PUT edits amount, date, head, note and paid-to only — Paid From
// never changes here. Changing the method would need a different
// credit account (Cash 1000 / Card Clearing 1010 / Bank 1040 /
// Owner's Equity 3000); the honest fix is void + record again,
// and the edit popup says so. The journal path is the shared
// updateExpense: amount/date/head changes reverse the original
// entry and post a fresh one (the books keep both halves), a
// note-only change touches no journal rows. Card reposts credit
// Card Clearing (lib/expenses.ts expenseCreditCode) — the old
// code credited Cash on a card-expense edit.
// DELETE voids: the journal entry is reversed and the row is
// marked voided, never deleted — the trail is the product.
const ROLES = ["owner", "supervisor"] as const;

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

interface RetailExpenseExisting {
  id: string;
  branch_id: string;
  category_id: string;
  account_id: string;
  amount_paisa: number;
  expense_date: string;
  note: string | null;
  status: string;
  paid_from: string;
  paid_to: string | null;
  journal_entry_id: string | null;
  till_counter_no: number | null;
  source_cash_count_id: string | null;
  h_office_account_id: string | null;
  bank_id: string | null;
}

async function loadExpense(
  client: import("pg").PoolClient,
  id: string,
): Promise<RetailExpenseExisting | null> {
  const res = await client.query(
    `SELECT id, branch_id, category_id, account_id, amount_paisa,
            expense_date::text AS expense_date, note, status, paid_from,
            paid_to, journal_entry_id, till_counter_no,
            source_cash_count_id, h_office_account_id, bank_id
       FROM expenses WHERE id = $1`,
    [id],
  );
  return (res.rows[0] as RetailExpenseExisting | undefined) ?? null;
}

function toLibRow(e: RetailExpenseExisting): ExpenseRow {
  return {
    id: e.id,
    branch_id: e.branch_id,
    category_id: e.category_id,
    account_id: e.account_id,
    amount_paisa: e.amount_paisa,
    expense_date: e.expense_date,
    note: e.note,
    status: e.status,
    paid_from: e.paid_from as PaidFrom,
    journal_entry_id: e.journal_entry_id,
  };
}

/**
 * (Mix3 A) Guards for a money-changing edit / void: a system
 * Cash Shortage entry (source_cash_count_id) is owned by the
 * close that made it — manual void/edit would break the
 * variance hit; staff never touch another branch's expense;
 * a cash expense whose session is already counted cannot move
 * until the session is re-opened.
 */
async function expenseMoneyGuard(
  client: import("pg").PoolClient,
  session: NonNullable<Awaited<ReturnType<typeof requireSession>>>,
  existing: RetailExpenseExisting,
): Promise<{ failure: true; status: number; payload: { error: string } } | null> {
  if (existing.source_cash_count_id) {
    return {
      failure: true,
      status: 409,
      payload: {
        error:
          "This is a Cash Shortage entry from Shift Close. Re-open that session and close it again to change it.",
      },
    };
  }
  const branchError = await crossBranchMoneyError(client, {
    tenantId: session.tenantId,
    userId: session.userId,
    role: await sessionRole(session),
    entryBranchId: existing.branch_id,
  });
  if (branchError) {
    return { failure: true, status: 403, payload: { error: branchError } };
  }
  if (existing.paid_from === "cash") {
    const closedError = await closedDrawerBucketError(client, {
      businessDate: String(existing.expense_date).slice(0, 10),
      counterNo: existing.till_counter_no,
      branchId: existing.branch_id,
    });
    if (closedError) {
      return { failure: true, status: 409, payload: { error: closedError } };
    }
  }
  return null;
}

async function gates(session: Awaited<ReturnType<typeof requireSession>>) {
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "expenses");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "expenses");
  if (permDenied) return permDenied;
  const roleDenied = await requireRole(session, ROLES);
  if (roleDenied) return roleDenied;
  return null;
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  const denied = await gates(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid expense id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const today = todayInTenantTz();
  let amountPaisa: number | undefined;
  if (body.amount !== undefined || body.amountPaisa !== undefined) {
    const parsed = priceToPaisa({
      price: body.amount,
      pricePaisa: body.amountPaisa,
    });
    if (parsed === null || parsed <= 0) {
      return badRequest("amount must be a positive amount");
    }
    amountPaisa = parsed;
  }
  let expenseDate: string | undefined;
  if (body.expenseDate !== undefined) {
    if (
      typeof body.expenseDate !== "string" ||
      !DATE_RE.test(body.expenseDate)
    ) {
      return badRequest("expenseDate must be YYYY-MM-DD");
    }
    if (body.expenseDate > today) {
      return badRequest("Expense date cannot be in the future.");
    }
    expenseDate = body.expenseDate;
  }
  let note: string | null | undefined;
  if (body.note !== undefined) {
    const parsed = optString(body.note, 100);
    if (parsed === undefined) {
      return badRequest("note must be a string");
    }
    note = parsed;
  }
  let paidTo: string | null | undefined;
  if (body.paidTo !== undefined) {
    if (body.paidTo === null) {
      paidTo = null;
    } else if (typeof body.paidTo === "string") {
      paidTo = body.paidTo.trim().slice(0, 120) || null;
    } else {
      return badRequest("paidTo must be a string");
    }
  }

  const result = await withTenant(session!.tenantId, async (client) => {
    const existing = await loadExpense(client, id);
    if (!existing) return null;
    if (existing.status !== "active") {
      return {
        failure: true,
        status: 400,
        payload: { error: "A voided expense cannot be edited" },
      } as const;
    }
    let categoryId = existing.category_id;
    let accountId = existing.account_id;
    if (body.accountHeadId !== undefined && body.accountHeadId !== null) {
      if (typeof body.accountHeadId !== "string" || !isUuid(body.accountHeadId)) {
        return {
          failure: true,
          status: 400,
          payload: { error: "accountHeadId is invalid" },
        } as const;
      }
      const head = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM accounts
          WHERE id = $1 AND type = 'expense' AND is_active = true`,
        [body.accountHeadId],
      );
      if (!head.rows[0]) {
        return {
          failure: true,
          status: 400,
          payload: { error: "Select a valid expense head" },
        } as const;
      }
      // Same link the create path builds: the head's name is the
      // category, so the edited expense lands under the new head
      // in the page, A-01 and A-06 alike.
      await client.query(
        `INSERT INTO expense_categories (tenant_id, name, account_id, is_active)
           VALUES ($1, $2, $3, true)
           ON CONFLICT (tenant_id, name)
           DO UPDATE SET account_id = EXCLUDED.account_id, is_active = true`,
        [session!.tenantId, head.rows[0].name, head.rows[0].id],
      );
      const cat = await client.query<{ id: string; account_id: string }>(
        `SELECT id, account_id FROM expense_categories
          WHERE account_id = $1 ORDER BY is_active DESC LIMIT 1`,
        [head.rows[0].id],
      );
      if (!cat.rows[0]) {
        return {
          failure: true,
          status: 400,
          payload: { error: "No expense category found for this head" },
        } as const;
      }
      categoryId = cat.rows[0].id;
      accountId = cat.rows[0].account_id;
    }
    const next = {
      amount_paisa: amountPaisa ?? existing.amount_paisa,
      expense_date: expenseDate ?? String(existing.expense_date).slice(0, 10),
      category_id: categoryId,
      account_id: accountId,
      note: note === undefined ? existing.note : note,
      // Paid From never changes on edit (see header).
      paid_from: existing.paid_from as PaidFrom,
    };
    const moneyChanged =
      next.amount_paisa !== existing.amount_paisa ||
      next.expense_date !== String(existing.expense_date).slice(0, 10) ||
      next.account_id !== existing.account_id;
    if (moneyChanged) {
      const guard = await expenseMoneyGuard(client, session!, existing);
      if (guard) return guard;
      // Moving a cash expense INTO a counted day is the same
      // retro rewrite on the receiving day.
      if (
        existing.paid_from === "cash" &&
        next.expense_date !== String(existing.expense_date).slice(0, 10)
      ) {
        const closedError = await closedDrawerBucketError(client, {
          businessDate: next.expense_date,
          counterNo: existing.till_counter_no,
          branchId: existing.branch_id,
        });
        if (closedError) {
          return {
            failure: true,
            status: 409,
            payload: { error: closedError },
          } as const;
        }
      }
      // (Owner Dec 23, 2026) Same drawer rule as create: an
      // edit may not raise a cash expense past the cash in
      // that counter's drawer (the old amount is already
      // inside the expected figure, so it is added back).
      if (existing.paid_from === "cash") {
        const sameDay =
          next.expense_date === String(existing.expense_date).slice(0, 10);
        const drawerError = await drawerCashOutError(client, {
          businessDate: next.expense_date,
          counterNo: existing.till_counter_no,
          branchId: existing.branch_id,
          amountPaisa: next.amount_paisa,
          alreadyCountedPaisa: sameDay ? existing.amount_paisa : 0,
        });
        if (drawerError) {
          return {
            failure: true,
            status: 400,
            payload: { error: drawerError },
          } as const;
        }
      }
      // (Owner Dec 23, 2026) Same Head Office rule as create:
      // an edit may not raise a Head Office expense past the
      // account's balance (the old amount is already inside
      // the paid-out total, so it is added back).
      if (existing.paid_from === "h_office" && existing.h_office_account_id) {
        const hOfficeError = await hOfficeBalanceError(client, {
          accountId: existing.h_office_account_id,
          amountPaisa: next.amount_paisa,
          alreadyCountedPaisa: existing.amount_paisa,
        });
        if (hOfficeError) {
          return {
            failure: true,
            status: 400,
            payload: { error: hOfficeError },
          } as const;
        }
      }
      // (Owner Dec 23, 2026) Same bank rule as create: an
      // edit may not raise a bank/card expense past that
      // bank's balance (old amount added back). (Dec 24) A
      // card expense runs the check even with no bank_id
      // recorded (no Card Bank row when it was created) —
      // bankId null checks the whole card channel.
      if (
        existing.paid_from === "card" ||
        (existing.paid_from === "bank" && existing.bank_id)
      ) {
        const bankError = await bankBalanceError(client, {
          bankId: existing.bank_id,
          channel: existing.paid_from === "card" ? "card" : "bank",
          amountPaisa: next.amount_paisa,
          alreadyCountedPaisa: existing.amount_paisa,
        });
        if (bankError) {
          return {
            failure: true,
            status: 400,
            payload: { error: bankError },
          } as const;
        }
      }
      // Same closed-month guard as create: an edit may not move
      // money into a closed retail month.
      const retailClosed = await assertRetailMonthOpen(client, next.expense_date);
      if (retailClosed) {
        return {
          failure: true,
          status: 409,
          payload: { error: retailClosed, code: "MONTH_CLOSED" },
        } as const;
      }
    }
    const updated = await updateExpense(client, session!, toLibRow(existing), next);
    if (isFailure(updated)) return updated;
    let paidToOut = existing.paid_to;
    if (paidTo !== undefined && paidTo !== existing.paid_to) {
      await client.query(
        `UPDATE expenses SET paid_to = $2, updated_at = now() WHERE id = $1`,
        [id, paidTo],
      );
      paidToOut = paidTo;
    }
    return { expense: { ...updated.expense, paid_to: paidToOut } };
  });
  if (!result) return notFound("Expense not found");
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  const denied = await gates(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid expense id");
  const result = await withTenant(session!.tenantId, async (client) => {
    const existing = await loadExpense(client, id);
    if (!existing) return null;
    const guard = await expenseMoneyGuard(client, session!, existing);
    if (guard) return guard;
    return voidExpense(client, session!, toLibRow(existing));
  });
  if (!result) return notFound("Expense not found");
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
