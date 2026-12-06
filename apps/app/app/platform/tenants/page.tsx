import { redirect } from "next/navigation";
import { readPlatformSession } from "@/lib/platform";
import AdminShell from "../AdminShell";
import TenantsApp from "../TenantsApp";

export const dynamic = "force-dynamic";

// Platform Tenants — the full tenant list (moved from the old
// single-page /platform; same list, same actions, shelled).
export default async function PlatformTenantsPage() {
  const admin = await readPlatformSession();
  if (!admin) redirect("/platform/login");
  return (
    <AdminShell adminName={admin.name} adminEmail={admin.email}>
      <TenantsApp />
    </AdminShell>
  );
}
