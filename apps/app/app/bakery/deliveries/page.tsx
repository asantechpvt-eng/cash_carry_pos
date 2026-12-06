import { requireAdminSession } from "@/lib/guard";
import DeliveriesApp from "./DeliveriesApp";

export const dynamic = "force-dynamic";

// Delivery sheet + rider assignment (164, Bakery P1).
// Signed in AND PIN-verified like every back-office screen; who
// may actually read/write is enforced by the APIs themselves
// (bakery tenant, behind the bakery_advance_orders feature key).
export default async function BakeryDeliveriesPage() {
  await requireAdminSession();
  return <DeliveriesApp />;
}
