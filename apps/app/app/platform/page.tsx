import { redirect } from "next/navigation";
import { readPlatformSession } from "@/lib/platform";
import AdminShell from "./AdminShell";
import OverviewApp from "./OverviewApp";

export const dynamic = "force-dynamic";

// Platform Overview — the sidebar dashboard's home. Demands a
// PLATFORM session: a tenant session (even an owner's) is not one,
// and is sent to the platform login, exactly as a platform session
// gets nothing from tenant pages.
export default async function PlatformPage() {
  const admin = await readPlatformSession();
  if (!admin) redirect("/platform/login");
  return (
    <AdminShell adminName={admin.name} adminEmail={admin.email}>
      <OverviewApp />
    </AdminShell>
  );
}
