import { NextResponse } from "next/server";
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
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  listSalespersons,
  parseSalespersonCreate,
  parseSalespersonUpdate,
} from "@/lib/retail-salespersons";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/salespersons (Candela C5, 173) — the salesperson
// master the counter picks from (the C1 header-strip Salesperson
// slot). The counter reads it (GET) and adds to it from the till
// (POST, any counter role — a cashier names the person serving the
// customer); renames and deactivation are owner / supervisor only
// (PATCH). Names are unique per tenant, case-insensitive — a
// collision is a plain 409, never a merge. Deactivation never
// deletes: old sales keep their salesperson snapshot.
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const CREATE_ROLES = ["owner", "supervisor", "cashier"] as const;
const MANAGE_ROLES = ["owner", "supervisor"] as const;

async function gates(
  session: SessionClaims,
  roles: readonly string[],
) {
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "counter");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...roles]);
  if (denied) return denied;
  return null;
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, READ_ROLES);
  if (denied) return denied;
  const salespersons = await withTenant(session.tenantId, (client) =>
    listSalespersons(client),
  );
  return NextResponse.json({ salespersons });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, CREATE_ROLES);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "users_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseSalespersonCreate(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    // The outcome is typed explicitly: the inferred union of the
    // callback's returns does not narrow cleanly on `"error" in`
    // (the `as const` error objects widen status to number |
    // undefined), so the annotation keeps the 409/404 leg honest.
    type Created =
      | { id: string; name: string; code: string | null; phone: string | null; is_active: boolean }
      | { error: string; status: number };
    const created: Created = await withTenant(session.tenantId, async (client) => {
      const clash = await client.query(
        `SELECT id FROM retail_salespersons
          WHERE tenant_id = $1 AND lower(btrim(name)) = lower(btrim($2))`,
        [session.tenantId, parsed.name],
      );
      if (clash.rows.length > 0) {
        return { error: "A salesperson with this name already exists", status: 409 } as const;
      }
      if (parsed.code !== null) {
        const codeClash = await client.query(
          `SELECT id FROM retail_salespersons
            WHERE tenant_id = $1 AND code IS NOT NULL AND lower(btrim(code)) = lower(btrim($2))`,
          [session.tenantId, parsed.code],
        );
        if (codeClash.rows.length > 0) {
          return { error: "A salesperson with this code already exists", status: 409 } as const;
        }
      }
      const res = await client.query(
        `INSERT INTO retail_salespersons (tenant_id, name, code, phone, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, code, phone, is_active`,
        [session.tenantId, parsed.name, parsed.code, parsed.phone, session.userId],
      );
      const row = res.rows[0];
      await audit(client, session, "retail.salesperson.create", "retail_salesperson", row.id as string, {
        name: row.name as string,
        code: (row.code as string | null) ?? null,
      });
      return {
        id: row.id as string,
        name: row.name as string,
        code: (row.code as string | null) ?? null,
        phone: (row.phone as string | null) ?? null,
        is_active: row.is_active as boolean,
      };
    });
    if ("error" in created) return error(created.status, created.error);
    return NextResponse.json({ salesperson: created }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, MANAGE_ROLES);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "users_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseSalespersonUpdate(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    // Same explicit outcome type as POST (see above) — the
    // inferred union does not narrow cleanly on `"error" in`.
    type Updated =
      | { id: string; name: string; code: string | null; phone: string | null; is_active: boolean }
      | { error: string; status: number };
    const updated: Updated = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT id, name, code, phone, is_active FROM retail_salespersons WHERE id = $1`,
        [parsed.id],
      );
      const row = existing.rows[0];
      if (!row) return { error: "Salesperson not found", status: 404 } as const;
      if (parsed.name !== undefined) {
        const clash = await client.query(
          `SELECT id FROM retail_salespersons
            WHERE tenant_id = $1 AND lower(btrim(name)) = lower(btrim($2)) AND id <> $3`,
          [session.tenantId, parsed.name, parsed.id],
        );
        if (clash.rows.length > 0) {
          return { error: "A salesperson with this name already exists", status: 409 } as const;
        }
      }
      if (parsed.code !== undefined && parsed.code !== null) {
        const codeClash = await client.query(
          `SELECT id FROM retail_salespersons
            WHERE tenant_id = $1 AND code IS NOT NULL AND lower(btrim(code)) = lower(btrim($2)) AND id <> $3`,
          [session.tenantId, parsed.code, parsed.id],
        );
        if (codeClash.rows.length > 0) {
          return { error: "A salesperson with this code already exists", status: 409 } as const;
        }
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      if (parsed.name !== undefined) {
        values.push(parsed.name);
        sets.push(`name = $${values.length}`);
      }
      if (parsed.code !== undefined) {
        values.push(parsed.code);
        sets.push(`code = $${values.length}`);
      }
      if (parsed.phone !== undefined) {
        values.push(parsed.phone);
        sets.push(`phone = $${values.length}`);
      }
      if (parsed.is_active !== undefined) {
        values.push(parsed.is_active);
        sets.push(`is_active = $${values.length}`);
      }
      sets.push("updated_at = now()");
      values.push(parsed.id);
      const res = await client.query(
        `UPDATE retail_salespersons SET ${sets.join(", ")} WHERE id = $${values.length}
         RETURNING id, name, code, phone, is_active`,
        values,
      );
      const updatedRow = res.rows[0];
      await audit(client, session, "retail.salesperson.update", "retail_salesperson", parsed.id, {
        name: updatedRow.name as string,
        code: (updatedRow.code as string | null) ?? null,
        is_active: updatedRow.is_active as boolean,
      });
      return {
        id: updatedRow.id as string,
        name: updatedRow.name as string,
        code: (updatedRow.code as string | null) ?? null,
        phone: (updatedRow.phone as string | null) ?? null,
        is_active: updatedRow.is_active as boolean,
      };
    });
    if ("error" in updated) return error(updated.status, updated.error);
    return NextResponse.json({ salesperson: updated });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
