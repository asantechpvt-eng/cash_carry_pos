import { requireAdminSession } from "@/lib/guard";
import PostingApp from "./PostingApp";

export const dynamic = "force-dynamic";

// Retail Goods Receipts Posting (180, Candela final) — the second
// step of the GRN flow: received-but-unposted GRNs are posted here.
// Retail tenants only: the API gates on retail_catalog, and
// /retail/stock/posting is on the retail nav allowlist (bakery /
// department_store inherit it through the same allowlist).
export default async function RetailGrnPostingPage() {
  await requireAdminSession();
  return <PostingApp />;
}
