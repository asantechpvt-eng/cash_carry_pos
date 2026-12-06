-- Cashcarry cutover purge — run as pos on asantech_pos_cashcarry AFTER restoring a fresh
-- dump of the shared DB (dump taken BEFORE the shared cashcarry tenant was
-- suspended, so the cashcarry tenant row in the dump is status='active').
-- Leaves exactly one tenant (cashcarry) and zero platform admins.
-- The journal_lines_balance trigger must be disabled during the tenant
-- cascade delete: mid-cascade a journal transiently drops below 2 lines
-- and the trigger would abort the whole delete. Re-enabled right after.
-- Idempotent for the trigger state; the deletes are one-shot by design.
DELETE FROM retail_sales WHERE tenant_id <> '5659df28-191d-46e7-8cc6-276d7580fc5d';
ALTER TABLE journal_lines DISABLE TRIGGER journal_lines_balance;
DELETE FROM tenants WHERE slug <> 'cashcarry';
DELETE FROM platform_admins;
ALTER TABLE journal_lines ENABLE TRIGGER journal_lines_balance;
SELECT 'tenants_left=' || count(*) FROM tenants;
SELECT 'platform_admins_left=' || count(*) FROM platform_admins;
SELECT 'cashcarry_status=' || status FROM tenants WHERE slug = 'cashcarry';
SELECT 'unbalanced_cashcarry_journals=' || count(*) FROM journal_entries je WHERE je.tenant_id = '5659df28-191d-46e7-8cc6-276d7580fc5d' AND (SELECT count(*) FROM journal_lines jl WHERE jl.entry_id = je.id) < 2;
SELECT 'unbalanced_amount_cashcarry_journals=' || count(*) FROM journal_entries je WHERE je.tenant_id = '5659df28-191d-46e7-8cc6-276d7580fc5d' AND (SELECT coalesce(sum(debit_paisa),0) - coalesce(sum(credit_paisa),0) FROM journal_lines jl WHERE jl.entry_id = je.id) <> 0;
