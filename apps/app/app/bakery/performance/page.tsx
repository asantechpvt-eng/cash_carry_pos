import { requireAdminSession } from "@/lib/guard";
import PerformanceApp from "./PerformanceApp";

export const dynamic = "force-dynamic";

// Karigar performance (166, Phase 3 People/Shop) — per-karigar
// output from the karkhana. Signed in AND PIN-verified like every
// back-office screen; who may actually read is enforced by the API
// (bakery tenants, behind the bakery_karkhana module switch; full
// access for now, no role gate — roles come later, separately).
export default async function BakeryPerformancePage() {
  await requireAdminSession();
  return <PerformanceApp />;
}
