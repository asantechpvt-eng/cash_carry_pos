import { requireAdminSession } from "@/lib/guard";
import MarkdownApp from "./MarkdownApp";

export const dynamic = "force-dynamic";

// Retail Near-Expiry Markdown (167, Phase 1 stock truth) —
// batches marked down by hand or by the owner's rule. Retail
// tenants only: the API gates on retail_catalog, and
// /retail/stock/markdown is on the retail nav allowlist.
export default async function RetailMarkdownPage() {
  await requireAdminSession();
  return <MarkdownApp />;
}
