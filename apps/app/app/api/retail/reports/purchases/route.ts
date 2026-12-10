import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchPurchases } from "@/lib/retail-purchases-store";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";

// GET /api/retail/reports/purchases?from=YYYY-MM-DD&to=YYYY-MM-DD —
// the retail purchases report (Phase 5, Xona parity): goods received
// notes in the range, newest first. Owner/supervisor only, gated on
// retail_counter (035 business-type gate first).
//
// A GRN is a purchase once received; draft notes are listed with
// their status so the screen can say so — only received notes add
// stock. Defaults to the current calendar month.
//
// (Dec 8, 2026 — branch-wise stock) ?branch=<id|all> narrows the
// notes to one branch's GRNs (a NULL branch_id is a legacy row and
// counts as the Main Branch). Response carries branch_filter +
// all_branches for the picker.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const today = todayInTenantTz();
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !isRealDate(from)) {
    return badRequest("from must be a valid date in YYYY-MM-DD format");
  }
  if (!DATE_RE.test(to) || !isRealDate(to)) {
    return badRequest("to must be a valid date in YYYY-MM-DD format");
  }
  if (from > to) return badRequest("from must be on or before to");

  // Custom Report Builder (owner Dec 7, 2026): one supplier only.
  const supplierId = params.get("supplier_id");
  if (supplierId !== null && !/^[0-9a-f-]{36}$/i.test(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }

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
  if ("error" in scoped) {
    return NextResponse.json({ error: scoped.error }, { status: 403 });
  }
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });

  const { grns, purchase_returns, totals } = await withTenant(session.tenantId, async (client) => {
    const mainRow = await client.query(
      "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
    );
    const mainBranchId = (mainRow.rows[0]?.id as string | null) ?? null;
    return fetchPurchases(client, { from, to, supplierId: supplierId ?? null, branchId, mainBranchId });
  });

  return NextResponse.json({
    from,
    to,
    grns,
    purchase_returns,
    totals,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
