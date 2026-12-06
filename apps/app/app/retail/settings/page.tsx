import { requireAdminSession } from "@/lib/guard";
import RetailSettingsApp from "./RetailSettingsApp";

export const dynamic = "force-dynamic";

// System Configuration (Retail POS C3) — the Tax & FBR readiness card
// plus receipt customisation (092, Xona parity Phase 6).
// Owner only: the API enforces the same role (plus the
// retail_catalog feature switch behind the 035 business-type gate),
// and the sidebar entry renders for owners of retail tenants only.
export default async function RetailSettingsPage() {
  await requireAdminSession();
  return <RetailSettingsApp />;
}
