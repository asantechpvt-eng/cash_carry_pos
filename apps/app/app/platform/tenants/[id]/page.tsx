import { redirect } from "next/navigation";
import { readPlatformSession } from "@/lib/platform";
import TenantDetailApp from "./TenantDetailApp";

export const dynamic = "force-dynamic";

// Platform tenant detail — Performance, Subscription & scale,
// Subscription, Features, Staff and the platform audit trail.
// TenantDetailApp renders the AdminShell itself (it needs the
// tenant name in its own header flow) with the admin identity
// passed through from this guard.
export default async function PlatformTenantPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const admin = await readPlatformSession();
  if (!admin) redirect("/platform/login");
  const { id } = await params;
  return <TenantDetailApp tenantId={id} adminName={admin.name} adminEmail={admin.email} />;
}
