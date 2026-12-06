import { withTenant } from "@asantech/db";
import { audit } from "@/lib/api";
import { exportExpensesCsv } from "@/lib/module-csv-server";
import { csvDownload, ownerGate, todayStamp } from "../../shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/settings/backup/modules/expenses/export
 * Owner + PIN session. Expenses are EXPORT-ONLY: there is no import,
 * because expenses are part of the books (amounts tie to the journal)
 * — the same boundary as orders, payments and stock movements.
 */
export async function GET() {
  const gate = await ownerGate();
  if ("response" in gate) return gate.response;
  const { session } = gate;

  const csv = await withTenant(session.tenantId, async (client) => {
    const text = await exportExpensesCsv(client);
    await audit(client, session, "backup.module_exported", "tenant", session.tenantId, {
      module: "expenses",
    });
    return text;
  });
  return csvDownload(csv, `asantech-expenses-${todayStamp()}.csv`);
}
