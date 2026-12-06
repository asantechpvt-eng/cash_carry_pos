// Bank master (Candela C6, 175) — the banks a card / bank-transfer
// payment or a bank deposit goes to. Names are unique per tenant,
// case-insensitive — the DB enforces it (uq_retail_banks_tenant_name);
// the API pre-checks so a collision is a plain 409, never a raw
// error. Deactivation (never delete) keeps old sales' bank
// references intact; a deactivated bank simply stops being offered
// for new payments.
import type { PoolClient } from "pg";

export interface BankRow {
  id: string;
  name: string;
  account_no: string | null;
  is_active: boolean;
}

export function bankListSql(): string {
  return `SELECT id, name, account_no, is_active
            FROM retail_banks
           ORDER BY is_active DESC, name ASC`;
}

export function parseBankCreate(
  body: Record<string, unknown>,
): { name: string; account_no: string | null } | { error: string } {
  if (typeof body.name !== "string" || body.name.trim().length === 0) {
    return { error: "Bank name is required" };
  }
  const name = body.name.trim();
  if (name.length > 120) {
    return { error: "Bank name must be at most 120 characters" };
  }
  let accountNo: string | null = null;
  if (body.account_no !== undefined && body.account_no !== null) {
    if (typeof body.account_no !== "string") {
      return { error: "account_no must be a string" };
    }
    const trimmed = body.account_no.trim();
    if (trimmed.length > 60) {
      return { error: "account_no must be at most 60 characters" };
    }
    accountNo = trimmed === "" ? null : trimmed;
  }
  return { name, account_no: accountNo };
}

export function parseBankUpdate(
  body: Record<string, unknown>,
):
  | { id: string; name?: string; account_no?: string | null; is_active?: boolean }
  | { error: string } {
  if (typeof body.id !== "string" || body.id.length === 0) {
    return { error: "Bank id is required" };
  }
  const out: {
    id: string;
    name?: string;
    account_no?: string | null;
    is_active?: boolean;
  } = { id: body.id };
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim().length === 0) {
      return { error: "Bank name is required" };
    }
    if (body.name.trim().length > 120) {
      return { error: "Bank name must be at most 120 characters" };
    }
    out.name = body.name.trim();
  }
  if (body.account_no !== undefined) {
    if (body.account_no !== null && typeof body.account_no !== "string") {
      return { error: "account_no must be a string" };
    }
    const trimmed = typeof body.account_no === "string" ? body.account_no.trim() : "";
    if (trimmed.length > 60) {
      return { error: "account_no must be at most 60 characters" };
    }
    out.account_no = trimmed === "" ? null : trimmed;
  }
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== "boolean") {
      return { error: "is_active must be true or false" };
    }
    out.is_active = body.is_active;
  }
  if (
    out.name === undefined &&
    out.account_no === undefined &&
    out.is_active === undefined
  ) {
    return { error: "Nothing to update" };
  }
  return out;
}

export async function listBanks(client: PoolClient): Promise<BankRow[]> {
  const res = await client.query(bankListSql());
  return res.rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    account_no: (r.account_no as string | null) ?? null,
    is_active: r.is_active as boolean,
  }));
}

/** The bank ids a payment may name: active banks in this tenant. */
export async function fetchActiveBankIds(
  client: PoolClient,
): Promise<Set<string>> {
  const res = await client.query(
    `SELECT id FROM retail_banks WHERE is_active = true`,
  );
  return new Set(res.rows.map((r) => r.id as string));
}
