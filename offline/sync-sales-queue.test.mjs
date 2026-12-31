// Sale queue uuid/text cast + honest finish (owner Jan 1, 2027):
// offline_outbox.entity_id is uuid while retail_sales.client_ref
// is text, and Postgres has no uuid = text operator. The queue
// query compared them directly, threw on its FIRST query, and
// the caller only logged the error — so no bill ever queued,
// the outbox looked drained, and a run could still report ok
// while its own compare showed sales missing on live. Proven on
// a real two-instance run (offline bill never reached live).
// These tests pin both halves of the fix: the cast in every
// sale/outbox comparison, and the regular run path refusing to
// call itself finished while the compare is behind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { queueLocalSales } from "./sync-worker.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workerSrc = readFileSync(join(here, "sync-worker.mjs"), "utf8");
const moneySrc = readFileSync(join(here, "money-queue.mjs"), "utf8");

test("no bare uuid = text comparison against client_ref remains", () => {
  assert.ok(
    !workerSrc.includes("o.entity_id = s.client_ref"),
    "sync-worker queueLocalSales must cast entity_id::text",
  );
  assert.ok(
    !moneySrc.includes("o.entity_id = s.client_ref"),
    "money-queue sale_void must cast entity_id::text",
  );
  assert.equal(
    workerSrc.split("o.entity_id::text = s.client_ref").length - 1,
    3,
    "all three queueLocalSales comparisons carry the cast",
  );
  assert.equal(
    moneySrc.split("o.entity_id::text = s.client_ref").length - 1,
    1,
    "the sale_void comparison carries the cast",
  );
});

test("the regular run path gates ok on the compare, not just the queue", () => {
  assert.match(
    workerSrc,
    /const runOk =\s*\n?\s*!pushed\.error && !pullSkipped && pendingAllowed === 0 && parkedCount === 0 && !compareBehind;/,
    "runOk must include !compareBehind",
  );
  assert.ok(
    workerSrc.includes('"still-missing-on-live"'),
    "a compare-behind run names its reason",
  );
  assert.ok(
    workerSrc.includes("Some data is still only on this computer"),
    "a compare-behind run tells the owner what is missing",
  );
});

// A fake client with Postgres' type strictness: the uncast
// comparison throws exactly like the real database did.
function strictFakeDb() {
  const inserts = [];
  const sale = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    tenant_id: "tenant-1",
    branch_id: "11111111-1111-4111-8111-111111111111",
    client_ref: "8dab6ca0-37da-4985-8e8e-660c3000f60c",
    status: "completed",
    sale_date_text: "2026-12-31",
    total_paisa: 10000,
    discount_paisa: 0,
  };
  return {
    inserts,
    async query(sql, params = []) {
      if (sql.startsWith("ALTER TABLE")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM retail_sales s")) {
        if (sql.includes("o.entity_id = s.client_ref")) {
          throw new Error("operator does not exist: uuid = text");
        }
        return { rows: [sale], rowCount: 1 };
      }
      if (sql.includes("FROM retail_sale_items")) {
        return {
          rows: [{
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            sale_id: sale.id,
            product_id: "11111111-1111-4111-8111-111111111111",
            qty: 1,
            unit_price_paisa: 10000,
            discount_paisa: 0,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM retail_sale_returns")) {
        throw new Error("relation does not exist in fake");
      }
      if (sql.includes("INSERT INTO offline_outbox")) {
        inserts.push(params);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
}

test("queueLocalSales queues a completed bill under its client_ref", async () => {
  const db = strictFakeDb();
  const queued = await queueLocalSales(db);
  assert.equal(queued, 1, "the bill queues instead of throwing");
  assert.equal(db.inserts.length, 1);
  assert.equal(
    db.inserts[0][2],
    "8dab6ca0-37da-4985-8e8e-660c3000f60c",
    "the outbox row is keyed by the sale's client_ref",
  );
});
