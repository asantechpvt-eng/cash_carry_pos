"use client";

// Stock Transfers screen (041, Retail POS C3) — locations first:
// a card per location (plus the Main Store pool) showing the total
// quantity tracked there, and a small form to add a location. Below,
// the transfers table with its status flow — Draft -> In Transit ->
// Received, Cancel available from Draft and In Transit — and the
// New Transfer dialog: source / destination selects and product
// lines with an optional specific batch (otherwise FEFO decides at
// dispatch).
//
// Location semantics (docs/retail-locations-design.md): a batch
// with no location is the Main Store. Counter sales and GRN
// receiving do not filter by location in this phase — locations are
// the tracking and transfer layer, and this screen is where stock
// is formally moved between them. All UI text is English.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePagedRows } from "../components/PagedList";
import { apiGet, apiPost } from "@/lib/client";
import { transferLocationLabel } from "@/lib/retail-transfer";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import Modal from "../../components/Modal";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  StatCard,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../components/ui";
import { useBranchLock } from "../components/useBranchLock";
import {
  FilterDateRange,
  FilterSelect,
  PremiumFilterBar,
  quickRange,
  shiftToday,
} from "../components/PremiumFilterBar";
import { dateRangeLabel } from "@/lib/retail-date-filter";

interface LocationRow {
  id: string;
  name: string;
  kind: string;
  branch_id: string | null;
  branch_name: string | null;
  is_active: boolean;
  total_qty: number;
  batch_count: number;
}
interface LocationsResponse {
  locations: LocationRow[];
  main_store: { total_qty: number; batch_count: number };
}
interface TransferRow {
  id: string;
  transfer_no: string;
  from_location_id: string | null;
  to_location_id: string | null;
  from_location_name: string;
  to_location_name: string;
  from_branch_id?: string | null;
  to_branch_id?: string | null;
  status: string;
  item_count: number;
  total_qty: number;
  created_at: string;
  dispatched_at: string | null;
  received_at: string | null;
}
interface BatchRow {
  id: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: string | number;
  location_id: string | null;
}
interface StockRow {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  total_qty: number;
  batches: BatchRow[];
}
interface BranchRow {
  id: string;
  name: string;
  is_active: boolean;
}

const STATUS_PILL: Record<
  string,
  { tone: "neutral" | "blue" | "green" | "red"; label: string }
> = {
  draft: { tone: "neutral", label: "Draft" },
  in_transit: { tone: "blue", label: "In Transit" },
  received: { tone: "green", label: "Received" },
  cancelled: { tone: "red", label: "Cancelled" },
};

const KIND_LABELS: Record<string, string> = {
  store: "Store",
  godown: "Warehouse",
};

/** Location select value: "" is the Main Store (NULL). */
const MAIN_STORE = "";

function fmtQty(qty: number | string): string {
  const n = Number(qty);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-PK", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

interface DraftLine {
  productId: string;
  qty: string;
  batchId: string;
}

export default function TransfersApp() {
  const [locationsData, setLocationsData] = useState<LocationsResponse | null>(null);
  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  // (Phase B/D3) Branch filter for the transfers list — head office
  // only; hidden when the tenant has one branch (bakery), and a
  // branch-scoped reader never sees the picker because the API
  // already limits their list to their own branch.
  const [branchFilter, setBranchFilter] = useState("all");
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchFilter(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  const [error, setError] = useState<string | null>(null);
  // Search (Nov 2026): the list is capped server-side at the 100
  // most recent, so the search runs in SQL (?q=) before that cap.
  // Debounced 300ms so typing does not refetch on every keystroke.
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  // Date filter (owner Dec 17, 2026): null = All time, the old
  // view. A picked range filters on created_at on the server
  // (before the 100-row cap), so older transfers are never missed.
  // The location cards above stay as-of-now stock — the date
  // filter moves the transfers list only.
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(t);
  }, [query]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Add-location form.
  const [locName, setLocName] = useState("");
  const [locKind, setLocKind] = useState("godown");
  const [locBranch, setLocBranch] = useState("");
  const [locBusy, setLocBusy] = useState(false);

  // New Transfer dialog.
  const [wizardOpen, setWizardOpen] = useState(false);
  const [fromLoc, setFromLoc] = useState(MAIN_STORE);
  const [toLoc, setToLoc] = useState(MAIN_STORE);
  const [lines, setLines] = useState<DraftLine[]>([
    { productId: "", qty: "1", batchId: "" },
  ]);
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  // New Transfer popup (owner Dec 6): Esc closes it — never
  // mid-create.
  useEscapeClose(wizardOpen, () => {
    if (!wizardBusy) setWizardOpen(false);
  });

  // The transfers list loads on its own (audit Dec 15): it used to
  // wait on the full stock catalog (46k products) in the same
  // Promise.all, so the page sat on "No transfers yet" + Loading
  // while TRF rows existed. Stock is only needed inside the New
  // Transfer wizard and is searched server-side there. Each leg
  // settles independently — a locations/branches failure never
  // blanks the transfers list.
  const load = useCallback(async () => {
    const transferParams = new URLSearchParams();
    if (branchFilter !== "all") transferParams.set("branch", branchFilter);
    if (debouncedQuery.trim() !== "") transferParams.set("q", debouncedQuery.trim());
    if (range) {
      transferParams.set("from", range.from);
      transferParams.set("to", range.to);
    }
    const transferQs = transferParams.toString();
    const [locRes, trRes, branchRes] = await Promise.allSettled([
      apiGet<LocationsResponse>("/api/retail/locations"),
      apiGet<{ transfers: TransferRow[] }>(
        transferQs ? `/api/retail/transfers?${transferQs}` : "/api/retail/transfers",
      ),
      apiGet<{ branches: BranchRow[] }>("/api/branches"),
    ]);
    if (locRes.status === "fulfilled") setLocationsData(locRes.value);
    if (branchRes.status === "fulfilled") {
      setBranches(branchRes.value.branches.filter((b) => b.is_active));
    }
    if (trRes.status === "fulfilled") {
      setTransfers(trRes.value.transfers);
      setError(null);
    } else {
      throw trRes.reason;
    }
  }, [branchFilter, debouncedQuery, range]);

  // Wizard product search: one server page (100) at a time, only
  // while the wizard is open. Already-picked products stay in the
  // list so their batches never vanish under a new search.
  const [stockSearch, setStockSearch] = useState("");
  const [debouncedStockSearch, setDebouncedStockSearch] = useState("");
  const [stockLoading, setStockLoading] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedStockSearch(stockSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [stockSearch]);
  useEffect(() => {
    if (!wizardOpen) return;
    let live = true;
    setStockLoading(true);
    const params = new URLSearchParams({ limit: "100", offset: "0", filter: "in_stock" });
    if (debouncedStockSearch) params.set("q", debouncedStockSearch);
    apiGet<{ stock: StockRow[] }>(`/api/retail/stock?${params.toString()}`)
      .then((res) => {
        if (!live) return;
        setStock((prev) => {
          const picked = new Set(lines.map((l) => l.productId).filter(Boolean));
          const keep = prev.filter((row) => picked.has(row.product_id));
          const seen = new Set(keep.map((row) => row.product_id));
          return [...keep, ...(res.stock ?? []).filter((row) => !seen.has(row.product_id))];
        });
      })
      .catch((e) => {
        if (live) setWizardError((e as Error).message);
      })
      .finally(() => {
        if (live) setStockLoading(false);
      });
    return () => {
      live = false;
    };
    // lines read for the keep-picked set only; re-searching on every
    // line edit would fight the picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizardOpen, debouncedStockSearch]);

  useEffect(() => {
    let live = true;
    load().catch((e) => {
      if (live) setError((e as Error).message);
    });
    return () => {
      live = false;
    };
  }, [load, reloadKey]);

  // Header refresh button: re-fetch transfers in place.
  useRetailRefresh(() => setReloadKey((k) => k + 1));

  const locations = locationsData?.locations ?? [];
  // (Dec 8, 2026, branch transfers) The table shows the same
  // branch-labelled location names as the wizard: the NULL "Main
  // Store" is Branch 1's, so it reads "Main Store — Branch 1".
  const branchName = (id: string | null | undefined): string =>
    branches.find((b) => b.id === id)?.name ?? "—";
  // labelled "Main Store — Branch 1" whenever a second branch
  // exists, and a real location gets its branch appended unless
  // its name already carries it (Branch 2's store is named
  // "Main Store — Branch 2"). The wizard must never silently
  // pick the wrong branch's store.
  const locationOptions = useMemo(
    () => [
      {
        value: MAIN_STORE,
        label:
          branches.length > 1
            ? `Main Store — ${branches[0]?.name ?? "Branch 1"}`
            : "Main Store",
      },
      ...locations
        .filter((l) => l.is_active)
        .map((l) => ({
          value: l.id,
          label:
            l.branch_name && !l.name.includes(l.branch_name)
              ? `${l.name} — ${l.branch_name}`
              : l.name,
        })),
    ],
    [locations, branches],
  );

  // Branch lock: staff send transfers FROM their own branch only
  // (destination may be the other branch — that is the point of a
  // transfer). The server enforces the source branch too.
  const fromLocationOptions = useMemo(() => {
    if (branchLock.canSwitch || !branchLock.boundBranchId) return locationOptions;
    const own = locations.filter(
      (l) => l.is_active && l.branch_id === branchLock.boundBranchId);
    const opts = own.map((l) => ({ value: l.id, label: l.name }));
    // Main Store pool belongs to Branch 1 (first branch).
    if (branchLock.branches[0]?.id === branchLock.boundBranchId) {
      opts.unshift({ value: MAIN_STORE, label: "Main Store" });
    }
    return opts.length > 0 ? opts : locationOptions;
  }, [branchLock.canSwitch, branchLock.boundBranchId, branchLock.branches, locationOptions, locations]);
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setLocBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    if (!branchLock.canSwitch && fromLocationOptions.length > 0 &&
        !fromLocationOptions.some((o) => o.value === fromLoc)) {
      setFromLoc(fromLocationOptions[0].value);
    }
  }, [branchLock.canSwitch, fromLocationOptions, fromLoc]);

  async function addLocation() {
    setLocBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiPost("/api/retail/locations", {
        name: locName.trim(),
        kind: locKind,
        branchId: locBranch || null,
      });
      setLocName("");
      setLocBranch("");
      setNotice("Location added.");
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLocBusy(false);
    }
  }

  async function transferAction(id: string, action: "dispatch" | "receive" | "cancel") {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await apiPost(`/api/retail/transfers/${id}/${action}`, {});
      setNotice(
        action === "dispatch"
          ? "Transfer dispatched — stock has left the source location."
          : action === "receive"
            ? "Transfer received — stock is now at the destination location."
            : "Transfer cancelled.",
      );
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  function openWizard() {
    setFromLoc(MAIN_STORE);
    setToLoc(locations.find((l) => l.is_active)?.id ?? MAIN_STORE);
    setLines([{ productId: "", qty: "1", batchId: "" }]);
    setWizardError(null);
    setWizardOpen(true);
  }

  /** Batches of a product that sit at the selected source location. */
  function sourceBatches(productId: string): BatchRow[] {
    const row = stock.find((s) => s.product_id === productId);
    if (!row) return [];
    const wanted = fromLoc === MAIN_STORE ? null : fromLoc;
    return row.batches.filter(
      (b) => b.location_id === wanted && Number(b.qty_on_hand) > 0,
    );
  }

  async function createTransfer() {
    setWizardBusy(true);
    setWizardError(null);
    try {
      const items = lines
        .filter((l) => l.productId)
        .map((l) => ({
          productId: l.productId,
          qty: Number(l.qty),
          ...(l.batchId ? { batchId: l.batchId } : {}),
        }));
      if (items.length === 0) {
        setWizardError("Add at least one product line.");
        return;
      }
      if (items.some((i) => !Number.isFinite(i.qty) || i.qty <= 0)) {
        setWizardError("Every line quantity must be above 0.");
        return;
      }
      await apiPost("/api/retail/transfers", {
        fromLocationId: fromLoc || null,
        toLocationId: toLoc || null,
        items,
      });
      setWizardOpen(false);
      // The new draft must be visible: clear any date/search
      // filter that would hide a transfer created today.
      setRange(null);
      setQuery("");
      setNotice("Transfer created as a draft. Dispatch it when the stock is ready to move.");
      setReloadKey((k) => k + 1);
    } catch (e) {
      setWizardError((e as Error).message);
    } finally {
      setWizardBusy(false);
    }
  }

  const mainStore = locationsData?.main_store;

  const rowsPaging = usePagedRows(transfers ?? []);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Stock Transfers"
        subtitle="Move stock between the Main Store and your stores or warehouses. A transfer is dispatched from the source, then received at the destination. Counter sales sell from the pooled stock across all locations."
        back="sidebar"
        tone="light"
        actions={
          <>
          <Link href="/retail/reports?report=branch-transfers" className={btnGhostCls}>
            Reports →
          </Link>
          <button type="button" className={btnCls} onClick={openWizard}>
            New Transfer
          </button>
          </>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
          {notice}
        </p>
      )}

      {/* ---------- Locations ---------- */}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard
          label="Main Store"
          value={mainStore ? fmtQty(mainStore.total_qty) : "—"}
          sub={
            mainStore
              ? `Base units across ${mainStore.batch_count} batch${mainStore.batch_count === 1 ? "" : "es"} with no location`
              : "Loading"
          }
          icon={<span aria-hidden>▦</span>}
        />
        {locations.map((loc) => (
          <StatCard
            key={loc.id}
            label={loc.name}
            value={fmtQty(loc.total_qty)}
            sub={`${KIND_LABELS[loc.kind] ?? loc.kind}${loc.branch_name ? ` — ${loc.branch_name}` : ""} · ${loc.batch_count} batch${loc.batch_count === 1 ? "" : "es"}${loc.is_active ? "" : " · Inactive"}`}
            icon={<span aria-hidden>{loc.kind === "godown" ? "▤" : "▦"}</span>}
          />
        ))}
      </div>

      <Card title="Add a Location">
        <div className="grid gap-3 sm:grid-cols-[1fr_180px_1fr_auto] sm:items-end">
          <Field label="Location Name">
            <input
              className={inputCls}
              value={locName}
              onChange={(e) => setLocName(e.target.value)}
              placeholder="e.g. City Warehouse"
            />
          </Field>
          <Field label="Type">
            <select
              className={selectCls}
              value={locKind}
              onChange={(e) => setLocKind(e.target.value)}
            >
              <option value="godown">Warehouse</option>
              <option value="store">Store</option>
            </select>
          </Field>
          <Field label="Branch (optional)">
            <select
              className={selectCls}
              value={locBranch}
              onChange={(e) => setLocBranch(e.target.value)}
            >
              {branchLock.canSwitch && <option value="">No branch</option>}
              {(branchLock.canSwitch ? branches : branches.filter((b) => b.id === branchLock.boundBranchId)).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>
          <button
            type="button"
            className={btnCls}
            disabled={locBusy || locName.trim().length === 0}
            onClick={() => void addLocation()}
          >
            {locBusy ? "Adding…" : "Add Location"}
          </button>
        </div>
      </Card>

      {/* ---------- Transfers ---------- */}
      <Card title="Transfers">
        <div className="mb-4">
          <PremiumFilterBar
            title="Filter transfers"
            hasActiveFilters={
              range !== null ||
              query.trim() !== "" ||
              (branchLock.canSwitch && branchFilter !== "all")
            }
            onClear={() => {
              setRange(null);
              setQuery("");
              if (branchLock.canSwitch) setBranchFilter("all");
            }}
            resultText={`${transfers.length} transfer${transfers.length === 1 ? "" : "s"}`}
            activeChips={[
              ...(range
                ? [{
                    key: "range",
                    label: dateRangeLabel(range, shiftToday()),
                    onRemove: () => setRange(null),
                  }]
                : []),
              ...(branchLock.canSwitch && branchFilter !== "all"
                ? [{
                    key: "branch",
                    label: `Branch: ${branches.find((b) => b.id === branchFilter)?.name ?? branchFilter}`,
                    onRemove: () => setBranchFilter("all"),
                  }]
                : []),
            ]}
          >
            <FilterDateRange
              range={range ?? quickRange("thisMonth")}
              onChange={setRange}
              onAllTime={() => setRange(null)}
              allTimeActive={range === null}
            />
            {branches.length > 1 && branchLock.canSwitch && (
              <FilterSelect
                label="Branch"
                value={branchFilter}
                onChange={setBranchFilter}
                ariaLabel="Filter by branch"
                options={[
                  { value: "all", label: "All branches" },
                  ...branches.map((b) => ({ value: b.id, label: b.name })),
                ]}
              />
            )}
            <label className="block min-w-0 flex-1 text-xs font-semibold uppercase tracking-wider text-faint">
              Search
              <input
                type="text"
                className={inputCls}
                value={query}
                placeholder="Search by transfer no, location or status"
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search transfers"
              />
            </label>
          </PremiumFilterBar>
        </div>
        {transfers.length === 0 ? (
          <EmptyNote>
            {range
              ? "No transfers in this date range. Pick All time to see every transfer."
              : debouncedQuery.trim() !== ""
                ? "No transfers match this search."
                : branchFilter !== "all"
                  ? "No transfers for this branch yet. Choose All branches to see every transfer."
                  : "No transfers yet. Create one to move stock between locations."}
          </EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Transfer</th>
                  <th className={thCls}>From</th>
                  <th className={thCls}>To</th>
                  <th className={thNumCls}>Items</th>
                  <th className={thNumCls}>Total Qty</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Created</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((t) => {
                  const pill = STATUS_PILL[t.status] ?? STATUS_PILL.draft;
                  const busy = busyId === t.id;
                  return (
                    <tr key={t.id} className={trCls}>
                      <td className={tdCls}>
                        <span className="font-semibold text-ink">{t.transfer_no}</span>
                      </td>
                      <td className={tdCls}>{transferLocationLabel(t.from_location_id, t.from_location_name, branchName(t.from_branch_id))}</td>
                      <td className={tdCls}>{transferLocationLabel(t.to_location_id, t.to_location_name, branchName(t.to_branch_id))}</td>
                      <td className={tdNumCls}>{t.item_count}</td>
                      <td className={tdNumCls}>{fmtQty(t.total_qty)}</td>
                      <td className={tdCls}>
                        <Pill tone={pill.tone}>{pill.label}</Pill>
                      </td>
                      <td className={tdCls}>{fmtDate(t.created_at)}</td>
                      <td className={tdCls}>
                        <div className="flex flex-wrap gap-1.5">
                          {t.status === "draft" && (
                            <button
                              type="button"
                              className={btnGhostCls}
                              disabled={busy}
                              onClick={() => void transferAction(t.id, "dispatch")}
                            >
                              Dispatch
                            </button>
                          )}
                          {t.status === "in_transit" && (
                            <button
                              type="button"
                              className={btnGhostCls}
                              disabled={busy}
                              onClick={() => void transferAction(t.id, "receive")}
                            >
                              Receive
                            </button>
                          )}
                          {(t.status === "draft" || t.status === "in_transit") && (
                            <button
                              type="button"
                              className={btnDangerCls}
                              disabled={busy}
                              onClick={() => void transferAction(t.id, "cancel")}
                            >
                              Cancel
                            </button>
                          )}
                          {busy && <span className="text-xs text-faint">Working…</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>

      </div>

      {/* ---------- New Transfer dialog ---------- */}
      {wizardOpen && (
        <Modal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label="New branch transfer">
            <div
              className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onKeyDown={(e) => handleEnterToNextField(e, () => void createTransfer())}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-ink">New Transfer</h2>
                <DialogCloseButton
                  onClose={() => {
                    if (!wizardBusy) setWizardOpen(false);
                  }}
                  label="Close new transfer"
                />
              </div>
              <p className="mt-1 text-sm text-muted">
                The transfer is saved as a draft — no stock moves until you dispatch it.
                Leave the batch as First Expiry First Out, or pick a specific batch.
              </p>
              {wizardError && (
                <div className="mt-3">
                  <ErrorBox error={wizardError} onDismiss={() => setWizardError(null)} />
                </div>
              )}
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <Field label="From">
                  <select
                    className={selectCls}
                    value={fromLoc}
                    onChange={(e) => {
                      setFromLoc(e.target.value);
                      setLines((ls) => ls.map((l) => ({ ...l, batchId: "" })));
                    }}
                  >
                    {fromLocationOptions.map((o) => (
                      <option key={o.value || "main"} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="To">
                  <select
                    className={selectCls}
                    value={toLoc}
                    onChange={(e) => setToLoc(e.target.value)}
                  >
                    {locationOptions.map((o) => (
                      <option key={o.value || "main"} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="mt-4">
                <Field label="Search product">
                  <input
                    className={inputCls}
                    value={stockSearch}
                    onChange={(e) => setStockSearch(e.target.value)}
                    placeholder="Type product name, SKU or barcode…"
                    aria-label="Search product"
                  />
                </Field>
                {stockLoading && <p className="mt-1 text-xs text-muted">Searching stock…</p>}
              </div>
              <div className="mt-4 space-y-3">
                {lines.map((line, idx) => {
                  const batches = line.productId ? sourceBatches(line.productId) : [];
                  const product = stock.find((s) => s.product_id === line.productId);
                  return (
                    <div
                      key={idx}
                      className="grid gap-3 rounded-xl border border-line bg-inset/40 p-3 sm:grid-cols-[1fr_110px_1fr_auto] sm:items-end"
                    >
                      <Field label="Product">
                        <select
                          className={selectCls}
                          value={line.productId}
                          onChange={(e) =>
                            setLines((ls) =>
                              ls.map((l, i) =>
                                i === idx
                                  ? { ...l, productId: e.target.value, batchId: "" }
                                  : l,
                              ),
                            )
                          }
                        >
                          <option value="">Select a product</option>
                          {stock.map((s) => (
                            <option key={s.product_id} value={s.product_id}>
                              {s.name} ({s.sku})
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label={`Quantity${product ? ` (${product.base_unit})` : ""}`}>
                        <input
                          className={inputCls}
                          type="number"
                          min="0"
                          step="0.001"
                          value={line.qty}
                          onChange={(e) =>
                            setLines((ls) =>
                              ls.map((l, i) =>
                                i === idx ? { ...l, qty: e.target.value } : l,
                              ),
                            )
                          }
                        />
                      </Field>
                      <Field label="Batch">
                        <select
                          className={selectCls}
                          value={line.batchId}
                          onChange={(e) =>
                            setLines((ls) =>
                              ls.map((l, i) =>
                                i === idx ? { ...l, batchId: e.target.value } : l,
                              ),
                            )
                          }
                        >
                          <option value="">First Expiry First Out</option>
                          {batches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.batch_no}
                              {b.expiry_date ? ` — expires ${b.expiry_date}` : ""} —{" "}
                              {fmtQty(b.qty_on_hand)} available
                            </option>
                          ))}
                        </select>
                      </Field>
                      <button
                        type="button"
                        className={btnDangerCls}
                        disabled={lines.length === 1}
                        onClick={() =>
                          setLines((ls) => ls.filter((_, i) => i !== idx))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                type="button"
                className={`${btnGhostCls} mt-3`}
                onClick={() =>
                  setLines((ls) => [...ls, { productId: "", qty: "1", batchId: "" }])
                }
              >
                Add Another Product
              </button>

              <div className="mt-5 flex gap-2">
                <button
                  type="button"
                  className={`${btnCls} flex-1`}
                  disabled={wizardBusy}
                  onClick={() => void createTransfer()}
                >
                  {wizardBusy ? "Creating…" : "Create Draft Transfer"}
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setWizardOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
