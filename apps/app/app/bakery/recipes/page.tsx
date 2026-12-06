import { requireAdminSession } from "@/lib/guard";
import RecipesApp from "./RecipesApp";

export const dynamic = "force-dynamic";

// Bakery recipes (148, Phase B/D4) — the karkhana BOM. Signed in
// AND PIN-verified like every back-office screen; who may actually
// read/write is enforced by the APIs themselves (owner / supervisor
// / karigar, behind the bakery_karkhana feature key — a
// department_store or retail tenant gets a 403 from the API and
// never sees the sidebar entry).
export default async function BakeryRecipesPage() {
  await requireAdminSession();
  return <RecipesApp />;
}
