"use client";

// Retail Purchases (Xona full-parity, Nov 2026) — /retail/purchases.
// The list view Xona's Purchases tab is: the GRN notes list first,
// with the totals below it. (Dec 2, screens-audit extended scope:
// the "Purchases by month" chart was removed from this list page —
// owner rule, charts only on Home; the Best month figure keeps the
// monthly read. The page also joined the retail-fit pattern:
// fixed-height root, internal scroll only, no page scroll.)
//
// Date filter (owner Dec 17, 2026): ONE filter drives the list AND
// the KPI cards — Today / Yesterday / Last 7 days / This month /
// This year / From-To, in the list's own filter bar. The page opens
// on This year, exactly the old year view (the old Year box is
// gone; picking another chip moves list, cards and download
// together, so the figures can never disagree). The supplier pick
// moves the cards too; Status and Search narrow the list only
// (the Notes card already splits posted vs drafts). One definition
// everywhere: cards and table both read
// GET /api/retail/reports/purchases with the same range, supplier
// and branch — the table is the shared PurchasesSection over the
// same endpoint — so the page and Reports can never disagree.
// A GRN is a purchase once POSTED (180): the headline total is the
// posted-only cost, and drafts / received-but-unposted notes are
// listed with their status (a draft can be received from its row;
// a received note is posted from Goods Receipts Posting). GRN
// entry itself is NOT rebuilt here: new purchases go through the
// Purchase Counter or the one-screen Add Purchase popup, linked above.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import { formatPaisa } from "@/lib/money";
import { dateRangeLabel } from "@/lib/retail-date-filter";
import {
  groupPurchasesByMonth,
  summarizePurchaseRows,
} from "@/lib/retail-purchases";
import type {
  PurchaseReportGrn,
  PurchaseReportReturn,
} from "@/lib/retail-purchases-store";
import {
  EmptyNote,
  ErrorBox,
  PageHeader,
  StatCard,
  btnCls,
  btnGhostCls,
} from "../../components/ui";
import {
  PurchasesSection,
  ReportPrintShell,
  thisYearRange,
} from "../components/ReportSections";
import { shiftToday } from "../components/PremiumFilterBar";

export default function PurchasesApp() {
  // Opens on This year — the old year view, now one chip of the
  // shared date filter instead of a separate Year box.
  const [range, setRange] = useState(thisYearRange);
  const [supplier, setSupplier] = useState<string>("all");
  const [grns, setGrns] = useState<PurchaseReportGrn[] | null>(null);
  const [returns, setReturns] = useState<PurchaseReportReturn[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Branch (Dec 8, 2026 — Branch Switcher): the header switcher
  // owns the selection; this screen follows it. "" = server decides
  // until resolved.
  const [branch, setBranch] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "";
  });
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranch(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ from: range.from, to: range.to });
      // "all" is sent as no branch: the server then decides
      // (owner = every branch, branch staff = their own) and a
      // branch-bound login is never refused for asking "all".
      if (branch !== "" && branch !== "all") params.set("branch", branch);
      if (supplier !== "all") params.set("supplier_id", supplier);
      const res = await apiGet<{
        grns: PurchaseReportGrn[];
        purchase_returns?: PurchaseReportReturn[];
      }>(`/api/retail/reports/purchases?${params.toString()}`);
      setGrns(res.grns);
      setReturns(res.purchase_returns ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [range, supplier, branch]);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch purchases for the picked range.
  useRetailRefresh(() => load());

  const totals = grns === null ? null : summarizePurchaseRows(grns, returns);
  // Best month inside the picked range: the same monthly grouping
  // the year view used, over every year the range touches (a
  // custom range can cross a year end — months never merge).
  const bestMonth = useMemo(() => {
    if (grns === null) return null;
    const years = new Set<number>();
    for (const g of grns) years.add(Number(g.created_at.slice(0, 4)));
    for (const r of returns) years.add(Number(r.sent_at.slice(0, 4)));
    const buckets = [...years]
      .filter((y) => Number.isFinite(y) && y > 0)
      .sort()
      .flatMap((y) => groupPurchasesByMonth(grns, y, returns));
    if (buckets.length === 0) return null;
    const best = buckets.reduce((b, m) =>
      m.net_posted_cost_paisa > b.net_posted_cost_paisa ? m : b,
    );
    return {
      label:
        years.size > 1 ? `${best.label} ${best.month.slice(0, 4)}` : best.label,
      net_posted_cost_paisa: best.net_posted_cost_paisa,
    };
  }, [grns, returns]);

  const year = thisYearRange();
  const periodLabel =
    range.from === year.from && range.to === year.to
      ? `This year · ${year.from.slice(0, 4)}`
      : dateRangeLabel(range, shiftToday());

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Goods Received Note"
        subtitle="Goods received notes — what the shop bought, and what it cost. A GRN counts as a purchase once it is posted."
        back="sidebar"
        tone="light"
        actions={
          <>
            <Link href="/retail/purchase-orders" className={btnGhostCls}>
              Purchase Orders
            </Link>
            <Link href="/retail/purchase-suggestions" className={btnGhostCls}>
              What to buy
            </Link>
            <Link href="/retail/stock/purchase-counter" className={btnCls}>
              + New purchase
            </Link>
            <Link href="/retail/stock/receive" className={btnGhostCls}>
              Add Purchase
            </Link>
            <Link href="/retail/stock/rate-compare" className={btnGhostCls}>
              Compare rates
            </Link>
          </>
        }
      />

      <div className="retail-scroll">
        <ReportPrintShell title="Purchases report">
        {/* The notes list is this page's purpose — it comes first,
            visible without scrolling (Dec 2 restructure). Its
            filter bar owns the date range + supplier for the whole
            page, cards included. */}
        <PurchasesSection
          range={range}
          onRangeChange={setRange}
          supplier={supplier}
          onSupplierChange={setSupplier}
          branch={branch}
        />

        <div className="space-y-4">
          <span className="text-xs text-muted">
            The figures below are for {periodLabel}
            {supplier !== "all" ? ", for the picked supplier" : ""}. Drafts
            and unposted receipts never inflate the posted total. Status and
            Search narrow the list above only.
          </span>
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          {grns === null && !error && <p className="text-sm text-muted">Loading purchases…</p>}
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label={`Net purchases — ${periodLabel}`} value={formatPaisa(totals?.net_posted_cost_paisa ?? 0)} sub={`Posted ${formatPaisa(totals?.posted_cost_paisa ?? 0)} − purchase returns ${formatPaisa(totals?.returns_claim_paisa ?? 0)} (${totals?.returns_count ?? 0})`} icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Notes" value={String(totals?.notes ?? 0)} sub={`${totals?.posted_notes ?? 0} posted · ${totals?.draft_notes ?? 0} drafts`} icon={<span aria-hidden>▤</span>} />
            <StatCard label="All notes cost" value={formatPaisa(totals?.all_cost_paisa ?? 0)} sub="Received + drafts in this range" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Best month" value={bestMonth === null ? "—" : bestMonth.label} sub={bestMonth === null ? "" : formatPaisa(bestMonth.net_posted_cost_paisa)} icon={<span aria-hidden>◈</span>} />
          </div>
          {grns !== null && (totals?.notes ?? 0) === 0 && (
            <EmptyNote>No goods received notes in this range yet.</EmptyNote>
          )}
        </div>
        </ReportPrintShell>
      </div>
    </div>
  );
}
