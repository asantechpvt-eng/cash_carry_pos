-- ============================================================================
-- AsanTech POS — 229: H-Office ledger (owner Dec 10, 2026 ~19:19)
-- ============================================================================
-- Owner: "change cash withdrawal name to everywhere hr jga sy to
-- H-Office and also make H-Office tab ... jis trha ham ny supplier
-- ledger ya customer ledger bnaaya hua h asy e same H-office ki tab
-- bnani h us m Head Office k ledger hon gy ... owner koi b nam ka
-- ledger banan cahye bna sky ... till sy jb b entry ho us ledger mn
-- jay or jb b recieving kryn type mn wo account b ayn ... or report
-- b bny isi chez ki H-Office ki or ye payement profit loss ni hit
-- krta".
--
-- H-Office accounts are named ledgers (any name, like a supplier).
-- Money paid out from the till (kind owner_cash_out, now labelled
-- H-Office everywhere) and money received through Receiving with an
-- H-Office type both link to the account, so the ledger, My Today,
-- Day Close, ACC Day Close, Account Transactions and the H-Office
-- Report all read the same rows with the same value. The journal
-- moves Owner's Equity (3000) — never income, never expense — so
-- profit and loss never move. Historical Cash Withdrawal rows keep
-- their Taken By name and display as H-Office; no account is
-- fabricated from them.
-- ============================================================================

CREATE TABLE IF NOT EXISTS h_office_accounts (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id               uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name                    text NOT NULL,
    phone                   text,
    note                    text,
    opening_balance_paisa   bigint NOT NULL DEFAULT 0,
    is_active               boolean NOT NULL DEFAULT true,
    created_by              uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_h_office_accounts_tenant
    ON h_office_accounts (tenant_id, name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_h_office_accounts_tenant_name
    ON h_office_accounts (tenant_id, lower(name)) WHERE is_active = true;

ALTER TABLE h_office_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS h_office_accounts_tenant_isolation ON h_office_accounts;
CREATE POLICY h_office_accounts_tenant_isolation ON h_office_accounts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON h_office_accounts TO pos_app;

ALTER TABLE retail_cash_movements
    ADD COLUMN IF NOT EXISTS h_office_account_id uuid
    REFERENCES h_office_accounts (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_cash_movements_h_office
    ON retail_cash_movements (h_office_account_id, business_date)
    WHERE h_office_account_id IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (229, 'H-Office ledger (owner Dec 10): h_office_accounts named ledgers + retail_cash_movements.h_office_account_id — Cash Withdrawal renamed H-Office everywhere, till paid out and receiving in post to the account ledger, journal Owner Equity, no profit/loss hit')
ON CONFLICT (version) DO NOTHING;
