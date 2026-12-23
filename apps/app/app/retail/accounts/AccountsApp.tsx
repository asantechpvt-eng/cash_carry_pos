"use client";

// Retail Accounts — Account Transactions only (owner Dec 13,
// 2026: Account Heads tab removed).
// Owner Dec 9, 2026: Customer Receipt / Supplier Payment tabs were
// a double feature (the Customer/Supplier Ledgers already record
// payments and are exactly right), so they were removed here.
// Ledger payments still show in Account Transactions (journal).
// Owner Dec 13, 2026: expense type/category sirf Expense tab se
// banta hai (Add Expense popup ka "+ Create Head") — yahan head
// banane ka option nahi hai, heads confuse karte the. Page par
// sirf kaam ke heads dikhte hain; system heads collapsed group
// mein, fazool heads hidden (display-only, posting waisi hi).
// Supplier/customer accounts are automatic from their ledgers.
// Branch lock respected server-side, owner/supervisor only.
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import { SafeDownloadButton } from "../components/SafeDownload";
import { apiGet, apiPost, errorText } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { CashFlowBadge } from "@/lib/CashFlowBadge";
import { cashFlowOfJournalLine } from "@/lib/cash-flow-label";
import {
  ACCOUNT_HEAD_TYPE_LABELS,
  ACCOUNT_HEAD_TYPES,
  SOURCE_LABELS,
  accountsRangeBounds,
  displayMemo,
  entryDisplay,
  type AccountsRange,
} from "@/lib/retail-accounts";
import { LedgerRangeFilter } from "../ledgers/shared";
import { LEDGER_RANGE_LABELS, type LedgerRange } from "@/lib/retail-ledgers";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  StatCard,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../components/ui";
import { karachiMonthRange, shiftToday } from "../components/PremiumFilterBar";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";

export type AccountsTab = "transactions";

interface Head {
  id: string; code: string; name: string; type: string;
  is_system: boolean; is_active: boolean;
  debit_paisa: number; credit_paisa: number; balance_paisa: number;
  entry_count: number;
}
interface TxLine {
  account_id: string; account_code: string; account_name: string;
  debit_paisa: number; credit_paisa: number;
}
interface TxEntry {
  id: string; entry_date: string; source: string; source_ref: string | null;
  memo: string | null; branch_name: string | null;
  posted_by_name: string | null; is_reversed: boolean;
  reverses_entry_id: string | null; total_paisa: number; lines: TxLine[];
}
interface Bank { id: string; name: string; is_active?: boolean; is_card_bank?: boolean; balance_paisa?: number; card_balance_paisa?: number; bank_balance_paisa?: number }
interface BankBalanceRow { bank_id: string | null; bank_name: string; channel: "card" | "bank"; is_card_bank: boolean; balance_paisa: number; in_paisa: number; out_paisa: number }

const fmtDate = (iso: string) => String(iso).slice(0, 10);

export default function AccountsApp({ tab }: { tab: AccountsTab }) {
  // (owner Dec 9, 2026 ~19:37 PKT) Ledger-style date chips,
  // default Today so today's entries show at once.
  const month = useMemo(() => karachiMonthRange(), []);
  const [range, setRange] = useState<AccountsRange>("today");
  const [customFrom, setCustomFrom] = useState(month.from);
  const [customTo, setCustomTo] = useState(month.to);
  const bounds = accountsRangeBounds(range, shiftToday(), {
    from: customFrom,
    to: customTo,
  });
  const from = bounds.from ?? "";
  const to = bounds.to ?? "";
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [heads, setHeads] = useState<Head[]>([]);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [boundBranchId, setBoundBranchId] = useState<string | null>(null);
  const [mainBranchId, setMainBranchId] = useState<string | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [bankBalances, setBankBalances] = useState<BankBalanceRow[]>([]);
  const [entries, setEntries] = useState<TxEntry[]>([]);
  const [txTotals, setTxTotals] = useState({ entries: 0, debit: 0, credit: 0 });
  const [page, setPage] = useState(1);

  const [voucherOpen, setVoucherOpen] = useState(false);
  const [detail, setDetail] = useState<TxEntry | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string; body: string; action: () => Promise<void>;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const qs = useCallback(
    (extra: Record<string, string> = {}) => {
      const p = new URLSearchParams({ ...extra });
      if (from) p.set("from", from);
      if (to) p.set("to", to);
      if (search.trim()) p.set("search", search.trim());
      return p.toString();
    },
    [from, to, search],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [h, b] = await Promise.all([
        apiGet<{
          heads: Head[];
          branches?: { id: string; name: string }[];
          bound_branch_id?: string | null;
          main_branch_id?: string | null;
          is_owner?: boolean;
        }>("/api/retail/accounts/heads"),
        apiGet<{ banks: Bank[]; bank_balances?: BankBalanceRow[] }>("/api/retail/banks").catch((): { banks: Bank[]; bank_balances?: BankBalanceRow[] } => ({ banks: [] })),
      ]);
      setHeads(h.heads ?? []);
      setBranches(h.branches ?? []);
      setBoundBranchId(h.bound_branch_id ?? null);
      setMainBranchId(h.main_branch_id ?? null);
      setIsOwner(h.is_owner === true);
      setBanks((b.banks ?? []).filter((x) => x.is_active !== false));
      setBankBalances(b.bank_balances ?? []);
      {
        const d = await apiGet<{
          entries: TxEntry[]; total_entries: number;
          total_debit_paisa: number; total_credit_paisa: number;
        }>(`/api/retail/accounts/transactions?${qs({ page: String(page) })}`);
        setEntries(d.entries ?? []);
        setTxTotals({
          entries: d.total_entries,
          debit: d.total_debit_paisa,
          credit: d.total_credit_paisa,
        });
      }
      setError(null);
    } catch (e) {
      setError(errorText(e, "Accounts could not be loaded"));
    } finally {
      setLoading(false);
    }
  }, [qs, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      setNotice(ok);
      setError(null);
      await load();
    } catch (e) {
      setError(errorText(e, "Action failed"));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };


  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6">
      <PageHeader
        title="Accounts"
        subtitle="Account Transactions — every posting in one place"
        back="sidebar"
        tone="light"
        actions={
          <div className="flex flex-wrap gap-2">
            <button className={btnCls} onClick={() => setVoucherOpen(true)}>
              + New Voucher
            </button>
          </div>
        }
      />

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-emerald-200">
          {notice}
        </div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard
            label={`Entries (${LEDGER_RANGE_LABELS[range as LedgerRange]})`}
            value={String(txTotals.entries)}
            sub={from && to ? `${from} to ${to}` : "All dates"}
            icon={<span>Rs</span>}
          />
      </div>

      {/* Bank & Card balances (owner Dec 24, 2026: the old
          one-line chips read unclear — "Card Bank Card balance
          13867 dikh raha lekin clearly nahi"). Each channel is
          its own card: what came in, what went out, and the
          balance big. Card money and Bank Transfer money are
          never merged into one figure. */}
      {bankBalances.length > 0 && (
        <div className="mb-5">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted">
            Bank &amp; Card Balances — all time
          </p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {bankBalances.map((row) => (
              <div
                key={`${row.bank_id ?? "unassigned"}-${row.channel}`}
                className={`rounded-2xl border border-line border-t-4 bg-panel px-4 py-3.5 shadow-lg ${
                  row.channel === "card" ? "border-t-violet-500" : "border-t-emerald-500"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-bold text-ink">
                    {row.bank_name}
                  </p>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      row.channel === "card"
                        ? "bg-violet-500/15 text-violet-600"
                        : "bg-emerald-500/12 text-emerald-600"
                    }`}
                  >
                    {row.channel === "card" ? "Card" : "Bank Transfer"}
                  </span>
                </div>
                <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-ink">
                  {formatPaisa(row.balance_paisa)}
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  Received{" "}
                  <span className="font-bold text-emerald-600">
                    +{formatPaisa(row.in_paisa)}
                  </span>{" "}
                  · Paid out{" "}
                  <span className="font-bold text-red-500">
                    −{formatPaisa(row.out_paisa)}
                  </span>
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      <Card title="Filters">
        <div className="mb-3">
          <LedgerRangeFilter
            range={range as LedgerRange}
            onChange={(r) => { setRange(r as AccountsRange); setPage(1); }}
            customFrom={customFrom}
            customTo={customTo}
            onCustomChange={(f, t) => { setCustomFrom(f); setCustomTo(t); setPage(1); }}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <Field label="Search">
              <input
                className={inputCls}
                placeholder="Name, narration, code…"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              />
            </Field>
          </div>
          <SafeDownloadButton
            className={btnGhostCls}
            url={`/api/retail/accounts/transactions?${qs({ format: "csv" })}`}
            requiredPermissions={["accounts_view"]}
          >
            Download CSV
          </SafeDownloadButton>
        </div>
      </Card>

      {loading ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : (
        <TransactionsTable
          entries={entries}
          totals={txTotals}
          page={page}
          setPage={setPage}
          onDetail={setDetail}
          onReverse={(e) =>
            setConfirm({
              title: "Reverse this transaction?",
              body: `${fmtDate(e.entry_date)} — ${displayMemo(e.memo) ?? SOURCE_LABELS[e.source] ?? e.source} — ${formatPaisa(e.total_paisa)}. A mirror entry will be posted; the original stays.`,
              action: () =>
                act(
                  async () => { await apiPost(`/api/retail/accounts/transactions/${e.id}/reverse`, {}); },
                  "Transaction reversed.",
                ),
            })
          }
        />
      )}

      <p className="mt-4 text-sm text-muted">
        Balances are journal balances — every expense, payroll, cash
        short/extra, bank and manual posting lands here. Counter sales
        profit stays in Reports (A-01), so nothing is double-counted.
      </p>

      {voucherOpen && (
        <VoucherModal
          heads={heads.filter((h) => h.is_active)}
          branches={branches}
          banks={banks.filter((b) => !b.is_card_bank)}
          boundBranchId={boundBranchId}
          mainBranchId={mainBranchId}
          isOwner={isOwner}
          busy={busy}
          onClose={() => setVoucherOpen(false)}
          onSave={(body) =>
            act(async () => {
              await apiPost("/api/retail/accounts/transactions", body);
              setVoucherOpen(false);
            }, "Voucher posted.")
          }
        />
      )}
      {detail && (
        <Modal title="Transaction Detail" onClose={() => setDetail(null)}>
          <p className="mb-1 text-ink2">
            {fmtDate(detail.entry_date)} · {SOURCE_LABELS[detail.source] ?? detail.source}
            {detail.branch_name ? ` · ${detail.branch_name}` : ""}
            {detail.posted_by_name ? ` · ${detail.posted_by_name}` : ""}
          </p>
          <p className="mb-4 text-muted">{displayMemo(detail.memo) ?? "—"}</p>
          <table className="w-full">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Account Head</th>
                <th className={thNumCls}>Debit</th>
                <th className={thNumCls}>Credit</th>
              </tr>
            </thead>
            <tbody>
              {detail.lines.map((l, i) => (
                <tr key={i} className={trCls}>
                  <td className={tdCls}>{l.account_code} — {l.account_name}</td>
                  <td className={tdNumCls}>{l.debit_paisa ? formatPaisa(l.debit_paisa) : "—"}<CashFlowBadge direction={cashFlowOfJournalLine(l.account_code, l.debit_paisa, l.credit_paisa) === "in" ? "in" : null} /></td>
                  <td className={tdNumCls}>{l.credit_paisa ? formatPaisa(l.credit_paisa) : "—"}<CashFlowBadge direction={cashFlowOfJournalLine(l.account_code, l.debit_paisa, l.credit_paisa) === "out" ? "out" : null} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
      {confirm && (
        <Modal title={confirm.title} onClose={() => setConfirm(null)}>
          <p className="mb-5 text-ink2">{confirm.body}</p>
          <div className="flex justify-end gap-2">
            <button className={btnGhostCls} onClick={() => setConfirm(null)}>Cancel</button>
            <button
              className={btnCls}
              disabled={busy}
              autoFocus
              onClick={() => void confirm.action()}
            >
              Yes, Confirm
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({
  title, children, onClose,
}: {
  title: string; children: React.ReactNode; onClose: () => void;
}) {
  useEscapeClose(true, onClose);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-[640px] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-ink">{title}</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}

function TransactionsTable({
  entries, totals, page, setPage, onDetail, onReverse,
}: {
  entries: TxEntry[];
  totals: { entries: number; debit: number; credit: number };
  page: number;
  setPage: (p: number) => void;
  onDetail: (e: TxEntry) => void;
  onReverse: (e: TxEntry) => void;
}) {
  if (!entries.length) return <EmptyNote>No transactions in this range. Pick another date chip above — Today, This Month or All Time.</EmptyNote>;
  const rowsPaging = usePagedRows(entries ?? []);
  return (
    <section className="panel-sheen overflow-hidden rounded-2xl border border-line bg-panel shadow-lg">
      <div className={tableWrapCls}>
        <table className="w-full">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Date</th>
              <th className={thCls}>Narration</th>
              <th className={thCls}>Accounts</th>
              <th className={thNumCls}>Debit</th>
              <th className={thNumCls}>Credit</th>
              <th className={thCls}>Branch</th>
              <th className={thCls}>By</th>
              <th className={thCls}>Action</th>
            </tr>
          </thead>
          <tbody>
            {rowsPaging.paged.map((e) => (
              <tr key={e.id} className={trCls}>
                <td className={tdCls}>{fmtDate(e.entry_date)}</td>
                <td className={tdCls}>
                  <div className="font-medium text-ink">{displayMemo(e.memo) ?? SOURCE_LABELS[e.source] ?? e.source}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span>{entryDisplay(e.source, e.memo, e.lines).sourceLabel}</span>
                    {entryDisplay(e.source, e.memo, e.lines).methodLabel && (
                      <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-bold text-sky-300">
                        {entryDisplay(e.source, e.memo, e.lines).methodLabel}
                      </span>
                    )}
                    {e.is_reversed ? <span>· Reversed</span> : null}
                    {e.reverses_entry_id ? <span>· Reversal entry</span> : null}
                  </div>
                </td>
                <td className={tdCls}>
                  {e.lines.map((l, i) => (
                    <div key={i} className="text-sm">
                      {l.debit_paisa ? "Dr" : "Cr"} {l.account_code} {l.account_name}
                      <CashFlowBadge direction={cashFlowOfJournalLine(l.account_code, l.debit_paisa, l.credit_paisa)} />
                    </div>
                  ))}
                </td>
                <td className={tdNumCls}>{formatPaisa(e.total_paisa)}</td>
                <td className={tdNumCls}>{formatPaisa(e.total_paisa)}</td>
                <td className={tdCls}>{e.branch_name ?? "All"}</td>
                <td className={tdCls}>{e.posted_by_name ?? "—"}</td>
                <td className={tdCls}>
                  <div className="flex gap-1">
                    <button className={btnGhostCls} onClick={() => onDetail(e)}>View</button>
                    {!e.is_reversed && e.source !== "reversal" && (
                      <button className={btnDangerCls} onClick={() => onReverse(e)}>Reverse</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line font-semibold">
              <td className={tdCls} colSpan={3}>Total ({totals.entries} entries)</td>
              <td className={tdNumCls}>{formatPaisa(totals.debit)}</td>
              <td className={tdNumCls}>{formatPaisa(totals.credit)}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
      {rowsPaging.pager}
      </div>
      <div className="flex items-center justify-between p-3">
        <button className={btnGhostCls} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Previous</button>
        <span className="text-sm text-muted">Page {page}</span>
        <button className={btnGhostCls} disabled={entries.length < 50} onClick={() => setPage(page + 1)}>Next →</button>
      </div>
    </section>
  );
}

function VoucherModal({
  heads, branches, banks, boundBranchId, mainBranchId, isOwner, busy, onClose, onSave,
}: {
  heads: Head[];
  branches: { id: string; name: string }[];
  banks: Bank[];
  boundBranchId: string | null;
  mainBranchId: string | null;
  isOwner: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [date, setDate] = useState(shiftToday());
  const [memo, setMemo] = useState("");
  // (228) Branch lazmi: default = header current branch (owner),
  // staff apni bound branch. Voucher kabhi branch-less nahi jata.
  const [branchId, setBranchId] = useState<string>(() => {
    if (!isOwner && boundBranchId) return boundBranchId;
    const stored = readStoredRetailBranch();
    if (stored && branches.some((b) => b.id === stored)) return stored;
    return mainBranchId ?? branches[0]?.id ?? "";
  });
  const [bankId, setBankId] = useState<string>(banks[0]?.id ?? "");
  const bankHeadId = heads.find((h) => h.code === "1040")?.id ?? heads[0]?.id ?? "";
  const cashHeadId = heads.find((h) => h.code === "1000")?.id ?? heads[1]?.id ?? "";
  const [lines, setLines] = useState([
    { accountId: bankHeadId, debit: "", credit: "" },
    { accountId: cashHeadId, debit: "", credit: "" },
  ]);
  const dr = lines.reduce((a, l) => a + (Number(l.debit) || 0), 0);
  const cr = lines.reduce((a, l) => a + (Number(l.credit) || 0), 0);
  const balanced = dr > 0 && dr === cr;
  return (
    <Modal title="New Journal Voucher" onClose={onClose}>
      {/* (Dec 10, owner) Small hint line so the voucher is never
          confusing: what it is for, with the drawer-to-bank example. */}
      <p className="mb-3 rounded-xl border border-line bg-raised/40 px-3 py-2 text-xs leading-relaxed text-muted">
        For a money move that has no bill.{" "}
        <span className="font-semibold text-ink">Debit = money out (to the head it went to), Credit = money in (from the head it came from)</span>{" "}
        — both sides must be equal. The right way to deposit drawer cash to the bank:{" "}
        <span className="font-semibold text-ink">Debit Bank (1040), Credit Cash (1000)</span>,
        then select the bank — drawer, bank balance and Shift Close will all tie.
        Record one deposit only once — <span className="font-semibold text-ink">either by voucher or by Till Cash → Bank Deposit</span>,
        never both, or it will count twice.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date">
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Narration">
          <input className={inputCls} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. Rent paid" autoFocus />
        </Field>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Field label="Branch">
          <select
            className={selectCls}
            value={branchId}
            disabled={!isOwner}
            onChange={(e) => setBranchId(e.target.value)}
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </Field>
        {lines.some((l) => l.accountId === bankHeadId && Number(l.debit) > 0) &&
        lines.some((l) => l.accountId === cashHeadId && Number(l.credit) > 0) ? (
          <Field label="Bank (which bank received the deposit)">
            <select
              className={selectCls}
              value={bankId}
              onChange={(e) => setBankId(e.target.value)}
            >
              {banks.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </Field>
        ) : (
          <div />
        )}
      </div>
      <div className="mt-4 space-y-2">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[1fr_110px_110px_36px] gap-2">
            <select
              className={selectCls}
              value={l.accountId}
              onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, accountId: e.target.value } : x)))}
            >
              {heads.map((h) => (
                <option key={h.id} value={h.id}>{h.code} — {h.name}</option>
              ))}
            </select>
            <input className={inputCls} inputMode="decimal" placeholder="Debit" value={l.debit}
              onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, debit: e.target.value, credit: "" } : x)))} />
            <input className={inputCls} inputMode="decimal" placeholder="Credit" value={l.credit}
              onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, credit: e.target.value, debit: "" } : x)))} />
            <button className={btnGhostCls} disabled={lines.length <= 2}
              onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
      </div>
      <button className={`${btnGhostCls} mt-3`} onClick={() => setLines([...lines, { accountId: heads[0]?.id ?? "", debit: "", credit: "" }])}>
        + Add Line
      </button>
      <p className={`mt-3 font-medium ${balanced ? "text-emerald-300" : "text-red-300"}`}>
        Debit {formatPaisa(Math.round(dr * 100))} · Credit {formatPaisa(Math.round(cr * 100))}
        {balanced ? " · Balanced" : " · Not balanced"}
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button className={btnGhostCls} onClick={onClose}>Cancel</button>
        <button
          className={btnCls}
          disabled={busy || !balanced}
          onClick={() =>
            onSave({
              date,
              memo,
              branchId: branchId || undefined,
              bankId: bankId || undefined,
              lines: lines.map((l) => ({
                accountId: l.accountId,
                debit: Number(l.debit) || 0,
                credit: Number(l.credit) || 0,
              })),
            })
          }
        >
          Post Voucher
        </button>
      </div>
    </Modal>
  );
}

