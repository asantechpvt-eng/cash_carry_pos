"use client";

// My Section (169) — the karigar's own department: three plain boxes
// (My stock / Running low / Open demands), the in-progress orders
// for the section, the section's stock list, and Raise demand with
// the section fixed. A user with no assigned department sees a
// plain message instead of an empty screen. Money values are never
// shown here — quantities only.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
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
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface BalanceRow {
  productId: string;
  productName: string;
  unit: string;
  balanceQty: number;
  stockValuePaisa: number;
}

interface RunningLowRow {
  productId: string;
  productName: string;
  unit: string;
  balanceQty: number;
  lowStockAlert: number;
}

interface OpenDemandRow {
  id: string;
  departmentName: string;
  status: string;
  requestedByName: string | null;
  createdAt: string;
  lines: Array<{
    id: string;
    rawMaterialName: string;
    unit: string;
    qtyRequested: number;
    qtyApproved: number | null;
    qtyIssued: number | null;
    urgency: string;
  }>;
}

interface InProgressOrderRow {
  id: string;
  recipeName: string;
  status: string;
  plannedQty: number;
  startedByName: string | null;
}

interface MySection {
  departmentId: string;
  departmentName: string;
  balances: BalanceRow[];
  runningLow: RunningLowRow[];
  openDemands: OpenDemandRow[];
  inProgressOrders: InProgressOrderRow[];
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

function qty(n: number): string {
  return Number(n).toLocaleString("en-PK", { maximumFractionDigits: 3 });
}

export default function MySectionApp() {
  const [section, setSection] = useState<MySection | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [materials, setMaterials] = useState<RawMaterialRow[]>([]);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Open-demands popup — the section's open demands, shown on this
  // page from the my-section data already loaded (no navigation).
  const [demandsOpen, setDemandsOpen] = useState(false);

  // Raise-demand popup (own department fixed).
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [raiseNote, setRaiseNote] = useState("");
  const [raiseLines, setRaiseLines] = useState<LineDraft[]>([{ ...emptyLine }]);
  const [popupError, setPopupError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ section: MySection }>("/api/bakery/my-section");
      setSection(data.section ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load your section");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    apiGet<{ materials: RawMaterialRow[] }>("/api/bakery/raw-materials")
      .then((m) => setMaterials(m.materials ?? []))
      .catch(() => setMaterials([]));
  }, []);

  const openRaise = useCallback(() => {
    setPopupError(null);
    setRaiseNote("");
    setRaiseLines([{ ...emptyLine }]);
    setRaiseOpen(true);
  }, []);

  useBakeryListShortcuts({
    onDemand: openRaise,
    onNew: openRaise,
    searchRef,
  });

  const q = search.trim().toLowerCase();
  const visibleBalances = q
    ? (section?.balances ?? []).filter((b) => b.productName.toLowerCase().includes(q))
    : (section?.balances ?? []);

  function setRaiseLine(i: number, patch: Partial<LineDraft>) {
    setRaiseLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  async function submitRaise() {
    if (!section) return;
    const seen = new Set<string>();
    const lines: Array<{ rawMaterialProductId: string; qtyRequested: number; urgency: LineDraft["urgency"] }> = [];
    for (const l of raiseLines) {
      if (!l.rawMaterialProductId) continue;
      const n = Number(l.qtyRequested);
      if (!Number.isFinite(n) || n <= 0) {
        setPopupError("Every line needs a quantity greater than zero");
        return;
      }
      if (seen.has(l.rawMaterialProductId)) {
        setPopupError("Each raw material appears only once per demand");
        return;
      }
      seen.add(l.rawMaterialProductId);
      lines.push({ rawMaterialProductId: l.rawMaterialProductId, qtyRequested: n, urgency: l.urgency });
    }
    if (lines.length === 0) {
      setPopupError("Add at least one raw material line with a quantity");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/demands", {
        departmentId: section.departmentId,
        note: raiseNote.trim() || undefined,
        lines,
      });
      setRaiseOpen(false);
      setNotice(`Demand raised for ${section.departmentName} — waiting for a decision`);
      await load();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not raise the demand");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="My Section"
        subtitle="Your section: your stock, what is running low, your open demands, and what is being made right now. Need raw material? Raise a demand."
        back="sidebar"
        actions={
          section ? (
            <button type="button" className={btnCls} onClick={openRaise}>
              + Raise demand
            </button>
          ) : null
        }
      />
      {section ? (
        <div className="grid grid-cols-1 gap-4 py-2 sm:grid-cols-3">
          <Card title="My stock">
            <p className="text-3xl font-bold">{section.balances.length}</p>
            <p className="mt-1 text-sm text-muted">
              raw materials in {section.departmentName}
            </p>
          </Card>
          <Card title="Running low">
            <p className="text-3xl font-bold">{section.runningLow.length}</p>
            <p className="mt-1 text-sm text-muted">
              {section.runningLow.length === 0
                ? "nothing is low right now"
                : section.runningLow.map((r) => r.productName).join(", ")}
            </p>
          </Card>
          <Card title="Open demands">
            <p className="text-3xl font-bold">{section.openDemands.length}</p>
            <p className="mt-1 text-sm text-muted">
              waiting for a decision or to be issued
            </p>
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setDemandsOpen(true)}
            >
              View open demands
            </button>
          </Card>
        </div>
      ) : null}
      <div className="retail-scroll">
      <ListShortcutHint
        items={[
          { key: "Alt+D", label: "Raise demand" },
          { key: "Alt+N", label: "Raise demand" },
        ]}
      />
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      {!loaded ? (
        <EmptyNote>Loading your section…</EmptyNote>
      ) : !section ? (
        <Card title="No section assigned">
          <p>
            You are not assigned to a department yet — ask the owner to assign you to one
            first. Until then you cannot raise a demand or see section stock.
          </p>
          <a href="/bakery/production" className={btnGhostCls}>
            Go to Production
          </a>
        </Card>
      ) : (
        <>
          <Card title={`In progress — ${section.departmentName}`}>
            {section.inProgressOrders.length === 0 ? (
              <EmptyNote>Nothing is being made in your section right now.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table>
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Recipe</th>
                      <th className={thCls}>Planned</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Started by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {section.inProgressOrders.map((o) => (
                      <tr key={o.id} className={trCls}>
                        <td className={tdCls}>{o.recipeName}</td>
                        <td className={tdCls}>{qty(o.plannedQty)}</td>
                        <td className={tdCls}>
                          <Pill tone="amber">{o.status}</Pill>
                        </td>
                        <td className={tdCls}>{o.startedByName ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="My stock — what my section holds">
            <div className="mb-4">
              <input
                ref={searchRef}
                className={inputCls}
                type="search"
                placeholder="Search my stock…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search my stock"
              />
            </div>
            {section.balances.length === 0 ? (
              <EmptyNote>
                No stock issued to your section yet — raise a demand and the production will
                issue it.
              </EmptyNote>
            ) : visibleBalances.length === 0 ? (
              <EmptyNote>No material matches this search.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table>
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Material</th>
                      <th className={thCls}>On hand</th>
                      <th className={thCls}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleBalances.map((b) => {
                      const low = section.runningLow.find(
                        (r) => r.productId === b.productId,
                      );
                      return (
                        <tr key={b.productId} className={trCls}>
                          <td className={tdCls}>{b.productName}</td>
                          <td className={tdCls}>
                            {qty(b.balanceQty)} {b.unit}
                          </td>
                          <td className={tdCls}>
                            {low ? (
                              <Pill tone="amber">
                                Running low — warn at {qty(low.lowStockAlert)} {low.unit}
                              </Pill>
                            ) : (
                              <Pill tone="green">OK</Pill>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="My open demands">
            {section.openDemands.length === 0 ? (
              <EmptyNote>No open demands — raise one when your section needs raw material.</EmptyNote>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                {section.openDemands.map((d) => (
                  <div key={d.id} className="rounded-lg border p-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">{d.departmentName}</p>
                        <p className="text-sm text-muted">
                          {d.status === "pending"
                            ? "Waiting for a decision"
                            : "Approved — waiting to issue"}
                          {` · ${new Date(d.createdAt).toLocaleString("en-PK")}`}
                        </p>
                      </div>
                      <Pill tone={d.status === "approved" ? "amber" : "neutral"}>
                        {d.status}
                      </Pill>
                    </div>
                    <div style={{ marginTop: 8 }}>
                      {d.lines.map((l) => (
                        <p key={l.id} style={{ margin: "2px 0", fontSize: 14 }}>
                          {l.rawMaterialName} — asked {qty(l.qtyRequested)} {l.unit}
                          {l.qtyApproved !== null
                            ? ` · approved ${qty(l.qtyApproved)} ${l.unit}`
                            : ""}
                        </p>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      </div>

      {raiseOpen && section ? (
        <BakeryPopup
          title={`Raise a demand — ${section.departmentName}`}
          subtitle="Ask Production for raw material for your section. The owner or supervisor decides, then issues it from the store room."
          onClose={() => setRaiseOpen(false)}
          onSubmit={() => void submitRaise()}
          submitLabel="Raise demand"
          busy={busy}
          error={popupError}
          size="lg"
        >
          <div style={{ display: "grid", gap: 12 }}>
            {raiseLines.map((line, i) => (
              <div
                key={i}
                style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto", gap: 8 }}
              >
                <select
                  className={selectCls}
                  value={line.rawMaterialProductId}
                  onChange={(e) =>
                    setRaiseLine(i, { rawMaterialProductId: e.target.value })
                  }
                  autoFocus={i === 0}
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
                  onChange={(e) => setRaiseLine(i, { qtyRequested: e.target.value })}
                />
                <select
                  className={selectCls}
                  value={line.urgency}
                  onChange={(e) =>
                    setRaiseLine(i, { urgency: e.target.value as LineDraft["urgency"] })
                  }
                >
                  <option value="normal">Normal</option>
                  <option value="running_low">Running low</option>
                  <option value="finished">Finished</option>
                </select>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() =>
                    setRaiseLines((ls) => ls.filter((_, j) => j !== i))
                  }
                  disabled={raiseLines.length === 1}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setRaiseLines((ls) => [...ls, { ...emptyLine }])}
            >
              + Add a line
            </button>
            <Field label="Note (optional)">
              <input
                className={inputCls}
                value={raiseNote}
                onChange={(e) => setRaiseNote(e.target.value)}
                placeholder="Anything the person deciding should know"
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {demandsOpen && section ? (
        <BakeryPopup
          title={`Open demands — ${section.departmentName}`}
          subtitle="Your section's demands that are waiting for a decision or to be issued. Decisions are made on the Demands page."
          onClose={() => setDemandsOpen(false)}
          size="lg"
        >
          {section.openDemands.length === 0 ? (
            <EmptyNote>No open demands — raise one when your section needs raw material.</EmptyNote>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {section.openDemands.map((d) => (
                <div key={d.id} className="rounded-lg border p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{d.departmentName}</p>
                      <p className="text-sm text-muted">
                        {d.status === "pending"
                          ? "Waiting for a decision"
                          : "Approved — waiting to issue"}
                        {` · ${new Date(d.createdAt).toLocaleString("en-PK")}`}
                      </p>
                    </div>
                    <Pill tone={d.status === "approved" ? "amber" : "neutral"}>
                      {d.status}
                    </Pill>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    {d.lines.map((l) => (
                      <p key={l.id} style={{ margin: "2px 0", fontSize: 14 }}>
                        {l.rawMaterialName} — asked {qty(l.qtyRequested)} {l.unit}
                        {l.qtyApproved !== null
                          ? ` · approved ${qty(l.qtyApproved)} ${l.unit}`
                          : ""}
                      </p>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </BakeryPopup>
      ) : null}
    </div>
  );
}
