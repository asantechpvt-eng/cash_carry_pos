import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optInt,
  optString,
  readJson,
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
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };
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

// PUT /api/inventory/ingredients/[id] — edit name/unit/cost/reorder.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid ingredient id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const v = optString(body.name, 120);
    if (!v) return badRequest("name must be a non-empty string");
    fields.name = v;
  }
  // Urdu name (079, gap G13): a string to set, blank/null to
  // clear — optString already maps blank to null.
  if (body.nameUr !== undefined) {
    const v = optString(body.nameUr, 120);
    if (v === undefined) {
      return badRequest("nameUr must be a string of at most 120 characters");
    }
    fields.name_ur = v;
  }
  if (body.unit !== undefined) {
    if (!INGREDIENT_UNITS.includes(body.unit as IngredientUnit)) {
      return badRequest(`unit must be one of: ${INGREDIENT_UNITS.join(", ")}`);
    }
    fields.unit = body.unit;
  }
  // The rate (070): costRateMilliPaisa is the exact rate and wins
  // when sent; the legacy costPerUnitPaisa is still accepted
  // (× 1000). Whichever arrives, BOTH columns are written — the
  // stored integer column is always round(milli / 1000) — so the two
  // can never disagree.
  if (body.costRateMilliPaisa !== undefined || body.costPerUnitPaisa !== undefined) {
    let milli: number;
    if (body.costRateMilliPaisa !== undefined) {
      const m = optInt(body.costRateMilliPaisa, -1, 0, 100_000_000_000);
      if (m === null || m < 0) {
        return badRequest("costRateMilliPaisa must be a non-negative integer");
      }
      milli = m;
    } else {
      const v = optInt(body.costPerUnitPaisa, -1, 0, 100_000_000);
      if (v === null || v < 0) return badRequest("costPerUnitPaisa must be a non-negative integer");
      milli = basePaisaToMilliPaisa(v);
    }
    fields.cost_rate_milli_paisa = milli;
    fields.cost_per_unit_paisa = milliPaisaToBasePaisa(milli);
  }
  if (body.reorderLevel !== undefined) {
    const v = parseQty(body.reorderLevel, { allowZero: true });
    if (v === null) return badRequest("reorderLevel must be 0 or more");
    fields.reorder_level = v;
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (body.sortOrder !== undefined) {
    const v = optInt(body.sortOrder, 0, -10000, 10000);
    if (v === null) return badRequest("sortOrder must be an integer");
    fields.sort_order = v;
  }
  // Customizable fields (054): category, purchase unit, custom details.
  const custom = parseCustomFields(body);
  if ("error" in custom) return badRequest(custom.error);
  Object.assign(fields, custom.out);
  // Section + usual vendor (069): uuid to set, null to clear. The FK
  // under RLS refuses an id from another tenant.
  if (body.sectionId !== undefined) {
    if (body.sectionId !== null && !isUuid(body.sectionId)) {
      return badRequest("sectionId must be a section id or null");
    }
    fields.section_id = body.sectionId;
  }
  if (body.supplierId !== undefined) {
    if (body.supplierId !== null && !isUuid(body.supplierId)) {
      return badRequest("supplierId must be a supplier id or null");
    }
    fields.supplier_id = body.supplierId;
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const { sets, values } = buildUpdate(fields);
      values.push(id);
      const res = await client.query(
        `UPDATE ingredients SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${values.length} RETURNING ${COLS}`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "inventory.ingredient.update", "ingredient", id, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Ingredient not found");
    return NextResponse.json({ ingredient: present(row) });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/inventory/ingredients/[id] — deactivate. Ingredients are
// never hard-deleted: the ledger references them (RESTRICT), and a
// deactivated ingredient keeps its history readable forever.
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid ingredient id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE ingredients SET is_active = false, updated_at = now()
        WHERE id = $1 RETURNING ${COLS}`,
      [id],
    );
    if (res.rowCount === 0) return null;
    await audit(client, session, "inventory.ingredient.deactivate", "ingredient", id, {});
    return res.rows[0];
  });
  if (!row) return notFound("Ingredient not found");
  return NextResponse.json({ ingredient: present(row) });
}
