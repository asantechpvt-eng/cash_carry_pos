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
  findBankNameClash,
  listBanks,
  parseBankCreate,
  parseBankUpdate,
} from "@/lib/retail-banks";
import { pgErrorResponse } from "@/lib/pg-errors";
import { fetchBankBalances } from "@/lib/retail-money-movement-store";

// /api/retail/banks (Candela C6, 175) — the bank master the counter
// picks from when a card / bank-transfer payment (or a split leg, or
// a bank deposit) names its bank. The counter reads it (GET) and
// adds to it from the till (POST, any counter role — a cashier
// records the bank the card machine belongs to); renames and
// deactivation are owner / supervisor only (PATCH). Names are unique
// per tenant, case-insensitive — a collision is a plain 409, never a
// merge. Deactivation never deletes: old sales keep their bank.
const READ_ROLES = ["owner", "supervisor", "cashier", "accountant"] as const;
const CREATE_ROLES = ["owner", "supervisor", "cashier", "accountant"] as const;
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
  // (213) Each bank carries its all-time balance (money in − out,
  // same rows A-21/A-27 read) so a supplier payment from the bank
  // visibly deducts it.
  const { banks, balances } = await withTenant(session.tenantId, async (client) => ({
    banks: await listBanks(client),
    balances: await fetchBankBalances(client),
  }));
  // (218) Card and Bank balances stay separate figures: a bank row
  // carries its card-channel and bank-channel balances apart, and
  // balance_paisa is only its own channel (Card Bank -> card,
  // other banks -> bank) — never a merged total.
  const channelBalance = (bankId: string, channel: "card" | "bank") =>
    balances.find((x) => x.bank_id === bankId && x.channel === channel)
      ?.balance_paisa ?? 0;
  return NextResponse.json({
    banks: banks.map((b) => ({
      ...b,
      card_balance_paisa: channelBalance(b.id, "card"),
      bank_balance_paisa: channelBalance(b.id, "bank"),
      balance_paisa: channelBalance(b.id, b.is_card_bank ? "card" : "bank"),
    })),
    bank_balances: balances,
  });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session, CREATE_ROLES);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "banks_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBankCreate(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    type Created =
      | { id: string; name: string; account_no: string | null; is_active: boolean; is_card_bank: boolean }
      | { error: string; status: number };
    const created: Created = await withTenant(session.tenantId, async (client) => {
      // (Owner Dec 9) "MEEZAN BANK" next to "MEEZAN" is the same
      // bank twice — compare with the trailing "Bank" word dropped.
      const existing = await client.query(
        `SELECT id, name FROM retail_banks WHERE tenant_id = $1`,
        [session.tenantId],
      );
      const clash = findBankNameClash(existing.rows, parsed.name);
      if (clash) {
        return {
          error: `A bank with this name already exists: ${clash.name}`,
          status: 409,
        } as const;
      }
      // (218) One Card Bank per tenant: marking the new bank as the
      // Card Bank unmarks the previous one in the same transaction.
      if (parsed.is_card_bank) {
        await client.query(
          `UPDATE retail_banks SET is_card_bank = false, updated_at = now()
            WHERE tenant_id = $1 AND is_card_bank = true`,
          [session.tenantId],
        );
      }
      const res = await client.query(
        `INSERT INTO retail_banks (tenant_id, name, account_no, is_card_bank, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, account_no, is_active, is_card_bank`,
        [session.tenantId, parsed.name, parsed.account_no, parsed.is_card_bank, session.userId],
      );
      const row = res.rows[0];
      await audit(client, session, "retail.bank.create", "retail_bank", row.id as string, {
        name: row.name as string,
        is_card_bank: row.is_card_bank === true,
      });
      return {
        id: row.id as string,
        name: row.name as string,
        account_no: (row.account_no as string | null) ?? null,
        is_active: row.is_active as boolean,
        is_card_bank: row.is_card_bank === true,
      };
    });
    if ("error" in created) return error(created.status, created.error);
    return NextResponse.json({ bank: created }, { status: 201 });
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
  const permDenied = await requirePermission(session, "banks_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBankUpdate(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    type Updated =
      | { id: string; name: string; account_no: string | null; is_active: boolean; is_card_bank: boolean }
      | { error: string; status: number };
    const updated: Updated = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT id, name, account_no, is_active, is_card_bank FROM retail_banks WHERE id = $1`,
        [parsed.id],
      );
      const row = existing.rows[0];
      if (!row) return { error: "Bank not found", status: 404 } as const;
      if (parsed.name !== undefined) {
        const existing = await client.query(
          `SELECT id, name FROM retail_banks WHERE tenant_id = $1`,
          [session.tenantId],
        );
        const clash = findBankNameClash(existing.rows, parsed.name, parsed.id);
        if (clash) {
          return {
            error: `A bank with this name already exists: ${clash.name}`,
            status: 409,
          } as const;
        }
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      if (parsed.name !== undefined) {
        values.push(parsed.name);
        sets.push(`name = $${values.length}`);
      }
      if (parsed.account_no !== undefined) {
        values.push(parsed.account_no);
        sets.push(`account_no = $${values.length}`);
      }
      if (parsed.is_active !== undefined) {
        values.push(parsed.is_active);
        sets.push(`is_active = $${values.length}`);
      }
      if (parsed.is_card_bank !== undefined) {
        if (parsed.is_card_bank) {
          await client.query(
            `UPDATE retail_banks SET is_card_bank = false, updated_at = now()
              WHERE tenant_id = $1 AND is_card_bank = true AND id <> $2`,
            [session.tenantId, parsed.id],
          );
        }
        values.push(parsed.is_card_bank);
        sets.push(`is_card_bank = $${values.length}`);
      }
      sets.push("updated_at = now()");
      values.push(parsed.id);
      const res = await client.query(
        `UPDATE retail_banks SET ${sets.join(", ")} WHERE id = $${values.length}
         RETURNING id, name, account_no, is_active, is_card_bank`,
        values,
      );
      const updatedRow = res.rows[0];
      await audit(client, session, "retail.bank.update", "retail_bank", parsed.id, {
        name: updatedRow.name as string,
        is_active: updatedRow.is_active as boolean,
        is_card_bank: updatedRow.is_card_bank === true,
      });
      return {
        id: updatedRow.id as string,
        name: updatedRow.name as string,
        account_no: (updatedRow.account_no as string | null) ?? null,
        is_active: updatedRow.is_active as boolean,
        is_card_bank: updatedRow.is_card_bank === true,
      };
    });
    if ("error" in updated) return error(updated.status, updated.error);
    return NextResponse.json({ bank: updated });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
