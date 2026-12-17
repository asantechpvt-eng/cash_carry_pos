import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchAccountLedger } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/account-ledger?from=YYYY-MM-DD&to=YYYY-MM-DD
// [&account_id=<uuid>] — Account Ledger Report (Nimbus A-05 parity,
// owner Dec 7, 2026): every accounting account with its opening
// balance (before `from`), period debits/credits and closing
// balance, from the accounting journal — the same postings the
// income statement (A-01) is built from. ?account_id=<uuid> also
// returns that account's entry lines with a running balance.
// The report carries no A-code of its own: our A-05 is already the
// Receivable and Payable Report, and report names stay as they are.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "account-ledger");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const accountId = params.get("account_id");
  if (accountId !== null && !isUuid(accountId)) {
    return badRequest("account_id must be a valid id");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchAccountLedger(client, parsed.from, parsed.to, accountId ?? null, branch.branchId)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
