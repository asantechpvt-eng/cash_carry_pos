"use client";

// The ONE shared searchable ingredient picker (Train 39, gap G4) —
// replaces the native 111-name <select> the demand form, recipe
// editor and friends all used. Type to filter (the pure filter is
// lib/ingredient-picker.ts); every row shows the ingredient's
// section colour dot (the canonical palette, lib/section-colors.ts
// — the same colour the section boxes use), its whole name and,
// where the surface has the figure, how much is on hand.
//
// Interaction notes: the panel is anchored under the field and
// closes on outside pointer-down or Escape; picking a row uses
// onMouseDown + preventDefault (the till customer picker's lesson —
// a slow press must never lose the click to a blur-close race).
// Rows are ≥44px and names wrap whole, never truncated.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  filterIngredientOptions,
  type IngredientPickerOption,
} from "@/lib/ingredient-picker";
import { sectionColorFor } from "@/lib/section-colors";
import { baseUnitOfEntry } from "@/lib/unit-entry";
import { formatStockQtyText } from "@/lib/stock-format";
import { inputCls } from "./ui";

export type { IngredientPickerOption };

export default function IngredientPicker({
  options,
  value,
  onChange,
  placeholder = "Pick an ingredient…",
  disabled = false,
  onCreateNew,
  createLabel = "+ New ingredient…",
  showUrduName = false,
}: {
  options: IngredientPickerOption[];
  /** The selected ingredient id, "" for none. */
  value: string;
  onChange: (ingredientId: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Urdu names (079, gap G13): staff-facing hosts (demand forms,
   *  My Section) pass this so an ingredient's Urdu name shows
   *  UNDER its English name — the design keeps owner/manager
   *  views unchanged, so the recipe editor and PO hosts leave it
   *  off. Search matches the Urdu name either way. */
  showUrduName?: boolean;
  /** Inline create shortcut (owner order, Oct 23, 2026): when the
   * host passes this, a pinned "+ New ingredient…" row sits at the
   * bottom of the panel and fires it. Hosts opt in ONLY where their
   * role already holds ingredient-create permission (the recipe
   * editor — owner/supervisor). Catalogue-only hosts (demand forms,
   * My Section) never pass it, so no create affordance ever appears
   * there — the golden rule (a purchaser/section staffer never
   * creates ingredients) is enforced by absence, not by hiding. */
  onCreateNew?: () => void;
  createLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = options.find((o) => o.id === value) ?? null;
  const filtered = useMemo(
    () => filterIngredientOptions(options, query),
    [options, query],
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const t = setTimeout(() => searchRef.current?.focus(), 0);
    function onDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open ]);

  function pick(id: string) {
    onChange(id);
    setOpen(false);
  }

  let lastGroup: string | null | undefined;
  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`${inputCls} flex min-h-11 items-center gap-2 text-left disabled:opacity-50`}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {selected ? (
          <>
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{
                backgroundColor: sectionColorFor({
                  id: selected.sectionId,
                  name: selected.sectionName,
                }).accent,
              }}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{selected.name}</span>
              {showUrduName && selected.nameUr && (
                <span className="block text-xs font-normal text-faint">
                  {selected.nameUr}
                </span>
              )}
            </span>
          </>
        ) : (
          <span className="min-w-0 flex-1 text-faint">{placeholder}</span>
        )}
        <span className="shrink-0 text-faint" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-xl border border-line bg-panel shadow-xl">
          <div className="border-b border-line p-2">
            <input
              ref={searchRef}
              className={`${inputCls} min-h-11`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (filtered[0]) pick(filtered[0].id);
                }
              }}
              placeholder="Search ingredients…"
              aria-label="Search ingredients"
            />
          </div>
          <ul className="max-h-72 overflow-y-auto py-1" role="listbox">
            {filtered.length === 0 && (
              <li className="px-3 py-3 text-sm text-muted">
                No ingredient matches “{query}”.
              </li>
            )}
            {filtered.map((o) => {
              const heading =
                o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group;
              const color = sectionColorFor({
                id: o.sectionId,
                name: o.sectionName,
              });
              return (
                <li key={o.id}>
                  {heading && (
                    <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">
                      {heading}
                    </p>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={o.id === value}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(o.id)}
                    className={`flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-raised/60 ${
                      o.id === value ? "bg-raised/40" : ""
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color.accent }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium leading-snug text-ink">
                        {o.name}
                      </span>
                      {showUrduName && o.nameUr && (
                        <span className="block text-xs leading-snug text-muted">
                          {o.nameUr}
                        </span>
                      )}
                      {o.sectionName && (
                        <span className="block text-xs text-faint">
                          {o.sectionName}
                        </span>
                      )}
                    </span>
                    {o.stockQty !== null && o.stockQty !== undefined && (
                      <span
                        className={`shrink-0 text-xs ${
                          o.stockQty <= 0 ? "font-semibold text-red-300" : "text-muted"
                        }`}
                      >
                        {o.stockQty <= 0
                          ? "out of stock"
                          : `${formatStockQtyText(o.stockQty, baseUnitOfEntry(o.unit))} in stock`}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {onCreateNew && (
            <div className="border-t border-line p-1">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setOpen(false);
                  onCreateNew();
                }}
                className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left font-semibold text-ink transition hover:bg-raised/60"
              >
                {createLabel}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
