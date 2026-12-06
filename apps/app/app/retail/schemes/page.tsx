import { requireAdminSession } from "@/lib/guard";
import SchemesApp from "./SchemesApp";

export const dynamic = "force-dynamic";

// Retail Schemes & Promotions (061, Wave 2 b4) — tenant schemes
// applied at the counter. Retail tenants only: the API gates on
// retail_catalog + the 035 business-type gate, and /retail/schemes
// is on the retail nav allowlist.
export default async function RetailSchemesPage() {
  await requireAdminSession();
  return <SchemesApp />;
}
