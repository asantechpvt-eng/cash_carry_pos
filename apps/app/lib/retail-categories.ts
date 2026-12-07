// Retail Product Categories — pure shaping + rename validation
// (Xona full-parity, Nov 2026). No DB, no server imports, so
// lib/retail-categories.test.ts can cover it directly.
//
// Xona has a dedicated Product Categories tab. Our categories are
// free-text on products — there is no categories table, and none
// is added here: an EMPTY category cannot honestly exist without
// one, so the list is DERIVED from the products that carry each
// name (GET /api/retail/categories aggregates the same rows the
// catalog API returns). "Add New Category" therefore means "add a
// product in a new category" — the Categories page links to the
// catalog with the new name prefilled. Rename is a bulk update of
// the products carrying the old name (merging into an existing name
// when the target already exists); a category disappears the moment
// its last product is renamed away or deactivated.
//
// Products with a blank/NULL category are grouped under the
// "Uncategorised" row; renaming it assigns a name to all of them.

/** One product row as the categories list needs it. */
export interface CategoryProductRow {
  category: string | null;
  /** Units on hand across batches (0 when the product has no stock). */
  stock_qty: number;
  /** Cost of the stock on hand, integer paisa. */
  cost_paisa: number;
  /** Retail price per base unit, integer paisa. */
  retail_price_paisa: number;
}

export interface RetailCategoryRow {
  /** The stored category name; "" = uncategorised products. */
  category: string;
  /** Display label ("Uncategorised" for ""). */
  label: string;
  product_count: number;
  /** Units on hand across the category's products. */
  stock_qty: number;
  /** Stock valued at batch cost, integer paisa. */
  cost_value_paisa: number;
  /** Stock valued at retail price, integer paisa. */
  retail_value_paisa: number;
  /** retail − cost at current prices (an estimate, like the dashboard). */
  profit_value_paisa: number;
}

/** The label shown for products with no category. */
export const UNCATEGORISED_LABEL = "Uncategorised";

export function categoryLabel(category: string): string {
  return category === "" ? UNCATEGORISED_LABEL : category;
}

/**
 * Category filter match (owner Dec 8, 2026: category filter on the
 * Products list + Stock). `filter` null = no filter (everything
 * matches); "" = uncategorised (NULL or blank category); anything
 * else = exact match on the trimmed name — the same rule the
 * catalog's client-side filter and the server-side ?category=
 * param use, so screen, API and export can never disagree.
 */
export function matchesCategory(
  productCategory: string | null | undefined,
  filter: string | null,
): boolean {
  if (filter === null) return true;
  return (productCategory ?? "").trim() === filter.trim();
}

/** Aggregate product rows into one row per distinct category. */
export function aggregateCategories(
  products: readonly CategoryProductRow[],
): RetailCategoryRow[] {
  const byCategory = new Map<string, RetailCategoryRow>();
  for (const p of products) {
    const category = (p.category ?? "").trim();
    const qty = Number.isFinite(p.stock_qty) ? p.stock_qty : 0;
    const cost = Math.round(qty * p.cost_paisa);
    const retail = Math.round(qty * p.retail_price_paisa);
    const row = byCategory.get(category);
    if (row) {
      row.product_count += 1;
      row.stock_qty = Math.round((row.stock_qty + qty) * 1000) / 1000;
      row.cost_value_paisa += cost;
      row.retail_value_paisa += retail;
      row.profit_value_paisa += retail - cost;
    } else {
      byCategory.set(category, {
        category,
        label: categoryLabel(category),
        product_count: 1,
        stock_qty: Math.round(qty * 1000) / 1000,
        cost_value_paisa: cost,
        retail_value_paisa: retail,
        profit_value_paisa: retail - cost,
      });
    }
  }
  return [...byCategory.values()].sort((a, b) =>
    a.category === ""
      ? 1
      : b.category === ""
        ? -1
        : a.label.localeCompare(b.label),
  );
}

export const MAX_CATEGORY_LEN = 120;

/**
 * Validate a category rename. Returns the clean { from, to }, or a
 * plain-English error the route turns into a 400 — never a raw code
 * (owner rule). `from` "" is the uncategorised row. `to` "" clears
 * the category (products become uncategorised). Renaming to a name
 * that already exists MERGES into it — stated on screen.
 */
export function parseCategoryRename(
  body: unknown,
): { rename: { from: string; to: string } } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Send the current category name and the new name." };
  }
  const b = body as Record<string, unknown>;
  const fromRaw = b.from;
  const toRaw = b.to;
  if (typeof fromRaw !== "string") {
    return { error: "The current category name is required." };
  }
  if (typeof toRaw !== "string") {
    return { error: "The new category name is required." };
  }
  const from = fromRaw.trim();
  const to = toRaw.trim();
  if (to.length > MAX_CATEGORY_LEN) {
    return { error: `A category name must be ${MAX_CATEGORY_LEN} characters or less.` };
  }
  if (from === to) {
    return { error: "The new name is the same as the current name." };
  }
  return { rename: { from, to } };
}

/** Validate a new-category name (the "add" box on the page). */
export function parseNewCategoryName(
  value: unknown,
): { name: string } | { error: string } {
  if (typeof value !== "string" || value.trim() === "") {
    return { error: "Type a category name first." };
  }
  const name = value.trim();
  if (name.length > MAX_CATEGORY_LEN) {
    return { error: `A category name must be ${MAX_CATEGORY_LEN} characters or less.` };
  }
  return { name };
}
