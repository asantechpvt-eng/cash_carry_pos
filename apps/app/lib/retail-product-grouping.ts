// Retail product grouping (Candela C2, 170) — the REAL hierarchy
// above the flat `category` text: Line Item > Sub-category >
// Product Group. Client-safe types + pure parsing, shared by the
// catalog form's "+" popups and the categories page's management
// sections. The API route does the SQL (suppliers-route style).
//
//   retail_line_items      — top grouping, e.g. GROCERY
//   retail_subcategories   — under a line item (parent optional)
//   retail_product_groups  — under a sub-category (parent optional)
//
// Names are unique per tenant (the DB enforces it); a rename that
// collides is a 409, never a silent merge — unlike the derived
// flat categories, which merge on rename by design.

export type GroupingKind = "line-item" | "subcategory" | "product-group";

export const GROUPING_KINDS: readonly GroupingKind[] = [
  "line-item",
  "subcategory",
  "product-group",
];

export function isGroupingKind(value: unknown): value is GroupingKind {
  return (
    value === "line-item" ||
    value === "subcategory" ||
    value === "product-group"
  );
}

export interface GroupingRow {
  id: string;
  name: string;
  /** Parent id (line item for a sub-category, sub-category for a
   *  group) — null = top-level. */
  parent_id: string | null;
  is_active: boolean;
  /** Products carrying this grouping row. */
  product_count: number;
}

export interface GroupingLists {
  lineItems: GroupingRow[];
  subcategories: GroupingRow[];
  productGroups: GroupingRow[];
}

export const GROUPING_NAME_MAX = 120;

/** Per-kind table mapping for the grouping API route. `parentCol`
 *  is null for line items — the top of the hierarchy has no parent
 *  column at all (a query that selects `t.line_item_id` from
 *  retail_line_items is a 42703). */
export interface GroupingTable {
  table: string;
  parentCol: string | null;
  productCol: string;
  audit: string;
}

export const GROUPING_TABLES: Record<GroupingKind, GroupingTable> = {
  "line-item": {
    table: "retail_line_items",
    parentCol: null,
    productCol: "line_item_id",
    audit: "retail.line_item",
  },
  subcategory: {
    table: "retail_subcategories",
    parentCol: "line_item_id",
    productCol: "subcategory_id",
    audit: "retail.subcategory",
  },
  "product-group": {
    table: "retail_product_groups",
    parentCol: "subcategory_id",
    productCol: "product_group_id",
    audit: "retail.product_group",
  },
};

/** List query for one kind: rows with their product count. A line
 *  item's parent_id is NULL (there is no parent column to read). */
export function groupingListSql(kind: GroupingKind): string {
  const { table, parentCol, productCol } = GROUPING_TABLES[kind];
  const parentSel = parentCol ? `t.${parentCol}` : "NULL";
  return `SELECT t.id, t.name, ${parentSel} AS parent_id, t.is_active,
              (SELECT count(*) FROM products p WHERE p.${productCol} = t.id) AS product_count
         FROM ${table} t ORDER BY t.name`;
}

/** INSERT statement for one kind. A line item inserts two columns
 *  only (tenant_id, name); a child inserts its parent column too. */
export function groupingInsertSql(kind: GroupingKind): string {
  const { table, parentCol } = GROUPING_TABLES[kind];
  if (parentCol) {
    return `INSERT INTO ${table} (tenant_id, name, ${parentCol})
         VALUES ($1, $2, $3) RETURNING id, name, ${parentCol} AS parent_id, is_active`;
  }
  return `INSERT INTO ${table} (tenant_id, name)
         VALUES ($1, $2) RETURNING id, name, is_active`;
}

/** A grouping name: non-empty, at most 120 chars. */
export function parseGroupingName(value: unknown): { name: string } | { error: string } {
  if (typeof value !== "string") return { error: "name must be a string" };
  const name = value.trim();
  if (name.length === 0) return { error: "Enter a name." };
  if (name.length > GROUPING_NAME_MAX) {
    return { error: `Name must be at most ${GROUPING_NAME_MAX} characters.` };
  }
  return { name };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An optional parent id: null/empty = none; anything else must be
 *  a UUID (a malformed id is an error, never a silent top-level). */
export function parseGroupingParentId(
  value: unknown,
): { parentId: string | null } | { error: string } {
  if (value === undefined || value === null || value === "") {
    return { parentId: null };
  }
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    return { error: "parentId must be a valid id" };
  }
  return { parentId: value };
}

/** Parse a grouping write body: { kind, name, parentId? }. */
export function parseGroupingWrite(
  body: Record<string, unknown>,
): { kind: GroupingKind; name: string; parentId: string | null } | { error: string } {
  if (!isGroupingKind(body.kind)) {
    return { error: "kind must be 'line-item', 'subcategory' or 'product-group'" };
  }
  const parsed = parseGroupingName(body.name);
  if ("error" in parsed) return parsed;
  const parent = parseGroupingParentId(body.parentId ?? body.parent_id);
  if ("error" in parent) return parent;
  return { kind: body.kind, name: parsed.name, parentId: parent.parentId };
}
