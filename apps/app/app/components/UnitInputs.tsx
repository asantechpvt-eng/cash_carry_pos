"use client";

// Unit switchers for quantity + rate entry (Train 39, gap G3) —
// the owner's UNIT-CHOICE RULE (Oct 21, 2026): the unit is the
// user's choice (grams or kg, ml or L, purchase pack where the
// ingredient has one) and the value is free — 800 g and 0.8 kg
// are the same entry. All conversion math lives in the pure
// lib/unit-entry.ts on top of lib/inventory-custom.ts; these are
// thin controlled inputs. Switching the unit CONVERTS the typed
// value (800 g → 0.8 kg) so the amount never jumps under the
// user's fingers. When an ingredient offers only one mode, no
// switcher renders — just the unit word, exactly as before.

import {
  baseQtyToEntered,
  baseUnitOfEntry,
  enteredQtyToBase,
  enteredRateToMilliPaisa,
  milliPaisaToEnteredRate,
  qtyModesFor,
  rateModesFor,
  trimQty,
  type QtyMode,
  type RateMode,
  type UnitEntryIngredient,
} from "@/lib/unit-entry";
import { inputCls } from "./ui";

export type { QtyMode, RateMode, UnitEntryIngredient };
export {
  baseQtyToEntered,
  enteredQtyToBase,
  enteredRateToMilliPaisa,
  milliPaisaToEnteredRate,
  trimQty,
};

function ModeSelect({
  modes,
  mode,
  onMode,
  ariaLabel,
}: {
  modes: { mode: string; label: string }[];
  mode: string;
  onMode: (mode: string) => void;
  ariaLabel: string;
}) {
  if (modes.length <= 1) {
    return (
      <span className="flex shrink-0 items-center px-1 text-sm text-muted">
        {modes[0]?.label ?? ""}
      </span>
    );
  }
  return (
    <select
      className="min-h-11 shrink-0 rounded-xl border border-line bg-inset px-2 py-2.5 text-base text-ink outline-none field-focus focus:ring-2"
      value={mode}
      onChange={(e) => onMode(e.target.value)}
      aria-label={ariaLabel}
    >
      {modes.map((m) => (
        <option key={m.mode} value={m.mode}>
          {m.label}
        </option>
      ))}
    </select>
  );
}

/** A quantity input with its [g | kg | pack] switcher. `value` is
 *  the typed string, `mode` the chosen unit — the parent converts
 *  with enteredQtyToBase at submit time. Under the input a live
 *  plain line states the entry in stock (base) units — "= 800 g" —
 *  the same line the count detail and purchase forms already show
 *  by hand, so a typed quantity can be matched against the paper
 *  bill before saving (Audit v2 #5: demand create/adjust/receive
 *  and warehouse stock count converted silently). The line shows
 *  for ANY finite typed value, base mode included: a bare "800"
 *  in base mode is exactly the ambiguity the audit caught ("cut
 *  to 800" — 800 what?), and "= 800 g in stock units" answers
 *  it. Forms that already render their own equivalent line pass
 *  hideLiveLine to avoid a duplicate. */
export function QtyUnitInput({
  ingredient,
  value,
  mode,
  onChange,
  required = false,
  placeholder,
  hideLiveLine = false,
}: {
  ingredient: UnitEntryIngredient;
  value: string;
  mode: QtyMode;
  onChange: (value: string, mode: QtyMode) => void;
  required?: boolean;
  placeholder?: string;
  hideLiveLine?: boolean;
}) {
  const modes = qtyModesFor(ingredient);
  function switchMode(next: QtyMode) {
    const n = Number(value);
    if (value.trim() !== "" && Number.isFinite(n)) {
      const base = enteredQtyToBase(n, mode, ingredient);
      onChange(trimQty(baseQtyToEntered(base, next, ingredient)), next);
    } else {
      onChange(value, next);
    }
  }
  const typed = Number(value);
  const showLiveLine =
    !hideLiveLine && value.trim() !== "" && Number.isFinite(typed);
  return (
    <div>
      <div className="mt-1 flex items-stretch gap-2">
        <input
          className={`${inputCls} mt-0 min-w-0 flex-1`}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value, mode)}
          required={required}
          placeholder={placeholder}
        />
        <ModeSelect
          modes={modes}
          mode={mode}
          onMode={(m) => switchMode(m as QtyMode)}
          ariaLabel="Quantity unit"
        />
      </div>
      {showLiveLine && (
        <p className="mt-1 text-xs text-muted">
          = {trimQty(enteredQtyToBase(typed, mode, ingredient))}{" "}
          {baseUnitOfEntry(ingredient.unit)} in stock units
        </p>
      )}
    </div>
  );
}

/** A rate input (Rs) with its [per kg | per g] switcher — per
 *  entry unit is the default the forms prefill. The parent
 *  converts with enteredRateToMilliPaisa at submit time. */
export function RateUnitInput({
  ingredient,
  value,
  mode,
  onChange,
  required = false,
  placeholder,
}: {
  ingredient: UnitEntryIngredient;
  value: string;
  mode: RateMode;
  onChange: (value: string, mode: RateMode) => void;
  required?: boolean;
  placeholder?: string;
}) {
  const modes = rateModesFor(ingredient);
  function switchMode(next: RateMode) {
    const n = Number(value);
    if (value.trim() !== "" && Number.isFinite(n)) {
      const milli = enteredRateToMilliPaisa(n, mode, ingredient);
      onChange(trimQty(milliPaisaToEnteredRate(milli, next, ingredient)), next);
    } else {
      onChange(value, next);
    }
  }
  return (
    <div className="mt-1 flex items-stretch gap-2">
      <span className="flex shrink-0 items-center text-sm text-muted">Rs</span>
      <input
        className={`${inputCls} mt-0 min-w-0 flex-1`}
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value, mode)}
        required={required}
        placeholder={placeholder}
      />
      <ModeSelect
        modes={modes}
        mode={mode}
        onMode={(m) => switchMode(m as RateMode)}
        ariaLabel="Rate unit"
      />
    </div>
  );
}
