"use client";

// Inventory Sections & Vendors (069, desi pack) — the owner's one
// simple place to manage the kitchen sections and the vendors
// (suppliers) stock is bought from. Sections start as the standard
// eight; the owner can add, rename or deactivate — never delete, so
// history always keeps its names. Vendors are the existing suppliers
// records (017); this is a second, section-focused window onto them.

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost, apiPut, type SupplierRow } from "@/lib/client";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../components/ui";

interface SectionRow {
  id: string;
  name: string;
  is_active: boolean;
  sort_order: number;
  ingredient_count: number;
  staff_count: number;
}

export default function SectionsManager() {
  const [sections, setSections] = useState<SectionRow[]>([]);
  const [vendors, setVendors] = useState<SupplierRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [newSection, setNewSection] = useState("");
  const [renames, setRenames] = useState<Record<string, string>>({});
  // Vendor editor state.
  const [editingVendorId, setEditingVendorId] = useState<string | null>(null);
  const [vendorName, setVendorName] = useState("");
  const [vendorPhone, setVendorPhone] = useState("");
  const [vendorNotes, setVendorNotes] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, v] = await Promise.all([
        apiGet<{ sections: SectionRow[] }>("/api/inventory/sections?includeInactive=true"),
        apiGet<{ suppliers: SupplierRow[] }>("/api/inventory/suppliers?includeInactive=true"),
      ]);
      setSections(s.sections);
      setVendors(v.suppliers);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sections");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const flash = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  async function addSection(e: React.FormEvent) {
    e.preventDefault();
    if (!newSection.trim()) return;
    setBusy(true);
    try {
      await apiPost("/api/inventory/sections", { name: newSection.trim() });
      setNewSection("");
      flash(`Section added: ${newSection.trim()}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the section");
    } finally {
      setBusy(false);
    }
  }

  async function renameSection(s: SectionRow) {
    const name = (renames[s.id] ?? s.name).trim();
    if (!name || name === s.name) return;
    setBusy(true);
    try {
      await apiPut(`/api/inventory/sections/${s.id}`, { name });
      flash(`Section renamed to ${name}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not rename the section");
    } finally {
      setBusy(false);
    }
  }

  async function toggleSection(s: SectionRow) {
    setBusy(true);
    try {
      await apiPut(`/api/inventory/sections/${s.id}`, { isActive: !s.is_active });
      flash(s.is_active ? `Section deactivated: ${s.name}.` : `Section reactivated: ${s.name}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the section");
    } finally {
      setBusy(false);
    }
  }

  function startEditVendor(v: SupplierRow) {
    setEditingVendorId(v.id);
    setVendorName(v.name);
    setVendorPhone(v.phone ?? "");
    setVendorNotes(v.notes ?? "");
  }
  function resetVendor() {
    setEditingVendorId(null);
    setVendorName("");
    setVendorPhone("");
    setVendorNotes("");
  }

  async function saveVendor(e: React.FormEvent) {
    e.preventDefault();
    if (!vendorName.trim()) return setError("Vendor name is required");
    setBusy(true);
    try {
      const payload = {
        name: vendorName.trim(),
        phone: vendorPhone.trim() || null,
        notes: vendorNotes.trim() || null,
      };
      if (editingVendorId) {
        await apiPut(`/api/inventory/suppliers/${editingVendorId}`, payload);
        flash(`Vendor updated: ${payload.name}.`);
      } else {
        await apiPost("/api/inventory/suppliers", payload);
        flash(`Vendor added: ${payload.name}.`);
      }
      resetVendor();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the vendor");
    } finally {
      setBusy(false);
    }
  }

  async function toggleVendor(v: SupplierRow) {
    setBusy(true);
    try {
      await apiPut(`/api/inventory/suppliers/${v.id}`, { isActive: !v.is_active });
      flash(v.is_active ? `Vendor deactivated: ${v.name}.` : `Vendor reactivated: ${v.name}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the vendor");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-ink">Inventory Sections &amp; Vendors</h1>
        <p className="mt-1 text-sm text-muted">
          Sections are the parts of your kitchen — each ingredient belongs to one section,
          each staff member can be assigned to one, and stock demands come from sections.
          Vendors are who you buy stock from; an ingredient&apos;s usual vendor is set in
          Inventory → Ingredients.
        </p>
      </div>
      <ErrorBox error={error} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-300">
          {notice}
        </p>
      )}

      <Card title="Sections">
        {sections.length === 0 ? (
          <EmptyNote>No sections yet — add your first one below.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {sections.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-3">
                <input
                  className={`${inputCls} max-w-[240px]`}
                  value={renames[s.id] ?? s.name}
                  onChange={(e) => setRenames((r) => ({ ...r, [s.id]: e.target.value }))}
                  aria-label={`Section name (${s.name})`}
                />
                <span className="text-xs text-faint">
                  {s.ingredient_count} ingredient{s.ingredient_count === 1 ? "" : "s"} ·{" "}
                  {s.staff_count} staff
                </span>
                {!s.is_active && (
                  <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-semibold text-red-300">
                    Inactive
                  </span>
                )}
                <span className="ml-auto flex gap-2">
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={busy || (renames[s.id] ?? s.name).trim() === s.name}
                    onClick={() => void renameSection(s)}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={busy}
                    onClick={() => void toggleSection(s)}
                  >
                    {s.is_active ? "Deactivate" : "Reactivate"}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={addSection} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <Field label="New section">
            <input
              className={inputCls}
              value={newSection}
              onChange={(e) => setNewSection(e.target.value)}
              placeholder="e.g. Karahi"
            />
          </Field>
          <button type="submit" className={btnCls} disabled={busy || !newSection.trim()}>
            Add section
          </button>
        </form>
      </Card>

      <Card title="Vendors">
        {vendors.length === 0 ? (
          <EmptyNote>No vendors yet — add the first one below (the dairy supplier, the drinks company…).</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {vendors.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="font-medium text-ink">{v.name}</span>
                {v.phone && <span className="text-sm text-muted">{v.phone}</span>}
                {v.notes && <span className="text-sm text-faint">{v.notes}</span>}
                {!v.is_active && (
                  <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-semibold text-red-300">
                    Inactive
                  </span>
                )}
                <span className="ml-auto flex gap-2">
                  <button type="button" className={btnGhostCls} disabled={busy} onClick={() => startEditVendor(v)}>
                    Edit
                  </button>
                  <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void toggleVendor(v)}>
                    {v.is_active ? "Deactivate" : "Reactivate"}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={saveVendor} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
          <Field label="Vendor name">
            <input
              className={inputCls}
              value={vendorName}
              onChange={(e) => setVendorName(e.target.value)}
              placeholder="e.g. Dairy Supplier"
              required
            />
          </Field>
          <Field label="Phone (optional)">
            <input
              className={inputCls}
              value={vendorPhone}
              onChange={(e) => setVendorPhone(e.target.value)}
              placeholder="03xx-xxxxxxx"
            />
          </Field>
          <Field label="Note (optional)">
            <input
              className={inputCls}
              value={vendorNotes}
              onChange={(e) => setVendorNotes(e.target.value)}
              placeholder="e.g. Milk & yogurt, daily"
            />
          </Field>
          <button type="submit" className={btnCls} disabled={busy || !vendorName.trim()}>
            {editingVendorId ? "Save vendor" : "Add vendor"}
          </button>
          {editingVendorId && (
            <button type="button" className={btnGhostCls} onClick={resetVendor}>
              Cancel
            </button>
          )}
        </form>
      </Card>
    </div>
  );
}
