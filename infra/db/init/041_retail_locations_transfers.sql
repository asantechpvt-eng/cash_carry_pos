-- ============================================================================
-- AsanTech POS — 041: Retail stock locations + transfers (Retail POS C3)
-- ============================================================================
-- Builds on 036 (products / stock_batches), 037 (retail sales FEFO) and
-- 038 (retail GRNs). Assumes 035–039 exist; 040 is applied before this
-- file in the assembled C1+C2+C3 order and is not recreated here.
--
-- Three NEW tenant-owned tables plus one column on stock_batches:
--
--   stock_locations      — named places stock can sit: a 'store' (a
--                          selling location, optionally tied to a
--                          branch) or a 'godown' (a warehouse). A tenant
--                          may have several of each.
--   stock_batches.location_id (NEW, nullable) — which location a batch
--                          sits in. NULL means the tenant's MAIN STORE:
--                          every batch created before 041 keeps NULL and
--                          stays fully valid — no backfill is needed or
--                          performed. New batches created by GRN receive
--                          (038) and by counter sales (037) also carry
--                          NULL, because those flows do not filter by
--                          location in this phase (see semantics).
--   stock_transfers      — a stock movement between two locations.
--                          State machine (enforced in the API, not by
--                          triggers, so the rules stay readable and
--                          testable — the same choice as GRN receiving
--                          in 038):
--                            draft      --dispatch--> in_transit
--                            in_transit --receive-->  received
--                            draft      --cancel-->   cancelled
--                            in_transit --cancel-->   cancelled
--                                       (stock returns to the source)
--                          received / cancelled are terminal.
--                          from_location_id / to_location_id are
--                          NULLABLE: NULL on either side means the
--                          main store (the NULL-location pool).
--   stock_transfer_items — the requested lines: product, quantity in
--                          base units, an OPTIONAL specific batch the
--                          sender chose (batch_id), and batch_no /
--                          expiry_date SNAPSHOTS of that batch taken
--                          at creation (NULL when no batch was chosen —
--                          FEFO decides at dispatch time).
--   stock_transfer_batches — the dispatch record, the transfer
--                          counterpart of retail_sale_batches (037):
--                          which source batches each line's quantity
--                          actually came out of at dispatch, with
--                          batch_no / expiry / cost snapshots. FEFO can
--                          split one line across several batches, so
--                          this child table — not a single batch_id on
--                          the item — is the source of truth for what
--                          receive must recreate at the destination and
--                          for what cancel must return to the source.
--
-- LOCATION SEMANTICS (also in docs/retail-locations-design.md):
--   * A batch's location is its location_id; NULL = main store.
--   * Locations are a TRACKING + TRANSFER layer in this phase.
--     Counter sales (037 FEFO) and GRN receive (038) do NOT filter by
--     location: sales sell from the pooled stock across all locations,
--     and a GRN receive lands in the main store (NULL). A transfer is
--     how stock is formally moved and accounted between locations;
--     receiving a transfer recreates the batches AT the destination
--     location (location_id = destination), where sales still see them
--     because sales ignore location for quantities.
--
-- TRANSFER NUMBER: transfer_no is unique PER TENANT ('TRF-1', ...),
-- assigned by the API at draft creation inside the same transaction,
-- serialised by locking the tenant's own row — the GRN-038 pattern.
--
-- Standing rules honoured (same as 001–039):
--   * tenant_id + RLS with the hardened policy shape from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--   * Quantities are numeric(14,3), matching stock_batches (036) —
--     weighted goods are counted fractionally; money (cost snapshots)
--     is integer paisa (bigint, as in 036).
--   * Retail gating is app-layer (035): requireFeature("retail_catalog")
--     runs the business-type gate first; RLS here is tenant isolation.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Stock locations — store / godown places stock can sit.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_locations (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    kind       text        NOT NULL CHECK (kind IN ('store', 'godown')),
    branch_id  uuid        REFERENCES branches (id) ON DELETE SET NULL,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_stock_locations_tenant ON stock_locations (tenant_id);
CREATE INDEX idx_stock_locations_tenant_kind
    ON stock_locations (tenant_id, kind, is_active);

ALTER TABLE stock_locations ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_locations_tenant_isolation ON stock_locations
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- stock_batches gains its location. NULL = the tenant's main store.
-- All pre-041 rows keep NULL and stay valid; no backfill is performed.
-- ----------------------------------------------------------------------------
ALTER TABLE stock_batches
    ADD COLUMN IF NOT EXISTS location_id uuid
        REFERENCES stock_locations (id) ON DELETE SET NULL;
CREATE INDEX idx_stock_batches_location
    ON stock_batches (tenant_id, location_id, product_id);

-- ----------------------------------------------------------------------------
-- Stock transfers — header.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_transfers (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    transfer_no      text        NOT NULL,
    -- NULL on either side = the main store (the NULL-location pool).
    from_location_id uuid        REFERENCES stock_locations (id) ON DELETE SET NULL,
    to_location_id   uuid        REFERENCES stock_locations (id) ON DELETE SET NULL,
    status           text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'in_transit', 'received', 'cancelled')),
    created_by       uuid        REFERENCES users (id) ON DELETE SET NULL,
    dispatched_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    dispatched_at    timestamptz,
    received_by      uuid        REFERENCES users (id) ON DELETE SET NULL,
    received_at      timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, transfer_no)
);
CREATE INDEX idx_stock_transfers_tenant ON stock_transfers (tenant_id);
CREATE INDEX idx_stock_transfers_tenant_status
    ON stock_transfers (tenant_id, status, created_at DESC);

ALTER TABLE stock_transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_transfers_tenant_isolation ON stock_transfers
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Stock transfer items — the requested lines.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_transfer_items (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    transfer_id uuid        NOT NULL REFERENCES stock_transfers (id) ON DELETE CASCADE,
    product_id  uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    -- A specific source batch the sender chose, or NULL for FEFO at
    -- dispatch. RESTRICT: a batch named by a transfer line cannot be
    -- deleted out from under it.
    batch_id    uuid        REFERENCES stock_batches (id) ON DELETE RESTRICT,
    qty         numeric(14,3) NOT NULL CHECK (qty > 0),
    -- Snapshots of the chosen batch at creation (NULL when FEFO).
    batch_no    text,
    expiry_date date,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_transfer_items_tenant ON stock_transfer_items (tenant_id);
CREATE INDEX idx_stock_transfer_items_transfer ON stock_transfer_items (transfer_id);
CREATE INDEX idx_stock_transfer_items_product ON stock_transfer_items (product_id);

ALTER TABLE stock_transfer_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_transfer_items_tenant_isolation ON stock_transfer_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Stock transfer batches — the dispatch allocations (FEFO record).
-- One row per (transfer item, source batch) slice taken at dispatch,
-- with the batch identity snapshots receive needs to recreate the
-- stock at the destination under the GRN merge rule.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_transfer_batches (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    transfer_item_id uuid       NOT NULL REFERENCES stock_transfer_items (id) ON DELETE CASCADE,
    -- The SOURCE batch the quantity came out of. RESTRICT so a batch
    -- with transfer history cannot be deleted; cancel returns stock
    -- to exactly this row.
    batch_id        uuid        NOT NULL REFERENCES stock_batches (id) ON DELETE RESTRICT,
    qty             numeric(14,3) NOT NULL CHECK (qty > 0),
    batch_no        text        NOT NULL,
    expiry_date     date,
    cost_paisa      bigint      NOT NULL DEFAULT 0 CHECK (cost_paisa >= 0),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_transfer_batches_tenant ON stock_transfer_batches (tenant_id);
CREATE INDEX idx_stock_transfer_batches_item ON stock_transfer_batches (transfer_item_id);
CREATE INDEX idx_stock_transfer_batches_batch ON stock_transfer_batches (batch_id);

ALTER TABLE stock_transfer_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_transfer_batches_tenant_isolation ON stock_transfer_batches
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the new tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  stock_locations, stock_transfers, stock_transfer_items, stock_transfer_batches
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (41, 'Retail stock locations + transfers (Retail POS C3): stock_locations (store/godown, nullable branch), stock_batches.location_id nullable (NULL = main store, no backfill), stock_transfers (per-tenant transfer_no, nullable from/to locations, draft/in_transit/received/cancelled, dispatch/receive stamps), stock_transfer_items (product, qty, optional chosen batch + snapshots), stock_transfer_batches (dispatch FEFO allocations with batch/cost snapshots) — all RLS tenant-isolated; sales/GRN ignore location in this phase (tracking/transfer layer)')
ON CONFLICT (version) DO NOTHING;
