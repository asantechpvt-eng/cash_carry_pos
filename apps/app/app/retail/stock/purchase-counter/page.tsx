import { requireAdminSession } from "@/lib/guard";
import PurchaseCounterApp from "./PurchaseCounterApp";

export const dynamic = "force-dynamic";

// Retail Purchase Counter (088, Xona parity Phase 2) — the Sale
// Counter mirrored for stock-in. Same gate as the Sale Counter:
// signed in AND PIN-verified. The GRN APIs this screen calls carry
// their own feature + business-type gates.
export default async function RetailPurchaseCounterPage() {
  await requireAdminSession();
  return <PurchaseCounterApp />;
}
