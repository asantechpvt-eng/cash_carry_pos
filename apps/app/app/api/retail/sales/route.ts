import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchMyPermissions, requireAnyPermission, requirePermissions } from "@/lib/retail-permissions";
import { salePermissionNeeds } from "@/lib/retail-permissions-core";
import { parseRetailSaleBody } from "@/lib/retail-sale";
import { parseBillReturns, parseMixedReturns } from "@/lib/retail-mixed-sale";
import {
  createBillReturnSale,
  createMixedSale,
} from "@/lib/retail-mixed-sale-store";
import {
  createRetailSale,
  fetchRetailSaleSummaries,
  fetchRetailSales,
  saleSearchClauses,
} from "@/lib/retail-sale-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { shiftDateSql } from "@/lib/retail-shift-time";

// Retail sales API (037, Retail POS C1 counter). Every route is
// behind requireFeature("retail_counter"), whose check runs the
// business-type gate FIRST (035): a restaurant tenant gets a 403 here
// whatever its tenant_features rows say.
//
// Prices and totals are NEVER taken from the client: the server
// resolves each line's price from products / product_units, computes
// the totals, checks stock and deducts it FEFO — one transaction.

const ROLES = ["owner", "supervisor", "cashier"] as const;

// GET /api/retail/sales?date=YYYY-MM-DD&counterNo=1&limit=50 — recent
// sales for this tenant, newest first, each with its items.
// ?from=YYYY-MM-DD&to=YYYY-MM-DD narrows the same list to a range
// (Karachi calendar days of created_at); ?summary=1 returns the
// per-bill summary rows the Sales page renders instead — one SQL
// round trip with the customer name, item count / units and the
// profit estimate (fetchRetailSaleSummaries), so the page never
// re-derives a bill. The default (no summary) is unchanged: the
// counter's Recent Bills read full sales exactly as before.
// (Bill Search, Nov 2026) ?txn=<id> matches a bill reference
// (dash-stripped UUID prefix) or, when whole-number, the counter
// number; ?itemId=<text> / ?itemName=<text> keep only bills
// containing a matching item; ?offset=<n> pages the same ordered
// list (the Searching-and-Printing screen's Back / Next walk).
// (Dec 8, 2026 — branch-wise stock) ?branch=<id|all> narrows both
// shapes to one branch's bills; a branch cashier sees only their
// own branch, head office sees all or one branch by request.
// Response carries branch_filter + all_branches for the picker.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["sell", "reports_view"]);
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const date = params.get("date");
  if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const from = params.get("from");
  const to = params.get("to");
  if (from !== null && !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    return badRequest("from must be in YYYY-MM-DD format");
  }
  if (to !== null && !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return badRequest("to must be in YYYY-MM-DD format");
  }
  if (from !== null && to !== null && from > to) {
    return badRequest("from must be on or before to");
  }
  const counterRaw = params.get("counterNo");
  let counterNo: number | null = null;
  if (counterRaw !== null) {
    counterNo = Number(counterRaw);
    if (!Number.isInteger(counterNo) || counterNo < 1 || counterNo > 99) {
      return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
    }
  }
  const limitRaw = params.get("limit");
  const limit = limitRaw === null ? 50 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return badRequest("limit must be a whole number between 1 and 200");
  }
  // (Bill Search, Nov 2026) Searching-and-Printing filters.
  const txn = params.get("txn");
  if (txn !== null && txn.length > 64) {
    return badRequest("txn must be at most 64 characters");
  }
  const itemId = params.get("itemId");
  if (itemId !== null && itemId.length > 128) {
    return badRequest("itemId must be at most 128 characters");
  }
  const itemName = params.get("itemName");
  if (itemName !== null && itemName.length > 128) {
    return badRequest("itemName must be at most 128 characters");
  }
  const offsetRaw = params.get("offset");
  const offset = offsetRaw === null ? 0 : Number(offsetRaw);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return badRequest("offset must be a whole number between 0 and 100000");
  }
  const summary = params.get("summary") === "1";

  // (Dec 8, 2026 — branch-wise stock) ?branch=<id|all> narrows the
  // list to one branch's bills: a branch cashier sees only their
  // own branch, head office sees all or one branch by request. An
  // unknown branch is a plain 400 ("Unknown branch").
  const parsedBranch = parseRetailBranchParam(params.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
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
    requestedBranchId,
    requestedAll: params.get("branch") === "all",
  });
  if ("error" in scoped) return error(403, scoped.error);
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });

  if (summary) {
    const canSeeProfit = (await fetchMyPermissions(session)).includes("profit_view");
    const rawSales = await withTenant(session.tenantId, (client) =>
      fetchRetailSaleSummaries(client, {
        from,
        to,
        date,
        counterNo,
        limit,
        txn,
        itemId,
        itemName,
        offset,
        branchId,
      }),
    );
    // (Mix3 B) Sell tick alone must not read every bill's profit.
    const sales = canSeeProfit
      ? rawSales
      : rawSales.map((r) => ({ ...r, profit_paisa: null }));
    return NextResponse.json({
      sales,
      branch_filter: branchId ?? "all",
      all_branches: meta.branches
        .filter((b) => b.is_active)
        .map((b) => ({ id: b.id, name: b.name })),
    });
  }

  const sales = await withTenant(session.tenantId, async (client) => {
    const values: unknown[] = [];
    const push = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };
    const where: string[] = [];
    if (branchId) {
      where.push(`branch_id = ${push(branchId)}`);
    }
    if (date) {
      where.push(`${shiftDateSql("created_at")} = ${push(date)}::date`);
    }
    if (from) {
      where.push(`${shiftDateSql("created_at")} >= ${push(from)}::date`);
    }
    if (to) {
      where.push(`${shiftDateSql("created_at")} <= ${push(to)}::date`);
    }
    if (counterNo !== null) {
      where.push(`counter_no = ${push(counterNo)}`);
    }
    where.push(...saleSearchClauses(push, "retail_sales", { txn, itemId, itemName }));
    const limitPh = push(limit);
    const offsetPh = push(offset);
    const res = await client.query(
      `SELECT id FROM retail_sales
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY created_at DESC LIMIT ${limitPh} OFFSET ${offsetPh}`,
      values,
    );
    // (speed train, owner Dec 6) One batched read for the whole
    // page — the old per-row fetchRetailSale loop cost 3–4
    // queries per bill. Same shape, same order, same figures.
    return fetchRetailSales(
      client,
      res.rows.map((r) => r.id as string),
    );
  });
  return NextResponse.json({
    sales,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}

// POST /api/retail/sales — complete a counter sale.
// Body: { items: [{ productId, unitId?, qty, discountPercent?,
// unitPricePaisa? }], payment: { method:
// "cash" | "card" | "split" | "credit" | "jazzcash" | "easypaisa" |
// "bank_transfer" | "cash_on_delivery", givenPaisa }, customerId?,
// branchId?, counterNo?, discountPaisa?, rateType?, approvalPassword?,
// paymentStatus? ("paid" | "unpaid" | "partial"), amountReceivedPaisa?,
// salespersonName?, note?, saleDate? }
// rateType: when omitted, a wholesale/distributor customer resolves
// the bill to the wholesale rate (039); the response sale carries the
// resolved rate as both rate_type and rateType. "credit" requires a
// customer, books the total to the credit ledger in the same
// transaction, and enforces the customer's limit (409; a supervisor
// approvalPassword may approve an over-limit sale, never a zero limit).
// paymentStatus "unpaid" is the same credit flow under the
// checkout's name (stored method 'credit'); "partial" is cash-only
// with 0 < received < total, the remainder on credit.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "counter");
  if (moduleDenied) return moduleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  // (189, Candela completion T6) Mixed bill: the optional
  // returns group — return lines from one completed bill riding
  // this sale (Candela L1). Absent = a plain sale, exactly as
  // before. The deep rules (completed bill, qty ≤ remaining,
  // same customer) are the mixed store's job.
  const mixedReturns = parseMixedReturns(body.returns);
  if (mixedReturns && "error" in mixedReturns) {
    return badRequest(mixedReturns.error);
  }
  // (Dec 3, owner order) Bill returns: the negative-quantity
  // lines typed into the counter grid ride the bill as a
  // bill-less return linked to the sale. One kind of return per
  // bill — the two groups never ride together, so the
  // settlement stays one plain story.
  const billReturns = parseBillReturns(body.billReturns);
  if (billReturns && "error" in billReturns) {
    return badRequest(billReturns.error);
  }
  if (mixedReturns && billReturns) {
    return badRequest(
      "A bill can carry one kind of return lines — remove one return first",
    );
  }
  // A return-only bill (every line typed negative) carries no
  // sale items — allowed only with its billReturns group.
  const parsed = parseRetailSaleBody(body, {
    allowEmptyItems: !!billReturns,
  });
  if ("error" in parsed) return badRequest(parsed.error);
  // Duplicate-bill guard (Dec 15 retest): every counter bill must
  // carry its clientRef idempotency key. Without it the same POST
  // twice made two bills; with it the replay returns the SAME
  // bill. The till and offline sync always send one.
  if (!parsed.clientRef) {
    return badRequest(
      "This bill has no duplicate-check key. Refresh the counter and try again.",
    );
  }
  // Per-user ticks (Dec 9): sell always; discount / typed price /
  // credit / return lines each need their own tick.
  const permDenied = await requirePermissions(
    session,
    salePermissionNeeds({
      discountPaisa: parsed.discountPaisa,
      billDiscountPercent: parsed.billDiscountPercent,
      couponCode: parsed.couponCode,
      loyaltyRedeemPoints: parsed.loyaltyRedeemPoints,
      receiptAdjustmentPaisa: parsed.receiptAdjustmentPaisa,
      items: parsed.items,
      paymentMethod: parsed.paymentMethod,
      paymentStatus: parsed.paymentStatus,
      splitLegs: parsed.splitLegs,
      hasReturnLines: !!(mixedReturns || billReturns),
    }),
  );
  if (permDenied) return permDenied;

  try {
    // (187, Candela completion T4) The session role rides along
    // for the price-edit right (D5) — the store refuses a
    // cashier's typed rate override when the tenant setting is
    // off, whatever the client allowed.
    const sessionCashierRole = await sessionRole(session);
    // (Mix audit Dec 17, C7) A queued offline bill carries the
    // stamp of who punched it (cashier + till + sale date). The
    // drain may run under a different login; the bill must land
    // on the ORIGINAL cashier's till/records, never the drainer's.
    // The stamp is honoured only when it names a real user of
    // this tenant whose till matches the stamped counter and
    // whose sale date matches the bill — and a counter login can
    // never drain an owner/supervisor bill into existence (that
    // bill waits in Needs Attention for its own login).
    const stampedCashierId =
      typeof body.queuedCashierUserId === "string"
        ? body.queuedCashierUserId
        : null;
    const stampedCounterNo =
      typeof body.queuedCounterNo === "number" ? body.queuedCounterNo : null;
    const stampedSaleDate =
      typeof body.queuedSaleDate === "string" ? body.queuedSaleDate : null;
    const outcome = await withTenant(session.tenantId, async (client) => {
      let cashierId = session.userId;
      let cashierRole = sessionCashierRole;
      if (stampedCashierId && stampedCashierId !== session.userId) {
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            stampedCashierId,
          ) ||
          stampedCounterNo === null ||
          !Number.isInteger(stampedCounterNo) ||
          stampedCounterNo < 1 ||
          stampedCounterNo > 99 ||
          stampedSaleDate === null
        ) {
          return {
            error: "This queued bill's cashier stamp is incomplete — it needs attention",
            status: 422,
          };
        }
        if (stampedSaleDate !== parsed.saleDate) {
          return {
            error: "This queued bill's date does not match its stamp — it needs attention",
            status: 422,
          };
        }
        const stamped = await client.query<{
          id: string;
          full_name: string;
          role_name: string | null;
          till_counter_no: number | null;
        }>(
          `SELECT u.id, u.full_name, lower(r.name) AS role_name,
                  u.till_counter_no
             FROM users u LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.tenant_id = $1 AND u.id = $2 LIMIT 1`,
          [session.tenantId, stampedCashierId],
        );
        const stampedUser = stamped.rows[0];
        if (!stampedUser) {
          return {
            error: "This queued bill belongs to a user who is no longer on this shop — it needs attention",
            status: 422,
          };
        }
        if (
          stampedUser.till_counter_no !== null &&
          Number(stampedUser.till_counter_no) !== stampedCounterNo
        ) {
          return {
            error: `This queued bill was punched on Counter ${stampedCounterNo} but ${stampedUser.full_name} now holds a different till — it needs attention`,
            status: 422,
          };
        }
        const stampedRole = (stampedUser.role_name ?? "").toLowerCase();
        const drainerRole = (sessionCashierRole ?? "").toLowerCase();
        if (
          (stampedRole === "owner" || stampedRole === "supervisor") &&
          drainerRole !== "owner" &&
          drainerRole !== "supervisor"
        ) {
          return {
            error: `This queued bill belongs to ${stampedUser.full_name}. Sign in as that user to sync it.`,
            status: 403,
          };
        }
        cashierId = stampedUser.id;
        cashierRole = stampedUser.role_name;
        parsed.counterNo = stampedCounterNo;
      }
      const result = billReturns
        ? await createBillReturnSale(
            client,
            session.tenantId,
            cashierId,
            parsed,
            billReturns,
            { cashierRole, requireOpenSession: true },
          )
        : mixedReturns
          ? await createMixedSale(
              client,
              session.tenantId,
              cashierId,
              parsed,
              mixedReturns,
              { cashierRole, requireOpenSession: true },
            )
          : await createRetailSale(
              client,
              session.tenantId,
              cashierId,
              parsed,
              { cashierRole, requireOpenSession: true },
            );
      if ("error" in result) return result;
      // An idempotent replay (066) is not a new sale: no second audit.
      if (result.sale.duplicate !== true) {
        await audit(
          client,
          session,
          "retail.sale.create",
          "retail_sale",
          result.sale.id as string,
          {
            // Stored till identity, never the device counter the
            // request carried (mix audit Dec 17).
            counter_no: (result.sale.counter_no as number) ?? parsed.counterNo,
            // The STORED method: an UNPAID checkout stores 'credit'
            // whatever method the cashier had picked (145).
            payment_method: (result.sale.payment_method as string) ?? parsed.paymentMethod,
            payment_status: (result.sale.payment_status as string) ?? parsed.paymentStatus,
            rate_type: result.sale.rateType ?? parsed.rateType,
            total_paisa: result.sale.total_paisa,
            items: parsed.items.length,
            // C7: a queued bill drained under another login
            // audits both identities — actor is the drainer,
            // the bill belongs to the stamped cashier.
            ...(stampedCashierId && stampedCashierId !== session.userId
              ? { queued_for_user_id: stampedCashierId }
              : {}),
            // (187, Candela completion T4) An oversell in warn /
            // allow mode is recorded with the mode, whether the
            // cashier confirmed the warning, and each short
            // product's available / required / shortfall.
            ...(result.negativeStock
              ? {
                  negative_stock_mode: result.negativeStock.mode,
                  negative_stock_confirmed: result.negativeStock.confirmed,
                  negative_stock_shortfalls: result.negativeStock.shortfalls,
                }
              : {}),
            // (189, Candela completion T6) A mixed bill's
            // settlement rides the create audit: the return
            // value, what netted, what went back in cash, and
            // the net payable the method settled.
            ...("mixed" in result && result.mixed
              ? {
                  mixed_return_total_paisa: result.mixed.returnTotalPaisa,
                  mixed_credit_reversed_paisa: result.mixed.creditReversedPaisa,
                  mixed_netted_paisa: result.mixed.nettedPaisa,
                  mixed_cash_refund_paisa: result.mixed.cashRefundPaisa,
                  mixed_net_payable_paisa: result.mixed.netPayablePaisa,
                }
              : {}),
            // (190, Candela completion T7) A redeemed gift coupon
            // rides the create audit: the code as typed and the
            // paisa it took off (the stored coupon portion).
            ...(parsed.couponCode
              ? {
                  coupon_code: parsed.couponCode,
                  coupon_discount_paisa: result.sale.coupon_discount_paisa,
                }
              : {}),
          },
        );
        // (189) The return itself audits under the same action
        // a standalone return uses, linked to both bills. (Dec 3)
        // A bill return has no original bill — its audit anchors
        // on the carrying sale itself.
        if ("ret" in result && result.ret) {
          await audit(
            client,
            session,
            "retail.sale.return",
            "retail_sale",
            result.ret.saleId ?? (result.sale.id as string),
            {
              return_no: result.ret.returnNo,
              total_paisa: result.ret.totalPaisa,
              refund_paisa: result.ret.refundPaisa,
              credit_reversed_paisa: result.ret.creditReversedPaisa,
              netted_paisa: result.ret.nettedPaisa,
              new_sale_id: result.sale.id as string,
              restored_batches: result.ret.restoredBatches,
              restored_qty: result.ret.restoredQty,
              reason: result.ret.reason,
            },
          );
        }
      }
      return result;
    });
    if ("error" in outcome) {
      // (187, Candela completion T4) A coded refusal (the warn-mode
      // negative-stock confirm demand) carries its code so the
      // counter can offer the confirm popup instead of a dead end.
      return outcome.code
        ? NextResponse.json(
            { error: outcome.error, code: outcome.code, shortPaisa: outcome.shortPaisa, overPaisa: outcome.overPaisa, totalPaisa: outcome.totalPaisa, receivedPaisa: outcome.receivedPaisa },
            { status: outcome.status },
          )
        : error(outcome.status, outcome.error);
    }
    // Idempotent replay of an offline bill (client_ref already on
    // file): 200 + duplicate flag, the ORIGINAL sale, nothing re-run.
    if (outcome.sale.duplicate === true) {
      return NextResponse.json({ sale: outcome.sale, duplicate: true }, { status: 200 });
    }
    return NextResponse.json({ sale: outcome.sale }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
