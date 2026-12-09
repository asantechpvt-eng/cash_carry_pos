import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  fetchMarkdownBatches,
  setBatchMarkdown,
} from "@/lib/retail-stock-truth-store";
import { fetchRetailPhase1Settings } from "@/lib/retail-phase1-settings-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/stock/markdown — near-expiry markdown (167, Phase 1).
// GET lists the batches that are marked right now: a batch with a
// MANUAL percent, or a batch inside the owner's markdown rule
// window (the rule is computed at read time and never stored, so
// switching it off un-marks every rule markdown at once; the rule
// defaults OFF — manual-only until the owner turns it on).
// POST { batchId, percent | null } sets (or clears) a batch's
// MANUAL markdown — manual always wins over the rule. Behind
// retail_catalog. FULL ACCESS for now (owner decision, Phase 1):
// module gate via requireRetailModule (roles OFF today = full access).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailPhase1Settings(client);
      const batches = await fetchMarkdownBatches(client, {
        enabled: settings.retail_markdown_enabled,
        percent: settings.retail_markdown_percent,
        hoursBeforeExpiry: settings.retail_markdown_hours_before_expiry,
      });
      return {
        rule: {
          enabled: settings.retail_markdown_enabled,
          percent: settings.retail_markdown_percent,
          hours_before_expiry: settings.retail_markdown_hours_before_expiry,
        },
        batches,
      };
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "price_change");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const batchId = body.batchId ?? body.batch_id;
  if (typeof batchId !== "string" || !isUuid(batchId)) {
    return badRequest("batchId is required");
  }
  const rawPercent = body.percent;
  let percent: number | null = null;
  if (rawPercent !== null && rawPercent !== undefined) {
    const n = Number(rawPercent);
    if (!Number.isInteger(n) || n < 0 || n > 100) {
      return badRequest("Markdown must be a whole percent between 0 and 100");
    }
    percent = n;
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      setBatchMarkdown(client, session, batchId, percent),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({ batch: outcome });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
