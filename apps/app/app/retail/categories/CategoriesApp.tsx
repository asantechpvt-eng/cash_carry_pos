"use client";

// Retail Product Categories (Xona full-parity, Nov 2026) —
// /retail/categories. The list is DERIVED from the products that
// carry each name (GET /api/retail/categories): product counts
// plus stock value at cost and at retail. There is no categories
// table, so an empty category cannot exist — "Add New Category"
// opens the catalog with the new name prefilled in the add-product
// form, and a category disappears the moment its last product is
// renamed away. Rename updates every product carrying the old
// name; renaming to a name that already exists merges the two
// (the screen says so, and asks first).
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { filterCategories } from "@/lib/retail-list-search";
import { formatPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  UNCATEGORISED_LABEL,
  parseNewCategoryName,
  type RetailCategoryRow,
} from "@/lib/retail-categories";
import {
  parseGroupingName,
  type GroupingKind,
  type GroupingLists,
  type GroupingRow,
} from "@/lib/retail-product-grouping";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  StatCard,
  btnCls,
  btnDangerCls,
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

const GROUPING_TITLES: Record<GroupingKind, { title: string; singular: string; parentLabel: string | null }> = {
  "line-item": { title: "Line Items", singular: "line item", parentLabel: null },
  subcategory: { title: "Sub Categories", singular: "sub-category", parentLabel: "Line Item" },
  "product-group": { title: "Product Groups", singular: "product group", parentLabel: "Sub Category" },
};

/** (170, Candela C2) One management section for a hierarchy level:
 *  add (with parent pick), inline rename (Enter saves, Escape
 *  cancels — the same rule as the categories table), delete with
 *  the API's in-use guard. A row with products cannot be deleted
 *  until those products move — the API says so in plain words. */
function GroupingSection({
  kind,
  rows,
  parents,
  onReload,
}: {
  kind: GroupingKind;
  rows: GroupingRow[];
  parents: GroupingRow[];
  onReload: () => void;
}) {
  const meta = GROUPING_TITLES[kind];
  const [newName, setNewName] = useState("");
  const [newParent, setNewParent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [query, setQuery] = useState("");
  const visible = rows.filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()));

  async function call(method: string, body: Record<string, unknown>) {
    const res = await fetch("/api/retail/product-grouping", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? "Could not save.");
    return data;
  }

  async function add() {
    const parsed = parseGroupingName(newName);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await call("POST", { kind, name: parsed.name, parentId: newParent || null });
      setNotice(`"${parsed.name}" added.`);
      setNewName("");
      setNewParent("");
      onReload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveRename(row: GroupingRow) {
    const to = renameTo.trim();
    if (to === row.name) {
      setRenamingId(null);
      return;
    }
    const parsed = parseGroupingName(to);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call("PATCH", { kind, id: row.id, name: parsed.name });
      setNotice(`"${row.name}" renamed to "${parsed.name}".`);
      setRenamingId(null);
      onReload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: GroupingRow) {
    if (
      !window.confirm(
        `Delete ${meta.singular} "${row.name}"?${row.product_count > 0 ? ` It is used by ${row.product_count} product${row.product_count === 1 ? "" : "s"} — the delete will be refused until those products move.` : ""}`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await call("DELETE", { kind, id: row.id });
      setNotice(`"${row.name}" deleted.`);
      onReload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title={meta.title}>
      <div
        className="flex flex-wrap items-end gap-3"
        onKeyDown={(e) =>
          handleEnterToNextField(e, () => {
            if (!busy) void add();
          })
        }
      >
        <label className="text-sm text-muted">
          {meta.singular === "line item" ? "Line item name" : meta.singular === "sub-category" ? "Sub-category name" : "Product group name"}
          <input
            type="text"
            className={inputCls}
            value={newName}
            maxLength={120}
            placeholder={kind === "line-item" ? "e.g. Grocery" : kind === "subcategory" ? "e.g. Basmati Rice" : "e.g. Premium Rice"}
            onChange={(e) => setNewName(e.target.value)}
            aria-label={`New ${meta.singular} name`}
          />
        </label>
        {meta.parentLabel && (
          <label className="text-sm text-muted">
            {meta.parentLabel}
            <select
              className={inputCls}
              value={newParent}
              onChange={(e) => setNewParent(e.target.value)}
              aria-label={`Parent ${meta.parentLabel.toLowerCase()}`}
            >
              <option value="">No {meta.parentLabel.toLowerCase()}</option>
              {parents.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        )}
        <button type="button" className={btnCls} disabled={busy} onClick={() => void add()}>
          Add {meta.singular}
        </button>
      </div>
      {notice && (
        <p className="mt-3 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted">
          No {meta.singular}s yet — add the first one above. Products pick theirs in the catalog form.
        </p>
      ) : (
        <>
          <div className="mb-3 mt-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Search
              <input
                type="text"
                className={inputCls}
                value={query}
                placeholder={`Search ${meta.title.toLowerCase()}`}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={`Search ${meta.title.toLowerCase()}`}
              />
            </label>
            <span className="text-xs text-muted">
              {visible.length} of {rows.length} shown
            </span>
          </div>
          {visible.length === 0 ? (
            <EmptyNote>No {meta.singular}s match this search.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>{meta.singular === "line item" ? "Line Item" : meta.singular === "sub-category" ? "Sub Category" : "Product Group"}</th>
                    {meta.parentLabel && <th className={thCls}>{meta.parentLabel}</th>}
                    <th className={thNumCls}>Products</th>
                    <th className={thCls}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((r) => (
                    <tr key={r.id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdCls} font-medium text-ink`}>
                        {renamingId === r.id ? (
                          <input
                            type="text"
                            className={inputCls}
                            value={renameTo}
                            maxLength={120}
                            autoFocus
                            onChange={(e) => setRenameTo(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void saveRename(r);
                              } else if (e.key === "Escape") {
                                setRenamingId(null);
                              }
                            }}
                          />
                        ) : (
                          r.name
                        )}
                      </td>
                      {meta.parentLabel && (
                        <td className={tdCls}>
                          {r.parent_id ? (parents.find((p) => p.id === r.parent_id)?.name ?? "—") : "—"}
                        </td>
                      )}
                      <td className={tdNumCls}>{r.product_count}</td>
                      <td className={tdCls}>
                        {renamingId === r.id ? (
                          <span className="flex flex-wrap gap-2">
                            <button type="button" className={btnCls} disabled={busy} onClick={() => void saveRename(r)}>
                              {busy ? "Saving…" : "Save"}
                            </button>
                            <button type="button" className={btnGhostCls} disabled={busy} onClick={() => setRenamingId(null)}>
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <span className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => {
                                setRenamingId(r.id);
                                setRenameTo(r.name);
                                setError(null);
                              }}
                            >
                              Rename
                            </button>
                            <button type="button" className={btnDangerCls} disabled={busy} onClick={() => void remove(r)}>
                              Delete
                            </button>
                          </span>
                        )}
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
  );
}

export default function CategoriesApp() {
  const router = useRouter();
  const [rows, setRows] = useState<RetailCategoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newError, setNewError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // (170, Candela C2) Grouping hierarchy — best-effort like the
  // departments on the catalog: a 403 means the module is off.
  const [grouping, setGrouping] = useState<GroupingLists | null>(null);
  const loadGrouping = useCallback(async () => {
    try {
      const g = await apiGet<GroupingLists>("/api/retail/product-grouping");
      setGrouping({
        lineItems: g.lineItems ?? [],
        subcategories: g.subcategories ?? [],
        productGroups: g.productGroups ?? [],
      });
    } catch {
      setGrouping({ lineItems: [], subcategories: [], productGroups: [] });
    }
  }, []);
  const visible = useMemo(
    () => filterCategories(rows ?? [], query),
    [rows, query],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ categories: RetailCategoryRow[] }>("/api/retail/categories");
      setRows(res.categories);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch categories + grouping in place.
  useRetailRefresh(() => {
    void load();
    void loadGrouping();
  });

  useEffect(() => {
    void loadGrouping();
  }, [loadGrouping]);

  const totals = (rows ?? []).reduce(
    (t, r) => ({
      products: t.products + r.product_count,
      cost: t.cost + r.cost_value_paisa,
      retail: t.retail + r.retail_value_paisa,
    }),
    { products: 0, cost: 0, retail: 0 },
  );

  function startRename(row: RetailCategoryRow) {
    setRenaming(row.category);
    setRenameTo(row.category);
    setRenameError(null);
    setNotice(null);
  }

  async function saveRename(row: RetailCategoryRow) {
    const to = renameTo.trim();
    if (to === row.category) {
      setRenaming(null);
      return;
    }
    if (to !== "" && (rows ?? []).some((r) => r.category === to)) {
      if (
        !window.confirm(
          `"${to}" already exists — renaming will MERGE "${row.label}" into it. Continue?`,
        )
      ) {
        return;
      }
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const res = await fetch("/api/retail/categories", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: row.category, to }),
      });
      const data = (await res.json().catch(() => ({}))) as { updated?: number; error?: string };
      if (!res.ok) throw new Error(data.error ?? "The category could not be renamed.");
      setNotice(
        `"${row.label}" renamed to "${to === "" ? UNCATEGORISED_LABEL : to}" — ${data.updated ?? 0} product${(data.updated ?? 0) === 1 ? "" : "s"} updated.`,
      );
      setRenaming(null);
      await load();
    } catch (e) {
      setRenameError((e as Error).message);
    } finally {
      setRenameBusy(false);
    }
  }

  function addNewCategory() {
    const parsed = parseNewCategoryName(newName);
    if ("error" in parsed) {
      setNewError(parsed.error);
      return;
    }
    setNewError(null);
    // No empty category can exist without a table: the new name
    // becomes real when its first product is saved. The catalog
    // opens with the name prefilled in the add-product form.
    router.push(`/retail/products?newCategory=${encodeURIComponent(parsed.name)}`);
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Product Categories"
        subtitle="Every category on the shelf, with its products and stock value. Categories come from the products that carry them — there is no separate list to keep in sync."
        back="sidebar"
        tone="light"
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
        <StatCard label="Categories" value={String(rows?.length ?? 0)} sub="Distinct names on active products" icon={<span aria-hidden>▦</span>} />
        <StatCard label="Products" value={String(totals.products)} sub="Across all categories" icon={<span aria-hidden>▤</span>} />
        <StatCard label="Stock at cost" value={formatPaisa(totals.cost)} sub="Units on hand × batch cost" icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Stock at retail" value={formatPaisa(totals.retail)} sub="Units on hand × sale price" icon={<span aria-hidden>Rs</span>} />
      </div>

      <Card title="Add new category">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm text-muted">
            Category name
            <input
              type="text"
              className={inputCls}
              value={newName}
              maxLength={120}
              placeholder="e.g. Rice"
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addNewCategory();
                }
              }}
            />
          </label>
          <button type="button" className={btnCls} onClick={addNewCategory}>
            Add category — open catalog
          </button>
          <span className="text-xs text-muted">
            A category becomes real when its first product is saved — the catalog opens with this name prefilled.
          </span>
        </div>
        <ErrorBox error={newError} onDismiss={() => setNewError(null)} />
      </Card>

      {/* (170, Candela C2) The REAL hierarchy above the flat
          category text: Line Item > Sub Category > Product Group.
          Add, rename inline, delete (refused while products use
          the row). The flat categories below are unchanged. */}
      {grouping && (
        <>
          <GroupingSection
            kind="line-item"
            rows={grouping.lineItems}
            parents={[]}
            onReload={() => void loadGrouping()}
          />
          <GroupingSection
            kind="subcategory"
            rows={grouping.subcategories}
            parents={grouping.lineItems}
            onReload={() => void loadGrouping()}
          />
          <GroupingSection
            kind="product-group"
            rows={grouping.productGroups}
            parents={grouping.subcategories}
            onReload={() => void loadGrouping()}
          />
        </>
      )}

      <Card title="Categories">
        {loading && !rows && <p className="text-sm text-muted">Loading categories…</p>}        {rows && rows.length === 0 && (
          <EmptyNote>No categories yet. Add a product in the catalog and its category appears here.</EmptyNote>
        )}
        {rows && rows.length > 0 && (
          <>
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <label className="text-sm text-muted">
                Search
                <input
                  type="text"
                  className={inputCls}
                  value={query}
                  placeholder="Search by category name"
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search categories"
                />
              </label>
              <span className="text-xs text-muted">
                {visible.length} of {rows.length} categories shown
              </span>
            </div>
            {visible.length === 0 ? (
              <EmptyNote>No categories match this search.</EmptyNote>
            ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Category</th>
                  <th className={thNumCls}>Products</th>
                  <th className={thNumCls}>Units in stock</th>
                  <th className={thNumCls}>Stock at cost</th>
                  <th className={thNumCls}>Stock at retail</th>
                  <th className={thNumCls}>Profit (est.)</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.category || "(none)"} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>
                      {renaming === r.category ? (
                        <input
                          type="text"
                          className={inputCls}
                          value={renameTo}
                          maxLength={120}
                          autoFocus
                          onChange={(e) => setRenameTo(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void saveRename(r);
                            } else if (e.key === "Escape") {
                              setRenaming(null);
                            }
                          }}
                          placeholder="Uncategorised (leave empty)"
                        />
                      ) : (
                        <>
                          {r.label}
                          {r.category === "" && (
                            <span className="ml-2 text-xs text-muted">products with no category</span>
                          )}
                        </>
                      )}
                    </td>
                    <td className={tdNumCls}>{r.product_count}</td>
                    <td className={tdNumCls}>{Math.round(r.stock_qty * 1000) / 1000}</td>
                    <td className={tdNumCls}>{formatPaisa(r.cost_value_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.retail_value_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.profit_value_paisa)}</td>
                    <td className={tdCls}>
                      {renaming === r.category ? (
                        <span className="flex flex-wrap gap-2">
                          <button type="button" className={btnCls} disabled={renameBusy} onClick={() => void saveRename(r)}>
                            {renameBusy ? "Saving…" : "Save"}
                          </button>
                          <button type="button" className={btnGhostCls} disabled={renameBusy} onClick={() => setRenaming(null)}>
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <span className="flex flex-wrap gap-2">
                          <Link
                            href={`/retail/products?category=${encodeURIComponent(r.category)}`}
                            className={btnGhostCls}
                          >
                            View products
                          </Link>
                          <button type="button" className={btnGhostCls} onClick={() => startRename(r)}>
                            Rename
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
            )}
          </>
        )}
        <ErrorBox error={renameError} onDismiss={() => setRenameError(null)} />
        <p className="mt-3 text-xs text-muted">
          Renaming to a name that already exists merges the two categories. A category with no products left disappears on its own — there is nothing to delete.
        </p>
      </Card>
      </div>
    </div>
  );
}
