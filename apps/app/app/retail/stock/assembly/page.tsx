import { requireAdminSession } from "@/lib/guard";
import AssemblyApp from "./AssemblyApp";

export const dynamic = "force-dynamic";

// Retail Product Assembly (171, Candela C3) — assemble a finished
// product from its bill of materials and reverse it. Retail tenants
// only: the API gates on retail_catalog, and /retail/stock/assembly
// is on the retail nav allowlist.
export default async function RetailAssemblyPage() {
  await requireAdminSession();
  return <AssemblyApp />;
}
