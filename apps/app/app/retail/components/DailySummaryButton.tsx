"use client";

// One-tap WhatsApp daily summary (T9 advanced, 3.5) — the button
// the Dashboard and Shift Close share. It reads
// /api/retail/daily-summary (the dashboard's own figures) and,
// on tap, opens WhatsApp with the summary ready for the OWNER's
// number; the tapper sends it himself (owner decision Nov 30 —
// one-click only, never automatic). When the owner user has no
// phone on record the API returns owner_whatsapp: null and this
// renders nothing at all.
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { buildDailySummaryMessage } from "@/lib/retail-whatsapp";
import { btnGhostCls } from "../../components/ui";
import { demoShopName } from "@/lib/demo-mode";

interface DailySummary {
  date: string;
  business_name: string | null;
  sales_paisa: number;
  profit_paisa: number | null;
  cash_paisa: number;
  bills: number;
  low_stock_count: number;
  expiring_count: number;
  khata_outstanding_paisa: number;
  owner_whatsapp: string | null;
}

export default function DailySummaryButton() {
  const [summary, setSummary] = useState<DailySummary | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<DailySummary>("/api/retail/daily-summary");
        if (live) setSummary(res);
      } catch {
        if (live) setSummary(null);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!summary?.owner_whatsapp) return null;

  const message = buildDailySummaryMessage({
    shopName: demoShopName(summary.business_name ?? "AsanTech Retail POS"),
    figures: {
      date: summary.date,
      salesPaisa: summary.sales_paisa,
      profitPaisa: summary.profit_paisa,
      cashPaisa: summary.cash_paisa,
      bills: summary.bills,
      lowStockCount: summary.low_stock_count,
      expiringCount: summary.expiring_count,
      khataOutstandingPaisa: summary.khata_outstanding_paisa,
    },
  });
  const href = `https://wa.me/${summary.owner_whatsapp}?text=${encodeURIComponent(message)}`;

  return (
    <a href={href} target="_blank" rel="noreferrer" className={btnGhostCls}>
      WhatsApp Daily Summary
    </a>
  );
}
