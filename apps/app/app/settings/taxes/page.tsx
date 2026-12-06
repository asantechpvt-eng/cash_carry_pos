import { requireAdminSession } from "@/lib/guard";
import AdminNav from "../../components/AdminNav";
import TaxesManager from "./TaxesManager";

export const dynamic = "force-dynamic";

export default async function TaxesPage() {
  await requireAdminSession();
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <TaxesManager />
    </main>
  );
}
