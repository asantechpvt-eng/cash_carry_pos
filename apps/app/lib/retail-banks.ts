// Bank master (Candela C6, 175) — the banks a card / bank-transfer
// payment or a bank deposit goes to. Names are unique per tenant,
// case-insensitive — the DB enforces it (uq_retail_banks_tenant_name);
// the API pre-checks so a collision is a plain 409, never a raw
// error. (Owner Dec 9: "yaha 2 jga meezan ku likha araha h" —
// "MEEZAN" and "MEEZAN BANK" are the same bank to the owner, so the
// pre-check also compares names with a trailing "Bank" word removed;
// the duplicate can never be created again.) Deactivation (never
// delete) keeps old sales' bank references intact; a deactivated
// bank simply stops being offered for new payments.
import type { PoolClient } from "pg";

export interface BankRow {
  id: string;
  name: string;
  account_no: string | null;
  is_active: boolean;
  /** (218, owner Dec 9) The shop's separate Card Bank — card money
   *  lands here, never merged into the bank-transfer bank. */
  is_card_bank: boolean;
}

/** Comparison key for duplicate-bank detection: case, spacing and
 *  punctuation ignored, and a trailing "Bank" word dropped — so
 *  "MEEZAN", "Meezan Bank" and "MEEZAN  BANK" are one bank. A name
 *  that is only "Bank" keeps its key (never empty). */
export function bankNameKey(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 0);
  while (words.length > 1 && words[words.length - 1] === "bank") {
    words.pop();
  }
  return words.join(" ");
}

/** The existing bank whose name is the same bank as `name`
 *  (bankNameKey), or null. `excludeId` skips the bank being renamed. */
export function findBankNameClash<T extends { id: string; name: string }>(
  banks: readonly T[],
  name: string,
  excludeId?: string,
): T | null {
  const key = bankNameKey(name);
  if (key.length === 0) return null;
  return (
    banks.find((b) => b.id !== excludeId && bankNameKey(b.name) === key) ??
    null
  );
}

export function bankListSql(): string {
  return `SELECT id, name, account_no, is_active, is_card_bank
            FROM retail_banks
           ORDER BY is_active DESC, name ASC`;
}

export function parseBankCreate(
  body: Record<string, unknown>,
): { name: string; account_no: string | null; is_card_bank: boolean } | { error: string } {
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
  if (body.is_card_bank !== undefined && typeof body.is_card_bank !== "boolean") {
    return { error: "is_card_bank must be true or false" };
  }
  return { name, account_no: accountNo, is_card_bank: body.is_card_bank === true };
}

export function parseBankUpdate(
  body: Record<string, unknown>,
):
  | { id: string; name?: string; account_no?: string | null; is_active?: boolean; is_card_bank?: boolean }
  | { error: string } {
  if (typeof body.id !== "string" || body.id.length === 0) {
    return { error: "Bank id is required" };
  }
  const out: {
    id: string;
    name?: string;
    account_no?: string | null;
    is_active?: boolean;
    is_card_bank?: boolean;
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
  if (body.is_card_bank !== undefined) {
    if (typeof body.is_card_bank !== "boolean") {
      return { error: "is_card_bank must be true or false" };
    }
    out.is_card_bank = body.is_card_bank;
  }
  if (
    out.name === undefined &&
    out.account_no === undefined &&
    out.is_active === undefined &&
    out.is_card_bank === undefined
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
    is_card_bank: r.is_card_bank === true,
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

/** (218) SQL fragments naming the tenant's Card Bank inside a
 *  report query. Card-channel legs recorded before the Card Bank
 *  existed (or with no bank) still belong to the Card Bank — the
 *  owner Dec 9: "cad waly m meezan ku likha raah h" (why does the
 *  card section say MEEZAN). Reports COALESCE these over the
 *  recorded bank for card legs only, so the Card section only
 *  ever shows the Card Bank; Bank Transfer legs keep their bank. */
export const CARD_BANK_ID_SQL =
  "(SELECT cb.id FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1)";
export const CARD_BANK_NAME_SQL =
  "(SELECT cb.name FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1)";

/** (218) The tenant's separate Card Bank, when one is set and active. */
export async function fetchCardBank(
  client: PoolClient,
): Promise<{ id: string; name: string } | null> {
  const res = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM retail_banks
      WHERE is_card_bank = true AND is_active = true LIMIT 1`,
  );
  return res.rows[0] ?? null;
}
