import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { fetchPaymentsDue } from "@/lib/retail-payments-due-store";
import { fetchTenantName } from "@/lib/retail-report-route";

// GET /api/retail/suppliers/payments-due — supplier payments due
// this week (T9 advanced, 3.6): posted GRNs whose due_date falls
// within 7 days (overdue included) and still carry an unpaid
// balance after FIFO settlement of payments + returns
// (lib/retail-payments-due.ts). Owner/supervisor only, gated on
// retail_catalog like the suppliers directory it sits beside.
// Read-only — the WhatsApp reminder is a client-side wa.me link.
const ROLES = ["owner", "supervisor", "cashier", "accountant", "purchaser", "stock_keeper"] as const;

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "suppliers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["supplier_payment", "purchase", "reports_view"]);
  if (permDenied) return permDenied;

  const report = await withTenant(session.tenantId, async (client) => {
    const [due, businessName] = await Promise.all([
      fetchPaymentsDue(client, { today: todayInTenantTz() }),
      // Signs the WhatsApp supplier reminder (3.6).
      fetchTenantName(client, session.tenantId),
    ]);
    return { ...due, business_name: businessName };
  });
  return NextResponse.json(report);
}
