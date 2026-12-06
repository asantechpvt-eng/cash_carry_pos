import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optInt,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { DATE_RE } from "@/lib/accounting";
import { advanceIsLocked } from "@/lib/payroll";
import { fail, isFailure } from "@/lib/till";

// Edit / delete ONE tracked advance (staff pack, 031; adjustability
// added with the Accounting Dashboard build).
//
// Gate: same as the list/create route — the payroll roles, PIN-
// verified, payroll feature (lib/payroll-gate: owner + accountant;
// at retail-family shops also the manager/supervisor — Dec 5, 2026).
//
// LOCK RULE (lib/payroll-math advanceIsLocked): an advance may be
// edited or deleted ONLY while no finalized salary sheet has settled
// any part of it. staff_advance_settlements rows are written at
// finalize time only, so settled > 0 means the advance is history —
// the attempt is refused (409 ADVANCE_SETTLED) and corrections ride
// a new advance/adjustment in the next open period instead of a
// silent edit. Draft-sheet previews read live rows, so an unsettled
// edit flows straight into the next sheet preview and finalize.
type Ctx = { params: Promise<{ id: string }> };

type AdvanceRow = {
  id: string;
  user_id: string;
  amount_paisa: string | number;
  given_on: string;
  note: string | null;
  status: string;
  settled_paisa: string | number;
};

async function loadAdvance(
  client: PoolClient,
  id: string,
): Promise<AdvanceRow | null> {
  const res = await client.query(
    `SELECT a.id, a.user_id, a.amount_paisa, a.given_on::text AS given_on,
            a.note, a.status,
            COALESCE((SELECT sum(amount_paisa) FROM staff_advance_settlements
                       WHERE advance_id = a.id), 0)::bigint AS settled_paisa
       FROM staff_advances a WHERE a.id = $1`,
    [id],
  );
  return (res.rows[0] as AdvanceRow | undefined) ?? null;
}

const LOCKED = {
  error:
    "This advance is locked — a finalized salary sheet has already settled part of it, so it is history. Record a correcting advance or adjustment in the next open period instead.",
  code: "ADVANCE_SETTLED",
};

// PUT /api/payroll/advances/[id] — edit amount / date / note of an
// unsettled advance. Body: any of { amountPaisa, givenOn, note }
// (note may be null to clear it).
export async function PUT(req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("Advance id is invalid");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  let amount: number | null | undefined;
  if (body.amountPaisa !== undefined) {
    amount = optInt(body.amountPaisa, -1, 1, 1_000_000_000);
    if (amount === null || amount <= 0) {
      return badRequest("amountPaisa must be a positive integer");
    }
  }
  if (
    body.givenOn !== undefined &&
    (typeof body.givenOn !== "string" || !DATE_RE.test(body.givenOn))
  ) {
    return badRequest("givenOn must be YYYY-MM-DD");
  }
  let note: string | null | undefined;
  if (body.note !== undefined) {
    note = optString(body.note, 500);
    if (note === undefined) return badRequest("note is invalid");
  }
  if (amount === undefined && body.givenOn === undefined && note === undefined) {
    return badRequest("Nothing to update — send amountPaisa, givenOn or note");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const before = await loadAdvance(client, id);
    if (!before) return fail(404, { error: "Advance not found" });
    if (advanceIsLocked(Number(before.settled_paisa))) {
      return fail(409, LOCKED);
    }
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (amount !== undefined) { vals.push(amount); sets.push(`amount_paisa = $${vals.length}`); }
    if (typeof body.givenOn === "string") { vals.push(body.givenOn); sets.push(`given_on = $${vals.length}::date`); }
    if (note !== undefined) { vals.push(note); sets.push(`note = $${vals.length}`); }
    vals.push(id);
    const upd = await client.query(
      `UPDATE staff_advances SET ${sets.join(", ")}, updated_at = now()
        WHERE id = $${vals.length}
        RETURNING amount_paisa, given_on::text AS given_on, note`,
      vals,
    );
    const after = upd.rows[0];
    await audit(client, session, "payroll.advance_update", "staff_advance", id, {
      user_id: before.user_id,
      before: {
        amount_paisa: Number(before.amount_paisa),
        given_on: before.given_on,
        note: before.note,
      },
      after: {
        amount_paisa: Number(after.amount_paisa),
        given_on: after.given_on,
        note: after.note,
      },
    });
    return {
      id,
      amount_paisa: Number(after.amount_paisa),
      given_on: after.given_on as string,
      note: after.note as string | null,
    };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ advance: result });
}

// DELETE /api/payroll/advances/[id] — remove an advance that was
// recorded in error. Same lock rule as PUT; the audit log keeps the
// full snapshot of what was removed, so nothing vanishes silently.
export async function DELETE(_req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("Advance id is invalid");

  const result = await withTenant(session.tenantId, async (client) => {
    const before = await loadAdvance(client, id);
    if (!before) return fail(404, { error: "Advance not found" });
    if (advanceIsLocked(Number(before.settled_paisa))) {
      return fail(409, LOCKED);
    }
    await client.query("DELETE FROM staff_advances WHERE id = $1", [id]);
    await audit(client, session, "payroll.advance_delete", "staff_advance", id, {
      user_id: before.user_id,
      amount_paisa: Number(before.amount_paisa),
      given_on: before.given_on,
      note: before.note,
    });
    return { ok: true as const };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
