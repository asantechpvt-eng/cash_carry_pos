import { requireAdminSession } from "@/lib/guard";
import AdminNav from "../../components/AdminNav";
import StockReasonsManager from "./StockReasonsManager";

export const dynamic = "force-dynamic";

// Stock Reasons (Train 40, G10): the tenant's quick-pick reasons for
// wastage and stock adjustments. The list itself is gated by the
// inventory feature at the API — this page is linked from Settings
// only for tenants with the inventory module (StockReasonsCard).
export default async function StockReasonsSettingsPage() {
  await requireAdminSession();
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <StockReasonsManager />
    </main>
  );
}
