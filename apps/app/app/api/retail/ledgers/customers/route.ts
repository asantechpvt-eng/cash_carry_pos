import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { fetchCreditCustomers } from "@/lib/retail-credit-store";
import { fetchCustomerLedgerActivity } from "@/lib/retail-ledger-store";
import {
  isLedgerRange,
  resolveLedgerBounds,
  ledgerRowStatus,
} from "@/lib/retail-ledgers";
import { fetchTenantName, resolveBoundBranch } from "@/lib/retail-report-route";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

// Retail Customer Ledger API (Xona parity Phase 4). A VIEW over
// the credit ledger (039) — it reads credit_transactions and never
// writes, and it never touches the credit-limit / PIN-override
// logic: that stays in /api/retail/credit.
//
// GET /api/retail/ledgers/customers?range=<range> — every active
// customer with their ledger position for the range: total billed,
// sales pending, manual pending, manual paid (all in-range) and
// the remaining balance (ALL-TIME — it reconciles exactly with
// GET /api/retail/credit's outstanding for the same customer,
// whatever the range). `range` defaults to all-time.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["customer_receipt", "credit_sale"]);
  if (permDenied) return permDenied;

  const url = new URL(req.url);
  const rangeRaw = url.searchParams.get("range") ?? "all-time";
  if (!isLedgerRange(rangeRaw)) return badRequest("Unknown ledger range");
  // (Dec 7, owner order) Custom Range: any From/To the owner picks
  // for a specific report — validated here, before any DB work.
  const from = url.searchParams.get("from") ?? undefined;
  const to = url.searchParams.get("to") ?? undefined;
  if (rangeRaw === "custom" && resolveLedgerBounds("custom", from, to) === null) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  const branch = await resolveBoundBranch(session, url.searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;

  const { customers, activity, businessName } = await withTenant(session.tenantId, async (client) => {
    const bounds = resolveLedgerBounds(
      rangeRaw, from, to, await fetchShiftSettings(client),
    );
    const [list, act, name] = await Promise.all([
      fetchCreditCustomers(client, branch.branchId),
      fetchCustomerLedgerActivity(client, bounds, branch.branchId),
      // (T9 3.2) The shop name signs the WhatsApp khata reminder
      // each row can send — same helper the ageing report uses.
      fetchTenantName(client, session.tenantId),
    ]);
    return { customers: list, activity: act, businessName: name };
  });

  const rows = customers.map((c) => {
    const act = activity.get(c.id) ?? {
      salesPaisa: 0,
      manualPaisa: 0,
      paidPaisa: 0,
    };
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      customer_type: c.customer_type,
      credit_limit_paisa: c.credit_limit_paisa,
      total_billed_paisa: act.salesPaisa + act.manualPaisa,
      sales_pending_paisa: act.salesPaisa,
      manual_pending_paisa: act.manualPaisa,
      manual_paid_paisa: act.paidPaisa,
      remaining_balance_paisa: c.outstanding_paisa,
      status: ledgerRowStatus(c.outstanding_paisa, c.credit_limit_paisa),
    };
  });
  const totals = rows.reduce(
    (t, r) => ({
      total_billed_paisa: t.total_billed_paisa + r.total_billed_paisa,
      sales_pending_paisa: t.sales_pending_paisa + r.sales_pending_paisa,
      manual_pending_paisa: t.manual_pending_paisa + r.manual_pending_paisa,
      manual_paid_paisa: t.manual_paid_paisa + r.manual_paid_paisa,
      remaining_balance_paisa:
        t.remaining_balance_paisa + r.remaining_balance_paisa,
    }),
    {
      total_billed_paisa: 0,
      sales_pending_paisa: 0,
      manual_pending_paisa: 0,
      manual_paid_paisa: 0,
      remaining_balance_paisa: 0,
    },
  );
  return NextResponse.json({
    range: rangeRaw, rows, totals, business_name: businessName,
    branch_filter: branch.branchId ?? "all",
    all_branches: branch.branches,
  });
}
