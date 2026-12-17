-- 248: Void refund stamp (mix3 slice A, Dec 18, 2026).
--
-- A voided sale dropped out of its sale-day money totals, but the
-- cash refund was handed back from the drawer that voided it —
-- often another shift day / counter / branch. Nothing recorded
-- when, by whom, or from which till/branch the refund was paid,
-- so the sale day read short and the void day read over by the
-- same rupees. The void now stamps voided_at / voided_by /
-- void_till_counter_no / void_branch_id and the exact cash
-- refund (void_cash_refund_paisa: cash that entered the drawer
-- from this sale, less refunds earlier line returns already
-- paid). Drawer attribution partitions it exactly like a
-- cross-day bill-return refund: the sale-day bucket keeps the
-- cash it counted, the paying drawer subtracts it cash-only.
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS voided_by uuid
  REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS void_till_counter_no integer
  CHECK (void_till_counter_no IS NULL
         OR (void_till_counter_no >= 1 AND void_till_counter_no <= 999));
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS void_branch_id uuid
  REFERENCES branches (id) ON DELETE SET NULL;
ALTER TABLE retail_sales ADD COLUMN IF NOT EXISTS void_cash_refund_paisa bigint
  NOT NULL DEFAULT 0 CHECK (void_cash_refund_paisa >= 0);

-- Backfill sales voided before this migration from the audit
-- trail: the latest 'retail.sale.void' row names the actor and
-- the moment. The till is the actor's current till identity
-- (frozen from here, like the 247 stamps) and the branch is the
-- sale's own branch — the only branch fact recorded for old
-- voids, so an old cross-branch void partitions by day/counter
-- only. No audit row: updated_at is the void moment (the void
-- update set it) and the sale's own counter/branch stand.
UPDATE retail_sales s
   SET voided_at = COALESCE(a.created_at, s.updated_at),
       voided_by = a.actor_user_id,
       void_till_counter_no = COALESCE(u.till_counter_no, s.counter_no),
       void_branch_id = s.branch_id
  FROM (SELECT DISTINCT ON (entity_id)
               entity_id, actor_user_id, created_at
          FROM audit_log
         WHERE action = 'retail.sale.void'
           AND entity_type = 'retail_sale'
         ORDER BY entity_id, created_at DESC, id DESC) a
  LEFT JOIN users u ON u.id = a.actor_user_id
 WHERE s.status = 'void'
   AND s.voided_at IS NULL
   AND a.entity_id = s.id::text;

UPDATE retail_sales s
   SET voided_at = s.updated_at,
       void_till_counter_no = s.counter_no,
       void_branch_id = s.branch_id
 WHERE s.status = 'void' AND s.voided_at IS NULL;

-- Backfill the cash refund figure with the same definition the
-- void path stamps (lib/retail-day-close.ts voidCashRefundPaisa):
-- cash sale = cash in hand capped at the net payable, split =
-- its cash legs, every other method = no drawer cash; less the
-- refunds earlier line returns already handed back.
UPDATE retail_sales s
   SET void_cash_refund_paisa = GREATEST(
         (CASE
            WHEN s.payment_method = 'cash' THEN
              LEAST(COALESCE(s.amount_received_paisa, s.total_paisa),
                    GREATEST(s.total_paisa - s.return_offset_paisa, 0))
            WHEN s.payment_method = 'split' THEN
              COALESCE((SELECT SUM((leg->>'amountPaisa')::bigint)
                          FROM jsonb_array_elements(
                            CASE WHEN jsonb_typeof(s.split_legs) = 'array'
                                 THEN s.split_legs ELSE '[]'::jsonb END) leg
                         WHERE leg->>'method' = 'cash'), 0)
            ELSE 0
          END) - s.returned_refund_paisa, 0)
 WHERE s.status = 'void';

CREATE INDEX IF NOT EXISTS idx_retail_sales_voided_at
  ON retail_sales (tenant_id, voided_at)
  WHERE status = 'void';

INSERT INTO _meta.schema_version (version, description)
VALUES (248, 'Void refund stamp: retail_sales voided_at/voided_by/void_till_counter_no/void_branch_id/void_cash_refund_paisa stamped at void (audit backfill for old voids) so a cross-day/counter/branch void refund leaves the paying drawer and the sale day keeps the cash it counted')
ON CONFLICT (version) DO NOTHING;
