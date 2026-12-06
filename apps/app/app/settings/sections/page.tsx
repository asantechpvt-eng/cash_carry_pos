import { requireAdminSession } from "@/lib/guard";
import AdminNav from "../../components/AdminNav";
import SectionsManager from "./SectionsManager";

export const dynamic = "force-dynamic";

// Inventory Sections & Vendors (069, desi pack): the kitchen's
// sections and the vendors stock is bought from. The module itself
// is gated by the desi_section_inventory feature at the API — this
// page is linked from Settings only for desi tenants (SectionsCard).
export default async function SectionsSettingsPage() {
  await requireAdminSession();
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <SectionsManager />
    </main>
  );
}
