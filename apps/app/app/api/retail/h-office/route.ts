import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { hasPermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  fetchHOfficeAccounts,
  fetchHOfficeEntries,
} from "@/lib/retail-h-office-store";
import { currentShiftDate } from "@/lib/retail-shift-time";

// Head Office ledger (229, owner Dec 10, 2026 ~19:19): named
// head-office accounts like the Supplier/Customer Ledger.
// Owner/supervisor only. Branch lock: staff see their own branch,
// the owner all or one. Entries themselves are recorded through
// the till Head Office button, Receiving, or this page's Receive /
// Pay Money popups (same cash-movement chain, same journal).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


async function gate() {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return { denied: featureDenied };
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return { denied: moduleDenied };
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return { denied };
  return { session };
}

// (Dec 15 audit) The till Head Office button is visible to a
// limited counter with the Expenses & Receiving tick, but this
// GET was owner/supervisor-only, so the popup could not load the
// accounts it must select from. GET now also admits an
// expenses-ticked counter — account id+name list only, no
// balances, no ledger detail. Create/edit (POST/PATCH) and the
// ledger detail stay owner/supervisor exactly as before.
async function gateRead() {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return { denied: featureDenied };
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return { denied: moduleDenied };
  const role = await sessionRole(session);
  const senior = role === "owner" || role === "supervisor";
  const tillRole =
    role === "counter" || role === "cashier" || role === "accountant";
  if (!senior && !(tillRole && (await hasPermission(session, "expenses")))) {
    return { denied: forbidden() };
  }
  return { session, senior };
}

async function scopeBranch(
  session: SessionClaims,
  branchParam: string | null,
) {
  const parsed = parseRetailBranchParam(branchParam);
  if ("error" in parsed) return { error: badRequest(parsed.error) };
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    parsed.branchId !== null &&
    !meta.branches.some((b) => b.id === parsed.branchId)
  ) {
    return { error: badRequest("Unknown branch") };
  }
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: parsed.branchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return { error: forbidden(scoped.error) };
  return { branchId: scoped.scope.branchId, branches: meta.branches };
}

export async function GET(req: Request) {
  const { session, denied, senior } = await gateRead();
  if (denied || !session) return denied;
  const params = new URL(req.url).searchParams;
  const scoped = await scopeBranch(session, params.get("branch"));
  if ("error" in scoped) return scoped.error;
  const today = currentShiftDate();
  const from = params.get("from") ?? "2000-01-01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from/to must be YYYY-MM-DD");
  }
  const accountId = params.get("account");
  if (accountId && !senior) {
    return forbidden("The Head Office ledger is for the owner and manager only");
  }
  if (accountId && !UUID_RE.test(accountId)) {
    return badRequest("account must be a valid id");
  }
  const result = await withTenant(session.tenantId, async (client) => {
    const accounts = await fetchHOfficeAccounts(client, scoped.branchId);
    const banks = await client.query(
      "SELECT id, name, is_card_bank FROM retail_banks WHERE is_active = true ORDER BY is_card_bank, name",
    );
    let detail = null;
    if (accountId) {
      const account = accounts.find((a) => a.id === accountId) ?? null;
      if (account) {
        const ledger = await fetchHOfficeEntries(
          client,
          accountId,
          from,
          to,
          scoped.branchId,
        );
        detail = { account, ...ledger };
      }
    }
    return { accounts, banks: banks.rows, branches: scoped.branches, detail };
  });
  const role = await sessionRole(session);
  if (!senior) {
    return NextResponse.json({
      accounts: result.accounts.map((a) => ({ id: a.id, name: a.name })),
      banks: [],
      branches: result.branches,
      detail: null,
      is_owner: false,
    });
  }
  return NextResponse.json({ ...result, is_owner: role === "owner" });
}

function parseAccountBody(body: Record<string, unknown>) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) return { error: "Account name is required" } as const;
  const phone =
    typeof body.phone === "string" && body.phone.trim()
      ? body.phone.trim().slice(0, 40)
      : null;
  const note =
    typeof body.note === "string" && body.note.trim()
      ? body.note.trim().slice(0, 300)
      : null;
  let opening = 0;
  if (body.openingBalancePaisa !== undefined && body.openingBalancePaisa !== null) {
    if (
      typeof body.openingBalancePaisa !== "number" ||
      !Number.isInteger(body.openingBalancePaisa)
    ) {
      return { error: "Opening balance must be a whole amount in paisa" };
    }
    // (Owner Dec 23, 2026) A Head Office account never goes
    // minus — a negative opening balance is refused too.
    if (body.openingBalancePaisa < 0) {
      return { error: "Opening balance cannot be negative" };
    }
    opening = body.openingBalancePaisa;
  }
  return { name, phone, note, opening, error: undefined as string | undefined };
}

export async function POST(req: Request) {
  const { session, denied } = await gate();
  if (denied || !session) return denied;
  // (Owner Dec 15, 2026) Head Office account create sirf owner,
  // sirf is page se — till se kabhi nahi.
  if ((await sessionRole(session)) !== "owner") {
    return forbidden("Only the owner can create a Head Office account");
  }
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseAccountBody(body);
  if (parsed.error || !parsed.name) return badRequest(parsed.error ?? "Invalid account");
  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await client.query(
      "SELECT id FROM h_office_accounts WHERE lower(name) = lower($1) AND is_active = true",
      [parsed.name],
    );
    if (existing.rowCount) return { duplicate: true as const };
    const ins = await client.query(
      `INSERT INTO h_office_accounts
         (tenant_id, name, phone, note, opening_balance_paisa, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name`,
      [session.tenantId, parsed.name, parsed.phone, parsed.note, parsed.opening, session.userId],
    );
    await audit(client, session, "retail.h_office.account.create", "h_office_account", ins.rows[0].id, {
      name: parsed.name,
    });
    return { account: ins.rows[0] as { id: string; name: string } };
  });
  if ("duplicate" in result) {
    return error(409, "A Head Office account with this name already exists");
  }
  return NextResponse.json(result);
}

export async function PATCH(req: Request) {
  const { session, denied } = await gate();
  if (denied || !session) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const id = typeof body.id === "string" ? body.id : "";
  if (!UUID_RE.test(id)) return badRequest("id must be a valid account id");
  const parsed = parseAccountBody(body);
  if (parsed.error || !parsed.name) return badRequest(parsed.error ?? "Invalid account");
  const role = await sessionRole(session);
  const result = await withTenant(session.tenantId, async (client) => {
    // (Mix4 B) The opening balance is money: only the owner
    // may change it (create is owner-only for the same
    // reason). A supervisor renaming the account keeps the
    // opening exactly as it was.
    const current = await client.query<{ opening_balance_paisa: string }>(
      "SELECT opening_balance_paisa FROM h_office_accounts WHERE id = $1 AND is_active = true",
      [id],
    );
    if (!current.rowCount) return { missing: true as const };
    const currentOpening = Number(current.rows[0].opening_balance_paisa);
    if (parsed.opening !== currentOpening && role !== "owner") {
      return { openingDenied: true as const };
    }
    const dup = await client.query(
      "SELECT id FROM h_office_accounts WHERE lower(name) = lower($1) AND is_active = true AND id <> $2",
      [parsed.name, id],
    );
    if (dup.rowCount) return { duplicate: true as const };
    const upd = await client.query(
      `UPDATE h_office_accounts
          SET name = $2, phone = $3, note = $4,
              opening_balance_paisa = $5, updated_at = now()
        WHERE id = $1 AND is_active = true RETURNING id, name`,
      [id, parsed.name, parsed.phone, parsed.note, parsed.opening],
    );
    if (!upd.rowCount) return { missing: true as const };
    await audit(client, session, "retail.h_office.account.update", "h_office_account", id, {
      name: parsed.name,
      opening_balance_paisa: parsed.opening,
      previous_opening_balance_paisa: currentOpening,
    });
    return { account: upd.rows[0] as { id: string; name: string } };
  });
  if ("duplicate" in result) {
    return error(409, "A Head Office account with this name already exists");
  }
  if ("openingDenied" in result) {
    return forbidden("Only the owner can change a Head Office opening balance");
  }
  if ("missing" in result) return error(404, "That Head Office account was not found");
  return NextResponse.json(result);
}
