-- ============================================================================
-- AsanTech POS — 194: Per-line scheme discount on sale items
-- (owner order Dec 3, 2026: "discount column likha ni ata or slip
-- m b likha ay discount ka column bn kr ay ... is trha column
-- bnyn slip m")
-- ============================================================================
-- A product's Default Discount (and every per-line scheme) was
-- stored only as a bill-level total (retail_sales.
-- scheme_discount_paisa + retail_sale_schemes rows), so the
-- counter grid's DISC column showed 0 and the slip could not
-- print a per-line DISC. figure — the saving appeared only as a
-- named row under the subtotal. The Candela/ACC slip prints the
-- discount IN the line (RATE | QTY | DISC. | TOTAL), so the sale
-- must carry the per-line scheme discount it applied.
--
--   retail_sale_items.scheme_discount_paisa bigint NOT NULL DEFAULT 0
--     The per-line scheme discount (flat_off / percent_off
--     schemes, incl. a product's Default Discount) allocated to
--     THIS line at sale time, from the same evaluateSchemes +
--     alignLineSchemeDiscounts the counter preview runs. The
--     manual per-line discount stays in discount_paisa (145);
--     line_total_paisa stays gross − manual (unchanged). The
--     slip's DISC. column reads discount_paisa +
--     scheme_discount_paisa and its TOTAL reads line_total_paisa
--     − scheme_discount_paisa. Bundle schemes stay bill-level
--     (never allocated to a line), exactly as the preview shows.
--     Old sales carry 0 — their reprints show the manual
--     discount only, as before.
-- ============================================================================

ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS scheme_discount_paisa bigint NOT NULL DEFAULT 0
        CHECK (scheme_discount_paisa >= 0);

INSERT INTO _meta.schema_version (version, description)
VALUES (194, 'Per-line scheme discount (owner Dec 3): retail_sale_items gains scheme_discount_paisa — the per-line scheme/Default-Discount saving allocated to the line at sale time (evaluateSchemes + alignLineSchemeDiscounts, the counter preview''s own figures). Manual line discount stays in discount_paisa; line_total_paisa unchanged. The grid DISC column and the slip DISC. column read manual + scheme; old sales carry 0.')
ON CONFLICT (version) DO NOTHING;
