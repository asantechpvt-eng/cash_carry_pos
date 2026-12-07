"use client";

// Retail Day Close screen (Retail POS C2) — one day, every counter.
// Top: the easy close (owner Dec 3 ~18:40) — 1-2-3 steps card +
// plain "Today's Summary" ending in "Cash you should have"
// (./EasyDayClose.tsx). Below, unchanged: per-counter cards with
// their cashiers, the per-cashier summary (Theft-Radar-style,
// flagged against the tenant's Theft Radar limits), and the day's
// sales with a PIN-approved Void action.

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
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { CashMovementsCard, ZReportButton } from "./CashTruthSections";
import { DayCloseSteps, EasySummary, type EasyBlock } from "./EasyDayClose";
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

interface Bucket {
  bills: number;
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

function todayInTenantTz(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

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

interface CashCountRow {
  id: string;
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  float_paisa: number;
  counted_cash_paisa: number | null;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  counted_by_name: string | null;
  note: string | null;
}

/**
 * Blind cash handling (062, Wave 2 k3) — only rendered when the
 * tenant enables blind close in System Configuration. The cashier enters
 * the opening float and, at close, the counted cash WITHOUT seeing
 * the expected figures; expected cash and variance are revealed only
 * after the counted amount is submitted (the server snapshots them
 * onto the stored count at that moment).
 * (178, DoE Train B) The card counts for the page's picked branch:
 * the branch picker above selects the branch, and the count is
 * stored + listed under that branch — two branches sharing a
 * counter number no longer mix into one row.
 */
function BlindCashCard({ date, branch }: { date: string; branch: string }) {
  const [enabled, setEnabled] = useState(false);
  const [counts, setCounts] = useState<CashCountRow[]>([]);
  const [counterNo, setCounterNo] = useState("1");
  const [floatRs, setFloatRs] = useState("");
  const [countedRs, setCountedRs] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [reveal, setReveal] = useState<CashCountRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ date });
      if (branch !== "all") query.set("branch", branch);
      const res = await apiGet<{ blind_close_enabled: boolean; default_float_paisa?: number; counts: CashCountRow[] }>(
        `/api/retail/day-close/cash-counts?${query.toString()}`,
      );
      setEnabled(res.blind_close_enabled === true);
      setCounts(res.counts ?? []);
      // Phase 2 (165): prefill the float field with the owner's
      // configured default float — only while the cashier has not
      // typed anything yet, so a typed value is never clobbered.
      if (res.default_float_paisa && res.default_float_paisa > 0) {
        setFloatRs((prev) => (prev === "" ? String(res.default_float_paisa! / 100) : prev));
      }
    } catch {
      setEnabled(false);
    }
  }, [date, branch]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  async function submit(counted: boolean) {
    setErr(null);
    setReveal(null);
    const floatPaisa = floatRs.trim() === "" ? 0 : rupeesToPaisa(floatRs);
    const countedPaisa = countedRs.trim() === "" ? null : rupeesToPaisa(countedRs);
    if (floatPaisa === null || floatPaisa < 0) {
      setErr("Enter a valid opening float amount, or leave it empty.");
      return;
    }
    if (counted && (countedPaisa === null || countedPaisa < 0)) {
      setErr("Enter the counted cash amount to close.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ count: CashCountRow }>("/api/retail/day-close/cash-counts", {
        businessDate: date,
        counterNo: Number(counterNo) || 1,
        // (178) The picked branch — "all" sends none (unscoped,
        // the old single-branch behaviour); a picked branch stores
        // the count under that branch.
        ...(branch !== "all" ? { branchId: branch } : {}),
        floatPaisa,
        countedCashPaisa: counted ? countedPaisa : null,
        note: note.trim() || undefined,
      });
      if (counted) setReveal(res.count);
      setCountedRs("");
      setNote("");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The cash count could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  if (!enabled) return null;

  return (
    <Card title="Blind Cash Count">
      <p className="max-w-3xl text-sm leading-relaxed text-muted">
        Blind close is on for this shop. Enter the opening float at the start of the day if
        this counter uses one. At close, enter the counted cash — the expected cash figure
        stays hidden until the counted amount is submitted, then the expected cash and any
        variance are shown and stored.
      </p>
      <div
        className="mt-4 flex flex-wrap items-end gap-3"
        onKeyDown={(e) =>
          handleEnterToNextField(e, () => {
            if (!busy) void submit(true);
          })
        }
      >
        <label className="text-sm text-muted">
          Counter
          <input className={inputCls} type="number" min={1} value={counterNo} onChange={(e) => setCounterNo(e.target.value)} />
        </label>
        <label className="text-sm text-muted">
          Opening float (Rs, optional)
          <input className={inputCls} type="text" inputMode="decimal" placeholder="0" value={floatRs} onChange={(e) => setFloatRs(e.target.value)} />
        </label>
        <label className="text-sm text-muted">
          Counted cash (Rs)
          <input className={inputCls} type="text" inputMode="decimal" placeholder="Count the drawer" value={countedRs} onChange={(e) => setCountedRs(e.target.value)} />
        </label>
        <label className="text-sm text-muted">
          Note (optional)
          <input className={inputCls} type="text" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void submit(false)}>
          Record Float Only
        </button>
        <button type="button" className={btnCls} disabled={busy} onClick={() => void submit(true)}>
          Submit Counted Cash
        </button>
      </div>
      {err && (
        <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {reveal && (
        <div
          className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
            reveal.variance_paisa !== 0
              ? "border-red-500/30 bg-red-500/[0.06] text-red-200"
              : "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200"
          }`}
        >
          Count submitted for Counter {reveal.counter_no}. Expected cash{" "}
          <strong>{formatPaisa(reveal.expected_cash_paisa ?? 0)}</strong> (float{" "}
          {formatPaisa(reveal.float_paisa)} + cash sales) · Counted{" "}
          <strong>{formatPaisa(reveal.counted_cash_paisa ?? 0)}</strong> · Variance{" "}
          <strong>{formatPaisa(reveal.variance_paisa ?? 0)}</strong>
          {reveal.variance_paisa !== 0 ? " — flagged for review." : " — matches exactly."}
        </div>
      )}
      {counts.length > 0 && (
        <div className={`${tableWrapCls} mt-4`}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Counter</th>
                <th className={thNumCls}>Float</th>
                <th className={thNumCls}>Counted</th>
                <th className={thNumCls}>Expected</th>
                <th className={thNumCls}>Variance</th>
                <th className={thCls}>Counted By</th>
              </tr>
            </thead>
            <tbody>
              {counts.map((row) => (
                <tr key={row.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{row.counter_no}</td>
                  <td className={tdNumCls}>{formatPaisa(row.float_paisa)}</td>
                  <td className={tdNumCls}>{row.counted_cash_paisa === null ? "—" : formatPaisa(row.counted_cash_paisa)}</td>
                  <td className={tdNumCls}>{row.expected_cash_paisa === null ? "—" : formatPaisa(row.expected_cash_paisa)}</td>
                  <td className={tdNumCls}>
                    {row.variance_paisa === null ? (
                      "—"
                    ) : row.variance_paisa !== 0 ? (
                      <span className="font-semibold text-red-300">{formatPaisa(row.variance_paisa)} ⚠</span>
                    ) : (
                      formatPaisa(0)
                    )}
                  </td>
                  <td className={tdCls}>{row.counted_by_name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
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
        Raw material the karkhana issued to each section today. Read-only — it changes no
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
  const [date, setDate] = useState<string>(() => todayInTenantTz());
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
  const [pin, setPin] = useState("");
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
      if (counter.trim() !== "") query.set("counter", counter.trim());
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
      await apiPost(`/api/retail/sales/${voidSale.id}/void`, { pin });
      setVoidSale(null);
      setPin("");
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
        title="Day Close"
        subtitle="Close the day in 3 easy steps: count the cash, write it, press Day Close. Today's full summary is below."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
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
            {data && data.all_branches.length > 1 && !data.scope.cashier_scoped && (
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
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {data && data.scope.cashier_scoped && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-muted">
          Showing only your own sales at your branch and counter — other branches and cashiers are hidden from this view.
        </p>
      )}
      <div className="mb-4">
        <BlindCashCard date={date} branch={branch} />
      </div>
      {/* Easy day close FIRST (owner Dec 3 ~18:40-18:42): the
          1-2-3 steps at the very top — how to close must be
          obvious before anything else — then today's plain
          summary ending in ONE line, "Cash you should have". */}
      {data && c && (
        <div className="mb-4 flex flex-col gap-4">
          <DayCloseSteps
            date={date}
            branchId={branch}
            counters={
              data.counters.length > 0
                ? data.counters.map((ct) => ct.counter_no)
                : [counter.trim() === "" ? 1 : Number(counter) || 1]
            }
            easy={data.easy}
            onClosed={() => setReloadKey((k) => k + 1)}
          />
          <Card title="Today's Summary">
            <EasySummary bucket={c} easy={data.easy} />
          </Card>
        </div>
      )}
      {/* Cash truth (165, Phase 2): safe drops + bank deposits and
          the printed Z slip — the same day and filters as above. */}
      <div className="mb-4">
        <CashMovementsCard date={date} branch={branch} counter={counter} />
      </div>
      <div className="mb-4">
        <ZReportButton date={date} branch={branch} counter={counter} />
      </div>
      {loading && !data && <p className="mt-4 text-sm text-muted">Loading day close…</p>}

      {data && c && (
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
                      <th className={thNumCls}>Gross</th>
                      <th className={thNumCls}>Discount</th>
                      <th className={thNumCls}>Total</th>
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
                        <td className={tdNumCls}>{formatPaisa(branchRow.gross_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.discount_paisa)}</td>
                        <td className={tdNumCls}>{formatPaisa(branchRow.total_paisa)}</td>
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
                    Net {formatPaisa(counter.total_paisa)} · Cash {formatPaisa(counter.cash_paisa)} · Card {formatPaisa(counter.card_paisa)}
                  </span>
                }
              >
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Cashier</th>
                        <th className={thNumCls}>Bills</th>
                        <th className={thNumCls}>Gross</th>
                        <th className={thNumCls}>Discount</th>
                        <th className={thNumCls}>Total</th>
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
                          <td className={tdNumCls}>{formatPaisa(cashier.gross_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.discount_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(cashier.total_paisa)}</td>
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
                      <th className={thNumCls}>Gross</th>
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
                        <td className={tdCls}>Counter {sale.counter_no}</td>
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
                                setPin("");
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

      {data ? <DepartmentStockIssuedToday date={date} /> : null}
      </div>

      {/* Void confirmation dialog — supervisor PIN required */}
      {voidSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay">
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
              Void the sale of {formatPaisa(voidSale.total_paisa)} from Counter {voidSale.counter_no}
              {voidSale.cashier_name ? ` by ${voidSale.cashier_name}` : ""}? The sold items return to
              stock, and the sale is removed from all totals. This cannot be undone.
            </p>
            <label className="mt-4 block text-sm font-medium text-ink2">
              Supervisor PIN
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                className={`${inputCls} mt-1.5`}
                placeholder="Owner / supervisor PIN"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && pin.length > 0 && !voiding) void submitVoid();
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
                disabled={voiding || pin.length === 0}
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
