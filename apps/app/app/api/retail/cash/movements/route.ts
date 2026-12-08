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
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { parseCashMovementBody } from "@/lib/retail-cash-movements";
import {
  fetchCashMovements,
  fetchCounterSafeDropsPaisa,
  recordCashMovement,
} from "@/lib/retail-cash-movements-store";
import { fetchCounterCashSalesPaisa, fetchCashCounts } from "@/lib/retail-cash-counts-store";
import { computeExpectedDrawerPaisa } from "@/lib/retail-cash-movements";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";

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

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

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
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const dateParam = params.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const date = dateParam ?? todayInTenantTz();
  const branchParam = params.get("branch");
  const counterParam = params.get("counter");
  if (counterParam !== null && !/^\d+$/.test(counterParam)) {
    return badRequest("counter must be a whole number of 1 or more");
  }
  const requestedCounterNo = counterParam === null ? null : Number(counterParam);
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
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;
  const listBranchId = effectiveListBranchId({ businessType: meta.businessType, scope });
  const counterNo = scope.counterNo ?? 1;

  const result = await withTenant(session.tenantId, async (client) => {
    const movements = await fetchCashMovements(client, date, {
      branchId: listBranchId,
      counterNo: scope.counterNo,
    });
    // The drawer's live figure for the form: float + cash sales −
    // safe drops, for the counter being viewed.
    const counts = await fetchCashCounts(client, date);
    const countRow = counts.find(
      (c) =>
        Number(c.counter_no) === counterNo &&
        (listBranchId === null || (c.branch_id as string | null) === listBranchId),
    );
    const floatPaisa = countRow ? Number(countRow.float_paisa) : 0;
    const cashSales = await fetchCounterCashSalesPaisa(client, date, counterNo, listBranchId);
    const drops = await fetchCounterSafeDropsPaisa(client, date, counterNo, listBranchId);
    return {
      movements,
      counterNo,
      floatPaisa,
      cashSalesPaisa: cashSales,
      safeDropsPaisa: drops,
      expectedDrawerPaisa: computeExpectedDrawerPaisa(floatPaisa, cashSales, drops),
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

  const outcome = await withTenant(session.tenantId, async (client) => {
    const result = await recordCashMovement(client, session.tenantId, session.userId, {
      ...input,
      branch_id: scope.branchId ?? input.branch_id,
      counter_no: scope.counterNo ?? input.counter_no,
    });
    if ("error" in result) return result;
    await audit(client, session, "retail.cash.movement", "retail_cash_movement", result.movement.id as string, {
      kind: input.kind,
      amount_paisa: input.amount_paisa,
      business_date: input.business_date,
      counter_no: scope.counterNo ?? input.counter_no,
    });
    return result;
  });
  if ("error" in outcome) {
    if (outcome.error === "bank_not_available") {
      return error(400, "The selected bank is not available for this shop");
    }
    const cap = formatRs(outcome.capPaisa);
    return error(
      400,
      outcome.kind === "bank_deposit"
        ? `The bank deposit is more than the cash in the drawer (${cap}). Count the cash first if the drawer holds more.`
        : `The safe drop is more than the cash in the drawer (${cap}).`,
    );
  }
  return NextResponse.json({
    movement: outcome.movement,
    expectedDrawerPaisa: outcome.expectedDrawerPaisa,
  });
}
