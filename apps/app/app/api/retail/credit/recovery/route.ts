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
import { groupRecoveryBySalesman } from "@/lib/retail-recovery";
import { fetchRecoveryCustomers } from "@/lib/retail-recovery-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";

// GET /api/retail/credit/recovery?salesmanId=<uuid> — the recovery
// follow-up view (064, Wave 2 e5): customers with outstanding > 0
// grouped by their assigned salesman (unassigned last), each with
// outstanding, oldest ageing bucket and last payment date. Optional
// salesmanId filters to one salesman's group. Behind udhaar (035
// gate first); owner/supervisor/cashier like the credit list.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "udhaar");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "credit");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman", "accountant"]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["customer_receipt", "credit_sale"]);
  if (permDenied) return permDenied;
  const salesmanId = new URL(req.url).searchParams.get("salesmanId");
  const data = await withTenant(session.tenantId, async (client) => {
    const customers = await fetchRecoveryCustomers(client);
    const settings = await fetchRetailWave2Settings(client);
    return { customers, settings };
  });
  let groups = groupRecoveryBySalesman(data.customers);
  if (salesmanId) {
    groups = groups.filter((g) => g.salesman_id === salesmanId);
  }
  return NextResponse.json({
    enabled: data.settings.retail_salesman_recovery_enabled,
    groups,
    total_outstanding_paisa: groups.reduce((a, g) => a + g.total_outstanding_paisa, 0),
  });
}
