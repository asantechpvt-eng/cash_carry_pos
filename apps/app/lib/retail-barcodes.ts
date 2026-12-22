// Candela barcode completion (owner Dec 8, 2026 — "yrrr to apny ye
// adhoora ku chora" + "ham ny socha tha k ham un sy achyy features or
// achaa layout bnain gy"): the pure logic behind the three barcode
// features, kept testable without a DB.
//
//   1. Multiple barcode generation — mint collision-checked codes
//      for one product: one code printed many times, or a unique
//      series (one code per piece/pack). Codes are 12 digits with a
//      leading 2 (in-store range, never a manufacturer EAN prefix
//      clash in practice) and a sequence tail, so a series reads
//      in order on the shelf.
//   2. Nested levels — carton -> pack -> piece. Storage stays the
//      existing product_units factor_to_base (how many base pieces
//      one level contains); this module turns that flat list into
//      the visual chain + the stock breakdown ("2 cartons, 3 packs,
//      4 pieces") the screens show. Stock itself is always counted
//      in base pieces, so selling a piece out of a carton is exact
//      arithmetic — no conversion rows, no stock creation or loss.

export interface NestedLevel {
  unitName: string;
  factorToBase: number;
  barcode: string | null;
  retailPricePaisa: number | null;
}

/** Levels biggest-first (carton before pack before piece), only
 *  real pack levels (factor > 1); a factor-1 unit is the piece
 *  itself and is not a nesting level. */
export function nestedLevels<T extends NestedLevel>(units: readonly T[]): T[] {
  return units
    .filter((u) => Number.isFinite(u.factorToBase) && u.factorToBase > 1)
    .slice()
    .sort((a, b) => b.factorToBase - a.factorToBase);
}

/** "Carton (120) -> Pack (10) -> piece" — the one-line chain the
 *  product screen shows so the nesting is obvious at a glance. */
export function nestedChainLabel(
  units: readonly NestedLevel[],
  baseUnit: string,
): string {
  const levels = nestedLevels(units);
  if (levels.length === 0) return baseUnit;
  const parts = levels.map(
    (u) => `${u.unitName || "Pack"} (${trimNum(u.factorToBase)})`,
  );
  parts.push(baseUnit);
  return parts.join(" → ");
}

/** How many of the next level down one of this level contains:
 *  carton 120 with pack 10 -> "1 Carton = 12 Pack". Null when the
 *  division is not whole (the screen then shows base pieces). */
export function containsNextLevel(
  units: readonly NestedLevel[],
  index: number,
): number | null {
  const levels = nestedLevels(units);
  const level = levels[index];
  if (!level) return null;
  const nextFactor = levels[index + 1]?.factorToBase ?? 1;
  const ratio = level.factorToBase / nextFactor;
  return Number.isInteger(ratio) && ratio > 1 ? ratio : null;
}

export interface StockLevelPart {
  unitName: string;
  count: number;
}

/** Greedy breakdown of a base-piece stock figure into nested
 *  levels: 254 pieces with carton 120 + pack 10 ->
 *  [{Carton,2},{Pack,1},{piece,4}]. Exact: parts always sum back
 *  to the input qty. Fractional qty keeps its fraction on the
 *  base part. */
export function stockLevelBreakdown(
  qtyBase: number,
  units: readonly NestedLevel[],
  baseUnit: string,
): StockLevelPart[] {
  const levels = nestedLevels(units);
  const parts: StockLevelPart[] = [];
  let rest = qtyBase;
  for (const level of levels) {
    const count = Math.floor(rest / level.factorToBase);
    if (count > 0) {
      parts.push({ unitName: level.unitName || "Pack", count });
      rest = Math.round((rest - count * level.factorToBase) * 1000) / 1000;
    }
  }
  if (rest !== 0 || parts.length === 0) {
    parts.push({ unitName: baseUnit, count: rest });
  }
  return parts;
}

export function stockLevelLabel(
  qtyBase: number,
  units: readonly NestedLevel[],
  baseUnit: string,
): string {
  return stockLevelBreakdown(qtyBase, units, baseUnit)
    .map((p) => `${trimNum(p.count)} ${p.unitName}`)
    .join(", ");
}

function trimNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

// ---------------------------------------------------------------------------
// Multiple barcode generation.
// ---------------------------------------------------------------------------

export const BARCODE_GENERATE_MAX = 200;

/** One generated code: "2" + 7 random digits + 4-digit sequence.
 *  The sequence tail makes a unique series sort in print order;
 *  the random body makes two products' series practically never
 *  overlap (the server still checks every code against the tenant
 *  and retries on a clash — this only mints candidates). */
export function mintBarcodeCandidate(
  sequence: number,
  rand: () => number = Math.random,
): string {
  let body = "";
  for (let i = 0; i < 7; i++) body += String(Math.floor(rand() * 10));
  const seq = String(Math.max(0, Math.floor(sequence)) % 10000).padStart(4, "0");
  return `2${body}${seq}`;
}

/** A series of `count` candidates sharing one random body, so the
 *  printed labels read …0001, …0002, … in order. */
export function mintBarcodeSeries(
  count: number,
  rand: () => number = Math.random,
): string[] {
  const n = Math.max(1, Math.min(BARCODE_GENERATE_MAX, Math.floor(count) || 1));
  let body = "";
  for (let i = 0; i < 7; i++) body += String(Math.floor(rand() * 10));
  return Array.from({ length: n }, (_, i) =>
    `2${body}${String(i + 1).padStart(4, "0")}`,
  );
}

/** (owner Dec 14) Child items of a parent product: every nested
 *  unit that is not the base unit itself — a 500G child of a 1KG
 *  parent (factor 0.5), a 250G child (0.25), a carton (12).
 *  Biggest first. nestedLevels above stays pack-only (>1) for
 *  the stock breakdown; this is the parent/child visibility list
 *  the product screens show ("Parent · 2 child items",
 *  "Child: ACC KAJU 500G — 0.5 of parent"). */
export function childUnits<T extends NestedLevel>(units: readonly T[]): T[] {
  return units
    .filter(
      (u) =>
        Number.isFinite(u.factorToBase) &&
        u.factorToBase > 0 &&
        u.factorToBase !== 1,
    )
    .slice()
    .sort((a, b) => b.factorToBase - a.factorToBase);
}

/** "0.5 of parent" / "12 of parent" — how much of the parent
 *  product one child item contains. */
export function childFactorLabel(factorToBase: number): string {
  return `${trimNum(factorToBase)} of parent`;
}

const GENERIC_UNIT_NAMES = new Set([
  "pack", "carton", "piece", "pieces", "box", "bag", "dozen", "case",
  "bundle", "crate", "tray", "bottle", "can", "jar", "tin", "sachet",
  "strip", "roll", "set", "pair", "kg", "g", "gram", "grams", "litre",
  "liter", "ml", "unit", "item",
]);

/**
 * (Owner Dec 14, 2026) A nested/child item keeps its OWN name
 * everywhere — till line, slip, sale record, reports. When the
 * child unit carries a real item name (ACC KAJU 500G under parent
 * ACC KAJU 1KG) that name is the display name; the parent stays a
 * separate badge. A generic unit word alone (Pack, Carton) is not
 * an item name, so the parent name stays with the unit beside it.
 */
export function nestedDisplayName(
  productName: string,
  unitName: string | null | undefined,
): string {
  const unit = (unitName ?? "").trim();
  if (!unit) return productName;
  if (unit.toLowerCase() === productName.trim().toLowerCase()) {
    return productName;
  }
  if (GENERIC_UNIT_NAMES.has(unit.toLowerCase())) return productName;
  return unit;
}

/** True when the child has its own display name (parent = badge). */
export function hasNestedOwnName(
  productName: string,
  unitName: string | null | undefined,
): boolean {
  return nestedDisplayName(productName, unitName) !== productName;
}

/**
 * (Owner Dec 14, 2026 — "item name b 2 dfa raha h") The slip's
 * parenthetical unit suffix: " (Pack)" beside the parent name,
 * but NOTHING when the display name already IS the unit name —
 * a child with its own name (ACC KAJU 250G) printed twice as
 * "ACC KAJU 250G (ACC KAJU 250G)". A trailing SP-code bracket on
 * the display name ("ACC KAJU 250G [usman]") does not hide the
 * duplicate either.
 *
 * (Owner Dec 22, 2026 — "piece ku likha araha hr item k
 * sath") Piece/Pieces never prints on the slip: quantity
 * alone is enough. Meaningful units (Pack, kg, g) stay.
 */
export function slipUnitSuffix(
  displayName: string,
  unitName: string | null | undefined,
): string {
  const unit = (unitName ?? "").trim();
  if (!unit) return "";
  if (/^pieces?$/i.test(unit)) return "";
  const bare = displayName.replace(/\s*\[[^\]]*\]\s*$/, "").trim();
  if (unit.toLowerCase() === bare.toLowerCase()) return "";
  return ` (${unit})`;
}

/**
 * (Owner Dec 14, 2026 — "USER NAME Usman 2 dfa araha h") True
 * when two slip person names are the same person, so the slip
 * prints the name once (SALES PERSON in the info box and USER
 * NAME below both carried "usman"/"Usman").
 */
export function samePersonName(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const x = (a ?? "").trim().toLowerCase();
  const y = (b ?? "").trim().toLowerCase();
  return x !== "" && x === y;
}

/**
 * (Owner Dec 14, 2026 — "Nested item ka barcode id parent wali e
 * arahi h") The code a bill LINE shows: a nested child's own
 * barcode, never the parent's. Parent/base line = product
 * barcode or SKU. Child without own barcode falls back to parent.
 */
export function lineDisplayCode(
  product: { barcode?: string | null; sku?: string | null; units?: Array<{ id: string; barcode?: string | null }> } | null | undefined,
  unitId: string | null | undefined,
): string {
  if (product && unitId) {
    const unit = product.units?.find((u) => u.id === unitId);
    if (unit?.barcode?.trim()) return unit.barcode.trim();
  }
  return product?.barcode?.trim() || product?.sku?.trim() || "";
}
