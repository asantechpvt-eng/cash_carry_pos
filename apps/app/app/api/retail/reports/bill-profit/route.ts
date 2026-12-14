import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";
import {
  BILL_PROFIT_PAYMENT_FILTERS,
  isBillProfitSort,
} from "@/lib/retail-bill-profit";
import {
  fetchBillProfit,
  type BillProfitFilters,
} from "@/lib/retail-bill-profit-store";
import { requirePermission } from "@/lib/retail-permissions";

// GET /api/retail/reports/bill-profit — Bill Wise Gross Profit
// (owner Dec 9, 2026: "Bill wise profit report / Invoice wise b
// iski b" + "Invoice wise gross profit"). One row per bill:
// gross, discounts, returns, net sale, batch COGS, gross profit
// and margin %. Owner/supervisor only (profit is sensitive — a
// cashier gets 403). Branch lock: staff are bound to their own
// branch server-side, exactly like the other reports.
//
// Params: from/to, branch=<id|all>, customer_id, cashier_id,
// payment=<method>, status=completed|void|all (default
// completed; void rows are marked and never in totals),
// q=<bill ref prefix or customer name>, profit_min/profit_max
// (rupees), sort, page, page_size.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "bill-profit");
  if (denied) return denied;
  const profitDenied = await requirePermission(session, "profit_view");
  if (profitDenied) return profitDenied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);

  const customerId = params.get("customer_id");
  if (customerId !== null && !isUuid(customerId)) {
    return badRequest("customer_id must be a valid id");
  }
  const cashierId = params.get("cashier_id");
  if (cashierId !== null && !isUuid(cashierId)) {
    return badRequest("cashier_id must be a valid id");
  }
  const payment = params.get("payment");
  if (
    payment !== null &&
    !(BILL_PROFIT_PAYMENT_FILTERS as readonly string[]).includes(payment)
  ) {
    return badRequest("payment must be a known payment type");
  }
  const status = params.get("status") ?? "completed";
  if (!["completed", "void", "all"].includes(status)) {
    return badRequest("status must be completed, void or all");
  }
  const sortRaw = params.get("sort") ?? "date_desc";
  if (!isBillProfitSort(sortRaw)) return badRequest("Unknown sort");
  const q = params.get("q");
  if (q !== null && q.length > 80) return badRequest("q is too long");

  const profitBound = (name: string): number | null | "error" => {
    const raw = params.get(name);
    if (raw === null || raw === "") return null;
    const rupees = Number(raw);
    if (!Number.isFinite(rupees)) return "error";
    return Math.round(rupees * 100);
  };
  const profitMin = profitBound("profit_min");
  const profitMax = profitBound("profit_max");
  if (profitMin === "error" || profitMax === "error") {
    return badRequest("profit_min/profit_max must be amounts in rupees");
  }
  if (profitMin !== null && profitMax !== null && profitMin > profitMax) {
    return badRequest("profit_min must be on or below profit_max");
  }

  const pageRaw = params.get("page") ?? "1";
  const pageSizeRaw = params.get("page_size") ?? "50";
  const page = Number(pageRaw);
  const pageSize = Number(pageSizeRaw);
  if (!Number.isInteger(page) || page < 1) {
    return badRequest("page must be a positive number");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    return badRequest("page_size must be between 1 and 200");
  }

  const branchParam = params.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const role = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, role),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
  const requestedBranchId = lockedBranchId(branchLock, branchParam);

  const filters: BillProfitFilters = {
    from: parsed.from,
    to: parsed.to,
    branchId: requestedBranchId,
    customerId,
    cashierId,
    paymentMethod: payment,
    status,
    q,
    profitMinPaisa: profitMin,
    profitMaxPaisa: profitMax,
    sort: sortRaw,
    page,
    pageSize,
  };

  const result = await withTenant(session.tenantId, async (client) => {
    const branchesRes = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    if (
      requestedBranchId !== null &&
      !branchesRes.rows.some((b) => b.id === requestedBranchId)
    ) {
      return null;
    }
    return {
      business_name: await fetchTenantName(client, session.tenantId),
      branches: branchesRes.rows,
      branch_filter: requestedBranchId ?? "all",
      ...(await fetchBillProfit(client, filters)),
    };
  });
  if (result === null) return badRequest("Unknown branch");
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...result });
}
