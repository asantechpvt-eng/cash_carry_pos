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
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  PENDING_DAY_CLOSE_LOOKBACK_DAYS,
  addDaysIso,
} from "@/lib/retail-pending-day-close";
import { currentShiftDate } from "@/lib/retail-shift-time";
import {
  clearAllPendingDays,
  computePendingDays,
  forceClearPendingDay,
  ownerClearPendingDay,
} from "@/lib/retail-pending-day-close-db";
import { CashVarianceHitError } from "@/lib/retail-cash-variance-hit-store";
import { autoClosePendingDays } from "@/lib/retail-pending-day-close-db";
import { HeldBillsPendingError } from "@/lib/retail-held-receipts";
import { pgErrorResponse } from "@/lib/pg-errors";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

// GET /api/retail/day-close/pending?branch=<id|all>
// — Pending Shift Closes (owner Dec 10 ~14:00: kal day close miss ho
// gaya, kitne din pending hain aur har din ka hisaab saaf dikhe,
// confusion khatam). A day before today with money activity (or a
// still-open session) and no counted day-close row is pending;
// settle oldest first via the normal Shift Close popup for that
// date. The window reaches back to the earliest still-unclosed
// day, however old (owner Dec 28, 2026) — age never hides a day.
//
// Owner/supervisor only, branch lock like Day Close (owner
// picks all/one branch, supervisor bound to their own). Figures
// are the SAME cores the Shift Close screens use — the whole
// computation lives in lib/retail-pending-day-close-db.ts,
// shared by this list, the bulk clear and the owner's force
// clear, so every road settles exactly the days shown here.
const ROLES = ["owner", "supervisor"] as const;

async function resolvePendingScope(
  session: SessionClaims,
  branchParam: string | null,
) {
  const { meta, shift } = await withTenant(session.tenantId, async (client) => ({
    meta: await fetchReportScopeMeta(client, session.tenantId, session.userId),
    shift: await fetchShiftSettings(client),
  }));
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return { error: badRequest(parsedBranch.error) };
  const requestedBranchId = parsedBranch.branchId;
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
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
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return { error: forbidden(scoped.error) };
  return { shift, branchId: scoped.scope.branchId };
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;

  const branchParam = new URL(req.url).searchParams.get("branch");

  // (231, owner Dec 10) Pending shifts are SHIFT dates, oldest first.
  const { shift, tillCounterNo } = await withTenant(session.tenantId, async (client) => ({
    shift: await fetchShiftSettings(client),
    tillCounterNo: await ensureTillCounterNo(client, session.tenantId, session.userId),
  }));
  const scope = await resolvePendingScope(session, branchParam);
  if ("error" in scope) return scope.error;
  const today = currentShiftDate(new Date(), scope.shift);
  const yesterday = addDaysIso(today, -1);
  const from = addDaysIso(today, -PENDING_DAY_CLOSE_LOOKBACK_DAYS);
  const branchId = scope.branchId;

  const pending = await withTenant(session.tenantId, async (client) => {
    // (Owner Dec 31, 2026 — Auto Close, default ON from
    // migration 267) The full sweep runs before the list is
    // computed: forgotten shifts settle themselves, and a day
    // still pending after its shifts closed settles too — so
    // the list never shows a day the system was told to close
    // on its own. Explicit OFF in Settings = no-op.
    await autoClosePendingDays(client, {
      tenantId: session.tenantId,
      userId: session.userId,
      shift: scope.shift,
      today,
    }).catch(() => {});
    return computePendingDays(client, { branchId, shift: scope.shift, from, yesterday, today });
  });

  return NextResponse.json({
    today,
    pending_count: pending.length,
    pending,
    till_counter_no: tillCounterNo,
    branch_filter: branchId ?? "all",
  });
}

// POST /api/retail/day-close/pending — the owner's two bulk
// roads (owner role only):
//
// { clearAll: true } — clear ALL pending days in scope in one
// go (owner Dec 26, 2026: "Ap sari shifty clear kro"). Every
// bucket settles through the normal close; a bucket that
// refuses is named with its day and reason, never a silent
// skip and never a false success.
//
// { forceClearDate: "YYYY-MM-DD" } — the owner's special
// clear for ONE stuck day (owner Dec 28, 2026): the normal
// close is tried first per bucket, and whatever it refuses
// for any technical reason is written directly at the day's
// own figure, with the refusal reason kept in the response
// and the audit. A pending day always has a road out.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  const forceDate =
    body && typeof body.forceClearDate === "string" ? body.forceClearDate : null;
  // (Owner Dec 29, 2026) The owner's one simple clear from
  // MAIN: { clearDay, counted: [{counter_no, branch_id,
  // counted_paisa}], reason } — he names the day, types the
  // counted cash per counter (prefilled with what each drawer
  // should have) or a reason, and the stuck rows are settled
  // wherever they sit. No visit to the counter's machine.
  const clearDay =
    body && typeof body.clearDay === "string" ? body.clearDay : null;
  if (!body || (body.clearAll !== true && !forceDate && !clearDay)) {
    return badRequest(
      "Send { clearAll: true } to clear every pending day, { forceClearDate } for one day, or { clearDay } for the owner's simple clear.",
    );
  }
  if (forceDate && !/^\d{4}-\d{2}-\d{2}$/.test(forceDate)) {
    return badRequest("forceClearDate must be a date (YYYY-MM-DD).");
  }
  if (clearDay && !/^\d{4}-\d{2}-\d{2}$/.test(clearDay)) {
    return badRequest("clearDay must be a date (YYYY-MM-DD).");
  }
  const countedInput: { counter_no: number; branch_id: string | null; counted_paisa: number }[] = [];
  if (clearDay && body && Array.isArray(body.counted)) {
    for (const c of body.counted as Record<string, unknown>[]) {
      const counterNo = Number(c?.counter_no);
      const countedPaisa = Number(c?.counted_paisa);
      if (!Number.isInteger(counterNo) || counterNo < 0 || !Number.isFinite(countedPaisa) || countedPaisa < 0) {
        return badRequest("counted entries need a counter number and a counted cash of 0 or more.");
      }
      countedInput.push({
        counter_no: counterNo,
        branch_id: typeof c?.branch_id === "string" ? c.branch_id : null,
        counted_paisa: Math.round(countedPaisa),
      });
    }
  }
  const clearReason =
    body && typeof body.reason === "string" ? body.reason.slice(0, 300) : null;
  const branchParam = new URL(req.url).searchParams.get("branch");
  const scope = await resolvePendingScope(session, branchParam);
  if ("error" in scope) return scope.error;
  const shift = scope.shift;
  const branchId = scope.branchId;
  const today = currentShiftDate(new Date(), shift);
  const yesterday = addDaysIso(today, -1);
  const from = addDaysIso(today, -PENDING_DAY_CLOSE_LOOKBACK_DAYS);
  if (forceDate && forceDate >= today) {
    return badRequest("Only a past day can be force-cleared.");
  }
  if (clearDay && clearDay >= today) {
    return badRequest("Only a past day can be cleared this way.");
  }

  try {
    if (clearDay) {
      const outcome = await withTenant(session.tenantId, async (client) => {
        const result = await ownerClearPendingDay(client, {
          tenantId: session.tenantId,
          userId: session.userId,
          branchId,
          shift,
          date: clearDay,
          from,
          yesterday,
          today,
          counted: countedInput,
          reason: clearReason,
        });
        await audit(
          client,
          session,
          "retail.day_close.pending_owner_clear",
          "retail_cash_count",
          null,
          {
            date: clearDay,
            cleared: result.cleared,
            buckets: result.buckets,
            reason: clearReason,
            pending_count_after: result.pending_count_after,
            error: result.error ?? null,
          },
        );
        return result;
      });
      return NextResponse.json(outcome, { status: outcome.cleared ? 201 : 200 });
    }
    if (forceDate) {
      const outcome = await withTenant(session.tenantId, async (client) => {
        const result = await forceClearPendingDay(client, {
          tenantId: session.tenantId,
          userId: session.userId,
          branchId,
          shift,
          date: forceDate,
          from,
          yesterday,
          today,
        });
        await audit(
          client,
          session,
          "retail.day_close.pending_force_clear",
          "retail_cash_count",
          null,
          {
            date: forceDate,
            cleared: result.cleared,
            buckets: result.buckets,
            pending_count_after: result.pending_count_after,
            error: result.error ?? null,
          },
        );
        return result;
      });
      return NextResponse.json(outcome, { status: outcome.cleared ? 201 : 200 });
    }
    const outcome = await withTenant(session.tenantId, async (client) => {
      const result = await clearAllPendingDays(client, {
        tenantId: session.tenantId,
        userId: session.userId,
        branchId,
        shift,
        from,
        yesterday,
        today,
      });
      await audit(
        client,
        session,
        "retail.day_close.pending_clear_all",
        "retail_cash_count",
        null,
        {
          cleared_days: result.cleared_days,
          cleared_buckets: result.cleared_buckets,
          dates: result.dates,
          pending_count_after: result.pending_count_after,
          failures: result.failures,
        },
      );
      return {
        cleared_days: result.cleared_days,
        cleared_buckets: result.cleared_buckets,
        pending_count_after: result.pending_count_after,
        pending_after: result.pending_after,
        failures: result.failures,
      };
    });
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    if (err instanceof CashVarianceHitError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof HeldBillsPendingError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
