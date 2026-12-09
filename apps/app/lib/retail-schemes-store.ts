// DB access for retail schemes + vendor benefits (061, Wave 2 b4).
// All queries run inside the caller's withTenant transaction, so RLS
// confines every row to the caller's tenant.
import type { PoolClient } from "pg";
import {
  buildDefaultDiscountSchemeInput,
  defaultDiscountValueOf,
  isSchemeActiveAt,
  isSchemeDateActiveAt,
  resolveProductDefaultDiscountScheme,
  type DefaultDiscountValue,
  type RetailScheme,
  type SchemeConfig,
  type SchemeType,
  type VendorBenefitInput,
} from "@/lib/retail-schemes";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function toScheme(row: Record<string, unknown>): RetailScheme {
  return {
    id: row.id as string,
    name: row.name as string,
    type: row.type as SchemeType,
    config: (row.config ?? {}) as SchemeConfig,
    starts_at: row.starts_at ? new Date(row.starts_at as string).toISOString() : null,
    ends_at: row.ends_at ? new Date(row.ends_at as string).toISOString() : null,
    is_active: row.is_active === true,
    created_at: row.created_at ? new Date(row.created_at as string).toISOString() : undefined,
  };
}

const SCHEME_COLS = "id, name, type, config, starts_at, ends_at, is_active, created_at, updated_at";

export async function fetchAllSchemes(client: PoolClient): Promise<RetailScheme[]> {
  const res = await client.query(`SELECT ${SCHEME_COLS} FROM retail_schemes ORDER BY name`);
  return res.rows.map((r) => toScheme(r));
}


/** (speed round 2) One page of schemes + total, server-searched by
 *  name/type. The Promotion screen used to download all ~27k
 *  standing default-discount schemes and render every row. */
export async function fetchSchemesPage(
  client: PoolClient,
  args: { q?: string; limit: number; offset: number },
): Promise<{ schemes: RetailScheme[]; total: number }> {
  const q = (args.q ?? "").trim();
  const values: unknown[] = [];
  let where = "";
  if (q) {
    values.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where = `WHERE name ILIKE $1 OR type ILIKE $1`;
  }
  const totalRes = await client.query(
    `SELECT COUNT(*)::int AS n FROM retail_schemes ${where}`,
    values,
  );
  const res = await client.query(
    `SELECT ${SCHEME_COLS} FROM retail_schemes ${where}
      ORDER BY name LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, args.limit, args.offset],
  );
  return {
    schemes: res.rows.map((r) => toScheme(r)),
    total: Number(totalRes.rows[0].n),
  };
}

/** Schemes active at `now` (switch + window) — the sale path's set.
 *  (Dec 9) opts.includeHappyOutsideHours: the counter payload also
 *  ships Happy Hours schemes whose time window has not opened yet
 *  (date window still enforced), so the counter indicator lights
 *  up mid-shift without a reload. Evaluation still gates on the
 *  window — shipping a scheme never applies it early. */
export async function fetchActiveSchemes(
  client: PoolClient,
  now: Date,
  opts?: { includeHappyOutsideHours?: boolean },
): Promise<RetailScheme[]> {
  const all = await fetchAllSchemes(client);
  return all.filter((s) =>
    opts?.includeHappyOutsideHours && s.type === "happy_hours"
      ? isSchemeDateActiveAt(s, now)
      : isSchemeActiveAt(s, now),
  );
}

/** (speed-46810, owner Dec 8 "Software slow bht ho gya h") Active
 *  schemes that can affect a counter slice only — same relevance
 *  rule as lib/retail-schemes.schemesForSlice, pushed into SQL so
 *  a 240-row browse load no longer reads all ~27k standing
 *  default-discount schemes. The active-window check stays in JS
 *  (isSchemeActiveAt) so semantics match fetchActiveSchemes
 *  exactly. */
export async function fetchActiveSchemesForSlice(
  client: PoolClient,
  now: Date,
  productIds: readonly string[],
  categories: readonly string[],
  opts?: { includeHappyOutsideHours?: boolean },
): Promise<RetailScheme[]> {
  const res = await client.query(
    `SELECT ${SCHEME_COLS} FROM retail_schemes
      WHERE is_active = true
        AND (
          config->>'productId' = ANY($1)
          OR config->>'category' = ANY($2)
          OR (
            config->>'productId' IS NULL
            AND config->>'category' IS NULL
            AND (
              config->'lines' IS NULL
              OR jsonb_array_length(config->'lines') = 0
              OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(config->'lines') AS l
                 WHERE l->>'productId' = ANY($1)
              )
            )
          )
        )
      ORDER BY name`,
    [productIds, categories],
  );
  return res.rows
    .map((r) => toScheme(r))
    .filter((s) =>
      opts?.includeHappyOutsideHours && s.type === "happy_hours"
        ? isSchemeDateActiveAt(s, now)
        : isSchemeActiveAt(s, now),
    );
}

export async function insertScheme(
  client: PoolClient,
  tenantId: string,
  input: { name: string; type: SchemeType; config: SchemeConfig; starts_at: string | null; ends_at: string | null; is_active: boolean },
): Promise<RetailScheme> {
  const res = await client.query(
    `INSERT INTO retail_schemes (tenant_id, name, type, config, starts_at, ends_at, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${SCHEME_COLS}`,
    [tenantId, input.name, input.type, JSON.stringify(input.config), input.starts_at, input.ends_at, input.is_active],
  );
  return toScheme(res.rows[0]);
}

export async function updateScheme(
  client: PoolClient,
  schemeId: string,
  patch: Partial<{ name: string; type: SchemeType; config: SchemeConfig; starts_at: string | null; ends_at: string | null; is_active: boolean }>,
): Promise<RetailScheme | null> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (col: string, value: unknown) => {
    values.push(value);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.name !== undefined) push("name", patch.name);
  if (patch.type !== undefined) push("type", patch.type);
  if (patch.config !== undefined) push("config", JSON.stringify(patch.config));
  if (patch.starts_at !== undefined) push("starts_at", patch.starts_at);
  if (patch.ends_at !== undefined) push("ends_at", patch.ends_at);
  if (patch.is_active !== undefined) push("is_active", patch.is_active);
  if (sets.length === 0) return null;
  values.push(schemeId);
  const res = await client.query(
    `UPDATE retail_schemes SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${values.length} RETURNING ${SCHEME_COLS}`,
    values,
  );
  return res.rowCount ? toScheme(res.rows[0]) : null;
}

export async function deleteScheme(client: PoolClient, schemeId: string): Promise<boolean> {
  const res = await client.query("DELETE FROM retail_schemes WHERE id = $1", [schemeId]);
  return (res.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Product Default Discount (Dec 2) — the scheme behind the Product
// Definition field. Resolution is the pure helper's (marked first,
// then a Promotion-page simple scheme adopted in place); these two
// functions are its DB half, run inside the product save's
// transaction so the product and its discount land together.
// ---------------------------------------------------------------------------

/** The product's default-discount scheme (any active state), or
 *  null. Candidates are fetched by product scope; the tiered pick
 *  is resolveProductDefaultDiscountScheme. */
export async function fetchProductDefaultDiscountScheme(
  client: PoolClient,
  productId: string,
): Promise<RetailScheme | null> {
  const res = await client.query(
    `SELECT ${SCHEME_COLS} FROM retail_schemes
      WHERE type IN ('flat_off', 'percent_off')
        AND config->>'productId' = $1
      ORDER BY created_at, id`,
    [productId],
  );
  return resolveProductDefaultDiscountScheme(
    res.rows.map((r) => toScheme(r)),
    productId,
  );
}

/** Batched twin of fetchProductDefaultDiscountScheme (speed train,
 *  owner Dec 6): every listed product's default-discount scheme in
 *  ONE query, resolved per product with the same tier rule. The
 *  product list used to run the single-product read per row
 *  (N+1 — ~4 queries × every product); this keeps the list at a
 *  constant query count however big the catalog grows. Products
 *  with no candidate map to null, exactly like the single read. */
export async function fetchProductDefaultDiscountSchemes(
  client: PoolClient,
  /** null = every product (whole-catalog light loads: avoids
   *  shipping 46,817 ids as one query parameter). */
  productIds: readonly string[] | null,
): Promise<Map<string, RetailScheme | null>> {
  const out = new Map<string, RetailScheme | null>();
  if (productIds) for (const id of productIds) out.set(id, null);
  if (productIds && productIds.length === 0) return out;
  const res = await client.query(
    `SELECT ${SCHEME_COLS} FROM retail_schemes
      WHERE type IN ('flat_off', 'percent_off')
        AND config->>'productId' IS NOT NULL
        ${productIds ? "AND config->>'productId' = ANY($1)" : ""}
      ORDER BY created_at, id`,
    productIds ? [productIds] : [],
  );
  const schemes = res.rows.map((r) => toScheme(r));
  // (speed round 2, owner Dec 8 "Hr ak ak tab foran khulni chaye")
  // Group by product first — resolving each id against the WHOLE
  // fetched list is O(products × schemes): on the full catalog
  // (46,817 × 27,210) that blocked the event loop for minutes and
  // every tab that loads the catalog hung. Same tier rule per
  // product, O(n) total.
  const byProduct = new Map<string, RetailScheme[]>();
  for (const s of schemes) {
    const pid = s.config.productId;
    if (!pid) continue;
    const list = byProduct.get(pid) ?? [];
    list.push(s);
    byProduct.set(pid, list);
  }
  for (const id of productIds ?? byProduct.keys()) {
    out.set(id, resolveProductDefaultDiscountScheme(byProduct.get(id) ?? [], id));
  }
  return out;
}

export type DefaultDiscountSyncAction =
  | "created"
  | "updated"
  | "deactivated"
  | "none";

/**
 * Make the product's default-discount scheme match the form value:
 *  - value set → create the dedicated scheme, or update the
 *    resolved one in place (an adopted Promotion-page scheme keeps
 *    its name, gains the marker, and its window clears — the form
 *    is the authority for a standing discount);
 *  - value null (cleared / 0) → deactivate the resolved scheme
 *    (never delete: past sales keep their recorded savings, and a
 *    later value reactivates the same scheme — no duplicates).
 * Returns what happened, for the product route's audit entry.
 */
export async function syncProductDefaultDiscount(
  client: PoolClient,
  tenantId: string,
  productId: string,
  productName: string,
  value: DefaultDiscountValue | null,
): Promise<{ action: DefaultDiscountSyncAction; schemeId: string | null }> {
  const existing = await fetchProductDefaultDiscountScheme(client, productId);
  if (value === null) {
    if (!existing || !existing.is_active) {
      return { action: "none", schemeId: existing?.id ?? null };
    }
    await updateScheme(client, existing.id, { is_active: false });
    return { action: "deactivated", schemeId: existing.id };
  }
  const input = buildDefaultDiscountSchemeInput(productId, productName, value);
  if (!existing) {
    const created = await insertScheme(client, tenantId, input);
    return { action: "created", schemeId: created.id };
  }
  // Update in place. The name stays the maker's (an adopted
  // Promotion-page scheme keeps its name; a dedicated one already
  // carries the standard name) — the marker is the link, not the
  // name. A scheme whose stored value already equals the form's
  // still re-asserts active + window so a form save always means
  // "this discount stands".
  const existingValue = defaultDiscountValueOf(existing);
  const sameValue =
    existingValue !== null &&
    existingValue.type === value.type &&
    (existingValue.type === "flat_off" && value.type === "flat_off"
      ? existingValue.amountPaisa === value.amountPaisa
      : existingValue.type === "percent_off" && value.type === "percent_off"
        ? existingValue.percent === value.percent
        : false);
  if (
    sameValue &&
    existing.config.defaultDiscount === true &&
    existing.is_active &&
    existing.starts_at === null &&
    existing.ends_at === null
  ) {
    return { action: "none", schemeId: existing.id };
  }
  await updateScheme(client, existing.id, {
    type: input.type,
    config: input.config,
    starts_at: null,
    ends_at: null,
    is_active: true,
  });
  return { action: "updated", schemeId: existing.id };
}

// ---------------------------------------------------------------------------
// Vendor benefits
// ---------------------------------------------------------------------------

export async function insertVendorBenefit(
  client: PoolClient,
  tenantId: string,
  createdBy: string,
  input: VendorBenefitInput,
): Promise<{ benefit: Record<string, unknown> } | { error: string }> {
  const grn = await client.query(
    "SELECT id, supplier_name FROM retail_grns WHERE id = $1",
    [input.grn_id],
  );
  if (grn.rowCount === 0) return { error: "GRN not found" };
  const res = await client.query(
    `INSERT INTO retail_grn_vendor_benefits
       (tenant_id, grn_id, supplier_name, benefit_type, description, amount_paisa, qty, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [tenantId, input.grn_id, grn.rows[0].supplier_name ?? "", input.benefit_type, input.description, input.amount_paisa, input.qty, createdBy],
  );
  const row = res.rows[0];
  row.amount_paisa = num(row.amount_paisa);
  if (row.qty !== null) row.qty = num(row.qty);
  return { benefit: row };
}

export async function fetchVendorBenefits(client: PoolClient): Promise<Record<string, unknown>[]> {
  const res = await client.query(
    `SELECT b.*, g.grn_no
       FROM retail_grn_vendor_benefits b
       JOIN retail_grns g ON g.id = b.grn_id
      ORDER BY b.created_at DESC LIMIT 200`,
  );
  return res.rows.map((r) => {
    const row = { ...r };
    row.amount_paisa = num(row.amount_paisa);
    if (row.qty !== null && row.qty !== undefined) row.qty = num(row.qty);
    return row;
  });
}
