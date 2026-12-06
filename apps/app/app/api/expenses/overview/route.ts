import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { DATE_RE } from "@/lib/accounting";
import { tradingDayOf } from "@/lib/notification-kinds";
import {
  combineExpenseTotals,
  dueRecurringDrafts,
  ensureExpenseCategories,
  finalizedSalaries,
  listExpenseCategories,
  manualExpenses,
  stockPurchasesPaisa,
} from "@/lib/expense-management";
import { resolvePnlPeriod, type PnlPreset } from "@/lib/owner-pnl";

// GET /api/expenses/overview?preset=today|week|month|custom&from=&to=&categoryId=
// The Expenses screen's one read: period totals (manual / stock
// purchases AUTO / salaries AUTO — three distinct figures, never
// blended), the manual expense rows, the recurring drafts due, and
// the category list. Roles: owner + accountant ONLY
// (ACCOUNTING_BOOKS_ROLES — the Oct-22 finance privacy lockdown
// removed the supervisor's former read access; the write routes
// were already narrower). PIN-gated like every sibling finance route
// (audit fix, Oct 2026 — Full Audit v2 re-audit F1: this read used
// to answer a login-only session).
//
// Reading seeds the design's starter categories idempotently (the
// same on-read setup the categories GET performs for the chart of
// accounts), so a tenant's first visit completes the setup.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;

  const q = new URL(req.url).searchParams;
  const presetRaw = q.get("preset") ?? "month";
  if (!["today", "week", "month", "custom"].includes(presetRaw)) {
    return badRequest("preset must be today, week, month or custom");
  }
  const preset = presetRaw as PnlPreset;
  let custom: { from: string; to: string } | null = null;
  if (preset === "custom") {
    const from = q.get("from");
    const to = q.get("to");
    if (!from || !DATE_RE.test(from) || !to || !DATE_RE.test(to)) {
      return badRequest("A custom period needs from and to as YYYY-MM-DD");
    }
    if (from > to) return badRequest("from must be on or before to");
    custom = { from, to };
  }
  const categoryId = q.get("categoryId");
  if (categoryId !== null && !isUuid(categoryId)) {
    return badRequest("categoryId is invalid");
  }

  const data = await withTenant(session.tenantId, async (client) => {
    await ensureExpenseCategories(client, session.tenantId);
    const period = await resolvePnlPeriod(client, preset, custom);
    const f = { from: period.from, to: period.to, branchId: null };
    const [manual, salaries, stockPurchases, categories, drafts] =
      await Promise.all([
        manualExpenses(client, { ...f, categoryId }),
        finalizedSalaries(client, period.from, period.to),
        stockPurchasesPaisa(client, f),
        listExpenseCategories(client),
        dueRecurringDrafts(client, tradingDayOf(new Date())),
      ]);
    const totals = combineExpenseTotals({
      manual_paisa: manual.total_paisa,
      stock_purchases_paisa: stockPurchases,
      salaries_paisa: salaries.total_paisa,
    });
    return {
      period,
      totals,
      expenses: manual.rows,
      by_category: manual.by_category,
      salary_sheets: salaries.sheets,
      drafts,
      categories,
      can_write:
        session.role === "owner" || session.role === "accountant",
    };
  });
  return NextResponse.json(data);
}
