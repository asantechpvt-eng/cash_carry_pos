// Head creation from the till Expense popup (owner Dec 12, 2026):
// the popup only sees expense heads, so it asked for code 6100 —
// taken on live by a liability head — and every create failed 409.
// The server must allocate the next free code against ALL account
// codes, and a duplicate expense-head name must be refused plainly
// (creating a second one would silently re-point that name's
// expense category at the new account).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { createAccountHead } from "./retail-accounts-store.ts";

type QueryFn = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;

function fakeClient(opts: {
  takenCodes: string[];
  dupName: boolean;
  dupCode: boolean;
}): { client: PoolClient; insertedCode: () => string | null; insertCount: () => number } {
  let insertedCode: string | null = null;
  let inserts = 0;
  const query: QueryFn = async (sql, params = []) => {
    const s = sql.replace(/\s+/g, " ");
    if (s.includes("SELECT business_type FROM tenants")) {
      return { rows: [{ business_type: "retail" }], rowCount: 1 };
    }
    if (s.includes("lower(name) = lower($2)")) {
      return { rows: opts.dupName ? [{ id: "h-old" }] : [], rowCount: opts.dupName ? 1 : 0 };
    }
    if (s === "SELECT code FROM accounts WHERE tenant_id = $1") {
      return { rows: opts.takenCodes.map((code) => ({ code })), rowCount: opts.takenCodes.length };
    }
    if (s.includes("SELECT id FROM accounts WHERE tenant_id = $1 AND code = $2")) {
      const taken = opts.dupCode && params[1] === "6100";
      return { rows: taken ? [{ id: "h-old" }] : [], rowCount: taken ? 1 : 0 };
    }
    if (s.includes("INSERT INTO accounts (tenant_id, code, name, type, is_system)") && s.includes("RETURNING id")) {
      inserts++;
      insertedCode = String(params[1]);
      return { rows: [{ id: "h-new" }], rowCount: 1 };
    }
    if (s.includes("SELECT a.id, a.code")) {
      return {
        rows: [{
          id: "h-new", code: insertedCode, name: "ZZ Head", type: "expense",
          is_system: false, is_contra: false, is_active: true,
          debit_paisa: 0, credit_paisa: 0, balance_paisa: 0, entry_count: 0,
        }],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  };
  return {
    client: { query } as unknown as PoolClient,
    insertedCode: () => insertedCode,
    insertCount: () => inserts,
  };
}

const session = { tenantId: "t-1", userId: "u-1" } as never;

test("expense head with colliding code 6100 is allocated 6102", async () => {
  const { client, insertedCode } = fakeClient({ takenCodes: ["6100", "6101"], dupName: false, dupCode: false });
  const res = await createAccountHead(client, session, { code: "6100", name: "ZZ Head", type: "expense", openingPaisa: 0 }, null);
  assert.ok(!("failure" in res));
  assert.equal(insertedCode(), "6102");
  if (!("failure" in res)) assert.equal(res.code, "6102");
});

test("duplicate expense head name is refused 409 before any insert", async () => {
  const { client, insertCount } = fakeClient({ takenCodes: [], dupName: true, dupCode: false });
  const res = await createAccountHead(client, session, { code: "6100", name: "Transport", type: "expense", openingPaisa: 0 }, null);
  assert.ok("failure" in res && res.failure === true);
  if ("failure" in res) {
    assert.equal(res.status, 409);
    assert.match(String((res.payload as { error?: string }).error ?? ""), /already exists/);
  }
  assert.equal(insertCount(), 0);
});

test("non-expense head with a taken code still fails 409", async () => {
  const { client, insertCount } = fakeClient({ takenCodes: [], dupName: false, dupCode: true });
  const res = await createAccountHead(client, session, { code: "6100", name: "ZZ Liability", type: "liability", openingPaisa: 0 }, null);
  assert.ok("failure" in res && res.failure === true);
  if ("failure" in res) assert.equal(res.status, 409);
  assert.equal(insertCount(), 0);
});
