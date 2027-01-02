"use client";

// Purchase Counter (088, Xona parity Phase 2) — the Sale Counter
// mirrored for stock-in. It does NOT replace the GRN flow — it
// drives the SAME two calls the Receive wizard makes
// (POST /api/retail/grns, then POST /api/retail/grns/[id]/receive),
// so a delivery confirmed here creates and receives one GRN in a
// single action, exactly like the wizard's Confirm step. The
// wizard keeps the vendor-benefit step; this counter is the fast
// path for a straightforward delivery.
//
// Dec 1, 2026 (owner order): redesigned Candela-style — a grid
// entry screen. Entry/search row on top, each added item is a ROW
// in the delivery grid (item, qty, cost, batch, expiry, line
// total), totals + Confirm pinned at the bottom, everything on
// ONE screen: the grid scrolls internally, the page never does.
// Presentation only — every function, payload and validation is
// unchanged, except expiry: optional since Dec 7, 2026 (owner
// order) — a line without an expiry saves with no expiry date,
// and a given date must be today or later (server rule).

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { fetchProductsByCodes } from "../../components/usePagedProducts";
import {
  codeLookupCandidates,
  isExactRetailProductCode,
} from "@/lib/retail-product-search";
import { supplierSuggestions } from "@/lib/retail-supplier-search";
import {
  arrowsTargetGrid,
  qtyAfterStep,
  qtyStepForKey,
  stepIndex,
} from "@/lib/retail-purchase-keyboard";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../../components/ui";

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  base_unit: string;
  cost_paisa: number;
  retail_price_paisa: number;
  is_active: boolean;
}
interface SupplierRow {
  id: string;
  name: string;
  phone?: string | null;
  address?: string | null;
}
interface BranchRowLite {
  id: string;
  name: string;
}

interface Line {
  product: ProductRow;
  qty: number;
  costRupees: string;
  batchNo: string;
  expiryDate: string;
  /** Manufacturing date (owner Dec 12, 2026 — stickers must show
   *  MFG): defaults to the GRN date (today), editable per line. */
  mfgDate: string;
}

/** Grid column template shared by the header row and every line
 *  row: # | Item | Qty | Cost | Batch | MFG | Expiry | Line Total | ✕. */
const GRID_COLS =
  "grid-cols-[2rem_minmax(170px,1fr)_148px_104px_128px_148px_148px_104px_2.25rem]";

/** Compact cell input for grid rows (the shared inputCls at a
 *  tighter padding/size so rows stay short). */
const cellInputCls = `${inputCls} mt-0 px-2 py-1.5 text-[13px]`;

export default function PurchaseCounterApp() {
  const router = useRouter();
  // (speed round 3) Server search — the whole catalog no longer
  // downloads to open the counter. `matches` is the current
  // search's first 50; `catalogTotal` only tells the empty state
  // apart from "no lines yet".
  const [matches, setMatches] = useState<ProductRow[]>([]);
  const [matchTotal, setMatchTotal] = useState(0);
  const [catalogTotal, setCatalogTotal] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  // (owner Dec 28, 2026) Keyboard-first purchase entry: the
  // search dropdown carries a highlight (ArrowUp/Down + Enter,
  // like the till), the delivery grid carries a SELECTED row,
  // and + / − step the selected row's quantity — the whole
  // purchase can be keyed without touching the mouse. The pure
  // decisions live in lib/retail-purchase-keyboard.ts.
  const [dropHighlight, setDropHighlight] = useState(0);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const dropListRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [supplierName, setSupplierName] = useState("");
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  // Supplier suggestions (owner Dec 24, 2026): typing in the
  // supplier field drops the matching existing suppliers under it
  // — click, Enter or ArrowUp/Down picks one, like the Receiving
  // customer picker. Free text still works for a new supplier.
  const [supOpen, setSupOpen] = useState(false);
  const [supHighlight, setSupHighlight] = useState(0);
  const supListRef = useRef<HTMLDivElement>(null);
  const supplierMatches = useMemo(
    () => (supplierId ? [] : supplierSuggestions(suppliers, supplierName)),
    [suppliers, supplierName, supplierId],
  );
  const selectSupplier = (s: SupplierRow) => {
    setSupplierName(s.name);
    setSupplierId(s.id);
    setSupOpen(false);
    searchRef.current?.focus();
  };
  const [branchId, setBranchId] = useState("");
  const [branches, setBranches] = useState<BranchRowLite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ grn_no: string; total_cost_paisa: number; items: number } | null>(null);
  const [draftWarning, setDraftWarning] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ products: ProductRow[]; total: number }>(
          "/api/retail/products?light=1&totals=0&limit=1",
        );
        if (live) setCatalogTotal(res.total ?? 0);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      try {
        const s = await apiGet<{ suppliers: SupplierRow[] }>("/api/inventory/suppliers");
        if (live) setSuppliers(s.suppliers ?? []);
      } catch {
        /* free-text supplier entry remains available */
      }
      try {
        const b = await apiGet<{ branches: BranchRowLite[] }>("/api/branches");
        if (live) setBranches(b.branches ?? []);
      } catch {
        /* branch stays unset (nullable on the GRN) */
      }
    })();
    searchRef.current?.focus();
    return () => {
      live = false;
    };
  }, []);

  // F2 (088, Phase 2 — Xona parity): focus the barcode/scan box,
  // the same shortcut as the Sale Counter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F2") return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // (owner Dec 28, 2026) + / − step the SELECTED delivery
  // row's quantity from anywhere the keys are not busy typing
  // (lib/retail-purchase-keyboard decides) — right after an
  // add the search box sits empty and focused, so the rhythm
  // is: Enter adds → + + + sets the qty → F2/type the next
  // item. No mouse anywhere in the flow.
  useEffect(() => {
    const onQtyKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const step = qtyStepForKey({
        key: e.key,
        searchText: search,
        targetIsSearch: target === searchRef.current,
        targetIsField: tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT",
      });
      if (step === 0) return;
      const line =
        lines.find((l) => l.product.id === selectedLineId) ??
        lines[lines.length - 1];
      if (!line) return;
      e.preventDefault();
      updateLine(line.product.id, { qty: qtyAfterStep(line.qty, step) });
    };
    window.addEventListener("keydown", onQtyKey);
    return () => window.removeEventListener("keydown", onQtyKey);
  }, [lines, selectedLineId, search]);

  /** Move the grid selection by one row and keep it visible. */
  function stepGridSelection(delta: 1 | -1) {
    if (lines.length === 0) return;
    const current = Math.max(
      0,
      lines.findIndex((l) => l.product.id === selectedLineId),
    );
    const next = stepIndex(current, delta, lines.length);
    const line = lines[next];
    if (!line) return;
    setSelectedLineId(line.product.id);
    gridRef.current
      ?.querySelector(`[data-line-id="${line.product.id}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }

  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setMatches([]);
      setMatchTotal(0);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      const params = new URLSearchParams({ light: "1", totals: "0", limit: "50", q });
      apiGet<{ products: ProductRow[]; total: number }>(
        `/api/retail/products?${params.toString()}`,
      )
        .then((res) => {
          if (!live) return;
          setMatches(res.products ?? []);
          setMatchTotal(res.total ?? 0);
        })
        .catch(() => {
          if (live) {
            setMatches([]);
            setMatchTotal(0);
          }
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [search]);

  // The search dropdown: matches for the typed text, capped so the
  // box stays short. Shown only while there is text to match.
  const dropdownMatches = useMemo(() => {
    if (!search.trim()) return [];
    return matches.slice(0, 8);
  }, [search, matches]);

  function addProduct(p: ProductRow) {
    setLines((cur) => {
      if (cur.some((l) => l.product.id === p.id)) return cur;
      return [
        ...cur,
        {
          product: p,
          qty: 1,
          costRupees: paisaToRupeesInput(p.cost_paisa),
          batchNo: "",
          expiryDate: "",
          mfgDate: new Date().toISOString().slice(0, 10),
        },
      ];
    });
    // The just-added row becomes the selected grid row, so
    // + / − and the grid arrows act on it straight away.
    setSelectedLineId(p.id);
  }

  /** Add + clear the entry box + put focus back on it, ready for
   *  the next scan/keystroke (the grid-entry rhythm). */
  function addAndRefocus(p: ProductRow) {
    addProduct(p);
    setSearch("");
    searchRef.current?.focus();
  }

  /** Barcode rule (the Sale Counter's): an exact barcode match
   *  adds immediately. Otherwise Enter adds the first match in
   *  the dropdown (the grid-entry way — the dropdown IS the
   *  search, so Enter picks its top result). */
  async function onSearchEnter() {
    const code = search.trim();
    if (!code) return;
    // Exact barcode/SKU/alt-barcode/unit-barcode first (the scan
    // rule), resolved server-side; otherwise the dropdown's first
    // addable match, exactly as before.
    try {
      // (owner Jan 2, 2027) The shared scan candidates: full code
      // first, digits tail for a letter-prefixed box barcode
      // (FN368463427505 -> 368463427505).
      const candidates = codeLookupCandidates(code);
      const exact = await fetchProductsByCodes<ProductRow>(candidates);
      const hit =
        candidates
          .map((c) => exact.find((p) => isExactRetailProductCode(p, c)))
          .find((p) => p !== undefined) ??
        exact.find((p) => p.barcode === code) ??
        exact[0];
      if (hit) {
        addAndRefocus(hit);
        return;
      }
    } catch {
      /* fall through to the first match */
    }
    // No exact code: Enter adds the HIGHLIGHTED dropdown match
    // (the arrows chose it); an already-added or inactive
    // highlight falls back to the first addable match.
    const highlighted = dropdownMatches[Math.min(dropHighlight, dropdownMatches.length - 1)];
    const pick =
      highlighted &&
      highlighted.is_active &&
      !lines.some((l) => l.product.id === highlighted.id)
        ? highlighted
        : matches.find(
            (p) => p.is_active && !lines.some((l) => l.product.id === p.id),
          );
    if (pick) addAndRefocus(pick);
  }

  function updateLine(id: string, patch: Partial<Line>) {
    setLines((cur) => cur.map((l) => (l.product.id === id ? { ...l, ...patch } : l)));
  }

  const lineTotal = (l: Line) => {
    const cost = rupeesToPaisa(l.costRupees);
    return cost === null ? 0 : Math.round(l.qty * cost);
  };
  const grandTotal = lines.reduce((sum, l) => sum + lineTotal(l), 0);
  const totalUnits = lines.reduce((sum, l) => sum + l.qty, 0);

  async function confirmAndReceive() {
    if (!supplierName.trim()) {
      setError("Supplier name is required");
      return;
    }
    if (lines.length === 0) {
      setError("Add at least one product");
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    for (const l of lines) {
      if (!(l.qty > 0)) {
        setError(`Quantity for ${l.product.name} must be above 0`);
        return;
      }
      if (rupeesToPaisa(l.costRupees) === null) {
        setError(`Cost for ${l.product.name} must be a valid amount`);
        return;
      }
      // Expiry is OPTIONAL (owner Dec 7, 2026) — a line without a
      // date saves with no expiry. A given date must be today or
      // later; the server still enforces that.
      if (l.expiryDate && l.expiryDate < today) {
        setError(`Expiry date for ${l.product.name} must be today or later — expired stock cannot be received`);
        return;
      }
      // MFG (owner Dec 12, 2026) — a given date must be today or
      // earlier, and on or before the expiry when both are given.
      if (l.mfgDate && l.mfgDate > today) {
        setError(`MFG date for ${l.product.name} must be today or earlier — a future manufacturing date cannot be received`);
        return;
      }
      if (l.mfgDate && l.expiryDate && l.mfgDate > l.expiryDate) {
        setError(`MFG date for ${l.product.name} must be on or before the Expiry Date`);
        return;
      }
    }
    setBusy(true);
    setError(null);
    setDraftWarning(null);
    try {
      // The GRN flow, unchanged: create the draft, then receive it
      // immediately in the same action — that is when the stock is
      // added. (ReceiveApp.confirmAndReceive, same payload shape.)
      const created = await apiPost<{
        grn: { id: string; grn_no: string; total_cost_paisa: number; items: unknown[] };
      }>("/api/retail/grns", {
        supplierName: supplierName.trim(),
        supplierId,
        branchId: branchId || null,
        items: lines.map((l) => ({
          productId: l.product.id,
          qty: l.qty,
          costPaisa: rupeesToPaisa(l.costRupees) ?? 0,
          batchNo: l.batchNo.trim() || null,
          expiryDate: l.expiryDate || null,
          mfgDate: l.mfgDate || null,
        })),
      });
      try {
        const received = await apiPost<{
          grn: { grn_no: string; total_cost_paisa: number; items: unknown[] };
        }>(`/api/retail/grns/${created.grn.id}/receive`, {});
        setDone({
          grn_no: received.grn.grn_no,
          total_cost_paisa: received.grn.total_cost_paisa,
          items: received.grn.items.length,
        });
      } catch (e) {
        // The draft exists but stock was NOT received — say so plainly.
        setDraftWarning(
          `Draft ${created.grn.grn_no} was created but receiving failed: ${(e as Error).message}. ` +
            "The stock has not been added. Receive the draft again from the Stock screen once the problem is fixed.",
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Stock Received"
          subtitle="The Goods Receipt Note has been received and the stock is now on hand."
          back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
          tone="dark"
        />
        <Card title="Receiving Complete">
          <div className="space-y-2 text-sm">
            <p>
              <span className="text-muted">GRN number:</span>{" "}
              <strong className="text-ink">{done.grn_no}</strong>
            </p>
            <p>
              <span className="text-muted">Items received:</span>{" "}
              <strong className="text-ink">{done.items}</strong>
            </p>
            <p>
              <span className="text-muted">Total cost:</span>{" "}
              <strong className="text-ink">{formatPaisa(done.total_cost_paisa)}</strong>
            </p>
            <p>
              <span className="text-muted">Supplier:</span>{" "}
              <strong className="text-ink">{supplierName}</strong>
            </p>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href="/retail/purchases" className={btnCls}>
              Back to Goods Received Notes
            </Link>
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => {
                setDone(null);
                setLines([]);
                setSupplierName("");
                setSupplierId(null);
              }}
            >
              Receive Another Delivery
            </button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    // Fixed-height work surface on desktop (Dec 1, owner order:
    // "purchase wali screen mn b design thk kro us m b scrolling
    // e h") — the same pattern as the Sale Counter root
    // (CounterApp): the page never scrolls at lg+, the delivery
    // grid scrolls inside its own area.
    <div className="flex min-h-0 flex-col gap-2 lg:h-[calc(100dvh-5.5rem)] lg:overflow-hidden">
      {/* Entry strip (Candela grid entry): PURCHASE badge,
          scan/search with a match dropdown (grows), then the
          supplier + branch selectors, and the Close (✕) at the
          right end. F2 focuses the scan box. */}
      <div
        className="flex flex-wrap items-center gap-2"
        onKeyDown={(e) => handleEnterToNextField(e, () => {})}
      >
        <span
          className="flex shrink-0 items-center gap-2 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-extrabold uppercase tracking-[0.12em] text-amber-300"
          role="status"
          title="The purchase counter is live — a confirmed delivery posts its GRN immediately"
        >
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-400" />
          </span>
          Purchase
        </span>
        <div className="relative min-w-[190px] flex-1">
          <input
            ref={searchRef}
            className={inputCls}
            style={{ marginTop: 0, paddingRight: 44 }}
            type="text"
            autoFocus
            placeholder="Scan barcode or search by name — Enter adds the item"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setDropHighlight(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                e.stopPropagation();
                const delta = e.key === "ArrowDown" ? 1 : -1;
                if (arrowsTargetGrid(dropdownMatches.length === 0)) {
                  // No matches showing: the arrows walk the
                  // delivery grid's selected row instead.
                  stepGridSelection(delta as 1 | -1);
                  return;
                }
                setDropHighlight((h) => {
                  const next = stepIndex(h, delta as 1 | -1, dropdownMatches.length);
                  dropListRef.current
                    ?.querySelector(`[data-drop-idx="${next}"]`)
                    ?.scrollIntoView({ block: "nearest" });
                  return next;
                });
              } else if (e.key === "Enter") {
                void onSearchEnter();
              }
            }}
            data-enter-next="off"
            aria-label="Scan barcode or search by name (press F2 to focus)"
          />
          <kbd
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md border border-line bg-inset px-1.5 py-0.5 text-[11px] font-bold text-muted"
            title="Press F2 anywhere on the counter to jump back to the barcode box"
          >
            F2
          </kbd>
          {dropdownMatches.length > 0 && (
            <div ref={dropListRef} className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-[320px] overflow-y-auto rounded-xl border border-line bg-panel shadow-xl">
              {dropdownMatches.map((p, idx) => {
                const added = lines.some((l) => l.product.id === p.id);
                const highlighted = idx === Math.min(dropHighlight, dropdownMatches.length - 1);
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={added || !p.is_active}
                    data-drop-idx={idx}
                    aria-selected={highlighted}
                    onMouseEnter={() => setDropHighlight(idx)}
                    onClick={() => addAndRefocus(p)}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left transition disabled:opacity-50 ${highlighted ? "bg-inset" : "hover:bg-inset/60"}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[13px] font-medium leading-snug text-ink">
                        {p.name}
                      </span>
                      <span className="block text-[11px] leading-snug text-muted">
                        {p.sku}
                        {p.barcode ? ` · ${p.barcode}` : ""} · cost{" "}
                        {formatPaisa(p.cost_paisa)} per {p.base_unit}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                        added
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-inset text-muted"
                      }`}
                    >
                      {added ? "Added" : "Add"}
                    </span>
                  </button>
                );
              })}
              {matchTotal > dropdownMatches.length && (
                <p className="px-3 py-1.5 text-[11px] text-faint">
                  {matchTotal - dropdownMatches.length} more — keep typing to narrow
                </p>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 text-sm text-muted">
          <span>Supplier</span>
          <div className="relative" style={{ width: 220 }}>
            <input
              className={inputCls}
              style={{ marginTop: 0, width: "100%" }}
              value={supplierName}
              onChange={(e) => {
                setSupplierName(e.target.value);
                setSupplierId(null);
                setSupHighlight(0);
                setSupOpen(true);
              }}
              onFocus={() => setSupOpen(true)}
              onBlur={() => setSupOpen(false)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!supOpen) {
                    setSupOpen(true);
                    return;
                  }
                  if (supplierMatches.length === 0) return;
                  setSupHighlight((h) => {
                    const next =
                      e.key === "ArrowDown"
                        ? Math.min(h + 1, supplierMatches.length - 1)
                        : Math.max(h - 1, 0);
                    supListRef.current
                      ?.querySelector(`[data-supplier-idx="${next}"]`)
                      ?.scrollIntoView({ block: "nearest" });
                    return next;
                  });
                } else if (e.key === "Enter") {
                  if (supOpen && supplierMatches.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    const pick = supplierMatches[supHighlight] ?? supplierMatches[0];
                    if (pick) selectSupplier(pick);
                  }
                } else if (e.key === "Escape") {
                  setSupOpen(false);
                }
              }}
              placeholder="Type a supplier name"
              aria-label="Supplier name"
              role="combobox"
              aria-expanded={supOpen && supplierMatches.length > 0}
              aria-controls="purchase-counter-supplier-list"
            />
            {supOpen && supplierMatches.length > 0 && (
              <div
                ref={supListRef}
                id="purchase-counter-supplier-list"
                className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-56 overflow-y-auto rounded-xl border border-line bg-panel shadow-xl"
              >
                {supplierMatches.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    data-supplier-idx={idx}
                    aria-selected={idx === supHighlight}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      selectSupplier(s);
                    }}
                    onMouseEnter={() => setSupHighlight(idx)}
                    className={`flex w-full items-center px-3 py-2 text-left transition ${
                      idx === supHighlight ? "bg-inset" : "hover:bg-inset/60"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-semibold leading-snug text-ink">
                        {s.name}
                      </span>
                      <span className="block truncate text-[11px] leading-snug text-muted">
                        {s.phone ? s.phone : "No phone"}
                        {s.address ? ` · ${s.address}` : ""}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {branches.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-muted">
            Branch
            <select
              className={inputCls}
              style={{ marginTop: 0, width: 190 }}
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            >
              <option value="">No specific branch</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* Close (✕) — the screen's one clear exit (owner Dec 2:
            "ye screen close krny k otion ni h ... arrow py click
            krny pr stock page pr pohnch jta"). The old navy ← hard
            link dumped him on Stock; the purchase flow belongs to
            the Goods Received Note list, so Close returns there. */}
        <DialogCloseButton
          onClose={() => router.push("/retail/purchases")}
          label="Close — back to Goods Received Notes"
        />
      </div>

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {draftWarning && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{draftWarning}</span>
          <button type="button" onClick={() => setDraftWarning(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}

      {/* Delivery grid — one row per added item, editable in the
          row (Candela GRN entry). The grid scrolls internally;
          the page never does. */}
      <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-line bg-panel shadow-lg">
        <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-2 px-3.5 pt-3">
          <h2 className="text-[13px] font-semibold text-ink">Current Delivery</h2>
          <span className="text-[11px] text-muted">
            Supplier:{" "}
            <strong className="text-ink2">{supplierName.trim() || "—"}</strong>
            {" · "}
            <Link href="/retail/stock/receive" className="underline underline-offset-2 hover:text-ink">
              Use the step-by-step wizard instead
            </Link>
          </span>
        </div>

        <div
          ref={gridRef}
          className="mt-2 max-h-[55vh] min-h-0 flex-1 overflow-x-auto px-2 pb-2 lg:max-h-none"
          onKeyDown={(e) => {
            handleEnterToNextField(e, () => {});
            // Arrows walk the selected row when they are not
            // busy inside a field (a number field keeps its
            // own native arrow stepping).
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              const tag = (e.target as HTMLElement)?.tagName ?? "";
              if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
              e.preventDefault();
              stepGridSelection(e.key === "ArrowDown" ? 1 : -1);
            }
          }}
        >
          <div className="min-w-[980px]">
            {/* Header row — sticky so column names stay visible
                while the rows scroll. */}
            <div
              className={`sticky top-0 z-10 grid ${GRID_COLS} items-center gap-2 rounded-lg bg-inset/80 px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted`}
            >
              <span>#</span>
              <span>Item</span>
              <span>Qty</span>
              <span>Cost (Rs)</span>
              <span>Batch No.</span>
              <span>MFG Date</span>
              <span>Expiry Date (optional)</span>
              <span className="text-right">Line Total</span>
              <span aria-hidden />
            </div>

            {catalogTotal === null ? (
              <p className="px-2 py-8 text-[13px] text-muted">Loading products…</p>
            ) : catalogTotal === 0 ? (
              <div className="px-2 pt-3">
                <EmptyNote>
                  No products are available yet. Add products in the Retail Catalog first.
                </EmptyNote>
              </div>
            ) : lines.length === 0 ? (
              <p className="px-2 py-8 text-center text-[13px] text-muted">
                No items yet. Scan a barcode or search above — the item lands here as a row.
              </p>
            ) : (
              lines.map((l, i) => (
                <div
                  key={l.product.id}
                  data-line-id={l.product.id}
                  aria-selected={l.product.id === selectedLineId}
                  onClick={() => setSelectedLineId(l.product.id)}
                  className={`grid ${GRID_COLS} items-center gap-2 border-b border-line/60 px-2 py-1.5 ${
                    l.product.id === selectedLineId ? "rounded-lg bg-inset/70" : ""
                  }`}
                >
                  <span className="tnum text-[12px] text-faint">{i + 1}</span>
                  <span className="min-w-0">
                    <span className="block break-words text-[13px] font-medium leading-snug text-ink">
                      {l.product.name}
                    </span>
                    <span className="block text-[11px] leading-snug text-faint">
                      {l.product.sku} · counted in {l.product.base_unit}
                    </span>
                  </span>
                  <span className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Decrease quantity"
                      className="h-8 w-8 shrink-0 rounded-lg border border-line bg-panel text-sm font-bold text-ink"
                      onClick={() => {
                        setSelectedLineId(l.product.id);
                        updateLine(l.product.id, { qty: qtyAfterStep(l.qty, -1) });
                      }}
                    >
                      −
                    </button>
                    <input
                      className={`${cellInputCls} text-center`}
                      type="number"
                      min="0"
                      step="0.001"
                      value={l.qty}
                      onChange={(e) => updateLine(l.product.id, { qty: Number(e.target.value) })}
                      aria-label={`Quantity (${l.product.base_unit})`}
                    />
                    <button
                      type="button"
                      aria-label="Increase quantity"
                      className="h-8 w-8 shrink-0 rounded-lg border border-line bg-panel text-sm font-bold text-ink"
                      onClick={() => {
                        setSelectedLineId(l.product.id);
                        updateLine(l.product.id, { qty: qtyAfterStep(l.qty, 1) });
                      }}
                    >
                      +
                    </button>
                  </span>
                  <input
                    className={cellInputCls}
                    type="number"
                    min="0"
                    step="0.01"
                    value={l.costRupees}
                    onChange={(e) => updateLine(l.product.id, { costRupees: e.target.value })}
                    aria-label={`Cost per ${l.product.base_unit} (Rs)`}
                  />
                  <input
                    className={cellInputCls}
                    value={l.batchNo}
                    onChange={(e) => updateLine(l.product.id, { batchNo: e.target.value })}
                    placeholder="e.g. B-2026-10"
                    aria-label="Batch number (optional)"
                  />
                  <input
                    className={cellInputCls}
                    type="date"
                    value={l.mfgDate}
                    onChange={(e) => updateLine(l.product.id, { mfgDate: e.target.value })}
                    aria-label="MFG date"
                  />
                  <input
                    className={cellInputCls}
                    type="date"
                    value={l.expiryDate}
                    onChange={(e) => updateLine(l.product.id, { expiryDate: e.target.value })}
                    aria-label="Expiry date (optional)"
                  />
                  <span className="tnum text-right text-[13px] font-semibold text-ink">
                    {formatPaisa(lineTotal(l))}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${l.product.name}`}
                    title="Remove"
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-panel text-sm font-bold text-muted transition hover:text-ink"
                    onClick={() => setLines((cur) => cur.filter((x) => x.product.id !== l.product.id))}
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Totals + Confirm — pinned at the bottom of the grid
            panel, always visible (Dec 1 redesign). */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-3.5 py-2.5">
          <span className="tnum text-[12px] font-semibold text-muted">
            {lines.length} {lines.length === 1 ? "item" : "items"} · {totalUnits}{" "}
            {totalUnits === 1 ? "unit" : "units"}
          </span>
          <span className="flex items-baseline gap-2">
            <span className="text-[13px] font-bold text-ink">Total Cost</span>
            <span className="tnum font-display text-lg font-extrabold tracking-tight text-ink">
              {formatPaisa(grandTotal)}
            </span>
          </span>
          <span className="min-w-0 flex-1 text-[11px] text-muted">
            Confirming creates the GRN and receives it immediately — the stock is added at once.
          </span>
          <button
            type="button"
            className={btnCls}
            disabled={lines.length === 0 || busy}
            onClick={() => void confirmAndReceive()}
          >
            {busy ? "Receiving…" : "Confirm & Receive Stock"}
          </button>
        </div>
      </div>
    </div>
  );
}
