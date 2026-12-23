import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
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
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { parseCashMovementBody } from "@/lib/retail-cash-movements";
import {
  fetchCashMovements,
  fetchReceivingHeads,
  recordCashMovement,
} from "@/lib/retail-cash-movements-store";
import {
  fetchCounterDrawerExpected,
  resolveCloseBranchId,
} from "@/lib/retail-cash-counts-store";
import {
  MoneyJournalError,
  journalOwnerCashOutReversal,
  journalReceivingReversal,
} from "@/lib/retail-money-movement-store";
import { isFailure } from "@/lib/accounting";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { currentShiftDate, karachiParts } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { pickTillCounterNo } from "@/lib/retail-device-counter";
import {
  closedDrawerBucketError,
  crossBranchMoneyError,
} from "@/lib/retail-drawer-guard-store";

// GET /api/retail/cash/movements?date=YYYY-MM-DD&branch=<id|all>&counter=<n>
// POST /api/retail/cash/movements { kind, businessDate, counterNo?, branchId?, amountPaisa, note? }
//
// Safe drops + bank deposits (165, Phase 2) — the cash chain. GET
// lists one day's movements; POST records one, enforcing the drawer
// cap in the same transaction as the insert (a movement larger than
// the cash the drawer holds is refused with a plain message).
// Roles: owner/supervisor/cashier. A cashier is scoped to their own
// branch (resolveReportScope); the list itself is branch-visible,
// not cashier-visible — a movement has no single cashier, like a
// transfer or GRN (effectiveListBranchId).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


function formatRs(paisa: number): string {
  return `Rs ${(paisa / 100).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant"]);
  if (denied) return denied;
  // (225, owner Dec 10) Receiving type options for the counter
  // popup — governed by the Expenses & Receiving tick, like the
  // receiving itself, not by Shift Close.
  if (new URL(req.url).searchParams.get("options") === "receiving") {
    const permDenied = await requirePermission(session, "expenses");
    if (permDenied) return permDenied;
    const result = await withTenant(session.tenantId, async (client) => {
      const receiving_heads = await fetchReceivingHeads(client, session.tenantId);
      // (227) Bank select for Bank Transfer receiving — transfer
      // banks only; Card money goes to the Card Bank on its own.
      const banksRes = await client.query(
        "SELECT id, name, is_card_bank FROM retail_banks WHERE is_active = true ORDER BY is_card_bank, name",
      );
      // (229, owner Dec 10) Head Office accounts for the till
      // Head Office popup and the Receiving type list.
      const hOfficeRes = await client.query(
        "SELECT id, name FROM h_office_accounts WHERE is_active = true ORDER BY name",
      );
      return { receiving_heads, banks: banksRes.rows, h_office_accounts: hOfficeRes.rows };
    });
    return NextResponse.json(result);
  }
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const dateParam = params.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const date = dateParam ?? (await withTenant(session.tenantId, async (client) => currentShiftDate(new Date(), await fetchShiftSettings(client))));
  const branchParam = params.get("branch");
  const counterParam = params.get("counter");
  if (counterParam !== null && !/^\d+$/.test(counterParam)) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const requestedCounterNo = counterParam === null ? null : Number(counterParam);
  if (requestedCounterNo !== null && (requestedCounterNo < 1 || requestedCounterNo > 99)) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (requestedBranchId !== null && !meta.branches.some((b) => b.id === requestedBranchId)) {
    return badRequest("Unknown branch");
  }
  const role = await sessionRole(session);
  const identity = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId),
  );
  // (Mix audit Dec 17, B5) ?counter= must never open another
  // till's drawer: a cashier always reads their OWN till
  // (identity wins, manage flag ignored); owner/supervisor may
  // manage another counter only with explicit manage=1, exactly
  // like day-close. No counter param: cashier = own till,
  // owner/supervisor = all counters list (drawer = own till).
  const isCashier = (role ?? "").toLowerCase() === "cashier" || (role ?? "").toLowerCase() === "counter";
  const effectiveCounterNo =
    requestedCounterNo === null
      ? isCashier
        ? identity
        : null
      : pickTillCounterNo({
          identityCounterNo: identity,
          requestedCounterNo,
          role,
          manageCounter: params.get("manage") === "1",
        });
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: effectiveCounterNo,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;
  const listBranchId = effectiveListBranchId({ businessType: meta.businessType, scope });
  const counterNo = scope.counterNo ?? identity ?? 1;

  const result = await withTenant(session.tenantId, async (client) => {
    const movements = await fetchCashMovements(client, date, {
      branchId: listBranchId,
      counterNo: scope.counterNo,
    });
    // (213) The drawer's live figure for the form is the true
    // drawer (float + cash sale + cash received − cash expenses
    // − cash supplier payments − safe drops − bank deposits) —
    // the same figure Shift Close shows.
    const drawer = await fetchCounterDrawerExpected(client, date, counterNo, listBranchId);
    return {
      movements,
      counterNo,
      floatPaisa: drawer.float_paisa,
      cashSalesPaisa: drawer.cash_sale_paisa,
      safeDropsPaisa: drawer.safe_drops_paisa,
      expectedDrawerPaisa: drawer.expected_paisa,
      drawer,
    };
  });
  return NextResponse.json({ date, ...result });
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
  const parsed = parseCashMovementBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const input = parsed.input;
  // (223) Receiving is counter money-in: the Expenses & Receiving
  // tick governs it; safe drops / deposits stay on Shift Close.
  const permDenied = await requirePermission(
    session,
    input.kind === "receiving" || input.kind === "owner_cash_out" ? "expenses" : "day_close",
  );
  if (permDenied) return permDenied;

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: input.branch_id,
    requestedCounterNo: input.counter_no,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;

  let outcome;
  try {
    outcome = await withTenant(session.tenantId, async (client) => {
    // (223) A receiving must always carry its branch (branch-scoped
    // drawer hisaab) — fall back like an expense: the user's own
    // branch, else the first active branch.
    let branchId = scope.branchId ?? input.branch_id;
    // (231) A movement stamped with the calendar today belongs to
    // the current SHIFT date (01:30 AM = yesterday's shift).
    const shift = await fetchShiftSettings(client);
    const businessDate =
      input.business_date === karachiParts(new Date()).date
        ? currentShiftDate(new Date(), shift)
        : input.business_date;
    const identity = await ensureTillCounterNo(client, session.tenantId, session.userId);
    const counterNo = pickTillCounterNo({
      identityCounterNo: identity,
      requestedCounterNo: input.counter_no,
      role,
      manageCounter: body.manageCounter === true,
    });
    // Every movement carries its branch (mix audit Dec 17): a
    // branch-less safe drop / bank deposit capped against both
    // branches merged. Resolve the session's branch, else the
    // user's branch, else main — never NULL when a branch exists.
    if (!branchId) {
      branchId =
        (await resolveCloseBranchId(client, session.tenantId, businessDate, counterNo)) ??
        meta.userBranchId ??
        meta.mainBranchId ??
        null;
    }
    const result = await recordCashMovement(
      client,
      session.tenantId,
      session.userId,
      {
        ...input,
        business_date: businessDate,
        branch_id: branchId,
        counter_no: counterNo,
      },
      { session },
    );
    if ("error" in result) return result;
    await audit(client, session, "retail.cash.movement", "retail_cash_movement", result.movement.id as string, {
      kind: input.kind,
      amount_paisa: input.amount_paisa,
      business_date: input.business_date,
      counter_no: counterNo,
    });
    return result;
    });
  } catch (err) {
    if (err instanceof MoneyJournalError) {
      return error(err.status, err.message);
    }
    throw err;
  }
  if ("error" in outcome) {
    if (outcome.error === "bank_not_available") {
      return error(400, "The selected bank is not available for this shop");
    }
    if (outcome.error === "head_not_available") {
      return error(400, "Select a valid receiving type");
    }
    if (outcome.error === "capital_person_required") {
      return error(400, "ACC Account — the name of the person who gave the money is required.");
    }
    if (outcome.error === "taken_by_required") {
      return error(400, "Head Office — select the Head Office account the money was paid to.");
    }
    if (outcome.error === "h_office_not_available") {
      return error(400, "Select a valid Head Office account");
    }
    if (outcome.error === "h_office_insufficient") {
      return error(400, `This Head Office account does not have this much money. Balance: ${formatRs(outcome.capPaisa)}.`);
    }
    if (outcome.error === "bank_insufficient") {
      return error(400, "This bank does not have this much money.");
    }
    if (outcome.error === "bank_required") {
      return error(400, "Select the bank this receiving came into");
    }
    if (outcome.error === "acc_type_needs_cash") {
      return error(400, "ACC Account type is cash in the drawer — select Cash as the payment method, or pick another receiving type.");
    }
    const cap = formatRs(outcome.capPaisa);
    return error(
      400,
      outcome.kind === "bank_deposit"
        ? `Your drawer does not have this much cash. Cash in drawer: ${cap}. Count the cash first if the drawer holds more.`
        : outcome.kind === "owner_cash_out"
          ? `Your drawer does not have this much cash. Cash in drawer: ${cap}.`
          : `Your drawer does not have this much cash. Cash in drawer: ${cap}.`,
    );
  }
  return NextResponse.json({
    movement: outcome.movement,
    expectedDrawerPaisa: outcome.expectedDrawerPaisa,
  });
}

// DELETE /api/retail/cash/movements?id=<uuid> — cancel ONE till
// receiving (223). Owner/supervisor only: a cashier records
// receiving, only a senior cancels it. The reversal journal posts
// (Dr Other Income / Cr Cash) so Account Transactions keeps both
// lines netting to zero; the movement row is removed so the
// drawer, My Today and reports drop it everywhere at once.
export async function DELETE(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return badRequest("id must be a valid receiving id");
  }
  const result = await withTenant(session.tenantId, async (client) => {
    const found = await client.query(
      `SELECT m.id, m.kind, m.branch_id, m.counter_no, m.business_date::text AS business_date,
              m.amount_paisa, m.note, m.party_name, m.payment_method,
              b.name AS bank_name, a.code AS head_code, a.name AS head_name,
              h.name AS h_office_name
         FROM retail_cash_movements m
         LEFT JOIN accounts a ON a.id = m.account_head_id
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
        WHERE m.id = $1 AND m.kind IN ('receiving', 'owner_cash_out')
        FOR UPDATE OF m`,
      [id],
    );
    if (!found.rowCount) return null;
    const row = found.rows[0];
    // (Mix3 A) Branch lock + closed-session guard, same as
    // payment deletes: cancelling cash receiving / Head Office
    // out after the session counted rewrote the closed day.
    const branchError = await crossBranchMoneyError(client, {
      tenantId: session.tenantId,
      userId: session.userId,
      role: await sessionRole(session),
      entryBranchId: (row.branch_id as string | null) ?? null,
    });
    if (branchError) return { guardError: branchError, status: 403 };
    if (((row.payment_method as string | null) ?? "cash") === "cash") {
      const closedError = await closedDrawerBucketError(client, {
        businessDate: String(row.business_date).slice(0, 10),
        counterNo: Number(row.counter_no),
        branchId: (row.branch_id as string | null) ?? null,
      });
      if (closedError) return { guardError: closedError, status: 409 };
    }
    const reversal = await (row.kind === "owner_cash_out"
      ? journalOwnerCashOutReversal
      : journalReceivingReversal)(client, session, {
      movementId: row.id as string,
      note: (row.note as string | null) ?? null,
      amountPaisa: Number(row.amount_paisa),
      entryDate: row.business_date as string,
      branchId: (row.branch_id as string | null) ?? null,
      // (225) Reverse against the exact type head credited.
      partyName: (row.party_name as string | null) ?? null,
      debitCode: (row.head_code as string | null) ?? undefined,
      typeName: row.h_office_name
        ? `Head Office — ${row.h_office_name as string}`
        : row.head_code === "3000"
          ? "ACC Account"
          : ((row.head_name as string | null) ?? null),
      paymentMethod: ((row.payment_method as string | null) ?? "cash") as "cash" | "bank_transfer" | "card" | "owner_pocket",
      bankName: (row.bank_name as string | null) ?? null,
    });
    if (isFailure(reversal)) throw new MoneyJournalError(reversal);
    await client.query("DELETE FROM retail_cash_movements WHERE id = $1", [id]);
    await audit(client, session, "retail.cash.receiving.cancel", "retail_cash_movement", id, {
      amount_paisa: Number(row.amount_paisa),
      business_date: row.business_date,
    });
    return { cancelled: true, amount_paisa: Number(row.amount_paisa) };
  }).catch((err) => {
    if (err instanceof MoneyJournalError) return { journalError: err };
    throw err;
  });
  if (!result) return error(404, "That receiving was not found");
  if ("guardError" in result) {
    return error(result.status ?? 409, result.guardError ?? "That entry cannot be changed");
  }
  if ("journalError" in result) {
    return error(result.journalError.status, result.journalError.message);
  }
  return NextResponse.json(result);
}
