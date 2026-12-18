import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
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
  TAX_NOT_CONNECTED_PILL,
  isTaxBillFilter,
  isTaxReportAuthority,
} from "@/lib/retail-tax-report";
import {
  fetchTaxReport,
  type TaxReportFilters,
} from "@/lib/retail-tax-report-store";
import { fetchRetailWave3Settings } from "@/lib/retail-wave3-settings-store";

// GET /api/retail/reports/tax-invoices?authority=FBR|PRA — the
// invoice-wise FBR / PRA sales tax reports (owner Dec 9, 2026
// "han bna do", Nimbus copy 5/5). One row per completed bill whose
// stored tax_authority label matches: invoice no./date, buyer,
// taxable value (total − stored tax), GST rate/amount, total,
// payment type, branch. Figures are the tax STORED on each bill —
// never recomputed, never invented (GST-off bills show Rs 0).
//
// NOT CONNECTED: no FBR/PRA credentials exist in this build, so
// nothing was submitted to any authority and no FBR invoice
// number/QR exists; the response carries the exact status pill.
// Gate: See reports tick (requireReportAccess, owner/supervisor);
// no profit figure, so See profit does not apply. Branch lock:
// staff bound to their own branch server-side.
//
// Params: authority=FBR|PRA, from/to (bill date, Karachi),
// branch=<id|all>, bills=all|taxed|untaxed, payment=<method>,
// q=<invoice no. / buyer>, page, page_size.
const PAYMENT_METHODS = ["cash", "card", "credit", "split", "bank", "wallet"];

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const params = new URL(req.url).searchParams;
  const authorityRaw = params.get("authority") ?? "FBR";
  if (!isTaxReportAuthority(authorityRaw)) {
    return badRequest("authority must be FBR or PRA");
  }
  // Tick authority ke hisaab se (audit Dec 19): PRA tick wala
  // PRA report khol sakta hai, FBR tick PRA data nahi deta.
  const denied = await requireReportAccess(
    session,
    authorityRaw === "PRA" ? "pra-sales-tax" : "fbr-sales-tax",
  );
  if (denied) return denied;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);

  const billsRaw = params.get("bills") ?? "all";
  if (!isTaxBillFilter(billsRaw)) {
    return badRequest("bills must be all, taxed or untaxed");
  }
  const payment = params.get("payment");
  if (payment !== null && payment !== "" && !PAYMENT_METHODS.includes(payment)) {
    return badRequest("payment is not a valid payment type");
  }
  const q = params.get("q");
  if (q !== null && q.length > 80) return badRequest("q is too long");

  const page = Number(params.get("page") ?? "1");
  const pageSize = Number(params.get("page_size") ?? "50");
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

  const filters: TaxReportFilters = {
    authority: authorityRaw,
    from: parsed.from,
    to: parsed.to,
    branchId: requestedBranchId,
    billFilter: billsRaw,
    paymentMethod: payment ? payment : null,
    q,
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
    const wave3 = await fetchRetailWave3Settings(client);
    return {
      authority: authorityRaw,
      status_pill: TAX_NOT_CONNECTED_PILL,
      gst_on_bills_enabled: wave3.retail_gst_on_bills_enabled,
      tax_authority_setting: wave3.retail_tax_authority,
      business_name: await fetchTenantName(client, session.tenantId),
      branches: branchesRes.rows,
      branch_filter: requestedBranchId ?? "all",
      ...(await fetchTaxReport(client, filters)),
    };
  });
  if (result === null) return badRequest("Unknown branch");
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...result });
}
