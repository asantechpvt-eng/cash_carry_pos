import { redirect } from "next/navigation";
import { requireAdminSession } from "@/lib/guard";
import { tenantFeatureEnabled } from "@/lib/features";
import InventoryApp from "./InventoryApp";

export const dynamic = "force-dynamic";

// Inventory (Phase 7, M10) — ingredients, recipes with visible coverage,
// the stock ledger, physical counts with variance, and food cost.
// Sales deduct stock automatically at payment; this screen is where the
// owner sees (and proves) it.
//
// Route gate (audit fix, Oct 2026 — H-2): the page itself honours the
// tenant's effective "inventory" feature. That feature is forced OFF
// for a retail tenant by the business-type gate (restaurant inventory
// is not a retail surface — retail stock lives in the retail suite),
// so a retail session hitting /inventory directly is sent Home
// instead of rendering the restaurant module around empty data. A
// restaurant/desi tenant that switched the module off gets the same
// treatment; everyone else is unchanged.
export default async function InventoryPage() {
  const session = await requireAdminSession();
  if (!(await tenantFeatureEnabled(session.tenantId, "inventory"))) {
    redirect("/");
  }
  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-4 py-6 sm:px-6">
      <InventoryApp />
    </main>
  );
}
