// Retail Purchases page — pure monthly grouping + totals (Xona
// full-parity, Nov 2026). No DB, no server imports, so
// lib/retail-purchases.test.ts can cover it directly.
//
// The page is the list/report view Xona's Purchases tab is: GRNs
// with a monthly Jan–Dec chart + totals. The rows come from the
// SAME endpoint the Reports section uses — GET
// /api/retail/reports/purchases (lib/retail-purchases-store.ts
// fetchPurchases) — so the page and Reports can never disagree.
// The monthly chart groups THOSE rows client-side (one fetch, one
// definition); no second purchases query exists.
//
// A GRN is a purchase once POSTED (180, Candela final Goods Receipts
// Posting); drafts and merely received notes are listed with their
// status and only posted notes add stock. The headline total is
// therefore the POSTED-only cost; the all-notes cost is shown
// beside it, labelled as such, so a draft never inflates the
// purchases figure.

import type {
  PurchaseReportGrn,
  PurchaseReportReturn,
} from "./retail-purchases-store.ts";

export interface PurchaseMonthBucket {
  /** "2026-01" */
  month: string;
  /** "Jan" */
  label: string;
  notes: number;
  posted_notes: number;
  /** Cost of POSTED notes only. */
  posted_cost_paisa: number;
  /** (228) Sent purchase-return claims in the month. */
  returns_claim_paisa: number;
  /** (228) Posted cost minus returns — the net purchases figure. */
  net_posted_cost_paisa: number;
  /** Cost of all notes in the month, drafts included. */
  all_cost_paisa: number;
}

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Group GRN rows into the twelve months of `year`. Months with no
 * notes still appear (zero bars), so the Jan–Dec chart is always
 * complete. Rows outside the year are ignored.
 */
export function groupPurchasesByMonth(
  grns: readonly PurchaseReportGrn[],
  year: number,
  returns: readonly PurchaseReportReturn[] = [],
): PurchaseMonthBucket[] {
  const buckets: PurchaseMonthBucket[] = MONTH_LABELS.map((label, i) => ({
    month: `${year}-${String(i + 1).padStart(2, "0")}`,
    label,
    notes: 0,
    posted_notes: 0,
    posted_cost_paisa: 0,
    returns_claim_paisa: 0,
    net_posted_cost_paisa: 0,
    all_cost_paisa: 0,
  }));
  for (const g of grns) {
    const month = (g.created_at ?? "").slice(0, 7);
    if (!month.startsWith(`${year}-`)) continue;
    const idx = Number(month.slice(5, 7)) - 1;
    if (idx < 0 || idx > 11) continue;
    const b = buckets[idx];
    b.notes += 1;
    b.all_cost_paisa += g.total_cost_paisa;
    if (g.status === "posted") {
      b.posted_notes += 1;
      b.posted_cost_paisa += g.total_cost_paisa;
    }
  }
  for (const r of returns) {
    const month = (r.sent_at ?? "").slice(0, 7);
    if (!month.startsWith(`${year}-`)) continue;
    const idx = Number(month.slice(5, 7)) - 1;
    if (idx < 0 || idx > 11) continue;
    buckets[idx].returns_claim_paisa += r.total_claim_paisa;
  }
  for (const b of buckets) {
    b.net_posted_cost_paisa = b.posted_cost_paisa - b.returns_claim_paisa;
  }
  return buckets;
}

export interface PurchasePageTotals {
  notes: number;
  posted_notes: number;
  draft_notes: number;
  /** Cost of posted notes only — the purchases figure. */
  posted_cost_paisa: number;
  /** (228) Sent purchase returns in scope. */
  returns_count: number;
  returns_claim_paisa: number;
  /** (228) Posted minus returns — net purchases. */
  net_posted_cost_paisa: number;
  /** Cost of all notes, drafts included. */
  all_cost_paisa: number;
}

/** Totals for a set of GRN rows (the KPI cards on the page). */
export function summarizePurchaseRows(
  grns: readonly PurchaseReportGrn[],
  returns: readonly PurchaseReportReturn[] = [],
): PurchasePageTotals {
  let posted = 0;
  let postedCost = 0;
  let allCost = 0;
  for (const g of grns) {
    allCost += g.total_cost_paisa;
    if (g.status === "posted") {
      posted += 1;
      postedCost += g.total_cost_paisa;
    }
  }
  const returnsClaim = returns.reduce((sum, r) => sum + r.total_claim_paisa, 0);
  return {
    notes: grns.length,
    posted_notes: posted,
    draft_notes: grns.length - posted,
    posted_cost_paisa: postedCost,
    returns_count: returns.length,
    returns_claim_paisa: returnsClaim,
    net_posted_cost_paisa: postedCost - returnsClaim,
    all_cost_paisa: allCost,
  };
}
