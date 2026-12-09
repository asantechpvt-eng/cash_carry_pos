import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  buildPurchaseSuggestions,
  groupSuggestionsBySupplier,
} from "@/lib/retail-purchase-suggestions";
import { fetchSuggestionFacts } from "@/lib/retail-stock-truth-store";
import { fetchRetailPhase1Settings } from "@/lib/retail-phase1-settings-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/retail/purchase-suggestions — the buy list: products the
// velocity math says to buy, plus products sitting at/below their
// own reorder point, grouped by last supplier so one tap raises one
// PO per supplier (the last paid cost rides along as the starting
// price). Empty when the tenant switched reorder suggestions OFF.
// Behind retail_catalog. FULL ACCESS for now (owner decision,
// Phase 1): module gate via requireRetailModule (roles OFF today = full access).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailPhase1Settings(client);
      const facts = await fetchSuggestionFacts(client);
      const suggestions = buildPurchaseSuggestions(
        facts,
        settings.retail_reorder_lead_days,
        settings.retail_reorder_enabled,
      );
      return {
        settings: {
          reorder_enabled: settings.retail_reorder_enabled,
          reorder_lead_days: settings.retail_reorder_lead_days,
        },
        suggestions,
        by_supplier: groupSuggestionsBySupplier(suggestions),
      };
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
