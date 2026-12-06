import { requireAdminSession } from "@/lib/guard";
import ManualProfitsApp from "./ManualProfitsApp";

export const dynamic = "force-dynamic";

// Retail Manual Profits (Xona full-parity, Nov 2026) — the
// dedicated page Xona has. It renders the SAME section
// /retail/reports uses (one component, one home), over
// GET/POST /api/retail/reports/manual-profits: hand-entered
// profit the till did not capture, append-only, never touching
// the journal or the sales totals. Retail tenants only: the API
// gates on retail_counter + owner/supervisor, and
// /retail/manual-profits is on the retail nav allowlist.
export default async function RetailManualProfitsPage() {
  await requireAdminSession();
  return <ManualProfitsApp />;
}
