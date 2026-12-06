import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { baseUnitOf } from "@/lib/inventory";
import {
  canSeeStockValue,
  isUsagePeriod,
  memberDemandView,
} from "@/lib/section-inventory";
import {
  fetchSection,
  fetchSectionStock,
  fetchSectionUsage,
  fetchUserAssignment,
  listDemandTemplates,
  listDemands,
  resolveBranchId,
} from "@/lib/section-inventory-server";

// GET /api/inventory/my-section?period=today|week|month — the
// section staff member's whole world (069): ONLY their own section's
// ingredients with live stock (+ a one-tap demand suggestion where
// stock is at/below reorder level), how much stock their section has
// USED in the period (same attribution rule as the owner's section
// consumption report), and their section's demand history. Any
// signed-in role may read it; what comes back is scoped to the
// caller's assignment server-side — the caller's section is read
// from their own user row, never from a parameter, so another
// section's stock or usage is never in the response. A user with no
// section gets { section: null } and the screen explains how
// assignment works.
//
// Money rule (owner decision, Oct 22, 2026): stock and usage here
// are quantities by construction, and the demand history rides
// WITHOUT its line costs for any role outside the stock-value set
// (canSeeStockValue) — the shared demand read model carries billed
// unit costs and standing rates for the demand book, but a section
// member's world is quantities only, so the money fields are
// stripped here, server-side, before anything is serialised.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const role = await sessionRole(session);
  const periodRaw = new URL(req.url).searchParams.get("period") ?? "today";
  if (!isUsagePeriod(periodRaw)) {
    return badRequest("period must be one of: today, week, month");
  }
  const data = await withTenant(session.tenantId, async (client) => {
    const assignment = await fetchUserAssignment(client, session.userId);
    if (!assignment.section_id) return { section: null as null };
    const section = await fetchSection(client, assignment.section_id);
    if (!section) return { section: null as null };
    const branchId = await resolveBranchId(client, assignment.branch_id);
    const items = branchId
      ? await fetchSectionStock(client, branchId, section.id)
      : [];
    const usage = branchId
      ? await fetchSectionUsage(client, {
          branchId,
          sectionId: section.id,
          period: periodRaw,
        })
      : { period: periodRaw, from: null, to: null, usage: [] };
    const demandRows = await listDemands(client, {
      sectionId: section.id,
      limit: 50,
    });
    // Demand templates (081): this section's standing orders for
    // the New Demand form's picker — own section only, quantities
    // and urgencies only (template lines carry no costs at all).
    const templates = await listDemandTemplates(client, {
      sectionId: section.id,
    });
    const demands = canSeeStockValue(role)
      ? demandRows
      : demandRows.map((d) => memberDemandView(d));
    // The demand form's picker: the tenant's ingredient NAMES and
    // units only — no stock figures and no costs. A section asks for
    // what it needs (any ingredient); another section's stock levels
    // are never exposed here, only this section's own (items above).
    // Train 39 adds the purchase-unit label + factor: catalogue
    // metadata of the same class as `unit` itself, which the form's
    // unit switcher needs to offer "2 packets" — still no stock
    // figures and no costs.
    const allIngredients = await client.query(
      `SELECT id, name, name_ur, unit, purchase_unit_label, purchase_unit_qty FROM ingredients
        WHERE is_active = true ORDER BY name`,
    );
    return {
      section: { id: section.id, name: section.name },
      branch_id: branchId,
      items,
      usage,
      demands,
      templates,
      all_ingredients: allIngredients.rows.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        // Urdu name (079, gap G13) — a display label of the same
        // class as the name itself; shown under it on this
        // staff-facing screen and searchable in the picker.
        name_ur: (r.name_ur as string | null) ?? null,
        unit: r.unit as string,
        base_unit: baseUnitOf(String(r.unit)),
        purchase_unit_label: (r.purchase_unit_label as string | null) ?? null,
        purchase_unit_qty:
          r.purchase_unit_qty === null || r.purchase_unit_qty === undefined
            ? null
            : Number(r.purchase_unit_qty),
        in_section: items.some((i) => i.ingredient_id === r.id),
      })),
    };
  });
  return NextResponse.json(data);
}
