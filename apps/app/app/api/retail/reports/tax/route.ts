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
import { requirePermission } from "@/lib/retail-permissions";
import { summarizeTaxReport } from "@/lib/retail-tax";
import { FBR_NOT_ACTIVE_MESSAGE } from "@/lib/retail-fbr";
import { fetchRetailWave3Settings } from "@/lib/retail-wave3-settings-store";
import { resolveReportBranch } from "@/lib/retail-report-route";

// GET /api/retail/reports/tax?month=YYYY-MM — the sales-tax report
// (Wave 3 i3): per tax rate, the period's taxable sales and the tax
// actually collected, from the STORED per-sale tax figures (066) —
// a return is filed from stored figures, never recomputed from
// today's settings. Split by the authority label snapshotted on
// each sale. Owner/supervisor only, retail_counter gate (035 first).
//
// The response carries the exact FBR activation status: the FBR
// machinery is built but INACTIVE (no credentials configured), so
// this report is for the shop's own filing — nothing was submitted
// to any authority by the system.
const ROLES = ["owner", "supervisor"] as const;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function currentMonth(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:sales-tax");
  if (permDenied) return permDenied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;

  const month = new URL(req.url).searchParams.get("month") ?? currentMonth();
  if (!MONTH_RE.test(month)) {
    return badRequest("month must be in YYYY-MM format");
  }

  const report = await withTenant(session.tenantId, async (client) => {
    // Taxable sales per sale: for tax-EXCLUSIVE sales the payable
    // total includes the tax, so taxable = total − tax; for
    // tax-INCLUSIVE sales the total IS the tax-bearing amount.
    // Voided sales are excluded (their tax was never collected).
    const res = await client.query(
      `SELECT tax_rate_percent, tax_authority,
              CASE WHEN tax_inclusive THEN total_paisa
                   ELSE total_paisa - tax_paisa END AS taxable_paisa,
              tax_paisa
         FROM retail_sales
        WHERE status = 'completed'
          AND tax_paisa > 0
          AND to_char(created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = $1
          AND ($2::uuid IS NULL OR branch_id = $2)`,
      [month, branch.branchId],
    );
    const rows = res.rows.map((r) => ({
      tax_rate_percent: num(r.tax_rate_percent),
      tax_authority: r.tax_authority as string,
      taxable_paisa: num(r.taxable_paisa),
      tax_paisa: num(r.tax_paisa),
    }));
    const wave3 = await fetchRetailWave3Settings(client);
    return {
      month,
      tax_authority: wave3.retail_tax_authority,
      gst_on_bills_enabled: wave3.retail_gst_on_bills_enabled,
      fbr_status: FBR_NOT_ACTIVE_MESSAGE,
      ...summarizeTaxReport(rows),
    };
  });

  return NextResponse.json({ report });
}
