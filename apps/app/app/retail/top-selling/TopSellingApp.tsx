"use client";

// Retail Top Selling Products (Xona full-parity, Nov 2026) —
// /retail/top-selling. The ranking lives in the shared
// TopSellingSection (the same component /retail/reports renders):
// this page is the dedicated tab Xona has, not a second ranking.
// Ranked by revenue over the window's completed sales; the By
// units toggle re-sorts the same rows. Profit is an estimate —
// revenue minus lines valued at current product cost.
//
// (T9 3.7) A second tab, Slow / Dead Stock, shows the other end
// of the shelf from the same stock-health report Reports uses —
// dead stock first, then the slowest sellers — with Markdown
// links for clearance pricing.
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { PageHeader, btnCls, btnGhostCls } from "../../components/ui";
import { ReportPrintShell, SlowStockSection, TopSellingSection } from "../components/ReportSections";

export default function TopSellingApp() {
  // Sidebar Find deep link (owner order, 7 Dec 2026) —
  // ?tab=slow opens the Slow / Dead Stock tab straight from
  // search; anything else opens Top Selling, as before.
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<"top" | "slow">(
    searchParams.get("tab") === "slow" ? "slow" : "top",
  );
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Top Selling Products"
        subtitle="What sells most — by revenue or by units sold. The same ranking Reports shows, on its own tab. The Slow / Dead Stock tab shows the other end: stock that is not moving."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Top selling views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "top"}
            onClick={() => setTab("top")}
            className={tab === "top" ? btnCls : btnGhostCls}
          >
            Top Selling
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "slow"}
            onClick={() => setTab("slow")}
            className={tab === "slow" ? btnCls : btnGhostCls}
          >
            Slow / Dead Stock
          </button>
        </div>
        <ReportPrintShell title={tab === "top" ? "Top selling products" : "Slow / Dead Stock"}>
          {tab === "top" ? <TopSellingSection /> : <SlowStockSection />}
        </ReportPrintShell>
      </div>
    </div>
  );
}
