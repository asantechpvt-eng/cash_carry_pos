import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireBakeryOrDepartmentTenant,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { parseRosterBody, todayStr, weekDays, weekMonday } from "@/lib/staff-roster";
import {
  createRosterEntry,
  fetchRosterEntries,
  fetchRosterStaff,
} from "@/lib/staff-roster-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/staff/roster?week=YYYY-MM-DD — one week's shifts plus
// the active staff list for the picker. Defaults to the current
// week. Bakery + department-store tenants only (the roster is a
// Phase 3 people/shop feature); full access for now, no role gate
// — roles come later, separately.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireBakeryOrDepartmentTenant(session);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const week = weekMonday(params.get("week") ?? todayStr());
  const days = weekDays(week);
  const data = await withTenant(session.tenantId, async (client) => ({
    staff: await fetchRosterStaff(client),
    entries: await fetchRosterEntries(client, days[0], days[6]),
  }));
  return NextResponse.json({ week, days, staff: data.staff, entries: data.entries });
}

// POST /api/staff/roster — add one shift (one per person per day).
// A duplicate shift is a 409 in plain words; a bad form is a 400.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireBakeryOrDepartmentTenant(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Choose a staff member, a date and shift times.");
  const parsed = parseRosterBody(body);
  if (!parsed.ok) return badRequest(parsed.error);
  try {
    const entry = await withTenant(session.tenantId, (client) =>
      createRosterEntry(client, parsed.entry, session.userId ?? null),
    );
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    // The UNIQUE (tenant_id, user_id, work_date) is the
    // one-shift-per-day rule: a duplicate is a plain 409, never a
    // generic "already exists" and never a 500.
    if ((err as { code?: string } | null)?.code === "23505") {
      return NextResponse.json(
        { error: "That person already has a shift on that day — one shift per person per day." },
        { status: 409 },
      );
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    if (err instanceof Error && /Staff member not found/.test(err.message)) {
      return badRequest("That staff member no longer exists — reload the roster and try again.");
    }
    throw err;
  }
}
