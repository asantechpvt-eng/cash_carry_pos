import { requireAdminSession, sessionBusinessType } from "@/lib/guard";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import AdminNav from "../../components/AdminNav";
import BranchesManager from "./BranchesManager";

export const dynamic = "force-dynamic";

export default async function BranchesPage() {
  const session = await requireAdminSession();
  // Floors & tables are dining concepts — a retail-family tenant
  // manages branch details and hours only.
  const retailFamily = isRetailFamilyBusinessType(
    await sessionBusinessType(session),
  );
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <BranchesManager showFloorsTables={!retailFamily} />
    </main>
  );
}
