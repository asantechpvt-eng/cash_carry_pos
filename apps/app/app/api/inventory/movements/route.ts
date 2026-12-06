import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  optInt,
  readJson,
  reqString,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import {
  MANUAL_KINDS,
  parseQty,
  qtyNum,
  recordManualMovement,
} from "@/lib/inventory";
import { pgErrorResponse } from "@/lib/pg-errors";
import { tradingDayOf } from "@/lib/reports";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALL_KINDS = [
  "purchase", "adjustment", "wastage", "deduction", "reversal", "count_variance",
  "transfer_out", "transfer_in", "production_out", "production_in",
];

// GET /api/inventory/movements?branchId=&ingredientId=&kind=&from=&to=&limit=
// The ledger, newest first — filters by ingredient / kind / trading day.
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
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const ingredientId = q.get("ingredientId");
  const kind = q.get("kind");
  const from = q.get("from");
  const to = q.get("to");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (ingredientId !== null && !isUuid(ingredientId)) return badRequest("ingredientId is invalid");
  if (kind !== null && !ALL_KINDS.includes(kind)) {
    return badRequest(`kind must be one of: ${ALL_KINDS.join(", ")}`);
  }
  for (const [label, v] of [["from", from], ["to", to]] as const) {
    if (v !== null && !DATE_RE.test(v)) return badRequest(`${label} must be YYYY-MM-DD`);
  }
  const limitRaw = q.get("limit");
  const limit = limitRaw === null ? 100 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    return badRequest("limit must be between 1 and 500");
  }

  const rows = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (branchId) { values.push(branchId); where.push(`m.branch_id = $${values.length}`); }
    if (ingredientId) { values.push(ingredientId); where.push(`m.ingredient_id = $${values.length}`); }
    if (kind) { values.push(kind); where.push(`m.kind = $${values.length}`); }
    const day = tradingDayOf("m.created_at");
    if (from) { values.push(from); where.push(`${day} >= $${values.length}::date`); }
    if (to) { values.push(to); where.push(`${day} <= $${values.length}::date`); }
    values.push(limit);
    const res = await client.query(
      `SELECT m.*, i.name AS ingredient_name, i.unit AS ingredient_unit,
              b.name AS branch_name, o.order_number,
              u.full_name AS actor_name,
              count(*) OVER ()::int AS total_count
         FROM stock_movements m
         JOIN ingredients i ON i.id = m.ingredient_id
         JOIN branches b ON b.id = m.branch_id
         LEFT JOIN orders o ON o.id = m.order_id
         LEFT JOIN users u ON u.id = m.created_by
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY m.created_at DESC
        LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  });
  const total = rows.length ? Number(rows[0].total_count ?? rows.length) : 0;
  return NextResponse.json({
    movements: rows.map((r) => {
      const { total_count: _totalCount, ...rest } = r;
      return { ...rest, qty_delta: qtyNum(r.qty_delta) };
    }),
    total,
  });
}

// POST /api/inventory/movements — a MANUAL ledger entry. Only purchase,
// adjustment and wastage are writable here; deduction / reversal /
// count_variance are written by the system (payment hook, count close)
// and attempting them is a 400 — the ledger's kinds stay honest.
// Sign rules: purchase is +, wastage is −, adjustment is signed.
// A reason (note) is mandatory for adjustment and wastage.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.ingredientId)) return badRequest("ingredientId is required");
  const kind = body.kind;
  if (!MANUAL_KINDS.includes(kind as (typeof MANUAL_KINDS)[number])) {
    return badRequest(
      `kind must be one of: ${MANUAL_KINDS.join(", ")} (deduction/reversal/count_variance/transfer/production kinds are system-written)`,
    );
  }
  const qtyDelta = parseQty(body.qtyDelta, { allowNegative: true });
  if (qtyDelta === null) return badRequest("qtyDelta must not be 0 (up to 3 decimals)");
  if (kind === "purchase" && qtyDelta <= 0) return badRequest("A purchase quantity must be positive");
  if (kind === "wastage" && qtyDelta >= 0) return badRequest("A wastage quantity must be negative");
  const note = body.note === undefined || body.note === null ? null : reqString(body.note, 500);
  if (body.note !== undefined && body.note !== null && note === null) {
    return badRequest("note must be a non-empty string");
  }
  if ((kind === "adjustment" || kind === "wastage") && !note) {
    return badRequest(`A reason (note) is required for a ${kind}`);
  }
  const unitCostPaisa =
    body.unitCostPaisa === undefined || body.unitCostPaisa === null
      ? null
      : optInt(body.unitCostPaisa, -1, 0, 100_000_000);
  if (unitCostPaisa === null && body.unitCostPaisa !== undefined && body.unitCostPaisa !== null) {
    return badRequest("unitCostPaisa must be a non-negative integer");
  }
  try {
    const row = await withTenant(session.tenantId, (client) =>
      recordManualMovement(client, session, {
        branchId: body.branchId as string,
        ingredientId: body.ingredientId as string,
        kind: kind as (typeof MANUAL_KINDS)[number],
        qtyDelta,
        unitCostPaisa,
        note,
      }),
    );
    if (!row) return badRequest("Ingredient not found (or inactive)");
    return NextResponse.json(
      { movement: { ...row, qty_delta: qtyNum(row.qty_delta) } },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
