import { requireAdminSession } from "@/lib/guard";
import PrintersPageApp from "./PrintersPageApp";

export const dynamic = "force-dynamic";

// Printers (owner Dec 22, 2026): this PC's own printer
// settings. Owner, manager and counter logins open it with the
// "Printer settings (this PC)" tick (Users); the tick gate and
// the shop-default save gate are enforced in the page/API.
export default async function RetailPrintersPage() {
  await requireAdminSession();
  return <PrintersPageApp />;
}
