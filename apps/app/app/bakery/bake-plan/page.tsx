import { requireAdminSession } from "@/lib/guard";
import BakePlanApp from "./BakePlanApp";

export const dynamic = "force-dynamic";

// Bakery bake plan (164, Bakery P1) — "kal kitna banana hai".
// Signed in AND PIN-verified like every back-office screen; who
// may actually read/write is enforced by the APIs themselves
// (bakery tenant, behind the bakery_karkhana feature key).
export default async function BakeryBakePlanPage() {
  await requireAdminSession();
  return <BakePlanApp />;
}
