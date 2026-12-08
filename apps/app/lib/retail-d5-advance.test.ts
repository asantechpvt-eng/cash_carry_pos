// Phase B/D5 store tests — advance / cake orders end to end
// (spec §4.5, §7 Phase B/D5), plus the consolidated report store.
// The stores run against fake in-memory PoolClients in the D3/D4
// pattern: each fake answers the exact SQL the stores issue and
// mutates its tables like Postgres would, so create → collect →
// deliver runs through the REAL store functions (including the
// REAL createRetailSale) end to end. Anything a fake cannot answer
// throws.
//
// Run: npm test (apps/app/package.json) — this file imports store
// modules, which need test-loader.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  cancelAdvanceOrder,
  collectAdvance,
  createAdvanceOrder,
  deliverAdvanceOrder,
  fetchAdvanceOrder,
} from "./bakery-advance-store.ts";
import { fetchConsolidatedReport } from "./retail-consolidated-store.ts";
import { allFeaturesEnabled } from "./feature-keys.ts";
import {
  applyBusinessTypeGate,
  gateFeatureKey,
  isBakeryNavAllowed,
  isDepartmentNavAllowed,
} from "./business-type.ts";
import type { SessionClaims } from "./api.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAIN = "11111111-1111-4111-8111-111111111111"; // Main Branch
const B2 = "22222222-2222-4222-8222-222222222222"; // Branch 2
const MAIN_STORE = "33333333-3333-4333-8333-333333333333";
const KARKHANA = "44444444-4444-4444-8444-444444444444";
const B2_STORE = "55555555-5555-4555-8555-555555555555";
const OWNER = "66666666-6666-4666-8666-666666666666";
const CUST = "77777777-7777-4777-8777-777777777777"; // Ayesha Khan
const CAKE = "88888888-8888-4888-8888-888888888888"; // Birthday Cake 1kg
const BREAD = "99999999-9999-4999-8999-999999999999"; // Milk Bread
const CB1 = "12121212-1212-4121-8121-212121212121"; // Cake, exp 2026-12-01, qty 5 @ 150000
const CB2 = "13131313-1313-4131-8131-313131313131"; // Cake, exp 2027-01-01, qty 3 @ 160000
const BB1 = "14141414-1414-4141-8141-414141414141"; // Bread, qty 10 @ 9000
const D_GROCERY = "15151515-1515-4151-8151-515151515151";
const D_CAKES = "16161616-1616-4161-8161-616161616161";

type Row = Record<string, unknown>;

const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);

function session(userId: string, role = "owner"): SessionClaims {
  return { userId, tenantId: TENANT, pinVerified: true, role };
}

/** In-memory Postgres stand-in for the advance store + the real
 *  createRetailSale path. Anything it cannot answer throws. */
class FakeDb {
  seq = 0;
  queries: string[] = [];
  branches: Row[] = [
    { id: MAIN, name: "Main Branch", is_active: true, created_at: "2026-11-01T00:00:00Z" },
    { id: B2, name: "Branch 2", is_active: true, created_at: "2026-11-02T00:00:00Z" },
  ];
  users: Row[] = [{ id: OWNER, branch_id: MAIN, role_name: "owner" }];
  locations: Row[] = [
    { id: MAIN_STORE, name: "Main Store", kind: "store", branch_id: MAIN, is_active: true },
    { id: KARKHANA, name: "Karkhana", kind: "godown", branch_id: MAIN, is_active: true },
    { id: B2_STORE, name: "Main Store — Branch 2", kind: "store", branch_id: B2, is_active: true },
  ];
  customers: Row[] = [
    { id: CUST, name: "Ayesha Khan", phone: "03001234567", customer_type: "retail", credit_limit_paisa: 5000000, is_active: true, merged_into_id: null },
  ];
  products: Row[] = [
    { id: CAKE, name: "Birthday Cake 1kg", category: "Cakes", department_id: D_CAKES, retail_price_paisa: 250000, wholesale_price_paisa: 220000, cost_paisa: 150000, is_sellable: true, is_active: true },
    { id: BREAD, name: "Milk Bread", category: "Bread", department_id: null, retail_price_paisa: 15000, wholesale_price_paisa: 12000, cost_paisa: 9000, is_sellable: true, is_active: true },
  ];
  batches: Row[] = [
    { id: CB1, product_id: CAKE, batch_no: "CB-1", expiry_date: "2026-12-01", received_at: "2026-11-01T00:00:00Z", qty_on_hand: 5, cost_paisa: 150000, location_id: MAIN_STORE },
    { id: CB2, product_id: CAKE, batch_no: "CB-2", expiry_date: "2027-01-01", received_at: "2026-11-02T00:00:00Z", qty_on_hand: 3, cost_paisa: 160000, location_id: MAIN_STORE },
    { id: BB1, product_id: BREAD, batch_no: "BB-1", expiry_date: null, received_at: "2026-11-01T00:00:00Z", qty_on_hand: 10, cost_paisa: 9000, location_id: MAIN_STORE },
  ];
  orders: Row[] = [];
  orderItems: Row[] = [];
  payments: Row[] = [];
  sales: Row[] = [];
  saleItems: Row[] = [];
  saleBatches: Row[] = [];
  ledger: Row[] = [];
  auditLog: Row[] = [];

  stamp(): string {
    this.seq += 1;
    return new Date(Date.UTC(2026, 10, 9, 0, 0, this.seq)).toISOString();
  }

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  product(id: string): Row | undefined {
    return this.products.find((p) => p.id === id);
  }

  batch(id: string): Row | undefined {
    return this.batches.find((b) => b.id === id);
  }

  outstanding(customerId: string): number {
    return this.ledger
      .filter((l) => l.customer_id === customerId)
      .reduce((s, l) => s + num(l.amount_paisa), 0);
  }

  async query(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, " ");
    this.queries.push(s);
    const ok = (rows: Row[]) => ({ rows, rowCount: rows.length });
    if (s.includes("INSERT INTO audit_log")) {
      this.auditLog.push({ action: params[2] });
      return ok([]);
    }
    // Month closing (183): no closed months in this fake.
    if (s.includes("FROM retail_closed_months")) {
      return ok([]);
    }
    if (s.includes("SELECT id FROM tenants WHERE id = $1 FOR UPDATE")) {
      return ok([{ id: TENANT }]);
    }
    if (s.includes("SELECT business_type FROM tenants WHERE id = $1")) {
      return ok([{ business_type: "bakery" }]);
    }
    if (s.includes("SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1")) {
      return ok([{ id: MAIN }]);
    }
    if (s.includes("SELECT id, branch_id FROM stock_locations WHERE tenant_id = $1")) {
      return ok(this.locations.map((l) => ({ id: l.id, branch_id: l.branch_id })));
    }
    if (s.includes("SELECT branch_id FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === params[0]);
      return ok(u ? [{ branch_id: u.branch_id }] : []);
    }
    // (Dec 8, 2026 — Branch Switcher) The stores read the actor's
    // branch AND role in one query: owner/supervisor are head-office
    // (never branch-bound). The fixture carries the role as role_name.
    if (s.includes("SELECT u.branch_id, lower(r.name) AS role_name")) {
      const u = this.users.find((x) => x.id === params[0]);
      return ok(
        u ? [{ branch_id: u.branch_id, role_name: (u.role_name as string | null) ?? null }] : [],
      );
    }
    if (s.includes("SELECT id FROM users WHERE id = $1")) {
      return ok(this.users.filter((x) => x.id === params[0]).map((x) => ({ id: x.id })));
    }
    if (s.includes("SELECT id, name, phone, credit_limit_paisa FROM customers")) {
      const c = this.customers.find((x) => x.id === params[0]);
      return ok(c ? [c] : []);
    }
    if (s.includes("SELECT id, customer_type, credit_limit_paisa")) {
      const c = this.customers.find((x) => x.id === params[0]);
      return ok(
        c ? [{ id: c.id, customer_type: c.customer_type, credit_limit_paisa: c.credit_limit_paisa }] : [],
      );
    }
    // (185) The sale store's customer fetch now joins the discount
    // type; these bakery fixtures carry no type/override.
    if (s.includes("t.discount_percent AS type_discount_percent")) {
      const c = this.customers.find((x) => x.id === params[0]);
      return ok(
        c
          ? [{
              id: c.id,
              customer_type: c.customer_type,
              credit_limit_paisa: c.credit_limit_paisa,
              discount_percent: null,
              type_discount_percent: null,
            }]
          : [],
      );
    }
    if (s.includes("FROM retail_customer_prices WHERE customer_id = $1")) {
      return ok([]);
    }
    if (s.includes("SELECT retail_tier_pricing_enabled FROM tenant_settings LIMIT 1")) {
      return ok([{ retail_tier_pricing_enabled: true }]);
    }
    if (s.includes("SELECT retail_schemes_enabled, retail_blind_close_enabled")) {
      return ok([{
        retail_schemes_enabled: false,
        retail_blind_close_enabled: false,
        retail_loyalty_enabled: false,
        retail_loyalty_points_per_100rs: 1,
        retail_loyalty_paisa_per_point: 100,
        retail_salesman_recovery_enabled: true,
      }]);
    }
    if (s.includes("SELECT retail_scale_barcode_enabled, retail_scale_barcode_prefix")) {
      return ok([{
        retail_scale_barcode_enabled: false,
        retail_scale_barcode_prefix: null,
        retail_gst_on_bills_enabled: false,
        retail_tax_authority: null,
      }]);
    }
    if (s.includes("SELECT fbr_enabled, fbr_invoice_prefix FROM tenant_settings LIMIT 1")) {
      return ok([{ fbr_enabled: false, fbr_invoice_prefix: null }]);
    }
    // (187, Candela completion T4; 188 T5; 190 T7) Counter
    // behaviour settings — the defaults keep the advance path
    // exactly as before.
    if (s.includes("SELECT retail_cashier_price_edit_enabled, retail_negative_stock_mode, retail_auto_hold_on_new_enabled, retail_default_salesperson_id, retail_item_wise_salesperson_enabled, retail_separate_line_per_scan, retail_cashier_backdate_enabled FROM tenant_settings LIMIT 1")) {
      return ok([{
        retail_cashier_price_edit_enabled: true,
        retail_negative_stock_mode: "block",
        retail_auto_hold_on_new_enabled: false,
        retail_default_salesperson_id: null,
        retail_item_wise_salesperson_enabled: false,
        retail_separate_line_per_scan: false,
        retail_cashier_backdate_enabled: true,
      }]);
    }
    if (s.includes("FROM retail_price_tiers WHERE product_id = $1 ORDER BY min_qty")) {
      return ok([]);
    }
    if (s.includes("SELECT id, name, retail_price_paisa, department_id, is_sellable, is_active FROM products WHERE id = $1")) {
      const p = this.product(params[0] as string);
      return ok(p ? [p] : []);
    }
    if (s.includes("FROM products WHERE id = $1 AND is_active = true AND is_sellable = true")) {
      const p = this.product(params[0] as string);
      return ok(p && p.is_active === true && p.is_sellable === true ? [p] : []);
    }
    if (s.includes("COALESCE(SUM(amount_paisa), 0) AS outstanding FROM credit_transactions WHERE customer_id = $1")) {
      return ok([{ outstanding: this.outstanding(params[0] as string) }]);
    }
    if (s.includes("SELECT id, qty_on_hand FROM stock_batches") && s.includes("FOR UPDATE")) {
      const productId = params[0] as string;
      const scopeIds = Array.isArray(params[1]) ? (params[1] as string[]) : [];
      const includeNull = s.includes("OR location_id IS NULL");
      const pool = this.batches
        .filter((b) => b.product_id === productId && num(b.qty_on_hand) > 0)
        .filter((b) => scopeIds.includes(b.location_id as string) || (b.location_id === null && includeNull))
        .sort((a, b) => {
          const ea = (a.expiry_date as string | null) ?? "9999-12-31";
          const eb = (b.expiry_date as string | null) ?? "9999-12-31";
          if (ea !== eb) return ea < eb ? -1 : 1;
          if (a.received_at !== b.received_at) return (a.received_at as string) < (b.received_at as string) ? -1 : 1;
          return (a.id as string) < (b.id as string) ? -1 : 1;
        });
      return ok(pool.map((b) => ({ id: b.id, qty_on_hand: b.qty_on_hand })));
    }
    if (s.includes("UPDATE stock_batches SET qty_on_hand = qty_on_hand - $2")) {
      const b = this.batch(params[0] as string)!;
      b.qty_on_hand = Math.round((num(b.qty_on_hand) - num(params[1])) * 1000) / 1000;
      return ok([]);
    }
    if (s.includes("INSERT INTO retail_sales")) {
      // Positional mapping must follow lib/retail-sale-store.ts: the
      // (145) checkout columns (payment_status, amount_received_paisa,
      // salesperson_name, note, sale_date) sit between payment_method
      // and rate_type — and the (173, Candela C5) columns
      // (salesperson_id, additional_note, receipt_adjustment_paisa,
      // receipt_adjustment_note, receipt_type, receipt_copies) sit
      // between salesperson_name and sale_date, shifting every later
      // index by 6 from the (145) layout.
      const row: Row = {
        id: this.nextId("sale"),
        tenant_id: params[0],
        branch_id: params[1],
        counter_no: params[2],
        cashier_user_id: params[3],
        customer_id: params[4],
        status: "completed",
        payment_method: params[5],
        payment_status: params[6],
        amount_received_paisa: params[7],
        salesperson_name: params[8],
        salesperson_id: params[9],
        note: params[10],
        additional_note: params[11],
        receipt_adjustment_paisa: params[12],
        receipt_adjustment_note: params[13],
        receipt_type: params[14],
        receipt_copies: params[15],
        sale_date: params[16],
        rate_type: params[17],
        subtotal_paisa: params[18],
        discount_paisa: params[19],
        total_paisa: params[20],
        given_paisa: params[21],
        change_paisa: params[22],
        scheme_discount_paisa: params[23],
        loyalty_redeem_paisa: params[24],
        loyalty_points_redeemed: params[25],
        loyalty_points_earned: params[26],
        client_ref: params[27],
        tax_paisa: params[28],
        tax_rate_percent: params[29],
        tax_inclusive: params[30],
        tax_authority: params[31],
        created_at: this.stamp(),
      };
      this.sales.push(row);
      return ok([row]);
    }
    if (s.includes("INSERT INTO credit_transactions")) {
      if (s.includes("'credit_sale'")) {
        this.ledger.push({
          id: this.nextId("ledger"),
          tenant_id: params[0],
          customer_id: params[1],
          kind: "credit_sale",
          amount_paisa: params[2],
          sale_id: params[3],
          note: params[4],
          created_by: params[5],
          approved_by: params[6],
          created_at: this.stamp(),
        });
      } else {
        this.ledger.push({
          id: this.nextId("ledger"),
          tenant_id: params[0],
          customer_id: params[1],
          kind: params[2],
          amount_paisa: params[3],
          note: params[4],
          created_by: params[5],
          created_at: this.stamp(),
        });
      }
      return ok([]);
    }
    if (s.includes("INSERT INTO retail_sale_items")) {
      const row: Row = {
        id: this.nextId("item"),
        tenant_id: params[0],
        sale_id: params[1],
        product_id: params[2],
        unit_id: params[3],
        product_name: params[4],
        unit_name: params[5],
        qty: params[6],
        factor_to_base: params[7],
        base_qty: params[8],
        unit_price_paisa: params[9],
        line_total_paisa: params[10],
        tax_paisa: params[11],
        department_id: params[12],
      };
      this.saleItems.push(row);
      return ok([row]);
    }
    if (s.includes("INSERT INTO retail_sale_batches")) {
      const row: Row = { id: this.nextId("salebatch"), tenant_id: params[0], sale_item_id: params[1], batch_id: params[2], qty: params[3] };
      this.saleBatches.push(row);
      return ok([row]);
    }
    if (s.includes("substring(order_no FROM 5)") && s.includes("bakery_advance_orders")) {
      const max = this.orders.reduce((m, o) => {
        const n = Number(String(o.order_no).slice(4));
        return Number.isFinite(n) && n > m ? n : m;
      }, 0);
      return ok([{ n: String(max + 1) }]);
    }
    if (s.includes("INSERT INTO bakery_advance_orders")) {
      const row: Row = {
        id: this.nextId("adv"),
        tenant_id: params[0],
        order_no: params[1],
        customer_id: params[2],
        delivery_date: params[3],
        status: "open",
        advance_paisa: 0,
        total_paisa: params[4],
        notes: params[5],
        cake_size: params[6],
        cake_flavour: params[7],
        message_on_cake: params[8],
        created_by: params[9],
        delivered_sale_id: null,
        delivered_total_paisa: null,
        created_at: this.stamp(),
      };
      this.orders.push(row);
      return ok([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO bakery_advance_order_items")) {
      const row: Row = {
        id: this.nextId("advitem"),
        tenant_id: params[0],
        order_id: params[1],
        product_id: params[2],
        product_name: params[3],
        qty: params[4],
        unit_price_paisa: params[5],
        created_at: this.stamp(),
      };
      this.orderItems.push(row);
      return ok([]);
    }
    if (s.includes("INSERT INTO bakery_advance_payments")) {
      const row: Row = {
        id: this.nextId("advpay"),
        tenant_id: params[0],
        order_id: params[1],
        amount_paisa: params[2],
        method: params[3],
        received_by: params[4],
        received_at: this.stamp(),
        created_at: this.stamp(),
      };
      this.payments.push(row);
      return ok([{ id: row.id }]);
    }
    if (s.includes("FROM bakery_advance_orders WHERE id = $1 FOR UPDATE")) {
      const o = this.orders.find((x) => x.id === params[0]);
      return ok(o ? [o] : []);
    }
    if (s.includes("FROM bakery_advance_orders o")) {
      if (s.includes("WHERE o.id = $1")) {
        const o = this.orders.find((x) => x.id === params[0]);
        if (!o) return ok([]);
        const c = this.customers.find((x) => x.id === o.customer_id)!;
        return ok([{ ...o, customer_name: c.name, customer_phone: c.phone }]);
      }
      let list = [...this.orders];
      if (s.includes("WHERE o.status = $1")) {
        list = list.filter((o) => o.status === params[0]);
      }
      return ok(
        list.map((o) => {
          const c = this.customers.find((x) => x.id === o.customer_id)!;
          return { ...o, customer_name: c.name, customer_phone: c.phone };
        }),
      );
    }
    if (s.includes("FROM bakery_advance_order_items")) {
      return ok(this.orderItems.filter((i) => i.order_id === params[0]));
    }
    if (s.includes("FROM bakery_advance_payments")) {
      return ok(this.payments.filter((p) => p.order_id === params[0]));
    }
    if (s.includes("UPDATE bakery_advance_orders SET advance_paisa = $1, status = 'partial'")) {
      const o = this.orders.find((x) => x.id === params[1])!;
      o.advance_paisa = params[0];
      o.status = "partial";
      return ok([]);
    }
    if (s.includes("UPDATE bakery_advance_orders SET status = 'delivered'")) {
      const o = this.orders.find((x) => x.id === params[2])!;
      o.status = "delivered";
      o.delivered_sale_id = params[0];
      o.delivered_total_paisa = params[1];
      return ok([]);
    }
    if (s.includes("UPDATE bakery_advance_orders SET status = 'cancelled'")) {
      const o = this.orders.find((x) => x.id === params[0])!;
      o.status = "cancelled";
      return ok([]);
    }
    throw new Error(`FakeDb cannot answer: ${s}`);
  }
}

function makeOrder(db: FakeDb) {
  return createAdvanceOrder(db as unknown as PoolClient, session(OWNER), {
    customerId: CUST,
    deliveryDate: "2026-11-11",
    items: [{ productId: CAKE, qty: 2 }],
    notes: null,
    cakeSize: "2 kg",
    cakeFlavour: "Chocolate",
    messageOnCake: "Happy Birthday",
  });
}

test("create: ADV-1, snapshot prices, total exact, NO stock reservation", async () => {
  const db = new FakeDb();
  const outcome = await makeOrder(db);
  assert.ok("value" in outcome, JSON.stringify(outcome));
  const order = outcome.value;
  assert.equal(order.orderNo, "ADV-1");
  assert.equal(order.status, "open");
  assert.equal(order.totalPaisa, 500000);
  assert.equal(order.advancePaisa, 0);
  assert.equal(order.balanceDuePaisa, 500000);
  assert.equal(order.items[0].unitPricePaisa, 250000);
  assert.equal(order.items[0].lineTotalPaisa, 500000);
  assert.equal(order.cakeSize, "2 kg");
  // No stock moved at order time — the delivery-day FEFO check is
  // the guard, not a reservation.
  assert.equal(num(db.batch(CB1)!.qty_on_hand), 5);
  assert.equal(num(db.batch(CB2)!.qty_on_hand), 3);
  assert.equal(db.queries.filter((q) => q.includes("UPDATE stock_batches")).length, 0);
  assert.equal(order.receipt.balanceDuePaisa, 500000);
  assert.match(order.receipt.noReservationNote, /do not reserve stock/);
});

test("create refuses a raw material and a customer without name/mobile", async () => {
  const db = new FakeDb();
  db.products.push({
    id: "23232323-2323-4232-8232-323232323232",
    name: "Maida",
    category: "Raw Material",
    department_id: null,
    retail_price_paisa: 9000,
    wholesale_price_paisa: 9000,
    cost_paisa: 8000,
    is_sellable: false,
    is_active: true,
  });
  const raw = await createAdvanceOrder(db as unknown as PoolClient, session(OWNER), {
    customerId: CUST,
    deliveryDate: "2026-11-11",
    items: [{ productId: "23232323-2323-4232-8232-323232323232", qty: 1 }],
    notes: null,
    cakeSize: null,
    cakeFlavour: null,
    messageOnCake: null,
  });
  assert.ok("error" in raw);
  assert.equal(raw.status, 400);
  db.customers.push({ id: "34343434-3434-4343-8343-434343434343", name: "No Phone", phone: "", customer_type: "retail", credit_limit_paisa: 0, is_active: true, merged_into_id: null });
  const noPhone = await createAdvanceOrder(db as unknown as PoolClient, session(OWNER), {
    customerId: "34343434-3434-4343-8343-434343434343",
    deliveryDate: "2026-11-11",
    items: [{ productId: CAKE, qty: 1 }],
    notes: null,
    cakeSize: null,
    cakeFlavour: null,
    messageOnCake: null,
  });
  assert.ok("error" in noPhone);
  assert.match(noPhone.error, /name and a mobile number/);
});

test("collect: advance recorded ONCE in the ledger, status partial, over-advance refused", async () => {
  const db = new FakeDb();
  const created = await makeOrder(db);
  assert.ok("value" in created);
  const id = created.value.id;
  const first = await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 200000,
    method: "cash",
  });
  assert.ok("value" in first, JSON.stringify(first));
  assert.equal(first.value.status, "partial");
  assert.equal(first.value.advancePaisa, 200000);
  assert.equal(first.value.balanceDuePaisa, 300000);
  // Exactly ONE ledger row for the advance: a negative payment.
  const payments = db.ledger.filter((l) => l.kind === "payment");
  assert.equal(payments.length, 1);
  assert.equal(num(payments[0].amount_paisa), -200000);
  assert.equal(db.outstanding(CUST), -200000);
  assert.equal(first.value.customerOutstandingPaisa, -200000);
  // A second advance posts once more, and no more.
  const second = await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 100000,
    method: "bank",
  });
  assert.ok("value" in second);
  assert.equal(second.value.advancePaisa, 300000);
  assert.equal(db.ledger.filter((l) => l.kind === "payment").length, 2);
  assert.equal(db.outstanding(CUST), -300000);
  // Over-advance is refused with a plain message, nothing written.
  const over = await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 300000,
    method: "cash",
  });
  assert.ok("error" in over);
  assert.equal(over.status, 400);
  assert.equal(db.ledger.filter((l) => l.kind === "payment").length, 2);
});

test("deliver (cash balance): ONE sale, FEFO from the earliest-expiry batch, advance applied once, balance exact", async () => {
  const db = new FakeDb();
  const created = await makeOrder(db);
  assert.ok("value" in created);
  const id = created.value.id;
  await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 200000,
    method: "cash",
  });
  const delivered = await deliverAdvanceOrder(db as unknown as PoolClient, session(OWNER), id, {
    balanceMethod: "cash",
    counterNo: 1,
    approvalPin: null,
  });
  assert.ok("value" in delivered, JSON.stringify(delivered));
  const { order, sale, balanceDuePaisa, balancePaidPaisa } = delivered.value;
  assert.equal(order.status, "delivered");
  assert.equal(balanceDuePaisa, 300000);
  assert.equal(balancePaidPaisa, 300000);
  // Exactly ONE retail sale, for the full order total.
  assert.equal(db.sales.length, 1);
  assert.equal(num(sale.total_paisa), 500000);
  assert.equal(sale.payment_method, "credit");
  assert.equal(order.deliveredSaleId, sale.id as string);
  assert.equal(order.deliveredTotalPaisa, 500000);
  // FEFO: the 2 cakes came out of CB-1 (earliest expiry), CB-2 untouched.
  assert.equal(num(db.batch(CB1)!.qty_on_hand), 3);
  assert.equal(num(db.batch(CB2)!.qty_on_hand), 3);
  // Ledger: advance −200000, credit sale +500000, balance −300000 —
  // the advance applied exactly once, outstanding exactly zero.
  assert.equal(db.ledger.filter((l) => l.kind === "payment").length, 2);
  assert.equal(db.ledger.filter((l) => l.kind === "credit_sale").length, 1);
  assert.equal(db.outstanding(CUST), 0);
  // A second delivery is refused.
  const again = await deliverAdvanceOrder(db as unknown as PoolClient, session(OWNER), id, {
    balanceMethod: "cash",
    counterNo: 1,
    approvalPin: null,
  });
  assert.ok("error" in again);
  assert.equal(again.status, 409);
  assert.equal(db.sales.length, 1);
});

test("deliver (credit balance): balance stays outstanding, exactly the balance due", async () => {
  const db = new FakeDb();
  const created = await makeOrder(db);
  assert.ok("value" in created);
  const id = created.value.id;
  await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 200000,
    method: "card",
  });
  const delivered = await deliverAdvanceOrder(db as unknown as PoolClient, session(OWNER), id, {
    balanceMethod: "credit",
    counterNo: 1,
    approvalPin: null,
  });
  assert.ok("value" in delivered, JSON.stringify(delivered));
  assert.equal(delivered.value.balanceDuePaisa, 300000);
  assert.equal(delivered.value.balancePaidPaisa, 0);
  assert.equal(db.sales.length, 1);
  // No balance payment row: outstanding IS the balance due.
  assert.equal(db.ledger.filter((l) => l.kind === "payment").length, 1);
  assert.equal(db.outstanding(CUST), 300000);
});

test("deliver charges the price quoted at order time, even when the owner changed a price (164)", async () => {
  const db = new FakeDb();
  const created = await makeOrder(db);
  assert.ok("value" in created);
  const id = created.value.id;
  await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 200000,
    method: "cash",
  });
  // Owner raises the cake price after the order was taken.
  db.product(CAKE)!.retail_price_paisa = 300000;
  const delivered = await deliverAdvanceOrder(db as unknown as PoolClient, session(OWNER), id, {
    balanceMethod: "cash",
    counterNo: 1,
    approvalPin: null,
  });
  assert.ok("value" in delivered, JSON.stringify(delivered));
  // The customer pays exactly what was quoted: sale total 500000
  // (the order-time snapshot), balance 300000, order total stays
  // 500000 — the later price change never reaches this order.
  assert.equal(num(delivered.value.sale.total_paisa), 500000);
  assert.equal(delivered.value.balanceDuePaisa, 300000);
  assert.equal(delivered.value.order.totalPaisa, 500000);
  assert.equal(delivered.value.order.deliveredTotalPaisa, 500000);
  assert.equal(db.outstanding(CUST), 0);
});

test("deliver fails closed on short stock: no sale, no ledger row, order stays partial", async () => {
  const db = new FakeDb();
  const created = await createAdvanceOrder(db as unknown as PoolClient, session(OWNER), {
    customerId: CUST,
    deliveryDate: "2026-11-11",
    items: [{ productId: CAKE, qty: 10 }],
    notes: null,
    cakeSize: null,
    cakeFlavour: null,
    messageOnCake: null,
  });
  assert.ok("value" in created);
  const id = created.value.id;
  await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 200000,
    method: "cash",
  });
  const delivered = await deliverAdvanceOrder(db as unknown as PoolClient, session(OWNER), id, {
    balanceMethod: "cash",
    counterNo: 1,
    approvalPin: null,
  });
  assert.ok("error" in delivered);
  assert.equal(delivered.status, 400);
  assert.match(delivered.error, /Insufficient stock/);
  assert.equal(db.sales.length, 0);
  assert.equal(db.ledger.filter((l) => l.kind === "credit_sale").length, 0);
  assert.equal(num(db.batch(CB1)!.qty_on_hand), 5);
  assert.equal(num(db.batch(CB2)!.qty_on_hand), 3);
  const still = await fetchAdvanceOrder(db as unknown as PoolClient, id);
  assert.equal(still!.status, "partial");
});

test("cancel keeps the advance as customer credit; nothing more is posted", async () => {
  const db = new FakeDb();
  const created = await makeOrder(db);
  assert.ok("value" in created);
  const id = created.value.id;
  await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 100000,
    method: "cash",
  });
  const ledgerBefore = db.ledger.length;
  const cancelled = await cancelAdvanceOrder(db as unknown as PoolClient, session(OWNER), id);
  assert.ok("value" in cancelled);
  assert.equal(cancelled.value.status, "cancelled");
  assert.equal(db.ledger.length, ledgerBefore);
  assert.equal(db.outstanding(CUST), -100000);
  assert.equal(db.sales.length, 0);
  // A cancelled order never moves again.
  const collect = await collectAdvance(db as unknown as PoolClient, session(OWNER), id, {
    amountPaisa: 1000,
    method: "cash",
  });
  assert.ok("error" in collect);
  assert.equal(collect.status, 409);
  const deliver = await deliverAdvanceOrder(db as unknown as PoolClient, session(OWNER), id, {
    balanceMethod: "cash",
    counterNo: 1,
    approvalPin: null,
  });
  assert.ok("error" in deliver);
  assert.equal(deliver.status, 409);
});

test("gate: bakery_advance_orders passes for bakery, forced OFF elsewhere; nav allowlist", () => {
  const enabled = allFeaturesEnabled();
  assert.equal(gateFeatureKey("bakery_advance_orders", true, "bakery"), true);
  assert.equal(gateFeatureKey("bakery_advance_orders", true, "department_store"), false);
  assert.equal(gateFeatureKey("bakery_advance_orders", true, "retail"), false);
  assert.equal(gateFeatureKey("bakery_advance_orders", true, "restaurant"), false);
  assert.equal(applyBusinessTypeGate(enabled, "bakery").bakery_advance_orders, true);
  assert.equal(applyBusinessTypeGate(enabled, "department_store").bakery_advance_orders, false);
  assert.equal(isBakeryNavAllowed("/bakery/advance-orders"), true);
  assert.equal(isDepartmentNavAllowed("/bakery/advance-orders"), false);
});

// ---------------------------------------------------------------------------
// Consolidated report store (a second, smaller fake for the report
// queries only).
// ---------------------------------------------------------------------------

class ConsolDb {
  branches: Row[] = [
    { id: MAIN, name: "Main Branch", is_active: true, created_at: "2026-11-01T00:00:00Z" },
    { id: B2, name: "Branch 2", is_active: true, created_at: "2026-11-02T00:00:00Z" },
  ];
  departments: Row[] = [
    { id: D_GROCERY, name: "Grocery", is_active: true },
    { id: D_CAKES, name: "Cakes", is_active: true },
  ];
  sales: Row[] = [
    { id: "s1", branch_id: MAIN, branch_name: "Main Branch", status: "completed", payment_method: "cash", total_paisa: 100000, sale_date: "2026-11-09" },
    { id: "s2", branch_id: MAIN, branch_name: "Main Branch", status: "completed", payment_method: "credit", total_paisa: 50000, sale_date: "2026-11-09" },
    { id: "s3", branch_id: B2, branch_name: "Branch 2", status: "completed", payment_method: "card", total_paisa: 80000, sale_date: "2026-11-09" },
    { id: "s4", branch_id: B2, branch_name: "Branch 2", status: "void", payment_method: "cash", total_paisa: 99999, sale_date: "2026-11-09" },
  ];
  items: Row[] = [
    { sale_id: "s1", branch_id: MAIN, department_id: D_GROCERY, department_name: "Grocery", base_qty: 10, cost_paisa: 5000, line_total_paisa: 90000 },
    { sale_id: "s1", branch_id: MAIN, department_id: D_GROCERY, department_name: "Grocery", base_qty: 2, cost_paisa: 8000, line_total_paisa: 10000 },
    { sale_id: "s2", branch_id: MAIN, department_id: null, department_name: null, base_qty: 1, cost_paisa: 10000, line_total_paisa: 50000 },
    { sale_id: "s3", branch_id: B2, department_id: D_GROCERY, department_name: "Grocery", base_qty: 8, cost_paisa: 7000, line_total_paisa: 80000 },
  ];
  batches: Row[] = [
    { branch_id: MAIN, branch_name: "Main Branch", qty_on_hand: 5, cost_paisa: 8000, expiry_date: "2026-11-01" },
    { branch_id: MAIN, branch_name: "Main Branch", qty_on_hand: 3, cost_paisa: 9000, expiry_date: "2026-11-20" },
    { branch_id: B2, branch_name: "Branch 2", qty_on_hand: 10, cost_paisa: 7000, expiry_date: "2027-06-01" },
  ];
  credit: Row[] = [
    { kind: "credit_sale", amount_paisa: 100000, created_at: "2026-11-01T10:00:00Z", branch_id: MAIN, branch_name: "Main Branch" },
    { kind: "credit_sale", amount_paisa: 80000, created_at: "2026-11-02T10:00:00Z", branch_id: B2, branch_name: "Branch 2" },
    { kind: "payment", amount_paisa: -120000, created_at: "2026-11-03T10:00:00Z", branch_id: null, branch_name: null },
  ];
  suppliers: Row[] = [
    { id: "sup-1", name: "Flour Mills", phone: "", address: "", contact_name: "", is_active: true },
  ];
  supplierTx: Row[] = [
    { supplier_id: "sup-1", kind: "opening", amount_paisa: 100000, note: null, created_at: "2026-11-01T00:00:00Z", ref: "TX-1", id: "tx1" },
    { supplier_id: "sup-1", kind: "payment", amount_paisa: -20000, note: null, created_at: "2026-11-02T00:00:00Z", ref: "TX-2", id: "tx2" },
  ];
  grns: Row[] = [
    { supplier_id: "sup-1", supplier_name: "Flour Mills", total_cost_paisa: 50000, branch_id: MAIN, at: "2026-11-03T00:00:00Z", grn_no: "GRN-1", id: "g1" },
  ];

  async query(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, " ");
    const ok = (rows: Row[]) => ({ rows, rowCount: rows.length });
    // Month closing (183): no closed months in this fake.
    if (s.includes("FROM retail_closed_months")) {
      return ok([]);
    }
    if (s.includes("SELECT id, name FROM branches WHERE is_active = true ORDER BY name")) {
      return ok(this.branches.map((b) => ({ id: b.id, name: b.name })));
    }
    if (s.includes("SELECT id FROM branches ORDER BY created_at, name LIMIT 1")) {
      return ok([{ id: MAIN }]);
    }
    if (s.includes("SELECT id, name FROM departments WHERE is_active = true ORDER BY name")) {
      return ok(this.departments);
    }
    if (s.includes("SELECT dept_scheme_scope, dept_loyalty_scope FROM tenant_settings LIMIT 1")) {
      return ok([{ dept_scheme_scope: "chain", dept_loyalty_scope: "branch" }]);
    }
    if (s.includes("FROM retail_sales s") && s.includes("LEFT JOIN branches b")) {
      const [from, to] = params as string[];
      const branchId = params[2] as string | undefined;
      return ok(
        this.sales.filter(
          (x) =>
            (x.sale_date as string) >= from &&
            (x.sale_date as string) <= to &&
            (branchId === undefined || x.branch_id === branchId),
        ),
      );
    }
    if (s.includes("FROM retail_sale_items i")) {
      const [from, to] = params as string[];
      let list = this.items.filter(() => true);
      void from;
      void to;
      if (params.length >= 3) {
        const third = params[2] as string;
        if (third === MAIN || third === B2) {
          list = list.filter((i) => i.branch_id === third);
          if (params.length >= 4) {
            const fourth = params[3] as string;
            list = list.filter((i) => i.department_id === fourth);
          }
        } else {
          list = list.filter((i) => i.department_id === third);
        }
      }
      return ok(list);
    }
    if (s.includes("FROM stock_batches b") && s.includes("LEFT JOIN stock_locations l")) {
      if (s.includes("b.expiry_date IS NOT NULL")) {
        return ok(this.batches.filter((b) => b.expiry_date !== null));
      }
      return ok(this.batches);
    }
    if (s.includes("FROM credit_transactions t")) {
      return ok(this.credit);
    }
    if (s.includes("FROM suppliers") && s.includes("WHERE is_active = true")) {
      return ok(this.suppliers);
    }
    if (s.includes("FROM supplier_transactions")) {
      return ok(this.supplierTx);
    }
    if (s.includes("FROM retail_grns") && s.includes("status = 'posted'")) {
      return ok(this.grns);
    }
    if (s.includes("FROM retail_purchase_returns") && s.includes("status = 'sent'")) {
      return ok([]);
    }
    throw new Error(`ConsolDb cannot answer: ${s}`);
  }
}

test("consolidated report: chain = Σ branches, dept ties, stock + credit per branch, expiry", async () => {
  const db = new ConsolDb();
  const report = await fetchConsolidatedReport(db as unknown as PoolClient, {
    from: "2026-11-09",
    to: "2026-11-09",
  });
  const main = report.per_branch.find((b) => b.branch_id === MAIN)!;
  const b2 = report.per_branch.find((b) => b.branch_id === B2)!;
  assert.equal(main.sales_paisa, 150000);
  assert.equal(b2.sales_paisa, 80000);
  assert.equal(report.chain.sales_paisa, 230000);
  assert.equal(report.chain.sales_paisa, main.sales_paisa + b2.sales_paisa);
  assert.equal(report.chain.bills, main.bills + b2.bills);
  assert.equal(
    report.chain.profit_estimate_paisa,
    main.profit_estimate_paisa + b2.profit_estimate_paisa,
  );
  assert.equal(main.profit_estimate_paisa, 150000 - (10 * 5000 + 2 * 8000 + 1 * 10000));
  // Stock value per branch.
  assert.equal(report.stock_by_branch.find((s) => s.branch_id === MAIN)!.stock_value_paisa, 5 * 8000 + 3 * 9000);
  assert.equal(report.stock_by_branch.find((s) => s.branch_id === B2)!.stock_value_paisa, 10 * 7000);
  // Credit per branch (FIFO: the 120000 payment settles Main then 20000 of B2).
  assert.equal(report.credit_by_branch.find((c) => c.branch_id === MAIN)!.outstanding_paisa, 0);
  assert.equal(report.credit_by_branch.find((c) => c.branch_id === B2)!.outstanding_paisa, 60000);
  assert.equal(report.credit_total_outstanding_paisa, 60000);
  // Departments tie to the day total (Grocery 90000+10000+80000, General 50000).
  assert.equal(report.department_total_sales_paisa, 230000);
  assert.equal(
    report.departments_cards.reduce((s, d) => s + d.sales_paisa, 0),
    report.department_total_sales_paisa,
  );
  assert.equal(report.departments_cards.find((d) => d.department_name === "Grocery")!.sales_paisa, 180000);
  assert.equal(report.departments_cards.find((d) => d.department_name === "General")!.sales_paisa, 50000);
  // Expiry alerts per branch, valued at batch cost.
  assert.equal(report.expiry_by_branch.find((e) => e.branch_id === MAIN)!.expired_paisa, 5 * 8000);
  assert.equal(report.expiry_by_branch.find((e) => e.branch_id === MAIN)!.expiring_soon_paisa, 3 * 9000);
  assert.equal(report.expiry_by_branch.find((e) => e.branch_id === B2)!.expired_paisa, 0);
  // Scopes read from settings.
  assert.equal(report.scopes.scheme, "chain");
  assert.equal(report.scopes.loyalty, "branch");
  // The supplier limitation is stated in the response itself.
  assert.match(report.supplier_limitation, /attributable-only/);
});

test("consolidated supplier figures use the fixed payment-sign semantics", async () => {
  // Nov 9 payment-sign fix (owner-approved: ship with the supplier
  // fix): payments are stored NEGATIVE but the store now reads them
  // as a positive magnitude, so a payment REDUCES the payable by
  // exactly its amount. This test used to pin the bug (170000) —
  // it now pins the fix. The consolidated report reads through
  // fetchSupplierLedger, so it inherits the fix with no change here.
  const db = new ConsolDb();
  const report = await fetchConsolidatedReport(db as unknown as PoolClient, {
    from: "2026-11-09",
    to: "2026-11-09",
  });
  const row = report.supplier.find((s) => s.id === "sup-1")!;
  // opening 100000 + purchase 50000 − payment 20000 = 130000.
  assert.equal(row.summary.remainingBalancePaisa, 130000);
  assert.equal(row.summary.manualPaidPaisa, 20000);
});
