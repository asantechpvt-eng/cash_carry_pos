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
//
// HARDENING (v1.1.192, owner Dec 30, 2026): on the owner's MAIN
// the correction silently never applied under 190/191 — the
// seed called it inside a `.catch(() => {})` (any error vanished
// without a trace) and BOTH fast paths could skip the seed pass
// for a whole version (the seed's `.seed-checked-<version>`
// marker and the launcher's ready-state cache), so one buried
// failure on the first start of a version meant it never ran
// again. Now:
//   * the launcher runs `runDec30CashExtraCorrectionStandalone`
//     on EVERY start, ready-cache or not, on its OWN connection
//     with generous timeouts and retries on lock/timeout errors;
//   * every outcome is LOGGED (corrected / already applied and
//     verified / not present on this computer / refused with the
//     exact field diffs / failed with the error) — never silent;
//   * a machine-readable result is written to
//     cash-extra-correction.json in the app data folder, and the
//     end state is re-read and verified after any write;
//   * a refusal still changes NOTHING — the record must match
//     exactly, but now the log says precisely what differed.

import { writeFileSync } from "node:fs";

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

const LOG_PREFIX = "[cash-extra-correction]";

// Field-level diffs on the manual-profit row (empty = exact
// match). Pure — unit-tested.
export function cashExtraProfitDiffs(profit) {
  const K = DEC30_CASH_EXTRA;
  if (!profit) return ["manual profit row: missing"];
  const diffs = [];
  if (Number(profit.amount_paisa) !== K.amountPaisa) {
    diffs.push(`amount_paisa: expected ${K.amountPaisa}, found ${profit.amount_paisa}`);
  }
  if (String(profit.profit_date).slice(0, 10) !== K.profitDate) {
    diffs.push(`profit_date: expected ${K.profitDate}, found ${String(profit.profit_date).slice(0, 10)}`);
  }
  if (String(profit.journal_entry_id ?? "") !== K.journalEntryId) {
    diffs.push(`journal_entry_id: expected ${K.journalEntryId}, found ${profit.journal_entry_id ?? "null"}`);
  }
  if (String(profit.source_cash_count_id ?? "") !== K.cashCountId) {
    diffs.push(`source_cash_count_id: expected ${K.cashCountId}, found ${profit.source_cash_count_id ?? "null"}`);
  }
  if (String(profit.source ?? "") !== K.source) {
    diffs.push(`source: expected "${K.source}", found "${profit.source ?? "null"}"`);
  }
  return diffs;
}

// Field-level diffs on the cash-count row (empty = the row still
// carries the wrong close's figures, so the correction applies).
// Pure — unit-tested.
export function cashExtraCountDiffs(count) {
  const K = DEC30_CASH_EXTRA;
  if (!count) return ["cash count row: missing"];
  const diffs = [];
  if (Number(count.counted_cash_paisa) !== K.amountPaisa) {
    diffs.push(`counted_cash_paisa: expected ${K.amountPaisa}, found ${count.counted_cash_paisa}`);
  }
  if (Number(count.expected_cash_paisa) !== 0) {
    diffs.push(`expected_cash_paisa: expected 0, found ${count.expected_cash_paisa}`);
  }
  if (Number(count.variance_paisa) !== K.amountPaisa) {
    diffs.push(`variance_paisa: expected ${K.amountPaisa}, found ${count.variance_paisa}`);
  }
  return diffs;
}

// Classify the record's end state from a snapshot. Pure —
// unit-tested. States:
//   pending — the wrong record is present and unreversed
//   applied — profit gone, reversal exists, count restated 0/0/0/0
//   absent  — this computer never had the record
//   partial — anything else (outside interference; hands off)
export function classifyCashExtraState({ profitPresent, reversalPresent, count }) {
  const K = DEC30_CASH_EXTRA;
  if (profitPresent && !reversalPresent) return "pending";
  const countRestated =
    !!count &&
    Number(count.counted_cash_paisa) === 0 &&
    Number(count.expected_cash_paisa) === 0 &&
    Number(count.variance_paisa) === 0 &&
    Number(count.next_float_paisa ?? 0) === 0;
  if (!profitPresent && reversalPresent && countRestated) return "applied";
  const countStillWrong =
    !!count &&
    Number(count.counted_cash_paisa) === K.amountPaisa &&
    Number(count.expected_cash_paisa) === 0 &&
    Number(count.variance_paisa) === K.amountPaisa;
  if (!profitPresent && !reversalPresent && !countStillWrong) return "absent";
  return "partial";
}

async function fetchProfit(client, tenantId) {
  return (
    await client.query(
      `SELECT id, journal_entry_id, source_cash_count_id, amount_paisa,
              profit_date::text AS profit_date, source, created_by
         FROM retail_manual_profits WHERE id = $1 AND tenant_id = $2`,
      [DEC30_CASH_EXTRA.manualProfitId, tenantId],
    )
  ).rows[0] ?? null;
}

async function fetchReversal(client, tenantId) {
  return (
    await client.query(
      `SELECT id FROM journal_entries
        WHERE tenant_id = $1 AND reverses_entry_id = $2 LIMIT 1`,
      [tenantId, DEC30_CASH_EXTRA.journalEntryId],
    )
  ).rows[0] ?? null;
}

async function fetchCount(client, tenantId) {
  return (
    await client.query(
      `SELECT id, counted_cash_paisa, expected_cash_paisa, variance_paisa,
              next_float_paisa, note
         FROM retail_cash_counts WHERE id = $1 AND tenant_id = $2`,
      [DEC30_CASH_EXTRA.cashCountId, tenantId],
    )
  ).rows[0] ?? null;
}

// Read-only end-state inspection (no writes ever). Sequential
// on purpose: one pg client runs one query at a time.
export async function inspectDec30CashExtra(client, tenantId) {
  const profit = await fetchProfit(client, tenantId);
  const reversal = await fetchReversal(client, tenantId);
  const count = await fetchCount(client, tenantId);
  return {
    state: classifyCashExtraState({
      profitPresent: !!profit,
      reversalPresent: !!reversal,
      count,
    }),
    profitPresent: !!profit,
    reversalPresent: !!reversal,
    reversalEntryId: reversal?.id ?? null,
    count: count
      ? {
          counted: Number(count.counted_cash_paisa),
          expected: Number(count.expected_cash_paisa),
          variance: Number(count.variance_paisa),
          nextFloat: Number(count.next_float_paisa ?? 0),
        }
      : null,
  };
}

export async function correctDec30CashExtra(client, tenantId) {
  const K = DEC30_CASH_EXTRA;
  const profit = await fetchProfit(client, tenantId);
  if (!profit) return { corrected: false, reason: "record-not-found" };
  const profitDiffs = cashExtraProfitDiffs(profit);
  if (profitDiffs.length > 0) {
    return { corrected: false, reason: "record-differs", diffs: profitDiffs };
  }
  const existingReversal = await fetchReversal(client, tenantId);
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
  if (lines.length !== 2) {
    return {
      corrected: false,
      reason: "journal-lines-differ",
      diffs: [`journal lines: expected 2, found ${lines.length}`],
    };
  }

  const count = await fetchCount(client, tenantId);
  const countDiffs = cashExtraCountDiffs(count);
  if (countDiffs.length > 0) {
    return { corrected: false, reason: "count-differs", diffs: countDiffs };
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

function isTransientCorrectionError(e) {
  const code = String(e?.code ?? "");
  if (
    ["55P03", "57014", "40P01", "53300", "57P03", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(code)
  ) {
    return true;
  }
  return /lock|timeout|deadlock|starting up|connection terminated|connection reset/i.test(
    String(e?.message ?? e ?? ""),
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Standalone every-start runner (v1.1.192 hardening): its OWN
// connection (never the seed's shared, tight-timeout client),
// retries on transient lock/timeout errors, logs EVERY outcome,
// verifies the end state after writing, and records the outcome
// as JSON when `resultFile` is given. NEVER throws — a failed
// correction must not block the shop from opening, but it must
// never be silent either: it logs loudly and runs again on the
// next start.
export async function runDec30CashExtraCorrectionStandalone(adminUrl, opts = {}) {
  const log = typeof opts.log === "function" ? opts.log : (m) => console.log(m);
  const say = (m) => log(`${LOG_PREFIX} ${m}`);
  let outcome = { status: "error", at: new Date().toISOString() };
  try {
    const { default: pg } = await import("pg");
    const delays = [1500, 4000, 10000];
    for (let attempt = 1; attempt <= delays.length + 1; attempt++) {
      const client = new pg.Client({
        connectionString: adminUrl,
        connectionTimeoutMillis: 10_000,
        query_timeout: 60_000,
        statement_timeout: 60_000,
        lock_timeout: 20_000,
      });
      try {
        await client.connect();
        const tenant = (
          await client.query(
            "SELECT id FROM tenants WHERE slug IN ('cashcarry', 'offline-demo') ORDER BY slug LIMIT 1",
          )
        ).rows[0];
        if (!tenant) {
          say("no shop tenant found yet — skipped (will run again on the next start).");
          outcome = { status: "no-tenant", at: new Date().toISOString() };
          break;
        }
        const tenantId = tenant.id;
        const before = await inspectDec30CashExtra(client, tenantId);
        if (before.state === "applied") {
          say(
            `already applied and verified — the 27 Dec Rs 155 Cash Extra stands reversed (reversal ${before.reversalEntryId}), the count row stands at 0/0/0. Nothing to do.`,
          );
          outcome = { status: "applied", reversalEntryId: before.reversalEntryId, at: new Date().toISOString() };
          break;
        }
        if (before.state === "absent") {
          say("the 27 Dec Rs 155 Cash Extra record is not present on this computer — nothing to correct.");
          outcome = { status: "absent", at: new Date().toISOString() };
          break;
        }
        if (before.state === "partial") {
          say(
            `WARNING: partial correction state (profit present: ${before.profitPresent}, reversal present: ${before.reversalPresent}, count: ${JSON.stringify(before.count)}) — nothing was changed. Please share this log with support.`,
          );
          outcome = { status: "partial", detail: before, at: new Date().toISOString() };
          break;
        }
        // state === "pending" — the exact wrong record is here.
        const res = await correctDec30CashExtra(client, tenantId);
        if (!res.corrected) {
          say(
            `could NOT correct the 27 Dec Rs 155 Cash Extra: ${res.reason}${res.diffs ? ` — ${res.diffs.join("; ")}` : ""} — nothing was changed.`,
          );
          outcome = { status: "refused", reason: res.reason, diffs: res.diffs ?? [], at: new Date().toISOString() };
          break;
        }
        const after = await inspectDec30CashExtra(client, tenantId);
        if (after.state === "applied") {
          say(
            `CORRECTED the 27 Dec Rs 155 Cash Extra: journal entry reversed (reversal ${res.reversalEntryId}), manual profit removed, count row restated to counted 0 / expected 0 / variance 0 — end state verified.`,
          );
          outcome = { status: "corrected", reversalEntryId: res.reversalEntryId, at: new Date().toISOString() };
        } else {
          say(
            `WARNING: correction wrote but the end state reads "${after.state}" instead of "applied" (count: ${JSON.stringify(after.count)}) — please share this log with support.`,
          );
          outcome = { status: "mismatch", detail: after, at: new Date().toISOString() };
        }
        break;
      } catch (e) {
        if (isTransientCorrectionError(e) && attempt <= delays.length) {
          say(`attempt ${attempt} failed (${e?.message || e}) — retrying.`);
          await sleep(delays[attempt - 1]);
          continue;
        }
        say(
          `FAILED after ${attempt} attempt(s): ${e?.message || e} — nothing was changed by this attempt; the correction runs again on the next start.`,
        );
        outcome = { status: "error", error: String(e?.message || e), at: new Date().toISOString() };
        break;
      } finally {
        await client.end().catch(() => {});
      }
    }
  } catch (e) {
    // The runner itself must never take startup down with it.
    try { say(`runner error: ${e?.message || e}`); } catch { /* log is best-effort */ }
    outcome = { status: "error", error: String(e?.message || e), at: new Date().toISOString() };
  }
  if (opts.resultFile) {
    try {
      writeFileSync(
        opts.resultFile,
        JSON.stringify(
          { ...outcome, version: process.env.OFFLINE_VERSION || "dev", record: "dec30-cash-extra-rs155" },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
    } catch { /* result file is best-effort; the log line above is the record */ }
  }
  return outcome;
}
