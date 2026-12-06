import { requireAdminSession } from "@/lib/guard";
import RawMaterialsApp from "./RawMaterialsApp";

export const dynamic = "force-dynamic";

// Raw materials (Phase B/D4.5) — karkhana-scoped view of the raw
// materials (products with is_sellable = false). Signed in AND
// PIN-verified like every back-office screen; who may actually read
// is enforced by the API itself (owner / supervisor / karigar,
// behind the bakery_karkhana feature key).
export default async function BakeryRawMaterialsPage() {
  await requireAdminSession();
  return <RawMaterialsApp />;
}
