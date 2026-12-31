import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  fetchCountDetail,
  fetchCountVarianceValue,
  finalizeCount,
  type CountVarianceLine,
} from "@/lib/retail-stock-counts-store";
import { fetchRetailCashSettings } from "@/lib/retail-cash-settings-store";
import { verifySupervisorPassword } from "@/lib/approver";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";

// POST /api/retail/stock/counts/[id]/finalize (057, Wave 1 c4) —
// applies every variance to stock and writes the adjustment ledger
// rows, in one transaction. Owner + supervisor only.
//
// (165, Phase 2 — count variance approval) Before anything is
// applied, every line's variance is valued at its batch cost; when
// the largest line value exceeds the tenant's variance threshold
// (default Rs 1,000), finalizing needs a supervisor password. Without
// one the route answers 409 { approvalRequired: true,
// maxVariancePaisa, lines } and NOTHING is applied; with a valid
// PIN the count finalizes and the approver is recorded on the
// adjustment rows (approved_by) and in the audit trail.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const body = await readJson(req);
  const approvalPassword = body?.approvalPassword ?? body?.approval_pin ?? null;
  if (approvalPassword !== null && typeof approvalPassword !== "string") {
    return badRequest("approvalPassword must be a supervisor password");
  }
  // The outcome type is declared explicitly, not inferred: a
  // withTenant callback returning a success/error union infers
  // optional properties, and the `"error" in outcome` narrowing
  // below then reads status/missing as possibly-undefined — the
  // same declaration the void route uses for the same reason.
  type Outcome =
    | { count: Awaited<ReturnType<typeof fetchCountDetail>> }
    | { error: string; missing?: boolean }
    | { error: string; status: number }
    | {
        approvalRequired: true;
        maxVariancePaisa: number;
        thresholdPaisa: number;
        lines: CountVarianceLine[];
      };
  const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
    // The head checks first, so a missing / already-finalized /
    // half-counted count reports its own error instead of asking
    // for a supervisor password it cannot use. finalizeCount re-checks
    // the same guards under its FOR UPDATE lock; the race between
    // the two reads cannot apply anything twice.
    const head = await client.query("SELECT status FROM retail_stock_counts WHERE id = $1", [id]);
    if (head.rowCount === 0) return { error: "Stock count not found", missing: true };
    if (head.rows[0].status !== "draft") return { error: "This count has already been finalized" };
    const uncounted = await client.query(
      "SELECT COUNT(*)::int AS n FROM retail_stock_count_lines WHERE count_id = $1 AND counted_qty IS NULL",
      [id],
    );
    if (Number(uncounted.rows[0]?.n ?? 0) > 0) {
      return { error: `${Number(uncounted.rows[0].n)} line(s) have not been counted yet` };
    }
    const settings = await fetchRetailCashSettings(client);
    const valued = await fetchCountVarianceValue(client, id);
    if (valued.maxVariancePaisa > settings.retail_count_variance_threshold_paisa) {
      if (!approvalPassword) {
        return {
          approvalRequired: true,
          maxVariancePaisa: valued.maxVariancePaisa,
          thresholdPaisa: settings.retail_count_variance_threshold_paisa,
          lines: valued.lines.filter((l) => l.value_paisa > 0),
        };
      }
      const approver = await verifySupervisorPassword(client, approvalPassword);
      if (!approver) return { error: "Incorrect supervisor password", status: 401 };
      return finalizeCount(client, session, id, { approvedBy: approver.userId });
    }
    return finalizeCount(client, session, id);
  });
  if ("approvalRequired" in outcome) {
    return NextResponse.json(
      {
        error: "A supervisor password is required: this count has a variance larger than the approval limit",
        approvalRequired: true,
        maxVariancePaisa: outcome.maxVariancePaisa,
        thresholdPaisa: outcome.thresholdPaisa,
        lines: outcome.lines,
      },
      { status: 409 },
    );
  }
  if ("error" in outcome) {
    if ("status" in outcome) return error(outcome.status, outcome.error);
    return outcome.missing ? notFound(outcome.error) : error(400, outcome.error);
  }
  return NextResponse.json({ count: outcome.count });
}
