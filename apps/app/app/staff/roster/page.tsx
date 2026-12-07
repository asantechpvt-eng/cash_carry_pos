import { requireBakeryOrDepartmentPage } from "@/lib/guard";
import RosterApp from "./RosterApp";

export const dynamic = "force-dynamic";

// Shift roster (166, Phase 3 People/Shop) — who works which
// station, when. Signed in AND PIN-verified like every back-office
// screen; who may actually read/write is enforced by the API
// (bakery / department-store tenants; full access for now, no role
// gate — roles come later, separately).
export default async function StaffRosterPage() {
  await requireBakeryOrDepartmentPage();
  return <RosterApp />;
}
