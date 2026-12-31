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
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  fetchCashSession,
  fetchCounterDrawerExpected,
  fetchPendingPreviousCloses,
  forceClearStuckShift,
  openCashSession,
  reopenCashSession,
  resolveCloseBranchId,
} from "@/lib/retail-cash-counts-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import {
  denominationsTotalPaisa,
  parseDenominations,
} from "@/lib/retail-cash-counts";
import { fetchRetailCashSettings } from "@/lib/retail-cash-settings-store";
import { openingFloatLockedPaisa } from "@/lib/retail-cash-settings";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { autoClosePendingDays } from "@/lib/retail-pending-day-close-db";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { counterSeatMismatch, deviceCounterMismatch, pickTillCounterNo } from "@/lib/retail-device-counter";

// Session open/close (213, owner Dec 9: "session open close wala b
// scene bnao float mn opening kr k phr session on ho hr day ka").
//
// One session per counter/branch/day. The cashier opens the day
// with the opening float (amount or denomination count) — session
// ON — punches through the day, and Shift Close closes the session
// (count vs expected, short/extra hit, bank deposit, tomorrow's
// float). (Audit fix Dec 15) Punching IS hard-blocked by the
// server while the session is not open: a current-shift counter
// sale POST answers 409 in plain English until the session is
// opened (lib/retail-sale-store.ts session gate; back-dated
// entry and idempotent replays of a landed bill are exempt).
// The counter also shows the session state and prompts to open
// first: float opening, phr session on, phr punching.
//
// GET  ?counter=<n>&branch=<id>  — session state + live drawer
//      figures + suggested float (last close carry / shop default)
// POST { action:"open", counterNo, branchId?, floatPaisa?,
//        denominations? } — open with opening float
// POST { action:"reopen", counterNo, branchId? } — owner/
//      supervisor re-opens a closed session (count cleared,
//      close deposit reversed) so the day can continue.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


async function gates(read = false) {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() } as const;
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return { denied: featureDenied } as const;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return { denied: moduleDenied } as const;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return { denied } as const;
  // Read state must not kill the till when day_close is unticked
  // (matrix audit Dec 21): sell tick reads, open/reopen stays day_close.
  const permDenied = read
    ? await requireAnyPermission(session, ["day_close", "sell"])
    : await requirePermission(session, "day_close");
  if (permDenied) return { denied: permDenied } as const;
  return { session } as const;
}

async function resolveScope(
  session: { tenantId: string; userId: string },
  branchRaw: string | null,
  counterNo: number | null,
) {
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    branchRaw !== null &&
    branchRaw !== "all" &&
    !meta.branches.some((b) => b.id === branchRaw)
  ) {
    return { error: "Unknown branch" } as const;
  }
  const role = await sessionRole(session as never);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: branchRaw && branchRaw !== "all" ? branchRaw : null,
    requestedAll: branchRaw === "all",
    requestedCounterNo: counterNo,
  });
  if ("error" in scoped) return { error: scoped.error, status: 403 } as const;
  return { scope: scoped.scope, mainBranchId: meta.mainBranchId } as const;
}

/** (Mix audit Dec 17) An owner "all branches" scope resolves no
 *  branch — but a session lives on ONE branch. Passing NULL
 *  through made the Branch-1 session invisible, missed the
 *  previous close's locked float, and a fresh open INSERTed a
 *  second NULL-branch session row for the same counter/day
 *  (two floats, split hisaab). Resolve like the close route:
 *  the branch whose session row exists (main first), else the
 *  main branch for a fresh open. Never NULL when a branch
 *  exists. */
async function resolveSessionBranchId(
  session: { tenantId: string },
  date: string,
  counter: number,
  scopeBranchId: string | null,
  mainBranchId: string | null,
): Promise<string | null> {
  if (scopeBranchId) return scopeBranchId;
  const existing = await withTenant(session.tenantId, (client) =>
    resolveCloseBranchId(client, session.tenantId, date, counter),
  );
  return existing ?? mainBranchId;
}

export async function GET(req: Request) {
  const g = await gates(true);
  if ("denied" in g) return g.denied;
  const session = g.session;
  const params = new URL(req.url).searchParams;
  const dateParam = params.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const date = dateParam ?? (await withTenant(session.tenantId, async (client) => currentShiftDate(new Date(), await fetchShiftSettings(client))));
  const counterParam = params.get("counter");
  const counterNo =
    counterParam !== null && /^\d+$/.test(counterParam)
      ? Number(counterParam)
      : 1;
  if (counterNo < 1 || counterNo > 99) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const resolved = await resolveScope(session, params.get("branch"), counterNo);
  if ("error" in resolved) {
    return resolved.status === 403
      ? forbidden(resolved.error ?? "Not allowed")
      : badRequest(resolved.error ?? "Bad request");
  }
  const manageCounter = params.get("manage") === "1";
  const role = await sessionRole(session);
  const identity = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId),
  );
  // (Owner Dec 31, 2026 — Auto Close, Settings choice, default
  // ON from migration 267) The first read of a new day runs the
  // full sweep: a forgotten shift settles at its own "Cash you
  // should have", tagged Auto closed, and a day still pending
  // after its shifts closed settles too. Explicit OFF = no-op.
  // The sweep's "today" is always the CURRENT shift date, never
  // a ?date= being viewed.
  await withTenant(session.tenantId, async (client) => {
    const shiftNow = await fetchShiftSettings(client);
    await autoClosePendingDays(client, {
      tenantId: session.tenantId,
      userId: session.userId,
      shift: shiftNow,
      today: currentShiftDate(new Date(), shiftNow),
    });
  }).catch(() => {});
  // (Owner Dec 31, 2026) Machine/login counter mismatch: the
  // client reports this system's own counter number (?device=);
  // when it names a different counter seat than the signed-in
  // user's till, the card says so plainly instead of quietly
  // showing — and opening — the other counter's bucket.
  const deviceParam = params.get("device");
  const deviceCounterNo =
    deviceParam !== null && /^\d+$/.test(deviceParam) ? Number(deviceParam) : null;
  const deviceMismatch = deviceCounterMismatch({
    deviceCounterNo,
    identityCounterNo: identity,
    role,
    manageCounter,
  });
  const counter = pickTillCounterNo({
    identityCounterNo: identity,
    requestedCounterNo: counterNo,
    role,
    manageCounter,
  });
  const branchId = await resolveSessionBranchId(
    session,
    date,
    counter,
    resolved.scope.branchId,
    resolved.mainBranchId,
  );
  const data = await withTenant(session.tenantId, async (client) => {
    // (Owner Dec 25, 2026) Closing first, never auto-close: a
    // previous shift that was never Shift-Closed is only
    // REPORTED here — the session card shows that shift's
    // closing screen first, the cashier counts and closes it
    // himself, and only then can today's session open (the
    // opening float then carries from that closing). Nothing is
    // closed or filled in by the system.
    const pendingPreviousClose = await fetchPendingPreviousCloses(
      client,
      { businessDate: date, counterNo: counter, branchId },
    );
    const cashSession = await fetchCashSession(client, date, counter, branchId);
    const drawer = await fetchCounterDrawerExpected(client, date, counter, branchId);
    const settings = await fetchRetailCashSettings(client);
    const wave2 = await fetchRetailWave2Settings(client);
    return {
      pending_previous_close: pendingPreviousClose,
      blind_close_enabled: wave2.retail_blind_close_enabled === true,
      session: cashSession,
      drawer,
      default_float_paisa: settings.retail_default_float_paisa,
      suggested_float_paisa:
        cashSession.suggested_float_paisa ?? settings.retail_default_float_paisa,
      // (235) When the owner leaves the last-close float ON, the
      // next session opens ONLY with the cash kept from the last
      // close (counted − deposit). Null = free entry (setting OFF
      // or no previous close).
      opening_float_from_last_close: settings.retail_opening_float_from_last_close,
      opening_float_locked_paisa: openingFloatLockedPaisa(
        settings,
        // A closed session re-opens with the cash THAT close kept;
        // a not-open session opens with the previous close's carry.
        cashSession.state === "closed"
          ? cashSession.next_float_paisa
          : cashSession.suggested_float_paisa,
      ),
    };
  });
  return NextResponse.json({
    date,
    counter_no: counter,
    branch_id: branchId,
    // (Owner Dec 27, 2026) Only the owner gets the one-click
    // "clear this stuck shift" escape in the session card.
    can_clear_stuck: role === "owner",
    // (Owner Dec 31, 2026) Non-null when this system's counter
    // number and the signed-in till are different counter
    // seats: the card shows the reason and no session opens
    // from this machine under the wrong login.
    device_counter_mismatch: deviceMismatch,
    ...data,
  });
}

export async function POST(req: Request) {
  const g = await gates();
  if ("denied" in g) return g.denied;
  const session = g.session;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const action = body.action;
  if (action !== "open" && action !== "reopen" && action !== "clear_stuck") {
    return badRequest('action must be "open", "reopen" or "clear_stuck"');
  }
  if (action === "clear_stuck") {
    // (Owner Dec 27, 2026) The owner's one-click escape for a
    // previous shift that will not close: settles the exact stale
    // row at its own drawer figure, no counting, no held-bill or
    // float guard in the way. Owner role only — the server
    // enforces it even if a screen shows the button wrongly.
    const role = await sessionRole(session);
    if (role !== "owner") {
      return forbidden("Only the owner can clear a stuck shift.");
    }
    const countId =
      typeof body.countId === "string" && body.countId !== "" ? body.countId : null;
    if (!countId) return badRequest("countId is required");
    try {
      const outcome = await withTenant(session.tenantId, async (client) => {
        const cleared = await forceClearStuckShift(
          client,
          session.tenantId,
          session.userId,
          countId,
        );
        if ("error" in cleared) return cleared;
        await audit(client, session, "retail.session.clear_stuck", "retail_cash_count", countId, {
          counter_no: cleared.count.counter_no,
          branch_id: (cleared.count.branch_id as string | null) ?? null,
          business_date: String(cleared.count.business_date).slice(0, 10),
          counted_cash_paisa: cleared.count.counted_cash_paisa,
          expected_cash_paisa: cleared.count.expected_cash_paisa,
          cleared_count_ids: cleared.cleared_count_ids,
        });
        return cleared;
      });
      if ("error" in outcome) {
        return NextResponse.json({ error: outcome.error }, { status: outcome.status });
      }
      return NextResponse.json(outcome);
    } catch (err) {
      const pg = pgErrorResponse(err);
      if (pg) return pg;
      throw err;
    }
  }
  const date =
    typeof body.businessDate === "string" && DATE_RE.test(body.businessDate)
      ? body.businessDate
      : await withTenant(session.tenantId, async (client) =>
          currentShiftDate(new Date(), await fetchShiftSettings(client)),
        );
  const counterNo =
    typeof body.counterNo === "number" && Number.isInteger(body.counterNo)
      ? body.counterNo
      : 1;
  if (counterNo < 1 || counterNo > 99) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const branchRaw =
    typeof body.branchId === "string" && body.branchId !== ""
      ? body.branchId
      : null;
  const resolved = await resolveScope(session, branchRaw, counterNo);
  if ("error" in resolved) {
    return resolved.status === 403
      ? forbidden(resolved.error ?? "Not allowed")
      : badRequest(resolved.error ?? "Bad request");
  }
  const role = await sessionRole(session);
  const identity = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId),
  );
  // Name/seat mismatch (owner Dec 19, 2026): a Counter 1 login
  // must never open a Counter 3 session. Block plainly instead
  // of mixing hisaab; the owner fixes the seat in Users (or the
  // offline duplicate-account heal merges the two Counter 1s).
  if (body.manageCounter !== true && (role === "cashier" || role === "counter")) {
    const me = await withTenant(session.tenantId, async (client) => {
      const r = await client.query<{ full_name: string | null; email: string | null }>(
        "SELECT full_name, email FROM users WHERE id = $1",
        [session.userId],
      );
      return r.rows[0] ?? null;
    });
    const mismatch = counterSeatMismatch({
      name: me?.full_name,
      email: me?.email,
      identityCounterNo: identity,
    });
    if (mismatch) {
      return NextResponse.json({ error: mismatch }, { status: 409 });
    }
  }
  // (Owner Dec 31, 2026) Machine/login mismatch, enforced at
  // the open itself: this system reports its own counter
  // number (deviceCounterNo); a different counter seat's login
  // never opens a session on this machine — the two counters'
  // hisaab can never mix through one machine.
  if (action === "open" || action === "reopen") {
    const deviceMismatch = deviceCounterMismatch({
      deviceCounterNo:
        typeof body.deviceCounterNo === "number" ? body.deviceCounterNo : null,
      identityCounterNo: identity,
      role,
      manageCounter: body.manageCounter === true,
    });
    if (deviceMismatch) {
      return NextResponse.json({ error: deviceMismatch }, { status: 409 });
    }
  }
  const counter = pickTillCounterNo({
    identityCounterNo: identity,
    requestedCounterNo: counterNo,
    role,
    manageCounter: body.manageCounter === true,
  });
  const branchId = await resolveSessionBranchId(
    session,
    date,
    counter,
    resolved.scope.branchId,
    resolved.mainBranchId,
  );

  if (action === "reopen") {
    // Cashier reopens their own closed shift from the gate (owner
    // Dec 12: cashier opening = close amount, locked). Branch scope
    // above already binds staff to their own branch.
    const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
    if (denied) return denied;
  }

  let floatPaisa = 0;
  let denominations: Record<string, number> | null = null;
  if (action === "reopen" && body.floatPaisa !== undefined && body.floatPaisa !== null) {
    if (typeof body.floatPaisa !== "number" || !Number.isInteger(body.floatPaisa) || body.floatPaisa < 0) {
      return badRequest("floatPaisa must be a non-negative whole amount in paisa");
    }
    floatPaisa = body.floatPaisa;
  }
  if (action === "open") {
    if (body.denominations !== undefined && body.denominations !== null) {
      const parsed = parseDenominations(body.denominations);
      if ("error" in parsed) return badRequest(parsed.error);
      denominations = parsed.denominations;
      floatPaisa = denominationsTotalPaisa(denominations);
    } else if (
      typeof body.floatPaisa === "number" &&
      Number.isInteger(body.floatPaisa) &&
      body.floatPaisa >= 0
    ) {
      floatPaisa = body.floatPaisa;
    } else if (body.floatPaisa !== undefined && body.floatPaisa !== null) {
      return badRequest("floatPaisa must be a non-negative whole amount in paisa");
    }
  }

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailCashSettings(client);
      // (Owner Dec 31, 2026 — Auto Close, default ON) The full
      // sweep runs first: a forgotten shift settles itself (at
      // its own figure, tagged) and a still-pending day settles
      // too, so the pending list stays clean. Explicit OFF = it
      // simply stays pending; either way the new session below
      // opens without waiting for it.
      {
        const shiftSettings = await fetchShiftSettings(client);
        await autoClosePendingDays(client, {
          tenantId: session.tenantId,
          userId: session.userId,
          shift: shiftSettings,
          today: currentShiftDate(new Date(), shiftSettings),
        });
      }
      // (Owner Dec 31, 2026 — easy-method order) No close-first
      // check stands here any more: a still-open previous shift
      // never blocks this opening. It stays pending on its own
      // (the session card keeps offering its closing step) and
      // its hisaab stays in its own session window.
      if (action === "open") {
        // (235) Server enforces the last-close float — the client
        // lock is display only. When the setting is ON and a
        // previous close kept cash for this counter+branch, the
        // session opens ONLY with that amount (counted − deposit).
        // No float sent at all => the kept amount itself.
        const existing = await fetchCashSession(client, date, counter, branchId);
        const locked = openingFloatLockedPaisa(settings, existing.suggested_float_paisa);
        const floatProvided =
          body.denominations !== undefined && body.denominations !== null
            ? true
            : typeof body.floatPaisa === "number";
        if (locked !== null) {
          if (floatProvided && floatPaisa !== locked) {
            return {
              error: `Opening float must be Rs ${(locked / 100).toLocaleString("en-PK")} — that is the cash kept from the last close.`,
              status: 400,
            } as const;
          }
          floatPaisa = locked;
        }
        const opened = await openCashSession(client, session.tenantId, session.userId, {
          businessDate: date,
          counterNo: counter,
          branchId,
          floatPaisa,
          denominations,
        });
        if ("error" in opened) return opened;
        await audit(client, session, "retail.session.open", "retail_cash_count", opened.session.count_id ?? "", {
          counter_no: counter,
          branch_id: branchId,
          business_date: date,
          float_paisa: floatPaisa,
        });
        return { session: opened.session } as const;
      }
      // (Owner Dec 30, 2026 — session-cycle usool) Reopen no
      // longer undoes the close: the closed cycle's record —
      // its counted figure, its close-time deposit and its
      // journal — stands untouched, and tomorrow's carried
      // float from that close stays valid (a later re-close of
      // THIS day corrects it through the close route as
      // before). reopenCashSession INSERTS the next cycle's
      // row, opening on the closed cycle's own closing figure.
      const before = await fetchCashSession(client, date, counter, branchId);
      // (235 + Dec 30 usool) The reopening session opens ONLY
      // with the figure the last close closed on: the cash it
      // kept (next_float_paisa = counted − any deposit split
      // recorded at that close), else the counted cash itself.
      // Never the expected figure, never zero.
      const carriedFigure =
        before.state === "closed"
          ? before.next_float_paisa ?? before.counted_cash_paisa
          : null;
      const reopenLocked =
        before.state === "closed"
          ? openingFloatLockedPaisa(settings, carriedFigure)
          : null;
      const reopenFloatProvided =
        body.floatPaisa !== undefined && body.floatPaisa !== null;
      if (reopenLocked !== null) {
        if (reopenFloatProvided && floatPaisa !== reopenLocked) {
          return {
            error: `Opening float must be Rs ${(reopenLocked / 100).toLocaleString("en-PK")} — that is the cash kept from the last close.`,
            status: 400,
          } as const;
        }
        floatPaisa = reopenLocked;
      }
      const reopened = await reopenCashSession(client, date, counter, branchId, undefined, session.tenantId, session.userId);
      if ("error" in reopened) return reopened;
      await audit(client, session, "retail.session.reopen", "retail_cash_count", reopened.countId, {
        counter_no: counter,
        branch_id: branchId,
        business_date: date,
      });
      return { session: reopened.session } as const;
    });
    if ("error" in outcome) {
      return NextResponse.json(
        { error: outcome.error },
        { status: outcome.status },
      );
    }
    return NextResponse.json(outcome, { status: action === "open" ? 201 : 200 });
  } catch (err) {
    if (err instanceof MoneyJournalError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
