import { requireAdminSession } from "@/lib/guard";
import CakesApp from "./CakesApp";

export const dynamic = "force-dynamic";

// Custom cakes (164, Bakery P1) — the Cake Matrix + pickup slots.
// Signed in AND PIN-verified like every back-office screen; who
// may actually read/write is enforced by the APIs themselves
// (bakery tenant, behind the bakery_advance_orders feature key).
export default async function BakeryCakesPage() {
  await requireAdminSession();
  return <CakesApp />;
}
