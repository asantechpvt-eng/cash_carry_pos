import { Suspense } from "react";
import { requireAdminSession } from "@/lib/guard";
import StockApp from "../stock/StockApp";

export const dynamic = "force-dynamic";

// Purchase Return (owner Dec 10, 2026: "Yrr wo apny chupa k
// rkha h" — it lived only as a tab inside Stock). Its own
// sidebar entry beside Goods Received Note, opening the same
// Stock screen on the Purchase Returns tab — one screen, no
// second copy. The Stock tab keeps working too.
export default async function RetailPurchaseReturnsPage() {
  await requireAdminSession();
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading purchase returns…</p>}>
      <StockApp initialTab="returns" />
    </Suspense>
  );
}
