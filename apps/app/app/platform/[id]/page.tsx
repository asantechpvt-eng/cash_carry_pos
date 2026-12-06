import { redirect } from "next/navigation";
import { readPlatformSession } from "@/lib/platform";

export const dynamic = "force-dynamic";

// Legacy URL: tenant detail used to live at /platform/<id>. It now
// lives at /platform/tenants/<id> inside the sidebar dashboard —
// keep every old link/bookmark working with a redirect (after the
// same platform-session guard as before).
export default async function LegacyPlatformTenantPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const admin = await readPlatformSession();
  if (!admin) redirect("/platform/login");
  const { id } = await params;
  redirect(`/platform/tenants/${id}`);
}
