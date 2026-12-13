import { requireAdminSession } from "@/lib/guard";
import HOfficeApp from "./HOfficeApp";

export const dynamic = "force-dynamic";

// Head Office ledger (owner Dec 10, 2026): head-office money in its
// own tab beside the Customer/Supplier Ledger. Owner/supervisor
// only, matching its API.
export default async function RetailHOfficePage() {
  await requireAdminSession();
  return <HOfficeApp />;
}
