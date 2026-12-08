import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { parseCashCountBody } from "@/lib/retail-cash-counts";
import { submitCashCount } from "@/lib/retail-cash-counts-store";
import { CashVarianceHitError } from "@/lib/retail-cash-variance-hit-store";
import {
  summarizeDayClose,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
} from "@/lib/retail-day-close";
import { cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import { splitLegsFromStored } from "@/lib/retail-split";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/day-close/close — the easy Day Close button
// (owner Dec 3 ~18:40-18:42: "day close kasy krna" must be
// obvious: count the cash → write it → press Day Close).
//
// It records the close in the SAME table the blind count uses
// (retail_cash_counts, 062) with the counted cash and a snapshot
// of "Cash you should have" (lib/retail-day-close-easy.ts):
//   float + cash sale + money received − expenses − safe drops
// computed here from the same figures the day-close screen shows,
// so the stored variance (counted − expected) always matches the
// difference the cashier saw on screen. The blind-count submit
// (cash-counts POST) is untouched and keeps its own expected
// definition; shops with blind close on keep closing there.
//
// Scope: the close is per counter. Cash sale / float / safe drops
// are that counter's (branch-scoped when a branch is named);
// money received and expenses carry no counter in the data, so
// they are the day's totals — exact for the single-counter shops
// this screen serves.
function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCashCountBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (parsed.input.counted_cash_paisa === null) {
    return badRequest("Write the counted cash amount first, then press Day Close.");
  }
  try {
    const meta = await withTenant(session.tenantId, (client) =>
      fetchReportScopeMeta(client, session.tenantId, session.userId),
    );
    if (
      parsed.input.branch_id !== null &&
      !meta.branches.some((b) => b.id === parsed.input.branch_id && b.is_active)
    ) {
      return badRequest("Unknown branch");
    }
    const role = await sessionRole(session);
    const scoped = resolveReportScope({
      role,
      businessType: meta.businessType,
      userBranchId: meta.userBranchId,
      mainBranchId: meta.mainBranchId,
      userId: session.userId,
      requestedBranchId: parsed.input.branch_id,
      requestedCounterNo: parsed.input.counter_no,
    });
    if ("error" in scoped) return forbidden(scoped.error);
    const effectiveBranchId = scoped.scope.branchId;
    const date = parsed.input.business_date;
    const counterNo = parsed.input.counter_no;

    const outcome = await withTenant(session.tenantId, async (client) => {
      // The day's sales for this counter (branch-scoped when a
      // branch is in scope) — aggregated by the same tested core
      // the day-close screen uses, so the cash-sale figure here
      // is the screen's figure, net of cash refunds.
      const conditions: string[] = [
        "(s.created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date",
        "s.counter_no = $2",
      ];
      const values: unknown[] = [date, counterNo];
      if (effectiveBranchId !== null) {
        values.push(effectiveBranchId);
        conditions.push(`s.branch_id = $${values.length}`);
      }
      const salesRes = await client.query(
        `SELECT s.branch_id, s.counter_no, s.cashier_user_id,
                s.status, s.payment_method,
                s.subtotal_paisa, s.discount_paisa, s.total_paisa,
                s.amount_received_paisa,
                s.returned_paisa, s.returned_refund_paisa,
                s.returned_credit_paisa, s.returned_gross_paisa,
                s.returned_discount_paisa, s.return_offset_paisa,
                s.split_legs
           FROM retail_sales s
          WHERE ${conditions.join(" AND ")}`,
        values,
      );
      const rows: DayCloseSaleRow[] = salesRes.rows.map((r) => ({
        branch_id: (r.branch_id as string | null) ?? null,
        branch_name: null,
        counter_no: num(r.counter_no),
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: null,
        status: r.status as string,
        payment_method: r.payment_method as string,
        subtotal_paisa: num(r.subtotal_paisa),
        discount_paisa: num(r.discount_paisa),
        total_paisa: num(r.total_paisa),
        amount_received_paisa: num(r.amount_received_paisa),
        returned_paisa: num(r.returned_paisa),
        returned_refund_paisa: num(r.returned_refund_paisa),
        returned_credit_paisa: num(r.returned_credit_paisa),
        returned_gross_paisa: num(r.returned_gross_paisa),
        returned_discount_paisa: num(r.returned_discount_paisa),
        return_offset_paisa: num(r.return_offset_paisa),
        // Split legs attribute to their own tenders (175) — the
        // screen's summary does this too, so a split bill's cash
        // leg counts in expected cash here exactly as on screen.
        split_legs: splitLegsFromStored(r.split_legs),
      }));
      // Manual (bill-less) returns net out of expected cash the
      // same way the screen's summary does (day-close GET passes
      // them to summarizeDayClose in the un-narrowed view) — so
      // the stored expected always equals the "Cash you should
      // have" the cashier saw. They carry no branch/counter, so
      // they are included only when no branch is in scope.
      let manualReturns: DayCloseManualReturnRow[] = [];
      if (effectiveBranchId === null) {
        const mrRes = await client.query(
          `SELECT r.created_by AS cashier_user_id,
                  u.full_name AS cashier_name,
                  r.total_paisa, r.refund_paisa
             FROM retail_sale_returns r
             LEFT JOIN users u ON u.id = r.created_by
            WHERE r.sale_id IS NULL
              AND (r.created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
          [date],
        );
        manualReturns = mrRes.rows.map((r) => ({
          cashier_user_id: r.cashier_user_id as string,
          cashier_name: (r.cashier_name as string | null) ?? null,
          total_paisa: num(r.total_paisa),
          refund_paisa: num(r.refund_paisa),
        }));
      }
      const cashSalePaisa = summarizeDayClose(rows, manualReturns).consolidated.cash_paisa;

      // Money received today: customer khata payments (stored
      // negative in credit_transactions — 039).
      const receivedRes = await client.query(
        `SELECT COALESCE(-SUM(amount_paisa), 0) AS received
           FROM credit_transactions
          WHERE kind = 'payment'
            AND (created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
        [date],
      );
      const moneyReceivedPaisa = num(receivedRes.rows[0]?.received);

      // Expenses today (active only), branch-scoped when in scope.
      // (207) Cash Shortage hits excluded — the shortage expense
      // is the variance itself; including it would lower expected
      // cash by the short amount on every re-save.
      const expConditions: string[] = [
        "expense_date = $1::date",
        "status = 'active'",
        "source_cash_count_id IS NULL",
      ];
      const expValues: unknown[] = [date];
      if (effectiveBranchId !== null) {
        expValues.push(effectiveBranchId);
        expConditions.push(`branch_id = $${expValues.length}`);
      }
      const expRes = await client.query(
        `SELECT COALESCE(SUM(amount_paisa), 0) AS total
           FROM expenses WHERE ${expConditions.join(" AND ")}`,
        expValues,
      );
      const expensesPaisa = num(expRes.rows[0]?.total);

      // Safe drops for this counter/day (branch-scoped as above).
      const dropConditions: string[] = [
        "kind = 'safe_drop'",
        "counter_no = $2",
        "business_date = $1::date",
      ];
      const dropValues: unknown[] = [date, counterNo];
      if (effectiveBranchId !== null) {
        dropValues.push(effectiveBranchId);
        dropConditions.push(`branch_id = $${dropValues.length}`);
      }
      const dropRes = await client.query(
        `SELECT COALESCE(SUM(amount_paisa), 0) AS drops
           FROM retail_cash_movements WHERE ${dropConditions.join(" AND ")}`,
        dropValues,
      );
      const safeDropsPaisa = num(dropRes.rows[0]?.drops);

      // Float: the recorded opening float for this counter/day
      // (a float-only count row), else what the body carries.
      const floatRes = await client.query(
        `SELECT float_paisa FROM retail_cash_counts
          WHERE business_date = $1::date AND counter_no = $2
            AND branch_id IS NOT DISTINCT FROM $3
          ORDER BY created_at DESC LIMIT 1`,
        [date, counterNo, effectiveBranchId],
      );
      const recordedFloat = floatRes.rowCount ? num(floatRes.rows[0].float_paisa) : 0;
      const floatPaisa = parsed.input.float_paisa > 0 ? parsed.input.float_paisa : recordedFloat;

      const expected = cashYouShouldHavePaisa({
        floatPaisa,
        cashSalePaisa,
        moneyReceivedPaisa,
        expensesPaisa,
        safeDropsPaisa,
      });

      const count = await submitCashCount(
        client,
        session.tenantId,
        session.userId,
        { ...parsed.input, branch_id: effectiveBranchId, float_paisa: floatPaisa },
        expected,
      );
      await audit(client, session, "retail.day_close.close", "retail_cash_count", count.id as string, {
        counter_no: counterNo,
        business_date: date,
        branch_id: effectiveBranchId,
        counted_cash_paisa: parsed.input.counted_cash_paisa,
        expected_cash_paisa: expected,
      });
      return {
        count,
        figures: {
          float_paisa: floatPaisa,
          cash_sale_paisa: cashSalePaisa,
          money_received_paisa: moneyReceivedPaisa,
          expenses_paisa: expensesPaisa,
          safe_drops_paisa: safeDropsPaisa,
          cash_you_should_have_paisa: expected,
        },
      };
    });
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    // (207) A closed month/period refuses the cash short/extra
    // hit — surface its plain message, never a bare 500.
    if (err instanceof CashVarianceHitError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
