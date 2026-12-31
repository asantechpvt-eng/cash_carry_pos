"use client";

// Cash-truth sections on the Shift Close screen (165, Phase 2):
// the Safe Drops & Bank Deposits card and the printed Z slip.
// Both live on the day-close page because that is where the cash
// is counted at the end of the day — the movements chain and the
// slip tie to the same figures the day-close screen already shows.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { tillLabel } from "@/lib/retail-device-counter";
import { BankPicker, type BankOption } from "../counter/BankPicker";
import {
  Card,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface CashMovementRow {
  id: string;
  kind: "safe_drop" | "bank_deposit";
  business_date: string;
  counter_no: number;
  amount_paisa: number;
  note: string | null;
  bank_id: string | null;
  bank_name: string | null;
  created_by_name: string | null;
  created_at: string;
}

interface MovementsResponse {
  date: string;
  movements: CashMovementRow[];
  counterNo: number;
  floatPaisa: number;
  cashSalesPaisa: number;
  safeDropsPaisa: number;
  expectedDrawerPaisa: number;
}

/**
 * Safe Drops & Bank Deposits: the cash chain for one counter/day.
 * Shows the cash in the drawer right now (float + cash sales −
 * safe drops) and lets the cashier record a drop or a deposit. The
 * server refuses any amount larger than the drawer holds, in plain
 * words — the form never lets the chain go negative.
 */
export function CashMovementsCard({
  date,
  branch,
  counter,
}: {
  date: string;
  branch: string;
  counter: string;
}) {
  const [data, setData] = useState<MovementsResponse | null>(null);
  const [kind, setKind] = useState<"safe_drop" | "bank_deposit">("safe_drop");
  const [amountRs, setAmountRs] = useState("");
  const [note, setNote] = useState("");
  // (175, Candela C6) Bank master for deposits — which bank the
  // cash was taken to. A deposit with no bank is still recorded
  // (unassigned), same rule as a card sale with no banks defined.
  const [banks, setBanks] = useState<BankOption[]>([]);
  const [bankId, setBankId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadBanks = useCallback(async () => {
    try {
      const res = await apiGet<{ banks: BankOption[] }>("/api/retail/banks");
      setBanks(res.banks ?? []);
    } catch {
      setBanks([]);
    }
  }, []);
  useEffect(() => {
    void loadBanks();
  }, [loadBanks]);

  const createBank = useCallback(
    async (name: string, accountNo: string): Promise<BankOption | null> => {
      try {
        const res = await apiPost<{ bank: BankOption }>("/api/retail/banks", {
          name,
          ...(accountNo ? { account_no: accountNo } : {}),
        });
        setBanks((prev) =>
          [...prev, res.bank].sort((a, b) => a.name.localeCompare(b.name)),
        );
        return res.bank;
      } catch {
        return null;
      }
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ date });
      if (branch !== "all") query.set("branch", branch);
      if (counter.trim() !== "") { query.set("counter", counter.trim()); query.set("manage", "1"); }
      const res = await apiGet<MovementsResponse>(`/api/retail/cash/movements?${query.toString()}`);
      setData(res);
    } catch {
      setData(null);
    }
  }, [date, branch, counter]);
  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setNotice(null);
    const amountPaisa = rupeesToPaisa(amountRs);
    if (amountPaisa === null || amountPaisa <= 0) {
      setErr("Enter the amount in rupees — a whole amount greater than zero.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ expectedDrawerPaisa: number }>("/api/retail/cash/movements", {
        kind,
        businessDate: date,
        counterNo: counter.trim() === "" ? undefined : Number(counter.trim()) || 1,
        manageCounter: counter.trim() !== "",
        branchId: branch === "all" ? undefined : branch,
        amountPaisa,
        note: note.trim() || undefined,
        ...(kind === "bank_deposit" && bankId ? { bankId } : {}),
      });
      setNotice(
        kind === "safe_drop"
          ? `Safe drop recorded: ${formatPaisa(amountPaisa)}. Cash left in the drawer: ${formatPaisa(res.expectedDrawerPaisa)}.`
          : `Bank deposit recorded: ${formatPaisa(amountPaisa)}.`,
      );
      setAmountRs("");
      setNote("");
      setBankId(null);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The movement could not be recorded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Safe Drops & Bank Deposits">
      <p className="max-w-3xl text-sm leading-relaxed text-muted">
        Cash taken out of the drawer during the day. A safe drop moves cash to the safe; a bank
        deposit records cash taken to the bank at close. The drawer figure below is exact — float
        plus cash sales, less safe drops — and a drop or deposit larger than the drawer holds is
        refused.
      </p>
      {data && (
        <p className="mt-3 text-sm text-ink2">
          {tillLabel(data.counterNo)} · Opening float <strong>{formatPaisa(data.floatPaisa)}</strong>{" "}
          + Cash sales (Cash+) <strong className={data.cashSalesPaisa<0?"text-red-500":""}>{formatPaisa(data.cashSalesPaisa)}</strong> − Safe drops (Cash-){" "}
          <strong>{formatPaisa(data.safeDropsPaisa)}</strong> = Cash in drawer{" "}
          <strong className={data.expectedDrawerPaisa<0?"text-red-500":""}>{formatPaisa(data.expectedDrawerPaisa)}</strong>
        </p>
      )}
      <form onKeyDown={handleEnterToNextField} onSubmit={(e) => void submit(e)} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          Type
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="safe_drop">Safe drop</option>
            <option value="bank_deposit">Bank deposit</option>
          </select>
        </label>
        <label className="text-sm text-muted">
          Amount (Rs)
          <input
            className={inputCls}
            type="text"
            inputMode="decimal"
            placeholder="0"
            value={amountRs}
            onChange={(e) => setAmountRs(e.target.value)}
          />
        </label>
        <label className="text-sm text-muted">
          Note (optional)
          <input className={inputCls} type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Bank name, safe, reference…" />
        </label>
        {kind === "bank_deposit" && (
          <label className="text-sm text-muted">
            Bank
            <span className="mt-1 block">
              <BankPicker
                banks={banks}
                value={bankId}
                onChange={setBankId}
                onCreate={createBank}
              />
            </span>
          </label>
        )}
        <button type="submit" className={btnCls} disabled={busy}>
          {busy ? "Recording…" : "Record movement"}
        </button>
      </form>
      {notice && (
        <p className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {err && (
        <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {data && data.movements.length > 0 && (
        <div className={`${tableWrapCls} mt-4`}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Time</th>
                <th className={thCls}>Type</th>
                <th className={thNumCls}>Amount</th>
                <th className={thCls}>Bank</th>
                <th className={thCls}>Note</th>
                <th className={thCls}>Recorded By</th>
              </tr>
            </thead>
            <tbody>
              {data.movements.map((m) => (
                <tr key={m.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>
                    {new Date(m.created_at).toLocaleTimeString("en-PK", { hour: "2-digit", minute: "2-digit" })}
                  </td>
                  <td className={tdCls}>{m.kind === "safe_drop" ? "Safe drop" : "Bank deposit"}</td>
                  <td className={tdNumCls}>{formatPaisa(m.amount_paisa)}</td>
                  <td className={tdCls}>{m.bank_name ?? "—"}</td>
                  <td className={tdCls}>{m.note ?? "—"}</td>
                  <td className={tdCls}>{m.created_by_name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.movements.length === 0 && (
        <p className="mt-4 text-sm text-muted">No safe drops or bank deposits recorded for this day yet.</p>
      )}
    </Card>
  );
}

interface ZBucket {
  bills: number;
  gross_sales_paisa?: number;
  net_sales_paisa?: number;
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

interface ZCounter {
  counter_no: number;
  branch_id: string | null;
  branch_name: string | null;
  float_paisa: number;
  cash_sales_paisa: number;
  safe_drops_paisa: number;
  expected_paisa: number;
  counted_paisa: number | null;
  variance_paisa: number | null;
  bank_deposits_paisa: number;
  cash_retained_paisa: number | null;
  counted_by_name: string | null;
  /** (Owner Dec 31, 2026) Shift Auto Close tag. */
  auto_closed?: boolean;
}

interface ZReportResponse {
  business_name: string | null;
  business_date: string;
  summary: { consolidated: ZBucket & { expected_cash_paisa: number } };
  counters: ZCounter[];
}

function SlipRow({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 py-0.5 text-sm ${bold ? "font-bold" : ""}`}>
      <span>{label}</span>
      <span className={value.trim().startsWith("-") ? "font-bold text-red-500" : ""}>{value}</span>
    </div>
  );
}

/**
 * The printed Z slip (165, Phase 2): the end-of-day slip for the
 * drawer. Fetched on demand and rendered as a .receipt-print slip
 * (80mm, the same print CSS as receipts) — the Print button opens
 * the print dialog; closing the slip removes it from the page so
 * normal printing is unaffected.
 *
 * (175, Candela C6) kind "X" is the mid-day variant: the same
 * figures for the day so far, titled "Mid-Day X Report — not a
 * close", so a mid-day check can never be mistaken for the close.
 * It changes no close state — it only reads.
 */
export function ZReportButton({
  date,
  branch,
  counter,
  kind = "Z",
}: {
  date: string;
  branch: string;
  counter: string;
  kind?: "Z" | "X";
}) {
  const [report, setReport] = useState<ZReportResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setErr(null);
    setBusy(true);
    try {
      const query = new URLSearchParams({ date });
      if (branch !== "all") query.set("branch", branch);
      if (counter.trim() !== "") { query.set("counter", counter.trim()); query.set("manage", "1"); }
      const res = await apiGet<ZReportResponse>(`/api/retail/day-close/z-report?${query.toString()}`);
      setReport(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The Z report could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  const c = report?.summary.consolidated;

  return (
    <Card title={kind === "X" ? "X Report — Mid-Day Slip" : "Z Report — End-of-Day Slip"}>
      <p className="max-w-3xl text-sm leading-relaxed text-muted">
        {kind === "X"
          ? "The mid-day check: the same figures as the Z slip, for the day so far. This is not a close — it changes nothing; print it any time to check the drawer against the till."
          : "The printed end-of-day slip: sales by payment method, then the drawer figures per counter — float, cash sales, safe drops, expected cash, counted cash, variance, bank deposit and the cash left in the drawer. Print it at close and keep it with the day's cash."}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" className={btnCls} disabled={busy} onClick={() => void load()}>
          {busy ? "Loading…" : report ? `Reload ${kind} slip` : `Show ${kind} slip`}
        </button>
        {report && (
          <>
            <button type="button" className={btnGhostCls} onClick={() => window.print()}>
              Print {kind} slip
            </button>
            <button type="button" className={btnGhostCls} onClick={() => setReport(null)}>
              Close slip
            </button>
          </>
        )}
      </div>
      {err && (
        <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {report && c && (
        <div className="receipt-print mt-4">
          <div className="text-center">
            <div className="text-base font-bold">{report.business_name ?? `${kind} Report`}</div>
            <div className="text-sm">
              {kind === "X" ? "Mid-Day X Report — not a close" : "End-of-Day Z Report"}
            </div>
            <div className="text-sm">{report.business_date}</div>
          </div>
          <hr className="my-2 border-dashed border-line" />
          <SlipRow label="Bills" value={String(c.bills)} />
          <SlipRow label="Gross Sales" value={formatPaisa(c.gross_sales_paisa ?? c.total_paisa)} />
          {c.discount_paisa > 0 && (
            <SlipRow label="Less: Discount" value={formatPaisa(c.discount_paisa)} />
          )}
          <SlipRow label="Net Sales" value={formatPaisa(c.net_sales_paisa ?? c.total_paisa)} bold />
          <hr className="my-2 border-dashed border-line" />
          {c.cash_paisa !== 0 && <SlipRow label="Cash (Cash+)" value={formatPaisa(c.cash_paisa)} />}
          {c.card_paisa !== 0 && <SlipRow label="Card" value={formatPaisa(c.card_paisa)} />}
          {c.jazzcash_paisa !== 0 && <SlipRow label="JazzCash" value={formatPaisa(c.jazzcash_paisa)} />}
          {c.easypaisa_paisa !== 0 && <SlipRow label="EasyPaisa" value={formatPaisa(c.easypaisa_paisa)} />}
          {c.bank_transfer_paisa !== 0 && <SlipRow label="Bank transfer" value={formatPaisa(c.bank_transfer_paisa)} />}
          {c.cash_on_delivery_paisa !== 0 && <SlipRow label="Cash on delivery" value={formatPaisa(c.cash_on_delivery_paisa)} />}
          {c.credit_paisa !== 0 && <SlipRow label="Credit given" value={formatPaisa(c.credit_paisa)} />}
          {c.split_paisa !== 0 && <SlipRow label="Split bills (in methods above)" value={formatPaisa(c.split_paisa)} />}
          {c.voids_count > 0 && (
            <SlipRow label="Cancelled bills (void)" value={`${c.voids_count} · ${formatPaisa(c.voids_paisa)}`} />
          )}
          {c.returns_count > 0 && (
            <SlipRow label="Returns" value={`${c.returns_count} · ${formatPaisa(c.returns_paisa)}`} />
          )}
          {report.counters.map((ctr) => (
            <div key={`${ctr.branch_id ?? ""}::${ctr.counter_no}`}>
              <hr className="my-2 border-dashed border-line" />
              <div className="py-0.5 text-sm font-bold">
                {tillLabel(ctr.counter_no)}
                {ctr.branch_name ? ` · ${ctr.branch_name}` : ""}
              </div>
              {ctr.float_paisa > 0 && (
                <SlipRow label="Opening float" value={formatPaisa(ctr.float_paisa)} />
              )}
              <SlipRow label="Cash sale (Cash+)" value={formatPaisa(ctr.cash_sales_paisa)} />
              {ctr.safe_drops_paisa > 0 && (
                <SlipRow label="Safe drops (Cash-)" value={formatPaisa(ctr.safe_drops_paisa)} />
              )}
              <SlipRow label="Cash you should have" value={formatPaisa(ctr.expected_paisa)} bold />
              <SlipRow
                label="Cash counted"
                value={ctr.counted_paisa === null ? "Not counted yet" : formatPaisa(ctr.counted_paisa)}
              />
              <SlipRow
                label="Difference"
                value={
                  ctr.variance_paisa === null
                    ? "—"
                    : ctr.variance_paisa === 0
                      ? "Matches ✓"
                      : ctr.variance_paisa < 0
                        ? `SHORT ${formatPaisa(-ctr.variance_paisa)}`
                        : `EXTRA ${formatPaisa(ctr.variance_paisa)}`
                }
              />
              {ctr.bank_deposits_paisa > 0 && (
                <SlipRow label="Bank deposit (Cash-)" value={formatPaisa(ctr.bank_deposits_paisa)} />
              )}
              <SlipRow
                label="Cash left in drawer"
                value={ctr.cash_retained_paisa === null ? "—" : formatPaisa(ctr.cash_retained_paisa)}
                bold
              />
              {ctr.counted_by_name && (
                <div className="py-0.5 text-sm">Counted by {ctr.counted_by_name}</div>
              )}
              {ctr.auto_closed && (
                <div className="py-0.5 text-sm font-bold">Auto closed</div>
              )}
            </div>
          ))}
          <hr className="my-2 border-dashed border-line" />
          <div className="text-center text-sm">Thank you — end of day {report.business_date}</div>
        </div>
      )}
    </Card>
  );
}
