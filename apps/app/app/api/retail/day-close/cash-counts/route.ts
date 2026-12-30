import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { parseCashCountBody, parseCashCountsBranchParam } from "@/lib/retail-cash-counts";
import { CashCloseGuardError, fetchCashCounts, submitCashCount } from "@/lib/retail-cash-counts-store";
import { CashVarianceHitError } from "@/lib/retail-cash-variance-hit-store";
import { HeldBillsPendingError } from "@/lib/retail-held-receipts";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { fetchRetailCashSettings } from "@/lib/retail-cash-settings-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { pickTillCounterNo } from "@/lib/retail-device-counter";

// Blind cash counts (062, Wave 2 k3). Behind retail_counter (035
// gate first). The feature only exists when the tenant's
// retail_blind_close_enabled setting is on:
//   * POST — owner/supervisor/cashier submit a count for their
//     counter. A float-only submit (no countedCashPaisa) records the
//     opening float. A counted submit snapshots expected + variance
//     server-side and reveals them in the response. Nothing in any
//     earlier response exposes the expected figure — that is the
//     blind property.
//   * GET — owner/supervisor read the day's counts (expected and
//     variance included, since reading happens after the close).
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


export async function GET(req: Request) {
  // The withTenant callback returns a success object or an
  // { error } object; TS normalises that union by adding the
  // other side's properties as optional-undefined, so without
  // this annotation `"error" in data` would leave data.error as
  // string | undefined. The explicit union keeps the error arm
  // a plain string.
  type GetOutcome =
    | {
        counts: Record<string, unknown>[];
        settings: Awaited<ReturnType<typeof fetchRetailWave2Settings>>;
        cashSettings: Awaited<ReturnType<typeof fetchRetailCashSettings>>;
      }
    | { error: string };
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;
  const dateParam = new URL(req.url).searchParams.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const date = dateParam ?? (await withTenant(session.tenantId, async (client) => currentShiftDate(new Date(), await fetchShiftSettings(client))));
  // (178, DoE Train B) ?branch=<id|all> scopes the list to one
  // branch's counts; the default lists the whole chain, as before.
  const branchParam = new URL(req.url).searchParams.get("branch");
  // Malformed branch values are a 400 here, before any SQL runs:
  // the branch-existence query below casts to uuid, so an
  // unvalidated value threw in Postgres and surfaced as a 500.
  const parsedBranch = parseCashCountsBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
const requestedBranchId = lockedBranchId(branchLock, branchParam);
  // (Mix audit Dec 17, B5) A cashier reads only their own till's
  // counts; owner/supervisor/accountant keep the branch list.
  const isCashier =
    (branchRole ?? "").toLowerCase() === "cashier" ||
    (branchRole ?? "").toLowerCase() === "counter";
  const ownCounterNo = isCashier
    ? await withTenant(session.tenantId, (client) =>
        ensureTillCounterNo(client, session.tenantId, session.userId),
      )
    : null;
  const data: GetOutcome = await withTenant(session.tenantId, async (client) => {
    if (requestedBranchId !== null) {
      const br = await client.query<{ id: string }>(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [requestedBranchId],
      );
      if (br.rowCount === 0) return { error: "Unknown branch" } as const;
    }
    return {
      counts: await fetchCashCounts(client, date, requestedBranchId, ownCounterNo),
      settings: await fetchRetailWave2Settings(client),
      // Phase 2 (165): the default opening float the Shift Close form
      // prefills — the owner's configured float for the shop.
      cashSettings: await fetchRetailCashSettings(client),
    };
  });
  if ("error" in data) return badRequest(data.error);
  return NextResponse.json({
    date,
    branch_filter: requestedBranchId ?? "all",
    blind_close_enabled: data.settings.retail_blind_close_enabled,
    default_float_paisa: data.cashSettings.retail_default_float_paisa,
    counts: data.counts,
  });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCashCountBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    type Outcome = { count: Record<string, unknown> } | { error: string };
    // (178, DoE Train B) Branch resolution: a cashier counts only
    // their own branch (resolveReportScope enforces it — a cashier
    // naming another branch is refused, and no branch named means
    // their own); owner/supervisor count the branch they name, or
    // unscoped when they name none. The resolved branch is what
    // the count is stored under — never the raw body value alone.
    const meta = await withTenant(session.tenantId, (client) =>
      fetchReportScopeMeta(client, session.tenantId, session.userId),
    );
    if (
      parsed.input.branch_id !== null &&
      !meta.branches.some((b) => b.id === parsed.input.branch_id && b.is_active)
    ) {
      return badRequest("Unknown branch");
    }
    const role = await sessionRole(session);
    const scoped = resolveReportScope({
      role,
      businessType: meta.businessType,
      userBranchId: meta.userBranchId,
      mainBranchId: meta.mainBranchId,
      userId: session.userId,
      requestedBranchId: parsed.input.branch_id,
    });
    if ("error" in scoped) return forbidden(scoped.error);
    const effectiveBranchId = scoped.scope.branchId;
    const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailWave2Settings(client);
      if (!settings.retail_blind_close_enabled) {
        return { error: "Blind cash handling is not enabled for this shop. Enable it in Retail Settings." };
      }
      const identity = await ensureTillCounterNo(client, session.tenantId, session.userId);
      const counterNo = pickTillCounterNo({
        identityCounterNo: identity,
        requestedCounterNo: parsed.input.counter_no,
        role,
        manageCounter: body.manageCounter === true,
      });
      const count = await submitCashCount(
        client,
        session.tenantId,
        session.userId,
        {
          ...parsed.input,
          counter_no: counterNo,
          branch_id: effectiveBranchId,
        },
        null,
        null,
        // (Mixfix A5) Blind submit never rewrites the float:
        // counted submit keeps the session float, float-only
        // submit leaves an open session's float untouched.
        {
          floatCorrectionAllowed: false,
          preserveOpenFloat: true,
          // (Owner Dec 27, 2026) Same exact-row rule as the easy
          // close: the previous-shift step's save lands on the
          // stale row it names, never a different bucket row.
          targetCountId:
            typeof body.countId === "string" && body.countId !== ""
              ? body.countId
              : null,
        },
      );
      await audit(client, session, "retail.cash_count.submit", "retail_cash_count", count.id as string, {
        counter_no: counterNo,
        business_date: parsed.input.business_date,
        // (Dec 12) The close lands on the branch whose session was
        // open — audit the row's branch, not the unscoped NULL.
        branch_id: (count.branch_id as string | null) ?? effectiveBranchId,
        counted: parsed.input.counted_cash_paisa !== null,
      });
      return { count };
    });
    if ("error" in outcome) return badRequest(outcome.error);
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    // (207) A closed month/period refuses the cash short/extra
    // hit — surface its plain message, never a bare 500.
    if (err instanceof CashVarianceHitError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof HeldBillsPendingError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof CashCloseGuardError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
