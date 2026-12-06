import { requireAdminSession } from "@/lib/guard";
import LeftoversApp from "./LeftoversApp";

export const dynamic = "force-dynamic";

// Evening leftover / spoilage write-off (164, Bakery P1).
// Signed in AND PIN-verified like every back-office screen; who
// may actually read/write is enforced by the APIs themselves
// (bakery tenant, behind the bakery_karkhana feature key).
export default async function BakeryLeftoversPage() {
  await requireAdminSession();
  return <LeftoversApp />;
}
