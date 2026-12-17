import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { isFailure } from "@/lib/accounting";
import { priceToPaisa } from "@/lib/money";
import {
  createRetailExpense,
  fetchExpenseFormOptions,
  fetchExpenseHeads,
  fetchManualExpenseTotalPaisa,
  fetchRetailExpenses,
} from "@/lib/retail-expenses-store";
import {
  EXPENSE_FILTER_LABELS,
  isExpenseFilter,
  resolveExpenseFilterRange,
  validateExpenseForm,
  type ExpenseFilter,
} from "@/lib/retail-expenses";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { resolveBoundBranch } from "@/lib/retail-report-route";

// GET /api/retail/expenses?filter=<preset> — the retail Expenses
// page's list (Xona full-parity, Nov 2026): the shop's MANUAL
// expenses for one of the 8 date-filter presets. Owner/supervisor
// only, gated on retail_counter (035 business-type gate first).
// Same source and same definition as the dashboard TOTAL EXPENSE
// KPI: active manual expenses (AUTO categories excluded), so the
// page's This Month total equals the dashboard's month total.
// Defaults to All. Voided rows stay listed for the audit trail
// but are excluded from the totals — the books keep the trail
// and P&L comes from the journal, where a void nets to zero.
//
// POST /api/retail/expenses — { name, amount|amountPaisa,
// expenseDate }: create one manual expense from the page's
// 3-field form. Same roles. The row lands in the shared
// `expenses` table with the same journal as an
// accounting-created expense (Dr "Other" / Cr Cash); see
// lib/retail-expenses-store.ts createRetailExpense. A date
// inside a closed month is a loud 409 PERIOD_CLOSED.
const ROLES = ["owner", "supervisor"] as const;

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "expenses");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "expenses");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  // (Dec 12, 2026) Head creation is owner/supervisor-only
  // (accounts gate) — a cashier on the till must not be offered a
  // "+ Create Head" button that can only fail 403.
  const role = await sessionRole(session);
  const can_create_head = role === "owner" || role === "supervisor";
  // (Dec 15, owner) Expense category owner/admin (owner +
  // supervisor) bana sakte hain; cashier select-only.
  const is_owner = role === "owner" || role === "supervisor";
  // (223) Till Expense popup needs only the form options (heads /
  // banks / branches) — not the whole expense list.
  if (params.get("options") === "1") {
    const options = await withTenant(session.tenantId, async (client) => {
      const expense_heads = await fetchExpenseHeads(client, session.tenantId);
      const form = await fetchExpenseFormOptions(client);
      return { expense_heads, ...form };
    });
    return NextResponse.json({ ...options, can_create_head });
  }
  const rawFilter = params.get("filter") ?? "all";
  if (!isExpenseFilter(rawFilter)) {
    return badRequest(
      "filter must be one of: all, today, yesterday, last7, thisMonth, lastMonth, thisYear, lastYear",
    );
  }
  const filter: ExpenseFilter = rawFilter;
  // (Mix4 B) Branch scope like every ledger: staff see only
  // their own branch's expenses — the list and the This Month
  // total were chain-wide for any expenses-ticked counter.
  const branch = await resolveBoundBranch(session, params.get("branch"));
  if ("denied" in branch) return branch.denied;
  const today = currentShiftDate();
  const range = resolveExpenseFilterRange(filter, today);
  // "all" is unbounded: the widest range the table can hold.
  const from = range.from ?? "2000-01-01";
  const to = range.to ?? today;

  const { expenses, by_category, total_paisa, this_month_total_paisa, expense_heads, banks, branches } =
    await withTenant(session.tenantId, async (client) => {
      const list = await fetchRetailExpenses(client, {
        from,
        to,
        manualOnly: true,
        branchId: branch.branchId,
      });
      const expense_heads = await fetchExpenseHeads(
        client,
        session.tenantId,
      );
      const options = await fetchExpenseFormOptions(client);
      // (Dec 12, owner: premium page) the This Month card must
      // hold the dashboard TOTAL EXPENSE KPI's figure whatever
      // the current filter is — one direct SUM, same definition.
      const this_month_total_paisa = await fetchManualExpenseTotalPaisa(
        client,
        { from: today.slice(0, 8) + "01", to: today, branchId: branch.branchId },
      );
      return { ...list, expense_heads, ...options, this_month_total_paisa };
    });

  return NextResponse.json({
    filter,
    filterLabel: EXPENSE_FILTER_LABELS[filter],
    from,
    to,
    expenses,
    by_category,
    expense_heads,
    banks,
    branches,
    can_create_head,
    is_owner,
    total_paisa,
    this_month_total_paisa,
    branch_filter: branch.branchId ?? "all",
    count: expenses.length,
  });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "expenses");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "expenses");
  if (permDenied) return permDenied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const accountHeadId =
    typeof body.accountHeadId === "string" && body.accountHeadId
      ? body.accountHeadId
      : null;
  const today = todayInTenantTz();
  const errors = validateExpenseForm(
    {
      // With a head selected the detail is optional — the head
      // itself says what the expense was for.
      name:
        typeof body.name === "string" && body.name.trim()
          ? body.name
          : accountHeadId
            ? "Expense"
            : "",
      amount:
        body.amount !== undefined && body.amount !== null
          ? (body.amount as string | number)
          : (body.amountPaisa as string | number | undefined) ?? "",
      date: typeof body.expenseDate === "string" ? body.expenseDate : "",
    },
    today,
  );
  const firstError = errors.name ?? errors.amount ?? errors.date;
  if (firstError) return badRequest(firstError);
  const amountPaisa = priceToPaisa({
    price: body.amount,
    pricePaisa: body.amountPaisa,
  });
  if (amountPaisa === null || amountPaisa <= 0) {
    return badRequest("amount must be a positive amount");
  }

  // (Dec 11, owner) ACC Account is no longer a payment method —
  // owner money goes through a named Head Office account.
  if (body.paidFrom === "owner_pocket") {
    return badRequest("ACC Account is no longer a payment method — use Cash, Card or Bank Transfer, or record it in a Head Office account.");
  }

  const result = await withTenant(session.tenantId, (client) =>
    createRetailExpense(client, session, {
      name: typeof body.name === "string" ? body.name.trim() : "",
      paidTo:
        typeof body.paidTo === "string" && body.paidTo.trim()
          ? body.paidTo.trim().slice(0, 120)
          : null,
      amountPaisa,
      // Shift date, not calendar date (mix audit Dec 17): an
      // expense at 01:30 AM belongs to yesterday's shift drawer,
      // same as a supplier payment — never split across days.
      // A deliberately back-dated expense keeps its date.
      expenseDate:
        body.expenseDate === today ? currentShiftDate() : (body.expenseDate as string),
      accountHeadId,
      paidFrom:
        body.paidFrom === "card" || body.paidFrom === "bank" || body.paidFrom === "h_office"
          ? body.paidFrom
          : "cash",
      bankId:
        typeof body.bankId === "string" && body.bankId ? body.bankId : null,
      hOfficeAccountId:
        typeof body.hOfficeAccountId === "string" && body.hOfficeAccountId
          ? body.hOfficeAccountId
          : null,
      branchId:
        typeof body.branchId === "string" && body.branchId
          ? body.branchId
          : null,
    }),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
