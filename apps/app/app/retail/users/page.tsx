import { redirect } from "next/navigation";
import { requireAdminSession } from "@/lib/guard";
import { sessionRole } from "@/lib/api";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import UsersApp from "./UsersApp";

export const dynamic = "force-dynamic";

// Users (owner order, Dec 3 2026) — the owner adds users with roles
// himself, from the retail POS. Owner + manager at the API (the
// retail staff matrix, Dec 5, 2026: the manager does everything
// except touch the owner account or create/promote an owner).
// Page-level guard (audit fix, Dec 6, 2026): a cashier opening
// /retail/users by direct URL used to meet the full Add-user form
// shell (the API refused everything, but the form rendered). The
// page now sends any role outside the API's own gate
// (ATTENDANCE_MANAGER_ROLES — owner + supervisor) back to the
// counter, like every other restricted screen.
export default async function RetailUsersPage() {
  const session = await requireAdminSession();
  const role = await sessionRole(session);
  if (
    !role ||
    !(ATTENDANCE_MANAGER_ROLES as readonly string[]).includes(role)
  ) {
    redirect("/retail/counter");
  }
  return <UsersApp />;
}
