import { requireAdminSession } from "@/lib/guard";
import KarkhanaApp from "./KarkhanaApp";

export const dynamic = "force-dynamic";

// Karkhana dashboard (Phase B/D4.5) — the Karkhana section landing.
// Signed in AND PIN-verified like every back-office screen; who may
// actually read is enforced by the APIs themselves (owner /
// supervisor / karigar, behind the bakery_karkhana feature key — a
// department_store or retail tenant gets a 403 from the API and
// never sees the sidebar entry).
export default async function BakeryKarkhanaPage() {
  await requireAdminSession();
  return <KarkhanaApp />;
}
