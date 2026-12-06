// Salesperson master (Candela C5, 173; SP Code 188, Candela
// D3/I3) — the staff list the counter picks from (the C1
// header-strip Salesperson slot), recorded on the sale. Names are
// unique per tenant, case-insensitive — the DB enforces it
// (uq_retail_salespersons_tenant_name); the API pre-checks so a
// collision is a plain 409, never a raw error. The SP Code
// (188) follows the same rule when set
// (uq_retail_salespersons_tenant_code). Deactivation (never
// delete) keeps old sales' snapshots intact.
import type { PoolClient } from "pg";

export interface SalespersonRow {
  id: string;
  name: string;
  code: string | null;
  phone: string | null;
  is_active: boolean;
}

export function salespersonListSql(): string {
  return `SELECT id, name, code, phone, is_active
            FROM retail_salespersons
           ORDER BY is_active DESC, name ASC`;
}

/** (188) Parse the optional SP Code field. Blank clears it. */
export function parseSalespersonCode(
  value: unknown,
): { code: string | null } | { error: string } {
  if (value === undefined || value === null) return { code: null };
  if (typeof value !== "string") return { error: "code must be a string" };
  const trimmed = value.trim();
  if (trimmed.length > 20) return { error: "code must be at most 20 characters" };
  return { code: trimmed === "" ? null : trimmed };
}

export function parseSalespersonCreate(
  body: Record<string, unknown>,
): { name: string; code: string | null; phone: string | null } | { error: string } {
  if (typeof body.name !== "string" || body.name.trim().length === 0) {
    return { error: "Salesperson name is required" };
  }
  const name = body.name.trim();
  if (name.length > 120) {
    return { error: "Salesperson name must be at most 120 characters" };
  }
  const parsedCode = parseSalespersonCode(body.code);
  if ("error" in parsedCode) return parsedCode;
  let phone: string | null = null;
  if (body.phone !== undefined && body.phone !== null) {
    if (typeof body.phone !== "string") {
      return { error: "phone must be a string" };
    }
    const trimmed = body.phone.trim();
    if (trimmed.length > 30) {
      return { error: "phone must be at most 30 characters" };
    }
    phone = trimmed === "" ? null : trimmed;
  }
  return { name, code: parsedCode.code, phone };
}

export function parseSalespersonUpdate(
  body: Record<string, unknown>,
):
  | { id: string; name?: string; code?: string | null; phone?: string | null; is_active?: boolean }
  | { error: string } {
  if (typeof body.id !== "string" || body.id.length === 0) {
    return { error: "Salesperson id is required" };
  }
  const out: {
    id: string;
    name?: string;
    code?: string | null;
    phone?: string | null;
    is_active?: boolean;
  } = { id: body.id };
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim().length === 0) {
      return { error: "Salesperson name is required" };
    }
    if (body.name.trim().length > 120) {
      return { error: "Salesperson name must be at most 120 characters" };
    }
    out.name = body.name.trim();
  }
  if (body.code !== undefined) {
    const parsedCode = parseSalespersonCode(body.code);
    if ("error" in parsedCode) return parsedCode;
    out.code = parsedCode.code;
  }
  if (body.phone !== undefined) {
    if (body.phone !== null && typeof body.phone !== "string") {
      return { error: "phone must be a string" };
    }
    const trimmed = typeof body.phone === "string" ? body.phone.trim() : "";
    if (trimmed.length > 30) {
      return { error: "phone must be at most 30 characters" };
    }
    out.phone = trimmed === "" ? null : trimmed;
  }
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== "boolean") {
      return { error: "is_active must be true or false" };
    }
    out.is_active = body.is_active;
  }
  if (
    out.name === undefined &&
    out.code === undefined &&
    out.phone === undefined &&
    out.is_active === undefined
  ) {
    return { error: "Nothing to update" };
  }
  return out;
}

export async function listSalespersons(
  client: PoolClient,
): Promise<SalespersonRow[]> {
  const res = await client.query(salespersonListSql());
  return res.rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    code: (r.code as string | null) ?? null,
    phone: (r.phone as string | null) ?? null,
    is_active: r.is_active as boolean,
  }));
}
