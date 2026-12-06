// Which section a saved recipe belongs to (owner order, Oct 21,
// 2026 — "unk ingredients or recipie b sections k hisb sy ay"):
// a recipe has no section tag of its own, so its home is DERIVED
// from its lines — the section its ingredients mostly live in.
// This is a display grouping only; nothing is stored, and a
// recipe's lines, cost and behaviour never change because of it.
//
// The derivation (pinned by recipe-sections.test.ts):
//   * Only stock ("ingredient") lines count. "Other" lines (054 —
//     free-text, no stock, no section) are ignored entirely.
//   * An ingredient line counts for the section its ingredient is
//     tagged with; a line whose ingredient has no section (or is
//     unknown to the caller's lookup) counts for nothing.
//   * The DOMINANT section is the one carried by the PLURALITY of
//     the counted lines (most lines wins).
//   * A tie on line count breaks toward the section of the line
//     with the LARGEST quantity (qty_per_unit) — the ingredient
//     the dish is mostly made of speaks for the dish.
//   * Still tied (same count, same largest quantity): the section
//     whose first counted line comes earliest in the recipe wins —
//     fully deterministic, no randomness.
//   * No counted lines at all (no lines, only Other lines, or no
//     line's ingredient carries a section) → null: the recipe
//     groups under "No section".

export interface RecipeLineSectionLike {
  kind: "ingredient" | "other";
  ingredient_id: string | null;
  qty_per_unit: number;
}

/** What the saved-list search reads on a line: stock lines carry
 *  the ingredient's name, Other lines their free-text name. */
export interface RecipeLineNameLike {
  ingredient_name?: string | null;
  custom_name?: string | null;
}

/** Saved-recipe search (owner order, Oct 21, 2026 — "recipe search
 *  field b lgao"): a recipe matches when the term appears in the
 *  DISH name or in ANY of its line names — stock lines and Other
 *  lines both count, because owners search by ingredient ("which
 *  dishes use Red Wine?"). Case-insensitive substring; a blank
 *  term matches everything (no filtering). */
export function recipeMatchesSearch(
  recipe: { item_name: string; lines: readonly RecipeLineNameLike[] },
  term: string,
): boolean {
  const needle = term.trim().toLowerCase();
  if (needle === "") return true;
  if (recipe.item_name.toLowerCase().includes(needle)) return true;
  return recipe.lines.some((line) => {
    const stock = line.ingredient_name?.toLowerCase() ?? "";
    const other = line.custom_name?.toLowerCase() ?? "";
    return stock.includes(needle) || other.includes(needle);
  });
}

export function dominantSectionId(
  lines: readonly RecipeLineSectionLike[],
  sectionIdOfIngredient: (ingredientId: string) => string | null,
): string | null {
  interface Tally {
    count: number;
    maxQty: number;
    firstIndex: number;
  }
  const tallies = new Map<string, Tally>();
  lines.forEach((line, index) => {
    if (line.kind !== "ingredient" || !line.ingredient_id) return;
    const sectionId = sectionIdOfIngredient(line.ingredient_id);
    if (!sectionId) return;
    const t = tallies.get(sectionId) ?? { count: 0, maxQty: 0, firstIndex: index };
    t.count += 1;
    if (line.qty_per_unit > t.maxQty) t.maxQty = line.qty_per_unit;
    tallies.set(sectionId, t);
  });

  let winner: string | null = null;
  let best: Tally | null = null;
  for (const [sectionId, t] of tallies) {
    if (
      best === null ||
      t.count > best.count ||
      (t.count === best.count && t.maxQty > best.maxQty) ||
      (t.count === best.count && t.maxQty === best.maxQty && t.firstIndex < best.firstIndex)
    ) {
      winner = sectionId;
      best = t;
    }
  }
  return winner;
}
