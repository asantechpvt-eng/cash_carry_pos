import { requireAdminSession } from "@/lib/guard";
import RolesApp from "./RolesApp";

export const dynamic = "force-dynamic";

// Roles & Access (Phase 4, migration 168) — the role × module
// matrix. Owner only at the API; the sidebar entry renders for
// owners only. The owner can never be restricted.
export default async function RetailRolesPage() {
  await requireAdminSession();
  return <RolesApp />;
}
