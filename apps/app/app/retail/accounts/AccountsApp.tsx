"use client";

// Retail Accounts (owner Dec 9, 2026 — Nimbus screenshot: Accounts →
// Account Transactions / Account Heads / Customer Receipt /
// Supplier Payment, "ham asa krna hai yrrr or funtionality b").
// Premium, complete sense: one hisaab over the shared journal,
// branch lock respected server-side, owner/supervisor only.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet, apiPatch, apiPost, errorText } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  ACCOUNT_HEAD_TYPE_LABELS,
  ACCOUNT_HEAD_TYPES,
  SOURCE_LABELS,
} from "@/lib/retail-accounts";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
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
import { karachiMonthRange, karachiToday } from "../components/PremiumFilterBar";

export type AccountsTab =
  | "transactions"
  | "heads"
  | "customer-receipt"
  | "supplier-payment";

const TABS: { key: AccountsTab; label: string; href: string }[] = [
  { key: "transactions", label: "Account Transactions", href: "/retail/accounts/transactions" },
  { key: "heads", label: "Account Heads", href: "/retail/accounts/heads" },
  { key: "customer-receipt", label: "Customer Receipt", href: "/retail/accounts/customer-receipt" },
  { key: "supplier-payment", label: "Supplier Payment", href: "/retail/accounts/supplier-payment" },
];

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
interface Receipt {
  id: string; customer_id: string; customer_name: string;
  customer_phone: string | null; amount_paisa: number; note: string | null;
  created_at: string; created_by_name: string | null; is_reversed: boolean;
  payment_method?: string | null; bank_name?: string | null;
}
interface SupplierPayment {
  id: string; supplier_id: string; supplier_name: string;
  supplier_phone: string | null; amount_paisa: number; note: string | null;
  branch_name: string | null; created_at: string;
  created_by_name: string | null; is_reversed: boolean;
  payment_method?: string | null; bank_name?: string | null;
}
interface Bank { id: string; name: string; is_active?: boolean; is_card_bank?: boolean; balance_paisa?: number; card_balance_paisa?: number; bank_balance_paisa?: number }

const fmtDate = (iso: string) => String(iso).slice(0, 10);

export default function AccountsApp({ tab }: { tab: AccountsTab }) {
  const month = useMemo(() => karachiMonthRange(), []);
  const [from, setFrom] = useState(month.from);
  const [to, setTo] = useState(month.to);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [heads, setHeads] = useState<Head[]>([]);
  const [entries, setEntries] = useState<TxEntry[]>([]);
  const [txTotals, setTxTotals] = useState({ entries: 0, debit: 0, credit: 0 });
  const [page, setPage] = useState(1);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [payments, setPayments] = useState<SupplierPayment[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);

  const [voucherOpen, setVoucherOpen] = useState(false);
  const [headOpen, setHeadOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [detail, setDetail] = useState<TxEntry | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string; body: string; action: () => Promise<void>;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const qs = useCallback(
    (extra: Record<string, string> = {}) => {
      const p = new URLSearchParams({ from, to, ...extra });
      if (search.trim()) p.set("search", search.trim());
      return p.toString();
    },
    [from, to, search],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [h, b] = await Promise.all([
        apiGet<{ heads: Head[] }>("/api/retail/accounts/heads"),
        apiGet<{ banks: Bank[] }>("/api/retail/banks").catch(() => ({ banks: [] })),
      ]);
      setHeads(h.heads ?? []);
      setBanks((b.banks ?? []).filter((x) => x.is_active !== false));
      if (tab === "transactions") {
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
      } else if (tab === "customer-receipt") {
        const d = await apiGet<{ receipts: Receipt[] }>(
          `/api/retail/accounts/receipts?${qs()}`,
        );
        setReceipts(d.receipts ?? []);
      } else if (tab === "supplier-payment") {
        const d = await apiGet<{ payments: SupplierPayment[] }>(
          `/api/retail/accounts/supplier-payments?${qs()}`,
        );
        setPayments(d.payments ?? []);
      }
      setError(null);
    } catch (e) {
      setError(errorText(e, "Accounts could not be loaded"));
    } finally {
      setLoading(false);
    }
  }, [tab, qs, page]);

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

  const title = TABS.find((t) => t.key === tab)?.label ?? "Accounts";
  const receiptTotal = receipts.filter((r) => !r.is_reversed).reduce((a, r) => a + r.amount_paisa, 0);
  const paymentTotal = payments.filter((r) => !r.is_reversed).reduce((a, r) => a + r.amount_paisa, 0);
  const cashHead = heads.find((h) => h.code === "1000");
  const bankHead = heads.find((h) => h.code === "1040");
  const cardHead = heads.find((h) => h.code === "1010");

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6">
      <PageHeader
        title="Accounts"
        subtitle={`${title} — every posting in one place`}
        back="sidebar"
        tone="light"
        actions={
          <div className="flex flex-wrap gap-2">
            {tab === "transactions" && (
              <button className={btnCls} onClick={() => setVoucherOpen(true)}>
                + New Voucher
              </button>
            )}
            {tab === "heads" && (
              <button className={btnCls} onClick={() => setHeadOpen(true)}>
                + Add Account Head
              </button>
            )}
            {tab === "customer-receipt" && (
              <button className={btnCls} onClick={() => setReceiptOpen(true)}>
                + Receive Money
              </button>
            )}
            {tab === "supplier-payment" && (
              <button className={btnCls} onClick={() => setPaymentOpen(true)}>
                + Pay Supplier
              </button>
            )}
          </div>
        }
      />

      <nav aria-label="Accounts" className="mb-5 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            className={
              t.key === tab
                ? "rounded-xl bg-grad-primary px-4 py-2.5 font-medium text-white shadow-glow"
                : "rounded-xl border border-line bg-panel px-4 py-2.5 font-medium text-ink2 transition hover:bg-raised hover:text-ink"
            }
          >
            {t.label}
          </Link>
        ))}
      </nav>

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-emerald-200">
          {notice}
        </div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Cash (Journal)" value={formatPaisa(cashHead?.balance_paisa ?? 0)} sub="Account 1000 balance" icon={<span>Rs</span>} />
        <StatCard label="Card Clearing (Journal)" value={formatPaisa(cardHead?.balance_paisa ?? 0)} sub="Account 1010 — card money, separate" icon={<span>Rs</span>} />
        <StatCard label="Bank (Journal)" value={formatPaisa(bankHead?.balance_paisa ?? 0)} sub="Account 1040 — bank money, separate" icon={<span>Rs</span>} />
        <StatCard
          label={tab === "supplier-payment" ? "Paid (Shown)" : tab === "customer-receipt" ? "Received (Shown)" : "Entries (Shown)"}
          value={tab === "supplier-payment" ? formatPaisa(paymentTotal) : tab === "customer-receipt" ? formatPaisa(receiptTotal) : String(txTotals.entries)}
          sub={`${from} to ${to}`}
          icon={<span>Rs</span>}
        />
        <StatCard label="Account Heads" value={String(heads.filter((h) => h.is_active).length)} sub="Active heads in chart" icon={<span>#</span>} />
      </div>

      {banks.length > 0 && (
        <div className="mb-5 flex flex-wrap gap-2">
          {banks.map((b) => (
            <span
              key={b.id}
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-bold text-emerald-600"
            >
              {b.name} ({b.is_card_bank ? "Card" : "Bank"}) balance: {formatPaisa(b.balance_paisa ?? 0)}
            </span>
          ))}
        </div>
      )}

      <Card title="Filters">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From">
            <input type="date" className={inputCls} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          </Field>
          <Field label="To">
            <input type="date" className={inputCls} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </Field>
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
          <a
            className={btnGhostCls}
            href={
              tab === "transactions"
                ? `/api/retail/accounts/transactions?${qs({ format: "csv" })}`
                : tab === "heads"
                  ? "/api/retail/accounts/heads?format=csv"
                  : tab === "customer-receipt"
                    ? `/api/retail/accounts/receipts?${qs({ format: "csv" })}`
                    : `/api/retail/accounts/supplier-payments?${qs({ format: "csv" })}`
            }
          >
            Download CSV
          </a>
        </div>
      </Card>

      {loading ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : tab === "transactions" ? (
        <TransactionsTable
          entries={entries}
          totals={txTotals}
          page={page}
          setPage={setPage}
          onDetail={setDetail}
          onReverse={(e) =>
            setConfirm({
              title: "Reverse this transaction?",
              body: `${fmtDate(e.entry_date)} — ${e.memo ?? SOURCE_LABELS[e.source] ?? e.source} — ${formatPaisa(e.total_paisa)}. A mirror entry will be posted; the original stays.`,
              action: () =>
                act(
                  async () => { await apiPost(`/api/retail/accounts/transactions/${e.id}/reverse`, {}); },
                  "Transaction reversed.",
                ),
            })
          }
        />
      ) : tab === "heads" ? (
        <HeadsTable
          heads={heads}
          search={search}
          onToggle={(h) =>
            setConfirm({
              title: h.is_active ? "Deactivate this head?" : "Activate this head?",
              body: `${h.code} ${h.name}${h.is_system ? " (system head)" : ""}`,
              action: () =>
                act(
                  async () => { await apiPatch(`/api/retail/accounts/heads/${h.id}`, { isActive: !h.is_active }); },
                  h.is_active ? "Head deactivated." : "Head activated.",
                ),
            })
          }
          onRename={(h, name) =>
            act(
              async () => { await apiPatch(`/api/retail/accounts/heads/${h.id}`, { name }); },
              "Head renamed.",
            )
          }
        />
      ) : tab === "customer-receipt" ? (
        <ReceiptsTable
          receipts={receipts}
          onReverse={(r) =>
            setConfirm({
              title: "Reverse this receipt?",
              body: `${r.customer_name} — ${formatPaisa(r.amount_paisa)}. The customer's outstanding will go back up by this amount.`,
              action: () =>
                act(
                  async () => { await apiPost(`/api/retail/accounts/receipts/${r.id}/reverse`, {}); },
                  "Receipt reversed.",
                ),
            })
          }
        />
      ) : (
        <PaymentsTable
          payments={payments}
          onReverse={(r) =>
            setConfirm({
              title: "Reverse this supplier payment?",
              body: `${r.supplier_name} — ${formatPaisa(r.amount_paisa)}. The supplier payable will go back up by this amount.`,
              action: () =>
                act(
                  async () => { await apiPost(`/api/retail/accounts/supplier-payments/${r.id}/reverse`, {}); },
                  "Supplier payment reversed.",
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
      {headOpen && (
        <HeadModal
          busy={busy}
          onClose={() => setHeadOpen(false)}
          onSave={(body) =>
            act(async () => {
              await apiPost("/api/retail/accounts/heads", body);
              setHeadOpen(false);
            }, "Account head added.")
          }
        />
      )}
      {receiptOpen && (
        <ReceiptModal
          banks={banks}
          busy={busy}
          onClose={() => setReceiptOpen(false)}
          onSave={(customerId, body) =>
            act(async () => {
              await apiPost(`/api/retail/credit/${customerId}/payments`, body);
              setReceiptOpen(false);
            }, "Receipt recorded — customer balance and accounts updated.")
          }
        />
      )}
      {paymentOpen && (
        <PaymentModal
          banks={banks}
          busy={busy}
          onClose={() => setPaymentOpen(false)}
          onSave={(supplierId, body) =>
            act(async () => {
              await apiPost(`/api/retail/ledgers/suppliers/${supplierId}/payments`, body);
              setPaymentOpen(false);
            }, "Supplier payment recorded — supplier balance and accounts updated.")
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
          <p className="mb-4 text-muted">{detail.memo ?? "—"}</p>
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
                  <td className={tdNumCls}>{l.debit_paisa ? formatPaisa(l.debit_paisa) : "—"}</td>
                  <td className={tdNumCls}>{l.credit_paisa ? formatPaisa(l.credit_paisa) : "—"}</td>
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
  if (!entries.length) return <EmptyNote>No transactions in this range.</EmptyNote>;
  return (
    <section className="panel-sheen overflow-hidden rounded-2xl border border-line bg-panel shadow-lg">
      <div className={tableWrapCls}>
        <table className="w-full">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Date</th>
              <th className={thCls}>Narration</th>
              <th className={thCls}>Account Heads</th>
              <th className={thNumCls}>Debit</th>
              <th className={thNumCls}>Credit</th>
              <th className={thCls}>Branch</th>
              <th className={thCls}>By</th>
              <th className={thCls}>Action</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className={trCls}>
                <td className={tdCls}>{fmtDate(e.entry_date)}</td>
                <td className={tdCls}>
                  <div className="font-medium text-ink">{e.memo ?? SOURCE_LABELS[e.source] ?? e.source}</div>
                  <div className="text-xs text-muted">
                    {SOURCE_LABELS[e.source] ?? e.source}
                    {e.is_reversed ? " · Reversed" : ""}
                    {e.reverses_entry_id ? " · Reversal entry" : ""}
                  </div>
                </td>
                <td className={tdCls}>
                  {e.lines.map((l, i) => (
                    <div key={i} className="text-sm">
                      {l.debit_paisa ? "Dr" : "Cr"} {l.account_code} {l.account_name}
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
      </div>
      <div className="flex items-center justify-between p-3">
        <button className={btnGhostCls} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Previous</button>
        <span className="text-sm text-muted">Page {page}</span>
        <button className={btnGhostCls} disabled={entries.length < 50} onClick={() => setPage(page + 1)}>Next →</button>
      </div>
    </section>
  );
}

function HeadsTable({
  heads, search, onToggle, onRename,
}: {
  heads: Head[];
  search: string;
  onToggle: (h: Head) => void;
  onRename: (h: Head, name: string) => void;
}) {
  const [type, setType] = useState("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const rows = heads.filter(
    (h) =>
      (type === "all" || h.type === type) &&
      (!search.trim() ||
        `${h.code} ${h.name}`.toLowerCase().includes(search.trim().toLowerCase())),
  );
  return (
    <section className="panel-sheen overflow-hidden rounded-2xl border border-line bg-panel shadow-lg">
      <div className="flex flex-wrap gap-2 p-4">
        {["all", ...ACCOUNT_HEAD_TYPES].map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={type === t ? "rounded-xl bg-grad-primary px-3 py-2 font-medium text-white" : btnGhostCls}
          >
            {t === "all" ? "All Heads" : ACCOUNT_HEAD_TYPE_LABELS[t as keyof typeof ACCOUNT_HEAD_TYPE_LABELS]}
          </button>
        ))}
      </div>
      <div className={tableWrapCls}>
        <table className="w-full">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Code</th>
              <th className={thCls}>Account Head</th>
              <th className={thCls}>Type</th>
              <th className={thNumCls}>Debit</th>
              <th className={thNumCls}>Credit</th>
              <th className={thNumCls}>Balance</th>
              <th className={thCls}>Status</th>
              <th className={thCls}>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.id} className={trCls}>
                <td className={tdCls}>{h.code}</td>
                <td className={tdCls}>
                  {editing === h.id ? (
                    <span className="flex gap-1">
                      <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
                      <button className={btnCls} onClick={() => { onRename(h, name); setEditing(null); }}>Save</button>
                    </span>
                  ) : (
                    <span className="font-medium text-ink">{h.name}{h.is_system ? " · System" : ""}</span>
                  )}
                </td>
                <td className={tdCls}>{ACCOUNT_HEAD_TYPE_LABELS[h.type as keyof typeof ACCOUNT_HEAD_TYPE_LABELS] ?? h.type}</td>
                <td className={tdNumCls}>{formatPaisa(h.debit_paisa)}</td>
                <td className={tdNumCls}>{formatPaisa(h.credit_paisa)}</td>
                <td className={tdNumCls}><strong>{formatPaisa(h.balance_paisa)}</strong></td>
                <td className={tdCls}>{h.is_active ? <Pill>Active</Pill> : <Pill>Inactive</Pill>}</td>
                <td className={tdCls}>
                  <div className="flex gap-1">
                    <button className={btnGhostCls} onClick={() => { setEditing(h.id); setName(h.name); }}>Rename</button>
                    {!h.is_system && (
                      <button className={h.is_active ? btnDangerCls : btnGhostCls} onClick={() => onToggle(h)}>
                        {h.is_active ? "Deactivate" : "Activate"}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <EmptyNote>No account heads match.</EmptyNote>}
    </section>
  );
}

function ReceiptsTable({
  receipts, onReverse,
}: {
  receipts: Receipt[];
  onReverse: (r: Receipt) => void;
}) {
  if (!receipts.length) return <EmptyNote>No customer receipts in this range.</EmptyNote>;
  return (
    <section className="panel-sheen overflow-hidden rounded-2xl border border-line bg-panel shadow-lg">
      <div className={tableWrapCls}>
        <table className="w-full">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Date</th>
              <th className={thCls}>Customer</th>
              <th className={thNumCls}>Amount Received</th>
              <th className={thCls}>Note</th>
              <th className={thCls}>Received By</th>
              <th className={thCls}>Action</th>
            </tr>
          </thead>
          <tbody>
            {receipts.map((r) => (
              <tr key={r.id} className={trCls}>
                <td className={tdCls}>{fmtDate(r.created_at)}</td>
                <td className={tdCls}>
                  <div className="font-medium text-ink">{r.customer_name}</div>
                  <div className="text-xs text-muted">{r.customer_phone ?? ""}{r.is_reversed ? " · Reversed" : ""}</div>
                </td>
                <td className={tdNumCls}>{formatPaisa(r.amount_paisa)}</td>
                <td className={tdCls}>{[r.payment_method, r.bank_name, r.note].filter(Boolean).join(" · ") || "—"}</td>
                <td className={tdCls}>{r.created_by_name ?? "—"}</td>
                <td className={tdCls}>
                  <div className="flex gap-1">
                    <button className={btnGhostCls} onClick={() => printSlip("Customer Receipt", r.customer_name, r.amount_paisa, r.note, r.created_at)}>Print</button>
                    {!r.is_reversed && (
                      <button className={btnDangerCls} onClick={() => onReverse(r)}>Reverse</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PaymentsTable({
  payments, onReverse,
}: {
  payments: SupplierPayment[];
  onReverse: (r: SupplierPayment) => void;
}) {
  if (!payments.length) return <EmptyNote>No supplier payments in this range.</EmptyNote>;
  return (
    <section className="panel-sheen overflow-hidden rounded-2xl border border-line bg-panel shadow-lg">
      <div className={tableWrapCls}>
        <table className="w-full">
          <thead className={theadCls}>
            <tr>
              <th className={thCls}>Date</th>
              <th className={thCls}>Supplier</th>
              <th className={thNumCls}>Amount Paid</th>
              <th className={thCls}>Branch</th>
              <th className={thCls}>Note</th>
              <th className={thCls}>Paid By</th>
              <th className={thCls}>Action</th>
            </tr>
          </thead>
          <tbody>
            {payments.map((r) => (
              <tr key={r.id} className={trCls}>
                <td className={tdCls}>{fmtDate(r.created_at)}</td>
                <td className={tdCls}>
                  <div className="font-medium text-ink">{r.supplier_name}</div>
                  <div className="text-xs text-muted">{r.supplier_phone ?? ""}{r.is_reversed ? " · Reversed" : ""}</div>
                </td>
                <td className={tdNumCls}>{formatPaisa(r.amount_paisa)}</td>
                <td className={tdCls}>{r.branch_name ?? "All"}</td>
                <td className={tdCls}>{[r.payment_method, r.bank_name, r.note].filter(Boolean).join(" · ") || "—"}</td>
                <td className={tdCls}>{r.created_by_name ?? "—"}</td>
                <td className={tdCls}>
                  <div className="flex gap-1">
                    <button className={btnGhostCls} onClick={() => printSlip("Supplier Payment", r.supplier_name, r.amount_paisa, r.note, r.created_at)}>Print</button>
                    {!r.is_reversed && (
                      <button className={btnDangerCls} onClick={() => onReverse(r)}>Reverse</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function printSlip(title: string, name: string, paisa: number, note: string | null, at: string) {
  const w = window.open("", "_blank", "width=420,height=560");
  if (!w) return;
  w.document.write(
    `<html><head><title>${title}</title><style>body{font-family:Arial,sans-serif;padding:24px;color:#111}h1{font-size:20px}.amt{font-size:28px;font-weight:700;margin:16px 0}</style></head><body>` +
      `<h1>${title}</h1><p>${name}</p><div class="amt">${formatPaisa(paisa)}</div>` +
      `<p>Date: ${fmtDate(at)}</p>${note ? `<p>${note}</p>` : ""}` +
      `<p>Powered by asanaipos.com</p><script>window.print()</script></body></html>`,
  );
  w.document.close();
}

function VoucherModal({
  heads, busy, onClose, onSave,
}: {
  heads: Head[];
  busy: boolean;
  onClose: () => void;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [date, setDate] = useState(karachiToday());
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState([
    { accountId: heads[0]?.id ?? "", debit: "", credit: "" },
    { accountId: heads[1]?.id ?? "", debit: "", credit: "" },
  ]);
  const dr = lines.reduce((a, l) => a + (Number(l.debit) || 0), 0);
  const cr = lines.reduce((a, l) => a + (Number(l.credit) || 0), 0);
  const balanced = dr > 0 && dr === cr;
  return (
    <Modal title="New Journal Voucher" onClose={onClose}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date">
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Narration">
          <input className={inputCls} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. Rent paid" autoFocus />
        </Field>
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

function HeadModal({
  busy, onClose, onSave,
}: {
  busy: boolean;
  onClose: () => void;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("expense");
  const [opening, setOpening] = useState("");
  return (
    <Modal title="Add Account Head" onClose={onClose}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code">
          <input className={inputCls} value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. 6100" autoFocus />
        </Field>
        <Field label="Type">
          <select className={selectCls} value={type} onChange={(e) => setType(e.target.value)}>
            {ACCOUNT_HEAD_TYPES.map((t) => (
              <option key={t} value={t}>{ACCOUNT_HEAD_TYPE_LABELS[t]}</option>
            ))}
          </select>
        </Field>
        <Field label="Name">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Transport Expense" />
        </Field>
        <Field label="Opening Balance (Rs)">
          <input className={inputCls} inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0" />
        </Field>
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <button className={btnGhostCls} onClick={onClose}>Cancel</button>
        <button className={btnCls} disabled={busy || !code.trim() || !name.trim()}
          onClick={() => onSave({ code, name, type, opening: Number(opening) || 0 })}>
          Add Head
        </button>
      </div>
    </Modal>
  );
}

function MoneyModal({
  title, partyLabel, parties, banks, busy, onClose, onSave,
}: {
  title: string;
  partyLabel: string;
  parties: { id: string; name: string; sub: string }[];
  banks: Bank[];
  busy: boolean;
  onClose: () => void;
  onSave: (partyId: string, body: Record<string, unknown>) => void;
}) {
  const [partyId, setPartyId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [bankId, setBankId] = useState(banks[0]?.id ?? "");
  const [date, setDate] = useState(karachiToday());
  const [note, setNote] = useState("");
  const party = parties.find((p) => p.id === partyId);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="grid grid-cols-2 gap-3">
        <Field label={partyLabel}>
          <select className={selectCls} value={partyId} onChange={(e) => setPartyId(e.target.value)} autoFocus>
            <option value="">Select…</option>
            {parties.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.sub}</option>
            ))}
          </select>
        </Field>
        <Field label="Amount (Rs)">
          <input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        </Field>
        <Field label="Method">
          <select className={selectCls} value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">Cash</option>
            <option value="bank_transfer">Bank Transfer</option>
            <option value="cheque">Cheque</option>
            <option value="jazzcash">JazzCash</option>
            <option value="easypaisa">EasyPaisa</option>
          </select>
        </Field>
        {(method === "bank_transfer" || method === "cheque") && (
          <Field label="Bank">
            <select className={selectCls} value={bankId} onChange={(e) => setBankId(e.target.value)}>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Date">
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Note">
          <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      {party && <p className="mt-3 text-sm text-muted">{party.name}: {party.sub}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button className={btnGhostCls} onClick={onClose}>Cancel</button>
        <button
          className={btnCls}
          disabled={busy || !partyId || !(Number(amount) > 0)}
          onClick={() =>
            onSave(partyId, {
              amount: Number(amount),
              method,
              bankId: method === "bank_transfer" || method === "cheque" ? bankId : undefined,
              date,
              note: note || undefined,
            })
          }
        >
          Save
        </button>
      </div>
    </Modal>
  );
}

function ReceiptModal(props: {
  banks: Bank[]; busy: boolean; onClose: () => void;
  onSave: (id: string, body: Record<string, unknown>) => void;
}) {
  const [parties, setParties] = useState<{ id: string; name: string; sub: string }[]>([]);
  useEffect(() => {
    apiGet<{ customers: { id: string; name: string; outstanding_paisa: number }[] }>("/api/retail/credit")
      .then((r) =>
        setParties(
          (r.customers ?? [])
            .filter((c) => c.outstanding_paisa > 0)
            .map((c) => ({ id: c.id, name: c.name, sub: `Outstanding ${formatPaisa(c.outstanding_paisa)}` })),
        ),
      )
      .catch(() => setParties([]));
  }, []);
  return <MoneyModal title="Customer Receipt — Receive Money" partyLabel="Customer" parties={parties} {...props} />;
}

function PaymentModal(props: {
  banks: Bank[]; busy: boolean; onClose: () => void;
  onSave: (id: string, body: Record<string, unknown>) => void;
}) {
  const [parties, setParties] = useState<{ id: string; name: string; sub: string }[]>([]);
  useEffect(() => {
    apiGet<{ rows: { id: string; name: string; is_linked: boolean; summary: { remainingBalancePaisa: number } }[] }>(
      "/api/retail/ledgers/suppliers",
    )
      .then((r) =>
        setParties(
          (r.rows ?? [])
            .filter((s) => s.is_linked && s.summary.remainingBalancePaisa > 0)
            .map((s) => ({ id: s.id, name: s.name, sub: `Payable ${formatPaisa(s.summary.remainingBalancePaisa)}` })),
        ),
      )
      .catch(() => setParties([]));
  }, []);
  return <MoneyModal title="Supplier Payment — Pay Supplier" partyLabel="Supplier" parties={parties} {...props} />;
}
