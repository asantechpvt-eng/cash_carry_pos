import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  GROUPING_TABLES,
  groupingInsertSql,
  groupingListSql,
  parseGroupingWrite,
  type GroupingKind,
  type GroupingRow,
} from "@/lib/retail-product-grouping";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/product-grouping (Candela C2, 170) — the REAL product
// hierarchy above the flat `category` text: Line Item >
// Sub-category > Product Group. Every route is behind
// requireFeature("retail_catalog") + the products module (the
// catalog form's "+" popups and the categories page's management
// sections both write through here).
//
//   GET    -> { lineItems, subcategories, productGroups } (each row
//             carries its product count)
//   POST   -> { kind, name, parentId? } creates one row (201)
//   PATCH  -> { kind, id, name } renames one row (a colliding name
//             is a 409, never a merge)
//   DELETE -> { kind, id } removes one row — refused with 409 while
//             any product still carries it (clear the products first)
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

const TABLES = GROUPING_TABLES;

async function fetchLists(client: PoolClient) {
  const out: Record<string, GroupingRow[]> = {};
  for (const kind of Object.keys(TABLES) as GroupingKind[]) {
    const res = await client.query(groupingListSql(kind));
    out[
      kind === "line-item"
        ? "lineItems"
        : kind === "subcategory"
          ? "subcategories"
          : "productGroups"
    ] = res.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      parent_id: (r.parent_id as string | null) ?? null,
      is_active: r.is_active as boolean,
      product_count: Number(r.product_count),
    }));
  }
  return out;
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const lists = await withTenant(session.tenantId, (client) => fetchLists(client));
  return NextResponse.json(lists);
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseGroupingWrite(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { parentCol, audit: auditAction } = TABLES[parsed.kind];
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        groupingInsertSql(parsed.kind),
        parentCol
          ? [session.tenantId, parsed.name, parsed.parentId]
          : [session.tenantId, parsed.name],
      );
      await audit(client, session, `${auditAction}.create`, "product_grouping", res.rows[0].id, {
        kind: parsed.kind,
        name: parsed.name,
      });
      return res.rows[0];
    });
    return NextResponse.json(
      {
        row: {
          id: row.id as string,
          name: row.name as string,
          parent_id: (row.parent_id as string | null) ?? null,
          is_active: row.is_active as boolean,
          product_count: 0,
        },
      },
      { status: 201 },
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return error(409, `A ${parsed.kind === "line-item" ? "line item" : parsed.kind === "subcategory" ? "sub-category" : "product group"} named "${parsed.name}" already exists`);
    }
    if ((err as { code?: string }).code === "23503") {
      return badRequest("The parent grouping no longer exists — reload and try again.");
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseGroupingWrite(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const rawId = (body as Record<string, unknown>).id;
  if (typeof rawId !== "string" || rawId.trim() === "") {
    return badRequest("id is required");
  }
  const { table, audit: auditAction } = TABLES[parsed.kind];
  try {
    const updated = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE ${table} SET name = $1, updated_at = now() WHERE id = $2 RETURNING id`,
        [parsed.name, rawId],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, `${auditAction}.rename`, "product_grouping", rawId, {
        kind: parsed.kind,
        name: parsed.name,
      });
      return res.rows[0];
    });
    if (!updated) return error(404, "That grouping no longer exists — reload the list and try again.");
    return NextResponse.json({ ok: true });
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return error(409, `A ${parsed.kind === "line-item" ? "line item" : parsed.kind === "subcategory" ? "sub-category" : "product group"} named "${parsed.name}" already exists`);
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const kind = (body as Record<string, unknown>).kind;
  const rawId = (body as Record<string, unknown>).id;
  if (kind !== "line-item" && kind !== "subcategory" && kind !== "product-group") {
    return badRequest("kind must be 'line-item', 'subcategory' or 'product-group'");
  }
  if (typeof rawId !== "string" || rawId.trim() === "") {
    return badRequest("id is required");
  }
  const { table, productCol, audit: auditAction } = TABLES[kind as GroupingKind];
  const outcome = await withTenant(session.tenantId, async (client) => {
    const inUse = await client.query(
      `SELECT count(*) AS n FROM products WHERE ${productCol} = $1`,
      [rawId],
    );
    const n = Number(inUse.rows[0]?.n ?? 0);
    if (n > 0) {
      return { inUse: n };
    }
    const res = await client.query(`DELETE FROM ${table} WHERE id = $1 RETURNING id`, [rawId]);
    if (res.rowCount === 0) return { missing: true };
    await audit(client, session, `${auditAction}.delete`, "product_grouping", rawId, {
      kind,
    });
    return { deleted: true };
  });
  if ("inUse" in outcome) {
    return error(
      409,
      `This ${kind === "line-item" ? "line item" : kind === "subcategory" ? "sub-category" : "product group"} is used by ${outcome.inUse} product${outcome.inUse === 1 ? "" : "s"} — move those products first.`,
    );
  }
  if ("missing" in outcome) return error(404, "That grouping no longer exists — reload the list and try again.");
  return NextResponse.json({ ok: true });
}
