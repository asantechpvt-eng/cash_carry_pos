"use client";

// Retail Purchases (Xona full-parity, Nov 2026) — /retail/purchases.
// The list view Xona's Purchases tab is: the GRN notes list first,
// with the year's totals below it. (Dec 2, screens-audit extended
// scope: the "Purchases by month" chart was removed from this list
// page — owner rule, charts only on Home; the Best month figure
// keeps the monthly read. The page also joined the retail-fit
// pattern: fixed-height root, internal scroll only, no page
// scroll.) One definition everywhere: the KPI cards and the table
// all read GET /api/retail/reports/purchases — the cards group the
// year's rows client-side, the table is the shared PurchasesSection
// over the same endpoint — so the page and Reports can never
// disagree. A GRN is a purchase once POSTED (180): the headline
// total is the posted-only cost, and drafts / received-but-unposted
// notes are listed with their status (a draft can be received from
// its row; a received note is posted from Goods Receipts Posting).
// GRN entry itself is NOT rebuilt here: new purchases go through
// the Purchase Counter or the Receive wizard, linked above.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import { formatPaisa } from "@/lib/money";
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
  inputCls,
} from "../../components/ui";
import { PurchasesSection, ReportPrintShell } from "../components/ReportSections";

export default function PurchasesApp() {
  const [year, setYear] = useState(() => new Date().getFullYear());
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

  const load = useCallback(async (y: number) => {
    try {
      const query =
        branch !== "" && branch !== "all"
          ? `&branch=${encodeURIComponent(branch)}`
          : "";
      const res = await apiGet<{
        grns: PurchaseReportGrn[];
        purchase_returns?: PurchaseReportReturn[];
      }>(
        `/api/retail/reports/purchases?from=${y}-01-01&to=${y}-12-31${query}`,
      );
      setGrns(res.grns);
      setReturns(res.purchase_returns ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [branch]);

  useEffect(() => {
    void load(year);
  }, [year, load]);

  // Header refresh button: re-fetch purchases for the current year.
  useRetailRefresh(() => load(year));

  const months = grns === null ? null : groupPurchasesByMonth(grns, year, returns);
  const totals = grns === null ? null : summarizePurchaseRows(grns, returns);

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
              Receive wizard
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
            visible without scrolling (Dec 2 restructure). */}
        <PurchasesSection />

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm text-muted">
              Year
              <input
                type="number"
                className={inputCls}
                value={year}
                min={2000}
                max={2100}
                onChange={(e) => setYear(Number(e.target.value))}
              />
            </label>
            <span className="text-xs text-muted">
              The figures below are for this year. Drafts and unposted receipts never inflate the posted total.
            </span>
          </div>
          <ErrorBox error={error} onDismiss={() => setError(null)} />
          {months === null && !error && <p className="text-sm text-muted">Loading purchases…</p>}
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label={`Net purchases ${year}`} value={formatPaisa(totals?.net_posted_cost_paisa ?? 0)} sub={`Posted ${formatPaisa(totals?.posted_cost_paisa ?? 0)} − purchase returns ${formatPaisa(totals?.returns_claim_paisa ?? 0)} (${totals?.returns_count ?? 0})`} icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Notes" value={String(totals?.notes ?? 0)} sub={`${totals?.posted_notes ?? 0} posted · ${totals?.draft_notes ?? 0} drafts`} icon={<span aria-hidden>▤</span>} />
            <StatCard label="All notes cost" value={formatPaisa(totals?.all_cost_paisa ?? 0)} sub="Received + drafts in the year" icon={<span aria-hidden>Rs</span>} />
            <StatCard label="Best month" value={months === null ? "—" : months.reduce((b, m) => (m.net_posted_cost_paisa > b.net_posted_cost_paisa ? m : b), months[0]).label} sub={months === null ? "" : formatPaisa(Math.max(...months.map((m) => m.net_posted_cost_paisa)))} icon={<span aria-hidden>◈</span>} />
          </div>
          {months !== null && (totals?.notes ?? 0) === 0 && (
            <EmptyNote>No goods received notes in {year} yet.</EmptyNote>
          )}
        </div>
        </ReportPrintShell>
      </div>
    </div>
  );
}
