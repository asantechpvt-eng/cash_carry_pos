import { requireAdminSession } from "@/lib/guard";
import AdminNav from "../../components/AdminNav";
import DisplayManager from "./DisplayManager";
import BrandColourManager from "./BrandColourManager";
import StickyPanelManager from "./StickyPanelManager";

export const dynamic = "force-dynamic";

// Display Customize: which blocks of the Home operations dashboard
// this tenant shows (tenant_settings.home_widgets, schema 029). The
// write itself is owner + PIN gated at the API (PUT /api/settings/general),
// exactly like every other general-settings save.
export default async function DisplaySettingsPage() {
  await requireAdminSession();
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <DisplayManager />
      {/* Desi till brand colour (045) — renders only for
          desi_restaurant tenants; every other tenant sees nothing. */}
      <BrandColourManager />
      {/* Desi till sticky order panel switch (082) — same
          desi_restaurant-only rendering rule. */}
      <StickyPanelManager />
    </main>
  );
}
