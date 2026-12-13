"use client";

// Branches (147, Phase B/D1) — list + create + rename + deactivate
// for a multi-branch chain. Owner / supervisor only (the API
// enforces the same pair behind the "multi_branch" feature key —
// a single-branch tenant never sees the sidebar entry).
//
// Creating a branch also creates its "Main Store — <name>"
// location (server-side, in the POST) so GRN receive and FEFO
// have somewhere to point at from day one. Every staff member
// belongs to exactly one branch (users.branch_id); the branch is
// the stock boundary — a sale can only touch its own branch's
// stock, never the chain pool.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { usePagedRows } from "../components/PagedList";
import { api, apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { filterBranches } from "@/lib/retail-list-search";
import HoursEditor from "../../components/HoursEditor";
import {
  emptyOpeningHours,
  summarizeOpeningHours,
  validateOpeningHours,
  type WeekdayHours,
} from "@/lib/branch-hours";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface BranchRow {
  id: string;
  name: string;
  code: string | null;
  address: string | null;
  phone: string | null;
  is_active: boolean;
  // (166, Phase 3 People/Shop) — opening hours, {mon: ["09:00","23:00"], sun: null, ...}.
  opening_hours: WeekdayHours | null;
  created_at: string;
}

const emptyForm = { name: "", code: "", address: "", phone: "" };

export default function BranchesApp() {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = useMemo(
    () => filterBranches(branches, query),
    [branches, query],
  );
  const [hours, setHours] = useState<WeekdayHours>(emptyOpeningHours());

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ branches: BranchRow[] }>("/api/branches");
      setBranches(data.branches ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load branches");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch branches in place.
  useRetailRefresh(() => load());

  function startEdit(b: BranchRow) {
    setEditingId(b.id);
    setForm({
      name: b.name,
      code: b.code ?? "",
      address: b.address ?? "",
      phone: b.phone ?? "",
    });
    // A stored blob that fails validation reads as "all closed"
    // rather than crashing the editor — the owner re-saves it clean.
    const validated = validateOpeningHours(b.opening_hours ?? null);
    setHours(validated.ok ? validated.hours : emptyOpeningHours());
    setError(null);
    setNotice(null);
  }

  function resetForm() {
    setEditingId(null);
    setForm(emptyForm);
    setHours(emptyOpeningHours());
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!form.name.trim()) {
      setError("Branch name is required");
      return;
    }
    setBusy(true);
    try {
      const body = {
        name: form.name.trim(),
        code: form.code.trim() || null,
        address: form.address.trim() || null,
        phone: form.phone.trim() || null,
      };
      if (editingId) {
        await api(`/api/branches/${editingId}`, {
          method: "PUT",
          body: JSON.stringify({ ...body, openingHours: hours }),
        });
        setNotice(`"${form.name.trim()}" updated.`);
      } else {
        await apiPost("/api/branches", body);
        setNotice(
          `"${form.name.trim()}" created — its Main Store location is ready for GRNs.`,
        );
      }
      resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onToggleActive(b: BranchRow) {
    setError(null);
    try {
      await api(`/api/branches/${b.id}`, {
        method: "PUT",
        body: JSON.stringify({ isActive: !b.is_active }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  // No delete: branches hold staff, stock and sales, so the safe
  // operation is deactivate, never delete.
  const rowsPaging = usePagedRows(visible);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Branches"
        subtitle="Every branch is its own stock boundary. A cashier sells only from their branch's stock; stock moves between branches by transfer, never by a sale."
        back="sidebar"
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
          {notice}
        </p>
      )}

      <Card title={editingId ? "Edit branch" : "New branch"}>
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="grid gap-3 sm:grid-cols-2">
          <Field label="Branch name">
            <input
              className={inputCls}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Main Branch, Saddar Branch"
              required
            />
          </Field>
          <Field label="Code (optional)">
            <input
              className={inputCls}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              placeholder="e.g. SADDAR"
            />
          </Field>
          <Field label="Address (optional)">
            <input
              className={inputCls}
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="Street, city"
            />
          </Field>
          <Field label="Phone (optional)">
            <input
              className={inputCls}
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="03xx xxxxxxx"
            />
          </Field>
          <div className="flex items-end gap-2">
            <button className={btnCls} disabled={busy}>
              {editingId ? "Save changes" : "Create branch"}
            </button>
            {editingId && (
              <button type="button" className={btnGhostCls} onClick={resetForm}>
                Cancel
              </button>
            )}
          </div>
        </form>
        {editingId && (
          <div className="mt-5 border-t border-line pt-5">
            <p className="mb-3 text-sm font-medium text-ink2">Opening hours</p>
            <HoursEditor hours={hours} onChange={setHours} />
          </div>
        )}
      </Card>

      <Card title="All branches">
        {!loaded ? (
          <p className="text-sm text-muted">Loading branches…</p>
        ) : branches.length === 0 ? (
          <EmptyNote>
            No branches yet. The first branch is created when the tenant
            is onboarded; add more here as the chain grows.
          </EmptyNote>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <label className="text-sm text-muted">
                Search
                <input
                  type="text"
                  className={inputCls}
                  value={query}
                  placeholder="Search by name, code, address or phone"
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search branches"
                />
              </label>
              <span className="text-xs text-muted">
                {visible.length} of {branches.length} branches shown
              </span>
            </div>
            {visible.length === 0 ? (
              <EmptyNote>No branches match this search.</EmptyNote>
            ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Name</th>
                  <th className={thCls}>Code</th>
                  <th className={thCls}>Address</th>
                  <th className={thCls}>Phone</th>
                  <th className={thCls}>Open hours</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rowsPaging.paged.map((b) => (
                  <tr key={b.id} className={trCls}>
                    <td className={`${tdCls} font-medium`}>{b.name}</td>
                    <td className={tdCls}>{b.code ?? "—"}</td>
                    <td className={tdCls}>{b.address ?? "—"}</td>
                    <td className={tdCls}>{b.phone ?? "—"}</td>
                    <td className={tdCls}>{summarizeOpeningHours(b.opening_hours)}</td>
                    <td className={tdCls}>
                      {b.is_active ? (
                        <Pill tone="green">Active</Pill>
                      ) : (
                        <Pill tone="red">Inactive</Pill>
                      )}
                    </td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <button type="button" className={btnGhostCls} onClick={() => startEdit(b)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className={btnGhostCls}
                          onClick={() => void onToggleActive(b)}
                        >
                          {b.is_active ? "Deactivate" : "Activate"}
                        </button>
                        {/* No Delete: a branch holds staff, stock and
                            sales — deactivation is the safe operation. */}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
            )}
          </>
        )}
      </Card>
      </div>
    </div>
  );
}
