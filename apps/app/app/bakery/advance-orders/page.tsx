import { requireAdminSession } from "@/lib/guard";
import AdvanceOrdersApp from "./AdvanceOrdersApp";

export const dynamic = "force-dynamic";

// Bakery advance / cake orders (150, Phase B/D5). Signed in AND
// PIN-verified like every back-office screen; who may actually
// read/write is enforced by the APIs themselves (owner / supervisor
// / cashier, behind the bakery_advance_orders feature key — a
// department_store or retail tenant gets a 403 from the API and
// never sees the sidebar entry).
export default async function BakeryAdvanceOrdersPage() {
  await requireAdminSession();
  return <AdvanceOrdersApp />;
}
