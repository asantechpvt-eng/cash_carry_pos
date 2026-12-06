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
import { isEmployeeMonthFinalized } from "@/lib/payroll";
import { fail, isFailure } from "@/lib/till";

// Edit / delete ONE payroll adjustment (011) — advance / fine /
// BONUS rows alike (the bonus fields completion: a bonus is a
// first-class, manageable record, not just an add-only line).
//
// Gate: the payroll roles (lib/payroll-gate), PIN-verified, payroll
// feature — the manager never manages bonuses or any salary
// adjustment (salary privacy).
//
// LOCK RULE: an adjustment belongs to one salary month; once that
// employee's sheet for the month is FINALIZED, the record has
// settled into the frozen sheet and is history — PUT/DELETE refuse
// with 409 SHEET_FINALIZED (the same refusal POST already gives for
// a finalized month). Corrections ride a new adjustment in the next
// open month. Draft sheets recompute from live rows, so an
// unsettled edit shows in the next preview/finalize exactly.
// Kind / period / employee are identity, not content: they are not
// editable here — delete + re-add is the honest way to move a row.
type Ctx = { params: Promise<{ id: string }> };

type AdjustmentRow = {
  id: string;
  user_id: string;
  period: string;
  kind: string;
  amount_paisa: string | number;
  note: string | null;
};

const lockedPayload = (period: string) => ({
  error: `This record is locked — the salary sheet for ${period} is finalized, so it is history. Record a correction in the next open month instead.`,
  code: "SHEET_FINALIZED",
});

async function loadAndGuard(client: PoolClient, id: string) {
  const res = await client.query(
    `SELECT id, user_id, period, kind, amount_paisa, note
       FROM payroll_adjustments WHERE id = $1`,
    [id],
  );
  const row = res.rows[0] as AdjustmentRow | undefined;
  if (!row) return { failure: fail(404, { error: "Adjustment not found" }) };
  if (await isEmployeeMonthFinalized(client, row.user_id, row.period)) {
    return { failure: fail(409, lockedPayload(row.period)) };
  }
  return { row };
}

// PUT /api/payroll/adjustments/[id] — edit amount and/or note.
export async function PUT(req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("Adjustment id is invalid");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  let amount: number | null | undefined;
  if (body.amountPaisa !== undefined) {
    amount = optInt(body.amountPaisa, -1, 1, 1_000_000_000);
    if (amount === null || amount <= 0) {
      return badRequest("amountPaisa must be a positive integer");
    }
  }
  let note: string | null | undefined;
  if (body.note !== undefined) {
    note = optString(body.note, 500);
    if (note === undefined) return badRequest("note is invalid");
  }
  if (amount === undefined && note === undefined) {
    return badRequest("Nothing to update — send amountPaisa or note");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const guard = await loadAndGuard(client, id);
    if ("failure" in guard) return guard.failure;
    const before = guard.row;
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (amount !== undefined) { vals.push(amount); sets.push(`amount_paisa = $${vals.length}`); }
    if (note !== undefined) { vals.push(note); sets.push(`note = $${vals.length}`); }
    vals.push(id);
    const upd = await client.query(
      `UPDATE payroll_adjustments SET ${sets.join(", ")}
        WHERE id = $${vals.length}
        RETURNING amount_paisa, note`,
      vals,
    );
    const after = upd.rows[0];
    await audit(client, session, "payroll.adjustment_update", "user", before.user_id, {
      adjustment_id: id, period: before.period, kind: before.kind,
      before: { amount_paisa: Number(before.amount_paisa), note: before.note },
      after: { amount_paisa: Number(after.amount_paisa), note: after.note },
    });
    return {
      id,
      amount_paisa: Number(after.amount_paisa),
      note: after.note as string | null,
    };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ adjustment: result });
}

// DELETE /api/payroll/adjustments/[id] — remove a record entered in
// error. Same lock rule; the audit log keeps the full snapshot.
export async function DELETE(_req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("Adjustment id is invalid");

  const result = await withTenant(session.tenantId, async (client) => {
    const guard = await loadAndGuard(client, id);
    if ("failure" in guard) return guard.failure;
    const before = guard.row;
    await client.query("DELETE FROM payroll_adjustments WHERE id = $1", [id]);
    await audit(client, session, "payroll.adjustment_delete", "user", before.user_id, {
      adjustment_id: id, period: before.period, kind: before.kind,
      amount_paisa: Number(before.amount_paisa), note: before.note,
    });
    return { ok: true as const };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
