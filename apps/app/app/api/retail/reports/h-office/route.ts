import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  fetchHOfficeAccounts,
  fetchHOfficeEntries,
} from "@/lib/retail-h-office-store";

// GET /api/retail/reports/h-office?from&to&branch=<id|all>
//     [&account=<id>][&format=csv]
// H-Office Report (229, owner Dec 10, 2026): account-wise
// Received / Paid Out / Balance for the range, with the entries
// of one account when selected. Export = screen. Owner /
// supervisor only; branch lock respected.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const today = todayKarachi();
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from/to must be YYYY-MM-DD");
  }
  if (from > to) return badRequest("from must be on or before to");
  const branchParam = params.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const accountId = params.get("account");
  if (accountId && !UUID_RE.test(accountId)) {
    return badRequest("account must be a valid id");
  }

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    parsedBranch.branchId !== null &&
    !meta.branches.some((b) => b.id === parsedBranch.branchId)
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
    requestedBranchId: parsedBranch.branchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = scoped.scope.branchId;

  const result = await withTenant(session.tenantId, async (client) => {
    const accounts = await fetchHOfficeAccounts(client, branchId);
    const rows = [];
    for (const account of accounts) {
      const ledger = await fetchHOfficeEntries(client, account.id, from, to, branchId);
      rows.push({
        account_id: account.id,
        account_name: account.name,
        opening_balance_paisa: account.opening_balance_paisa,
        received_paisa: ledger.received_paisa,
        paid_out_paisa: ledger.paid_out_paisa,
        balance_paisa: account.balance_paisa,
        entries: accountId === account.id ? ledger.entries : undefined,
      });
    }
    return {
      from,
      to,
      all_branches: meta.branches
        .filter((b) => b.is_active)
        .map((b) => ({ id: b.id, name: b.name })),
      rows: accountId ? rows.filter((r) => r.account_id === accountId) : rows,
      totals: {
        received_paisa: rows.reduce((a, r) => a + r.received_paisa, 0),
        paid_out_paisa: rows.reduce((a, r) => a + r.paid_out_paisa, 0),
        balance_paisa: rows.reduce((a, r) => a + r.balance_paisa, 0),
      },
    };
  });

  if (params.get("format") === "csv") {
    const lines = [
      "H-Office Report",
      `From,${from},To,${to}`,
      "Account,Opening Balance (Rs),Received (Rs),Paid Out (Rs),Balance (Rs)",
      ...result.rows.map((r) =>
        [
          csvCell(r.account_name),
          (r.opening_balance_paisa / 100).toFixed(2),
          (r.received_paisa / 100).toFixed(2),
          (r.paid_out_paisa / 100).toFixed(2),
          (r.balance_paisa / 100).toFixed(2),
        ].join(","),
      ),
      [
        "Total",
        "",
        (result.totals.received_paisa / 100).toFixed(2),
        (result.totals.paid_out_paisa / 100).toFixed(2),
        (result.totals.balance_paisa / 100).toFixed(2),
      ].join(","),
    ];
    return new NextResponse(lines.join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="h-office-report-${from}-${to}.csv"`,
      },
    });
  }
  return NextResponse.json(result);
}
