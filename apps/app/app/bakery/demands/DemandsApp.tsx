"use client";

// Bakery demands (169) — pending → approved → issued, or pending →
// rejected (reason required). A karigar raises for their own
// department only and sees only their own department's demands; the
// approver trims quantities (never above requested); issue is
// all-or-nothing from the karkhana godown, and a shortfall is
// re-demanded in one tap. Templates save a section's standing order.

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
}

interface DemandLineRow {
  id: string;
  rawMaterialProductId: string;
  rawMaterialName: string;
  unit: string;
  qtyRequested: number;
  qtyApproved: number | null;
  qtyIssued: number | null;
  urgency: "normal" | "running_low" | "finished";
}

interface DemandRow {
  id: string;
  departmentId: string;
  departmentName: string;
  requestedBy: string | null;
  requestedByName: string | null;
  status: "pending" | "approved" | "rejected" | "issued";
  note: string | null;
  rejectReason: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  issuedByName: string | null;
  issuedAt: string | null;
  parentDemandId: string | null;
  autoApproved: boolean;
  totalValuePaisa: number;
  createdAt: string;
  updatedAt: string;
  lines: DemandLineRow[];
}

interface TemplateLineRow {
  id: string;
  rawMaterialProductId: string;
  rawMaterialName: string;
  unit: string;
  qty: number;
  urgency: "normal" | "running_low" | "finished";
}

interface TemplateRow {
  id: string;
  departmentId: string;
  departmentName: string;
  name: string;
  createdByName: string | null;
  createdAt: string;
  lines: TemplateLineRow[];
}

interface RawMaterialRow {
  productId: string;
  name: string;
  baseUnit: string;
}

interface LineDraft {
  rawMaterialProductId: string;
  qtyRequested: string;
  urgency: "normal" | "running_low" | "finished";
}

const emptyLine: LineDraft = {
  rawMaterialProductId: "",
  qtyRequested: "",
  urgency: "normal",
};

const URGENCY_LABELS: Record<LineDraft["urgency"], string> = {
  normal: "Normal",
  running_low: "Running low",
  finished: "Finished",
};

function rs(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function qty(n: number): string {
  return Number(n).toLocaleString("en-PK", { maximumFractionDigits: 3 });
}

function statusTone(status: string): "green" | "amber" | "red" | "neutral" {
  if (status === "issued") return "green";
  if (status === "approved") return "amber";
  if (status === "rejected") return "red";
  return "neutral";
}

function statusLabel(status: string): string {
  if (status === "pending") return "Waiting for a decision";
  if (status === "approved") return "Approved — waiting to issue";
  if (status === "rejected") return "Rejected";
  return "Issued";
}

function lineShortfall(line: DemandLineRow): number {
  const short = (line.qtyApproved ?? 0) - (line.qtyIssued ?? 0);
  return short > 0 ? short : 0;
}

function demandHasShortfall(d: DemandRow): boolean {
  return d.status === "issued" && d.lines.some((l) => lineShortfall(l) > 0);
}

export default function DemandsApp() {
  const [demands, setDemands] = useState<DemandRow[]>([]);
  const [sections, setSections] = useState<SectionRow[]>([]);
  const [materials, setMaterials] = useState<RawMaterialRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [customFields, setCustomFields] = useState<BakeryCustomFields>(
    emptyBakeryCustomFields(),
  );
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [deptFilter, setDeptFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [mineOnly, setMineOnly] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Raise-demand popup.
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [raiseDept, setRaiseDept] = useState("");
  const [raiseNote, setRaiseNote] = useState("");
  const [raiseLines, setRaiseLines] = useState<LineDraft[]>([{ ...emptyLine }]);
  const [saveAsTemplate, setSaveAsTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [popupError, setPopupError] = useState<string | null>(null);

  // Decide popup (approve / reject).
  const [decideDemand, setDecideDemand] = useState<DemandRow | null>(null);
  const [approvedQtys, setApprovedQtys] = useState<Record<string, string>>({});
  const [rejectReason, setRejectReason] = useState("");

  // New-template popup.
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateDept, setTemplateDept] = useState("");
  const [templateFormName, setTemplateFormName] = useState("");
  const [templateLines, setTemplateLines] = useState<LineDraft[]>([{ ...emptyLine }]);

  // Demand custom-fields popup.
  const [fieldsDemand, setFieldsDemand] = useState<DemandRow | null>(null);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});

  const loadDemands = useCallback(async () => {
    const params = new URLSearchParams();
    if (deptFilter !== "all") params.set("departmentId", deptFilter);
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (mineOnly) params.set("mine", "1");
    const qs = params.toString();
    try {
      const data = await apiGet<{ demands: DemandRow[] }>(
        `/api/bakery/demands${qs ? `?${qs}` : ""}`,
      );
      setDemands(data.demands ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load demands");
    } finally {
      setLoaded(true);
    }
  }, [deptFilter, statusFilter, mineOnly]);

  const loadLookups = useCallback(async () => {
    try {
      const s = await apiGet<{ sections: SectionRow[] }>("/api/bakery/sections");
      setSections(s.sections ?? []);
    } catch {
      setSections([]);
    }
    try {
      const m = await apiGet<{ materials: RawMaterialRow[] }>(
        "/api/bakery/raw-materials",
      );
      setMaterials(m.materials ?? []);
    } catch {
      setMaterials([]);
    }
    try {
      const t = await apiGet<{ templates: TemplateRow[] }>(
        "/api/bakery/demand-templates",
      );
      setTemplates(t.templates ?? []);
    } catch {
      setTemplates([]);
    }
    try {
      const f = await apiGet<{ fields: BakeryCustomFields }>("/api/bakery/settings");
      setCustomFields(f.fields ?? emptyBakeryCustomFields());
    } catch {
      setCustomFields(emptyBakeryCustomFields());
    }
  }, []);

  useEffect(() => {
    loadDemands();
  }, [loadDemands]);

  useEffect(() => {
    loadLookups();
  }, [loadLookups]);

  // Bake plan one-tap: /bakery/demands?raise=<productId>&departmentId=<id>
  // opens the raise popup with that material already on a line.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const raise = params.get("raise");
    const dept = params.get("departmentId");
    if (!raise && !dept) return;
    setRaiseDept(dept ?? "");
    setRaiseLines([
      raise ? { rawMaterialProductId: raise, qtyRequested: "", urgency: "running_low" } : { ...emptyLine },
    ]);
    setRaiseOpen(true);
    window.history.replaceState(null, "", "/bakery/demands");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openRaise = useCallback(() => {
    setPopupError(null);
    setRaiseNote("");
    setRaiseLines([{ ...emptyLine }]);
    setSaveAsTemplate(false);
    setTemplateName("");
    if (!raiseDept && sections.length > 0) setRaiseDept(sections[0].id);
    setRaiseOpen(true);
  }, [raiseDept, sections]);

  useBakeryListShortcuts({
    onNew: openRaise,
    onDemand: openRaise,
    searchRef,
  });

  const q = search.trim().toLowerCase();
  const visible = q
    ? demands.filter((d) =>
        [d.departmentName, d.requestedByName ?? "", d.note ?? "", d.status]
          .join(" ")
          .toLowerCase()
          .includes(q) ||
        d.lines.some((l) => l.rawMaterialName.toLowerCase().includes(q)),
      )
    : demands;

  function setRaiseLine(i: number, patch: Partial<LineDraft>) {
    setRaiseLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function setTemplateLine(i: number, patch: Partial<LineDraft>) {
    setTemplateLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function validLines(lines: LineDraft[]): { rawMaterialProductId: string; qtyRequested: number; urgency: LineDraft["urgency"] }[] | string {
    const seen = new Set<string>();
    const out: { rawMaterialProductId: string; qtyRequested: number; urgency: LineDraft["urgency"] }[] = [];
    for (const l of lines) {
      if (!l.rawMaterialProductId) continue;
      const n = Number(l.qtyRequested);
      if (!Number.isFinite(n) || n <= 0) return "Every line needs a quantity greater than zero";
      if (seen.has(l.rawMaterialProductId)) return "Each raw material appears only once per demand";
      seen.add(l.rawMaterialProductId);
      out.push({ rawMaterialProductId: l.rawMaterialProductId, qtyRequested: n, urgency: l.urgency });
    }
    if (out.length === 0) return "Add at least one raw material line with a quantity";
    return out;
  }

  async function submitRaise() {
    const lines = validLines(raiseLines);
    if (typeof lines === "string") {
      setPopupError(lines);
      return;
    }
    if (!raiseDept) {
      setPopupError("Pick the section this demand is for");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      const data = await apiPost<{ demand: DemandRow }>("/api/bakery/demands", {
        departmentId: raiseDept,
        note: raiseNote.trim() || undefined,
        lines,
      });
      if (saveAsTemplate) {
        if (!templateName.trim()) {
          setPopupError("Give the template a name to save it");
          setBusy(false);
          return;
        }
        await apiPost("/api/bakery/demand-templates", {
          departmentId: raiseDept,
          name: templateName.trim(),
          lines: lines.map((l) => ({
            rawMaterialProductId: l.rawMaterialProductId,
            qty: l.qtyRequested,
            urgency: l.urgency,
          })),
        });
      }
      setRaiseOpen(false);
      setNotice(
        `Demand raised for ${data.demand.departmentName} — waiting for a decision`,
      );
      await loadDemands();
      await loadLookups();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not raise the demand");
    } finally {
      setBusy(false);
    }
  }

  function openDecide(d: DemandRow) {
    setDecideDemand(d);
    const next: Record<string, string> = {};
    for (const l of d.lines) next[l.rawMaterialProductId] = String(l.qtyRequested);
    setApprovedQtys(next);
    setRejectReason("");
    setPopupError(null);
  }

  async function submitApprove() {
    if (!decideDemand) return;
    const approvedLines: Array<{ rawMaterialProductId: string; qtyApproved: number }> = [];
    for (const l of decideDemand.lines) {
      const n = Number(approvedQtys[l.rawMaterialProductId] ?? l.qtyRequested);
      if (!Number.isFinite(n) || n < 0) {
        setPopupError("Approved quantities must be zero or more");
        return;
      }
      if (n > l.qtyRequested) {
        setPopupError(
          `You can only trim ${l.rawMaterialName} — approved ${qty(n)} is more than the ${qty(l.qtyRequested)} asked for`,
        );
        return;
      }
      approvedLines.push({ rawMaterialProductId: l.rawMaterialProductId, qtyApproved: n });
    }
    setPopupError(null);
    setBusy(true);
    try {
      const data = await apiPost<{ demand: DemandRow }>(
        `/api/bakery/demands/${decideDemand.id}/approve`,
        { approvedLines },
      );
      setDemands((ds) => ds.map((d) => (d.id === data.demand.id ? data.demand : d)));
      setDecideDemand(null);
      setNotice(`Demand for ${data.demand.departmentName} approved — ready to issue`);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not approve the demand");
    } finally {
      setBusy(false);
    }
  }

  async function submitReject() {
    if (!decideDemand) return;
    if (!rejectReason.trim()) {
      setPopupError("Give a reason for rejecting — the baker needs to know what to fix");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      const data = await apiPost<{ demand: DemandRow }>(
        `/api/bakery/demands/${decideDemand.id}/reject`,
        { rejectReason: rejectReason.trim() },
      );
      setDemands((ds) => ds.map((d) => (d.id === data.demand.id ? data.demand : d)));
      setDecideDemand(null);
      setNotice(`Demand for ${data.demand.departmentName} rejected`);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not reject the demand");
    } finally {
      setBusy(false);
    }
  }

  // Confirm popup for the one-tap actions (issue, re-demand,
  // apply template, delete template) — every action finishes in a
  // popup on this page, never a browser confirm.
  type ConfirmState =
    | { kind: "issue"; demand: DemandRow }
    | { kind: "redemand"; demand: DemandRow }
    | { kind: "applyTemplate"; template: TemplateRow }
    | { kind: "deleteTemplate"; template: TemplateRow };
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  function openConfirm(state: ConfirmState) {
    setPopupError(null);
    setConfirmState(state);
  }

  async function doIssue(d: DemandRow) {
    const data = await apiPost<{ demand: DemandRow }>(
      `/api/bakery/demands/${d.id}/issue`,
      {},
    );
    setDemands((ds) => ds.map((x) => (x.id === data.demand.id ? data.demand : x)));
    setNotice(`Demand issued to ${data.demand.departmentName}`);
  }

  async function doRedemand(d: DemandRow) {
    const data = await apiPost<{ demand: DemandRow }>(
      `/api/bakery/demands/${d.id}/redemand`,
      {},
    );
    setDemands((ds) => [data.demand, ...ds]);
    setNotice(
      `Shortfall re-demanded for ${data.demand.departmentName} — the new demand is waiting for a decision`,
    );
  }

  async function doApplyTemplate(t: TemplateRow) {
    const data = await apiPost<{ demand: DemandRow }>(
      `/api/bakery/demand-templates/${t.id}/apply`,
      {},
    );
    setDemands((ds) => [data.demand, ...ds]);
    setNotice(`Template “${t.name}” raised as a demand for ${t.departmentName}`);
  }

  async function doDeleteTemplate(t: TemplateRow) {
    await apiDelete(`/api/bakery/demand-templates/${t.id}`);
    setTemplates((ts) => ts.filter((x) => x.id !== t.id));
    setNotice(`Template “${t.name}” deleted`);
  }

  async function submitConfirm() {
    if (!confirmState) return;
    setPopupError(null);
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (confirmState.kind === "issue") await doIssue(confirmState.demand);
      else if (confirmState.kind === "redemand") await doRedemand(confirmState.demand);
      else if (confirmState.kind === "applyTemplate")
        await doApplyTemplate(confirmState.template);
      else await doDeleteTemplate(confirmState.template);
      setConfirmState(null);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not finish this action");
    } finally {
      setBusy(false);
    }
  }

  async function submitTemplate() {
    const lines = validLines(templateLines);
    if (typeof lines === "string") {
      setPopupError(lines);
      return;
    }
    if (!templateDept) {
      setPopupError("Pick the section this template is for");
      return;
    }
    if (!templateFormName.trim()) {
      setPopupError("Give the template a name first");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/demand-templates", {
        departmentId: templateDept,
        name: templateFormName.trim(),
        lines: lines.map((l) => ({
          rawMaterialProductId: l.rawMaterialProductId,
          qty: l.qtyRequested,
          urgency: l.urgency,
        })),
      });
      setTemplateOpen(false);
      setTemplateFormName("");
      setTemplateLines([{ ...emptyLine }]);
      setNotice(`Template “${templateFormName.trim()}” saved`);
      await loadLookups();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the template");
    } finally {
      setBusy(false);
    }
  }

  function openFields(d: DemandRow) {
    setFieldsDemand(d);
    setFieldValues({});
    apiGet<{ values: Record<string, string> }>(
      `/api/bakery/custom-values?recordType=demand&recordId=${d.id}`,
    )
      .then((x) => setFieldValues(x.values ?? {}))
      .catch(() => setFieldValues({}));
  }

  async function saveFields() {
    if (!fieldsDemand) return;
    setPopupError(null);
    setBusy(true);
    try {
      await api(`/api/bakery/custom-values`, {
        method: "PUT",
        body: JSON.stringify({
          recordType: "demand",
          recordId: fieldsDemand.id,
          values: fieldValues,
        }),
      });
      setNotice("Extra fields for this demand saved");
      setFieldsDemand(null);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the extra fields");
    } finally {
      setBusy(false);
    }
  }

  const lineEditor = (
    lines: LineDraft[],
    setLine: (i: number, patch: Partial<LineDraft>) => void,
    removeLine: (i: number) => void,
    addLine: () => void,
  ) => (
    <div>
      {lines.map((line, i) => (
        <div
          key={i}
          style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto", gap: 8, marginBottom: 8 }}
        >
          <select
            className={selectCls}
            value={line.rawMaterialProductId}
            onChange={(e) => setLine(i, { rawMaterialProductId: e.target.value })}
          >
            <option value="">Select raw material…</option>
            {materials.map((m) => (
              <option key={m.productId} value={m.productId}>
                {m.name} ({m.baseUnit})
              </option>
            ))}
          </select>
          <input
            className={inputCls}
            type="number"
            min="0.001"
            step="0.001"
            placeholder="Qty"
            value={line.qtyRequested}
            onChange={(e) => setLine(i, { qtyRequested: e.target.value })}
          />
          <select
            className={selectCls}
            value={line.urgency}
            onChange={(e) =>
              setLine(i, { urgency: e.target.value as LineDraft["urgency"] })
            }
          >
            <option value="normal">Normal</option>
            <option value="running_low">Running low</option>
            <option value="finished">Finished</option>
          </select>
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => removeLine(i)}
            disabled={lines.length === 1}
          >
            Remove
          </button>
        </div>
      ))}
      <button type="button" className={btnGhostCls} onClick={addLine}>
        + Add a line
      </button>
    </div>
  );

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Demands"
        subtitle="Simple steps: 1 Raise a demand, 2 Approve it, 3 Issue the raw material to the section."
        back="sidebar"
        actions={
          <button type="button" className={btnCls} onClick={openRaise}>
            + Raise demand
          </button>
        }
      />
      {loaded ? (
        <div className="flex flex-wrap items-center gap-2 py-2">
          <Pill tone="neutral">
            {demands.filter((d) => d.status === "pending").length} waiting for a decision
          </Pill>
          <Pill tone="amber">
            {demands.filter((d) => d.status === "approved").length} approved — ready to issue
          </Pill>
          <Pill tone="green">
            {demands.filter((d) => d.status === "issued").length} issued
          </Pill>
          <span className="text-sm text-muted">
            Counts are for the list below — use the filters inside the list to narrow it.
          </span>
        </div>
      ) : null}
      <div className="retail-scroll">
      <ListShortcutHint
        items={[
          { key: "Alt+N", label: "Raise demand" },
          { key: "Alt+D", label: "Raise demand" },
        ]}
      />
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      {!loaded ? (
        <EmptyNote>Loading demands…</EmptyNote>
      ) : (
        <>
          <Card title="All demands">
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <input
                ref={searchRef}
                className={inputCls}
                type="search"
                placeholder="Search by section, baker or material…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search demands"
              />
              <label className="text-sm text-muted">
                Section
                <select
                  className={selectCls}
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                >
                  <option value="all">All sections</option>
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm text-muted">
                Status
                <select
                  className={selectCls}
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">All statuses</option>
                  <option value="pending">Waiting for a decision</option>
                  <option value="approved">Approved</option>
                  <option value="issued">Issued</option>
                  <option value="rejected">Rejected</option>
                </select>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input
                  type="checkbox"
                  checked={mineOnly}
                  onChange={(e) => setMineOnly(e.target.checked)}
                />
                Mine only
              </label>
            </div>
            {demands.length === 0 ? (
              <EmptyNote>
                No demands yet — raise the first one from a section, or from My Section.
              </EmptyNote>
            ) : visible.length === 0 ? (
              <EmptyNote>No demand matches this search or filter.</EmptyNote>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                {visible.map((d) => (
                  <div key={d.id} className="rounded-lg border p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">
                          {d.departmentName} · {rs(d.totalValuePaisa)}
                          {d.parentDemandId ? " · re-demand of a shortfall" : ""}
                          {d.autoApproved ? " · auto-approved" : ""}
                        </p>
                        <p className="text-sm text-muted">
                          {d.requestedByName ? `Raised by ${d.requestedByName}` : "Raised"}
                          {` · ${new Date(d.createdAt).toLocaleString("en-PK")}`}
                          {d.decidedByName ? ` · decided by ${d.decidedByName}` : ""}
                          {d.issuedByName ? ` · issued by ${d.issuedByName}` : ""}
                        </p>
                        {d.note ? <p className="text-sm">{d.note}</p> : null}
                        {d.rejectReason ? (
                          <p className="text-sm" style={{ color: "var(--danger, red)" }}>
                            Rejected: {d.rejectReason}
                          </p>
                        ) : null}
                      </div>
                      <Pill tone={statusTone(d.status)}>{statusLabel(d.status)}</Pill>
                      {d.status === "pending" ? (
                        <button
                          type="button"
                          className={btnCls}
                          disabled={busy}
                          onClick={() => openDecide(d)}
                        >
                          Decide
                        </button>
                      ) : null}
                      {d.status === "approved" ? (
                        <button
                          type="button"
                          className={btnCls}
                          disabled={busy}
                          onClick={() => openConfirm({ kind: "issue", demand: d })}
                        >
                          Issue
                        </button>
                      ) : null}
                      {demandHasShortfall(d) ? (
                        <button
                          type="button"
                          className={btnGhostCls}
                          disabled={busy}
                          onClick={() => openConfirm({ kind: "redemand", demand: d })}
                        >
                          Re-demand shortfall
                        </button>
                      ) : null}
                      {customFields.demand.length > 0 ? (
                        <button
                          type="button"
                          className={btnGhostCls}
                          onClick={() => openFields(d)}
                        >
                          Extra fields
                        </button>
                      ) : null}
                    </div>
                    <div className={tableWrapCls} style={{ marginTop: 12 }}>
                      <table>
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Raw material</th>
                            <th className={thCls}>Urgency</th>
                            <th className={thCls}>Asked</th>
                            <th className={thCls}>Approved</th>
                            <th className={thCls}>Issued</th>
                            <th className={thCls}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {d.lines.map((l) => (
                            <tr key={l.id} className={trCls}>
                              <td className={tdCls}>{l.rawMaterialName}</td>
                              <td className={tdCls}>{URGENCY_LABELS[l.urgency]}</td>
                              <td className={tdCls}>
                                {qty(l.qtyRequested)} {l.unit}
                              </td>
                              <td className={tdCls}>
                                {l.qtyApproved === null ? "—" : `${qty(l.qtyApproved)} ${l.unit}`}
                              </td>
                              <td className={tdCls}>
                                {l.qtyIssued === null ? "—" : `${qty(l.qtyIssued)} ${l.unit}`}
                              </td>
                              <td className={tdCls}>
                                {lineShortfall(l) > 0 ? (
                                  <span style={{ color: "var(--danger, red)" }}>
                                    Short by {qty(lineShortfall(l))} {l.unit}
                                  </span>
                                ) : (
                                  ""
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="Demand templates"
            action={
              <button
                type="button"
                className={btnGhostCls}
                onClick={() => {
                  setPopupError(null);
                  setTemplateDept(sections.length > 0 ? sections[0].id : "");
                  setTemplateFormName("");
                  setTemplateLines([{ ...emptyLine }]);
                  setTemplateOpen(true);
                }}
              >
                + New template
              </button>
            }
          >
            {templates.length === 0 ? (
              <EmptyNote>
                No templates yet — save a section&apos;s standing order once, raise it in one tap
                after that.
              </EmptyNote>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                {templates.map((t) => (
                  <div key={t.id} className="rounded-lg border p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">
                          {t.name} · {t.departmentName}
                        </p>
                        <p className="text-sm text-muted">
                          {t.lines
                            .map((l) => `${l.rawMaterialName} ${qty(l.qty)} ${l.unit}`)
                            .join(" · ")}
                          {t.createdByName ? ` · saved by ${t.createdByName}` : ""}
                        </p>
                      </div>
                      <button
                        type="button"
                        className={btnCls}
                        disabled={busy}
                        onClick={() => openConfirm({ kind: "applyTemplate", template: t })}
                      >
                        Apply — raise demand
                      </button>
                      <button
                        type="button"
                        className={btnDangerCls}
                        disabled={busy}
                        onClick={() => openConfirm({ kind: "deleteTemplate", template: t })}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      </div>

      {raiseOpen ? (
        <BakeryPopup
          title="Raise a demand"
          subtitle="Ask Production for raw material for one section. The owner or supervisor decides, then issues it from the store room."
          onClose={() => setRaiseOpen(false)}
          onSubmit={() => void submitRaise()}
          submitLabel="Raise demand"
          busy={busy}
          error={popupError}
          size="lg"
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Section">
              <select
                className={selectCls}
                value={raiseDept}
                onChange={(e) => setRaiseDept(e.target.value)}
                autoFocus
              >
                <option value="">Select a section…</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            {lineEditor(
              raiseLines,
              setRaiseLine,
              (i) => setRaiseLines((ls) => ls.filter((_, j) => j !== i)),
              () => setRaiseLines((ls) => [...ls, { ...emptyLine }]),
            )}
            <Field label="Note (optional)">
              <input
                className={inputCls}
                value={raiseNote}
                onChange={(e) => setRaiseNote(e.target.value)}
                placeholder="Anything the person deciding should know"
              />
            </Field>
            <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={saveAsTemplate}
                onChange={(e) => setSaveAsTemplate(e.target.checked)}
              />
              Save these lines as a template for next time
            </label>
            {saveAsTemplate ? (
              <Field label="Template name">
                <input
                  className={inputCls}
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="Weekly Bread order"
                />
              </Field>
            ) : null}
          </div>
        </BakeryPopup>
      ) : null}

      {decideDemand ? (
        <BakeryPopup
          title={`Decide the ${decideDemand.departmentName} demand`}
          subtitle="Approve each line as asked, or trim it down — never above what was asked. Rejecting needs a reason, so the baker knows what to fix."
          onClose={() => setDecideDemand(null)}
          error={popupError}
          size="lg"
        >
          <div style={{ display: "grid", gap: 12 }}>
            {decideDemand.lines.map((l) => (
              <div
                key={l.id}
                style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 8, alignItems: "end" }}
              >
                <div>
                  <p style={{ margin: 0, fontWeight: 600 }}>{l.rawMaterialName}</p>
                  <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>
                    Asked {qty(l.qtyRequested)} {l.unit} · {URGENCY_LABELS[l.urgency]}
                  </p>
                </div>
                <Field label={`Approve (${l.unit})`}>
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    step="0.001"
                    value={approvedQtys[l.rawMaterialProductId] ?? String(l.qtyRequested)}
                    onChange={(e) =>
                      setApprovedQtys((a) => ({
                        ...a,
                        [l.rawMaterialProductId]: e.target.value,
                      }))
                    }
                  />
                </Field>
              </div>
            ))}
            <Field label="Reject reason (only if rejecting)">
              <input
                className={inputCls}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Why is this demand rejected?"
              />
            </Field>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className={btnCls}
                disabled={busy}
                onClick={() => void submitApprove()}
              >
                {busy ? "Saving…" : "Approve"}
              </button>
              <button
                type="button"
                className={btnDangerCls}
                disabled={busy}
                onClick={() => void submitReject()}
              >
                Reject
              </button>
            </div>
          </div>
        </BakeryPopup>
      ) : null}

      {templateOpen ? (
        <BakeryPopup
          title="New demand template"
          subtitle="A section's standing order — saved once, raised in one tap from the templates list."
          onClose={() => setTemplateOpen(false)}
          onSubmit={() => void submitTemplate()}
          submitLabel="Save template"
          busy={busy}
          error={popupError}
          size="lg"
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Template name">
              <input
                className={inputCls}
                value={templateFormName}
                onChange={(e) => setTemplateFormName(e.target.value)}
                placeholder="Weekly Bread order"
                autoFocus
              />
            </Field>
            <Field label="Section">
              <select
                className={selectCls}
                value={templateDept}
                onChange={(e) => setTemplateDept(e.target.value)}
              >
                <option value="">Select a section…</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            {lineEditor(
              templateLines,
              setTemplateLine,
              (i) => setTemplateLines((ls) => ls.filter((_, j) => j !== i)),
              () => setTemplateLines((ls) => [...ls, { ...emptyLine }]),
            )}
          </div>
        </BakeryPopup>
      ) : null}

      {fieldsDemand ? (
        <BakeryPopup
          title="Extra fields — this demand"
          subtitle="Owner-defined fields for demands (set them up in Production Settings)."
          onClose={() => setFieldsDemand(null)}
          onSubmit={() => void saveFields()}
          submitLabel="Save extra fields"
          busy={busy}
          error={popupError}
        >
          <CustomFieldsForm
            defs={customFields.demand}
            values={fieldValues}
            onChange={setFieldValues}
          />
          {customFields.demand.length === 0 ? (
            <EmptyNote>No extra fields defined for demands yet.</EmptyNote>
          ) : null}
        </BakeryPopup>
      ) : null}

      {confirmState ? (
        <BakeryPopup
          title={
            confirmState.kind === "issue"
              ? `Issue this demand to ${confirmState.demand.departmentName}?`
              : confirmState.kind === "redemand"
                ? `Re-demand the shortfall for ${confirmState.demand.departmentName}?`
                : confirmState.kind === "applyTemplate"
                  ? `Raise template “${confirmState.template.name}” as a demand?`
                  : `Delete template “${confirmState.template.name}”?`
          }
          subtitle={
            confirmState.kind === "issue"
              ? "Everything approved on this demand is issued at once — the production store stock falls by the same amounts, and the issue either happens in full or not at all."
              : confirmState.kind === "redemand"
                ? "A new demand is raised for only the quantities that were approved but not issued. It waits for a decision like any other demand."
                : confirmState.kind === "applyTemplate"
                  ? `The template's lines become a new demand for ${confirmState.template.departmentName}, waiting for a decision.`
                  : "The template is removed. Demands already raised from it stay as they are."
          }
          onClose={() => setConfirmState(null)}
          onSubmit={() => void submitConfirm()}
          submitLabel={
            confirmState.kind === "issue"
              ? "Issue now"
              : confirmState.kind === "redemand"
                ? "Re-demand shortfall"
                : confirmState.kind === "applyTemplate"
                  ? "Raise demand"
                  : "Delete template"
          }
          busy={busy}
          error={popupError}
        >
          {confirmState.kind === "issue" || confirmState.kind === "redemand" ? (
            <div style={{ display: "grid", gap: 4 }}>
              {confirmState.demand.lines.map((l) => (
                <p key={l.id} style={{ margin: 0, fontSize: 14 }}>
                  {l.rawMaterialName} —{" "}
                  {confirmState.kind === "issue"
                    ? `approved ${qty(l.qtyApproved ?? 0)} ${l.unit}`
                    : `short by ${qty(lineShortfall(l))} ${l.unit}`}
                </p>
              ))}
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: 14 }}>
              {confirmState.template.lines
                .map((l) => `${l.rawMaterialName} ${qty(l.qty)} ${l.unit}`)
                .join(" · ")}
            </p>
          )}
        </BakeryPopup>
      ) : null}
    </div>
  );
}
