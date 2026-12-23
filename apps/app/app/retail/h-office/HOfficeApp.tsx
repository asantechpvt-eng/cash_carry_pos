"use client";

// Head Office ledger (owner Dec 10, 2026 ~19:19): head-office money
// in its own tab, same sense as the Supplier/Customer Ledger.
// Any name account can be made; till Head Office paid out and
// Receiving of Head Office type land in that account's ledger.
// This money does not change profit.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePagedRows } from "../components/PagedList";
import { apiGet, apiPatch, apiPost } from "@/lib/client";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { LedgerDebitCreditAmount } from "../ledgers/shared";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import {
  DialogCloseButton,
  ErrorBox,
  PageHeader,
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
  useEscapeClose,
} from "../../components/ui";

interface Account {
  id: string;
  name: string;
  phone: string | null;
  note: string | null;
  opening_balance_paisa: number;
  received_paisa: number;
  paid_out_paisa: number;
  balance_paisa: number;
}
interface Entry {
  id: string;
  date: string;
  type: "received" | "paid_out";
  source: string;
  method: string;
  bank_name: string | null;
  amount_paisa: number;
  balance_paisa: number;
  note: string | null;
  branch_name: string | null;
}
interface Bank {
  id: string;
  name: string;
  is_card_bank: boolean;
}

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const RANGES = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "week", label: "This Week" },
  { id: "month", label: "This Month" },
  { id: "all", label: "All Time" },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

function rangeBounds(range: RangeId): { from: string; to: string } {
  const today = todayKarachi();
  const d = new Date(`${today}T00:00:00Z`);
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  if (range === "today") return { from: today, to: today };
  if (range === "yesterday") {
    d.setUTCDate(d.getUTCDate() - 1);
    return { from: iso(d), to: iso(d) };
  }
  if (range === "week") {
    const day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day);
    return { from: iso(d), to: today };
  }
  if (range === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  return { from: "2000-01-01", to: today };
}

function methodWord(m: string): string {
  return m === "bank_transfer" ? "Bank Transfer" : m === "card" ? "Card" : m === "h_office" ? "Head Office" : "Cash";
}

// Ledger font-size view option (owner Dec 23, 2026): the reader picks
// Small / Normal / Large for the ledger table; the choice is kept on
// this PC only (same sense as the dark-mode choice), never synced.
const FONT_SIZES = [
  { id: "small", label: "Small", px: 12 },
  { id: "normal", label: "Normal", px: 14 },
  { id: "large", label: "Large", px: 16 },
] as const;
type FontSizeId = (typeof FONT_SIZES)[number]["id"];
const FONT_STORAGE_KEY = "ho-ledger-font-size";

function readStoredFontSize(): FontSizeId {
  try {
    const v = window.localStorage.getItem(FONT_STORAGE_KEY);
    return v === "small" || v === "large" ? v : "normal";
  } catch {
    return "normal";
  }
}

function moneyCls(paisa: number): string {
  return paisa < 0 ? "text-red-500" : "";
}

export default function HOfficeApp() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [range, setRange] = useState<RangeId>("all");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [accountModal, setAccountModal] = useState<Account | "new" | null>(null);
  const [moneyModal, setMoneyModal] = useState<"receive" | "pay" | null>(null);
  const [search, setSearch] = useState("");
  const [isOwner, setIsOwner] = useState(false);
  const [fontSize, setFontSize] = useState<FontSizeId>("normal");

  useEffect(() => {
    setFontSize(readStoredFontSize());
  }, []);

  const pickFontSize = (id: FontSizeId) => {
    setFontSize(id);
    try {
      window.localStorage.setItem(FONT_STORAGE_KEY, id);
    } catch {
      // Private mode etc. — the choice just does not persist.
    }
  };
  const fontPx = FONT_SIZES.find((f) => f.id === fontSize)?.px ?? 14;

  const branch = readStoredRetailBranch();
  const branchQs = branch ? `&branch=${encodeURIComponent(branch)}` : "";
  // "all" is a view selection, not a branch — a Receive/Pay Cash
  // movement must never carry it as branchId (owner Dec 23:
  // Receive Cash Rs 50,000 failed "branchId must be a valid id").
  // Null = the server resolves this session's own branch.
  const movementBranchId = branch && branch !== "all" ? branch : null;

  const load = useCallback(async () => {
    try {
      const { from, to } = rangeBounds(range);
      const qs = `?from=${from}&to=${to}${branchQs}${selectedId ? `&account=${selectedId}` : ""}`;
      const d = await apiGet<{
        accounts: Account[];
        banks: Bank[];
        detail: { entries: Entry[] } | null;
        is_owner?: boolean;
      }>(`/api/retail/h-office${qs}`);
      setIsOwner(d.is_owner === true);
      setAccounts(d.accounts ?? []);
      setBanks(d.banks ?? []);
      setEntries(d.detail?.entries ?? []);
      if (!selectedId && (d.accounts ?? []).length > 0) {
        setSelectedId(d.accounts[0].id);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [range, selectedId, branchQs]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = accounts.find((a) => a.id === selectedId) ?? null;
  const visible = accounts.filter((a) =>
    a.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const totalBalance = accounts.reduce((a, x) => a + x.balance_paisa, 0);
  const rangeReceived = entries
    .filter((e) => e.type === "received")
    .reduce((a, e) => a + e.amount_paisa, 0);
  const rangePaid = entries
    .filter((e) => e.type === "paid_out")
    .reduce((a, e) => a + e.amount_paisa, 0);

  const downloadCsv = () => {
    if (!selected) return;
    const lines = [
      `Head Office Ledger — ${selected.name}`,
      "Date,Description,Method,Debit (Rs),Credit (Rs),Balance (Rs),Note,Branch",
      ...entries.map((e) =>
        [
          e.date,
          `"${(`${e.type === "received" ? "Received" : "Paid Out"} — ${e.source}`).replace(/"/g, '""')}"`,
          methodWord(e.method) + (e.bank_name ? ` — ${e.bank_name}` : ""),
          e.type === "paid_out" ? (e.amount_paisa / 100).toFixed(2) : "",
          e.type === "received" ? (e.amount_paisa / 100).toFixed(2) : "",
          (Math.abs(e.balance_paisa) / 100).toFixed(2),
          `"${(e.note ?? "").replace(/"/g, '""')}"`,
          e.branch_name ?? "",
        ].join(","),
      ),
    ];
    const url = URL.createObjectURL(
      new Blob([lines.join("\n")], { type: "text/csv" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `h-office-${selected.name.replace(/\s+/g, "-").toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const rowsPaging = usePagedRows(entries ?? []);
  return (
    <div className="mx-auto max-w-[1400px] p-4">
      <PageHeader
        title="Head Office"
        subtitle="Head Office cash ledger · This cash does not change profit"
        actions={
          <>
            <Link href="/retail/reports?report=h-office" className={btnGhostCls}>
              Reports →
            </Link>
            {isOwner && (
              <button type="button" className={btnCls} onClick={() => setAccountModal("new")}>
                + Add Head Office Account
              </button>
            )}
          </>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p className="mb-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-900">
          {notice}
        </p>
      )}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-line bg-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Accounts</p>
          <p className="mt-1 text-2xl font-extrabold text-ink">{accounts.length}</p>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Total Balance</p>
          <p className={`mt-1 text-2xl font-extrabold text-ink ${moneyCls(totalBalance)}`}>
            {formatPaisa(totalBalance)}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Received</p>
          <p className="mt-1 text-2xl font-extrabold text-emerald-600">{formatPaisa(rangeReceived)}</p>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Paid Out</p>
          <p className="mt-1 text-2xl font-extrabold text-red-500">{formatPaisa(rangePaid)}</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[400px_1fr]">
        <section className="self-start rounded-2xl border border-line bg-panel p-4">
          <input
            className={inputCls}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search account name"
            aria-label="Search Head Office account"
          />
          <div className="mt-3 max-h-[62vh] space-y-2 overflow-y-auto pr-1">
            {visible.length === 0 && (
              <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">
                No Head Office account yet. The owner can add the first account here.
              </p>
            )}
            {visible.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setSelectedId(a.id)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition ${
                  a.id === selectedId
                    ? "border-emerald-500 bg-emerald-500/[0.08]"
                    : "border-line hover:border-emerald-400"
                }`}
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-ink">{a.name}</span>
                  {a.phone && <span className="block text-xs text-muted">{a.phone}</span>}
                </span>
                <span className={`shrink-0 font-bold text-ink ${moneyCls(a.balance_paisa)}`}>
                  {formatPaisa(a.balance_paisa)}
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="self-start rounded-2xl border border-line bg-panel p-4">
          {!selected ? (
            <p className="p-6 text-center text-sm text-muted">
              Select a Head Office account to see its ledger.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-extrabold text-ink">{selected.name}</h2>
                  <p className="text-sm text-muted">
                    Balance{" "}
                    <span className={`font-bold text-ink ${moneyCls(selected.balance_paisa)}`}>
                      {formatPaisa(selected.balance_paisa)}
                    </span>
                    {" · "}Received {formatPaisa(selected.received_paisa)}
                    {" · "}Paid Out {formatPaisa(selected.paid_out_paisa)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnCls} onClick={() => setMoneyModal("receive")}>
                    Receive Cash (into Head Office)
                  </button>
                  <button type="button" className={btnGhostCls} onClick={() => setMoneyModal("pay")}>
                    Pay Cash (from Head Office)
                  </button>
                  <button type="button" className={btnGhostCls} onClick={() => setAccountModal(selected)}>
                    Edit Account
                  </button>
                  <button type="button" className={btnGhostCls} onClick={downloadCsv}>
                    Download CSV
                  </button>
                  <button type="button" className={btnGhostCls} onClick={() => window.print()}>
                    Print Statement
                  </button>
                </div>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                Head Office is a separate ledger — not the owner&apos;s pocket.
                Receive Cash = cash received into this account from the drawer or bank
                (ledger Received, balance goes up). Pay Cash = cash paid out of this
                account into the drawer or bank (ledger Paid Out, balance goes down).
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Date range">
                  {RANGES.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={range === r.id}
                      onClick={() => setRange(r.id)}
                      className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${
                        range === r.id
                          ? "border-emerald-600 bg-emerald-600 text-white"
                          : "border-line text-muted hover:text-ink"
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2" role="group" aria-label="Ledger font size">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Font size
                  </span>
                  {FONT_SIZES.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={fontSize === f.id}
                      onClick={() => pickFontSize(f.id)}
                      className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${
                        fontSize === f.id
                          ? "border-emerald-600 bg-emerald-600 text-white"
                          : "border-line text-muted hover:text-ink"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium text-muted">
                <span>
                  <span className="font-extrabold text-red-500">Debit</span>
                  {" = paid out of Head Office, balance went down"}
                </span>
                <span>
                  <span className="font-extrabold text-emerald-600">Credit</span>
                  {" = received into Head Office, balance went up"}
                </span>
                <span>
                  <span className="font-extrabold text-ink">Balance — At Head Office</span>
                  {" = cash still held in this account"}
                </span>
              </p>
              <div className={`${tableWrapCls} mt-3 max-h-[62vh] overflow-y-auto`}>
                <table className="w-full" style={{ fontSize: fontPx }}>
                  <thead className={`${theadCls} sticky top-0 z-10 [&_th]:bg-inset`}>
                    <tr>
                      <th className={thCls}>Date</th>
                      <th className={thCls}>Description</th>
                      <th className={thNumCls}>Debit</th>
                      <th className={thNumCls}>Credit</th>
                      <th className={thNumCls}>Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.length === 0 && (
                      <tr className={trCls}>
                        <td className={tdCls} colSpan={5}>
                          No entry in this range yet.
                        </td>
                      </tr>
                    )}
                    {rowsPaging.paged.map((e) => (
                      <tr key={e.id} className={trCls}>
                        <td className={`${tdCls} whitespace-nowrap`}>{e.date}</td>
                        <td className={tdCls}>
                          <span className="block font-semibold text-ink">
                            {e.type === "received" ? "Received" : "Paid Out"} — {e.source}
                          </span>
                          <span className="block text-xs text-muted">
                            {methodWord(e.method)}
                            {e.bank_name ? ` — ${e.bank_name}` : ""}
                            {e.note ? ` · ${e.note}` : ""}
                            {e.branch_name ? ` · ${e.branch_name}` : ""}
                          </span>
                        </td>
                        <td className={tdNumCls}>
                          {e.type === "paid_out" ? (
                            <LedgerDebitCreditAmount side="debit" paisa={e.amount_paisa} bold />
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className={tdNumCls}>
                          {e.type === "received" ? (
                            <LedgerDebitCreditAmount side="credit" paisa={e.amount_paisa} bold />
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className={tdNumCls}>
                          <span
                            className={`block whitespace-nowrap font-extrabold ${
                              e.balance_paisa < 0 ? "text-red-500" : "text-ink"
                            }`}
                          >
                            {formatPaisa(Math.abs(e.balance_paisa))}
                          </span>
                          <span className="block text-xs text-muted">
                            {e.balance_paisa < 0 ? "Overdrawn" : "At Head Office"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {entries.length > 0 && (
                    <tfoot>
                      <tr className="border-t-2 border-line bg-inset/60 font-bold">
                        <td className={tdCls} colSpan={2}>
                          Total
                        </td>
                        <td className={tdNumCls}>
                          <LedgerDebitCreditAmount side="debit" paisa={rangePaid} bold />
                        </td>
                        <td className={tdNumCls}>
                          <LedgerDebitCreditAmount side="credit" paisa={rangeReceived} bold />
                        </td>
                        <td className={tdNumCls}>
                          <span
                            className={`block whitespace-nowrap font-extrabold ${
                              selected.balance_paisa < 0 ? "text-red-500" : "text-ink"
                            }`}
                          >
                            {formatPaisa(Math.abs(selected.balance_paisa))}
                          </span>
                          <span className="block text-xs font-medium text-muted">
                            {selected.balance_paisa < 0 ? "Overdrawn" : "At Head Office"}
                          </span>
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              {rowsPaging.pager}
              </div>
            </>
          )}
        </section>
      </div>

      {accountModal && (
        <AccountModal
          account={accountModal === "new" ? null : accountModal}
          onClose={() => setAccountModal(null)}
          onSaved={(msg, id) => {
            setAccountModal(null);
            setNotice(msg);
            if (id) setSelectedId(id);
            void load();
          }}
        />
      )}
      {moneyModal && selected && (
        <MoneyModal
          mode={moneyModal}
          account={selected}
          banks={banks}
          branchId={movementBranchId}
          onClose={() => setMoneyModal(null)}
          onSaved={(msg) => {
            setMoneyModal(null);
            setNotice(msg);
            void load();
          }}
        />
      )}
    </div>
  );
}

function ModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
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
        className="w-full max-w-[520px] rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">{title}</h2>
          <DialogCloseButton onClose={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}

function AccountModal({
  account,
  onClose,
  onSaved,
}: {
  account: Account | null;
  onClose: () => void;
  onSaved: (msg: string, id?: string) => void;
}) {
  const [name, setName] = useState(account?.name ?? "");
  const [phone, setPhone] = useState(account?.phone ?? "");
  const [note, setNote] = useState(account?.note ?? "");
  const [opening, setOpening] = useState(
    account ? String(account.opening_balance_paisa / 100) : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const openingPaisa = opening.trim() === "" ? 0 : rupeesToPaisa(opening);
      if (openingPaisa === null && opening.trim() !== "0") {
        setError("Opening balance must be a number");
        setBusy(false);
        return;
      }
      const body = {
        name: name.trim(),
        phone: phone.trim() || undefined,
        note: note.trim() || undefined,
        openingBalancePaisa: openingPaisa ?? 0,
      };
      const res = account
        ? await apiPatch<{ account: { id: string } }>("/api/retail/h-office", {
            id: account.id,
            ...body,
          })
        : await apiPost<{ account: { id: string } }>("/api/retail/h-office", body);
      onSaved(
        account
          ? `Head Office account ${name.trim()} updated.`
          : `Head Office account ${name.trim()} created.`,
        res.account.id,
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <ModalShell title={account ? "Edit Head Office Account" : "Add Head Office Account"} onClose={onClose}>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      <form
        className="space-y-3"
        onKeyDown={handleEnterToNextField}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="block text-sm font-medium text-ink2">
          Account Name *
          <input
            className={`${inputCls} mt-1`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Account name"
            maxLength={120}
            autoFocus
            aria-label="Account name"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm font-medium text-ink2">
            Phone (optional)
            <input
              className={`${inputCls} mt-1`}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Phone"
              aria-label="Phone"
            />
          </label>
          <label className="block text-sm font-medium text-ink2">
            Opening Balance (Rs)
            <input
              className={`${inputCls} mt-1`}
              value={opening}
              onChange={(e) => setOpening(e.target.value)}
              placeholder="0"
              inputMode="decimal"
              aria-label="Opening balance in rupees"
            />
          </label>
        </div>
        <label className="block text-sm font-medium text-ink2">
          Note (optional)
          <input
            className={`${inputCls} mt-1`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Any detail (optional)"
            maxLength={300}
            aria-label="Note"
          />
        </label>
        <div className="flex gap-2">
          <button type="submit" className={`${btnCls} h-10 flex-1`} disabled={!name.trim() || busy}>
            {busy ? "Saving…" : account ? "Save Account" : "Create Account"}
          </button>
          <button type="button" className={`${btnGhostCls} h-10`} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function MoneyModal({
  mode,
  account,
  banks,
  branchId,
  onClose,
  onSaved,
}: {
  mode: "receive" | "pay";
  account: Account;
  banks: Bank[];
  branchId: string | null;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayKarachi());
  const [method, setMethod] = useState<"cash" | "bank_transfer" | "card">("cash");
  const [bankId, setBankId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const transferBanks = banks.filter((b) => !b.is_card_bank);
  const amountPaisa = rupeesToPaisa(amount);
  const complete =
    amountPaisa !== null &&
    amountPaisa > 0 &&
    (method !== "bank_transfer" || bankId !== "" || transferBanks.length === 1);

  const save = async () => {
    if (!complete || busy || amountPaisa === null) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/retail/cash/movements", {
        // (Dec 11, owner correction) Receive Cash = cash INTO the
        // Head Office account (drawer down) — kind owner_cash_out.
        // Pay Cash = cash OUT of the Head Office account into the
        // drawer/bank — kind receiving. The success messages
        // below already said this; the kinds were backwards.
        kind: mode === "receive" ? "owner_cash_out" : "receiving",
        businessDate: date,
        branchId: branchId || undefined,
        amountPaisa,
        note: note.trim() || undefined,
        hOfficeAccountId: account.id,
        paymentMethod: method,
        bankId:
          method === "bank_transfer"
            ? bankId || transferBanks[0]?.id
            : undefined,
      });
      onSaved(
        mode === "receive"
          ? `Received ${formatPaisa(amountPaisa)} into Head Office — ${account.name}.`
          : `Paid ${formatPaisa(amountPaisa)} from Head Office — ${account.name}.`,
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={mode === "receive" ? `Receive Cash (into Head Office) — ${account.name}` : `Pay Cash (from Head Office) — ${account.name}`}
      onClose={onClose}
    >
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      <form
        className="space-y-3"
        onKeyDown={handleEnterToNextField}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm font-medium text-ink2">
            Amount (Rs) *
            <input
              className={`${inputCls} mt-1 text-base font-semibold`}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0"
              inputMode="decimal"
              autoFocus
              aria-label="Amount in rupees"
            />
          </label>
          <label className="block text-sm font-medium text-ink2">
            Date *
            <input
              type="date"
              className={`${inputCls} mt-1`}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-label="Date"
            />
          </label>
        </div>
        <div>
          <p className="mb-1 text-sm font-medium text-ink2">Payment method *</p>
          <div className="flex gap-1.5">
            {(
              [
                ["cash", "Cash"],
                ["bank_transfer", "Bank Transfer"],
                ["card", "Card"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={method === value}
                onClick={() => setMethod(value)}
                className={`h-9 flex-1 rounded-lg border px-2 text-[13px] font-semibold transition ${
                  method === value
                    ? "border-emerald-600 bg-emerald-600 text-white"
                    : "border-line bg-inset text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {method === "bank_transfer" && (
          <label className="block text-sm font-medium text-ink2">
            Bank *
            <select
              className={`${inputCls} mt-1`}
              value={bankId}
              onChange={(e) => setBankId(e.target.value)}
              aria-label="Bank"
            >
              <option value="">Select bank</option>
              {transferBanks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block text-sm font-medium text-ink2">
          Note (optional)
          <input
            className={`${inputCls} mt-1`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Any detail (optional)"
            maxLength={300}
            aria-label="Note"
          />
        </label>
        <p className="text-xs text-muted">
          {mode === "receive"
            ? `Cash received into ${account.name} from the drawer or bank. Cash leaves the drawer, Bank Transfer leaves the bank, Card leaves the Card Bank.`
            : `Cash paid out of ${account.name} into the drawer or bank. Cash goes into the drawer, Bank Transfer into the bank, Card into the Card Bank.`}{" "}
          This cash does not change profit.
        </p>
        <div className="flex gap-2">
          <button type="submit" className={`${btnCls} h-10 flex-1`} disabled={!complete || busy}>
            {busy ? "Saving…" : mode === "receive" ? "Save Receive Cash" : "Save Pay Cash"}
          </button>
          <button type="button" className={`${btnGhostCls} h-10`} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
