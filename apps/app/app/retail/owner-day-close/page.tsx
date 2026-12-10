import { requireAdminSession } from "@/lib/guard";
import OwnerDayCloseApp from "./OwnerDayCloseApp";

export const dynamic = "force-dynamic";

// Owner Shift Close (owner Dec 9, 2026 ~19:44) — the whole shop's day
// on one screen. Owner/supervisor only: the API enforces the roles
// (cashier 403) and the sidebar entry renders for those roles only.
export default async function OwnerDayClosePage() {
  await requireAdminSession();
  return <OwnerDayCloseApp />;
}
