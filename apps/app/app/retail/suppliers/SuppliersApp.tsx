"use client";

// Retail Suppliers (Xona full-parity, Nov 2026) — /retail/suppliers.
// The supplier DIRECTORY Xona has — the supplier ledger is the
// money view (what the shop owes); this is the people view.
// Data source: the ONE `suppliers` master table, read through
// GET /api/retail/suppliers and written through POST on the same
// route (the inventory suppliers POST refuses retail tenants —
// its gate needs the "inventory" feature, forced off for retail).
// Each row shows its live balance to give (from the supplier
// ledger) and links to it. GRN free-text supplier names are NOT
// master rows: names that appear only on goods received notes
// are listed underneath, one click from becoming a real supplier.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { usePagedRows } from "../components/PagedList";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa } from "@/lib/money";
import {
  filterSuppliers,
  unlinkedSupplierNames,
  type RetailSupplierRow,
  type SupplierBalanceFilter,
  type SupplierLedgerDirectoryRow,
} from "@/lib/retail-suppliers";
import {
  FilterDateRange,
  FilterSelect,
  PremiumFilterBar,
} from "../components/PremiumFilterBar";
import { ExportButtons } from "../components/ReportSections";
import { PartyImportButton } from "../components/PartyImport";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  StatCard,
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
import { buildSupplierReminderMessage, waLink } from "@/lib/retail-whatsapp";
import { demoShopName, isDemoMode } from "@/lib/demo-mode";

interface PaymentDueRow {
  grn_id: string;
  grn_no: string;
  supplier_id: string | null;
  supplier_name: string;
  supplier_phone: string;
  due_date: string;
  days_until_due: number;
  overdue: boolean;
  grn_total_paisa: number;
  unpaid_paisa: number;
}

export default function SuppliersApp() {
  const [rows, setRows] = useState<RetailSupplierRow[] | null>(null);
  const [ledgerRows, setLedgerRows] = useState<SupplierLedgerDirectoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // (Nimbus-style filters, owner Dec 7, 2026) Payable balance and
  // added-on date range — the same filters the download carries,
  // so the file matches the screen.
  const [balanceFilter, setBalanceFilter] = useState<SupplierBalanceFilter>("all");
  const [addedRange, setAddedRange] = useState({ from: "", to: "" });

  // Add-supplier form (the fields POST /api/retail/suppliers takes).
  const [name, setName] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [ntn, setNtn] = useState("");
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  // Add supplier needs the Purchase tick (server 403s without
  // it); a counter with only Pay supplier views/searches here
  // and pays from Supplier Ledger (owner Dec 21, 2026).
  const [canAddSupplier, setCanAddSupplier] = useState(false);
  useEffect(() => {
    void fetch("/api/retail/roles/my-permissions")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const ticks: string[] = d?.permissions ?? d?.ticks ?? [];
        setCanAddSupplier(ticks.includes("purchase"));
      })
      .catch(() => {});
  }, []);

  // Supplier ageing (167, Phase 1) — how old the payable is, per
  // supplier. Buckets always sum to the ledger's remaining balance.
  const [ageingFor, setAgeingFor] = useState<string | null>(null);
  const [ageing, setAgeing] = useState<{
    buckets: { key: string; label: string; amountPaisa: number }[];
    total_paisa: number;
    remaining_balance_paisa: number;
    buckets_tie_to_ledger: boolean;
  } | null>(null);
  const [ageingError, setAgeingError] = useState<string | null>(null);

  async function toggleAgeing(supplierId: string) {
    if (ageingFor === supplierId) {
      setAgeingFor(null);
      setAgeing(null);
      return;
    }
    setAgeingFor(supplierId);
    setAgeing(null);
    setAgeingError(null);
    try {
      const res = await apiGet<{
        buckets: { key: string; label: string; amountPaisa: number }[];
        total_paisa: number;
        remaining_balance_paisa: number;
        buckets_tie_to_ledger: boolean;
      }>(`/api/retail/ledgers/suppliers/${supplierId}/ageing`);
      setAgeing(res);
    } catch (e) {
      setAgeingError((e as Error).message);
    }
  }

  // (T9 3.6) Payments due this week — posted GRNs with a due
  // date inside 7 days (overdue included) still carrying an
  // unpaid balance after FIFO settlement. Its own fetch: a
  // failure here must never blank the directory.
  const [paymentsDue, setPaymentsDue] = useState<{
    rows: PaymentDueRow[];
    count: number;
    total_unpaid_paisa: number;
    overdue_count: number;
    business_name: string | null;
  } | null>(null);
  const loadPaymentsDue = useCallback(async () => {
    try {
      const res = await apiGet<{
        rows: PaymentDueRow[];
        count: number;
        total_unpaid_paisa: number;
        overdue_count: number;
        business_name: string | null;
      }>("/api/retail/suppliers/payments-due");
      setPaymentsDue(res);
    } catch {
      setPaymentsDue(null);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [suppliers, ledger] = await Promise.all([
        apiGet<{ suppliers: RetailSupplierRow[] }>("/api/retail/suppliers"),
        apiGet<{ rows: SupplierLedgerDirectoryRow[]; totals: { remaining_balance_paisa: number } }>(
          "/api/retail/ledgers/suppliers?range=all-time",
        ),
      ]);
      setRows(suppliers.suppliers ?? []);
      setLedgerRows(ledger.rows ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
    void loadPaymentsDue();
  }, [loadPaymentsDue]);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch the supplier list in place.
  useRetailRefresh(() => load());

  const balances = useMemo(() => {
    const map = new Map((ledgerRows ?? []).map((r) => [r.id, r.remaining_balance_paisa]));
    return map;
  }, [ledgerRows]);
  const totalToGive = useMemo(
    () => (ledgerRows ?? []).reduce((s, r) => s + (r.remaining_balance_paisa ?? 0), 0),
    [ledgerRows],
  );
  const visible = useMemo(
    () =>
      filterSuppliers(rows ?? [], query, {
        balance: balanceFilter,
        payableById: balances,
        from: addedRange.from || undefined,
        to: addedRange.to || undefined,
      }),
    [rows, query, balanceFilter, balances, addedRange],
  );
  const hasActiveFilters =
    query.trim() !== "" ||
    balanceFilter !== "all" ||
    addedRange.from !== "" ||
    addedRange.to !== "";
  const clearFilters = useCallback(() => {
    setQuery("");
    setBalanceFilter("all");
    setAddedRange({ from: "", to: "" });
  }, []);
  // The download carries exactly the filters on screen — same
  // query the list itself applies, so the file matches the rows.
  const exportQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (query.trim() !== "") params.set("q", query.trim());
    if (balanceFilter !== "all") params.set("balance", balanceFilter);
    if (addedRange.from !== "") params.set("from", addedRange.from);
    if (addedRange.to !== "") params.set("to", addedRange.to);
    return params.toString();
  }, [query, balanceFilter, addedRange]);
  const unlinked = useMemo(
    () => unlinkedSupplierNames(ledgerRows ?? [], rows ?? []),
    [ledgerRows, rows],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const res = await apiPost<{ supplier: RetailSupplierRow }>("/api/retail/suppliers", {
        name: name.trim(),
        contactName: contactName.trim() || undefined,
        phone: phone.trim() || undefined,
        whatsapp: whatsapp.trim() || undefined,
        email: email.trim() || undefined,
        address: address.trim() || undefined,
        city: city.trim() || undefined,
        ntn: ntn.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setNotice(`“${res.supplier.name}” added.`);
      setName("");
      setContactName("");
      setPhone("");
      setWhatsapp("");
      setEmail("");
      setAddress("");
      setCity("");
      setNtn("");
      setNotes("");
      setShowForm(false);
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function addUnlinked(supplierName: string) {
    setName(supplierName);
    setShowForm(true);
    setNotice(`Adding “${supplierName}” as a supplier — save below to make it a master record.`);
  }

  const rowsPaging = usePagedRows(visible);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Supplier"
        subtitle="Supplier profiles — who the shop buys stock from. Purchases, payments and balance are in Supplier Ledger."
        back="sidebar"
        tone="light"
        actions={
          canAddSupplier ? (
            <button type="button" className={btnCls} onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Close form" : "+ Add supplier"}
            </button>
          ) : undefined
        }
      />

      <div className="retail-scroll space-y-4">
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">{notice}</p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-3">
        <StatCard label="Suppliers" value={String(rows?.length ?? 0)} sub="Active supplier records" icon={<span aria-hidden>▦</span>} />
        <StatCard label="Payable" value={formatPaisa(totalToGive)} sub="Live from Supplier" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="On purchase notes only" value={String(unlinked.length)} sub="Names with no supplier record yet" icon={<span aria-hidden>◷</span>} />
      </div>

      {/* (T9 3.6) Payments due this week — GRNs with a due date
          inside 7 days (overdue first) still carrying an unpaid
          balance. Remind opens WhatsApp with the message ready;
          the cashier sends it himself. */}
      {paymentsDue && (
        <Card title="Payments Due This Week">
          {paymentsDue.count === 0 ? (
            <EmptyNote>No supplier payment is due in the next 7 days.</EmptyNote>
          ) : (
            <>
              <p className="mb-3 text-sm text-muted">
                {paymentsDue.count} payment{paymentsDue.count === 1 ? "" : "s"} due
                {paymentsDue.overdue_count > 0
                  ? ` (${paymentsDue.overdue_count} overdue)`
                  : ""}{" "}
                — total {formatPaisa(paymentsDue.total_unpaid_paisa)} still unpaid on
                those GRNs.
              </p>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Supplier</th>
                      <th className={thCls}>GRN</th>
                      <th className={thCls}>Due Date</th>
                      <th className={thNumCls}>Unpaid</th>
                      <th className={thCls}>Remind</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paymentsDue.rows.map((r) => {
                      const link = waLink(
                        r.supplier_phone,
                        buildSupplierReminderMessage({
                          shopName: demoShopName(paymentsDue.business_name ?? "AsanTech Retail POS"),
                          supplierName: r.supplier_name,
                          amountPaisa: r.unpaid_paisa,
                          dueDate: r.due_date,
                          grnNo: r.grn_no || null,
                        }),
                      );
                      return (
                        <tr key={r.grn_id} className={trCls}>
                          <td className={`${tdCls} font-medium text-ink`}>{r.supplier_name}</td>
                          <td className={tdCls}>{r.grn_no || "—"}</td>
                          <td className={tdCls}>
                            {r.due_date}
                            <span className={r.overdue ? "font-semibold text-red-400" : "text-muted"}>
                              {" "}
                              ({r.overdue
                                ? `overdue ${Math.abs(r.days_until_due)}d`
                                : r.days_until_due === 0
                                  ? "today"
                                  : `in ${r.days_until_due}d`})
                            </span>
                          </td>
                          <td className={`${tdNumCls} font-semibold text-ink`}>
                            {formatPaisa(r.unpaid_paisa)}
                          </td>
                          <td className={tdCls}>
                            {link ? (
                              <a
                                href={link}
                                target="_blank"
                                rel="noreferrer"
                                className="font-semibold text-emerald-400 hover:underline"
                              >
                                Remind
                              </a>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}

      {showForm && (
        <Card title="Add supplier">
          <form onKeyDown={handleEnterToNextField} onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm text-muted">
                Supplier name *
                <input type="text" className={inputCls} value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} placeholder="Supplier name" />
              </label>
              <label className="text-sm text-muted">
                Contact person (optional)
                <input type="text" className={inputCls} value={contactName} maxLength={120} onChange={(e) => setContactName(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                Phone (optional)
                <input type="text" className={inputCls} value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                WhatsApp (optional)
                <input type="text" inputMode="tel" className={inputCls} value={whatsapp} maxLength={40} onChange={(e) => setWhatsapp(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                Address (optional)
                <input type="text" className={inputCls} value={address} maxLength={500} onChange={(e) => setAddress(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                City (optional)
                <input type="text" className={inputCls} value={city} maxLength={80} onChange={(e) => setCity(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                NTN (optional)
                <input type="text" className={inputCls} value={ntn} maxLength={40} onChange={(e) => setNtn(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                Note (optional)
                <input type="text" className={inputCls} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button type="submit" className={btnCls} disabled={saving || name.trim() === ""}>
                {saving ? "Saving…" : "Add supplier"}
              </button>
              <span className="text-xs text-muted">Suppliers are deactivated, never deleted — purchase notes reference them forever.</span>
            </div>
            <ErrorBox error={formError} onDismiss={() => setFormError(null)} />
          </form>
        </Card>
      )}

      {/* Premium filter bar (owner Dec 7, 2026): Nimbus-style
          search + payable balance + added-on date, with the
          download carrying exactly these filters. */}
      <PremiumFilterBar
        title="Filter suppliers"
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
        resultText={
          rows !== null ? `${visible.length} of ${rows.length} suppliers` : undefined
        }
        actions={
          <span className="flex flex-wrap items-center justify-end gap-2">
            <PartyImportButton kind="suppliers" onImported={() => void load()} />
            <ExportButtons base="/api/retail/exports/suppliers" query={exportQuery} />
          </span>
        }
        activeChips={[
          ...(query.trim() !== ""
            ? [{ key: "q", label: `Search: ${query.trim()}`, onRemove: () => setQuery("") }]
            : []),
          ...(balanceFilter !== "all"
            ? [
                {
                  key: "balance",
                  label: balanceFilter === "payable" ? "Payable" : "Settled",
                  onRemove: () => setBalanceFilter("all"),
                },
              ]
            : []),
          ...(addedRange.from !== "" || addedRange.to !== ""
            ? [
                {
                  key: "added",
                  label: `Added ${addedRange.from || "…"} – ${addedRange.to || "…"}`,
                  onRemove: () => setAddedRange({ from: "", to: "" }),
                },
              ]
            : []),
        ]}
      >
        <label className="block min-w-0 flex-1 text-xs font-semibold uppercase tracking-wider text-faint">
          Search
          <input
            type="text"
            className={inputCls}
            value={query}
            placeholder="Search by name, contact, phone or email"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search suppliers"
          />
        </label>
        <FilterSelect
          label="Payable"
          value={balanceFilter}
          onChange={(v) => setBalanceFilter(v as SupplierBalanceFilter)}
          ariaLabel="Filter by payable balance"
          options={[
            { value: "all", label: "All balances" },
            { value: "payable", label: "Payable (shop owes)" },
            { value: "settled", label: "Settled (nothing owed)" },
          ]}
        />
        <FilterDateRange range={addedRange} onChange={setAddedRange} />
      </PremiumFilterBar>

      <Card title="Supplier list">
        {loading && rows === null && <p className="text-sm text-muted">Loading suppliers…</p>}
        {rows !== null && visible.length === 0 && (
          <EmptyNote>No suppliers yet. Add the first one above — or receive a delivery and name its supplier.</EmptyNote>
        )}
        {visible.length > 0 && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Supplier</th>
                  <th className={thCls}>Contact</th>
                  <th className={thCls}>Phone</th>
                  <th className={thCls}>Address</th>
                  <th className={thNumCls}>Payable</th>
                  <th className={thCls}>Ledger</th>
                  <th className={thCls}>Ageing</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((r) => (
                  <tr key={r.id} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>
                      {r.name}
                      {r.email && <span className="block text-xs text-faint">{r.email}</span>}
                    </td>
                    <td className={tdCls}>{r.contact_name ?? "—"}</td>
                    <td className={tdCls}>{r.phone ?? "—"}</td>
                    <td className={tdCls}>{r.address ?? "—"}</td>
                    <td className={tdNumCls}>{formatPaisa(balances.get(r.id) ?? 0)}</td>
                    <td className={tdCls}>
                      <Link href="/retail/ledgers/suppliers" className={btnGhostCls}>
                        Ledger
                      </Link>
                    </td>
                    <td className={tdCls}>
                      <button type="button" className={btnGhostCls} onClick={() => void toggleAgeing(r.id)}>
                        {ageingFor === r.id ? "Hide" : "How old?"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              {/* (Payable everywhere, Nov 2026) Total Payable for the
                  whole shop — the A-05 figure. It includes unlinked
                  GRN names (ledger rows with no master record), so
                  it can exceed the sum of the visible master rows. */}
              <tfoot>
                <tr className="border-t border-line">
                  <td className={tdCls} colSpan={4}>
                    <strong>Total Payable</strong>
                  </td>
                  <td className={tdNumCls}>
                    <strong>{formatPaisa(totalToGive)}</strong>
                  </td>
                  <td className={tdCls} colSpan={2} />
                </tr>
              </tfoot>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>

      {ageingFor && (
        <Card title="Ageing Payable Report (A-24)">
          <ErrorBox error={ageingError} onDismiss={() => setAgeingError(null)} />
          {ageing === null && !ageingError ? (
            <p className="text-sm text-muted">Loading ageing…</p>
          ) : ageing ? (
            <>
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Age</th>
                      <th className={thNumCls}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ageing.buckets.map((b) => (
                      <tr key={b.key} className={trCls}>
                        <td className={tdCls}>{b.label}</td>
                        <td className={tdNumCls}>{formatPaisa(b.amountPaisa)}</td>
                      </tr>
                    ))}
                    <tr className={trCls}>
                      <td className={tdCls}><strong>Total Payable</strong></td>
                      <td className={tdNumCls}><strong>{formatPaisa(ageing.total_paisa)}</strong></td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs text-muted">
                Payments pay off the oldest bill first, so a payment made today never hides an old bill.
                {ageing.buckets_tie_to_ledger
                  ? " The buckets add up exactly to the ledger balance."
                  : isDemoMode() ? " The buckets do not match the ledger." : " The buckets do not match the ledger — tell AsanTech."}
              </p>
            </>
          ) : null}
        </Card>
      )}

      {unlinked.length > 0 && (
        <Card title="On purchase notes only">
          <p className="mb-3 text-sm text-muted">
            These names appear on goods received notes but have no supplier record — the ledger
            tracks them as unlinked. Add one to make it a real supplier.
          </p>
          <ul className="space-y-2">
            {unlinked.map((supplierName) => (
              <li key={supplierName} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-medium text-ink">{supplierName}</span>
                {/* (Payable everywhere, Nov 2026) These names hold real
                    ledger money — show each one's Payable from the same
                    ledger rows the total comes from. */}
                <span className="text-muted">Payable {formatPaisa(balances.get(`unlinked:${supplierName}`) ?? 0)}</span>
                <button type="button" className={btnGhostCls} onClick={() => addUnlinked(supplierName)}>
                  Add as supplier
                </button>
                <Link href="/retail/ledgers/suppliers" className={btnGhostCls}>
                  View in ledger
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      </div>
    </div>
  );
}
