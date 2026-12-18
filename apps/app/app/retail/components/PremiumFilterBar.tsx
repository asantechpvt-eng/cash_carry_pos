"use client";

// Premium filter bar — ONE shared filter component for every retail
// surface (owner Dec 7, 2026: Nimbus-style filters everywhere, but
// BETTER than Nimbus — design + functionality both).
//
// Nimbus has plain From/To boxes, a type-the-code item box (or F1),
// a customer code/name/phone box, a supplier dropdown, a department
// dropdown, Apply toggles and Download/Generate buttons. This bar
// keeps that structure and improves it:
//   - one-click quick ranges (Today / Yesterday / Last 7 days /
//     This month) — Nimbus needs two date picks for every range;
//   - searchable pickers (type code, name, SKU or barcode —
//     substring, not exact code) with arrow keys + Enter, Esc to
//     close, F1 opens the item list — Nimbus only takes an exact code;
//   - picked values show as chips (name + code/phone) with a clear
//     button, so the active filter is always visible — Nimbus shows
//     a bare code in a box;
//   - no "Apply filter" toggles to forget: picking IS the filter,
//     clearing removes it; most filters apply instantly;
//   - live result count + active-filter chips with one-tap remove;
//   - the same bar, brand and behaviour on every screen (Stock,
//     Movement, Sales, Reports, Ledgers, Expenses, Products,
//     Purchases) — Nimbus re-implements its filters per report.
// Simple English labels only; no Roman Urdu anywhere. Light + dark
// via the shared tokens (bg-panel, border-line, text-ink, ...).
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { apiGet } from "@/lib/client";
import { currentShiftDate } from "@/lib/retail-shift-time";

// ---------------------------------------------------------------------------
// Dates (Asia/Karachi, same rule as the rest of the app)
// ---------------------------------------------------------------------------

export function karachiToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Shift date (07:00-03:00, owner Dec 10): after midnight up to
 *  03:00 still belongs to yesterday's shift. Presets use this so
 *  Today/Yesterday/This month match the server's shift bucketing. */
export function shiftToday(): string {
  return currentShiftDate();
}

export function karachiMonthRange(): { from: string; to: string } {
  const to = shiftToday();
  return { from: `${to.slice(0, 8)}01`, to };
}

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type QuickRangeKey = "today" | "yesterday" | "last7" | "thisMonth";

export const QUICK_RANGES: { key: QuickRangeKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "last7", label: "Last 7 days" },
  { key: "thisMonth", label: "This month" },
];

export function quickRange(key: QuickRangeKey): { from: string; to: string } {
  const today = shiftToday();
  switch (key) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const y = shiftDays(today, -1);
      return { from: y, to: y };
    }
    case "last7":
      return { from: shiftDays(today, -6), to: today };
    case "thisMonth":
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

export function matchQuickRange(range: { from: string; to: string }): QuickRangeKey | null {
  for (const q of QUICK_RANGES) {
    const r = quickRange(q.key);
    if (r.from === range.from && r.to === range.to) return q.key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// List hooks (cached per mount; the lists are small)
// ---------------------------------------------------------------------------

export interface PickerOption {
  id: string;
  label: string;
  sub?: string;
}

export function useRetailProducts(): PickerOption[] | null {
  const [options, setOptions] = useState<PickerOption[] | null>(null);
  useEffect(() => {
    let live = true;
    // (speed-46810, owner Dec 8) The pickers only need id/name/sku:
    // the full counter catalog (~30 MB at 46,810 products) used to
    // download on every screen that mounts a picker. picker=1
    // returns the light rows; the picker still filters them
    // client-side, exactly as before.
    apiGet<{ products: { id: string; name: string; sku: string }[] }>("/api/retail/counter?picker=1")
      .then((r) => {
        if (live) {
          setOptions(
            (r.products ?? []).map((p) => ({ id: p.id, label: p.name, sub: p.sku })),
          );
        }
      })
      .catch(() => {
        if (live) setOptions([]);
      });
    return () => {
      live = false;
    };
  }, []);
  return options;
}

/** (speed round 2, owner Dec 8 "Hr ak ak tab foran khulni chaye")
 *  Server-side product search for pickers: typing queries the
 *  counter picker slice (top 50 by name/SKU/barcode) instead of
 *  downloading id/name/sku for all 46,817 products on every screen
 *  that mounts a picker. Empty text = first 50. */
export function useRetailProductSearch(): (
  q: string,
) => Promise<PickerOption[]> {
  return useCallback(async (q: string) => {
    const query = q.trim();
    const path = query
      ? `/api/retail/counter?picker=1&q=${encodeURIComponent(query)}`
      : "/api/retail/counter?picker=1&limit=50";
    try {
      const r = await apiGet<{ products: { id: string; name: string; sku: string }[] }>(path);
      return (r.products ?? []).map((p) => ({ id: p.id, label: p.name, sub: p.sku }));
    } catch {
      return [];
    }
  }, []);
}

export function useRetailCustomers(): PickerOption[] | null {
  const [options, setOptions] = useState<PickerOption[] | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<{ customers: { id: string; name: string; phone: string }[] }>("/api/retail/credit")
      .then((r) => {
        if (live) {
          setOptions(
            (r.customers ?? []).map((c) => ({ id: c.id, label: c.name, sub: c.phone })),
          );
        }
      })
      .catch(() => {
        if (live) setOptions([]);
      });
    return () => {
      live = false;
    };
  }, []);
  return options;
}

export function useRetailSuppliers(): PickerOption[] | null {
  const [options, setOptions] = useState<PickerOption[] | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<{ suppliers: { id: string; name: string }[] }>("/api/retail/suppliers")
      .then((r) => {
        if (live) setOptions((r.suppliers ?? []).map((s) => ({ id: s.id, label: s.name })));
      })
      .catch(() => {
        if (live) setOptions([]);
      });
    return () => {
      live = false;
    };
  }, []);
  return options;
}

export function useRetailDepartments(): PickerOption[] | null {
  const [options, setOptions] = useState<PickerOption[] | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<{ departments: { id: string; name: string }[] }>("/api/retail/departments")
      .then((r) => {
        if (live) {
          setOptions((r.departments ?? []).map((d) => ({ id: d.id, label: d.name })));
        }
      })
      .catch(() => {
        if (live) setOptions([]);
      });
    return () => {
      live = false;
    };
  }, []);
  return options;
}

// Category list (owner Dec 8, 2026: category filter + counts on
// the Products list and Stock). GET /api/retail/categories is the
// one source of truth — the same GROUP BY the Categories page
// renders — so the counts can never disagree with it. One fetch
// serves both the searchable picker (options: label + "N products"
// sub-line) and the top chip bar (rows: raw counts, sorted
// biggest-first with Uncategorised last; total = all categories
// summed). The option/row id is the raw category name ("" =
// uncategorised). Best-effort like the other hooks: a 403 (no
// categories module) just hides the picker and the bar.
export interface RetailCategoryList {
  options: PickerOption[];
  rows: { id: string; label: string; count: number }[];
  total: number;
}

export function useRetailCategories(): RetailCategoryList | null {
  const [list, setList] = useState<RetailCategoryList | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<{
      categories: { category: string; label: string; product_count: number }[];
    }>("/api/retail/categories")
      .then((r) => {
        if (!live) return;
        const rows = (r.categories ?? [])
          .map((c) => ({ id: c.category, label: c.label, count: c.product_count }))
          .sort((a, b) =>
            a.id === ""
              ? 1
              : b.id === ""
                ? -1
                : b.count - a.count || a.label.localeCompare(b.label),
          );
        setList({
          options: rows.map((c) => ({
            id: c.id,
            label: c.label,
            sub: `${c.count} product${c.count === 1 ? "" : "s"}`,
          })),
          rows,
          total: rows.reduce((sum, c) => sum + c.count, 0),
        });
      })
      .catch(() => {
        if (live) setList({ options: [], rows: [], total: 0 });
      });
    return () => {
      live = false;
    };
  }, []);
  return list;
}

// Top category chip bar (owner Dec 8, 2026: "upar ak choti bar"
// — one slim line, minimal scrolling). "All (N)" first, then one
// chip per category with its count; the bar scrolls horizontally
// inside itself, so the page never grows taller. Clicking a chip
// picks that category; clicking the active one again clears back
// to All. The searchable picker (FilterPicker) stays the way to
// reach any of 177 categories by typing — both drive the same
// filter value.
export function CategoryChipBar({
  list,
  value,
  onPick,
  onClear,
}: {
  list: RetailCategoryList | null;
  value: string | null;
  onPick: (category: string) => void;
  onClear: () => void;
}) {
  if (!list || list.rows.length === 0) return null;
  const chipCls = (active: boolean) =>
    active
      ? "rounded-full bg-grad-primary px-3 py-1 text-xs font-semibold whitespace-nowrap text-white shadow ring-1 ring-inset ring-white/15 transition active:scale-[0.97]"
      : "rounded-full border border-line bg-panel px-3 py-1 text-xs font-semibold whitespace-nowrap text-muted transition hover:text-ink active:scale-[0.97]";
  return (
    <div
      className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
      role="group"
      aria-label="Filter by category"
    >
      <button
        type="button"
        onClick={onClear}
        aria-pressed={value === null}
        className={chipCls(value === null)}
      >
        All ({list.total})
      </button>
      {list.rows.map((c) => (
        <button
          key={c.id === "" ? "__uncategorised__" : c.id}
          type="button"
          onClick={() => (value === c.id ? onClear() : onPick(c.id))}
          aria-pressed={value === c.id}
          className={chipCls(value === c.id)}
        >
          {c.label} ({c.count})
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Picker — searchable dropdown. Type to filter, arrows + Enter to pick,
// Esc to close. F1 opens the list (item picker, Nimbus parity — but
// with substring search on code/name/SKU, not an exact code).
// ---------------------------------------------------------------------------

export function FilterPicker({
  label,
  placeholder,
  options,
  searchOptions,
  value,
  onPick,
  onClear,
  f1Opens = false,
  ariaLabel,
}: {
  label: string;
  placeholder: string;
  options: PickerOption[] | null;
  /** (speed round 2) Async server search; when set, typing fetches
   *  matching options instead of filtering a downloaded list. */
  searchOptions?: (q: string) => Promise<PickerOption[]>;
  value: PickerOption | null;
  onPick: (option: PickerOption) => void;
  onClear: () => void;
  f1Opens?: boolean;
  ariaLabel?: string;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  // Dropdown anchor (fixed position in the viewport). The list is
  // rendered through a portal to document.body — see below.
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const [anchor, setAnchor] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);

  const updateAnchor = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const listH = 264; // max-h-64 + margin
    const spaceBelow = window.innerHeight - r.bottom;
    const openUp = spaceBelow < 180 && r.top > listH;
    setAnchor(
      openUp
        ? { bottom: window.innerHeight - r.top + 4, left: r.left, width: r.width }
        : { top: r.bottom + 4, left: r.left, width: r.width },
    );
  }, []);

  // Keep the portal list glued to the input while it is open (page
  // scroll, window resize, layout shifts).
  useEffect(() => {
    if (!open) return;
    updateAnchor();
    window.addEventListener("scroll", updateAnchor, true);
    window.addEventListener("resize", updateAnchor);
    return () => {
      window.removeEventListener("scroll", updateAnchor, true);
      window.removeEventListener("resize", updateAnchor);
    };
  }, [open, updateAnchor]);

  // Keep the highlighted row visible inside the list while arrowing.
  useEffect(() => {
    if (!open) return;
    const el = dropdownRef.current?.querySelector<HTMLElement>("[data-highlight='true']");
    el?.scrollIntoView({ block: "nearest" });
  }, [highlight, open]);

  const [remoteOptions, setRemoteOptions] = useState<PickerOption[]>([]);
  useEffect(() => {
    if (!searchOptions || !open) return;
    let live = true;
    const t = setTimeout(() => {
      void searchOptions(text).then((rows) => {
        if (live) setRemoteOptions(rows);
      });
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [searchOptions, open, text]);

  const matches = useMemo(() => {
    if (searchOptions) return remoteOptions.slice(0, 8);
    if (!options) return [];
    const needle = text.trim().toLowerCase();
    if (!needle) return options.slice(0, 8);
    return options
      .filter(
        (o) =>
          o.label.toLowerCase().includes(needle) ||
          (o.sub ?? "").toLowerCase().includes(needle),
      )
      .slice(0, 8);
  }, [options, text, searchOptions, remoteOptions]);

  useEffect(() => {
    setHighlight(0);
  }, [text]);

  // Close on outside click (the list lives in a portal, so it is
  // outside boxRef — check both).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (boxRef.current && boxRef.current.contains(t)) return;
      if (dropdownRef.current && dropdownRef.current.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open ]);

  const pick = useCallback(
    (o: PickerOption) => {
      onPick(o);
      setText("");
      setOpen(false);
      inputRef.current?.blur();
    },
    [onPick],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "F1") {
      e.preventDefault();
      setOpen(true);
      inputRef.current?.focus();
      return;
    }
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setHighlight((h) => Math.min(h + 1, Math.max(0, matches.length - 1)));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const m = matches[highlight];
      if (m) pick(m);
    }
  };

  // F1 anywhere in the picker box opens the list.
  const onBoxKeyDown = (e: React.KeyboardEvent) => {
    if (f1Opens && e.key === "F1") {
      e.preventDefault();
      setOpen(true);
      inputRef.current?.focus();
    }
  };

  return (
    <div ref={boxRef} onKeyDown={onBoxKeyDown} className="relative min-w-0 flex-1 @md:col-span-2">
      <label className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
        {label}
        {value ? (
          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-grad-primary px-2 py-0.5 text-[11px] font-semibold normal-case tracking-normal text-white">
            {value.label}
            {value.sub ? <span className="opacity-80">· {value.sub}</span> : null}
            <button
              type="button"
              aria-label={`Clear ${label} filter`}
              title="Clear"
              onClick={onClear}
              className="ml-0.5 rounded-full px-1 leading-none hover:bg-white/20"
            >
              ×
            </button>
          </span>
        ) : null}
      </label>
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className={filterFieldCls}
        placeholder={value ? `Change ${label.toLowerCase()}…` : placeholder}
        aria-label={ariaLabel ?? label}
        autoComplete="off"
      />
      {/* The dropdown list is rendered through a portal to
          document.body (fixed position, anchored to the input).
          It used to be an absolute child of the picker, so every
          overflow-hidden ancestor clipped it — the PremiumFilterBar
          card shell (overflow-hidden for its rounded gradient edge)
          cut the list off at the card's bottom edge and only the
          first row showed (owner Dec 7: "dropdown nechy chupa hua
          h"). In the portal nothing can clip it; it flips upward
          when there is no room below. */}
      {open &&
        typeof document !== "undefined" &&
        anchor &&
        createPortal(
          <div
            ref={dropdownRef}
            role="listbox"
            aria-label={ariaLabel ?? label}
            className="fixed z-[90] max-h-64 overflow-auto rounded-xl border border-line bg-panel shadow-lg"
            style={{
              top: anchor.top,
              bottom: anchor.bottom,
              left: anchor.left,
              width: anchor.width,
            }}
          >
            {options === null ? (
              <p className="px-3 py-2 text-sm text-muted">Loading…</p>
            ) : matches.length === 0 ? (
              <p className="px-3 py-2 text-sm text-muted">
                No match for “{text.trim()}”. Try a shorter word.
              </p>
            ) : (
              matches.map((o, i) => (
                <button
                  key={o.id}
                  type="button"
                  role="option"
                  aria-selected={i === highlight}
                  data-highlight={i === highlight ? "true" : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(o);
                  }}
                  onMouseEnter={() => setHighlight(i)}
                  className={`block w-full px-3 py-2 text-left text-sm ${
                    i === highlight ? "bg-raised text-ink" : "text-ink2"
                  }`}
                >
                  <span className="font-medium">{o.label}</span>
                  {o.sub ? <span className="ml-2 text-xs text-muted">{o.sub}</span> : null}
                </button>
              ))
            )}
            {f1Opens && (
              <p className="border-t border-line px-3 py-1.5 text-[11px] text-faint">
                Tip: press F1 to open this list, ↑ ↓ to move, Enter to pick.
              </p>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Date range — From/To + one-click quick ranges.
// ---------------------------------------------------------------------------

export function FilterDateRange({
  range,
  onChange,
  showQuick = true,
  onAllTime,
  allTimeActive = false,
  extraChips,
}: {
  range: { from: string; to: string };
  onChange: (range: { from: string; to: string }) => void;
  showQuick?: boolean;
  /** Owner Dec 14, 2026: "All time" is a chip in the chips row,
   *  never a big empty button column in the fields row. */
  onAllTime?: () => void;
  allTimeActive?: boolean;
  /** Screen-specific range chips in the same row (owner Dec 17,
   *  2026 date filter: Purchases keeps its "This year" view,
   *  Top Selling its "Last 30/90 days" — one chips row, never a
   *  second date control elsewhere on the page). */
  extraChips?: {
    key: string;
    label: string;
    active: boolean;
    onClick: () => void;
  }[];
}) {
  const active = allTimeActive ? null : matchQuickRange(range);
  const chipCls = (on: boolean) =>
    `rounded-full px-2.5 py-1 text-[11px] font-semibold leading-tight transition ${
      on
        ? "bg-grad-primary text-white"
        : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
    }`;
  return (
    <>
      {showQuick && (
        <div
          className="order-first col-span-full flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Quick date ranges"
        >
          {QUICK_RANGES.map((q) => (
            <button
              key={q.key}
              type="button"
              aria-pressed={active === q.key}
              onClick={() => onChange(quickRange(q.key))}
              className={chipCls(active === q.key)}
            >
              {q.label}
            </button>
          ))}
          {(extraChips ?? []).map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={c.active}
              onClick={c.onClick}
              className={chipCls(c.active)}
            >
              {c.label}
            </button>
          ))}
          {onAllTime && (
            <button
              type="button"
              aria-pressed={allTimeActive}
              onClick={onAllTime}
              className={chipCls(allTimeActive)}
            >
              All time
            </button>
          )}
        </div>
      )}
      <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
        From
        <input
          type="date"
          className={filterFieldCls}
          value={range.from}
          onChange={(e) => onChange({ ...range, from: e.target.value })}
          aria-label="From date"
        />
      </label>
      <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
        To
        <input
          type="date"
          className={filterFieldCls}
          value={range.to}
          onChange={(e) => onChange({ ...range, to: e.target.value })}
          aria-label="To date"
        />
      </label>
    </>
  );
}

// ---------------------------------------------------------------------------
// Labelled select (department / status / category / movement kind).
// ---------------------------------------------------------------------------

export function FilterSelect({
  label,
  value,
  onChange,
  options,
  groups,
  ariaLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options?: { value: string; label: string }[];
  // Grouped options (Custom Report Builder "Report type", owner
  // Dec 7, 2026): options render under an <optgroup> heading.
  groups?: { label: string; options: { value: string; label: string }[] }[];
  ariaLabel?: string;
}) {
  return (
    <label className="block min-w-0 flex-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
      {label}
      <select
        className={filterFieldCls}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={ariaLabel ?? label}
      >
        {groups
          ? groups.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ))
          : (options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
      </select>
    </label>
  );
}

/** Aligned filter grid (owner Dec 13, 2026: filter layout over-spaced,
 *  From/To stacked far left with huge empty space). Container-width
 *  columns so the card fits sidebar-open and closed alike: fields
 *  line up in even columns, date range / search pickers span two,
 *  no wrap scatter at any width. Parent card carries @container. */
export const filterGridCls =
  "grid grid-cols-1 items-end gap-x-2.5 gap-y-2 @md:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @6xl:grid-cols-6";

/** Compact premium filter field (owner Dec 19, 2026: report filter
 *  fields unprofessional, over-spaced, second row far from the
 *  first). One height for every filter input/select/picker so the
 *  columns line up; the .premium-filter CSS scope also compacts
 *  extra fields sections pass in with the shared input class. */
export const filterFieldCls =
  "mt-1 h-9 w-full rounded-lg border border-line bg-inset px-2.5 py-1.5 text-sm text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";

/** Compact ghost button for filter headers (Clear all / PDF /
 *  Excel) — same height as the fields, no tall empty button. */
export const filterGhostBtnCls =
  "inline-flex h-9 items-center rounded-lg border border-line bg-panel px-3 text-[13px] font-medium text-ink2 shadow-sm transition duration-200 brand-ghost-hover hover:bg-raised hover:text-ink active:scale-[0.98]";

// ---------------------------------------------------------------------------
// The bar itself — premium card shell: gradient accent edge, fields,
// Clear all, live result count, active-filter chips.
// ---------------------------------------------------------------------------

export function PremiumFilterBar({
  title,
  onClear,
  hasActiveFilters,
  resultText,
  activeChips,
  actions,
  // Collapse (owner Dec 7, 2026: collapse where needed, so the page
  // stays clean and the list fits without scrolling). The bar starts
  // collapsed on long pages (pass defaultCollapsed) and always
  // expands with one click; active-filter chips stay visible even
  // when collapsed, so the filter is never hidden.
  defaultCollapsed = false,
  children,
}: {
  title: string;
  onClear?: () => void;
  hasActiveFilters: boolean;
  resultText?: string;
  activeChips?: { key: string; label: string; onRemove: () => void }[];
  actions?: ReactNode;
  defaultCollapsed?: boolean;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  return (
    <div className="premium-filter no-print @container overflow-hidden rounded-xl border border-line bg-panel shadow-sm">
      <div className="h-0.5 bg-grad-primary" aria-hidden />
      <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          {/* Whole title row toggles the filter (owner Dec 19,
              2026: collapse on every report filter, less space) —
              one clear tap target, chevron in a brand circle. */}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Expand ${title}` : `Collapse ${title}`}
            onClick={() => setCollapsed((c) => !c)}
            className="inline-flex items-center gap-2 rounded-lg py-0.5 pr-1 text-left transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
          >
            <span
              aria-hidden
              className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-grad-primary text-[9px] leading-none text-white shadow-sm"
            >
              <span
                className={`inline-block transition-transform duration-200 ${collapsed ? "" : "rotate-90"}`}
              >
                ▶
              </span>
            </span>
            <span className="text-sm font-semibold leading-tight text-ink">{title}</span>
            {collapsed && (
              <span className="text-[11px] font-medium leading-tight text-faint">
                Tap to open
              </span>
            )}
          </button>
          {resultText ? (
            <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold leading-tight text-emerald-300">
              {resultText}
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-1.5">
            {actions}
            {onClear && hasActiveFilters && (
              <button type="button" onClick={onClear} className={filterGhostBtnCls}>
                Clear all
              </button>
            )}
          </span>
        </div>
        {!collapsed && <div className={filterGridCls}>{children}</div>}
        {activeChips && activeChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
            <span className="text-xs text-muted">Filtered by:</span>
            {activeChips.map((c) => (
              <span
                key={c.key}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-300"
              >
                {c.label}
                <button
                  type="button"
                  aria-label={`Remove filter ${c.label}`}
                  onClick={c.onRemove}
                  className="rounded-full px-1 leading-none hover:bg-emerald-500/20"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
