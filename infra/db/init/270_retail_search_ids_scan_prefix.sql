-- ============================================================================
-- AsanTech POS — 270: Scan letter-prefix fallback in product search
-- (owner Jan 2, 2027: "Bar code ye scan kryn to FN b utha lyta h
-- product scan krty wkt … but bar code to just numeric h hmara …
-- product scan krty wot abc waly word skip ho jain")
-- ============================================================================
-- Some company barcodes print a letter prefix on the box
-- ("FN368463427505") while this catalog's codes are digits only,
-- so the scan missed the product that carries code 368463427505.
-- The rule (one shared rule, lib/retail-product-search.ts
-- scanCodeDigits / codeLookupCandidates): a code lookup tries
-- the FULL code exactly first — a real alphanumeric barcode is
-- never broken — and only when the full code matches nothing
-- does it fall back to the digits tail.
--
-- This migration teaches that fallback to the shared search
-- function from migration 264: a new trailing parameter
-- p_code_exact_alt carries the digits tail, and the exact-code
-- branch returns the full-code hits first, using the alt hits
-- ONLY when the full code matched nothing at all (any field).
-- Every caller passes the alt through
-- retailProductSearchPatterns().codeExactAlt (null for every
-- non-prefixed query), so digits-only and text searches behave
-- exactly as before. The old 6-argument signature is dropped;
-- the new parameter has a default so any missed 6-argument call
-- keeps the old behaviour instead of erroring.
-- ============================================================================
-- Wrapped in one transaction (like 264): the DROP and the
-- CREATE land atomically, so a live search call never sees a
-- missing function mid-apply.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS retail_product_search_ids(uuid, text, text, text, text, text[]);

CREATE OR REPLACE FUNCTION retail_product_search_ids(
  p_tenant_id  uuid,
  p_scope      text,
  p_contains   text,
  p_code_prefix text,
  p_code_exact text,
  p_name_words text[],
  p_code_exact_alt text DEFAULT NULL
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
  -- (270) The alt (digits-tail) set is returned ONLY when the
  -- primary set is completely empty — full-code precedence is
  -- decided here, once, for every caller.
  IF p_code_exact IS NOT NULL THEN
    RETURN QUERY
      WITH primary_hits AS (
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
           AND pu.barcode = p_code_exact
      ),
      alt_hits AS (
        SELECT p.id
          FROM products p
         WHERE p.tenant_id = p_tenant_id AND p.sku = p_code_exact_alt
        UNION
        SELECT p.id
          FROM products p
         WHERE p.tenant_id = p_tenant_id AND p.barcode = p_code_exact_alt
        UNION
        SELECT pb.product_id
          FROM product_barcodes pb
         WHERE pb.tenant_id = p_tenant_id
           AND p_scope <> 'picker'
           AND pb.barcode = p_code_exact_alt
        UNION
        SELECT pu.product_id
          FROM product_units pu
         WHERE pu.tenant_id = p_tenant_id
           AND p_scope <> 'picker'
           AND pu.barcode = p_code_exact_alt
      )
      SELECT id FROM primary_hits
      UNION ALL
      SELECT id FROM alt_hits
       WHERE NOT EXISTS (SELECT 1 FROM primary_hits);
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

REVOKE ALL ON FUNCTION retail_product_search_ids(uuid, text, text, text, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION retail_product_search_ids(uuid, text, text, text, text, text[], text) TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (270, 'Scan letter-prefix fallback (owner Jan 2, 2027): retail_product_search_ids() gains p_code_exact_alt — a letter-prefixed box barcode (FN368463427505) resolves exact-full-code first, and only a complete full-code miss falls back to the digits tail (368463427505), so the numeric product is found on till, purchase and search alike while a real alphanumeric barcode is never broken. Digits-only and text searches unchanged.')
ON CONFLICT (version) DO NOTHING;

COMMIT;
