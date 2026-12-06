import { requireAdminSession } from "@/lib/guard";
import DisplayApp from "./DisplayApp";

export const dynamic = "force-dynamic";

// Customer display (Wave 2 g7) — full-screen bill view for a second
// monitor on the same till device, fed by the counter through a
// same-device BroadcastChannel. Retail tenants only (the channel is
// only fed by the retail counter; the path is on the retail nav
// allowlist).
export default async function RetailCustomerDisplayPage() {
  await requireAdminSession();
  return <DisplayApp />;
}
