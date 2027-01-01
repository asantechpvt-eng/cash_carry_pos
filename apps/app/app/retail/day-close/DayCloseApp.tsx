"use client";

// Retail Shift Close screen (Retail POS C2) — one day, every counter.
// REDESIGN (owner Dec 26, 2026): the old page was one long scroll
// and the owner could not tell what to do. Now TWO views:
//   "Close Shift" (default) — ONE screen, no long scroll: left =
//   Today's Summary (compact figures, ending in "Cash you should
//   have"), right = Session card + the numbered steps card
//   (1 count, 2 write counted cash, 3 deposit optional, 4 press
//   Shift Close). Everything needed to close is visible at once.
//   "Day Details" — the old long sections (Cash Drawer Note, cash
//   movements, Z report, per-branch / per-counter / per-cashier
//   tables, the day's sales with PIN Void) behind one tab, so the
//   close itself is never buried under them.
// No figure, formula or endpoint changed — layout only.

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
  writeRetailBranchSelection,
} from "@/lib/retail-branch-selection";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { discountPercent } from "@/lib/retail-day-close";
import { CashMovementsCard, ZReportButton } from "./CashTruthSections";
import { CashDrawerNote, DayCloseSteps, EasySummary, SessionCard, type EasyBlock } from "./EasyDayClose";

import DailySummaryButton from "../components/DailySummaryButton";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../components/ui";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { tillLabel } from "@/lib/retail-device-counter";

interface Bucket {
  bills: number;
  gross_sales_paisa: number;
  net_sales_paisa: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
  split_paisa: number;
  jazzcash_paisa: number;
  easypaisa_paisa: number;
  bank_transfer_paisa: number;
  cash_on_delivery_paisa: number;
  voids_count: number;
  voids_paisa: number;
  returns_count: number;
  returns_paisa: number;
}
interface CashierRow extends Bucket {
  user_id: string;
  name: string | null;
}
interface CounterRow extends Bucket {
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  cashiers: CashierRow[];
}
interface BranchRow extends Bucket {
  branch_id: string | null;
  branch_name: string | null;
  counters: CounterRow[];
}
interface SaleRow {
  id: string;
  created_at: string;
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  cashier_user_id: string;
  cashier_name: string | null;
  status: string;
  payment_method: string;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  item_count: number;
}
interface DemandIssuedRow {
  id: string;
  departmentName: string;
  issuedByName: string | null;
  issuedAt: string | null;
  lines: Array<{
    rawMaterialName: string;
    unit: string;
    qtyIssued: number | null;
  }>;
}

interface DayCloseResponse {
  date: string;
  till_counter_no?: number | null;
  branches: BranchRow[];
  counters: CounterRow[];
  cashiers: CashierRow[];
  consolidated: Bucket & { expected_cash_paisa: number };
  easy: EasyBlock;
  thresholds: {
    discount_percent: number;
    void_count: number;
    single_amount_paisa: number;
    session_variance_paisa: number;
  };
  sales: SaleRow[];
  sales_truncated: boolean;
  branch_filter: string;
  counter_filter: number | null;
  scope: {
    role: string;
    branch_id: string | null;
    cashier_user_id: string | null;
    cashier_scoped: boolean;
    branch_locked?: boolean;
  };
  all_branches: { id: string; name: string }[];
}

const PAYMENT_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  credit: "Credit",
  split: "Split",
  jazzcash: "JazzCash",
  easypaisa: "EasyPaisa",
  bank_transfer: "Bank Transfer",
  cash_on_delivery: "Cash on Delivery",
};


function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-PK", { hour: "2-digit", minute: "2-digit" });
}

function VoidsCell({ count, paisa }: { count: number; paisa: number }) {
  if (count === 0) return <span className="text-faint">0</span>;
  return (
    <span className="font-semibold text-red-300">
      {count} · {formatPaisa(paisa)}
    </span>
  );
}

/** Department stock issued today (169) — read-only: what the
 * karkhana issued to each section today, from the demands that
 * reached "issued". No cash figure changes; a non-bakery tenant
 * (or a 403) simply hides the block. */
function DepartmentStockIssuedToday({ date }: { date: string }) {
  const [demands, setDemands] = useState<DemandIssuedRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<{ demands: DemandIssuedRow[] }>("/api/bakery/demands?status=issued")
      .then((d) => {
        if (!cancelled) setDemands(d.demands ?? []);
      })
      .catch(() => {
        if (!cancelled) setDemands(null);
      });
    return () => {
      cancelled = true;
    };
  }, [date]);

  if (demands === null) return null;
  const today = demands.filter((d) => {
    if (!d.issuedAt) return false;
    const day = new Date(d.issuedAt).toLocaleDateString("en-CA", {
      timeZone: "Asia/Karachi",
    });
    return day === date;
  });
  if (today.length === 0) return null;
  return (
    <Card title="Department stock issued today">
      <p className="mb-3 text-sm text-muted">
        Raw material production issued to each section today. Read-only — it changes no
        cash figure.
      </p>
      <div className={tableWrapCls}>
        <table className="w-full text-sm">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Section</th>
              <th className={thCls}>Issued by</th>
              <th className={thCls}>Lines</th>
            </tr>
          </thead>
          <tbody>
            {today.map((d) => (
              <tr key={d.id} className={trCls}>
                <td className={tdCls}>{d.departmentName}</td>
                <td className={tdCls}>{d.issuedByName ?? "—"}</td>
                <td className={tdCls}>
                  {d.lines
                    .map(
                      (l) =>
                        `${l.rawMaterialName} ${Number(l.qtyIssued ?? 0).toLocaleString("en-PK", { maximumFractionDigits: 3 })} ${l.unit}`,
                    )
                    .join(" · ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function DayCloseApp() {
  const [date, setDate] = useState<string>(() => currentShiftDate());
  const [data, setData] = useState<DayCloseResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  // (D2) Branch picker: "all" or one branch id. Shown only when
  // the tenant has more than one branch — a single-branch bakery
  // never sees a picker. The counter filter narrows to one till.
  // (Dec 8, 2026 — Branch Switcher) The header switcher owns the
  // selection: this picker follows it and writes through the same
  // shared selection so the header badge stays in sync.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  const [counter, setCounter] = useState<string>("");
  // (Owner Dec 26, 2026 redesign) Two views: "close" = the one-
  // screen close (summary + steps); "details" = the long tables.
  const [view, setView] = useState<"close" | "details">("close");
  // Search (Nov 2026): the Sales list is capped server-side at the
  // 200 most recent, so the search runs in the API (?q=) over the
  // whole day before that cap. Debounced 300ms so typing does not
  // refetch on every keystroke. Totals above always cover the full
  // day regardless of the search.
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(t);
  }, [query]);

  // Void dialog state.
  const [voidSale, setVoidSale] = useState<SaleRow | null>(null);
  const [password, setPassword] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  // Void popup (owner Dec 6): Esc closes it — never mid-void.
  useEscapeClose(voidSale !== null, () => {
    if (!voiding) setVoidSale(null);
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ date });
      if (branch !== "all") query.set("branch", branch);
      if (counter.trim() !== "") {
        query.set("counter", counter.trim());
        query.set("manage", "1");
      }
      if (debouncedQuery.trim() !== "") query.set("q", debouncedQuery.trim());
      const res = await apiGet<DayCloseResponse>(
        `/api/retail/day-close?${query.toString()}`,
      );
      setData(res);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the day close");
    } finally {
      setLoading(false);
    }
  }, [date, branch, counter, debouncedQuery]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // Header refresh button: re-fetch the day-close figures in place.
  useRetailRefresh(() => load());

  const thresholds = data?.thresholds;
  const cashierFlags = useMemo(() => {
    const map = new Map<string, { discount: boolean; voids: boolean }>();
    if (!data || !thresholds) return map;
    for (const c of data.cashiers) {
      const pct = discountPercent(c);
      map.set(c.user_id, {
        discount: pct !== null && pct > thresholds.discount_percent,
        voids: c.voids_count > thresholds.void_count,
      });
    }
    return map;
  }, [data, thresholds]);

  async function submitVoid() {
    if (!voidSale) return;
    setVoiding(true);
    setVoidError(null);
    try {
      await apiPost(`/api/retail/sales/${voidSale.id}/void`, { password });
      setVoidSale(null);
      setPassword("");
      setReloadKey((k) => k + 1);
    } catch (e) {
      setVoidError(e instanceof Error ? e.message : "Could not void this sale");
    } finally {
      setVoiding(false);
    }
  }

  const c = data?.consolidated;

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Shift Close"
        subtitle="3 easy steps: 1) Count the cash in the drawer. 2) Write it in the box. 3) Press Shift Close. Full tables are under Day Details."
        back="sidebar"
        tone="light"
        actions={
          <>
            <label className="flex items-center gap-2 text-sm text-muted">
              Date
              <input
                type="date"
                className={inputCls}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            {data && data.all_branches.length > 1 && !data.scope.cashier_scoped && !data.scope.branch_locked && (
              <label className="flex items-center gap-2 text-sm text-muted">
                Branch
                <select
                  className={inputCls}
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                >
                  <option value="all">All branches</option>
                  {data.all_branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </label>
            )}
            {/* Counter picker is owner/supervisor management only
                (owner Dec 19, 2026): a counter login typing 3 here
                saw "Session — Counter 3" under a Counter 1 name. */}
            {data && (data.scope.role === "owner" || data.scope.role === "supervisor") && (
            <label className="flex items-center gap-2 text-sm text-muted">
              Counter
              <input
                type="number"
                min={1}
                className={inputCls}
                placeholder="All"
                value={counter}
                onChange={(e) => setCounter(e.target.value)}
              />
            </label>
            )}
            <button type="button" className={btnGhostCls} onClick={() => setReloadKey((k) => k + 1)}>
              Refresh
            </button>
            {/* (T9 3.5) One-tap WhatsApp daily summary — hidden
                when the owner has no number on record. */}
            <DailySummaryButton />
          </>
        }
      />

      <div className="retail-scroll">
      {/* (Owner Dec 31, 2026) The Pending Shift Closes banner is
          removed from the software: Shift Auto Close settles a
          forgotten day itself, so no pending list, Settle or
          Clear lives here any more. Closed days stay readable
          in Counter History and the Daily Closing Report. */}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {data && data.scope.cashier_scoped && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
          Showing only your own sales at your branch and counter — other branches and cashiers are hidden from this view.
        </p>
      )}
      {data && data.scope.branch_locked && !data.scope.cashier_scoped && (
        <p className="mb-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
          Showing your branch only — branch switching is the owner&apos;s right.
        </p>
      )}
      {/* (Owner Dec 26, 2026 redesign) View tabs: the close itself
          on ONE screen; every long table under Day Details. */}
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Shift Close views">
        <button
          type="button"
          role="tab"
          aria-selected={view === "close"}
          className={view === "close" ? btnCls : btnGhostCls}
          onClick={() => setView("close")}
        >
          Close Shift — 3 steps
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "details"}
          className={view === "details" ? btnCls : btnGhostCls}
          onClick={() => setView("details")}
        >
          Day Details (tables)
        </button>
      </div>
      {/* CLOSE VIEW — one screen: left the plain summary ending in
          ONE line "Cash you should have"; right the session card
          and the numbered steps. Nothing else competes with it.
          The session card + steps exist only for the CURRENT
          shift day (owner Dec 31, 2026): a past day picked in
          the date box is history — its closings are read in
          Counter History and the Daily Closing Report, and no
          Settle/close form is offered for it any more. */}
      {view === "close" && data && c && (
        <div className="mb-4 grid items-start gap-4 lg:grid-cols-5">
          <div className="lg:col-span-3">
            <Card title={date === currentShiftDate() ? "Today's Summary" : "Day Summary"}>
              <EasySummary bucket={c} easy={data.easy} compact />
            </Card>
          </div>
          <div className="flex flex-col gap-4 lg:col-span-2">
            {date === currentShiftDate() ? (
              <>
                <SessionCard
                  date={date}
                  counterNo={counter.trim() === "" ? (data.till_counter_no ?? 1) : Number(counter) || 1}
                  manageCounter={counter.trim() !== ""}
                  branchId={branch}
                  onChanged={() => void load()}
                />
                <DayCloseSteps
                  date={date}
                  branchId={branch}
                  counters={(() => {
                    const own = counter.trim() === "" ? (data.till_counter_no ?? 1) : Number(counter) || 1;
                    const all = data.counters.map((ct) => ct.counter_no);
                    return [own, ...all.filter((n) => n !== own)];
                  })()}
                  easy={data.easy}
                  ownCounterNo={counter.trim() === "" ? (data.till_counter_no ?? null) : Number(counter) || null}
                  onClosed={() => setReloadKey((k) => k + 1)}
                  freshForm
                />
              </>
            ) : (
              <Card title="Day closed">
                <p className="text-sm text-muted">
                  This day is closed. Its closings are in Counter History and
                  the Daily Closing Report.
                </p>
              </Card>
            )}
          </div>
        </div>
      )}
      {/* DETAILS VIEW — the long sections live here now, never
          above or below the close: Cash Drawer Note (owner Dec 8:
          count the drawer by notes/coins, difference at a
          glance), cash movements + Z report. */}
      {view === "details" && data && c && (
        <div className="mb-4 flex flex-col gap-4">
          <CashDrawerNote
            date={date}
            branchId={branch}
            counters={(() => {
              const own = counter.trim() === "" ? (data.till_counter_no ?? 1) : Number(counter) || 1;
              const all = data.counters.map((ct) => ct.counter_no);
              return [own, ...all.filter((n) => n !== own)];
            })()}
            ownCounterNo={counter.trim() === "" ? (data.till_counter_no ?? null) : Number(counter) || null}
            onSaved={() => setReloadKey((k) => k + 1)}
          />
          <CashMovementsCard date={date} branch={branch} counter={counter} />
          <ZReportButton date={date} branch={branch} counter={counter} />
        </div>
      )}
      {loading && !data && <p className="mt-4 text-sm text-muted">Loading day close…</p>}

      {view === "details" && data && c && (
        <div className="mt-2 flex flex-col gap-4">
          {/* Per-branch cards (D2) — one row per branch, each with
              its counters. The branch totals sum to the consolidated
              total above, exactly. Hidden when the day has no sales
              in any branch (same empty state as the counters). */}
          {data.branches.length > 1 && (
            <Card title="Per-Branch">
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Branch</th>
                      <th className={thNumCls}>Bills</th>
                      <th className={thNumCls}>Gross Sales</th>
                      <th className={thNumCls}>Returns</th>
                      <th className={thNumCls}>Net Sales</th>
                      <th className={thNumCls}>Discount</th>
                      <th className={thNumCls}>Cash</th>
                      <th className={thNumCls}>Card</th>
                      <th className={thNumCls}>Credit</th>
                      <th className={thNumCls}>Split</th>
                      <th className={thNumCls}>Voids</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.branches.map((branchRow) => (
                      <tr key={branchRow.branch_id ?? "branch"} className={trCls}>
                        <td className={tdCls}>{branchRow.branch_name ?? "Unknown branch"}</td>
                        <td className={tdNumCls}>{branchRow.bills}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.gross_sales_paisa ?? branchRow.total_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.returns_paisa ?? 0)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.net_sales_paisa ?? branchRow.total_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.discount_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.cash_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.card_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.credit_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.split_paisa)}</td>
                        <td className={tdNumCls}>
                          <VoidsCell count={branchRow.voids_count} paisa={branchRow.voids_paisa} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* Per-counter cards */}
          {data.counters.length === 0 ? (
            <EmptyNote>No sales were recorded on this date.</EmptyNote>
          ) : (
            data.counters.map((counter) => (
              <Card
                key={`${counter.branch_id ?? ""}::${counter.counter_no}`}
                title={`Counter ${counter.counter_no}${counter.branch_name ? ` · ${counter.branch_name}` : ""}`}
                action={
                  <span className="text-sm text-muted">
                    Net Sales {formatPaisa(counter.net_sales_paisa ?? counter.total_paisa)} · Cash {formatPaisa(counter.cash_paisa)} · Card {formatPaisa(counter.card_paisa)}
                  </span>
                }
              >
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Cashier</th>
                        <th className={thNumCls}>Bills</th>
                        <th className={thNumCls}>Gross Sales</th>
                        <th className={thNumCls}>Returns</th>
                        <th className={thNumCls}>Net Sales</th>
                        <th className={thNumCls}>Discount</th>
                        <th className={thNumCls}>Cash</th>
                        <th className={thNumCls}>Card</th>
                        <th className={thNumCls}>Credit</th>
                        <th className={thNumCls}>Split</th>
                        <th className={thNumCls}>JazzCash</th>
                        <th className={thNumCls}>EasyPaisa</th>
                        <th className={thNumCls}>Bank Transfer</th>
                        <th className={thNumCls}>COD</th>
                        <th className={thNumCls}>Voids</th>
                      </tr>
                    </thead>
                    <tbody>
                      {counter.cashiers.map((cashier) => (
                        <tr key={cashier.user_id} className={trCls}>
                          <td className={tdCls}>{cashier.name ?? "Unknown cashier"}</td>
                          <td className={tdNumCls}>{cashier.bills}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.gross_sales_paisa ?? cashier.total_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.returns_paisa ?? 0)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.net_sales_paisa ?? cashier.total_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.discount_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.cash_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.card_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.credit_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.split_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.jazzcash_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.easypaisa_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.bank_transfer_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.cash_on_delivery_paisa)}</td>
                          <td className={tdNumCls}>
                            <VoidsCell count={cashier.voids_count} paisa={cashier.voids_paisa} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            ))
          )}

          {/* Per-cashier summary — Theft-Radar-style view */}
          <Card
            title="Per-Cashier Summary"
            action={
              thresholds ? (
                <span className="text-xs text-faint">
                  Flag limits (Theft Radar): discounts above {thresholds.discount_percent}% of gross · more than {thresholds.void_count} voids
                </span>
              ) : undefined
            }
          >
            {data.cashiers.length === 0 ? (
              <EmptyNote>No cashier activity on this date.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Cashier</th>
                      <th className={thNumCls}>Bills</th>
                      <th className={thNumCls}>Sales before discount</th>
                      <th className={thNumCls}>Discounts Given</th>
                      <th className={thNumCls}>Discount %</th>
                      <th className={thNumCls}>Voids</th>
                      <th className={thNumCls}>Void Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.cashiers.map((cashier) => {
                      const flags = cashierFlags.get(cashier.user_id);
                      const pct = discountPercent(cashier);
                      return (
                        <tr key={cashier.user_id} className={trCls}>
                          <td className={tdCls}>{cashier.name ?? "Unknown cashier"}</td>
                          <td className={tdNumCls}>{cashier.bills}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.gross_paisa)}</td>
                          <td className={`${tdNumCls} ${flags?.discount ? "font-semibold text-red-300" : ""}`}>
                            {formatPaisa(cashier.discount_paisa)}
                            {flags?.discount && <span className="ml-2"><Pill tone="red">Above limit</Pill></span>}
                          </td>
                          <td className={`${tdNumCls} ${flags?.discount ? "font-semibold text-red-300" : ""}`}>
                            {pct === null ? "—" : `${pct}%`}
                          </td>
                          <td className={`${tdNumCls} ${flags?.voids ? "font-semibold text-red-300" : ""}`}>
                            {cashier.voids_count}
                            {flags?.voids && <span className="ml-2"><Pill tone="red">Above limit</Pill></span>}
                          </td>
                          <td className={tdNumCls}>
                            <VoidsCell count={cashier.voids_count} paisa={cashier.voids_paisa} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* The day's sales, with voiding */}
          <Card title="Sales" action={<span className="text-sm text-muted">{data.sales.length} shown, newest first</span>}>
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <label className="text-sm text-muted">
                Search
                <input
                  type="text"
                  className={inputCls}
                  value={query}
                  placeholder="Search by cashier, branch, payment or counter"
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search day-close sales"
                />
              </label>
              {debouncedQuery.trim() !== "" && data.sales.length > 0 && (
                <span className="text-xs text-muted">
                  {data.sales.length} sale{data.sales.length === 1 ? "" : "s"} match — totals above still cover the full day
                </span>
              )}
            </div>
            {data.sales.length === 0 ? (
              <EmptyNote>
                {debouncedQuery.trim() !== ""
                  ? "No sales match this search."
                  : "No sales on this date."}
              </EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Time</th>
                      <th className={thCls}>Branch</th>
                      <th className={thCls}>Counter</th>
                      <th className={thCls}>Cashier</th>
                      <th className={thCls}>Payment</th>
                      <th className={thNumCls}>Items</th>
                      <th className={thNumCls}>Discount</th>
                      <th className={thNumCls}>Total</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sales.map((sale) => (
                      <tr key={sale.id} className={trCls}>
                        <td className={tdCls}>{fmtTime(sale.created_at)}</td>
                        <td className={tdCls}>{sale.branch_name ?? "—"}</td>
                        <td className={tdCls}>{tillLabel(sale.counter_no)}</td>
                        <td className={tdCls}>{sale.cashier_name ?? "Unknown cashier"}</td>
                        <td className={tdCls}>{PAYMENT_LABELS[sale.payment_method] ?? sale.payment_method}</td>
                        <td className={tdNumCls}>{sale.item_count}</td>
                        <td className={tdNumCls}>{formatPaisa(sale.discount_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(sale.total_paisa)}</td>
                        <td className={tdCls}>
                          {sale.status === "void" ? (
                            <Pill tone="red">Void</Pill>
                          ) : (
                            <Pill tone="green">Completed</Pill>
                          )}
                        </td>
                        <td className={tdCls}>
                          {sale.status === "completed" && (
                            <button
                              type="button"
                              className={btnDangerCls}
                              onClick={() => {
                                setVoidSale(sale);
                                setPassword("");
                                setVoidError(null);
                              }}
                            >
                              Void
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.sales_truncated && (
              <p className="mt-3 text-xs text-faint">
                Showing the {data.sales.length} most recent sales. The totals above always cover the full day.
              </p>
            )}
          </Card>
        </div>
      )}

      {view === "details" && data ? <DepartmentStockIssuedToday date={date} /> : null}
      </div>

      {/* Void confirmation dialog — supervisor password required */}
      {voidSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Void sale">
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-ink">Void Sale</h2>
              <DialogCloseButton
                onClose={() => {
                  if (!voiding) setVoidSale(null);
                }}
                label="Close void sale"
              />
            </div>
            <p className="mt-2 text-sm text-muted">
              Void the sale of {formatPaisa(voidSale.total_paisa)} from {tillLabel(voidSale.counter_no)}
              {voidSale.cashier_name ? ` by ${voidSale.cashier_name}` : ""}? The sold items return to
              stock, and the sale is removed from all totals. This cannot be undone.
            </p>
            <label className="mt-4 block text-sm font-medium text-ink2">
              Supervisor password
              <input
                type="password"
                autoComplete="off"
                className={`${inputCls} mt-1.5`}
                placeholder="Owner / supervisor password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && password.length > 0 && !voiding) void submitVoid();
                }}
              />
            </label>
            <ErrorBox error={voidError} onDismiss={() => setVoidError(null)} />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className={btnGhostCls}
                onClick={() => setVoidSale(null)}
                disabled={voiding}
              >
                Cancel
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => void submitVoid()}
                disabled={voiding || password.length === 0}
              >
                {voiding ? "Voiding…" : "Confirm Void"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
