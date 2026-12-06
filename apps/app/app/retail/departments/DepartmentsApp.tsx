"use client";

// Departments (145, Phase B/D1) — CRUD for the reporting +
// counter-organisation dimension. Owner / supervisor only for
// writes (the API enforces the same pair); cashiers read the list
// through the counter / products screens, not here.
//
// A department is chain-wide (no branch) or branch-specific; its
// manager is optional. Products with no department show under
// "General". Deleting a department that still has products is
// refused by the API (409) — the owner reassigns those products
// first — so a delete can never silently orphan a shelf into
// General. Departments are NOT separate tills.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, apiDelete, apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { filterDepartments } from "@/lib/retail-list-search";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface DepartmentRow {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  name: string;
  code: string | null;
  manager_user_id: string | null;
  manager_name: string | null;
  is_active: boolean;
  /** Phase 4 (168): the counter this department owns as its own
   *  till, or null when it is a reporting group only. */
  counter_no: number | null;
  /** 169: whether this department is a karkhana production section
   * (departments ARE the sections). */
  is_production_section: boolean;
  product_count: number;
}

interface BranchRow {
  id: string;
  name: string;
}

interface StaffRow {
  id: string;
  full_name: string;
  role: string;
}

const emptyForm = { name: "", code: "", branchId: "", managerUserId: "", counterNo: "" };

export default function DepartmentsApp() {
  const [departments, setDepartments] = useState<DepartmentRow[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = useMemo(
    () => filterDepartments(departments, query),
    [departments, query],
  );

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ departments: DepartmentRow[] }>(
        "/api/retail/departments",
      );
      setDepartments(data.departments ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load departments");
    } finally {
      setLoaded(true);
    }
    try {
      const b = await apiGet<{ branches: BranchRow[] }>("/api/branches");
      setBranches(b.branches ?? []);
    } catch {
      setBranches([]);
    }
    try {
      const s = await apiGet<{ staff: StaffRow[] }>("/api/users/staff");
      setStaff(s.staff ?? []);
    } catch {
      setStaff([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch departments in place.
  useRetailRefresh(() => load());

  function startEdit(d: DepartmentRow) {
    setEditingId(d.id);
    setForm({
      name: d.name,
      code: d.code ?? "",
      branchId: d.branch_id ?? "",
      managerUserId: d.manager_user_id ?? "",
      counterNo: d.counter_no === null ? "" : String(d.counter_no),
    });
    setError(null);
    setNotice(null);
  }

  function resetForm() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!form.name.trim()) {
      setError("Department name is required");
      return;
    }
    const counterNo =
      form.counterNo.trim() === "" ? null : Number(form.counterNo);
    if (counterNo !== null && (!Number.isInteger(counterNo) || counterNo < 1)) {
      setError("Counter number must be a positive whole number, or empty for no own counter");
      return;
    }
    setBusy(true);
    try {
      const body = {
        name: form.name.trim(),
        code: form.code.trim() || null,
        branchId: form.branchId || null,
        managerUserId: form.managerUserId || null,
        counterNo,
      };
      if (editingId) {
        // lib/client has no PATCH helper; the generic api() takes it.
        await api(`/api/retail/departments/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setNotice(`"${form.name.trim()}" updated.`);
      } else {
        await apiPost("/api/retail/departments", body);
        setNotice(`"${form.name.trim()}" created.`);
      }
      resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onToggleActive(d: DepartmentRow) {
    setError(null);
    try {
      await api(`/api/retail/departments/${d.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !d.is_active }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function onToggleProduction(d: DepartmentRow) {
    setError(null);
    setNotice(null);
    try {
      await api(`/api/retail/departments/${d.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isProductionSection: !d.is_production_section }),
      });
      setNotice(
        `“${d.name}” is now ${d.is_production_section ? "not a production section" : "a production section"}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function onDelete(d: DepartmentRow) {
    if (
      !confirm(
        `Delete department "${d.name}"? Products in it must be moved first — the API refuses while any product still sits here.`,
      )
    )
      return;
    setError(null);
    try {
      await apiDelete(`/api/retail/departments/${d.id}`);
      setNotice(`"${d.name}" deleted.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Departments"
        subtitle="Organise the catalog and the counter by department — Grocery, Garments, Electronics, Bread, Cakes… Products with no department show under General. Departments report sales; by default they are not separate tills. Switch Department Tills on in System Configuration and give a department its own counter number to make it one."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
          {notice}
        </p>
      )}

      <Card title={editingId ? "Edit department" : "New department"}>
        <form onKeyDown={handleEnterToNextField} onSubmit={onSave} className="grid gap-3 sm:grid-cols-2">
          <Field label="Department name">
            <input
              className={inputCls}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Grocery"
              required
            />
          </Field>
          <Field label="Code (optional)" hint="Short label for reports.">
            <input
              className={inputCls}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              placeholder="e.g. GROC"
            />
          </Field>
          <Field
            label="Branch"
            hint="Chain-wide departments exist in every branch; a branch-specific row overrides for that branch only."
          >
            <select
              className={selectCls}
              value={form.branchId}
              onChange={(e) => setForm({ ...form, branchId: e.target.value })}
            >
              <option value="">Chain-wide (all branches)</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Manager (optional)">
            <select
              className={selectCls}
              value={form.managerUserId}
              onChange={(e) => setForm({ ...form, managerUserId: e.target.value })}
            >
              <option value="">No manager assigned</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name} ({s.role})
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Own counter (optional)"
            hint="Only used when Department Tills is switched on in System Configuration. That counter then sells only this department's products. One counter belongs to one department per branch — leave empty for a reporting group only."
          >
            <input
              className={inputCls}
              type="number"
              min={1}
              value={form.counterNo}
              onChange={(e) => setForm({ ...form, counterNo: e.target.value })}
              placeholder="e.g. 2"
            />
          </Field>
          <div className="flex items-end gap-2">
            <button className={btnCls} disabled={busy}>
              {editingId ? "Save changes" : "Create department"}
            </button>
            {editingId && (
              <button type="button" className={btnGhostCls} onClick={resetForm}>
                Cancel
              </button>
            )}
          </div>
        </form>
      </Card>

      <Card title="All departments">
        {!loaded ? (
          <p className="text-sm text-muted">Loading departments…</p>
        ) : departments.length === 0 ? (
          <EmptyNote>
            No departments yet. Create the first one above — Grocery,
            Garments, Electronics, or Bread / Cakes / Rusk for a bakery.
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
                  placeholder="Search by name, code, branch or manager"
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search departments"
                />
              </label>
              <span className="text-xs text-muted">
                {visible.length} of {departments.length} departments shown
              </span>
            </div>
            {visible.length === 0 ? (
              <EmptyNote>No departments match this search.</EmptyNote>
            ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Name</th>
                  <th className={thCls}>Code</th>
                  <th className={thCls}>Branch</th>
                  <th className={thCls}>Manager</th>
                  <th className={thCls}>Counter</th>
                  <th className={thCls}>Products</th>
                  <th className={thCls}>Production section</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((d) => (
                  <tr key={d.id} className={trCls}>
                    <td className={`${tdCls} font-medium`}>{d.name}</td>
                    <td className={tdCls}>{d.code ?? "—"}</td>
                    <td className={tdCls}>{d.branch_name ?? "Chain-wide"}</td>
                    <td className={tdCls}>{d.manager_name ?? "—"}</td>
                    <td className={tdCls}>
                      {d.counter_no === null ? "—" : `Counter ${d.counter_no}`}
                    </td>
                    <td className={tdCls}>{d.product_count}</td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap items-center gap-2">
                        {d.is_production_section ? (
                          <Pill tone="green">Yes</Pill>
                        ) : (
                          <Pill tone="neutral">No</Pill>
                        )}
                        <button
                          type="button"
                          className={btnGhostCls}
                          onClick={() => void onToggleProduction(d)}
                        >
                          {d.is_production_section ? "Switch off" : "Switch on"}
                        </button>
                      </span>
                    </td>
                    <td className={tdCls}>
                      {d.is_active ? (
                        <Pill tone="green">Active</Pill>
                      ) : (
                        <Pill tone="red">Inactive</Pill>
                      )}
                    </td>
                    <td className={tdCls}>
                      <span className="flex flex-wrap gap-2">
                        <button type="button" className={btnGhostCls} onClick={() => startEdit(d)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className={btnGhostCls}
                          onClick={() => void onToggleActive(d)}
                        >
                          {d.is_active ? "Deactivate" : "Activate"}
                        </button>
                        <button type="button" className={btnDangerCls} onClick={() => void onDelete(d)}>
                          Delete
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
            )}
          </>
        )}
      </Card>
      </div>
    </div>
  );
}
