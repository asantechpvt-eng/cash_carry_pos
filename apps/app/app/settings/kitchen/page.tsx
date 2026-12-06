import { requireRestaurantSuitePage } from "@/lib/guard";
import AdminNav from "../../components/AdminNav";
import KitchenManager from "./KitchenManager";

export const dynamic = "force-dynamic";

// Kitchen stations & routing (Phase 3, M5 setup). Every category can be
// routed to a station per branch; anything unrouted falls back to the
// branch's default station — a ticket can never be lost.
export default async function KitchenSettingsPage() {
  // Restaurant-suite surface: a retail-family tenant is sent
  // back to the Settings home (its settings live at /retail/settings).
  await requireRestaurantSuitePage();
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <KitchenManager />
    </main>
  );
}
