import { requireAdminSession } from "@/lib/guard";
import DemandsApp from "./DemandsApp";

export const dynamic = "force-dynamic";

// Bakery demands (169) — karigar demands per department: pending →
// approved → issued, or pending → rejected. Signed in AND
// PIN-verified like every back-office screen; the APIs enforce who
// may raise / decide / issue (a karigar sees only their own
// department's demands).
export default async function BakeryDemandsPage() {
  await requireAdminSession();
  return <DemandsApp />;
}
