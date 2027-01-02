// Speed Dec 26 (owner: "offline app full tez chly") — the product
// searches must go through retail_product_search_ids() (migration
// 264). ILIKE is not leakproof, so under RLS the planner cannot
// serve the inline ILIKE searches from the pg_trgm indexes and
// every search scanned the tenant's whole ~47k catalog; the
// SECURITY DEFINER function (auth_lookup pattern) resolves the
// identical match set through the indexes. These pins keep the
// fast path from silently regressing to the inline scans.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), "utf8");
}

test("migration 264 defines the SECURITY DEFINER search function", () => {
  const sql = read("infra/db/init/264_retail_product_search_ids.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION retail_product_search_ids\(/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION retail_product_search_ids/);
  // The three scopes the call sites rely on.
  for (const scope of ["'counter'", "'catalog'", "'picker'"]) {
    assert.ok(sql.includes(scope), `scope ${scope} handled`);
  }
});

test("counter catalog search uses the fast id-set path", () => {
  const store = read("apps/app/lib/retail-sale-store.ts");
  assert.match(
    store,
    /retail_product_search_ids\(\$1, 'counter', NULL, NULL, \$2, NULL, \$3\)/,
  );
  assert.match(
    store,
    /retail_product_search_ids\(\$1, 'counter', \$2, \$3, NULL, \$4, NULL\)/,
  );
});

test("counter route passes tenantId and picker uses the fast path", () => {
  const route = read("apps/app/app/api/retail/counter/route.ts");
  assert.match(route, /tenantId: session\.tenantId/);
  assert.match(route, /retail_product_search_ids\(\$1, 'picker', \$2, \$3, \$4, \$5, \$6\)/);
});

test("products route search uses the catalog fast path", () => {
  const route = read("apps/app/app/api/retail/products/route.ts");
  assert.match(route, /retail_product_search_ids\(\$\$\{base \+ 1\}, 'catalog'/);
});

test("stock + returns searches use the fast path", () => {
  const stock = read("apps/app/lib/retail-stock-store.ts");
  assert.match(stock, /retail_product_search_ids\(\$\$\{b \+ 1\}, 'picker'/);
  const returns = read("apps/app/lib/retail-returns-store.ts");
  assert.match(
    returns,
    /retail_product_search_ids\(\$1, 'counter', \$2, \$3, \$4, \$5, \$6\)/,
  );
});

test("migration 270 adds the scan-prefix alt with full-code precedence", () => {
  const sql = read("infra/db/init/270_retail_search_ids_scan_prefix.sql");
  // The old 6-argument signature is dropped and the new one
  // carries the digits-tail alt as a defaulted trailing param.
  assert.match(
    sql,
    /DROP FUNCTION IF EXISTS retail_product_search_ids\(uuid, text, text, text, text, text\[\]\);/,
  );
  assert.match(sql, /p_code_exact_alt text DEFAULT NULL/);
  // Full-code precedence lives inside the function: the alt set
  // is gated on the primary set being empty.
  assert.match(sql, /primary_hits/);
  assert.match(
    sql,
    /SELECT id FROM alt_hits\s+WHERE NOT EXISTS \(SELECT 1 FROM primary_hits\)/,
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION retail_product_search_ids\(uuid, text, text, text, text, text\[\], text\) TO pos_app/,
  );
});
