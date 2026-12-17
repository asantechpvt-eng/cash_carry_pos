import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  fetchKhataReminderData,
  recordKhataReminder,
  updateKhataDueDays,
} from "@/lib/retail-khata-reminders-store";
import { parseDueDays } from "@/lib/retail-khata-reminders";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail Udhaar Reminders API (owner Dec 8, 2026: khata customers
// get a reminder on their due date). Every route is behind
// requireFeature("udhaar") + the credit module gate, like the
// credit ledger itself. Money is integer paisa end to end.
//
// GET /api/retail/credit/reminders — every customer who owes, with
// due date (oldest unpaid FIFO lot + khata_due_days), status
// (overdue / due today / due soon / upcoming), last reminder, and
// the tenant's due window + totals.
// POST — { customerId } marks one reminder sent (WhatsApp
// one-click: the caller opens the wa.me link itself; this only
// logs "Reminded on" so the same customer is never chased twice
// by accident). Refuses a customer who owes nothing.
// PATCH — { dueDays } changes the tenant's due window
// (owner/supervisor only, 1–365 days).

async function gate(session: Parameters<typeof requireFeature>[0]) {
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  return null;
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  try {
    const data = await withTenant(session.tenantId, (client) =>
      fetchKhataReminderData(client),
    );
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const customerId = body.customerId ?? body.customer_id;
  if (typeof customerId !== "string" || !isUuid(customerId)) {
    return notFound("Customer not found");
  }
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const data = await fetchKhataReminderData(client);
      const row = data.rows.find((r) => r.customer_id === customerId);
      if (!row) {
        return { ok: false as const, error: "This customer has no outstanding balance to remind about." } as const;
      }
      const remindedAt = await recordKhataReminder(client, {
        tenantId: session.tenantId,
        customerId,
        remindedBy: session.userId,
        outstandingPaisa: row.outstanding_paisa,
        dueDate: row.due_date,
      });
      await audit(client, session, "retail.credit.reminder", "customer", customerId, {
        outstanding_paisa: row.outstanding_paisa,
        due_date: row.due_date,
      });
      return { ok: true as const, customer_id: customerId, reminded_at: remindedAt } as const;
    });
    if (!outcome.ok) return badRequest(outcome.error);
    return NextResponse.json(outcome);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "customer_receipt");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const dueDays = parseDueDays(body);
  if (dueDays === null) {
    return badRequest("dueDays must be a whole number of days from 1 to 365");
  }
  try {
    const saved = await withTenant(session.tenantId, async (client) => {
      const next = await updateKhataDueDays(client, session.tenantId, dueDays);
      await audit(client, session, "retail.credit.due_days", "settings", "khata", {
        due_days: next,
      });
      return next;
    });
    return NextResponse.json({ dueDays: saved });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
