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
import {
  parseReportRange,
  resolveReportBranch,
} from "@/lib/retail-report-route";
import {
  summarizeCardPayments,
  withRunningCardBalance,
} from "@/lib/retail-card-payments";
import {
  fetchCardNetBefore,
  fetchCardPaymentEntries,
} from "@/lib/retail-card-payments-store";
import { fetchBankBalances } from "@/lib/retail-money-movement-store";
import { fetchCardBank } from "@/lib/retail-banks";

// GET /api/retail/card-payments?from=YYYY-MM-DD&to=YYYY-MM-DD
// — Card Payments page (owner Dec 23, 2026): card money on its
// own page, the way bank money is visible on the bank side.
// List + totals for the range, a running Card balance, and the
// all-time Card Bank balance — every figure from the same legs
// fetchBankBalances reads, so this page ties to bank balances,
// Owner Day Close and the A-27 bank summary by construction.
// Bank Transfer money never appears here. Owner/supervisor only,
// matching the Head Office ledger.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "card_payments");
  if (moduleDenied) return moduleDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;

  const params = new URL(req.url).searchParams;
  const branch = await resolveReportBranch(session, params.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const { from, to } = parsed;

  const dayBefore = new Date(`${from}T00:00:00Z`);
  dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
  const beforeFrom = dayBefore.toISOString().slice(0, 10);

  const data = await withTenant(session.tenantId, async (client) => {
    const [entries, opening, balances, cardBank] = await Promise.all([
      fetchCardPaymentEntries(client, from, to, branch.branchId),
      fetchCardNetBefore(client, beforeFrom, branch.branchId),
      fetchBankBalances(client),
      fetchCardBank(client),
    ]);
    const cardBalance = balances
      .filter((b) => b.channel === "card")
      .reduce((sum, b) => sum + b.balance_paisa, 0);
    return {
      entries: withRunningCardBalance(entries, opening),
      totals: summarizeCardPayments(entries),
      opening_balance_paisa: opening,
      // Tenant-wide Card channel balance (fetchBankBalances) —
      // with no branch filter it equals the last running balance
      // on this page when the range runs to today.
      card_balance_paisa: cardBalance,
      card_bank_name: cardBank?.name ?? null,
    };
  });
  return NextResponse.json({ from, to, ...data });
}
