"use client";

// Kitchen setup: stations per branch, category routing, and the KDS
// stale threshold. Routing rule the kitchen lives by: category route →
// parent category's route → branch default station. Nothing is ever
// unrouted.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  api,
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
  type BranchRow,
  type CategoryRow,
  type KitchenStationRow,
} from "@/lib/client";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls } from "../../components/ui";
import { ORDER_TYPES, orderTypeLabel, type OrderType } from "@/lib/order-types";
import { normalizePrepEstimates } from "@/lib/prep-estimates";

interface RoutingRow {
  category_id: string;
  category_name: string;
  parent_id: string | null;
  station_id: string | null;
}

export default function KitchenManager() {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [stations, setStations] = useState<KitchenStationRow[]>([]);
  const [routing, setRouting] = useState<RoutingRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [name, setName] = useState("");
  const [makeDefault, setMakeDefault] = useState(false);
  const [staleMinutes, setStaleMinutes] = useState("10");
  // Schema 050: how this kitchen receives orders — a screen (kds) or
  // printed paper slips with automatic acceptance (paper).
  const [kitchenMode, setKitchenMode] = useState<"kds" | "paper">("kds");
  const [modeSaved, setModeSaved] = useState(false);
  // Schema 077: QZ Tray printer names (direct printing). Blank =
  // not configured — prints keep the browser dialog.
  const [kitchenPrinter, setKitchenPrinter] = useState("");
  const [cashierPrinter, setCashierPrinter] = useState("");
  const [printersSaved, setPrintersSaved] = useState(false);
  // Schema 024: per-type prep-time estimates as editable strings
  // ("" = not set). The till's EST strip reads these.
  const [est, setEst] = useState<Record<OrderType, { min: string; max: string }>>(() => {
    const d = normalizePrepEstimates(null);
    return Object.fromEntries(
      ORDER_TYPES.map((t) => [
        t,
        {
          min: d[t].min == null ? "" : String(d[t].min),
          max: d[t].max == null ? "" : String(d[t].max),
        },
      ]),
    ) as Record<OrderType, { min: string; max: string }>;
  });
  const [estSaved, setEstSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadBranch = useCallback(async (bid: string) => {
    if (!bid) return;
    try {
      const [st, rt] = await Promise.all([
        apiGet<{ stations: KitchenStationRow[] }>(`/api/kds/stations?branchId=${bid}`),
        apiGet<{ routing: RoutingRow[] }>(`/api/kds/routing?branchId=${bid}`),
      ]);
      setStations(st.stations);
      setRouting(rt.routing);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load kitchen setup");
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [b, c, g] = await Promise.all([
          apiGet<{ branches: BranchRow[] }>("/api/branches"),
          apiGet<{ categories: CategoryRow[] }>("/api/menu/categories"),
          apiGet<{ settings: { kds_stale_minutes?: number; est_prep_by_type?: unknown; kitchen_mode?: string; kitchen_printer_name?: string | null; cashier_printer_name?: string | null } }>("/api/settings/general"),
        ]);
        const list = b.branches.filter((x) => x.is_active);
        setBranches(list);
        setCategories(c.categories);
        setStaleMinutes(String(g.settings.kds_stale_minutes ?? 10));
        setKitchenMode(g.settings.kitchen_mode === "paper" ? "paper" : "kds");
        setKitchenPrinter(g.settings.kitchen_printer_name ?? "");
        setCashierPrinter(g.settings.cashier_printer_name ?? "");
        const norm = normalizePrepEstimates(g.settings.est_prep_by_type);
        setEst(
          Object.fromEntries(
            ORDER_TYPES.map((t) => [
              t,
              {
                min: norm[t].min == null ? "" : String(norm[t].min),
                max: norm[t].max == null ? "" : String(norm[t].max),
              },
            ]),
          ) as Record<OrderType, { min: string; max: string }>,
        );
        if (list.length > 0) {
          setBranchId(list[0].id);
          await loadBranch(list[0].id);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load");
      }
    })();
  }, [loadBranch]);

  async function addStation(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/kds/stations", { branchId, name, isDefault: makeDefault });
      setName("");
      setMakeDefault(false);
      await loadBranch(branchId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function setDefault(station: KitchenStationRow) {
    setError(null);
    try {
      await apiPut(`/api/kds/stations/${station.id}`, { isDefault: true });
      await loadBranch(branchId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  }

  async function deactivate(station: KitchenStationRow) {
    if (!confirm(`Deactivate station "${station.name}"? Its past tickets keep the name.`)) return;
    try {
      await apiDelete(`/api/kds/stations/${station.id}`);
      await loadBranch(branchId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  }

  async function setRoute(categoryId: string, stationId: string) {
    setError(null);
    try {
      await apiPut("/api/kds/routing", {
        branchId,
        categoryId,
        stationId: stationId || null,
      });
      await loadBranch(branchId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Routing failed");
    }
  }

  async function saveStale() {
    setError(null);
    try {
      const current = await apiGet<{ settings: Record<string, unknown> }>("/api/settings/general");
      const s = current.settings;
      await apiPut("/api/settings/general", {
        currencyCode: s.currency_code,
        currencySymbol: s.currency_symbol,
        roundingRule: s.rounding_rule,
        receiptHeader: s.receipt_header,
        receiptFooter: s.receipt_footer,
        receiptShowTaxBreakdown: s.receipt_show_tax_breakdown,
        receiptShowQr: s.receipt_show_qr,
        receiptPaperWidthMm: s.receipt_paper_width_mm,
        receiptLanguage: s.receipt_language,
        kdsStaleMinutes: Number(staleMinutes),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save threshold");
    }
  }

  // Schema 050: save the kitchen handling mode through the same
  // full-payload pattern as saveStale. Switching to "paper" makes the
  // server accept every ticket still waiting for acknowledgement in
  // the same save — the note under the card says so before it happens.
  async function saveKitchenMode() {
    setError(null);
    setModeSaved(false);
    try {
      const current = await apiGet<{ settings: Record<string, unknown> }>("/api/settings/general");
      const s = current.settings;
      const res = await apiPut<{ settings: { kitchen_mode?: string } }>("/api/settings/general", {
        currencyCode: s.currency_code,
        currencySymbol: s.currency_symbol,
        roundingRule: s.rounding_rule,
        receiptHeader: s.receipt_header,
        receiptFooter: s.receipt_footer,
        receiptShowTaxBreakdown: s.receipt_show_tax_breakdown,
        receiptShowQr: s.receipt_show_qr,
        receiptPaperWidthMm: s.receipt_paper_width_mm,
        receiptLanguage: s.receipt_language,
        kdsStaleMinutes: s.kds_stale_minutes ?? 10,
        kitchenMode,
      });
      setKitchenMode(res.settings.kitchen_mode === "paper" ? "paper" : "kds");
      setModeSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save kitchen mode");
    }
  }

  // Schema 077: save the QZ Tray printer names through the same
  // full-payload pattern. Blank fields clear the mapping (prints go
  // back to the browser dialog).
  async function savePrinters() {
    setError(null);
    setPrintersSaved(false);
    try {
      const current = await apiGet<{ settings: Record<string, unknown> }>("/api/settings/general");
      const s = current.settings;
      await apiPut("/api/settings/general", {
        currencyCode: s.currency_code,
        currencySymbol: s.currency_symbol,
        roundingRule: s.rounding_rule,
        receiptHeader: s.receipt_header,
        receiptFooter: s.receipt_footer,
        receiptShowTaxBreakdown: s.receipt_show_tax_breakdown,
        receiptShowQr: s.receipt_show_qr,
        receiptPaperWidthMm: s.receipt_paper_width_mm,
        receiptLanguage: s.receipt_language,
        kdsStaleMinutes: s.kds_stale_minutes ?? 10,
        kitchenPrinterName: kitchenPrinter.trim(),
        cashierPrinterName: cashierPrinter.trim(),
      });
      setPrintersSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save printer names");
    }
  }

  // Schema 024: save the per-type estimates through the same
  // full-payload pattern as saveStale (the route keeps any key a
  // payload does not mention, so the till panel layout is safe).
  async function saveEstimates() {
    setError(null);
    setEstSaved(false);
    try {
      const current = await apiGet<{ settings: Record<string, unknown> }>("/api/settings/general");
      const s = current.settings;
      const num = (v: string) => {
        const t = v.trim();
        if (t === "") return null;
        const n = Number(t);
        return Number.isFinite(n) ? Math.round(n) : null;
      };
      const estPrepByType = Object.fromEntries(
        ORDER_TYPES.map((t) => [t, { min: num(est[t].min), max: num(est[t].max) }]),
      );
      await apiPut("/api/settings/general", {
        currencyCode: s.currency_code,
        currencySymbol: s.currency_symbol,
        roundingRule: s.rounding_rule,
        receiptHeader: s.receipt_header,
        receiptFooter: s.receipt_footer,
        receiptShowTaxBreakdown: s.receipt_show_tax_breakdown,
        receiptShowQr: s.receipt_show_qr,
        receiptPaperWidthMm: s.receipt_paper_width_mm,
        receiptLanguage: s.receipt_language,
        kdsStaleMinutes: s.kds_stale_minutes ?? 10,
        estPrepByType,
      });
      setEstSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save estimates");
    }
  }

  const parentName = (r: RoutingRow) =>
    r.parent_id ? categories.find((c) => c.id === r.parent_id)?.name : null;

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />
      <Card title="Kitchen order handling">
        <p className="text-sm text-muted">
          How orders reach your kitchen. Choose the screen if your kitchen has a
          display; choose paper slips if it does not — orders then never wait for
          an acknowledgement nobody can give.
        </p>
        <div className="mt-4 space-y-3">
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel px-4 py-3">
            <input
              type="radio"
              name="kitchen-mode"
              className="mt-1"
              checked={kitchenMode === "kds"}
              onChange={() => { setKitchenMode("kds"); setModeSaved(false); }}
            />
            <span>
              <span className="block font-medium">Kitchen screen (KDS)</span>
              <span className="block text-sm text-muted">
                New tickets wait on the kitchen display until the kitchen
                acknowledges them, then marks them preparing, ready and served.
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel px-4 py-3">
            <input
              type="radio"
              name="kitchen-mode"
              className="mt-1"
              checked={kitchenMode === "paper"}
              onChange={() => { setKitchenMode("paper"); setModeSaved(false); }}
            />
            <span>
              <span className="block font-medium">Paper slips (no kitchen screen)</span>
              <span className="block text-sm text-muted">
                Tickets are accepted automatically and the kitchen works from the
                printed slip. A kitchen slip prints at the till when an order is
                paid, and the waiter can mark the order served.
              </span>
            </span>
          </label>
        </div>
        {kitchenMode === "paper" && (
          <p className="mt-3 text-sm text-muted">
            Saving also accepts every ticket currently waiting for acknowledgement —
            nothing stays stuck on the orders board.
          </p>
        )}
        <div className="mt-4 flex items-center gap-3">
          <button className={btnCls} onClick={() => void saveKitchenMode()}>Save</button>
          {modeSaved && <span className="text-sm text-emerald-300">Saved.</span>}
        </div>
      </Card>

      <Card title="Direct printing (QZ Tray)">
        <p className="text-sm text-muted">
          Optional. With QZ Tray (a free app) running on the cashier PC, slips
          print silently, straight to their printer — the kitchen slip to the
          kitchen printer, and bills, receipts and the kitchen slip&apos;s
          cashier copy to the cashier printer. Type each printer&apos;s name
          exactly as the cashier PC shows it (in QZ Tray or Windows printer
          settings). Leave a name blank to keep the normal print dialog for
          it. If QZ Tray is off or a printer fails, the slip appears on the
          till screen instead — a print problem never blocks a sale.
        </p>
        <p className="mt-2 text-sm text-muted">
          Only one printer? Enter the same printer name in both fields —
          every slip prints there, one after the other.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <Field label="Kitchen printer name" hint="Prints the kitchen copy of every kitchen slip.">
            <input
              className={inputCls}
              value={kitchenPrinter}
              onChange={(e) => { setKitchenPrinter(e.target.value); setPrintersSaved(false); }}
              placeholder="e.g. EPSON TM-T20II (Kitchen)"
            />
          </Field>
          <Field label="Cashier printer name" hint="Prints bills, receipts and the cashier copy of kitchen slips.">
            <input
              className={inputCls}
              value={cashierPrinter}
              onChange={(e) => { setCashierPrinter(e.target.value); setPrintersSaved(false); }}
              placeholder="e.g. EPSON TM-T20II (Counter)"
            />
          </Field>
          <button className={btnCls} onClick={() => void savePrinters()}>Save</button>
          {printersSaved && <span className="text-sm text-emerald-300">Saved.</span>}
        </div>
      </Card>

      <Card title="Kitchen stations & routing">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Branch">
            <select
              className={inputCls}
              value={branchId}
              onChange={(e) => {
                setBranchId(e.target.value);
                void loadBranch(e.target.value);
              }}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </Field>
          <Field label="KDS stale threshold (minutes)" hint="Tickets older than this (and not ready) glow red on the KDS.">
            <div className="flex gap-2">
              <input className={inputCls} type="number" min={1} max={240} value={staleMinutes} onChange={(e) => setStaleMinutes(e.target.value)} />
              <button className={btnGhostCls} onClick={() => void saveStale()}>Save</button>
            </div>
          </Field>
        </div>

        <form onSubmit={addStation} className="mt-5 flex flex-wrap items-end gap-3">
          <Field label="New station name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Grill, Tandoor, Bar…" required />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
            Branch default
          </label>
          <button className={btnCls} disabled={busy || !branchId}>Add station</button>
        </form>

        <div className="mt-5 divide-y divide-line">
          {stations.length === 0 && (
            <EmptyNote>
              No stations yet — until one exists, orders route to an automatic “Main Kitchen”.
            </EmptyNote>
          )}
          {stations.map((s) => (
            <div key={s.id} className="flex items-center justify-between py-2.5">
              <p className="font-medium">
                {s.name}
                {s.is_default && <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs text-emerald-300">default</span>}
                {!s.is_active && <span className="ml-2 rounded bg-line2 px-1.5 py-0.5 text-xs text-muted">inactive</span>}
              </p>
              <div className="flex gap-2">
                {!s.is_default && s.is_active && (
                  <button className={btnGhostCls} onClick={() => void setDefault(s)}>Make default</button>
                )}
                {s.is_active && (
                  <button className={btnDangerCls} onClick={() => void deactivate(s)}>Deactivate</button>
                )}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card
        title="Order time estimates"
        action={<span className="text-xs text-muted">shown on the till panel · minutes</span>}
      >
        <p className="text-sm text-muted">
          The till shows the current order type&apos;s estimate next to the order time —
          one value shows as “EST. 15 min”, a pair as “EST. 20 – 25 min”. Clear both
          boxes for a type and the strip hides for that type.
        </p>
        <div className="mt-4 space-y-2">
          {ORDER_TYPES.map((t) => (
            <div key={t} className="flex flex-wrap items-center gap-3">
              <span className="w-32 text-sm font-medium">{orderTypeLabel(t)}</span>
              <input
                className={`${inputCls} w-24`}
                type="number"
                min={1}
                max={480}
                placeholder="Min"
                value={est[t].min}
                onChange={(e) => setEst({ ...est, [t]: { ...est[t], min: e.target.value } })}
              />
              <span className="text-muted">–</span>
              <input
                className={`${inputCls} w-24`}
                type="number"
                min={1}
                max={480}
                placeholder="Max (optional)"
                value={est[t].max}
                onChange={(e) => setEst({ ...est, [t]: { ...est[t], max: e.target.value } })}
              />
              <span className="text-xs text-muted">min</span>
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button className={btnGhostCls} onClick={() => void saveEstimates()}>Save estimates</button>
          {estSaved && <span className="text-sm text-emerald-300">Saved ✓</span>}
        </div>
      </Card>

      <Card title="Category routing" action={<span className="text-xs text-muted">per branch · blank = default station</span>}>
        <div className="divide-y divide-line">
          {routing.length === 0 && <EmptyNote>No categories yet.</EmptyNote>}
          {routing.map((r) => (
            <div key={r.category_id} className="flex items-center justify-between gap-3 py-2.5">
              <p>
                {r.parent_id && <span className="text-faint">{parentName(r)} › </span>}
                {r.category_name}
              </p>
              <select
                className="rounded-lg border border-line bg-panel px-3 py-1.5 text-sm"
                value={r.station_id ?? ""}
                onChange={(e) => void setRoute(r.category_id, e.target.value)}
              >
                <option value="">Default station</option>
                {stations.filter((s) => s.is_active).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
