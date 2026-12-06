import { requireAdminSession } from "@/lib/guard";
import BakerySettingsApp from "./BakerySettingsApp";
import KarkhanaSettingsApp from "./KarkhanaSettingsApp";

export const dynamic = "force-dynamic";

// Bakery settings — ONE page, two sections (overnight merge, Nov 2026):
//   (1) Bakery features (164, Bakery P1) — every P1 feature
//       switchable + tuned per tenant.
//   (2) Karkhana custom fields (163, Karkhana simplify) — the owner
//       adds / renames / removes extra fields on raw materials,
//       recipes and production orders.
// The two branches each created this page; the merge combines them.
// Signed in AND PIN-verified like every back-office screen; full
// access for now (owner decision, Nov 2026) — no role gate, roles
// are decided later.
export default async function BakerySettingsPage() {
  await requireAdminSession();
  return (
    <div className="space-y-8">
      <BakerySettingsApp />
      <KarkhanaSettingsApp />
    </div>
  );
}
