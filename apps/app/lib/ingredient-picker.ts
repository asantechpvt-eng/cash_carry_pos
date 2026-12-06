/**
 * The shared ingredient picker's pure half (Train 39, gap G4) —
 * the option shape every surface maps its ingredients into, and
 * the search filter. The component (app/components/
 * IngredientPicker.tsx) is a thin shell over this: type-to-filter
 * replaces the native 111-name <select> the demand form, recipe
 * editor, PO lines and friends all used.
 *
 * An option carries only what its surface honestly knows: the
 * section name (for the colour dot, resolved through the ONE
 * canonical palette in lib/section-colors.ts) and the on-hand
 * quantity in BASE units where the surface has stock in scope.
 * Surfaces without a figure pass null and the row simply shows
 * no hint — the picker never invents a number.
 */

export interface IngredientPickerOption {
  id: string;
  name: string;
  /** The ingredient's Urdu name (079, gap G13), when it has one —
   *  the search matches it (staff can find "آٹا" by typing it) and
   *  staff-facing hosts render it under the English name. Null =
   *  English only, as before. */
  nameUr?: string | null;
  /** The ingredient's display unit ("kg", "g", …) — the hint's
   *  quantity is spoken from it via lib/stock-format (kg/L first,
   *  exact base figure beside), derived from this unit. */
  unit: string;
  /** Home section, when the surface knows it — drives the dot. */
  sectionId?: string | null;
  sectionName?: string | null;
  /** On-hand quantity in BASE units, when the surface has the
   *  figure in scope; null/undefined = no hint shown. */
  stockQty?: number | null;
  /** Optional group heading ("Your section", "All ingredients") —
   *  the list draws a heading whenever the group changes, so a
   *  surface keeps its old optgroup structure inside the picker. */
  group?: string | null;
}

/** Case-insensitive substring filter on the ingredient NAME — and,
 *  since 079 (gap G13), on its Urdu name too, so staff can search
 *  in the script they read fastest. Input order preserved (the
 *  caller owns the ordering — own-section first, alphabetical,
 *  whatever the surface used before). An empty query returns the
 *  list untouched. */
export function filterIngredientOptions(
  options: readonly IngredientPickerOption[],
  query: string,
): IngredientPickerOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  return options.filter(
    (o) =>
      o.name.toLowerCase().includes(q) ||
      (o.nameUr ? o.nameUr.toLowerCase().includes(q) : false),
  );
}
