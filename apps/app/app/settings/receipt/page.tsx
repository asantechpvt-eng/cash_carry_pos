import { requireRestaurantSuitePage } from "@/lib/guard";
import AdminNav from "../../components/AdminNav";
import ReceiptManager from "./ReceiptManager";

export const dynamic = "force-dynamic";

export default async function ReceiptPage() {
  // Restaurant-suite surface: a retail-family tenant is sent
  // back to the Settings home (its settings live at /retail/settings).
  await requireRestaurantSuitePage();
  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 p-6">
      <AdminNav section="settings" />
      <ReceiptManager />
    </main>
  );
}
