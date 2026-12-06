import { requireAdminSession } from "@/lib/guard";
import ProductionApp from "./ProductionApp";

export const dynamic = "force-dynamic";

// Bakery production (149, Phase B/D4) — karkhana orders. Signed in
// AND PIN-verified like every back-office screen; who may actually
// read/write is enforced by the APIs themselves (owner / supervisor
// / karigar on their own orders, behind the bakery_karkhana
// feature key — a department_store or retail tenant gets a 403
// from the API and never sees the sidebar entry).
export default async function BakeryProductionPage() {
  await requireAdminSession();
  return <ProductionApp />;
}
