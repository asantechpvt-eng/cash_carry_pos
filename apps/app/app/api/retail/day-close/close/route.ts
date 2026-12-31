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
import { requirePermission } from "@/lib/retail-permissions";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { parseCashCountBody } from "@/lib/retail-cash-counts";
import {
  CashCloseGuardError,
  cashCountOriginForRuntime,
  fetchCounterDrawerExpected,
  resolveCloseBranchId,
  submitCashCount,
} from "@/lib/retail-cash-counts-store";
import { CashVarianceHitError } from "@/lib/retail-cash-variance-hit-store";
import { HeldBillsPendingError } from "@/lib/retail-held-receipts";
import { closeDisposition } from "@/lib/retail-day-close-easy";
import {
  MoneyJournalError,
  fetchBankBalances,
  resolvePaymentBankId,
} from "@/lib/retail-money-movement-store";
import { recordCashMovement } from "@/lib/retail-cash-movements-store";
import { isFailure, reverseJournalEntry } from "@/lib/accounting";
import { pgErrorResponse } from "@/lib/pg-errors";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { pickTillCounterNo } from "@/lib/retail-device-counter";

// POST /api/retail/day-close/close — close the counter's session
// (owner Dec 3 easy close; Dec 9 proper manage + session scene).
//
// Figures come from fetchCounterDrawerExpected — the ONE drawer
// definition every surface shares:
//   opening float + cash sale + cash received − cash expenses
//   − cash supplier payments − safe drops − bank deposits taken
// Bank money never enters the drawer figure (213).
//
// Body adds the close disposition: { depositPaisa?, depositBankId? }
// — counted cash splits into bank deposit + cash kept as
// tomorrow's opening float. The deposit is recorded as a linked
// bank_deposit movement (journal Dr Bank / Cr Cash, so bank cash
// moves) and tomorrow's session row is pre-opened float-only with
// the kept amount. A re-close updates that one linked deposit
// (reverse + repost) — never a second deposit, never double-hit.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCashCountBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if (parsed.input.counted_cash_paisa === null) {
    return badRequest("Write the counted cash amount first, then press Shift Close.");
  }
  const counted = parsed.input.counted_cash_paisa;
  const rawDeposit = body.depositPaisa ?? body.deposit_paisa ?? 0;
  if (typeof rawDeposit !== "number" || !Number.isInteger(rawDeposit)) {
    return badRequest("depositPaisa must be a whole amount in paisa");
  }
  const disposition = closeDisposition(counted, rawDeposit);
  if ("error" in disposition) return badRequest(disposition.error);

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
    const identity = await withTenant(session.tenantId, (client) =>
      ensureTillCounterNo(client, session.tenantId, session.userId),
    );
    const counterNo = pickTillCounterNo({
      identityCounterNo: identity,
      requestedCounterNo: parsed.input.counter_no,
      role,
      manageCounter: body.manageCounter === true,
    });

    const outcome = await withTenant(session.tenantId, async (client) => {
      // (Dec 12) Resolve the branch FIRST — before the drawer
      // figures. An owner close with "All branches" resolves to
      // the branch whose session is actually open (main first),
      // so the float + expected come from THAT session's drawer.
      // Resolving only at the row write left expected at 0 (the
      // NULL-scope drawer has no float row) and counted cash
      // showed up as phantom Cash Extra — Rs 100 counted against
      // Rs 0 expected on a no-sale day.
      const branchId =
        effectiveBranchId ??
        (await resolveCloseBranchId(client, session.tenantId, date, counterNo));
      const drawer = await fetchCounterDrawerExpected(
        client,
        date,
        counterNo,
        branchId,
      );
      // (Mixfix A5, Dec 17) The close float must equal the
      // session float — a cashier rewriting it at close made any
      // shortage vanish. Only owner/supervisor may correct it;
      // with no session row the submitted float is the opening
      // declaration.
      const floatCorrectionAllowed =
        role === "owner" || role === "supervisor";
      const floatPaisa =
        drawer.session_exists && !floatCorrectionAllowed
          ? drawer.float_paisa
          : parsed.input.float_paisa > 0
            ? parsed.input.float_paisa
            : drawer.float_paisa;
      const expected = drawer.expected_paisa + (floatPaisa - drawer.float_paisa);

      let depositBankId: string | null = null;
      let depositBankName: string | null = null;
      if (disposition.deposit_paisa > 0) {
        const bank = await resolvePaymentBankId(
          client,
          "bank_transfer",
          body.depositBankId ?? body.deposit_bank_id,
        );
        if ("error" in bank) {
          return { error: bank.error, status: 400 } as const;
        }
        depositBankId = bank.bankId;
        depositBankName = bank.bankName;
      }

      const count = await submitCashCount(
        client,
        session.tenantId,
        session.userId,
        { ...parsed.input, counter_no: counterNo, branch_id: branchId, float_paisa: floatPaisa },
        expected,
        {
          depositPaisa: disposition.deposit_paisa,
          depositBankId,
          nextFloatPaisa: disposition.next_float_paisa,
        },
        {
          floatCorrectionAllowed,
          // (Owner Dec 27, 2026) The previous-shift closing step
          // names the exact stale row on screen — the save must
          // land on THAT row, not the bucket's latest row.
          targetCountId:
            typeof body.countId === "string" && body.countId !== ""
              ? body.countId
              : null,
        },
      );
      const countId = count.id as string;
      // (Dec 12) The close lands on the branch whose session was
      // open — the linked deposit, tomorrow's pre-open and the
      // audit follow that branch, never the unscoped NULL.
      const closedBranchId =
        (count.branch_id as string | null) ?? branchId;

      // Linked close deposit: remove any previous one (re-close)
      // with its journal reversed, then record the new one.
      const prior = await client.query<{
        id: string;
        journal_entry_id: string | null;
      }>(
        `SELECT id, journal_entry_id FROM retail_cash_movements
          WHERE source_cash_count_id = $1 AND kind = 'bank_deposit'`,
        [countId],
      );
      for (const d of prior.rows) {
        if (d.journal_entry_id) {
          const reversal = await reverseJournalEntry(
            client,
            session,
            d.journal_entry_id,
            { requirePassword: false, memo: "Shift Close deposit corrected — reversal" },
          );
          if (isFailure(reversal)) throw new MoneyJournalError(reversal);
        }
        await client.query("DELETE FROM retail_cash_movements WHERE id = $1", [d.id]);
      }
      if (disposition.deposit_paisa > 0) {
        const movement = await recordCashMovement(
          client,
          session.tenantId,
          session.userId,
          {
            kind: "bank_deposit",
            business_date: date,
            counter_no: counterNo,
            branch_id: closedBranchId,
            amount_paisa: disposition.deposit_paisa,
            note: "Shift Close deposit",
            bank_id: depositBankId,
            account_head_id: null,
            new_head_name: null,
            party_name: null,
            payment_method: "cash",
          h_office_account_id: null,
          new_h_office_name: null,
          },
          { session, sourceCashCountId: countId },
        );
        if ("error" in movement) {
          return {
            error: "The bank deposit is more than the cash in the drawer.",
            status: 400,
          } as const;
        }
      }

      // Tomorrow's session pre-opened with the kept float. A
      // re-close must also correct that carried row when it is
      // still untouched (not manually opened, not counted): the
      // first close may have kept Rs 157, then a corrected close
      // deposits Rs 100 and keeps Rs 114 — tomorrow must open at
      // Rs 114, never the stale Rs 157. A session someone actually
      // opened (opened_at set) is never overwritten.
      const tomorrow = new Date(`${date}T12:00:00Z`);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      const tomorrowDate = tomorrow.toISOString().slice(0, 10);
      await client.query(
        `UPDATE retail_cash_counts
            SET float_paisa = $5::bigint, counted_by = $6, updated_at = now()
          WHERE tenant_id = $1
            AND business_date = $4::date AND counter_no = $3::int
            AND branch_id IS NOT DISTINCT FROM $2::uuid
            AND counted_cash_paisa IS NULL
            AND opened_at IS NULL
            AND origin = $7
            AND note = 'Opening float carried from Shift Close'`,
        [
          session.tenantId,
          // The carried row was inserted under the resolved
          // closed branch; binding the unscoped NULL here made a
          // corrected all-branches re-close miss it and tomorrow
          // opened at the stale float (mix audit Dec 17).
          closedBranchId,
          counterNo,
          tomorrowDate,
          disposition.next_float_paisa,
          session.userId,
          cashCountOriginForRuntime(),
        ],
      );
      await client.query(
        `INSERT INTO retail_cash_counts
           (tenant_id, branch_id, counter_no, business_date, float_paisa,
            counted_cash_paisa, counted_by, note, origin)
         SELECT $1,$2::uuid,$3::int,$4::date,$5::bigint,NULL,$6,'Opening float carried from Shift Close',$7
          WHERE NOT EXISTS (
            SELECT 1 FROM retail_cash_counts
             WHERE business_date = $4::date AND counter_no = $3::int
               AND branch_id IS NOT DISTINCT FROM $2::uuid
               AND origin = $7
          )`,
        [
          session.tenantId,
          closedBranchId,
          counterNo,
          tomorrowDate,
          disposition.next_float_paisa,
          session.userId,
          cashCountOriginForRuntime(),
        ],
      );

      await audit(client, session, "retail.day_close.close", "retail_cash_count", countId, {
        counter_no: counterNo,
        business_date: date,
        branch_id: closedBranchId,
        counted_cash_paisa: counted,
        expected_cash_paisa: expected,
        deposit_paisa: disposition.deposit_paisa,
        deposit_bank_id: depositBankId,
        next_float_paisa: disposition.next_float_paisa,
      });
      return {
        count,
        figures: {
          float_paisa: floatPaisa,
          cash_sale_paisa: drawer.cash_sale_paisa,
          money_received_paisa: drawer.money_received_paisa,
          receiving_paisa: drawer.receiving_paisa,
          owner_cash_out_paisa: drawer.owner_cash_out_paisa,
          expenses_paisa: drawer.expenses_paisa,
          supplier_payments_paisa: drawer.supplier_payments_paisa,
          safe_drops_paisa: drawer.safe_drops_paisa,
          bank_deposits_paisa: drawer.bank_deposits_paisa,
          cash_you_should_have_paisa: expected,
          deposit_paisa: disposition.deposit_paisa,
          deposit_bank_id: depositBankId,
          deposit_bank_name: depositBankName,
          next_float_paisa: disposition.next_float_paisa,
        },
        bank_balances: await fetchBankBalances(client),
      } as const;
    });
    if ("error" in outcome) {
      return NextResponse.json(
        { error: outcome.error },
        { status: outcome.status },
      );
    }
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    if (err instanceof CashVarianceHitError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof HeldBillsPendingError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof CashCloseGuardError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof MoneyJournalError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
