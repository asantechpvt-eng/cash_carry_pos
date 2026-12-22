"use client";

// Retail Customers (Xona full-parity, Nov 2026) — /retail/customers.
// The customer DIRECTORY Xona has — the credit ledger and the
// customer ledger are the money views; this is the people view.
// One customer store: rows come from the shared GET /api/customers
// (full profiles — phone, second phone, email, address, date of
// birth, type, credit limit, notes — deliberately richer than
// Xona's name+phone-only), outstanding comes from
// GET /api/retail/credit, and creating POSTs to /api/customers
// (a duplicate phone is a 409 naming the existing record — one
// database, no dupes). Each row links to its ledger. Opening
// balances live on the ledger, not on the profile — the directory
// shows the live outstanding and links through. CNIC has no
// column on the customers table (and Xona does not have it
// either), so it is not shown here.
//
// (185, Candela completion T2) The directory also carries the
// Candela customer profile: discount Customer Types (managed in
// the Customer Types popup), per-customer discount % override,
// Customer Group (filter + A-05 group-wise outstanding), member
// Card No. (counter scan attaches the customer; Print Card prints
// the barcode card), and — owner/supervisor only — Allow Credit +
// Credit Limit + Opening Balance at create time, exactly like the
// counter popup.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { usePagedRows } from "../components/PagedList";
import Link from "next/link";
import { apiGet, apiPatch, apiPost, apiPut } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import CustomerPricesPopup from "./CustomerPricesPopup";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  customerCreatePayload,
  planCustomerCreditSteps,
  type CustomerCreateForm,
} from "@/lib/retail-customer-create";
import {
  parseDiscountPercentInput,
  resolveCustomerDiscountPercent,
  type RetailCustomerType,
} from "@/lib/retail-customer-types";
import { code128SvgString } from "@/lib/retail-stickers";
import {
  attachCustomerOutstanding,
  customerGroups,
  filterCustomers,
  summarizeCustomerDirectory,
  type CustomerBalanceFilter,
  type RetailCreditCustomer,
  type RetailCustomerDirectoryRow,
  type RetailCustomerProfile,
} from "@/lib/retail-customers-page";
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

function printMemberCard(row: RetailCustomerDirectoryRow) {
  if (!row.card_no) return;
  const w = window.open("", "_blank", "width=420,height=300");
  if (!w) return;
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  w.document.write(`<!DOCTYPE html><html><head><title>Member Card</title>
<style>
  body { font-family: Arial, sans-serif; margin: 16px; }
  .card { border: 1px solid #999; border-radius: 8px; padding: 14px 16px; width: 320px; }
  .title { font-size: 11px; letter-spacing: 2px; color: #666; text-transform: uppercase; }
  .name { font-size: 18px; font-weight: bold; margin: 4px 0 2px; }
  .no { font-size: 13px; color: #333; margin-bottom: 8px; }
  svg { width: 100%; height: 44px; }
</style></head><body>
<div class="card">
  <div class="title">Member Card</div>
  <div class="name">${esc(row.name)}</div>
  <div class="no">${esc(row.card_no)}</div>
  ${code128SvgString(row.card_no, 44)}
</div>
<script>window.onload = () => window.print();</script>
</body></html>`);
  w.document.close();
}

export default function CustomersApp() {
  const [rows, setRows] = useState<RetailCustomerDirectoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  // (Nimbus-style filters, owner Dec 7, 2026) Customer type,
  // balance state and added-on date range — the same filters the
  // download carries, so the file matches the screen.
  const [typeFilter, setTypeFilter] = useState("");
  const [balanceFilter, setBalanceFilter] = useState<CustomerBalanceFilter>("all");
  const [addedRange, setAddedRange] = useState({ from: "", to: "" });
  const [notice, setNotice] = useState<string | null>(null);
  // (185) The caller's role gates the credit section + type
  // management + editing (the APIs enforce it server-side too).
  const [role, setRole] = useState<string | null>(null);
  const canManage = role === "owner" || role === "supervisor";

  // Customer types (185): the picker + the manager popup.
  const [types, setTypes] = useState<RetailCustomerType[]>([]);
  const [typesOpen, setTypesOpen] = useState(false);

  // Add-customer form (exactly the fields POST /api/customers takes,
  // plus the 185 profile fields).
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [phone2, setPhone2] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [dob, setDob] = useState("");
  const [notes, setNotes] = useState("");
  const [typeId, setTypeId] = useState("");
  const [groupName, setGroupName] = useState("");
  const [cardNo, setCardNo] = useState("");
  const [allowCredit, setAllowCredit] = useState(false);
  const [creditLimit, setCreditLimit] = useState("");
  const [openingBalance, setOpeningBalance] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);

  // Per-customer price overrides popup (Train C): the row whose
  // Prices button was tapped; null while the popup is closed.
  const [pricesCustomer, setPricesCustomer] = useState<RetailCustomerDirectoryRow | null>(null);
  // (185) Edit popup: the row being edited; null while closed.
  const [editCustomer, setEditCustomer] = useState<RetailCustomerDirectoryRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [profiles, credit, typeList] = await Promise.all([
        apiGet<{ customers: RetailCustomerProfile[] }>("/api/customers?q=&limit=200"),
        apiGet<{ customers: RetailCreditCustomer[] }>("/api/retail/credit"),
        apiGet<{ customerTypes: RetailCustomerType[] }>("/api/retail/customer-types").catch(
          () => ({ customerTypes: [] as RetailCustomerType[] }),
        ),
      ]);
      setRows(attachCustomerOutstanding(profiles.customers ?? [], credit.customers ?? []));
      setTypes(typeList.customerTypes ?? []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Header refresh button: re-fetch the customer list in place.
  useRetailRefresh(() => load());

  useEffect(() => {
    void load();
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRole((d?.role as string | undefined) ?? null))
      .catch(() => {});
  }, [load]);

  const visible = useMemo(
    () =>
      filterCustomers(rows ?? [], query, groupFilter || undefined, {
        typeId: typeFilter || undefined,
        balance: balanceFilter,
        from: addedRange.from || undefined,
        to: addedRange.to || undefined,
      }),
    [rows, query, groupFilter, typeFilter, balanceFilter, addedRange],
  );
  const groups = useMemo(() => customerGroups(rows ?? []), [rows]);
  const hasActiveFilters =
    query.trim() !== "" ||
    groupFilter !== "" ||
    typeFilter !== "" ||
    balanceFilter !== "all" ||
    addedRange.from !== "" ||
    addedRange.to !== "";
  const clearFilters = useCallback(() => {
    setQuery("");
    setGroupFilter("");
    setTypeFilter("");
    setBalanceFilter("all");
    setAddedRange({ from: "", to: "" });
  }, []);
  // The download carries exactly the filters on screen — same
  // query the list itself applies, so the file matches the rows.
  const exportQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (query.trim() !== "") params.set("q", query.trim());
    if (groupFilter !== "") params.set("group", groupFilter);
    if (typeFilter !== "") params.set("type", typeFilter);
    if (balanceFilter !== "all") params.set("balance", balanceFilter);
    if (addedRange.from !== "") params.set("from", addedRange.from);
    if (addedRange.to !== "") params.set("to", addedRange.to);
    return params.toString();
  }, [query, groupFilter, typeFilter, balanceFilter, addedRange]);
  const totals = useMemo(() => summarizeCustomerDirectory(rows ?? []), [rows]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const form: CustomerCreateForm = {
      name,
      phone,
      phone2,
      whatsapp,
      email,
      address,
      city,
      dateOfBirth: dob,
      notes,
      customerTypeId: typeId,
      groupName,
      cardNo,
      allowCredit,
      creditLimitRupees: creditLimit,
      openingBalanceRupees: openingBalance,
    };
    const steps = planCustomerCreditSteps(form, canManage, rupeesToPaisa);
    if (steps.error) {
      setFormError(steps.error);
      return;
    }
    setSaving(true);
    try {
      const res = await apiPost<{ customer: RetailCustomerProfile }>(
        "/api/customers",
        customerCreatePayload(form),
      );
      const created = res.customer;
      const failed: string[] = [];
      if (steps.creditLimitPaisa !== null) {
        await apiPatch(`/api/retail/credit/${created.id}`, {
          creditLimitPaisa: steps.creditLimitPaisa,
        }).catch(() => failed.push("credit limit"));
      }
      if (steps.openingPaisa !== null) {
        await apiPost(`/api/retail/credit/${created.id}/opening`, {
          amountPaisa: steps.openingPaisa,
        }).catch(() => failed.push("opening balance"));
      }
      setNotice(
        failed.length > 0
          ? `“${created.name}” added. The ${failed.join(" and ")} could not be saved — set it on the Credit page.`
          : `“${created.name}” added.`,
      );
      setName("");
      setPhone("");
      setPhone2("");
      setWhatsapp("");
      setEmail("");
      setAddress("");
      setCity("");
      setDob("");
      setNotes("");
      setTypeId("");
      setGroupName("");
      setCardNo("");
      setAllowCredit(false);
      setCreditLimit("");
      setOpeningBalance("");
      setShowForm(false);
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const rowsPaging = usePagedRows(visible);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Customer"
        subtitle="Customer profiles — everyone the shop sells to. Money and balance are in Customer Ledger."
        back="sidebar"
        tone="light"
        actions={
          <span className="flex flex-wrap gap-2">
            {canManage && (
              <button type="button" className={btnGhostCls} onClick={() => setTypesOpen(true)}>
                Customer Types
              </button>
            )}
            <button type="button" className={btnCls} onClick={() => setShowForm((v) => !v)}>
              {showForm ? "Close form" : "+ Add customer"}
            </button>
          </span>
        }
      />

      <div className="retail-scroll space-y-4">
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="Customers" value={String(totals.customers)} sub="Active customer records" icon={<span aria-hidden>▦</span>} />
        <StatCard label="Owe the shop" value={String(totals.with_outstanding)} sub="Customers with an outstanding balance" icon={<span aria-hidden>◷</span>} />
        <StatCard label="Total outstanding" value={formatPaisa(totals.total_outstanding_paisa)} sub="Live from the credit ledger" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Total credit limits" value={formatPaisa(totals.total_credit_limit_paisa)} sub="Across all customers" icon={<span aria-hidden>Rs</span>} />
      </div>

      {showForm && (
        <Card title="Add customer">
          <form onKeyDown={handleEnterToNextField} onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm text-muted">
                Name *
                <input type="text" className={inputCls} value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} placeholder="Customer name" />
              </label>
              <label className="text-sm text-muted">
                Phone (optional)
                <input type="text" className={inputCls} value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} placeholder="0300 1234567" />
              </label>
              <label className="text-sm text-muted">
                Second phone (optional)
                <input type="text" className={inputCls} value={phone2} maxLength={40} onChange={(e) => setPhone2(e.target.value)} placeholder="Optional" />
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
                Date of birth (optional)
                <input type="date" className={inputCls} value={dob} onChange={(e) => setDob(e.target.value)} />
              </label>
              <label className="text-sm text-muted">
                Customer Type (optional)
                <select className={inputCls} value={typeId} onChange={(e) => setTypeId(e.target.value)} aria-label="Customer type">
                  <option value="">None</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({Number(t.discount_percent)}% discount){t.is_default ? " — default" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm text-muted">
                Group (optional)
                <input type="text" className={inputCls} value={groupName} maxLength={80} onChange={(e) => setGroupName(e.target.value)} placeholder="Optional" />
              </label>
              <label className="text-sm text-muted">
                Card No. (optional)
                <input type="text" className={inputCls} value={cardNo} maxLength={40} onChange={(e) => setCardNo(e.target.value)} placeholder="Optional member card number" />
              </label>
              <label className="text-sm text-muted">
                Note (optional)
                <input type="text" className={inputCls} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              </label>
            </div>
            {canManage && (
              <div className="rounded-xl border border-line p-3">
                <label className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <input type="checkbox" checked={allowCredit} onChange={(e) => setAllowCredit(e.target.checked)} aria-label="Allow Credit" />
                  Allow Credit
                </label>
                {allowCredit && (
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <label className="text-sm text-muted">
                      Credit Limit (Rs, optional)
                      <input type="text" inputMode="decimal" className={inputCls} value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} placeholder="e.g. 50000" aria-label="Credit Limit (Rs)" />
                    </label>
                    <label className="text-sm text-muted">
                      Opening Balance (Rs, optional)
                      <input type="text" inputMode="decimal" className={inputCls} value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} placeholder="Existing balance, e.g. 12540" aria-label="Opening Balance (Rs)" />
                    </label>
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <button type="submit" className={`${btnCls} shrink-0 whitespace-nowrap`} disabled={saving || name.trim() === ""}>
                  {saving ? "Saving…" : "Add customer"}
                </button>
              </div>
              <p className="text-xs leading-relaxed text-muted">A phone that already exists belongs to an existing customer — the save will say so instead of creating a duplicate.</p>
            </div>
            <ErrorBox error={formError} onDismiss={() => setFormError(null)} />
          </form>
        </Card>
      )}

      {/* Premium filter bar (owner Dec 7, 2026): Nimbus-style
          search + type + balance + added-on date, with the download
          carrying exactly these filters. The bar sits above the
          list card — the list itself keeps its table. */}
      <PremiumFilterBar
        title="Filter customers"
        hasActiveFilters={hasActiveFilters}
        onClear={clearFilters}
        resultText={
          rows !== null ? `${visible.length} of ${rows.length} customers` : undefined
        }
        actions={
          <span className="flex flex-wrap items-center justify-end gap-2">
            <PartyImportButton kind="customers" onImported={() => void load()} />
            <ExportButtons base="/api/retail/exports/customers" query={exportQuery} />
          </span>
        }
        activeChips={[
          ...(query.trim() !== ""
            ? [{ key: "q", label: `Search: ${query.trim()}`, onRemove: () => setQuery("") }]
            : []),
          ...(groupFilter !== ""
            ? [{ key: "group", label: `Group: ${groupFilter}`, onRemove: () => setGroupFilter("") }]
            : []),
          ...(typeFilter !== ""
            ? [
                {
                  key: "type",
                  label: `Type: ${types.find((t) => t.id === typeFilter)?.name ?? typeFilter}`,
                  onRemove: () => setTypeFilter(""),
                },
              ]
            : []),
          ...(balanceFilter !== "all"
            ? [
                {
                  key: "balance",
                  label:
                    balanceFilter === "owing"
                      ? "Owe the shop"
                      : balanceFilter === "settled"
                        ? "Settled"
                        : "Over limit",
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
            placeholder="Search by name, phone, email or address"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search customers"
          />
        </label>
        <FilterSelect
          label="Group"
          value={groupFilter}
          onChange={setGroupFilter}
          ariaLabel="Filter by group"
          options={[
            { value: "", label: "All groups" },
            ...groups.map((g) => ({ value: g, label: g })),
          ]}
        />
        <FilterSelect
          label="Customer type"
          value={typeFilter}
          onChange={setTypeFilter}
          ariaLabel="Filter by customer type"
          options={[
            { value: "", label: "All types" },
            ...types.map((t) => ({
              value: t.id,
              label: `${t.name} (${Number(t.discount_percent)}% discount)`,
            })),
          ]}
        />
        <FilterSelect
          label="Balance"
          value={balanceFilter}
          onChange={(v) => setBalanceFilter(v as CustomerBalanceFilter)}
          ariaLabel="Filter by balance"
          options={[
            { value: "all", label: "All balances" },
            { value: "owing", label: "Owe the shop" },
            { value: "settled", label: "Settled (nothing owed)" },
            { value: "over_limit", label: "Over limit" },
          ]}
        />
        <FilterDateRange range={addedRange} onChange={setAddedRange} />
      </PremiumFilterBar>

      <Card title="Customer list">
        {rows !== null && rows.length === 200 && (
          <p className="mb-3 text-xs text-muted">
            Showing the first 200 — search to narrow down.
          </p>
        )}
        {loading && rows === null && <p className="text-sm text-muted">Loading customers…</p>}
        {rows !== null && visible.length === 0 && (
          <EmptyNote>No customers yet. Add the first one above — or attach one at the counter.</EmptyNote>
        )}
        {visible.length > 0 && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Customer</th>
                  <th className={thCls}>Phone</th>
                  <th className={thCls}>Rate Type</th>
                  <th className={thCls}>Customer Type</th>
                  <th className={thNumCls}>Credit Limit</th>
                  <th className={thNumCls}>Receivable</th>
                  <th className={thCls}>Address</th>
                  <th className={thCls}>Ledger</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((r) => {
                  const pct = resolveCustomerDiscountPercent({
                    discountPercentOverride: r.discount_percent ?? null,
                    typeDiscountPercent: r.type_discount_percent ?? null,
                  });
                  return (
                  <tr key={r.id} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>
                      {r.name}
                      {r.over_limit && (
                        <span className="ml-2 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-300">Over limit</span>
                      )}
                      {r.email && <span className="block text-xs text-faint">{r.email}</span>}
                      {r.group_name && <span className="block text-xs text-faint">Group: {r.group_name}</span>}
                      {r.card_no && <span className="block text-xs text-faint">Card: {r.card_no}</span>}
                    </td>
                    <td className={tdCls}>
                      {r.phone}
                      {r.phone2 && <span className="block text-xs text-faint">{r.phone2}</span>}
                    </td>
                    <td className={tdCls}>{r.customer_type}</td>
                    <td className={tdCls}>
                      {r.customer_type_name ?? "—"}
                      {pct > 0 && <span className="block text-xs text-faint">{pct}% discount</span>}
                    </td>
                    <td className={tdNumCls}>{formatPaisa(r.credit_limit_paisa ?? 0)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.outstanding_paisa)}</td>
                    <td className={tdCls}>{r.address ?? "—"}</td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <Link href="/retail/credit" className={btnGhostCls}>
                          Customer
                        </Link>
                        <Link href="/retail/ledgers/customers" className={btnGhostCls}>
                          Report (A-03)
                        </Link>
                      </span>
                    </td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={btnGhostCls}
                          title="Set this customer's special prices"
                          onClick={() => setPricesCustomer(r)}
                        >
                          Prices
                        </button>
                        {canManage && (
                          <button
                            type="button"
                            className={btnGhostCls}
                            title="Edit this customer"
                            onClick={() => setEditCustomer(r)}
                          >
                            Edit
                          </button>
                        )}
                        {r.card_no && (
                          <button
                            type="button"
                            className={btnGhostCls}
                            title="Print this customer's member card"
                            onClick={() => printMemberCard(r)}
                          >
                            Print Card
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>

      </div>

      {pricesCustomer && (
        <CustomerPricesPopup
          customer={pricesCustomer}
          onClose={() => setPricesCustomer(null)}
        />
      )}

      {typesOpen && (
        <CustomerTypesPopup
          types={types}
          onClose={() => setTypesOpen(false)}
          onChanged={() => void load()}
        />
      )}

      {editCustomer && (
        <EditCustomerPopup
          customer={editCustomer}
          types={types}
          onClose={() => setEditCustomer(null)}
          onSaved={() => {
            setEditCustomer(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Customer Types manager (185): add / rename / re-percent /
// default / deactivate the tenant's discount classes.
// ---------------------------------------------------------------------------

function CustomerTypesPopup({
  types,
  onClose,
  onChanged,
}: {
  types: RetailCustomerType[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [newPct, setNewPct] = useState("");
  const [newDefault, setNewDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Esc closes the popup (owner Dec 6) — never mid-save.
  useEscapeClose(true, () => {
    if (!busy) onClose();
  });
  // Per-row edits, keyed by type id.
  const [edits, setEdits] = useState<Record<string, { name: string; pct: string }>>({});

  const editFor = (t: RetailCustomerType) =>
    edits[t.id] ?? { name: t.name, pct: String(Number(t.discount_percent)) };

  async function add() {
    const pct = parseDiscountPercentInput(newPct);
    if (pct === "invalid" || pct === null) {
      setError("Discount % must be a number between 0 and 100");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/retail/customer-types", {
        name: newName.trim(),
        discountPercent: pct,
        isDefault: newDefault,
      });
      setNewName("");
      setNewPct("");
      setNewDefault(false);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save(t: RetailCustomerType) {
    const e = editFor(t);
    const pct = parseDiscountPercentInput(e.pct);
    if (pct === "invalid" || pct === null) {
      setError("Discount % must be a number between 0 and 100");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPatch(`/api/retail/customer-types/${t.id}`, {
        name: e.name.trim(),
        discountPercent: pct,
      });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function patch(t: RetailCustomerType, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await apiPatch(`/api/retail/customer-types/${t.id}`, body);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Customer Types"
    >
      <div className="my-6 w-[min(640px,94vw)] rounded-xl border border-line bg-panel p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink">Customer Types</h2>
            <p className="mt-0.5 text-xs text-muted">
              Discount classes for customers — the % comes off every
              discountable bill line at the counter.
            </p>
          </div>
          <DialogCloseButton
            onClose={() => {
              if (!busy) onClose();
            }}
            label="Close customer types"
          />
        </div>

        <ErrorBox error={error} onDismiss={() => setError(null)} />

        <div className="mt-3 space-y-2">
          {types.length === 0 && (
            <p className="text-sm text-muted">No customer types yet. Add the first one below.</p>
          )}
          {types.map((t) => {
            const e = editFor(t);
            return (
              <div key={t.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-2">
                <input
                  type="text"
                  className={`${inputCls} !w-40`}
                  style={{ marginTop: 0 }}
                  value={e.name}
                  maxLength={60}
                  onChange={(ev) => setEdits((m) => ({ ...m, [t.id]: { ...e, name: ev.target.value } }))}
                  aria-label="Type name"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  className={`${inputCls} !w-20`}
                  style={{ marginTop: 0 }}
                  value={e.pct}
                  onChange={(ev) => setEdits((m) => ({ ...m, [t.id]: { ...e, pct: ev.target.value } }))}
                  aria-label="Discount percent"
                />
                <span className="text-xs text-muted">%</span>
                {t.is_default && (
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">Default</span>
                )}
                <span className="ml-auto flex gap-2">
                  <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void save(t)}>
                    Save
                  </button>
                  {!t.is_default && (
                    <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void patch(t, { isDefault: true })}>
                      Make default
                    </button>
                  )}
                  <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void patch(t, { isActive: false })}>
                    Deactivate
                  </button>
                </span>
              </div>
            );
          })}
        </div>

        <div className="mt-4 rounded-xl border border-line p-3">
          <p className="text-sm font-semibold text-ink">Add type</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="text"
              className={`${inputCls} !w-48`}
              style={{ marginTop: 0 }}
              value={newName}
              maxLength={60}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. 10 percent"
              aria-label="New type name"
            />
            <input
              type="text"
              inputMode="decimal"
              className={`${inputCls} !w-20`}
              style={{ marginTop: 0 }}
              value={newPct}
              onChange={(e) => setNewPct(e.target.value)}
              placeholder="%"
              aria-label="New type discount percent"
            />
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={newDefault} onChange={(e) => setNewDefault(e.target.checked)} />
              Default
            </label>
            <button
              type="button"
              className={btnCls}
              disabled={busy || newName.trim() === ""}
              onClick={() => void add()}
            >
              Add type
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Edit customer popup (185): profile + type + override % + group +
// card. Credit limit stays on the Credit page (its own ledger UI).
// ---------------------------------------------------------------------------

function EditCustomerPopup({
  customer,
  types,
  onClose,
  onSaved,
}: {
  customer: RetailCustomerDirectoryRow;
  types: RetailCustomerType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(customer.name);
  const [phone, setPhone] = useState(customer.phone);
  const [phone2, setPhone2] = useState(customer.phone2 ?? "");
  const [email, setEmail] = useState(customer.email ?? "");
  const [address, setAddress] = useState(customer.address ?? "");
  const [dob, setDob] = useState((customer.date_of_birth ?? "").slice(0, 10));
  const [notes, setNotes] = useState(customer.notes ?? "");
  const [typeId, setTypeId] = useState(customer.customer_type_id ?? "");
  const [overridePct, setOverridePct] = useState(
    customer.discount_percent === null || customer.discount_percent === undefined
      ? ""
      : String(Number(customer.discount_percent)),
  );
  const [groupName, setGroupName] = useState(customer.group_name ?? "");
  const [cardNo, setCardNo] = useState(customer.card_no ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Esc closes the popup (owner Dec 6) — never mid-save.
  useEscapeClose(true, () => {
    if (!busy) onClose();
  });

  async function save() {
    const pct = parseDiscountPercentInput(overridePct);
    if (pct === "invalid") {
      setError("Discount % must be a number between 0 and 100, or blank to use the type's");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiPut(`/api/customers/${customer.id}`, {
        name: name.trim(),
        phone: phone.trim(),
        phone2: phone2.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        notes: notes.trim() || null,
        dateOfBirth: dob || null,
        customerTypeId: typeId || null,
        discountPercent: pct,
        groupName: groupName.trim() || null,
        cardNo: cardNo.trim() || null,
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Edit customer"
    >
      <div className="my-6 w-[min(640px,94vw)] rounded-xl border border-line bg-panel p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-bold text-ink">Edit customer</h2>
          <DialogCloseButton
            onClose={() => {
              if (!busy) onClose();
            }}
            label="Close edit customer"
          />
        </div>

        <ErrorBox error={error} onDismiss={() => setError(null)} />

        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-muted">
            Name *
            <input type="text" className={inputCls} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="text-sm text-muted">
            Phone *
            <input type="text" className={inputCls} value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
          </label>
          <label className="text-sm text-muted">
            Second phone
            <input type="text" className={inputCls} value={phone2} maxLength={40} onChange={(e) => setPhone2(e.target.value)} placeholder="Optional" />
          </label>
          <label className="text-sm text-muted">
            Email
            <input type="email" className={inputCls} value={email} maxLength={160} onChange={(e) => setEmail(e.target.value)} placeholder="Optional" />
          </label>
          <label className="text-sm text-muted">
            Address
            <input type="text" className={inputCls} value={address} maxLength={500} onChange={(e) => setAddress(e.target.value)} placeholder="Optional" />
          </label>
          <label className="text-sm text-muted">
            Date of birth
            <input type="date" className={inputCls} value={dob} onChange={(e) => setDob(e.target.value)} />
          </label>
          <label className="text-sm text-muted">
            Customer Type
            <select className={inputCls} value={typeId} onChange={(e) => setTypeId(e.target.value)} aria-label="Customer type">
              <option value="">None</option>
              {types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({Number(t.discount_percent)}% discount){t.is_default ? " — default" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-muted">
            Discount % (this customer only)
            <input
              type="text"
              inputMode="decimal"
              className={inputCls}
              value={overridePct}
              onChange={(e) => setOverridePct(e.target.value)}
              placeholder="Blank = use the type's %"
              aria-label="Discount percent override"
            />
          </label>
          <label className="text-sm text-muted">
            Group
            <input type="text" className={inputCls} value={groupName} maxLength={80} onChange={(e) => setGroupName(e.target.value)} placeholder="Optional" />
          </label>
          <label className="text-sm text-muted">
            Card No.
            <input type="text" className={inputCls} value={cardNo} maxLength={40} onChange={(e) => setCardNo(e.target.value)} placeholder="Optional member card number" />
          </label>
          <label className="text-sm text-muted sm:col-span-2">
            Notes
            <input type="text" className={inputCls} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </label>
        </div>

        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            className={`${btnCls} shrink-0 whitespace-nowrap`}
            disabled={busy || name.trim() === "" || phone.trim() === ""}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save customer"}
          </button>
          <button type="button" className={btnGhostCls} disabled={busy} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
