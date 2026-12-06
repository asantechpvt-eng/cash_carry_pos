import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/accounting/categories/[id] — rename, remap to another
// expense account, or (de)activate. Existing expenses keep the account
// they were posted with (account_id is snapshotted on the expense);
// remapping only affects future expenses.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid category id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const v = optString(body.name, 120);
    if (!v) return badRequest("name must be a non-empty string");
    fields.name = v;
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (body.accountId !== undefined) {
    if (!isUuid(body.accountId)) return badRequest("accountId is invalid");
    fields.account_id = body.accountId;
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT id FROM expense_categories WHERE id = $1",
        [id],
      );
      if (!existing.rows[0]) return { status: 404 } as const;
      if (fields.account_id) {
        const acc = await client.query(
          "SELECT type FROM accounts WHERE id = $1",
          [fields.account_id],
        );
        if (!acc.rows[0]) return { status: 400, err: "Account not found" } as const;
        if (acc.rows[0].type !== "expense") {
          return { status: 400, err: "An expense category must map to an expense account" } as const;
        }
      }
      const cols = Object.keys(fields);
      const sets = cols.map((c, i) => `${c} = $${i + 1}`);
      await client.query(
        `UPDATE expense_categories SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${cols.length + 1}`,
        [...cols.map((c) => fields[c]), id],
      );
      await audit(client, session, "accounting.category.update", "expense_category", id, fields);
      const full = await client.query(
        `SELECT c.id, c.name, c.account_id, a.code AS account_code,
                a.name AS account_name, c.is_system, c.is_active,
                c.created_at, c.updated_at
           FROM expense_categories c JOIN accounts a ON a.id = c.account_id
          WHERE c.id = $1`,
        [id],
      );
      return { status: 200, category: full.rows[0] } as const;
    });
    if (result.status === 404) return notFound("Category not found");
    if (result.status !== 200) {
      return NextResponse.json({ error: result.err }, { status: result.status });
    }
    return NextResponse.json({ category: result.category });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
