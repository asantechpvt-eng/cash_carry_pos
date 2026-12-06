import { redirect } from "next/navigation";
import { readPlatformSession } from "@/lib/platform";
import AdminShell from "../AdminShell";
import OnboardApp from "../OnboardApp";

export const dynamic = "force-dynamic";

// Platform Onboard — the restaurant provisioning form (moved from
// the old single-page /platform; same form, same behaviour).
export default async function PlatformOnboardPage() {
  const admin = await readPlatformSession();
  if (!admin) redirect("/platform/login");
  return (
    <AdminShell adminName={admin.name} adminEmail={admin.email}>
      <OnboardApp />
    </AdminShell>
  );
}
