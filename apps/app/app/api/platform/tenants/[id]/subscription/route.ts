import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { isUuid, optString, readJson, reqString } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { platformTenantExists } from "@/lib/platform-staff";
import { rupeesToPaisa } from "@/lib/money";
import {
  getSubscriptionState,
  isDateString,
} from "@/lib/subscriptions";

// Platform subscription records (016) — AsanTech's manual
// bookkeeping of which plan each restaurant is on. Platform session
// ONLY (a tenant token has no platform scope and is rejected at the
// door), every write audited into the affected tenant's audit_log.
//
// RECORD-KEEPING ONLY: setting, replacing or cancelling a record
// changes NOTHING for the restaurant — no billing, no lockout at
// expiry, no feature changes. Expiry policy DECIDED by the owner
// (12 Oct 2026): WARNING ONLY — an expiring/expired/cancelled
// record surfaces as a slim, non-blocking banner to the tenant
// owner (via /api/me + AppShell) and is displayed on the platform;
// nothing is ever locked or refused because of it.
//
// GET  — { current, history }: the tenant's current record (with the
//        derived status + days remaining) and every past record,
//        newest first.
// POST — set/replace: { planName, startsOn, endsOn?, amountRupees?,
//        notes? }. Append-only: the previous current row is closed
//        (superseded) inside the same transaction, never overwritten.
//        endsOn omitted/null = open-ended; endsOn >= startsOn when
//        both are given.

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await platformTenantExists(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const state = await withTenant(id, (client) =>
    getSubscriptionState(client, id),
  );
  return NextResponse.json(state);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await platformTenantExists(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const body = await readJson(req);
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const planName = reqString(body.planName, 120);
  if (!planName) {
    return NextResponse.json(
      { error: "Plan name is required", code: "PLAN_REQUIRED" },
      { status: 400 },
    );
  }
  if (!isDateString(body.startsOn)) {
    return NextResponse.json(
      { error: "startsOn must be a date (YYYY-MM-DD)", code: "START_INVALID" },
      { status: 400 },
    );
  }
  const startsOn = body.startsOn;
  let endsOn: string | null = null;
  if (body.endsOn !== undefined && body.endsOn !== null && body.endsOn !== "") {
    if (!isDateString(body.endsOn)) {
      return NextResponse.json(
        { error: "endsOn must be a date (YYYY-MM-DD)", code: "END_INVALID" },
        { status: 400 },
      );
    }
    endsOn = body.endsOn;
    // ISO dates compare correctly as strings.
    if (endsOn < startsOn) {
      return NextResponse.json(
        { error: "End date cannot be before the start date", code: "END_BEFORE_START" },
        { status: 400 },
      );
    }
  }
  let amountPaisa: number | null = null;
  if (body.amountRupees !== undefined && body.amountRupees !== null && body.amountRupees !== "") {
    amountPaisa = rupeesToPaisa(body.amountRupees);
    if (amountPaisa === null) {
      return NextResponse.json(
        { error: "Amount must be a valid rupee amount (e.g. 5000 or 5000.50)", code: "AMOUNT_INVALID" },
        { status: 400 },
      );
    }
  }
  const notes = optString(body.notes, 1000);
  if (notes === undefined) {
    return NextResponse.json(
      { error: "Notes must be text of at most 1000 characters" },
      { status: 400 },
    );
  }

  const state = await withTenant(id, async (client) => {
    await client.query(
      `UPDATE subscriptions
          SET is_current = false, superseded_at = now()
        WHERE tenant_id = $1 AND is_current`,
      [id],
    );
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO subscriptions
         (tenant_id, plan_name, starts_on, ends_on, amount_paisa, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [id, planName, startsOn, endsOn, amountPaisa, notes, admin.email || null],
    );
    const next = await getSubscriptionState(client, id);
    return { next, newId: inserted.rows[0]?.id ?? null };
  });
  await platformAudit(
    id,
    admin,
    "platform.subscription_set",
    state.newId,
    {
      plan_name: planName,
      starts_on: startsOn,
      ends_on: endsOn,
      amount_paisa: amountPaisa,
      notes,
    },
    "subscription",
  );
  return NextResponse.json(state.next, { status: 201 });
}
