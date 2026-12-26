-- ============================================================================
-- AsanTech POS — 264: Fast product search id sets (speed at 46,884
-- products, owner Dec 26, 2026: "offline app full tez chly")
-- ============================================================================
-- Root cause of the slow search, measured on the real 46,884-product
-- catalog: the catalog/counter search predicates are ILIKE '%...%'
-- substring matches. ILIKE is NOT a leakproof operator, so under
-- Row Level Security the planner may not evaluate it inside the
-- pg_trgm GIN indexes (migrations 196/206/250) before the tenant
-- security qual — every search instead walked all ~47k tenant rows
-- through the (tenant_id) index / a sequential scan and filtered
-- them one by one (~300 ms a keystroke on a shop PC, worse when the
-- box is busy).
--
-- This function is the sanctioned pattern the codebase already uses
-- for auth_lookup (002): a SECURITY DEFINER function owned by the
-- migration role (table owner; RLS is not FORCEd, so the owner is
-- not subject to the policies) that takes the tenant id explicitly
-- and filters on it as a plain qual — no security quals inside, so
-- the trigram indexes serve every branch exactly as they do for a
-- superuser, and the returned set can only ever contain that one
-- tenant's product ids. Callers keep applying their own RLS-scoped
-- outer query (active/sellable/filters/order/limit) on the id set,
-- so the rows a caller can see are unchanged.
--
-- The match semantics are the existing ones, branch for branch
-- (lib/retail-product-search.ts + the three SQL call sites):
--   * p_code_exact set (digits-only query): ONLY exact code matches
--     (sku / barcode, plus alternate + unit barcodes unless the
--     scope is 'picker', whose exact rule is sku/barcode only).
--     A digits-only query never returns prefix or substring rows.
--   * Text query: name substring; sku/barcode prefix; alternate +
--     unit barcode prefix; unit-name substring (not 'picker');
--     'catalog' scope adds brand + category substring and the
--     supplier / line-item / subcategory / product-group name
--     substrings; a multi-word name query additionally matches when
--     EVERY word appears in the scope's word fields (counter:
--     name or a unit name; catalog: name/brand/category; picker:
--     name), in any order.
-- No data changes, no behaviour changes — the same products match,
-- the search just stops scanning the whole catalog to find them.
-- ============================================================================

CREATE OR REPLACE FUNCTION retail_product_search_ids(
  p_tenant_id  uuid,
  p_scope      text,
  p_contains   text,
  p_code_prefix text,
  p_code_exact text,
  p_name_words text[]
)
RETURNS SETOF uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Digits-only / exact-code mode: exact matches only, ever.
  -- One UNION branch per code field so each equality rides its
  -- own unique index (a single OR over all four cannot).
  IF p_code_exact IS NOT NULL THEN
    RETURN QUERY
      SELECT p.id
        FROM products p
       WHERE p.tenant_id = p_tenant_id AND p.sku = p_code_exact
      UNION
      SELECT p.id
        FROM products p
       WHERE p.tenant_id = p_tenant_id AND p.barcode = p_code_exact
      UNION
      SELECT pb.product_id
        FROM product_barcodes pb
       WHERE pb.tenant_id = p_tenant_id
         AND p_scope <> 'picker'
         AND pb.barcode = p_code_exact
      UNION
      SELECT pu.product_id
        FROM product_units pu
       WHERE pu.tenant_id = p_tenant_id
         AND p_scope <> 'picker'
         AND pu.barcode = p_code_exact;
    RETURN;
  END IF;

  -- Text mode: substring / prefix branches, unioned per scope.
  RETURN QUERY
    SELECT p.id
      FROM products p
     WHERE p.tenant_id = p_tenant_id
       AND p.name ILIKE p_contains ESCAPE '\'
    UNION
    SELECT p.id
      FROM products p
     WHERE p.tenant_id = p_tenant_id
       AND (p.sku ILIKE p_code_prefix ESCAPE '\'
            OR p.barcode ILIKE p_code_prefix ESCAPE '\')
    UNION
    SELECT pb.product_id
      FROM product_barcodes pb
     WHERE pb.tenant_id = p_tenant_id
       AND p_scope <> 'picker'
       AND pb.barcode ILIKE p_code_prefix ESCAPE '\'
    UNION
    SELECT pu.product_id
      FROM product_units pu
     WHERE pu.tenant_id = p_tenant_id
       AND p_scope <> 'picker'
       AND (pu.barcode ILIKE p_code_prefix ESCAPE '\'
            OR pu.unit_name ILIKE p_contains ESCAPE '\')
    UNION
    SELECT p.id
      FROM products p
     WHERE p.tenant_id = p_tenant_id
       AND p_scope = 'catalog'
       AND (p.brand ILIKE p_contains ESCAPE '\'
            OR p.category ILIKE p_contains ESCAPE '\')
    UNION
    SELECT p.id
      FROM products p
     WHERE p.tenant_id = p_tenant_id
       AND p_scope = 'catalog'
       AND (p.supplier_id IN (SELECT s.id FROM suppliers s
                               WHERE s.tenant_id = p_tenant_id
                                 AND s.name ILIKE p_contains ESCAPE '\')
            OR p.line_item_id IN (SELECT li.id FROM retail_line_items li
                                   WHERE li.tenant_id = p_tenant_id
                                     AND li.name ILIKE p_contains ESCAPE '\')
            OR p.subcategory_id IN (SELECT sc.id FROM retail_subcategories sc
                                     WHERE sc.tenant_id = p_tenant_id
                                       AND sc.name ILIKE p_contains ESCAPE '\')
            OR p.product_group_id IN (SELECT pg.id FROM retail_product_groups pg
                                       WHERE pg.tenant_id = p_tenant_id
                                         AND pg.name ILIKE p_contains ESCAPE '\'));

  -- Multi-word name query: EVERY word somewhere in the scope's
  -- word fields, any order (an additional OR branch at the call
  -- sites, so a union member here too). The first word's matches
  -- are gathered through the trigram indexes first (usually a
  -- handful of rows); the remaining words are only checked
  -- against those candidates, never against the whole catalog.
  IF p_name_words IS NOT NULL AND array_length(p_name_words, 1) > 0 THEN
    RETURN QUERY
      WITH first_word AS (
        SELECT p.id
          FROM products p
         WHERE p.tenant_id = p_tenant_id
           AND p.name ILIKE p_name_words[1] ESCAPE '\'
        UNION
        SELECT p.id
          FROM products p
         WHERE p.tenant_id = p_tenant_id
           AND p_scope = 'catalog'
           AND (p.brand ILIKE p_name_words[1] ESCAPE '\'
                OR p.category ILIKE p_name_words[1] ESCAPE '\')
        UNION
        SELECT pu.product_id
          FROM product_units pu
         WHERE pu.tenant_id = p_tenant_id
           AND p_scope = 'counter'
           AND pu.unit_name ILIKE p_name_words[1] ESCAPE '\'
      )
      SELECT p.id
        FROM products p
        JOIN first_word fw ON fw.id = p.id
       WHERE p.tenant_id = p_tenant_id
         AND NOT EXISTS (
               SELECT 1
                 FROM unnest(p_name_words) AS w(pat)
                WHERE NOT (
                       p.name ILIKE w.pat ESCAPE '\'
                    OR (p_scope = 'counter' AND EXISTS (
                          SELECT 1 FROM product_units pu
                           WHERE pu.tenant_id = p_tenant_id
                             AND pu.product_id = p.id
                             AND pu.unit_name ILIKE w.pat ESCAPE '\'))
                    OR (p_scope = 'catalog' AND (
                          COALESCE(p.brand ILIKE w.pat ESCAPE '\', false)
                       OR COALESCE(p.category ILIKE w.pat ESCAPE '\', false)))
                     ));
  END IF;
  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION retail_product_search_ids(uuid, text, text, text, text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retail_product_search_ids(uuid, text, text, text, text, text[]) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (264, 'Speed at 46,884 products (owner Dec 26): retail_product_search_ids() SECURITY DEFINER search-id function (auth_lookup pattern from 002) so the pg_trgm indexes can serve the counter/catalog/picker product searches under RLS — ILIKE is not leakproof, so the planner could not use them and every search scanned the tenant''s ~47k rows. Same match semantics branch for branch; no data or behaviour change.')
ON CONFLICT (version) DO NOTHING;
