import { requireDepartmentStorePage } from "@/lib/guard";
import BranchesApp from "./BranchesApp";

export const dynamic = "force-dynamic";

// Branches (147, Phase B/D1) — list + create + rename +
// deactivate for a multi-branch chain. Signed in AND PIN-verified
// like every back-office screen; who may actually read/write is
// enforced by the APIs themselves (owner / supervisor, plus the
// "multi_branch" feature key behind the business-type gate — a
// single-branch tenant gets a 403 from the API and never sees the
// sidebar entry).
export default async function RetailBranchesPage() {
  await requireDepartmentStorePage();
  return <BranchesApp />;
}
