import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optBool,
  optInt,
  optString,
  readJson,
  reqString,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import {
  INGREDIENT_UNITS,
  baseUnitOf,
  parseQty,
  type IngredientUnit,
} from "@/lib/inventory";
import {
  basePaisaToMilliPaisa,
  milliPaisaToBasePaisa,
  parseCustomFields,
} from "@/lib/inventory-custom";
import { pgErrorResponse } from "@/lib/pg-errors";

const COLS =
  "id, name, name_ur, unit, cost_per_unit_paisa, cost_rate_milli_paisa, reorder_level, is_active, sort_order, " +
  "category, purchase_unit_label, purchase_unit_qty, custom_details, " +
  "section_id, supplier_id, created_at, updated_at";

function present(row: Record<string, unknown>) {
  return {
    ...row,
    // pg returns BIGINT as a string — the rate must reach clients as
    // a number (070).
    cost_rate_milli_paisa: Number(row.cost_rate_milli_paisa ?? 0),
    reorder_level: Number(row.reorder_level ?? 0),
    purchase_unit_qty:
      row.purchase_unit_qty === null || row.purchase_unit_qty === undefined
        ? null
        : Number(row.purchase_unit_qty),
    custom_details: Array.isArray(row.custom_details) ? row.custom_details : [],
    base_unit: baseUnitOf(String(row.unit)),
  };
}

// GET/POST /api/inventory/ingredients
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const includeInactive =
    new URL(req.url).searchParams.get("includeInactive") === "true";
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLS} FROM ingredients
        ${includeInactive ? "" : "WHERE is_active = true"}
        ORDER BY sort_order, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ ingredients: rows.map(present) });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Ingredient name is required");
  // Optional Urdu name (079, gap G13) — same rule as menu items:
  // a string of at most 120 chars; blank/absent stores NULL and
  // the ingredient behaves exactly as before.
  const nameUr = optString(body.nameUr, 120);
  if (nameUr === undefined) {
    return badRequest("nameUr must be a string of at most 120 characters");
  }
  const unit = body.unit ?? "pcs";
  if (!INGREDIENT_UNITS.includes(unit as IngredientUnit)) {
    return badRequest(`unit must be one of: ${INGREDIENT_UNITS.join(", ")}`);
  }
  // The rate is per ONE base unit (g / ml / pc). Since 070 it is
  // stored EXACTLY as milli-paisa (costRateMilliPaisa — Rs 495/kg is
  // 49,500, not the 50 paisa/g the integer column used to round it
  // to); the legacy costPerUnitPaisa is still accepted and converted
  // × 1000, and the stored shadow column is derived from the milli
  // rate, so both columns always agree.
  let milli: number;
  if (body.costRateMilliPaisa !== undefined && body.costRateMilliPaisa !== null) {
    const m = optInt(body.costRateMilliPaisa, -1, 0, 100_000_000_000);
    if (m === null || m < 0) {
      return badRequest("costRateMilliPaisa must be a whole number, 0 or more");
    }
    milli = m;
  } else {
    const cost = optInt(body.costPerUnitPaisa, 0, 0, 100_000_000);
    if (cost === null) return badRequest("costPerUnitPaisa must be a whole number, 0 or more");
    milli = basePaisaToMilliPaisa(cost);
  }
  const cost = milliPaisaToBasePaisa(milli);
  const reorder = body.reorderLevel === undefined ? 0 : parseQty(body.reorderLevel, { allowZero: true });
  if (reorder === null) return badRequest("reorderLevel must be 0 or more (up to 3 decimals)");
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");
  const custom = parseCustomFields(body);
  if ("error" in custom) return badRequest(custom.error);
  // Section + usual vendor (069): optional tags, uuid or null. Their
  // existence in this tenant is enforced by the FK under RLS (a
  // foreign id fails the insert as a referenced-record error).
  const sectionId = body.sectionId ?? null;
  if (sectionId !== null && !isUuid(sectionId)) {
    return badRequest("sectionId must be a section id or null");
  }
  const supplierId = body.supplierId ?? null;
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplierId must be a supplier id or null");
  }
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ingredients
           (tenant_id, name, name_ur, unit, cost_per_unit_paisa, cost_rate_milli_paisa,
            reorder_level, is_active, sort_order,
            category, purchase_unit_label, purchase_unit_qty, custom_details,
            section_id, supplier_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING ${COLS}`,
        [
          session.tenantId, name, nameUr, unit, cost, milli, reorder, optBool(body.isActive) ?? true, sortOrder,
          custom.out.category ?? null,
          custom.out.purchase_unit_label ?? null,
          custom.out.purchase_unit_qty ?? null,
          custom.out.custom_details ?? "[]",
          sectionId,
          supplierId,
        ],
      );
      await audit(client, session, "inventory.ingredient.create", "ingredient", res.rows[0].id, {
        name, unit, cost_per_unit_paisa: cost, cost_rate_milli_paisa: milli,
        category: custom.out.category ?? null,
      });
      return res.rows[0];
    });
    return NextResponse.json({ ingredient: present(row) }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
