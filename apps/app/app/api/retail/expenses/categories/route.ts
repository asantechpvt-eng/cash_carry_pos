import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  readJson,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { isFailure } from "@/lib/accounting";
import { createAccountHead } from "@/lib/retail-accounts-store";
import { fetchExpenseHeads } from "@/lib/retail-expenses-store";

// POST /api/retail/expenses/categories — { name }: add one
// expense category. Owner Dec 15, 2026: owner/admin
// (owner + supervisor) bana sakte hain — Expense tab par button,
// till expense popup mein bhi owner/admin ko hi. Cashier
// select-only, plain 403. There is no Account Heads tab. The
// server allocates the account code; a duplicate name is a
// plain 409. The new category appears in the expense select,
// filters and category cards at once.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "expenses");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "expenses");
  if (permDenied) return permDenied;
  const role = await sessionRole(session);
  if (role !== "owner" && role !== "supervisor") {
    return forbidden("Only the owner or admin can add an expense category");
  }
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) {
    return badRequest("Category name is required (up to 120 characters)");
  }
  const result = await withTenant(session.tenantId, async (client) => {
    const created = await createAccountHead(
      client,
      session,
      { code: "6100", name, type: "expense", openingPaisa: 0 },
      null,
    );
    if (isFailure(created)) return created;
    const expense_heads = await fetchExpenseHeads(client, session.tenantId);
    return { category: { id: created.id, code: created.code, name: created.name }, expense_heads };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
