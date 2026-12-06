import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  readJson,
  reqString,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { ensureChartOfAccounts } from "@/lib/accounting";
import { pgErrorResponse } from "@/lib/pg-errors";

const COLS = `c.id, c.name, c.account_id, a.code AS account_code,
  a.name AS account_name, c.is_system, c.is_active, c.created_at, c.updated_at`;

// GET /api/accounting/categories — expense categories with the expense
// account each one posts to.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    await ensureChartOfAccounts(client, session.tenantId);
    const res = await client.query(
      `SELECT ${COLS} FROM expense_categories c
         JOIN accounts a ON a.id = c.account_id
        ORDER BY c.is_active DESC, c.name`,
    );
    return res.rows;
  });
  return NextResponse.json({ categories: rows });
}

// POST /api/accounting/categories — { name, accountId? }. Without an
// accountId a fresh expense account is created (next free 5xxx code),
// so a new category always has somewhere correct to post.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Category name is required");
  if (body.accountId !== undefined && body.accountId !== null && !isUuid(body.accountId)) {
    return badRequest("accountId is invalid");
  }
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      await ensureChartOfAccounts(client, session.tenantId);
      let accountId = (body.accountId as string | null) ?? null;
      if (accountId) {
        const acc = await client.query(
          "SELECT id, type FROM accounts WHERE id = $1",
          [accountId],
        );
        if (!acc.rows[0]) return null;
        if (acc.rows[0].type !== "expense") {
          return { wrongType: true } as const;
        }
      } else {
        const next = await client.query<{ code: string }>(
          `SELECT COALESCE(max(code::int), 5059) + 1 AS code
             FROM accounts
            WHERE type = 'expense' AND code ~ '^5[0-9]{3}$' AND code::int < 5100`,
        );
        const code = String(next.rows[0].code);
        const acc = await client.query(
          `INSERT INTO accounts (tenant_id, code, name, type, is_system)
           VALUES ($1, $2, $3, 'expense', false) RETURNING id`,
          [session.tenantId, code, `${name} Expense`],
        );
        accountId = acc.rows[0].id as string;
      }
      const res = await client.query(
        `INSERT INTO expense_categories (tenant_id, name, account_id, is_system)
         VALUES ($1, $2, $3, false) RETURNING id`,
        [session.tenantId, name, accountId],
      );
      await audit(client, session, "accounting.category.create", "expense_category", res.rows[0].id, {
        name,
        account_id: accountId,
      });
      const full = await client.query(
        `SELECT ${COLS} FROM expense_categories c
           JOIN accounts a ON a.id = c.account_id WHERE c.id = $1`,
        [res.rows[0].id],
      );
      return { category: full.rows[0] } as const;
    });
    if (!row) return badRequest("Account not found");
    if ("wrongType" in row) {
      return badRequest("An expense category must map to an expense account");
    }
    return NextResponse.json({ category: row.category }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
