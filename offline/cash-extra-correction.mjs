// Cash Extra correction (owner Dec 30, 2026) — ONE exact record.
//
// What happened on the owner's MAIN computer: the pending day
// 27 Dec 2026 carried Counter 1's Rs 155 sale, all by card. The
// day's close on MAIN presented an empty Rs 0 session (the real
// session lived on the counter's own computer), the owner
// counted the Rs 155 he knew as the day's sale, and the books
// wrote it as Cash Extra income — the same Rs 155 counted twice
// (once as the card sale, once as extra cash income), with a
// manual-profit row and a journal entry (Dr Cash / Cr Other
// Income) to match.
//
// This repair corrects THAT record and nothing else. It is
// keyed to the exact rows the wrong close wrote (ids + amount +
// date all must match), it reverses the journal instead of
// deleting history, it removes the manual-profit row the same
// way the app's own variance correction does, and it restates
// the count row to the day's true figures (counted Rs 0 — the
// drawer held no cash from a card-only day — expected Rs 0,
// variance Rs 0, next float Rs 0). Idempotent: once the manual
// profit is gone or a reversal exists, it never runs again. On
// any computer without this exact record it is a no-op.
//
// After the local correction, the count row's changed figures
// ride the normal session-close sync (with supersedes), so the
// live copy corrects itself through the receiver's own variance
// re-sync — the same path any re-close takes.

export const DEC30_CASH_EXTRA = {
  manualProfitId: "1182cf81-0904-4615-aaf8-7b149c2bdcfa",
  journalEntryId: "3cf97bea-14b4-47f2-80e6-0453c0ab50d0",
  cashCountId: "40439221-2059-4df7-b553-d9eebb3f425e",
  amountPaisa: 15500,
  profitDate: "2026-12-27",
  source: "Cash Extra — Counter 1",
};

const CORRECTION_NOTE =
  "Corrected Dec 30, 2026: the Rs 155 counted here was the day's card sale, not drawer cash — the Cash Extra entry was reversed and the day now stands at its true figures.";

export async function correctDec30CashExtra(client, tenantId) {
  const K = DEC30_CASH_EXTRA;
  const profit = (
    await client.query(
      `SELECT id, journal_entry_id, source_cash_count_id, amount_paisa,
              profit_date::text AS profit_date, source, created_by
         FROM retail_manual_profits WHERE id = $1 AND tenant_id = $2`,
      [K.manualProfitId, tenantId],
    )
  ).rows[0];
  if (!profit) return { corrected: false, reason: "record-not-found" };
  if (
    Number(profit.amount_paisa) !== K.amountPaisa ||
    String(profit.profit_date).slice(0, 10) !== K.profitDate ||
    String(profit.journal_entry_id ?? "") !== K.journalEntryId ||
    String(profit.source_cash_count_id ?? "") !== K.cashCountId ||
    String(profit.source ?? "") !== K.source
  ) {
    return { corrected: false, reason: "record-differs" };
  }
  const existingReversal = (
    await client.query(
      `SELECT id FROM journal_entries
        WHERE tenant_id = $1 AND reverses_entry_id = $2 LIMIT 1`,
      [tenantId, K.journalEntryId],
    )
  ).rows[0];
  if (existingReversal) return { corrected: false, reason: "already-reversed" };

  const entry = (
    await client.query(
      `SELECT id, branch_id, entry_date::text AS entry_date, posted_by
         FROM journal_entries WHERE id = $1 AND tenant_id = $2`,
      [K.journalEntryId, tenantId],
    )
  ).rows[0];
  if (!entry) return { corrected: false, reason: "journal-not-found" };
  const lines = (
    await client.query(
      `SELECT account_id, debit_paisa, credit_paisa FROM journal_lines
        WHERE entry_id = $1 ORDER BY created_at, id`,
      [K.journalEntryId],
    )
  ).rows;
  if (lines.length !== 2) return { corrected: false, reason: "journal-lines-differ" };

  const count = (
    await client.query(
      `SELECT id, counted_cash_paisa, expected_cash_paisa, variance_paisa, note
         FROM retail_cash_counts WHERE id = $1 AND tenant_id = $2`,
      [K.cashCountId, tenantId],
    )
  ).rows[0];
  if (
    !count ||
    Number(count.counted_cash_paisa) !== K.amountPaisa ||
    Number(count.expected_cash_paisa) !== 0 ||
    Number(count.variance_paisa) !== K.amountPaisa
  ) {
    return { corrected: false, reason: "count-differs" };
  }

  await client.query("BEGIN");
  try {
    const reversal = (
      await client.query(
        `INSERT INTO journal_entries
           (id, tenant_id, branch_id, entry_date, source, source_ref, memo,
            reverses_entry_id, posted_by)
         VALUES (gen_random_uuid(), $1, $2, $3::date, 'manual', $4,
                 'Cash Extra corrected — reversal', $5, $6)
         RETURNING id`,
        [tenantId, entry.branch_id, entry.entry_date, K.manualProfitId, K.journalEntryId, entry.posted_by],
      )
    ).rows[0];
    for (const line of lines) {
      await client.query(
        `INSERT INTO journal_lines (id, tenant_id, entry_id, account_id, debit_paisa, credit_paisa)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
        [tenantId, reversal.id, line.account_id, Number(line.credit_paisa), Number(line.debit_paisa)],
      );
    }
    await client.query("DELETE FROM retail_manual_profits WHERE id = $1", [K.manualProfitId]);
    await client.query(
      `UPDATE retail_cash_counts
          SET counted_cash_paisa = 0, expected_cash_paisa = 0,
              variance_paisa = 0, next_float_paisa = 0,
              note = CASE WHEN note IS NULL OR note = '' THEN $2
                          ELSE note || ' — ' || $2 END,
              updated_at = now()
        WHERE id = $1`,
      [K.cashCountId, CORRECTION_NOTE],
    );
    await client.query("COMMIT");
    // Audit is best-effort and deliberately OUTSIDE the
    // correction transaction: a shape difference in the audit
    // table must never roll the correction itself back.
    await client.query(
      `INSERT INTO audit_log (tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, $3, 'retail.day_close.cash_extra_corrected', 'retail_cash_counts', $4, $5::jsonb)`,
      [
        tenantId, entry.branch_id, entry.posted_by, K.cashCountId,
        JSON.stringify({
          amount_paisa: K.amountPaisa,
          business_date: K.profitDate,
          reversed_journal_entry_id: K.journalEntryId,
          reversal_journal_entry_id: reversal.id,
          removed_manual_profit_id: K.manualProfitId,
        }),
      ],
    ).catch(() => {});
    return { corrected: true, reversalEntryId: reversal.id };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  }
}
