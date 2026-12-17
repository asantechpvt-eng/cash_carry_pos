import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseCashCountsBranchParam } from "@/lib/retail-cash-counts";
import {
  fetchCashCounts,
  fetchCounterDrawerExpected,
} from "@/lib/retail-cash-counts-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { fetchRetailCashSettings } from "@/lib/retail-cash-settings-store";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { pickTillCounterNo } from "@/lib/retail-device-counter";

// GET /api/retail/day-close/drawer-note?date=YYYY-MM-DD&counter=<n>&branch=<id|all>
// — the Cash Drawer Note (owner Dec 8 ~05:17: "din ke end par kitna
// cash hona chahiye vs kitna hai, farq ek nazar mein dikhe"):
// the per-counter expected-cash breakdown the note counts against
// (the SAME figures POST /api/retail/day-close/close snapshots as
// "Cash you should have" for that counter — float + cash sale +
// money received − expenses − safe drops — so the live difference
// the owner sees can never disagree with the stored variance),
// the owner's configured default float, and the day's saved counts
// (with denomination breakdowns) for the picked branch.
//
// Blind close (062): when the tenant has blind close on, the
// expected figure is NEVER returned here — the drawer note card
// counts without seeing it, exactly like the blind submit, and
// the figures are revealed only by the counted submit's response.
// Owner/supervisor only (same as the cash-counts GET): a cashier
// session can never read another counter's expected cash.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


export async function GET(req: Request) {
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
  const params = new URL(req.url).searchParams;
  const dateParam = params.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const date = dateParam ?? (await withTenant(session.tenantId, async (client) => currentShiftDate(new Date(), await fetchShiftSettings(client))));
  const counterParam = params.get("counter");
  if (counterParam !== null && !/^\d+$/.test(counterParam)) {
    return badRequest("counter must be a whole number of 1 or more");
  }
  const requestedCounterNo = counterParam === null ? null : Number(counterParam);
  if (requestedCounterNo !== null && (requestedCounterNo < 1 || requestedCounterNo > 99)) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const role = await sessionRole(session);
  const identity = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId),
  );
  const counterNo = pickTillCounterNo({
    identityCounterNo: identity,
    requestedCounterNo,
    role,
    manageCounter: params.get("manage") === "1",
  });
  const parsedBranch = parseCashCountsBranchParam(params.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, params.get("branch"));
  if (branchRefused) return forbidden(branchRefused);
const requestedBranchId = lockedBranchId(branchLock, params.get("branch"));
  type Outcome =
    | {
        expected: Awaited<ReturnType<typeof fetchCounterDrawerExpected>>;
        blind_close_enabled: boolean;
        default_float_paisa: number;
        counts: Record<string, unknown>[];
      }
    | { error: string };
  const data: Outcome = await withTenant(session.tenantId, async (client) => {
    if (requestedBranchId !== null) {
      const br = await client.query<{ id: string }>(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [requestedBranchId],
      );
      if (br.rowCount === 0) return { error: "Unknown branch" } as const;
    }
    const wave2 = await fetchRetailWave2Settings(client);
    const cashSettings = await fetchRetailCashSettings(client);
    return {
      expected: await fetchCounterDrawerExpected(client, date, counterNo, requestedBranchId),
      blind_close_enabled: wave2.retail_blind_close_enabled === true,
      default_float_paisa: cashSettings.retail_default_float_paisa,
      counts: await fetchCashCounts(client, date, requestedBranchId),
    };
  });
  if ("error" in data) return badRequest(data.error);
  const blind = data.blind_close_enabled;
  return NextResponse.json({
    date,
    counter_no: counterNo,
    branch_filter: requestedBranchId ?? "all",
    blind_close_enabled: blind,
    default_float_paisa: data.default_float_paisa,
    // Blind: expected stays hidden until the counted submit
    // reveals it — never expose it in a read.
    expected: blind
      ? null
      : {
          float_paisa: data.expected.float_paisa,
          cash_sale_paisa: data.expected.cash_sale_paisa,
          money_received_paisa: data.expected.money_received_paisa,
          receiving_paisa: data.expected.receiving_paisa,
          owner_cash_out_paisa: data.expected.owner_cash_out_paisa,
          expenses_paisa: data.expected.expenses_paisa,
          safe_drops_paisa: data.expected.safe_drops_paisa,
          expected_cash_paisa: data.expected.expected_paisa,
        },
    counts: data.counts,
  });
}
