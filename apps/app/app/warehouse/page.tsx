import { requireRestaurantSuitePage } from "@/lib/guard";
import WarehouseApp from "./WarehouseApp";

export const dynamic = "force-dynamic";

// Warehouse (Train 36A) — the store room on one screen: stock,
// direct purchases, wastage, physical counts, suppliers and the
// period stock report, all over the existing inventory machinery.
// Page gate is the standard signed-in + PIN-verified session; the
// /api/warehouse routes enforce the role list (owner / supervisor /
// purchaser), the restaurant-suite business gate and the inventory
// feature.
export default async function WarehousePage() {
  await requireRestaurantSuitePage();
  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-6">
      <WarehouseApp />
    </main>
  );
}
