"use client";

// Bakery recipes (148, Phase B/D4) — the karkhana BOM. Owner /
// supervisor / karigar (the production lead) for reads and writes;
// the APIs enforce the same roles. A recipe makes one sellable
// finished product from raw materials (products marked not
// sellable). The cost preview is SUM ingredient qty x current FEFO
// batch cost — shown, never stored as a price. Changing a recipe
// never rewrites history: production orders snapshot the lines at
// START, so an order already started keeps the old BOM.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiDelete, apiGet, apiPost } from "@/lib/client";
import { CustomFieldsForm } from "../components/CustomFieldsForm";
import {
  emptyBakeryCustomFields,
  type BakeryCustomFields,
} from "@/lib/bakery-custom-fields";
import {
  BakeryPopup,
  ListShortcutHint,
  useBakeryListShortcuts,
} from "@/lib/bakery-popup";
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

interface ProductRow {
  id: string;
  name: string;
  sku: string | null;
  base_unit: string;
  is_sellable: boolean;
  is_active: boolean;
}

interface RecipeLineRow {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  qtyPerYield: number;
  unit: string;
  isOptional: boolean;
}

interface RecipeRow {
  id: string;
  finishedProductId: string;
  finishedProductName: string;
  shelfLifeDays: number | null;
  name: string;
  yieldQty: number;
  yieldUnit: string;
  notes: string | null;
  isActive: boolean;
  /** The department (section) this recipe lives in (169). Null =
   * no department — the recipe shows under "No section". */
  departmentId: string | null;
  departmentName: string | null;
  lines: RecipeLineRow[];
  costPreview: {
    totalCostPaisa: number | null;
    perUnitCostPaisa: number | null;
  };
  /** Baker minutes for one yield (164). */
  labourMinutes: number;
  /** Box / bag cost for one yield, integer paisa (164). */
  packagingCostPaisa: number;
  /** True cost: ingredients + labour + packaging + overhead (164). */
  trueCost: {
    ingredientCostPaisa: number | null;
    labourCostPaisa: number;
    packagingCostPaisa: number;
    overheadCostPaisa: number;
    totalCostPaisa: number | null;
    perUnitCostPaisa: number | null;
  };
}

interface SectionRow {
  id: string;
  name: string;
}

interface LineDraft {
  ingredientProductId: string;
  qtyPerYield: string;
  unit: string;
  isOptional: boolean;
}

const emptyForm = {
  name: "",
  finishedProductId: "",
  yieldQty: "20",
  yieldUnit: "piece",
  notes: "",
  labourMinutes: "0",
  packagingCostRs: "",
  /** "" = take it from the finished product's department;
   * "none" = no section; a uuid = that section. */
  departmentId: "",
  lines: [] as LineDraft[],
};

const emptyLine: LineDraft = {
  ingredientProductId: "",
  qtyPerYield: "",
  unit: "",
  isOptional: false,
};

function rs(paisa: number | null): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

export default function RecipesApp() {
  const [recipes, setRecipes] = useState<RecipeRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sections, setSections] = useState<SectionRow[]>([]);
  /** "all" | a section id | "none" (recipes with no section). */
  const [deptFilter, setDeptFilter] = useState("all");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  const [customFields, setCustomFields] = useState<BakeryCustomFields>(emptyBakeryCustomFields());
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [scaleRecipeId, setScaleRecipeId] = useState("");
  const [scaleQty, setScaleQty] = useState("");
  // New-section popup (owner Dec 27) — a section is created from
  // this page too, in a popup, through the same departments API the
  // Sections page uses. No navigation away.
  const [sectionPopupOpen, setSectionPopupOpen] = useState(false);
  const [sectionName, setSectionName] = useState("");
  const [sectionCode, setSectionCode] = useState("");
  const [sectionError, setSectionError] = useState<string | null>(null);
  const [sectionBusy, setSectionBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs =
        deptFilter === "all"
          ? "?includeInactive=true"
          : deptFilter === "none"
            ? "?includeInactive=true&departmentId=none"
            : `?includeInactive=true&departmentId=${encodeURIComponent(deptFilter)}`;
      const data = await apiGet<{ recipes: RecipeRow[] }>(`/api/bakery/recipes${qs}`);
      setRecipes(data.recipes ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load recipes");
    } finally {
      setLoaded(true);
    }
    try {
      const s = await apiGet<{ sections: SectionRow[] }>("/api/bakery/sections");
      setSections(s.sections ?? []);
    } catch {
      setSections([]);
    }
    try {
      const p = await apiGet<{ products: ProductRow[] }>("/api/retail/products");
      setProducts(p.products ?? []);
    } catch {
      setProducts([]);
    }
    try {
      const f = await apiGet<{ fields: BakeryCustomFields }>("/api/bakery/settings");
      setCustomFields(f.fields ?? emptyBakeryCustomFields());
    } catch {
      setCustomFields(emptyBakeryCustomFields());
    }
  }, [deptFilter]);

  useEffect(() => {
    load();
  }, [load]);

  // "Add recipe to this section" from /bakery/sections lands here
  // with ?departmentId=<id> — pre-select that section's filter and
  // the new-recipe picker.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const dept = new URLSearchParams(window.location.search).get("departmentId");
    if (dept) {
      setDeptFilter(dept);
      setForm((f) => ({ ...f, departmentId: dept }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openNew() {
    setEditingId(null);
    setForm({
      ...emptyForm,
      departmentId: deptFilter !== "all" && deptFilter !== "none" ? deptFilter : "",
    });
    setCustomValues({});
    setError(null);
    setNotice(null);
    setPopupOpen(true);
  }

  function openNewSection() {
    setSectionName("");
    setSectionCode("");
    setSectionError(null);
    setNotice(null);
    setSectionPopupOpen(true);
  }

  async function createSection() {
    const name = sectionName.trim();
    if (!name) {
      setSectionError("Give the new section a name first");
      return;
    }
    // Instant duplicate check against the loaded list (the server
    // enforces the same rule case-insensitively and stays the
    // backstop).
    if (sections.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) {
      setSectionError(`A section named “${name}” already exists`);
      return;
    }
    setSectionError(null);
    setSectionBusy(true);
    try {
      const data = await apiPost<{ department: { id: string; name: string } }>(
        "/api/retail/departments",
        {
          name,
          code: sectionCode.trim() || null,
          isProductionSection: true,
        },
      );
      setSections((ss) =>
        ss.some((s) => s.id === data.department.id)
          ? ss
          : [...ss, { id: data.department.id, name: data.department.name }],
      );
      setSectionPopupOpen(false);
      setNotice(
        `Section “${data.department.name}” created — it is in the filter above and in the recipe form`,
      );
    } catch (e) {
      setSectionError(e instanceof Error ? e.message : "Could not create the section");
    } finally {
      setSectionBusy(false);
    }
  }

  useBakeryListShortcuts({
    onNew: openNew,
    searchRef,
  });

  const finishedProducts = products.filter((p) => p.is_sellable && p.is_active);
  const rawMaterials = products.filter((p) => !p.is_sellable && p.is_active);
  const q = search.trim().toLowerCase();
  const visibleRecipes = q
    ? recipes.filter((r) =>
        [r.name, r.finishedProductName].join(" ").toLowerCase().includes(q),
      )
    : recipes;

  async function submit() {
    setError(null);
    setNotice(null);
    const lines = form.lines
      .filter((l) => l.ingredientProductId && Number(l.qtyPerYield) > 0)
      .map((l) => ({
        ingredientProductId: l.ingredientProductId,
        qtyPerYield: Number(l.qtyPerYield),
        unit: l.unit.trim(),
        isOptional: l.isOptional,
      }));
    if (lines.length === 0) {
      setError("Add at least one ingredient line with a quantity");
      return;
    }
    const body: Record<string, unknown> = {
      name: form.name.trim(),
      finishedProductId: form.finishedProductId,
      yieldQty: Number(form.yieldQty),
      yieldUnit: form.yieldUnit.trim() || "piece",
      notes: form.notes.trim() || null,
      labourMinutes: Number(form.labourMinutes) || 0,
      packagingCostPaisa: Math.round(Number(form.packagingCostRs || 0) * 100),
      lines,
    };
    // "" = leave it to the server (from the finished product's own
    // department); "none" = explicitly no section; a uuid = that section.
    if (form.departmentId === "none") body.departmentId = null;
    else if (form.departmentId) body.departmentId = form.departmentId;
    setBusy(true);
    try {
      if (editingId) {
        const data = await api<{ recipe: RecipeRow }>(`/api/bakery/recipes/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        if (customFields.recipe.length > 0) {
          await api(`/api/bakery/custom-values`, {
            method: "PUT",
            body: JSON.stringify({
              recordType: "recipe",
              recordId: editingId,
              values: customValues,
            }),
          });
        }
        setRecipes((rs) => rs.map((r) => (r.id === editingId ? data.recipe : r)));
        setNotice(`Recipe “${data.recipe.name}” updated — started orders keep their old snapshot`);
      } else {
        const data = await apiPost<{ recipe: RecipeRow }>("/api/bakery/recipes", body);
        if (customFields.recipe.length > 0) {
          await api(`/api/bakery/custom-values`, {
            method: "PUT",
            body: JSON.stringify({
              recordType: "recipe",
              recordId: data.recipe.id,
              values: customValues,
            }),
          });
        }
        setRecipes((rs) => [data.recipe, ...rs]);
        setNotice(`Recipe “${data.recipe.name}” created`);
      }
      setForm(emptyForm);
      setCustomValues({});
      setEditingId(null);
      setPopupOpen(false);
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : "Failed to save recipe");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(recipe: RecipeRow) {
    setEditingId(recipe.id);
    setCustomValues({});
    apiGet<{ values: Record<string, string> }>(
      `/api/bakery/custom-values?recordType=recipe&recordId=${recipe.id}`,
    )
      .then((d) => setCustomValues(d.values ?? {}))
      .catch(() => setCustomValues({}));
    setForm({
      name: recipe.name,
      finishedProductId: recipe.finishedProductId,
      yieldQty: String(recipe.yieldQty),
      yieldUnit: recipe.yieldUnit,
      notes: recipe.notes ?? "",
      labourMinutes: String(recipe.labourMinutes ?? 0),
      packagingCostRs:
        recipe.packagingCostPaisa ? String(recipe.packagingCostPaisa / 100) : "",
      departmentId: recipe.departmentId ?? "none",
      lines: recipe.lines.map((l) => ({
        ingredientProductId: l.ingredientProductId,
        qtyPerYield: String(l.qtyPerYield),
        unit: l.unit,
        isOptional: l.isOptional,
      })),
    });
    setError(null);
    setNotice(null);
    setPopupOpen(true);
  }

  // Delete / activate / deactivate all confirm in a popup on this
  // page (no window.confirm, no navigation).
  const [confirmTarget, setConfirmTarget] = useState<{
    recipe: RecipeRow;
    kind: "delete" | "toggle";
  } | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  async function submitConfirm() {
    if (!confirmTarget) return;
    const { recipe, kind } = confirmTarget;
    setConfirmError(null);
    setBusy(true);
    try {
      if (kind === "toggle") {
        const data = await api<{ recipe: RecipeRow }>(`/api/bakery/recipes/${recipe.id}`, {
          method: "PATCH",
          body: JSON.stringify({ isActive: !recipe.isActive }),
        });
        setRecipes((rs) => rs.map((r) => (r.id === recipe.id ? data.recipe : r)));
        setNotice(
          `Recipe “${recipe.name}” ${recipe.isActive ? "deactivated" : "activated"}`,
        );
      } else {
        await apiDelete(`/api/bakery/recipes/${recipe.id}`);
        setRecipes((rs) => rs.filter((r) => r.id !== recipe.id));
        setNotice(`Recipe “${recipe.name}” deleted`);
      }
      setConfirmTarget(null);
    } catch (e) {
      setConfirmError(e instanceof Error ? e.message : "Failed to update recipe");
    } finally {
      setBusy(false);
    }
  }

  function setLine(i: number, patch: Partial<LineDraft>) {
    setForm((f) => ({
      ...f,
      lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)),
    }));
  }

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Recipes"
        subtitle="Step 2: each recipe says how much raw material one batch needs. Then make a Production Order from it."
        back="sidebar"
        actions={
          <>
            <button type="button" className={btnCls} onClick={openNewSection}>
              + New section
            </button>
            <button type="button" className={btnCls} onClick={openNew}>
              + New recipe
            </button>
          </>
        }
      />
      {loaded ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3" style={{ marginBottom: 16 }}>
          <Card title="Recipes">
            <p className="text-3xl font-bold">{recipes.length}</p>
            <p className="mt-1 text-sm text-muted">recipes in total</p>
          </Card>
          <Card title="Active">
            <p className="text-3xl font-bold">{recipes.filter((r) => r.isActive).length}</p>
            <p className="mt-1 text-sm text-muted">ready to use in production orders</p>
          </Card>
          <Card title="Sections">
            <p className="text-3xl font-bold">{sections.length}</p>
            <p className="mt-1 text-sm text-muted">production sections</p>
          </Card>
        </div>
      ) : null}
      <div className="retail-scroll">
      {error ? <ErrorBox error={error} /> : null}
      {notice ? (
        <p style={{ color: "var(--success, green)" }}>{notice}</p>
      ) : null}
      {!loaded ? (
        <EmptyNote>Loading recipes…</EmptyNote>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <ListShortcutHint items={[{ key: "Alt+N", label: "New recipe" }]} />
          </div>
          {popupOpen ? (
            <BakeryPopup
              title={editingId ? "Edit recipe" : "New recipe"}
              subtitle="One sellable finished product from raw materials. Changing a recipe never rewrites history — started orders keep their old snapshot."
              onClose={() => {
                setPopupOpen(false);
                setEditingId(null);
                setForm(emptyForm);
                setCustomValues({});
              }}
              onSubmit={() => void submit()}
              submitLabel={editingId ? "Save changes" : "Create recipe"}
              busy={busy}
              error={error}
              size="lg"
            >
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Recipe name">
                  <input
                    className={inputCls}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Milk Bread"
                    required
                  />
                </Field>
                <Field label="Finished product (sellable)">
                  <select
                    className={selectCls}
                    value={form.finishedProductId}
                    onChange={(e) => setForm({ ...form, finishedProductId: e.target.value })}
                    required
                  >
                    <option value="">Select a product…</option>
                    {finishedProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Yield quantity">
                  <input
                    className={inputCls}
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={form.yieldQty}
                    onChange={(e) => setForm({ ...form, yieldQty: e.target.value })}
                    required
                  />
                </Field>
                <Field label="Yield unit">
                  <input
                    className={inputCls}
                    value={form.yieldUnit}
                    onChange={(e) => setForm({ ...form, yieldUnit: e.target.value })}
                    placeholder="piece"
                  />
                </Field>
                <Field label="Baker minutes (per yield)">
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    step="0.001"
                    value={form.labourMinutes}
                    onChange={(e) => setForm({ ...form, labourMinutes: e.target.value })}
                    placeholder="0"
                  />
                </Field>
                <Field label="Packaging cost per yield (Rs)">
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.packagingCostRs}
                    onChange={(e) => setForm({ ...form, packagingCostRs: e.target.value })}
                    placeholder="0 — box / bag cost"
                  />
                </Field>
                <Field label="Section">
                  <select
                    className={selectCls}
                    value={form.departmentId}
                    onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                  >
                    <option value="">From the finished product&apos;s department</option>
                    <option value="none">No section</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Notes">
                <input
                  className={inputCls}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Optional notes for the baker"
                />
              </Field>
              <h3 style={{ margin: "12px 0 8px" }}>Ingredients (raw materials)</h3>
              {form.lines.length === 0 ? (
                <EmptyNote>No ingredient lines yet — add one below.</EmptyNote>
              ) : null}
              {form.lines.map((line, i) => (
                <div
                  key={i}
                  style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto auto", gap: 8, marginBottom: 8 }}
                >
                  <select
                    className={selectCls}
                    value={line.ingredientProductId}
                    onChange={(e) => setLine(i, { ingredientProductId: e.target.value })}
                  >
                    <option value="">Select raw material…</option>
                    {rawMaterials.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.base_unit})
                      </option>
                    ))}
                  </select>
                  <input
                    className={inputCls}
                    type="number"
                    min="0.001"
                    step="0.001"
                    placeholder="Qty per yield"
                    value={line.qtyPerYield}
                    onChange={(e) => setLine(i, { qtyPerYield: e.target.value })}
                  />
                  <input
                    className={inputCls}
                    placeholder="Unit (kg, litre…)"
                    value={line.unit}
                    onChange={(e) => setLine(i, { unit: e.target.value })}
                  />
                  <label style={{ display: "flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}>
                    <input
                      type="checkbox"
                      checked={line.isOptional}
                      onChange={(e) => setLine(i, { isOptional: e.target.checked })}
                    />
                    Optional
                  </label>
                  <button
                    type="button"
                    className={btnGhostCls}
                    onClick={() =>
                      setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
              <p style={{ fontSize: 13, opacity: 0.8 }}>
                Optional lines are costed but never stock-deducted.
              </p>
              <CustomFieldsForm
                defs={customFields.recipe}
                values={customValues}
                onChange={setCustomValues}
              />
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setForm((f) => ({ ...f, lines: [...f.lines, { ...emptyLine }] }))}
                >
                  + Add ingredient
                </button>
              </div>
            </BakeryPopup>
          ) : null}

          <Card title="All recipes">
            <div className="mb-4">
              <input
                ref={searchRef}
                className={inputCls}
                type="search"
                placeholder="Search by recipe or finished product…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search recipes"
              />
            </div>
            <div className="mb-4 flex flex-wrap gap-2">
              <button
                type="button"
                className={deptFilter === "all" ? btnCls : btnGhostCls}
                onClick={() => setDeptFilter("all")}
              >
                All sections
              </button>
              {sections.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={deptFilter === s.id ? btnCls : btnGhostCls}
                  onClick={() => setDeptFilter(s.id)}
                >
                  {s.name}
                </button>
              ))}
              <button
                type="button"
                className={deptFilter === "none" ? btnCls : btnGhostCls}
                onClick={() => setDeptFilter("none")}
              >
                No section
              </button>
            </div>
            {recipes.length === 0 ? (
              <EmptyNote>No recipes yet.</EmptyNote>
            ) : visibleRecipes.length === 0 ? (
              <EmptyNote>No recipe matches this search.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table>
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Recipe</th>
                      <th className={thCls}>Finished product</th>
                      <th className={thCls}>Section</th>
                      <th className={thCls}>Yield</th>
                      <th className={thCls}>Cost / yield</th>
                      <th className={thCls}>Cost / unit</th>
                      <th className={thCls}>True cost / unit</th>
                      <th className={thCls}>Lines</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRecipes.map((r) => (
                      <tr key={r.id} className={trCls}>
                        <td className={tdCls}>{r.name}</td>
                        <td className={tdCls}>
                          {r.finishedProductName}
                          {r.shelfLifeDays !== null ? ` · expires in ${r.shelfLifeDays}d` : ""}
                        </td>
                        <td className={tdCls}>{r.departmentName ?? "No section"}</td>
                        <td className={tdCls}>
                          {r.yieldQty} {r.yieldUnit}
                        </td>
                        <td className={tdCls}>{rs(r.costPreview.totalCostPaisa)}</td>
                        <td className={tdCls}>{rs(r.costPreview.perUnitCostPaisa)}</td>
                        <td className={tdCls}>
                          {rs(r.trueCost?.perUnitCostPaisa ?? null)}
                          {r.trueCost && r.trueCost.totalCostPaisa !== null && (
                            <div style={{ fontSize: 12, opacity: 0.75 }}>
                              Ingredients {rs(r.trueCost.ingredientCostPaisa)}
                              {r.trueCost.labourCostPaisa > 0 &&
                                ` · labour ${rs(r.trueCost.labourCostPaisa)}`}
                              {r.trueCost.packagingCostPaisa > 0 &&
                                ` · packing ${rs(r.trueCost.packagingCostPaisa)}`}
                              {r.trueCost.overheadCostPaisa > 0 &&
                                ` · overhead ${rs(r.trueCost.overheadCostPaisa)}`}
                            </div>
                          )}
                        </td>
                        <td className={tdCls}>
                          {r.lines.map((l) => (
                            <div key={l.id}>
                              {l.ingredientName} — {l.qtyPerYield} {l.unit || "—"}
                              {l.isOptional ? " (optional)" : ""}
                            </div>
                          ))}
                        </td>
                        <td className={tdCls}>
                          <Pill tone={r.isActive ? "green" : "neutral"}>
                            {r.isActive ? "Active" : "Inactive"}
                          </Pill>
                        </td>
                        <td className={tdCls}>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button className={btnGhostCls} onClick={() => startEdit(r)}>
                              Edit
                            </button>
                            <button
                              className={btnGhostCls}
                              onClick={() => {
                                setConfirmError(null);
                                setConfirmTarget({ recipe: r, kind: "toggle" });
                              }}
                            >
                              {r.isActive ? "Deactivate" : "Activate"}
                            </button>
                            <button
                              className={btnDangerCls}
                              onClick={() => {
                                setConfirmError(null);
                                setConfirmTarget({ recipe: r, kind: "delete" });
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p style={{ fontSize: 13, opacity: 0.8, marginTop: 8 }}>
              True cost = ingredients + baker time + packaging + overhead.
              Set the baker rate and overhead in Bakery Settings.
            </p>
          </Card>

          <Card title="Scale a recipe">
            <p style={{ fontSize: 13, opacity: 0.8, marginBottom: 12 }}>
              Pick a recipe and a target quantity — every ingredient
              recalculates. The recipe itself never changes.
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <select
                className={selectCls}
                value={scaleRecipeId}
                onChange={(e) => setScaleRecipeId(e.target.value)}
                aria-label="Recipe to scale"
              >
                <option value="">Select a recipe…</option>
                {recipes
                  .filter((r) => r.isActive)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} — one batch makes {r.yieldQty} {r.yieldUnit}
                    </option>
                  ))}
              </select>
              <input
                className={inputCls}
                type="number"
                min="0.001"
                step="0.001"
                placeholder="Make how many?"
                value={scaleQty}
                onChange={(e) => setScaleQty(e.target.value)}
                aria-label="Target quantity"
              />
            </div>
            {(() => {
              const recipe = recipes.find((r) => r.id === scaleRecipeId);
              const target = Number(scaleQty);
              if (!recipe || !target || target <= 0 || recipe.yieldQty <= 0) {
                return (
                  <EmptyNote>
                    Pick a recipe and a quantity to see the scaled ingredients.
                  </EmptyNote>
                );
              }
              const scaledTotal =
                recipe.trueCost?.totalCostPaisa === null ||
                recipe.trueCost?.totalCostPaisa === undefined
                  ? null
                  : Math.round(
                      (recipe.trueCost.totalCostPaisa * target) / recipe.yieldQty,
                    );
              return (
                <div className={tableWrapCls}>
                  <table>
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Ingredient</th>
                        <th className={thCls}>Per batch</th>
                        <th className={thCls}>
                          For {target} {recipe.yieldUnit}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {recipe.lines.map((l) => (
                        <tr key={l.id} className={trCls}>
                          <td className={tdCls}>
                            {l.ingredientName}
                            {l.isOptional ? " (optional)" : ""}
                          </td>
                          <td className={tdCls}>
                            {l.qtyPerYield} {l.unit || "—"}
                          </td>
                          <td className={tdCls}>
                            {Math.round(
                              ((l.qtyPerYield * target) / recipe.yieldQty) * 1000,
                            ) / 1000}{" "}
                            {l.unit || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p style={{ fontSize: 13, marginTop: 8 }}>
                    True cost for {target} {recipe.yieldUnit}:{" "}
                    <strong>{rs(scaledTotal)}</strong>
                    {scaledTotal === null &&
                      " — unknown (one ingredient has no cost yet)."}
                  </p>
                </div>
              );
            })()}
          </Card>
        </>
      )}
      </div>
      {sectionPopupOpen ? (
        <BakeryPopup
          title="New section"
          subtitle="A section is a production team — Biscuit Making, Bread Making, Cake Making. The new section appears in the filter above and in the recipe form right away."
          onClose={() => setSectionPopupOpen(false)}
          onSubmit={() => void createSection()}
          submitLabel="Create section"
          busy={sectionBusy}
          error={sectionError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Section name">
              <input
                className={inputCls}
                value={sectionName}
                onChange={(e) => setSectionName(e.target.value)}
                placeholder="Pastry Making"
                autoFocus
              />
            </Field>
            <Field label="Code (optional)">
              <input
                className={inputCls}
                value={sectionCode}
                onChange={(e) => setSectionCode(e.target.value)}
                placeholder="PST"
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}
      {confirmTarget ? (
        <BakeryPopup
          title={
            confirmTarget.kind === "delete"
              ? `Delete recipe “${confirmTarget.recipe.name}”?`
              : confirmTarget.recipe.isActive
                ? `Deactivate recipe “${confirmTarget.recipe.name}”?`
                : `Activate recipe “${confirmTarget.recipe.name}”?`
          }
          subtitle={
            confirmTarget.kind === "delete"
              ? "The recipe is removed. Orders already started keep their snapshot and are not changed."
              : confirmTarget.recipe.isActive
                ? "A deactivated recipe cannot be used in new production orders. Started orders are not changed."
                : "The recipe can be used in production orders again."
          }
          onClose={() => setConfirmTarget(null)}
          onSubmit={() => void submitConfirm()}
          submitLabel={
            confirmTarget.kind === "delete"
              ? "Delete recipe"
              : confirmTarget.recipe.isActive
                ? "Deactivate"
                : "Activate"
          }
          busy={busy}
          error={confirmError}
        >
          <p style={{ margin: 0 }}>
            {confirmTarget.recipe.name} — makes {confirmTarget.recipe.yieldQty}{" "}
            {confirmTarget.recipe.yieldUnit} of {confirmTarget.recipe.finishedProductName}{" "}
            per batch.
          </p>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
