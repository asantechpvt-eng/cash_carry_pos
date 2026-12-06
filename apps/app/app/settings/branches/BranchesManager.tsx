"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  apiDelete, apiGet, apiPost, apiPut,
  type BranchRow, type FloorRow, type TableRow,
} from "@/lib/client";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls } from "../../components/ui";

// Opening hours are stored as {mon: ["09:00", "23:00"], ...} — one
// [open, close] pair per open day; a day with no entry has no set hours.
// The form edits that shape through per-day pickers, never raw JSON.
const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type DayKey = (typeof DAY_KEYS)[number];
const DAY_LABELS: Record<DayKey, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday",
  fri: "Friday", sat: "Saturday", sun: "Sunday",
};
interface DayHours { closed: boolean; open: string; close: string }
const blankDay = (): DayHours => ({ closed: true, open: "09:00", close: "23:00" });

function parseHours(raw: Record<string, unknown> | null | undefined) {
  const days = {} as Record<DayKey, DayHours>;
  for (const k of DAY_KEYS) days[k] = blankDay();
  const extra: Record<string, unknown> = {};
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  for (const [k, v] of Object.entries(src)) {
    if (
      (DAY_KEYS as readonly string[]).includes(k) &&
      Array.isArray(v) && v.length === 2 &&
      typeof v[0] === "string" && typeof v[1] === "string" &&
      /^\d{2}:\d{2}(:\d{2})?$/.test(v[0]) && /^\d{2}:\d{2}(:\d{2})?$/.test(v[1])
    ) {
      days[k as DayKey] = { closed: false, open: v[0].slice(0, 5), close: v[1].slice(0, 5) };
    } else {
      // Anything we don't recognise (an unusual day entry, an extra key)
      // is kept verbatim and written back unchanged on save — loading a
      // branch and pressing Save can never lose stored data.
      extra[k] = v;
    }
  }
  return { days, extra };
}

function buildHours(days: Record<DayKey, DayHours>, extra: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...extra };
  for (const k of DAY_KEYS) {
    if (!days[k].closed) out[k] = [days[k].open, days[k].close];
  }
  return out;
}

export default function BranchesManager({
  showFloorsTables = true,
}: {
  /** Floors & tables are dining concepts — hidden (and never
   *  fetched: their APIs refuse a retail session) for retail-family
   *  tenants, who manage branch details and hours only. */
  showFloorsTables?: boolean;
}) {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [floors, setFloors] = useState<FloorRow[]>([]);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  // branch edit
  const [branchName, setBranchName] = useState("");
  const [branchPhone, setBranchPhone] = useState("");
  const [branchAddress, setBranchAddress] = useState("");
  const [hours, setHours] = useState<Record<DayKey, DayHours>>(() => {
    const d = {} as Record<DayKey, DayHours>;
    for (const k of DAY_KEYS) d[k] = blankDay();
    return d;
  });
  const [hoursExtra, setHoursExtra] = useState<Record<string, unknown>>({});
  const [savedMsg, setSavedMsg] = useState("");

  // floor form
  const [floorName, setFloorName] = useState("");
  const [editingFloor, setEditingFloor] = useState<FloorRow | null>(null);

  // table form
  const [tableName, setTableName] = useState("");
  const [tableSeats, setTableSeats] = useState("4");
  const [tableFloorId, setTableFloorId] = useState("");
  const [editingTable, setEditingTable] = useState<TableRow | null>(null);

  const branch = branches.find((b) => b.id === branchId) ?? null;

  const loadBranches = useCallback(async () => {
    try {
      const data = await apiGet<{ branches: BranchRow[] }>("/api/branches");
      setBranches(data.branches);
      setBranchId((prev) => prev || (data.branches[0]?.id ?? ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load branches");
    }
  }, []);
  useEffect(() => { void loadBranches(); }, [loadBranches]);

  const loadBranchData = useCallback(async () => {
    if (!branchId || !showFloorsTables) return;
    try {
      const [f, t] = await Promise.all([
        apiGet<{ floors: FloorRow[] }>(`/api/branches/${branchId}/floors`),
        apiGet<{ tables: TableRow[] }>(`/api/branches/${branchId}/tables`),
      ]);
      setFloors(f.floors);
      setTables(t.tables);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load floors/tables");
    }
  }, [branchId, showFloorsTables]);
  useEffect(() => { void loadBranchData(); }, [loadBranchData]);

  useEffect(() => {
    if (branch) {
      setBranchName(branch.name);
      setBranchPhone(branch.phone ?? "");
      setBranchAddress(branch.address ?? "");
      const parsed = parseHours(branch.opening_hours ?? {});
      setHours(parsed.days);
      setHoursExtra(parsed.extra);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, branches]);

  async function onSaveBranch(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedMsg("");
    for (const k of DAY_KEYS) {
      const d = hours[k];
      if (!d.closed && (!d.open || !d.close)) {
        setError(`${DAY_LABELS[k]} is marked open but a time is missing — set both times, or mark the day closed.`);
        return;
      }
    }
    try {
      await apiPut(`/api/branches/${branchId}`, {
        name: branchName,
        phone: branchPhone || null,
        address: branchAddress || null,
        openingHours: buildHours(hours, hoursExtra),
      });
      setSavedMsg("Branch saved.");
      await loadBranches();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  async function onSubmitFloor(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (editingFloor) {
        await apiPut(`/api/branches/${branchId}/floors/${editingFloor.id}`, { name: floorName });
      } else {
        await apiPost(`/api/branches/${branchId}/floors`, { name: floorName });
      }
      setFloorName("");
      setEditingFloor(null);
      await loadBranchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  async function onDeleteFloor(f: FloorRow) {
    if (!confirm(`Delete floor "${f.name}"? Tables on it keep working (floor cleared).`)) return;
    setError(null);
    try {
      await apiDelete(`/api/branches/${branchId}/floors/${f.id}`);
      await loadBranchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function onSubmitTable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        name: tableName,
        seats: parseInt(tableSeats || "4", 10),
        floorId: tableFloorId || null,
      };
      if (editingTable) {
        await apiPut(`/api/branches/${branchId}/tables/${editingTable.id}`, payload);
      } else {
        await apiPost(`/api/branches/${branchId}/tables`, payload);
      }
      setTableName("");
      setEditingTable(null);
      await loadBranchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  async function onDeleteTable(t: TableRow) {
    if (!confirm(`Delete table "${t.name}"?`)) return;
    setError(null);
    try {
      await apiDelete(`/api/branches/${branchId}/tables/${t.id}`);
      await loadBranchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  const floorName2 = (id: string | null) => floors.find((f) => f.id === id)?.name ?? "—";

  if (branches.length === 0) {
    return (
      <Card title="Branches">
        <EmptyNote>No branches yet — branches are created with the tenant.</EmptyNote>
        <div className="mt-3"><ErrorBox error={error} /></div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card title="Branch">
        <Field label="Select branch">
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className={inputCls}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </Field>
        {branch && (
          <form onSubmit={onSaveBranch} className="mt-4 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <input required value={branchName} onChange={(e) => setBranchName(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Phone">
                <input value={branchPhone} onChange={(e) => setBranchPhone(e.target.value)} className={inputCls} />
              </Field>
            </div>
            <Field label="Address">
              <input value={branchAddress} onChange={(e) => setBranchAddress(e.target.value)} className={inputCls} />
            </Field>
            <div>
              <p className="text-sm font-medium text-ink2">Opening hours</p>
              <div className="mt-2 space-y-2">
                {DAY_KEYS.map((k) => {
                  const d = hours[k];
                  return (
                    <div key={k} className="flex flex-wrap items-center gap-2 sm:gap-3">
                      <span className="w-24 text-sm">{DAY_LABELS[k]}</span>
                      <label className="flex items-center gap-1.5 text-sm font-normal text-muted">
                        <input
                          type="checkbox"
                          checked={d.closed}
                          onChange={(e) => setHours({ ...hours, [k]: { ...d, closed: e.target.checked } })}
                        />
                        Closed
                      </label>
                      <div className="w-40 shrink-0">
                        <input
                          type="time"
                          value={d.open}
                          disabled={d.closed}
                          onChange={(e) => setHours({ ...hours, [k]: { ...d, open: e.target.value } })}
                          className={`${inputCls} disabled:opacity-40`}
                          aria-label={`${DAY_LABELS[k]} opening time`}
                        />
                      </div>
                      <span className="text-sm text-faint">to</span>
                      <div className="w-40 shrink-0">
                        <input
                          type="time"
                          value={d.close}
                          disabled={d.closed}
                          onChange={(e) => setHours({ ...hours, [k]: { ...d, close: e.target.value } })}
                          className={`${inputCls} disabled:opacity-40`}
                          aria-label={`${DAY_LABELS[k]} closing time`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <span className="mt-1 block text-xs font-normal text-faint">
                Set each day&apos;s opening and closing times, or mark the day closed. If every day is closed, no set hours are saved.
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button type="submit" className={btnCls}>Save branch</button>
              {savedMsg && <span className="text-sm text-emerald-300">{savedMsg}</span>}
            </div>
            <ErrorBox error={error} />
          </form>
        )}
      </Card>

      {showFloorsTables && (
        <>
      <Card title="Floors / zones">
        <form onSubmit={onSubmitFloor} className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <Field label={editingFloor ? `Edit floor — ${editingFloor.name}` : "New floor"}>
              <input required value={floorName} onChange={(e) => setFloorName(e.target.value)} className={inputCls} placeholder="Rooftop" />
            </Field>
          </div>
          <button type="submit" className={btnCls}>{editingFloor ? "Save" : "Add floor"}</button>
          {editingFloor && (
            <button type="button" className={btnGhostCls} onClick={() => { setEditingFloor(null); setFloorName(""); }}>Cancel</button>
          )}
        </form>
        {floors.length === 0 ? (
          <div className="mt-3"><EmptyNote>No floors yet — if your restaurant has separate areas (for example a rooftop or a family hall), add the first one above.</EmptyNote></div>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {floors.map((f) => (
              <li key={f.id} className="flex items-center justify-between py-2">
                <span>{f.name}</span>
                <span className="flex gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => { setEditingFloor(f); setFloorName(f.name); }}>Edit</button>
                  <button type="button" className={btnDangerCls} onClick={() => void onDeleteFloor(f)}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Tables">
        <form onSubmit={onSubmitTable} className="grid gap-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
          <Field label={editingTable ? `Table — ${editingTable.name}` : "Table name"}>
            <input required value={tableName} onChange={(e) => setTableName(e.target.value)} className={inputCls} placeholder="T1" />
          </Field>
          <Field label="Seats">
            <input value={tableSeats} onChange={(e) => setTableSeats(e.target.value)} className={inputCls} inputMode="numeric" />
          </Field>
          <Field label="Floor">
            <select value={tableFloorId} onChange={(e) => setTableFloorId(e.target.value)} className={inputCls}>
              <option value="">— None —</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
          <div className="flex gap-2">
            <button type="submit" className={btnCls}>{editingTable ? "Save" : "Add table"}</button>
            {editingTable && (
              <button type="button" className={btnGhostCls} onClick={() => { setEditingTable(null); setTableName(""); }}>Cancel</button>
            )}
          </div>
        </form>
        {tables.length === 0 ? (
          <div className="mt-3"><EmptyNote>No tables yet — add your tables above so waiters can take orders for them.</EmptyNote></div>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {tables.map((t) => (
              <li key={t.id} className="flex items-center justify-between py-2">
                <span>
                  {t.name}
                  <span className="ml-2 text-sm text-muted">{t.seats} seats · {floorName2(t.floor_id)}</span>
                </span>
                <span className="flex gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => { setEditingTable(t); setTableName(t.name); setTableSeats(String(t.seats)); setTableFloorId(t.floor_id ?? ""); }}>Edit</button>
                  <button type="button" className={btnDangerCls} onClick={() => void onDeleteTable(t)}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
        </>
      )}
    </div>
  );
}
