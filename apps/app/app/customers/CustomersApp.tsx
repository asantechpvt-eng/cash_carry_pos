"use client";

// Customers — search by name or phone (any format: 03xx, 923xx, +92…),
// create/edit, see order history + lifetime spend, and merge duplicates
// into one surviving record. The till searches this same database.

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  api,
  apiGet,
  errorText,
  isNetworkFailure,
  OFFLINE_EMPTY_MESSAGE,
  OFFLINE_STALE_MESSAGE,
  type CustomerRow,
  type CustomerStats,
} from "@/lib/client";
import { formatPaisa, paisaToRupeesInput } from "@/lib/money";
import { downloadCsv } from "@/lib/csv-download";
import { IconDownload } from "../components/icons";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls } from "../components/ui";
import KhataPanel from "./KhataPanel";
import LoyaltyPanel from "./LoyaltyPanel";

interface CustomerDetail {
  customer: CustomerRow;
  orders: { id: string; order_number: number; trading_day: string; type: string; status: string; grand_total_paisa: number }[];
  /** Canonical stats (paid visits / spent / last visit / top items). */
  stats?: CustomerStats;
}

const emptyForm = { name: "", phone: "", phone2: "", email: "", address: "", notes: "", dateOfBirth: "" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1990-03-12" -> "12 Mar 1990 (age 36)" — display-only. */
function formatDob(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return iso;
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return `${d} ${MONTHS[m - 1]} ${y} (age ${age})`;
}

export default function CustomersApp() {
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<CustomerRow | null>(null);
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [mergeQuery, setMergeQuery] = useState("");
  const [mergeCandidates, setMergeCandidates] = useState<CustomerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Offline-aware load state: a failed load (network down) is NOT an
  // empty result — "No customers match." may only render after a load
  // actually succeeded. The raw browser exception is never shown.
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadOffline, setLoadOffline] = useState(false);

  const load = useCallback(async (q: string) => {
    try {
      const data = await apiGet<{ customers: CustomerRow[] }>(
        `/api/customers?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}`,
      );
      setCustomers(data.customers);
      setHasLoaded(true);
      setLoadOffline(false);
    } catch (e) {
      if (isNetworkFailure(e)) setLoadOffline(true);
      else setError(errorText(e, "Failed to load customers"));
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(query), 250);
    return () => clearTimeout(t);
  }, [query, load]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await api(`/api/customers/${editing.id}`, {
          method: "PUT",
          body: JSON.stringify(form),
        });
      } else {
        await api("/api/customers", { method: "POST", body: JSON.stringify(form) });
      }
      setForm(emptyForm);
      setEditing(null);
      await load(query);
    } catch (err) {
      setError(errorText(err, "Save failed"));
    } finally {
      setBusy(false);
    }
  }

  async function openDetail(c: CustomerRow) {
    setError(null);
    try {
      const data = await apiGet<CustomerDetail>(`/api/customers/${c.id}`);
      setDetail(data);
      setMergeCandidates([]);
      setMergeQuery("");
    } catch (e) {
      setError(errorText(e, "Failed to open customer"));
    }
  }

  async function searchMergeTargets(q: string) {
    setMergeQuery(q);
    if (q.trim().length < 2) {
      setMergeCandidates([]);
      return;
    }
    try {
      const data = await apiGet<{ customers: CustomerRow[] }>(
        `/api/customers?q=${encodeURIComponent(q)}&limit=8`,
      );
      setMergeCandidates(data.customers.filter((c) => c.id !== detail?.customer.id));
    } catch {
      setMergeCandidates([]);
    }
  }

  async function doMerge(target: CustomerRow) {
    if (!detail) return;
    const loser = detail.customer;
    if (
      !confirm(
        `Merge "${loser.name}" (${loser.phone}) INTO "${target.name}" (${target.phone})?\n\n${loser.total_orders} order(s) move to ${target.name}; the duplicate record is retired. This cannot be undone from here.`,
      )
    ) {
      return;
    }
    setError(null);
    try {
      const data = await api<{ customer: CustomerRow; orders_moved: number }>(
        `/api/customers/${loser.id}/merge`,
        { method: "POST", body: JSON.stringify({ intoId: target.id }) },
      );
      setDetail({ customer: data.customer, orders: detail.orders });
      await load(query);
    } catch (e) {
      setError(errorText(e, "Merge failed"));
    }
  }

  async function deactivate(c: CustomerRow) {
    if (!confirm(`Deactivate "${c.name}"? Their orders stay untouched.`)) return;
    try {
      await api(`/api/customers/${c.id}`, { method: "DELETE" });
      if (detail?.customer.id === c.id) setDetail(null);
      await load(query);
    } catch (e) {
      setError(errorText(e, "Deactivate failed"));
    }
  }

  /** Action-bar export: the customers currently listed (the search
   *  result on screen), with lifetime + khata + loyalty figures. */
  const exportCustomersCsv = () => {
    downloadCsv(`customers-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Name", "Phone", "Phone 2", "Email", "Address", "Notes",
       "Total orders", "Total spent (Rs)", "Credit balance (Rs)",
       "Loyalty points", "Status", "Customer since", "Date of birth"],
      ...customers.map((c) => [
        c.name, c.phone, c.phone2 ?? "", c.email ?? "", c.address ?? "", c.notes ?? "",
        c.total_orders, paisaToRupeesInput(c.total_spent_paisa),
        paisaToRupeesInput(c.khata_balance_paisa), c.loyalty_points,
        c.is_active ? "Active" : "Inactive",
        c.created_at ? c.created_at.slice(0, 10) : "",
        c.date_of_birth ?? "",
      ]),
    ]);
  };

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-6">
      <nav className="flex items-center gap-2">
        <Link href="/" className="inline-flex min-h-10 items-center text-sm text-muted hover:text-ink">← Home</Link>
        <span className="rounded-xl bg-grad-primary px-3 py-1.5 text-sm font-medium text-white shadow-lg brand-sel-shadow ring-1 ring-inset ring-white/15">Customers</span>
        <span className="text-sm text-muted">One database — the till searches this too, by phone in any format.</span>
        <button
          type="button"
          onClick={exportCustomersCsv}
          disabled={customers.length === 0}
          title="Export the customers currently listed as CSV"
          className={`${btnGhostCls} ml-auto inline-flex items-center gap-1.5 disabled:opacity-50`}
        >
          <IconDownload className="h-4 w-4" /> Export
        </button>
      </nav>

      <ErrorBox error={error} />

      {loadOffline && (
        <p role="status" className="rounded-xl border border-sky-500/25 bg-sky-500/[0.08] px-3.5 py-2.5 text-sm text-sky-200 shadow-sm">
          {customers.length > 0 ? OFFLINE_STALE_MESSAGE : OFFLINE_EMPTY_MESSAGE}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <Card title="Search customers">
          <input
            className={inputCls}
            placeholder="Name, 0300…, +92 300…, 92300…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="mt-4 divide-y divide-line">
            {customers.length === 0 && hasLoaded && !loadOffline && <EmptyNote>No customers match.</EmptyNote>}
            {customers.map((c) => (
              <div key={c.id} className="-mx-3 flex items-center justify-between gap-3 rounded-xl px-3 py-3 transition-colors duration-150 hover:bg-raised/45">
                <button className="text-left" onClick={() => void openDetail(c)}>
                  <p className="font-medium">{c.name}</p>
                  <p className="tnum text-sm text-muted">
                    {c.phone} · {c.total_orders} orders · {formatPaisa(c.total_spent_paisa)} lifetime
                    {c.khata_balance_paisa > 0 && (
                      <span className="ml-1 font-medium text-violet-300">
                        · Credit due: {formatPaisa(c.khata_balance_paisa)}
                      </span>
                    )}
                    {c.loyalty_points > 0 && (
                      <span className="ml-1 font-medium text-amber-300">
                        · ★ {c.loyalty_points} pts
                      </span>
                    )}
                  </p>
                </button>
                <div className="flex gap-2">
                  <button
                    className={btnGhostCls}
                    onClick={() => {
                      setEditing(c);
                      setForm({
                        name: c.name, phone: c.phone, phone2: c.phone2 ?? "",
                        email: c.email ?? "", address: c.address ?? "", notes: c.notes ?? "",
                        dateOfBirth: c.date_of_birth ?? "",
                      });
                    }}
                  >
                    Edit
                  </button>
                  <button className={btnDangerCls} onClick={() => void deactivate(c)}>Deactivate</button>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <div className="space-y-6">
          <Card title={editing ? `Edit ${editing.name}` : "New customer"}>
            <form onSubmit={onSubmit} className="space-y-4">
              <Field label="Name">
                <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </Field>
              <Field label="Phone" hint="Any format — stored once, found by 03xx / 923xx / +92 alike.">
                <input className={inputCls} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required />
              </Field>
              <Field label="Second phone">
                <input className={inputCls} value={form.phone2} onChange={(e) => setForm({ ...form, phone2: e.target.value })} />
              </Field>
              <Field label="Email">
                <input className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </Field>
              <Field label="Address">
                <input className={inputCls} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
              </Field>
              <Field label="Notes">
                <input className={inputCls} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </Field>
              <Field label="Date of birth (optional)">
                <input
                  type="date"
                  className={inputCls}
                  value={form.dateOfBirth}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
                />
              </Field>
              <div className="flex gap-2">
                <button className={btnCls} disabled={busy}>{editing ? "Save changes" : "Add customer"}</button>
                {editing && (
                  <button type="button" className={btnGhostCls} onClick={() => { setEditing(null); setForm(emptyForm); }}>
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </Card>

          {detail && (
            <Card title={`${detail.customer.name} — history`}>
              <p className="text-sm text-muted">
                {detail.customer.phone}
                {detail.customer.address ? ` · ${detail.customer.address}` : ""}
              </p>
              <p className="tnum mt-1 text-sm">
                {detail.customer.total_orders} orders · {formatPaisa(detail.customer.total_spent_paisa)} lifetime spend
              </p>
              {detail.stats && (
                <>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl border border-line bg-inset/50 px-2 py-2">
                      <p className="tnum text-lg font-bold leading-tight">{detail.stats.visits}</p>
                      <p className="text-xs text-muted">Visits (paid)</p>
                    </div>
                    <div className="rounded-xl border border-line bg-inset/50 px-2 py-2">
                      <p className="tnum text-lg font-bold leading-tight">{formatPaisa(detail.stats.totalSpentPaisa)}</p>
                      <p className="text-xs text-muted">Total spent</p>
                    </div>
                    <div className="rounded-xl border border-line bg-inset/50 px-2 py-2">
                      <p className="tnum text-lg font-bold leading-tight">
                        {detail.stats.lastVisitAt
                          ? new Date(detail.stats.lastVisitAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
                          : "—"}
                      </p>
                      <p className="text-xs text-muted">Last visit</p>
                    </div>
                  </div>
                  {detail.stats.topItems.length > 0 && (
                    <p className="mt-2 text-sm text-muted">
                      Usually orders:{" "}
                      <span className="text-ink2">
                        {detail.stats.topItems.map((t) => `${t.name} ×${t.qty}`).join(" · ")}
                      </span>
                    </p>
                  )}
                </>
              )}
              {detail.customer.date_of_birth && (
                <p className="mt-1 text-sm text-muted">
                  Date of birth: {formatDob(detail.customer.date_of_birth)}
                </p>
              )}
              <ul className="mt-3 space-y-1 text-sm">
                {detail.orders.length === 0 && <EmptyNote>No orders yet.</EmptyNote>}
                {detail.orders.map((o) => (
                  <li key={o.id} className="flex justify-between">
                    <span>#{o.order_number} · {String(o.trading_day).slice(0, 10)} · {o.status}</span>
                    <span className="tnum">{formatPaisa(o.grand_total_paisa)}</span>
                  </li>
                ))}
              </ul>
              <KhataPanel customerId={detail.customer.id} onError={setError} />
              <LoyaltyPanel customerId={detail.customer.id} onError={setError} />
              <div className="mt-5 border-t border-line pt-4">
                <p className="text-sm font-medium">Merge this record into…</p>
                <input
                  className={inputCls}
                  placeholder="Search the surviving customer"
                  value={mergeQuery}
                  onChange={(e) => void searchMergeTargets(e.target.value)}
                />
                <div className="mt-2 space-y-1">
                  {mergeCandidates.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => void doMerge(c)}
                      className="block w-full rounded-xl border border-line bg-gradient-to-b from-raised/80 to-panel px-3 py-2 text-left text-sm shadow-sm transition duration-200 brand-ghost-hover hover:bg-raised"
                    >
                      Merge into <strong>{c.name}</strong> · {c.phone} ({c.total_orders} orders)
                    </button>
                  ))}
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>
    </main>
  );
}
