"use client";

// Bakery sections (169) — departments ARE the production sections:
// the list is the departments table with production stats (karigars,
// recipes, stock value, open demands). Owner / supervisor assign
// karigars, toggle which departments are production sections, and
// create new sections (a section is a department); everyone reads
// the list, the stock view and the recipes that live in a section.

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

interface SectionRow {
  id: string;
  name: string;
  code: string | null;
  branchId: string | null;
  branchName: string | null;
  managerName: string | null;
  isActive: boolean;
  isProductionSection: boolean;
  karigars: Array<{ id: string; name: string }>;
  recipeCount: number;
  stockValuePaisa: number;
  openDemandCount: number;
}

interface KarigarUserRow {
  id: string;
  name: string;
  email: string | null;
  departmentId: string | null;
  departmentName: string | null;
}

interface BalanceRow {
  productId: string;
  productName: string;
  unit: string;
  balanceQty: number;
  stockValuePaisa: number;
}

interface HistoryRow {
  id: string;
  productId: string;
  productName: string;
  qty: number;
  kind: string;
  batchId: string | null;
  batchNo: string | null;
  unitCostPaisa: number | null;
  refType: string | null;
  refId: string | null;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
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

function rs(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function qty(n: number): string {
  return Number(n).toLocaleString("en-PK", { maximumFractionDigits: 3 });
}

const emptyNewSection = {
  name: "",
  code: "",
  branchId: "",
  managerUserId: "",
};

export default function SectionsApp() {
  const [sections, setSections] = useState<SectionRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [productionOnly, setProductionOnly] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Lookups for the new-section popup.
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [customFields, setCustomFields] = useState<BakeryCustomFields>(
    emptyBakeryCustomFields(),
  );

  // New-section popup.
  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState(emptyNewSection);
  const [popupError, setPopupError] = useState<string | null>(null);

  // Assign-karigar popup.
  const [assignSection, setAssignSection] = useState<SectionRow | null>(null);
  const [karigarUsers, setKarigarUsers] = useState<KarigarUserRow[]>([]);
  const [assignUserId, setAssignUserId] = useState("");

  // Section stock popup (+ its Issue / Return / Adjust / Wastage popups).
  const [stockSection, setStockSection] = useState<SectionRow | null>(null);
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [stockLoaded, setStockLoaded] = useState(false);
  const [stockAction, setStockAction] = useState<
    | { kind: "issue" | "return" | "adjust" | "wastage"; productId: string; productName: string; unit: string; balanceQty: number }
    | null
  >(null);
  const [stockQty, setStockQty] = useState("");
  const [stockNote, setStockNote] = useState("");

  // Custom-fields popup for one section.
  const [fieldsSection, setFieldsSection] = useState<SectionRow | null>(null);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});

  // Recipes popup — the section's recipes, read on this page from
  // the same recipes API the Recipes page uses (department filter).
  const [recipesSection, setRecipesSection] = useState<SectionRow | null>(null);
  const [sectionRecipes, setSectionRecipes] = useState<
    Array<{
      id: string;
      name: string;
      finishedProductName: string;
      yieldQty: number;
      yieldUnit: string;
    }>
  >([]);
  const [recipesLoaded, setRecipesLoaded] = useState(false);

  // Switch-production confirm popup.
  const [toggleTarget, setToggleTarget] = useState<SectionRow | null>(null);

  // Inline remove-baker confirm, inside the assign popup.
  const [pendingRemove, setPendingRemove] = useState<{
    userId: string;
    name: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ sections: SectionRow[] }>(
        `/api/bakery/sections${productionOnly ? "?productionOnly=1" : ""}`,
      );
      setSections(data.sections ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sections");
    } finally {
      setLoaded(true);
    }
  }, [productionOnly]);

  const loadLookups = useCallback(async () => {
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
    try {
      const f = await apiGet<{ fields: BakeryCustomFields }>("/api/bakery/settings");
      setCustomFields(f.fields ?? emptyBakeryCustomFields());
    } catch {
      setCustomFields(emptyBakeryCustomFields());
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadLookups();
  }, [loadLookups]);

  useBakeryListShortcuts({
    onNew: () => {
      setPopupError(null);
      setNewForm(emptyNewSection);
      setNewOpen(true);
    },
    searchRef,
  });

  const q = search.trim().toLowerCase();
  const visible = q
    ? sections.filter((s) =>
        [s.name, s.code ?? "", s.branchName ?? "", s.managerName ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : sections;

  async function createSection() {
    if (!newForm.name.trim()) {
      setPopupError("Give the new section a name first");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/retail/departments", {
        name: newForm.name.trim(),
        code: newForm.code.trim() || null,
        branchId: newForm.branchId || null,
        managerUserId: newForm.managerUserId || null,
        isProductionSection: true,
      });
      setNewOpen(false);
      setNewForm(emptyNewSection);
      setNotice(`Section “${newForm.name.trim()}” created`);
      await load();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not create the section");
    } finally {
      setBusy(false);
    }
  }

  async function submitToggleProduction() {
    if (!toggleTarget) return;
    const section = toggleTarget;
    setPopupError(null);
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const data = await api<{ section: { isProductionSection: boolean } }>(
        `/api/bakery/sections/${section.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ isProductionSection: !section.isProductionSection }),
        },
      );
      setSections((ss) =>
        ss.map((s) =>
          s.id === section.id
            ? { ...s, isProductionSection: data.section.isProductionSection }
            : s,
        ),
      );
      setNotice(
        `“${section.name}” is now ${data.section.isProductionSection ? "a production section" : "not a production section — no demands, recipes or stock issues"}`,
      );
      setToggleTarget(null);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not update the section");
    } finally {
      setBusy(false);
    }
  }

  async function openRecipes(section: SectionRow) {
    setRecipesSection(section);
    setRecipesLoaded(false);
    setSectionRecipes([]);
    try {
      const data = await apiGet<{
        recipes: Array<{
          id: string;
          name: string;
          finishedProductName: string;
          yieldQty: number;
          yieldUnit: string;
        }>;
      }>(`/api/bakery/recipes?departmentId=${section.id}`);
      setSectionRecipes(data.recipes ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load recipes");
      setSectionRecipes([]);
    } finally {
      setRecipesLoaded(true);
    }
  }

  async function openAssign(section: SectionRow) {
    setError(null);
    setAssignSection(section);
    setAssignUserId("");
    setPendingRemove(null);
    try {
      const data = await apiGet<{ karigars: KarigarUserRow[] }>(
        `/api/bakery/sections/${section.id}/karigars`,
      );
      setKarigarUsers(data.karigars ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load bakers");
      setKarigarUsers([]);
    }
  }

  async function assignKarigar() {
    if (!assignSection || !assignUserId) {
      setError("Pick a baker to assign first");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await apiPost(`/api/bakery/sections/${assignSection.id}/karigars`, {
        userId: assignUserId,
      });
      setNotice("Baker assigned to this section");
      setAssignSection(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not assign the baker");
    } finally {
      setBusy(false);
    }
  }

  async function removeKarigar(userId: string, name: string) {
    if (!assignSection) return;
    setError(null);
    setPendingRemove(null);
    try {
      await apiDelete(
        `/api/bakery/sections/${assignSection.id}/karigars?userId=${encodeURIComponent(userId)}`,
      );
      setNotice(`${name} is no longer assigned to this section`);
      await load();
      const data = await apiGet<{ karigars: KarigarUserRow[] }>(
        `/api/bakery/sections/${assignSection.id}/karigars`,
      );
      setKarigarUsers(data.karigars ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove the baker");
    }
  }

  async function openStock(section: SectionRow) {
    setStockSection(section);
    setStockLoaded(false);
    setStockAction(null);
    try {
      const data = await apiGet<{ balances: BalanceRow[]; history: HistoryRow[] }>(
        `/api/bakery/sections/${section.id}/stock`,
      );
      setBalances(data.balances ?? []);
      setHistory(data.history ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load section stock");
      setBalances([]);
      setHistory([]);
    } finally {
      setStockLoaded(true);
    }
  }

  function startStockAction(
    kind: "issue" | "return" | "adjust" | "wastage",
    row: BalanceRow,
  ) {
    setStockAction({
      kind,
      productId: row.productId,
      productName: row.productName,
      unit: row.unit,
      balanceQty: row.balanceQty,
    });
    setStockQty(kind === "adjust" ? String(row.balanceQty) : "");
    setStockNote("");
    setPopupError(null);
  }

  async function submitStockAction() {
    if (!stockSection || !stockAction) return;
    const amount = Number(stockQty);
    if (!Number.isFinite(amount) || amount < 0) {
      setPopupError("Enter a quantity of 0 or more");
      return;
    }
    if (stockAction.kind !== "issue" && stockAction.kind !== "adjust" && amount <= 0) {
      setPopupError("Enter a quantity greater than zero");
      return;
    }
    if (stockAction.kind === "adjust" && !stockNote.trim()) {
      setPopupError("An adjustment needs a reason — write why the count changed");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      const body =
        stockAction.kind === "adjust"
          ? { productId: stockAction.productId, countedQty: amount, note: stockNote.trim() }
          : { productId: stockAction.productId, qty: amount, note: stockNote.trim() || undefined };
      await apiPost(
        `/api/bakery/sections/${stockSection.id}/stock/${stockAction.kind}`,
        body,
      );
      setNotice(
        stockAction.kind === "issue"
          ? `${qty(amount)} ${stockAction.unit} of ${stockAction.productName} issued to ${stockSection.name}`
          : stockAction.kind === "return"
            ? `${qty(amount)} ${stockAction.unit} of ${stockAction.productName} returned to the store room`
            : stockAction.kind === "adjust"
              ? `${stockAction.productName} in ${stockSection.name} adjusted to ${qty(amount)} ${stockAction.unit}`
              : `${qty(amount)} ${stockAction.unit} of ${stockAction.productName} written off as wastage`,
      );
      setStockAction(null);
      await openStock(stockSection);
      await load();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the stock change");
    } finally {
      setBusy(false);
    }
  }

  function openFields(section: SectionRow) {
    setFieldsSection(section);
    setFieldValues({});
    apiGet<{ values: Record<string, string> }>(
      `/api/bakery/custom-values?recordType=department&recordId=${section.id}`,
    )
      .then((d) => setFieldValues(d.values ?? {}))
      .catch(() => setFieldValues({}));
  }

  async function saveFields() {
    if (!fieldsSection) return;
    setPopupError(null);
    setBusy(true);
    try {
      await api(`/api/bakery/custom-values`, {
        method: "PUT",
        body: JSON.stringify({
          recordType: "department",
          recordId: fieldsSection.id,
          values: fieldValues,
        }),
      });
      setNotice(`Extra fields for “${fieldsSection.name}” saved`);
      setFieldsSection(null);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the extra fields");
    } finally {
      setBusy(false);
    }
  }

  const stockActionTitle =
    stockAction?.kind === "issue"
      ? `Issue ${stockAction.productName} to ${stockSection?.name ?? ""}`
      : stockAction?.kind === "return"
        ? `Return ${stockAction.productName} to the store room`
        : stockAction?.kind === "adjust"
          ? `Adjust ${stockAction.productName} in ${stockSection?.name ?? ""}`
          : `Write off ${stockAction?.productName ?? ""} as wastage`;

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Sections"
        subtitle="Each section is a production team. Add a section, assign its bakers, then the section can raise demands and hold recipes and stock."
        back="sidebar"
        actions={
          <button
            type="button"
            className={btnCls}
            onClick={() => {
              setPopupError(null);
              setNewForm(emptyNewSection);
              setNewOpen(true);
            }}
          >
            + New section
          </button>
        }
      />
      {loaded && sections.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 py-2">
          <Pill tone="neutral">{sections.length} sections</Pill>
          <Pill tone="green">
            {sections.filter((s) => s.isProductionSection).length} production sections
          </Pill>
          <Pill
            tone={sections.reduce((n, s) => n + s.openDemandCount, 0) > 0 ? "amber" : "neutral"}
          >
            {sections.reduce((n, s) => n + s.openDemandCount, 0)} open demands
          </Pill>
        </div>
      ) : null}
      <div className="retail-scroll">
      <ListShortcutHint items={[{ key: "Alt+N", label: "New section" }]} />
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      {!loaded ? (
        <EmptyNote>Loading sections…</EmptyNote>
      ) : sections.length === 0 ? (
        <EmptyNote>
          No departments yet — create the first section above (Bread, Cakes, Rusk…).
          A section is a department, so it also appears in Departments.
        </EmptyNote>
      ) : (
        <Card title="All sections">
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <input
              ref={searchRef}
              className={inputCls}
              type="search"
              placeholder="Search by section, code, branch or manager…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search sections"
            />
            <div className="flex gap-2">
              <button
                type="button"
                className={productionOnly ? btnCls : btnGhostCls}
                onClick={() => setProductionOnly(false)}
              >
                All
              </button>
              <button
                type="button"
                className={productionOnly ? btnGhostCls : btnCls}
                onClick={() => setProductionOnly(true)}
                style={productionOnly ? undefined : { opacity: 0.85 }}
              >
                Production only
              </button>
            </div>
            <span className="text-xs text-muted">
              {visible.length} of {sections.length} sections shown
            </span>
          </div>
          {visible.length === 0 ? (
            <EmptyNote>No section matches this search.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table>
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Section</th>
                    <th className={thCls}>Manager</th>
                    <th className={thCls}>Bakers</th>
                    <th className={thCls}>Recipes</th>
                    <th className={thCls}>Stock value</th>
                    <th className={thCls}>Open demands</th>
                    <th className={thCls}>Production</th>
                    <th className={thCls}></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((s) => (
                    <tr key={s.id} className={trCls}>
                      <td className={tdCls}>
                        <div className="font-medium">{s.name}</div>
                        <div className="text-xs text-muted">
                          {s.code ?? "—"}
                          {s.branchName ? ` · ${s.branchName}` : ""}
                          {s.isActive ? "" : " · inactive"}
                        </div>
                      </td>
                      <td className={tdCls}>{s.managerName ?? "—"}</td>
                      <td className={tdCls}>
                        {s.karigars.length === 0
                          ? "—"
                          : s.karigars.map((k) => k.name).join(", ")}
                      </td>
                      <td className={tdCls}>{s.recipeCount}</td>
                      <td className={tdCls}>{rs(s.stockValuePaisa)}</td>
                      <td className={tdCls}>
                        {s.openDemandCount > 0 ? (
                          <a href="/bakery/demands" className="font-semibold">
                            {s.openDemandCount} open
                          </a>
                        ) : (
                          "0"
                        )}
                      </td>
                      <td className={tdCls}>
                        <Pill tone={s.isProductionSection ? "green" : "neutral"}>
                          {s.isProductionSection ? "Yes" : "No"}
                        </Pill>
                      </td>
                      <td className={tdCls}>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => void openAssign(s)}
                          >
                            Assign baker
                          </button>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => void openRecipes(s)}
                          >
                            Recipes
                          </button>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => void openStock(s)}
                          >
                            View stock
                          </button>
                          {customFields.department.length > 0 ? (
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => openFields(s)}
                            >
                              Extra fields
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => {
                              setPopupError(null);
                              setToggleTarget(s);
                            }}
                          >
                            {s.isProductionSection
                              ? "Switch off production"
                              : "Switch on production"}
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
            A section switched off production (for example General Store, packaged goods)
            takes no demands, no recipes and no stock issues. Rename a section or change
            its manager in Departments — it is the same department.
          </p>
        </Card>
      )}

      </div>

      {newOpen ? (
        <BakeryPopup
          title="New section"
          subtitle="A section is a department — it appears in Departments too, as a production section."
          onClose={() => setNewOpen(false)}
          onSubmit={() => void createSection()}
          submitLabel="Create section"
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Section name">
              <input
                className={inputCls}
                value={newForm.name}
                onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
                placeholder="Bread"
                autoFocus
              />
            </Field>
            <Field label="Code (optional)">
              <input
                className={inputCls}
                value={newForm.code}
                onChange={(e) => setNewForm({ ...newForm, code: e.target.value })}
                placeholder="BRD"
              />
            </Field>
            <Field label="Branch (optional)">
              <select
                className={selectCls}
                value={newForm.branchId}
                onChange={(e) => setNewForm({ ...newForm, branchId: e.target.value })}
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
                value={newForm.managerUserId}
                onChange={(e) => setNewForm({ ...newForm, managerUserId: e.target.value })}
              >
                <option value="">No manager assigned</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name} ({s.role})
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {assignSection ? (
        <BakeryPopup
          title={`Assign a baker to ${assignSection.name}`}
          subtitle="One baker belongs to one section — assigning them here moves them from their old section."
          onClose={() => setAssignSection(null)}
          onSubmit={() => void assignKarigar()}
          submitLabel="Assign baker"
          busy={busy}
          error={error}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Baker">
              <select
                className={selectCls}
                value={assignUserId}
                onChange={(e) => setAssignUserId(e.target.value)}
                autoFocus
              >
                <option value="">Select a baker…</option>
                {karigarUsers.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                    {k.departmentName ? ` — ${k.departmentName}` : " — no section yet"}
                  </option>
                ))}
              </select>
            </Field>
            <div>
              <h3 style={{ margin: "4px 0 8px" }}>Bakers in this section now</h3>
              {assignSection.karigars.length === 0 ? (
                <EmptyNote>No baker assigned yet.</EmptyNote>
              ) : (
                <div style={{ display: "grid", gap: 6 }}>
                  {assignSection.karigars.map((k) => (
                    <div
                      key={k.id}
                      style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}
                    >
                      <span>{k.name}</span>
                      {pendingRemove?.userId === k.id ? (
                        <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          <span style={{ fontSize: 13 }}>Remove {k.name}?</span>
                          <button
                            type="button"
                            className={btnDangerCls}
                            onClick={() => void removeKarigar(k.id, k.name)}
                          >
                            Yes, remove
                          </button>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => setPendingRemove(null)}
                          >
                            Keep
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className={btnDangerCls}
                          onClick={() => setPendingRemove({ userId: k.id, name: k.name })}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </BakeryPopup>
      ) : null}

      {stockSection && !stockAction ? (
        <BakeryPopup
          title={`${stockSection.name} — section stock`}
          subtitle="What this section holds, and what moved in or out. Issue adds from the production store; return sends unused stock back."
          onClose={() => setStockSection(null)}
          size="lg"
        >
          {!stockLoaded ? (
            <EmptyNote>Loading section stock…</EmptyNote>
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              <div>
                <h3 style={{ margin: "0 0 8px" }}>Balances</h3>
                {balances.length === 0 ? (
                  <EmptyNote>No stock issued to this section yet.</EmptyNote>
                ) : (
                  <div className={tableWrapCls}>
                    <table>
                      <thead className={theadCls}>
                        <tr>
                          <th className={thCls}>Material</th>
                          <th className={thCls}>On hand</th>
                          <th className={thCls}>Value</th>
                          <th className={thCls}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {balances.map((b) => (
                          <tr key={b.productId} className={trCls}>
                            <td className={tdCls}>{b.productName}</td>
                            <td className={tdCls}>
                              {qty(b.balanceQty)} {b.unit}
                            </td>
                            <td className={tdCls}>{rs(b.stockValuePaisa)}</td>
                            <td className={tdCls}>
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  onClick={() => startStockAction("issue", b)}
                                >
                                  Issue
                                </button>
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  onClick={() => startStockAction("return", b)}
                                >
                                  Return
                                </button>
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  onClick={() => startStockAction("adjust", b)}
                                >
                                  Adjust
                                </button>
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  onClick={() => startStockAction("wastage", b)}
                                >
                                  Wastage
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div>
                <h3 style={{ margin: "0 0 8px" }}>Recent movements</h3>
                {history.length === 0 ? (
                  <EmptyNote>No movements yet.</EmptyNote>
                ) : (
                  <div className={tableWrapCls}>
                    <table>
                      <thead className={theadCls}>
                        <tr>
                          <th className={thCls}>Material</th>
                          <th className={thCls}>Kind</th>
                          <th className={thCls}>Qty</th>
                          <th className={thCls}>By</th>
                          <th className={thCls}>Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((h) => (
                          <tr key={h.id} className={trCls}>
                            <td className={tdCls}>{h.productName}</td>
                            <td className={tdCls}>{h.kind}</td>
                            <td className={tdCls}>{qty(h.qty)}</td>
                            <td className={tdCls}>{h.createdByName ?? "—"}</td>
                            <td className={tdCls}>{h.note ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </BakeryPopup>
      ) : null}

      {stockSection && stockAction ? (
        <BakeryPopup
          title={stockActionTitle}
          subtitle={
            stockAction.kind === "adjust"
              ? "Enter the counted quantity — the difference is recorded with your reason, never as an edit."
              : stockAction.kind === "issue"
                ? "Issued from the production store, oldest batch first."
                : stockAction.kind === "return"
                  ? "Unused stock goes back to the production store."
                  : "Spoiled or expired section stock, written off with a reason."
          }
          onClose={() => setStockAction(null)}
          onSubmit={() => void submitStockAction()}
          submitLabel={
            stockAction.kind === "issue"
              ? "Issue stock"
              : stockAction.kind === "return"
                ? "Return stock"
                : stockAction.kind === "adjust"
                  ? "Save adjustment"
                  : "Write off wastage"
          }
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0 }}>
              {stockAction.productName} — on hand in this section:{" "}
              <strong>
                {qty(stockAction.balanceQty)} {stockAction.unit}
              </strong>
            </p>
            <Field
              label={
                stockAction.kind === "adjust"
                  ? `Counted quantity (${stockAction.unit})`
                  : `Quantity (${stockAction.unit})`
              }
            >
              <input
                className={inputCls}
                type="number"
                min="0"
                step="0.001"
                value={stockQty}
                onChange={(e) => setStockQty(e.target.value)}
                autoFocus
              />
            </Field>
            <Field label={stockAction.kind === "adjust" ? "Reason (required)" : "Note (optional)"}>
              <input
                className={inputCls}
                value={stockNote}
                onChange={(e) => setStockNote(e.target.value)}
                placeholder={
                  stockAction.kind === "adjust"
                    ? "Why is the count different?"
                    : "Optional note"
                }
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {fieldsSection ? (
        <BakeryPopup
          title={`Extra fields — ${fieldsSection.name}`}
          subtitle="Owner-defined fields for this section (set them up in Production Settings)."
          onClose={() => setFieldsSection(null)}
          onSubmit={() => void saveFields()}
          submitLabel="Save extra fields"
          busy={busy}
          error={popupError}
        >
          <CustomFieldsForm
            defs={customFields.department}
            values={fieldValues}
            onChange={setFieldValues}
          />
          {customFields.department.length === 0 ? (
            <EmptyNote>No extra fields defined for sections yet.</EmptyNote>
          ) : null}
        </BakeryPopup>
      ) : null}

      {recipesSection ? (
        <BakeryPopup
          title={`Recipes — ${recipesSection.name}`}
          subtitle="The recipes that live in this section. Edit them on the Recipes page."
          onClose={() => setRecipesSection(null)}
          size="lg"
        >
          {!recipesLoaded ? (
            <EmptyNote>Loading recipes…</EmptyNote>
          ) : sectionRecipes.length === 0 ? (
            <EmptyNote>No recipes in this section yet.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table>
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Recipe</th>
                    <th className={thCls}>Makes</th>
                    <th className={thCls}>One batch</th>
                  </tr>
                </thead>
                <tbody>
                  {sectionRecipes.map((r) => (
                    <tr key={r.id} className={trCls}>
                      <td className={tdCls}>{r.name}</td>
                      <td className={tdCls}>{r.finishedProductName}</td>
                      <td className={tdCls}>
                        {qty(r.yieldQty)} {r.yieldUnit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </BakeryPopup>
      ) : null}

      {toggleTarget ? (
        <BakeryPopup
          title={
            toggleTarget.isProductionSection
              ? `Switch off production for “${toggleTarget.name}”?`
              : `Switch on production for “${toggleTarget.name}”?`
          }
          subtitle={
            toggleTarget.isProductionSection
              ? "A section with production off takes no demands, no recipes and no stock issues. Its bakers, stock and history stay as they are."
              : "This section can then hold recipes, raise demands and receive stock issues."
          }
          onClose={() => setToggleTarget(null)}
          onSubmit={() => void submitToggleProduction()}
          submitLabel={
            toggleTarget.isProductionSection
              ? "Switch off production"
              : "Switch on production"
          }
          busy={busy}
          error={popupError}
        >
          <p style={{ margin: 0 }}>
            {toggleTarget.isProductionSection
              ? "You can switch it back on here at any time."
              : "Nothing else changes — the section, its bakers and its stock stay the same."}
          </p>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
