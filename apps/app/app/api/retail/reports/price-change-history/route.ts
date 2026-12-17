import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  fetchPriceChangeHistory,
  isPriceHistorySourceSlug,
} from "@/lib/retail-price-history-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/price-change-history?from=YYYY-MM-DD&to=YYYY-MM-DD
//   [&product_id=<uuid>][&actor=<user uuid>]
//   [&source=product-form|bulk|batch-cost|markdown]
// — B Price Change History: every price change for this tenant —
// when it changed, who changed it, old vs new side by side, newest
// first, capped at the latest 500 entries (the response says how
// many match in total and whether the cap cut the list). Tenant
// isolation is the explicit tenant_id filter in the store — the
// audit_log RLS policy is permissive.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "price-change-history");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const productId = params.get("product_id");
  if (productId !== null && !isUuid(productId)) {
    return badRequest("product_id must be a product id");
  }
  const actor = params.get("actor");
  if (actor !== null && !isUuid(actor)) {
    return badRequest("actor must be a user id");
  }
  const sourceRaw = params.get("source");
  if (sourceRaw !== null && !isPriceHistorySourceSlug(sourceRaw)) {
    return badRequest("source must be product-form, bulk, batch-cost or markdown");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchPriceChangeHistory(client, session.tenantId, parsed.from, parsed.to, {
      productId: productId ?? null,
      actorId: actor ?? null,
      source: sourceRaw ?? null,
      branchId: branch.branchId,
    })),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
