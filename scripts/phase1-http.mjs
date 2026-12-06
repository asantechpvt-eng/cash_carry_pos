// Phase 1 (Menu & Settings) HTTP tests against the STAGING app.
// Usage: node phase1-http.mjs <path-to-STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000 — the compose network)
//
// Assertions:
//   1. Unauthenticated API call -> 401.
//   2. Tenant A: create category + item — Rs "380.50" is stored as 38050
//      integer paisa (never a float).
//   3. Tenant isolation over the API: B cannot see A's category/item/deal;
//      A's branch is a 404 for B (floors endpoint).
//   4. Deal happy path (with A's item) is created and listed with items.
//   5. CSV import creates rows idempotently (re-run skips) and is
//      tenant-scoped (B does not see the imported item).
//   6. Discount validation: percent > 100 -> 400; fixed rule with cap
//      smaller than the value -> 400; valid rule stores min-bill/cap paisa.
//   7. Item price with 3 decimal places -> 400.
//   8. Tax profiles: setting a second default leaves exactly one default.
//   9. Floors/tables happy path under A's branch.
// Prints one PASS/FAIL line per assertion; exit code = failures.

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase1-http.mjs <STAGING_TEST_USERS.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}

const TS = Date.now().toString(36);
let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}

function cookieFrom(res) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
}

async function login(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return cookieFrom(res);
}

async function call(cookie, method, path, body) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// ---- setup: log in both tenants -------------------------------------------
const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging tenants A/B");
  process.exit(1);
}

// ---- 1. unauthenticated -> 401 ---------------------------------------------
{
  const r = await call(null, "GET", "/api/menu/categories");
  report(r.status === 401, "1. unauthenticated /api/menu/categories is 401", `status=${r.status}`);
}

// ---- 2. A creates category + item; paisa storage ---------------------------
let categoryId = null;
let itemId = null;
{
  const cat = await call(cookieA, "POST", "/api/menu/categories", { name: `P1 Burgers ${TS}` });
  categoryId = cat.data?.category?.id ?? null;
  const item = await call(cookieA, "POST", "/api/menu/items", {
    name: `P1 Zinger ${TS}`,
    categoryId,
    price: "380.50",
    variants: [{ name: "Large", price: "480" }],
  });
  itemId = item.data?.item?.id ?? null;
  const ok =
    cat.status === 201 &&
    item.status === 201 &&
    item.data?.item?.price_paisa === 38050 &&
    item.data?.item?.variants?.[0]?.price_paisa === 48000;
  report(ok, "2. A creates category+item; Rs 380.50 stored as 38050 paisa", `cat=${cat.status} item=${item.status} paisa=${item.data?.item?.price_paisa}`);
}

// ---- 3. isolation over the API ----------------------------------------------
{
  const bCats = await call(cookieB, "GET", "/api/menu/categories");
  const bItems = await call(cookieB, "GET", "/api/menu/items");
  const bSeesCat = (bCats.data?.categories ?? []).some((c) => c.id === categoryId);
  const bSeesItem = (bItems.data?.items ?? []).some((i) => i.id === itemId);
  const branchesA = await call(cookieA, "GET", "/api/branches");
  const aBranchId = branchesA.data?.branches?.[0]?.id;
  const bFloors = await call(cookieB, "GET", `/api/branches/${aBranchId}/floors`);
  const ok = !bSeesCat && !bSeesItem && bFloors.status === 404;
  report(ok, "3. B sees none of A's menu; A's branch floors are 404 for B", `cat=${bSeesCat} item=${bSeesItem} floors=${bFloors.status}`);
}

// ---- 4. deal happy path -------------------------------------------------------
{
  const deal = await call(cookieA, "POST", "/api/menu/deals", {
    name: `P1 Deal ${TS}`,
    price: "999",
    items: [{ itemId, qty: 2, slotLabel: "Main" }],
  });
  const list = await call(cookieA, "GET", "/api/menu/deals");
  const found = (list.data?.deals ?? []).find((d) => d.id === deal.data?.deal?.id);
  const bList = await call(cookieB, "GET", "/api/menu/deals");
  const bSees = (bList.data?.deals ?? []).some((d) => d.id === deal.data?.deal?.id);
  const ok =
    deal.status === 201 &&
    found?.price_paisa === 99900 &&
    found?.items?.[0]?.qty === 2 &&
    !bSees;
  report(ok, "4. A creates deal (Rs 999 -> 99900 paisa, items attached); B cannot see it", `deal=${deal.status} price=${found?.price_paisa} bSees=${bSees}`);
}

// ---- 5. CSV import: creates, idempotent, tenant-scoped ----------------------
{
  const csv = [
    "category,item,price",
    `P1 Imported ${TS},P1 Imported Item ${TS},250.75`,
    `P1 Burgers ${TS},P1 Zinger ${TS},380.50`,
  ].join("\n");
  const first = await call(cookieA, "POST", "/api/menu/import", { csv });
  const second = await call(cookieA, "POST", "/api/menu/import", { csv });
  const itemsA = await call(cookieA, "GET", "/api/menu/items");
  const imported = (itemsA.data?.items ?? []).find((i) => i.name === `P1 Imported Item ${TS}`);
  const itemsB = await call(cookieB, "GET", "/api/menu/items");
  const bSees = (itemsB.data?.items ?? []).some((i) => i.name === `P1 Imported Item ${TS}`);
  const s1 = first.data?.summary;
  const s2 = second.data?.summary;
  const ok =
    first.status === 200 &&
    s1?.created?.items === 1 &&
    s1?.created?.categories === 1 &&
    imported?.price_paisa === 25075 &&
    s2?.created?.items === 0 &&
    (s2?.skipped ?? 0) >= 2 &&
    !bSees;
  report(ok, "5. CSV import creates once, re-run skips, B cannot see imported item", `created=${JSON.stringify(s1?.created)} rerun.created.items=${s2?.created?.items} skipped=${s2?.skipped} bSees=${bSees}`);
}

// ---- 6. discount rule validation ---------------------------------------------
{
  const badPercent = await call(cookieA, "POST", "/api/menu/discount-rules", {
    name: `P1 Bad Percent ${TS}`, type: "percent", valuePercent: 150,
  });
  const badCap = await call(cookieA, "POST", "/api/menu/discount-rules", {
    name: `P1 Bad Cap ${TS}`, type: "fixed", value: "500", cap: "100",
  });
  const good = await call(cookieA, "POST", "/api/menu/discount-rules", {
    name: `P1 Staff Meal ${TS}`, type: "percent", valuePercent: 12,
    minBill: "1000", cap: "300", requiresApproval: true,
  });
  const rule = good.data?.rule;
  const ok =
    badPercent.status === 400 &&
    badCap.status === 400 &&
    good.status === 201 &&
    rule?.min_bill_paisa === 100000 &&
    rule?.cap_paisa === 30000 &&
    rule?.requires_approval === true;
  report(ok, "6. discount validation: 150% rejected, cap<value rejected, min-bill/cap stored as paisa", `badPercent=${badPercent.status} badCap=${badCap.status} good=${good.status} min=${rule?.min_bill_paisa} cap=${rule?.cap_paisa}`);
}

// ---- 7. 3-decimal price rejected ----------------------------------------------
{
  const bad = await call(cookieA, "POST", "/api/menu/items", {
    name: `P1 Bad Price ${TS}`, price: "38.055",
  });
  report(bad.status === 400, "7. price with 3 decimals is a 400 (no silent rounding)", `status=${bad.status}`);
}

// ---- 8. exactly one default tax profile ---------------------------------------
{
  await call(cookieA, "POST", "/api/settings/tax-profiles", {
    name: `P1 GST A ${TS}`, ratePercent: 18, isDefault: true,
  });
  await call(cookieA, "POST", "/api/settings/tax-profiles", {
    name: `P1 GST B ${TS}`, ratePercent: 16, isDefault: true,
  });
  const list = await call(cookieA, "GET", "/api/settings/tax-profiles");
  const defaults = (list.data?.taxProfiles ?? []).filter((t) => t.is_default);
  const ok = defaults.length === 1 && defaults[0].name === `P1 GST B ${TS}`;
  report(ok, "8. second default tax profile replaces the first (exactly one default)", `defaults=${defaults.length} name=${defaults[0]?.name}`);
}

// ---- 9. floors + tables happy path ----------------------------------------------
{
  const branchesA = await call(cookieA, "GET", "/api/branches");
  const branchId = branchesA.data?.branches?.[0]?.id;
  const floor = await call(cookieA, "POST", `/api/branches/${branchId}/floors`, { name: `P1 Rooftop ${TS}` });
  const table = await call(cookieA, "POST", `/api/branches/${branchId}/tables`, {
    name: `P1-T1-${TS}`, seats: 6, floorId: floor.data?.floor?.id,
  });
  const tables = await call(cookieA, "GET", `/api/branches/${branchId}/tables`);
  const found = (tables.data?.tables ?? []).find((t) => t.id === table.data?.table?.id);
  const ok = floor.status === 201 && table.status === 201 && found?.seats === 6 && found?.floor_id === floor.data?.floor?.id;
  report(ok, "9. A adds floor + table (6 seats) under its branch", `floor=${floor.status} table=${table.status} seats=${found?.seats}`);
}

console.log(failures === 0 ? "== PHASE1 HTTP: ALL PASSED ==" : `== PHASE1 HTTP: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
