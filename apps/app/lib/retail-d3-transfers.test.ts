// Phase B/D3 tests — inter-branch + godown transfers, GRN per
// branch, supplier ledger per branch, purchase returns per branch
// (spec §3.1/§3.4, §7 Phase B/D3).
//
// The store modules (lib/retail-*-store.ts) run against a fake
// in-memory PoolClient here: the fake answers the exact SQL the
// stores issue and mutates its tables like Postgres would, so
// create -> dispatch -> receive / cancel runs through the REAL
// store functions end to end — quantities, batch/expiry snapshots
// and in-transit accounting are asserted on the fake's tables, not
// on a simulation of them. The fake records every SQL string, so
// the day-close anchor test can also prove no transfer ever touches
// retail_sales.
//
// Run: npm test (apps/app/package.json) — this file imports store
// modules, which need test-loader.mjs (see its header); the plain
// `node --test 'lib/*.test.ts'` command does not load the loader.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  planReceiveMerges,
  transferFlowKind,
  transferTouchesBranch,
} from "./retail-transfer.ts";
import { attributeReturnBranch as attributeReturnBranchRTV } from "./retail-returns.ts";
import {
  effectiveListBranchId,
  resolveReportScope,
} from "./retail-counter-session.ts";
import { summarizeDayClose, type DayCloseSaleRow } from "./retail-day-close.ts";
import {
  cancelTransfer,
  createTransfer,
  dispatchTransfer,
  fetchTransferList,
  receiveTransfer,
  transferTouchesBranch as storeTransferTouchesBranch,
} from "./retail-transfer-store.ts";
import {
  createGrn,
  fetchGrnList,
  postGrn,
  receiveGrn,
} from "./retail-stock-store.ts";
import {
  fetchSupplierDetail,
  fetchSupplierLedger,
} from "./retail-supplier-ledger-store.ts";
import {
  createPurchaseReturn,
  fetchReturnDetail,
  fetchReturns,
  sendPurchaseReturn,
} from "./retail-returns-store.ts";
import type { SessionClaims } from "./api.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAIN = "11111111-1111-4111-8111-111111111111"; // Main Branch
const BRANCH2 = "22222222-2222-4222-8222-222222222222"; // Branch 2
const LOC_MAIN_STORE = "33333333-3333-4333-8333-333333333333";
const LOC_MAIN_GODOWN = "44444444-4444-4444-8444-444444444444";
const LOC_B_STORE = "55555555-5555-4555-8555-555555555555";
const P1 = "66666666-6666-4666-8666-666666666666";
const BATCH_A1 = "77777777-7777-4777-8777-777777777777"; // P1 BN-1 @ Main Store, qty 10
const BATCH_A2 = "88888888-8888-4888-8888-888888888888"; // P1 BN-2 @ Main Store, qty 5
const BATCH_B1 = "99999999-9999-4999-8999-999999999999"; // P1 BN-1 @ Branch 2 store, qty 10
const BATCH_G1 = "12121212-1212-4121-8121-212121212121"; // P1 BN-9 @ Main Godown, qty 7
const SUP1 = "13131313-1313-4131-8131-313131313131";
const HO_USER = "14141414-1414-4141-8141-414141414141"; // head office, no branch
const SUP_A = "15151515-1515-4151-8151-515151515151"; // supervisor, Main Branch
const SUP_B = "16161616-1616-4161-8161-616161616161"; // supervisor, Branch 2

type Row = Record<string, unknown>;

function session(userId: string, role = "cashier"): SessionClaims {
  return { userId, tenantId: TENANT, pinVerified: true, role };
}

const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);

/** In-memory Postgres stand-in: answers the exact SQL the D3
 *  stores issue, mutating its tables like the real queries would.
 *  Anything it cannot answer throws, so a store change that adds a
 *  query fails loudly here instead of silently passing. */
class FakeDb {
  businessType = "department_store";
  seq = 0;
  queries: string[] = [];
  branches: Row[] = [];
  users: Row[] = [];
  locations: Row[] = [];
  products: Row[] = [];
  batches: Row[] = [];
  transfers: Row[] = [];
  transferItems: Row[] = [];
  transferBatches: Row[] = [];
  grns: Row[] = [];
  grnItems: Row[] = [];
  suppliers: Row[] = [];
  supplierTx: Row[] = [];
  returns: Row[] = [];
  returnLines: Row[] = [];
  auditLog: Row[] = [];
  journalAccounts = new Map<string, string>();

  stamp(): string {
    this.seq += 1;
    return new Date(Date.UTC(2026, 10, 9, 0, 0, this.seq)).toISOString();
  }

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  mainBranchId(): string | null {
    const sorted = [...this.branches].sort((a, b) =>
      (a.created_at as string) < (b.created_at as string)
        ? -1
        : (a.created_at as string) > (b.created_at as string)
          ? 1
          : (a.name as string) < (b.name as string)
            ? -1
            : 1,
    );
    return (sorted[0]?.id as string | undefined) ?? null;
  }

  branchOfLocation(locationId: string | null): string | null {
    if (locationId === null) return this.mainBranchId();
    const loc = this.locations.find((l) => l.id === locationId);
    if (!loc) return null;
    return (loc.branch_id as string | null) ?? this.mainBranchId();
  }

  batchQty(batchId: string): number {
    return num(this.batches.find((b) => b.id === batchId)?.qty_on_hand ?? 0);
  }

  branchQty(branchId: string, productId: string): number {
    let total = 0;
    for (const b of this.batches) {
      if (b.product_id !== productId) continue;
      if (this.branchOfLocation(b.location_id as string | null) !== branchId) continue;
      total += num(b.qty_on_hand);
    }
    return Math.round(total * 1000) / 1000;
  }

  asClient(): PoolClient {
    return { query: (sql: string, params?: unknown[]) => this.query(sql, params ?? []) } as unknown as PoolClient;
  }

  private q(rows: Row[]) {
    return { rows, rowCount: rows.length };
  }

  async query(sql: string, params: unknown[] = []) {
    this.queries.push(sql);
    // The stores format SQL across lines; collapse whitespace so
    // the matchers below can use single-line substrings. The two
    // main-branch reads are matched EXACTLY (not by substring):
    // the same text appears as a subquery inside the transfer /
    // GRN list SQL, and a substring match would answer the list
    // query with one branch row.
    const s = sql.replace(/\s+/g, " ").trim();
    const p = params as never[];


    // -- money journal (228): chart + entry + lines ---------------
    if (s.includes("FROM accounting_periods")) return this.q([]);
    if (s.includes("INSERT INTO accounts")) {
      const code = p[1] as string;
      if (!this.journalAccounts.has(code)) {
        this.journalAccounts.set(code, this.nextId("acct"));
      }
      return this.q([]);
    }
    if (s.includes("INSERT INTO expense_categories")) return this.q([]);
    if (s.includes("SELECT id FROM accounts WHERE code = $1")) {
      const id = this.journalAccounts.get(p[0] as string);
      return this.q(id ? [{ id }] : []);
    }
    if (s.includes("INSERT INTO journal_entries")) {
      return this.q([{ id: this.nextId("je") }]);
    }
    if (s.includes("INSERT INTO journal_lines")) return this.q([]);
    if (s.includes("FROM journal_entries e")) {
      return this.q([{
        id: p[0], tenant_id: TENANT, branch_id: null,
        entry_date: "2026-12-15", trading_day: null, source: "manual",
        source_ref: null, memo: "", posted_by: null,
        reverses_entry_id: null, created_at: this.stamp(),
        branch_name: null, posted_by_name: null, is_reversed: false,
      }]);
    }
    if (s.includes("FROM journal_lines l")) return this.q([]);
    if (s.includes("SET journal_entry_id")) return this.q([]);
    // Month closing (183): no closed months in this fake.
    if (s.includes("FROM retail_closed_months")) {
      return { rows: [], rowCount: 0 };
    }
    // -- audit ------------------------------------------------------
    if (s.includes("INSERT INTO audit_log")) {
      this.auditLog.push({ action: p[2], entity_id: p[4] });
      return this.q([]);
    }

    // -- tenants / business type ------------------------------------
    if (s.includes("SELECT id FROM tenants WHERE id = $1 FOR UPDATE")) {
      return this.q([{ id: TENANT }]);
    }
    if (s.includes("SELECT business_type FROM tenants WHERE id = $1")) {
      return this.q([{ business_type: this.businessType }]);
    }

    // -- branches ---------------------------------------------------
    if (s === "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1") {
      const id = this.mainBranchId();
      return this.q(id ? [{ id }] : []);
    }
    if (s === "SELECT id FROM branches ORDER BY created_at, name LIMIT 1") {
      const id = this.mainBranchId();
      return this.q(id ? [{ id }] : []);
    }
    // fetchMainBranchId (branch-stock) — exact match, same reason.
    if (
      s ===
      "SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true ORDER BY (name = 'Branch 1') DESC, (code = 'MAIN') DESC, created_at, name LIMIT 1"
    ) {
      const id = this.mainBranchId();
      return this.q(id ? [{ id }] : []);
    }
    if (s.includes("SELECT id FROM branches WHERE id = $1")) {
      const b = this.branches.find((x) => x.id === p[0]);
      return this.q(b ? [{ id: b.id }] : []);
    }

    // -- users ------------------------------------------------------
    if (s.includes("SELECT id, branch_id FROM users")) {
      return this.q(this.users.map((u) => ({ id: u.id, branch_id: u.branch_id })));
    }
    if (s.includes("SELECT branch_id FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(u ? [{ branch_id: u.branch_id }] : []);
    }
    // (Dec 8, 2026 — Branch Switcher) The stores read the actor's
    // branch AND role in one query: owner/supervisor are head-office
    // (never branch-bound), everyone else keeps their user-row
    // branch (see effectiveActorBranchId). The fixture carries the
    // role on the user row as role_name.
    if (s.includes("SELECT u.branch_id, lower(r.name) AS role_name")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(
        u ? [{ branch_id: u.branch_id, role_name: (u.role_name as string | null) ?? null }] : [],
      );
    }

    // -- locations --------------------------------------------------
    if (s.includes("SELECT id, branch_id FROM stock_locations WHERE tenant_id = $1")) {
      return this.q(this.locations.map((l) => ({ id: l.id, branch_id: l.branch_id })));
    }
    if (s.includes("SELECT branch_id FROM stock_locations WHERE id = $1 AND tenant_id = $2")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id }] : []);
    }
    if (s.includes("SELECT branch_id, is_active FROM stock_locations WHERE id = $1")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(
        loc ? [{ branch_id: loc.branch_id, is_active: loc.is_active }] : [],
      );
    }
    if (s.includes("SELECT id FROM stock_locations WHERE id = $1 AND is_active = true")) {
      const loc = this.locations.find((l) => l.id === p[0] && l.is_active === true);
      return this.q(loc ? [{ id: loc.id }] : []);
    }

    // -- products ---------------------------------------------------
    if (s.includes("FROM products WHERE id = $1")) {
      const prod = this.products.find((x) => x.id === p[0]);
      if (!prod) return this.q([]);
      return this.q([
        { id: prod.id, name: prod.name, cost_paisa: prod.cost_paisa },
      ]);
    }

    // -- stock_batches: single-batch reads --------------------------
    if (s.includes("SELECT id, batch_no, expiry_date::text AS expiry_date, location_id FROM stock_batches WHERE id = $1 AND product_id = $2")) {
      const b = this.batches.find((x) => x.id === p[0] && x.product_id === p[1]);
      return this.q(
        b
          ? [{ id: b.id, batch_no: b.batch_no, expiry_date: b.expiry_date, location_id: b.location_id }]
          : [],
      );
    }
    if (s.includes("SELECT batch_no, expiry_date::text AS expiry_date FROM stock_batches WHERE id = $1")) {
      const b = this.batches.find((x) => x.id === p[0]);
      return this.q(b ? [{ batch_no: b.batch_no, expiry_date: b.expiry_date }] : []);
    }
    if (s.includes("SELECT id, cost_paisa, location_id FROM stock_batches WHERE id = $1 AND product_id = $2")) {
      const b = this.batches.find((x) => x.id === p[0] && x.product_id === p[1]);
      return this.q(
        b ? [{ id: b.id, cost_paisa: b.cost_paisa, location_id: b.location_id }] : [],
      );
    }
    if (s.includes("SELECT location_id FROM stock_batches WHERE id = $1")) {
      const b = this.batches.find((x) => x.id === p[0]);
      return this.q(b ? [{ location_id: b.location_id }] : []);
    }
    if (s.includes("SELECT id, qty_on_hand, location_id FROM stock_batches WHERE id = $1 AND product_id = $2 FOR UPDATE")) {
      const b = this.batches.find((x) => x.id === p[0] && x.product_id === p[1]);
      return this.q(
        b ? [{ id: b.id, qty_on_hand: b.qty_on_hand, location_id: b.location_id }] : [],
      );
    }
    // Dispatch FEFO pool: product + qty > 0 + one source location.
    if (
      s.includes("FROM stock_batches") &&
      s.includes("qty_on_hand > 0") &&
      s.includes("location_id IS NOT DISTINCT FROM $2")
    ) {
      const rows = this.batches
        .filter(
          (b) =>
            b.product_id === p[0] &&
            num(b.qty_on_hand) > 0 &&
            (b.location_id ?? null) === (p[1] ?? null),
        )
        .sort((a, b) => {
          const ea = (a.expiry_date as string | null) ?? null;
          const eb = (b.expiry_date as string | null) ?? null;
          if (ea === null && eb !== null) return 1;
          if (ea !== null && eb === null) return -1;
          if (ea !== null && eb !== null && ea !== eb) return ea < eb ? -1 : 1;
          if (a.received_at !== b.received_at) return (a.received_at as string) < (b.received_at as string) ? -1 : 1;
          return (a.id as string) < (b.id as string) ? -1 : 1;
        })
        .map((b) => ({
          id: b.id,
          batch_no: b.batch_no,
          expiry_date: b.expiry_date,
          qty_on_hand: b.qty_on_hand,
          cost_paisa: b.cost_paisa,
          location_id: b.location_id,
          received_at: b.received_at,
        }));
      return this.q(rows);
    }
    // applyStockDelta FEFO pool (no qty filter; optional scope).
    if (
      s.includes("FROM stock_batches") &&
      s.includes("WHERE product_id = $1") &&
      s.includes("ORDER BY expiry_date NULLS LAST, received_at, id FOR UPDATE")
    ) {
      if (s.includes("AND FALSE")) return this.q([]);
      let rows = this.batches.filter((b) => b.product_id === p[0]);
      if (s.includes("location_id = ANY($2) OR location_id IS NULL")) {
        const ids = new Set(p[1] as string[]);
        rows = rows.filter((b) => b.location_id === null || ids.has(b.location_id as string));
      } else if (s.includes("location_id = ANY($2)")) {
        const ids = new Set(p[1] as string[]);
        rows = rows.filter((b) => ids.has(b.location_id as string));
      }
      rows = [...rows].sort((a, b) => {
        const ea = (a.expiry_date as string | null) ?? null;
        const eb = (b.expiry_date as string | null) ?? null;
        if (ea === null && eb !== null) return 1;
        if (ea !== null && eb === null) return -1;
        if (ea !== null && eb !== null && ea !== eb) return ea < eb ? -1 : 1;
        if (a.received_at !== b.received_at) return (a.received_at as string) < (b.received_at as string) ? -1 : 1;
        return (a.id as string) < (b.id as string) ? -1 : 1;
      });
      return this.q(rows.map((b) => ({ id: b.id, qty_on_hand: b.qty_on_hand })));
    }
    // Receive / GRN merge lookup: same product + batch_no + expiry (+ location).
    // (234, owner Dec 12 MFG) The GRN post now matches the MFG too:
    // its SQL carries `mfg_date IS NOT DISTINCT FROM $4::date` and
    // the location moved to $5. The opening-stock / transfer shapes
    // have no MFG and keep the old positions.
    if (
      s.includes("FROM stock_batches") &&
      s.includes("batch_no = $2") &&
      s.includes("expiry_date IS NOT DISTINCT FROM $3::date")
    ) {
      const isMfg = s.includes("mfg_date IS NOT DISTINCT FROM $4::date");
      const locParam = isMfg ? p[4] : p[3];
      const withLocation = s.includes(
        isMfg ? "location_id IS NOT DISTINCT FROM $5" : "location_id IS NOT DISTINCT FROM $4",
      );
      const exactLocation = s.includes(isMfg ? "AND location_id = $5" : "AND location_id = $4");
      // (DoE combined (e)) A retail receive merges only with the
      // main-store (NULL-location) pile.
      const nullLocation = s.includes("AND location_id IS NULL");
      const found = this.batches.find(
        (b) =>
          b.product_id === p[0] &&
          b.batch_no === p[1] &&
          (b.expiry_date ?? null) === (p[2] ?? null) &&
          (!isMfg || (b.mfg_date ?? null) === (p[3] ?? null)) &&
          (!withLocation || (b.location_id ?? null) === (locParam ?? null)) &&
          (!exactLocation || b.location_id === locParam) &&
          (!nullLocation || (b.location_id ?? null) === null),
      );
      return this.q(
        found ? [{ id: found.id, qty_on_hand: found.qty_on_hand, cost_paisa: found.cost_paisa }] : [],
      );
    }

    // -- stock_batches: writes --------------------------------------
    if (s.includes("INSERT INTO stock_batches")) {
      // (234) The GRN post insert carries mfg_date ($5); the
      // opening-stock / transfer inserts keep the old 7-param shape.
      const isMfg = s.includes("mfg_date");
      const row: Row = {
        id: this.nextId("batch"),
        tenant_id: p[0],
        product_id: p[1],
        batch_no: p[2],
        expiry_date: p[3],
        ...(isMfg ? { mfg_date: p[4] } : {}),
        qty_on_hand: isMfg ? p[5] : p[4],
        cost_paisa: isMfg ? p[6] : p[5],
        location_id: isMfg ? p[7] : p[6],
        received_at: this.stamp(),
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.batches.push(row);
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand - $2")) {
      const b = this.batches.find((x) => x.id === p[0]);
      if (b) b.qty_on_hand = Math.round((num(b.qty_on_hand) - num(p[1])) * 1000) / 1000;
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand + $1, cost_paisa = $2")) {
      const b = this.batches.find((x) => x.id === p[2]);
      if (b) {
        b.qty_on_hand = Math.round((num(b.qty_on_hand) + num(p[0])) * 1000) / 1000;
        b.cost_paisa = p[1];
      }
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand + $2")) {
      const b = this.batches.find((x) => x.id === p[0]);
      if (b) b.qty_on_hand = Math.round((num(b.qty_on_hand) + num(p[1])) * 1000) / 1000;
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = $2")) {
      const b = this.batches.find((x) => x.id === p[0]);
      if (b) b.qty_on_hand = p[1];
      return this.q([]);
    }

    // -- transfers --------------------------------------------------
    if (s.includes("substring(transfer_no FROM 5)")) {
      const max = this.transfers.reduce((m, t) => {
        const match = /^TRF-(\d+)$/.exec(t.transfer_no as string);
        return match ? Math.max(m, Number(match[1])) : m;
      }, 0);
      return this.q([{ n: String(max + 1) }]);
    }
    if (s.includes("INSERT INTO stock_transfers")) {
      const row: Row = {
        id: this.nextId("tr"),
        tenant_id: p[0],
        transfer_no: p[1],
        from_location_id: p[2],
        to_location_id: p[3],
        status: "draft",
        created_by: p[4],
        dispatched_by: null,
        dispatched_at: null,
        received_by: null,
        received_at: null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.transfers.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO stock_transfer_items")) {
      const row: Row = {
        id: this.nextId("tri"),
        tenant_id: p[0],
        transfer_id: p[1],
        product_id: p[2],
        batch_id: p[3],
        qty: p[4],
        batch_no: p[5],
        expiry_date: p[6],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.transferItems.push(row);
      return this.q([]);
    }
    if (s.includes("INSERT INTO stock_transfer_batches")) {
      const row: Row = {
        id: this.nextId("trb"),
        tenant_id: p[0],
        transfer_item_id: p[1],
        batch_id: p[2],
        qty: p[3],
        batch_no: p[4],
        expiry_date: p[5],
        cost_paisa: p[6],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.transferBatches.push(row);
      return this.q([]);
    }
    if (s.includes("SELECT id, transfer_no, from_location_id, to_location_id, status FROM stock_transfers WHERE id = $1 FOR UPDATE")) {
      const t = this.transfers.find((x) => x.id === p[0]);
      return this.q(
        t
          ? [{ id: t.id, transfer_no: t.transfer_no, from_location_id: t.from_location_id, to_location_id: t.to_location_id, status: t.status }]
          : [],
      );
    }
    if (s.includes("SELECT from_location_id, to_location_id FROM stock_transfers WHERE id = $1")) {
      const t = this.transfers.find((x) => x.id === p[0]);
      return this.q(
        t ? [{ from_location_id: t.from_location_id, to_location_id: t.to_location_id }] : [],
      );
    }
    if (s.includes("FROM stock_transfers t") && s.includes("WHERE t.id = $1")) {
      const t = this.transfers.find((x) => x.id === p[0]);
      if (!t) return this.q([]);
      const fl = this.locations.find((l) => l.id === t.from_location_id);
      const tl = this.locations.find((l) => l.id === t.to_location_id);
      return this.q([
        {
          ...t,
          from_location_name: fl?.name ?? null,
          to_location_name: tl?.name ?? null,
          from_branch_id: (fl?.branch_id as string | null) ?? null,
          to_branch_id: (tl?.branch_id as string | null) ?? null,
        },
      ]);
    }
    if (s.includes("FROM stock_transfers t") && s.includes("item_count")) {
      const branchId = (p[0] as string | null) ?? null;
      let list = [...this.transfers].sort((a, b) =>
        (a.created_at as string) < (b.created_at as string) ? 1 : -1,
      );
      if (branchId !== null) {
        list = list.filter(
          (t) =>
            this.branchOfLocation(t.from_location_id as string | null) === branchId ||
            this.branchOfLocation(t.to_location_id as string | null) === branchId,
        );
      }
      // Search (?q=): the store passes the LIKE pattern as $2
      // (null when blank). Apply it before the 100-row cap, exactly
      // like the SQL does.
      const pattern = (p[1] as string | null) ?? null;
      if (pattern !== null) {
        const needle = pattern
          .replace(/^%|%$/g, "")
          .replace(/\\(.)/g, "$1")
          .toLowerCase();
        list = list.filter((t) => {
          const fl = this.locations.find((l) => l.id === t.from_location_id);
          const tl = this.locations.find((l) => l.id === t.to_location_id);
          const hay = [
            t.transfer_no,
            fl?.name ?? "Main Store",
            tl?.name ?? "Main Store",
            t.status,
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(needle);
        });
      }
      return this.q(
        list.slice(0, 100).map((t) => {
          const fl = this.locations.find((l) => l.id === t.from_location_id);
          const tl = this.locations.find((l) => l.id === t.to_location_id);
          const items = this.transferItems.filter((i) => i.transfer_id === t.id);
          return {
            ...t,
            from_location_name: fl?.name ?? null,
            to_location_name: tl?.name ?? null,
            from_branch_id: (fl?.branch_id as string | null) ?? null,
            to_branch_id: (tl?.branch_id as string | null) ?? null,
            item_count: items.length,
            total_qty: items.reduce((sum, i) => sum + num(i.qty), 0),
          };
        }),
      );
    }
    if (s.includes("UPDATE stock_transfers") && s.includes("status = 'in_transit'")) {
      const t = this.transfers.find((x) => x.id === p[1]);
      if (t) { t.status = "in_transit"; t.dispatched_by = p[0]; t.dispatched_at = this.stamp(); }
      return this.q([]);
    }
    if (s.includes("UPDATE stock_transfers") && s.includes("status = 'received'")) {
      const t = this.transfers.find((x) => x.id === p[1]);
      if (t) { t.status = "received"; t.received_by = p[0]; t.received_at = this.stamp(); }
      return this.q([]);
    }
    if (s.includes("UPDATE stock_transfers") && s.includes("status = 'cancelled'")) {
      const t = this.transfers.find((x) => x.id === p[0]);
      if (t) t.status = "cancelled";
      return this.q([]);
    }
    // Transfer detail items / dispatch items (same join, both read
    // the selected columns off the returned rows).
    if (s.includes("FROM stock_transfer_items i") && s.includes("JOIN products p") && s.includes("WHERE i.transfer_id = $1")) {
      const rows = this.transferItems
        .filter((i) => i.transfer_id === p[0])
        .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? -1 : 1))
        .map((i) => {
          const prod = this.products.find((x) => x.id === i.product_id);
          return {
            ...i,
            product_name: prod?.name ?? null,
            sku: null,
            base_unit: null,
          };
        });
      return this.q(rows);
    }
    // Transfer allocations: detail (by item), receive (by product),
    // cancel (batch + qty only) — one handler, all columns present.
    if (s.includes("FROM stock_transfer_batches ab") && s.includes("JOIN stock_transfer_items i")) {
      const rows = this.transferBatches
        .filter((ab) => {
          const item = this.transferItems.find((i) => i.id === ab.transfer_item_id);
          return item?.transfer_id === p[0];
        })
        .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? -1 : 1))
        .map((ab) => {
          const item = this.transferItems.find((i) => i.id === ab.transfer_item_id);
          return { ...ab, product_id: item?.product_id ?? null };
        });
      return this.q(rows);
    }

    // -- GRNs -------------------------------------------------------
    if (s.includes("substring(grn_no FROM 5)")) {
      const max = this.grns.reduce((m, g) => {
        const match = /^GRN-(\d+)$/.exec(g.grn_no as string);
        return match ? Math.max(m, Number(match[1])) : m;
      }, 0);
      return this.q([{ n: String(max + 1) }]);
    }
    if (s.includes("INSERT INTO retail_grns")) {
      const row: Row = {
        id: this.nextId("grn"),
        tenant_id: p[0],
        branch_id: p[1],
        supplier_id: p[2],
        supplier_name: p[3],
        grn_no: p[4],
        status: "draft",
        total_cost_paisa: p[5],
        created_by: p[6],
        received_by: null,
        received_at: null,
        posted_by: null,
        posted_at: null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.grns.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO retail_grn_items")) {
      this.grnItems.push({
        id: this.nextId("grni"),
        tenant_id: p[0],
        grn_id: p[1],
        product_id: p[2],
        qty: p[3],
        cost_paisa: p[4],
        batch_no: p[5],
        expiry_date: p[6],
        // (234, owner Dec 12 MFG) createGrn now stores the MFG at $8.
        mfg_date: p[7] ?? null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      return this.q([]);
    }
    if (s.includes("FROM retail_grns g") && s.includes("item_count")) {
      const branchId = (p[0] as string | null) ?? null;
      let list = [...this.grns].sort((a, b) =>
        (a.created_at as string) < (b.created_at as string) ? 1 : -1,
      );
      if (branchId !== null) {
        const main = this.mainBranchId();
        list = list.filter(
          (g) =>
            (g.branch_id as string | null) === branchId ||
            ((g.branch_id as string | null) === null && branchId === main),
        );
      }
      return this.q(
        list.slice(0, 100).map((g) => ({
          ...g,
          item_count: this.grnItems.filter((i) => i.grn_id === g.id).length,
        })),
      );
    }
    if (s.includes("FROM retail_grns WHERE id = $1 FOR UPDATE")) {
      const g = this.grns.find((x) => x.id === p[0]);
      return this.q(g ? [{ ...g }] : []);
    }
    if (s.includes("FROM retail_grns WHERE id = $1")) {
      const g = this.grns.find((x) => x.id === p[0]);
      return this.q(g ? [{ ...g }] : []);
    }
    if (s.includes("FROM retail_grn_items WHERE grn_id = $1")) {
      return this.q(
        this.grnItems
          .filter((i) => i.grn_id === p[0])
          .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? -1 : 1))
          .map((i) => ({ ...i })),
      );
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'received'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "received"; g.received_by = p[0]; g.received_at = this.stamp(); }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'posted'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "posted"; g.posted_by = p[0]; g.posted_at = this.stamp(); }
      return this.q([]);
    }
    if (s.includes("SELECT id FROM suppliers WHERE id = $1")) {
      const sup = this.suppliers.find((x) => x.id === p[0]);
      return this.q(sup ? [{ id: sup.id }] : []);
    }

    // -- supplier ledger --------------------------------------------
    if (s.includes("FROM suppliers") && s.includes("WHERE is_active = true")) {
      return this.q(
        this.suppliers
          .filter((x) => x.is_active === true)
          .sort((a, b) => ((a.name as string) < (b.name as string) ? -1 : 1))
          .map((x) => ({ ...x })),
      );
    }
    if (s.includes("FROM suppliers") && s.includes("WHERE id = $1 AND is_active = true")) {
      const sup = this.suppliers.find((x) => x.id === p[0] && x.is_active === true);
      return this.q(sup ? [{ ...sup }] : []);
    }
    if (s.includes("FROM supplier_transactions")) {
      return this.q(
        this.supplierTx.map((t) => ({
          ...t,
          ref: `TX-${(t.id as string).slice(0, 8)}`,
        })),
      );
    }
    if (s.includes("FROM retail_grns") && s.includes("status = 'posted'")) {
      return this.q(
        this.grns
          .filter((g) => g.status === "posted")
          .map((g) => ({
            supplier_id: g.supplier_id,
            supplier_name: g.supplier_name,
            total_cost_paisa: g.total_cost_paisa,
            branch_id: g.branch_id,
            at: (g.posted_at as string | null) ?? (g.created_at as string),
            grn_no: g.grn_no,
            id: g.id,
          })),
      );
    }
    if (s.includes("FROM retail_purchase_returns") && s.includes("status = 'sent'")) {
      return this.q(
        this.returns
          .filter((r) => r.status === "sent")
          .map((r) => ({
            supplier_id: r.supplier_id,
            supplier_name: r.supplier_name,
            total_claim_paisa: r.total_claim_paisa,
            at: (r.sent_at as string | null) ?? (r.created_at as string),
            return_no: r.return_no,
            id: r.id,
          })),
      );
    }
    if (s.includes("FROM retail_purchase_return_lines l") && s.includes("CASE WHEN l.batch_id IS NULL")) {
      return this.q(
        this.returnLines.map((l) => {
          const batchId = (l.batch_id as string | null) ?? null;
          let branch: string | null = null;
          if (batchId !== null) {
            const b = this.batches.find((x) => x.id === batchId);
            branch = b ? this.branchOfLocation(b.location_id as string | null) : null;
          }
          return { return_id: l.return_id, batch_id: batchId, batch_branch_id: branch };
        }),
      );
    }

    // -- purchase returns -------------------------------------------
    if (s.includes("substring(return_no FROM 5)")) {
      const max = this.returns.reduce((m, r) => {
        const match = /^RTV-(\d+)$/.exec(r.return_no as string);
        return match ? Math.max(m, Number(match[1])) : m;
      }, 0);
      return this.q([{ n: String(max + 1) }]);
    }
    if (s.includes("INSERT INTO retail_purchase_returns")) {
      const row: Row = {
        id: this.nextId("rtv"),
        tenant_id: p[0],
        supplier_id: p[1],
        supplier_name: p[2],
        return_no: p[3],
        status: "draft",
        total_claim_paisa: p[4],
        created_by: p[5],
        sent_by: null,
        sent_at: null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.returns.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO retail_purchase_return_lines")) {
      this.returnLines.push({
        id: this.nextId("rtvl"),
        tenant_id: p[0],
        return_id: p[1],
        product_id: p[2],
        batch_id: p[3],
        qty: p[4],
        cost_paisa: p[5],
        claim_paisa: p[6],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      return this.q([]);
    }
    // (211) fetchReturnDetail now joins retail_grns for grn_no
    // (aliased head, r.id = $1) — answer it like the bare head
    // query, with the GRN number resolved from the seeded GRNs.
    if (s.includes("FROM retail_purchase_returns r") && s.includes("LEFT JOIN retail_grns") && s.includes("WHERE r.id = $1")) {
      const r = this.returns.find((x) => x.id === p[0]);
      if (!r) return this.q([]);
      const g = this.grns.find((x) => x.id === (r.grn_id as string | null));
      return this.q([{ ...r, grn_no: g ? (g.grn_no as string) : null }]);
    }
    if (s.includes("FROM retail_purchase_returns WHERE id = $1 FOR UPDATE")) {
      const r = this.returns.find((x) => x.id === p[0]);
      return this.q(r ? [{ ...r }] : []);
    }
    if (s.includes("FROM retail_purchase_returns WHERE id = $1")) {
      const r = this.returns.find((x) => x.id === p[0]);
      return this.q(r ? [{ ...r }] : []);
    }
    if (s.includes("FROM retail_purchase_return_lines l") && s.includes("JOIN products p")) {
      return this.q(
        this.returnLines
          .filter((l) => l.return_id === p[0])
          .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? -1 : 1))
          .map((l) => {
            const prod = this.products.find((x) => x.id === l.product_id);
            const b = this.batches.find((x) => x.id === l.batch_id);
            const loc = b ? this.locations.find((x) => x.id === b.location_id) : undefined;
            return {
              ...l,
              product_name: prod?.name ?? null,
              product_sku: null,
              base_unit: null,
              batch_no: b?.batch_no ?? null,
              batch_location_id: (b?.location_id as string | null) ?? null,
              batch_branch_id: (loc?.branch_id as string | null) ?? null,
            };
          }),
      );
    }
    if (s.includes("FROM retail_purchase_return_lines WHERE return_id = $1")) {
      return this.q(
        this.returnLines
          .filter((l) => l.return_id === p[0])
          .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? -1 : 1))
          .map((l) => ({ ...l })),
      );
    }
    if (s.includes("FROM retail_purchase_returns r") && s.includes("line_count")) {
      return this.q(
        [...this.returns]
          .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? 1 : -1))
          .slice(0, 100)
          .map((r) => ({
            ...r,
            line_count: this.returnLines.filter((l) => l.return_id === r.id).length,
          })),
      );
    }
    if (s.includes("UPDATE retail_purchase_returns") && s.includes("status = 'sent'")) {
      const r = this.returns.find((x) => x.id === p[1]);
      if (r) { r.status = "sent"; r.sent_by = p[0]; r.sent_at = this.stamp(); }
      return this.q([]);
    }

    throw new Error(`FakeDb cannot answer SQL: ${sql.slice(0, 160)}`);
  }
}

/** A seeded two-branch department-store tenant: Main Branch (Main
 *  Store + Godown) and Branch 2 (Main Store), one product, FEFO
 *  batches at each branch. */
function seedDeptStore(): FakeDb {
  const db = new FakeDb();
  db.branches = [
    { id: MAIN, tenant_id: TENANT, name: "Main Branch", is_active: true, created_at: db.stamp() },
    { id: BRANCH2, tenant_id: TENANT, name: "Branch 2", is_active: true, created_at: db.stamp() },
  ];
  db.users = [
    // Branch staff are cashiers: owner/supervisor are head-office
    // (Dec 8, 2026 — never branch-bound, even with a branch_id on
    // the row), so the branch-bound fixtures must not be
    // supervisors.
    { id: HO_USER, branch_id: null, role_name: "owner" },
    { id: SUP_A, branch_id: MAIN, role_name: "cashier" },
    { id: SUP_B, branch_id: BRANCH2, role_name: "cashier" },
  ];
  db.locations = [
    { id: LOC_MAIN_STORE, tenant_id: TENANT, name: "Main Store", kind: "store", branch_id: MAIN, is_active: true },
    { id: LOC_MAIN_GODOWN, tenant_id: TENANT, name: "Main Godown", kind: "godown", branch_id: MAIN, is_active: true },
    { id: LOC_B_STORE, tenant_id: TENANT, name: "Branch 2 Store", kind: "store", branch_id: BRANCH2, is_active: true },
  ];
  db.products = [{ id: P1, name: "Sugar 1kg", cost_paisa: 100 }];
  const received = db.stamp();
  db.batches = [
    { id: BATCH_A1, tenant_id: TENANT, product_id: P1, batch_no: "BN-1", expiry_date: "2027-06-01", qty_on_hand: 10, cost_paisa: 100, location_id: LOC_MAIN_STORE, received_at: received },
    { id: BATCH_A2, tenant_id: TENANT, product_id: P1, batch_no: "BN-2", expiry_date: "2027-01-01", qty_on_hand: 5, cost_paisa: 90, location_id: LOC_MAIN_STORE, received_at: received },
    { id: BATCH_B1, tenant_id: TENANT, product_id: P1, batch_no: "BN-1", expiry_date: "2027-06-01", qty_on_hand: 10, cost_paisa: 100, location_id: LOC_B_STORE, received_at: received },
    { id: BATCH_G1, tenant_id: TENANT, product_id: P1, batch_no: "BN-9", expiry_date: "2027-03-01", qty_on_hand: 7, cost_paisa: 95, location_id: LOC_MAIN_GODOWN, received_at: received },
  ];
  db.suppliers = [
    { id: SUP1, name: "Wholesale Supplier", phone: "", address: "", contact_name: "", email: "", is_active: true },
  ];
  return db;
}

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

test("transferFlowKind: same branch, inter-branch, godown -> branch", () => {
  assert.equal(transferFlowKind(MAIN, MAIN), "same_branch");
  assert.equal(transferFlowKind(MAIN, BRANCH2), "inter_branch");
  // A godown -> branch transfer is the inter-branch flow when the
  // godown and the store sit in different branches — the kind does
  // not change the flow, the branches do.
  assert.equal(transferFlowKind(MAIN, BRANCH2), "inter_branch");
  assert.equal(transferFlowKind(null, BRANCH2), "same_branch");
  assert.equal(transferFlowKind(null, null), "same_branch");
});

test("transferTouchesBranch: either side counts, nothing else", () => {
  assert.equal(transferTouchesBranch(MAIN, BRANCH2, MAIN), true);
  assert.equal(transferTouchesBranch(MAIN, BRANCH2, BRANCH2), true);
  assert.equal(transferTouchesBranch(MAIN, MAIN, BRANCH2), false);
  assert.equal(transferTouchesBranch(null, MAIN, MAIN), true);
});

// DoE combined — transfer merges use the weighted average, same
// rule as GRN merges (DoE money train A): the old "last allocation
// wins" repriced the plan to the newest cost.
test("planReceiveMerges weighted-averages same-key allocations: 10 @ Rs 100 + 10 @ Rs 120 → Rs 110", () => {
  const plans = planReceiveMerges(
    [
      { product_id: P1, batch_id: "b1", batch_no: "BN-1", expiry_date: "2027-06-01", cost_paisa: 10000, qty: 10 },
      { product_id: P1, batch_id: "b2", batch_no: "BN-1", expiry_date: "2027-06-01", cost_paisa: 12000, qty: 10 },
    ],
    LOC_B_STORE,
  );
  assert.equal(plans.length, 1);
  assert.equal(plans[0].qty, 20);
  assert.equal(plans[0].cost_paisa, 11000);
  assert.equal(plans[0].batch_no, "BN-1");
  assert.equal(plans[0].location_id, LOC_B_STORE);
});

test("planReceiveMerges weighted-averages three allocations with one rounding, not a rounded chain", () => {
  // 1 @ Rs 100 + 2 @ Rs 101 + 2 @ Rs 102 → Rs 506.00 / 5 units
  // = Rs 101.20 — one rounding at the end, not a rounded chain.
  const plans = planReceiveMerges(
    [
      { product_id: P1, batch_id: "b1", batch_no: "BN-1", expiry_date: "2027-06-01", cost_paisa: 10000, qty: 1 },
      { product_id: P1, batch_id: "b2", batch_no: "BN-1", expiry_date: "2027-06-01", cost_paisa: 10100, qty: 2 },
      { product_id: P1, batch_id: "b3", batch_no: "BN-1", expiry_date: "2027-06-01", cost_paisa: 10200, qty: 2 },
    ],
    LOC_B_STORE,
  );
  assert.equal(plans.length, 1);
  assert.equal(plans[0].qty, 5);
  assert.equal(plans[0].cost_paisa, 10120);
});

test("attributeReturnBranch: one branch, none named, mixed", () => {
  assert.deepEqual(
    attributeReturnBranchRTV([{ batch_id: "b1", batch_branch_id: MAIN }]),
    { branchId: MAIN, mixed: false },
  );
  assert.deepEqual(
    attributeReturnBranchRTV([
      { batch_id: "b1", batch_branch_id: MAIN },
      { batch_id: "b2", batch_branch_id: MAIN },
    ]),
    { branchId: MAIN, mixed: false },
  );
  assert.deepEqual(
    attributeReturnBranchRTV([{ batch_id: null, batch_branch_id: null }]),
    { branchId: null, mixed: false },
  );
  assert.deepEqual(
    attributeReturnBranchRTV([
      { batch_id: "b1", batch_branch_id: MAIN },
      { batch_id: "b2", batch_branch_id: BRANCH2 },
    ]),
    { branchId: null, mixed: true },
  );
  // Unnamed lines do not make a return mixed — the named batches
  // still determine the branch.
  assert.deepEqual(
    attributeReturnBranchRTV([
      { batch_id: "b1", batch_branch_id: MAIN },
      { batch_id: null, batch_branch_id: null },
    ]),
    { branchId: MAIN, mixed: false },
  );
});

test("effectiveListBranchId reuses the D2 report scope for list views", () => {
  const cashierScope = resolveReportScope({
    role: "cashier",
    businessType: "department_store",
    userBranchId: BRANCH2,
    userId: SUP_B,
  });
  assert.ok(!("error" in cashierScope));
  if ("error" in cashierScope) return;
  // A branch cashier's transfer/GRN/ledger/RTV list is their branch.
  assert.equal(
    effectiveListBranchId({ businessType: "department_store", scope: cashierScope.scope }),
    BRANCH2,
  );
  // Retail IS branch-scoped since Dec 8, 2026 (Branch Switcher):
  // the same scope applies and the list narrows to the cashier's
  // branch — the pooled-retail behaviour is gone.
  assert.equal(
    effectiveListBranchId({ businessType: "retail", scope: cashierScope.scope }),
    BRANCH2,
  );
  const ownerScope = resolveReportScope({
    role: "owner",
    businessType: "department_store",
    userBranchId: null,
    userId: HO_USER,
    requestedBranchId: MAIN,
  });
  assert.ok(!("error" in ownerScope));
  if ("error" in ownerScope) return;
  assert.equal(
    effectiveListBranchId({ businessType: "department_store", scope: ownerScope.scope }),
    MAIN,
  );
  // A cashier asking for another branch is refused, not silently
  // re-scoped — the same rule the day-close route enforces.
  const refused = resolveReportScope({
    role: "cashier",
    businessType: "department_store",
    userBranchId: BRANCH2,
    userId: SUP_B,
    requestedBranchId: MAIN,
  });
  assert.ok("error" in refused);
});

// ---------------------------------------------------------------------------
// Transfers end to end (fake client, real store functions)
// ---------------------------------------------------------------------------

test("transfer A->B moves exact quantities with batch/expiry snapshots intact", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 6, batch_id: null }],
  });
  assert.ok(!("error" in created), JSON.stringify(created));
  if ("error" in created) return;
  assert.equal(created.value.transfer_no, "TRF-1");
  assert.equal(created.value.status, "draft");
  // A draft moves NO stock.
  assert.equal(db.batchQty(BATCH_A1), 10);
  assert.equal(db.batchQty(BATCH_A2), 5);
  assert.equal(db.batchQty(BATCH_B1), 10);

  const dispatched = await dispatchTransfer(client, session(HO_USER, "owner"), created.value.id as string);
  assert.ok(!("error" in dispatched), JSON.stringify(dispatched));
  if ("error" in dispatched) return;
  assert.equal(dispatched.value.status, "in_transit");
  // FEFO split is recorded with batch_no / expiry / cost intact:
  // earliest-expiry BN-2 (5) first, then BN-1 (1).
  const allocs = dispatched.value.items[0].allocations as Row[];
  assert.deepEqual(
    allocs.map((a) => ({ batch_no: a.batch_no, qty: a.qty, expiry_date: a.expiry_date, cost_paisa: a.cost_paisa })),
    [
      { batch_no: "BN-2", qty: 5, expiry_date: "2027-01-01", cost_paisa: 90 },
      { batch_no: "BN-1", qty: 1, expiry_date: "2027-06-01", cost_paisa: 100 },
    ],
  );
  // In-transit accounting: source down, destination NOT up yet.
  assert.equal(db.batchQty(BATCH_A2), 0);
  assert.equal(db.batchQty(BATCH_A1), 9);
  assert.equal(db.batchQty(BATCH_B1), 10);

  const received = await receiveTransfer(client, session(HO_USER, "owner"), created.value.id as string);
  assert.ok(!("error" in received), JSON.stringify(received));
  if ("error" in received) return;
  assert.equal(received.value.status, "received");
  // Destination up ONLY on receive: BN-1 merges into the existing
  // Branch 2 batch (same product + batch_no + expiry + location),
  // BN-2 arrives as its own batch with its expiry and cost.
  assert.equal(db.batchQty(BATCH_B1), 11);
  const destBn2 = db.batches.find(
    (b) => b.product_id === P1 && b.batch_no === "BN-2" && b.location_id === LOC_B_STORE,
  );
  assert.ok(destBn2);
  assert.equal(num(destBn2!.qty_on_hand), 5);
  assert.equal(destBn2!.expiry_date, "2027-01-01");
  assert.equal(num(destBn2!.cost_paisa), 90);
  assert.equal(db.branchQty(BRANCH2, P1), 16);
  // Main keeps 9 at the store + 7 at the godown (the godown batch
  // never moved).
  assert.equal(db.branchQty(MAIN, P1), 16);
});

// DoE combined — a transfer receive merges into the destination
// pile at the WEIGHTED AVERAGE, same rule as GRN merges (DoE money
// train A): the incoming cost never reprices the units already on
// the destination shelf.
test("transfer receive merges into the destination pile at the weighted average, not the incoming cost", async () => {
  const db = seedDeptStore();
  // Destination pile: 10 @ 80. The incoming BN-1 unit costs 100 —
  // under the old latest-cost-wins the whole pile repriced to 100.
  db.batches.find((b) => b.id === BATCH_B1)!.cost_paisa = 80;
  const client = db.asClient();
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 6, batch_id: null }],
  });
  assert.ok(!("error" in created), JSON.stringify(created));
  if ("error" in created) return;
  const dispatched = await dispatchTransfer(client, session(HO_USER, "owner"), created.value.id as string);
  assert.ok(!("error" in dispatched), JSON.stringify(dispatched));
  if ("error" in dispatched) return;
  const received = await receiveTransfer(client, session(HO_USER, "owner"), created.value.id as string);
  assert.ok(!("error" in received), JSON.stringify(received));
  if ("error" in received) return;
  // BN-1 (1 @ 100) merges into BATCH_B1 (10 @ 80): (800 + 100)/11
  // = 81.8 → 82 — not 100, and the pile keeps its 10 units plus 1.
  assert.equal(db.batchQty(BATCH_B1), 11);
  const dest = db.batches.find((b) => b.id === BATCH_B1)!;
  assert.equal(num(dest.cost_paisa), 82);
  // BN-2 arrives as its own batch, untouched by the merge.
  const destBn2 = db.batches.find(
    (b) => b.product_id === P1 && b.batch_no === "BN-2" && b.location_id === LOC_B_STORE,
  );
  assert.ok(destBn2);
  assert.equal(num(destBn2!.cost_paisa), 90);
});

test("a chosen batch is snapshotted onto the transfer line", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 2, batch_id: BATCH_A1 }],
  });
  assert.ok(!("error" in created));
  if ("error" in created) return;
  assert.equal(created.value.items[0].batch_no, "BN-1");
  assert.equal(created.value.items[0].expiry_date, "2027-06-01");
});

test("cancel from in_transit returns stock to the source branch's exact batches", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 3, batch_id: null }],
  });
  assert.ok(!("error" in created));
  if ("error" in created) return;
  const id = created.value.id as string;
  const dispatched = await dispatchTransfer(client, session(HO_USER, "owner"), id);
  assert.ok(!("error" in dispatched));
  // FEFO took all 3 from BN-2 (earliest expiry).
  assert.equal(db.batchQty(BATCH_A2), 2);
  assert.equal(db.batchQty(BATCH_A1), 10);
  assert.equal(db.batchQty(BATCH_B1), 10);
  const cancelled = await cancelTransfer(client, session(HO_USER, "owner"), id);
  assert.ok(!("error" in cancelled), JSON.stringify(cancelled));
  if ("error" in cancelled) return;
  assert.equal(cancelled.value.status, "cancelled");
  // Exact restoration, batch by batch — not a pooled top-up.
  assert.equal(db.batchQty(BATCH_A2), 5);
  assert.equal(db.batchQty(BATCH_A1), 10);
  assert.equal(db.batchQty(BATCH_B1), 10);
  // Main: 10 + 5 at the store + 7 untouched at the godown.
  assert.equal(db.branchQty(MAIN, P1), 22);
  assert.equal(db.branchQty(BRANCH2, P1), 10);
});

test("bakery: cross-branch draft refused, same-branch godown -> store allowed", async () => {
  const db = seedDeptStore();
  db.businessType = "bakery";
  const client = db.asClient();
  const refused = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.equal(refused.status, 400);
  assert.match(refused.error, /one branch/);
  // The karkhana -> shop flow is within the one branch.
  const allowed = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_GODOWN,
    to_location_id: LOC_MAIN_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok(!("error" in allowed), JSON.stringify(allowed));
});

test("godown -> branch is the inter-branch flow for a department store", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_GODOWN,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 2, batch_id: null }],
  });
  assert.ok(!("error" in created), JSON.stringify(created));
  if ("error" in created) return;
  const dispatched = await dispatchTransfer(client, session(HO_USER, "owner"), created.value.id as string);
  assert.ok(!("error" in dispatched));
  assert.equal(db.batchQty(BATCH_G1), 5);
  const received = await receiveTransfer(client, session(HO_USER, "owner"), created.value.id as string);
  assert.ok(!("error" in received));
  const dest = db.batches.find(
    (b) => b.product_id === P1 && b.batch_no === "BN-9" && b.location_id === LOC_B_STORE,
  );
  assert.ok(dest);
  assert.equal(num(dest!.qty_on_hand), 2);
  assert.equal(dest!.expiry_date, "2027-03-01");
});

test("branch-bound creator cannot create a transfer touching neither branch", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const refused = await createTransfer(client, session(SUP_B), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_MAIN_GODOWN,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.equal(refused.status, 403);
  // The same supervisor MAY create a transfer touching their branch.
  const allowed = await createTransfer(client, session(SUP_B), {
    from_location_id: LOC_B_STORE,
    to_location_id: LOC_MAIN_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok(!("error" in allowed), JSON.stringify(allowed));
});

test("branch-bound actors cannot dispatch / receive / cancel another branch's transfer", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_MAIN_GODOWN,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok(!("error" in created));
  if ("error" in created) return;
  const id = created.value.id as string;
  const dispatchRefused = await dispatchTransfer(client, session(SUP_B), id);
  assert.ok("error" in dispatchRefused);
  if (!("error" in dispatchRefused)) return;
  assert.equal(dispatchRefused.status, 403);
  const dispatched = await dispatchTransfer(client, session(SUP_A), id);
  assert.ok(!("error" in dispatched), JSON.stringify(dispatched));
  const receiveRefused = await receiveTransfer(client, session(SUP_B), id);
  assert.ok("error" in receiveRefused);
  if (!("error" in receiveRefused)) return;
  assert.equal(receiveRefused.status, 403);
  const cancelRefused = await cancelTransfer(client, session(SUP_B), id);
  assert.ok("error" in cancelRefused);
  if (!("error" in cancelRefused)) return;
  assert.equal(cancelRefused.status, 403);
  // Head office can finish it.
  const received = await receiveTransfer(client, session(HO_USER, "owner"), id);
  assert.ok(!("error" in received));
});

test("transfer list visibility: branch staff see only transfers touching their branch", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const t1 = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  const t2 = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_MAIN_GODOWN,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok(!("error" in t1) && !("error" in t2));
  const all = await fetchTransferList(client);
  assert.equal(all.length, 2);
  const branch2 = await fetchTransferList(client, { branchId: BRANCH2 });
  assert.deepEqual(branch2.map((t) => t.transfer_no), ["TRF-1"]);
  const main = await fetchTransferList(client, { branchId: MAIN });
  assert.equal(main.length, 2);
  // The store-level touch check agrees with the list filter.
  assert.equal(
    await storeTransferTouchesBranch(client, TENANT, t1.value.id as string, BRANCH2),
    true,
  );
  assert.equal(
    await storeTransferTouchesBranch(client, TENANT, t2.value.id as string, BRANCH2),
    false,
  );
  assert.equal(
    await storeTransferTouchesBranch(client, TENANT, "00000000-0000-4000-8000-000000000000", BRANCH2),
    null,
  );
});

test("transfer list search (?q=): matches transfer no, locations and status before the cap", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const t1 = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  const t2 = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_MAIN_GODOWN,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok(!("error" in t1) && !("error" in t2));
  // Blank query returns everything (no filter).
  assert.equal((await fetchTransferList(client, { q: "" })).length, 2);
  assert.equal((await fetchTransferList(client, { q: "   " })).length, 2);
  // Transfer no.
  assert.deepEqual(
    (await fetchTransferList(client, { q: "trf-1" })).map((t) => t.transfer_no),
    ["TRF-1"],
  );
  // Destination location name (case-insensitive).
  assert.deepEqual(
    (await fetchTransferList(client, { q: "GODOWN" })).map((t) => t.transfer_no),
    ["TRF-2"],
  );
  // "Main Store" is the null from-location's display name.
  assert.equal((await fetchTransferList(client, { q: "main store" })).length, 2);
  // Status.
  assert.equal((await fetchTransferList(client, { q: "draft" })).length, 2);
  // No match returns [].
  assert.deepEqual(await fetchTransferList(client, { q: "zzz" }), []);
  // A LIKE wildcard in the query is literal, not a wildcard.
  assert.deepEqual(await fetchTransferList(client, { q: "%" }), []);
});

test("a transfer never appears in any day-close bucket (D2 reconciliation anchor)", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const dayRows: DayCloseSaleRow[] = [
    {
      branch_id: MAIN,
      branch_name: "Main Branch",
      counter_no: 1,
      cashier_user_id: SUP_A,
      cashier_name: "Supervisor A",
      status: "completed",
      payment_method: "cash",
      subtotal_paisa: 10000,
      discount_paisa: 0,
      total_paisa: 10000,
    },
    {
      branch_id: BRANCH2,
      branch_name: "Branch 2",
      counter_no: 1,
      cashier_user_id: SUP_B,
      cashier_name: "Supervisor B",
      status: "completed",
      payment_method: "card",
      subtotal_paisa: 5000,
      discount_paisa: 0,
      total_paisa: 5000,
    },
  ];
  const before = summarizeDayClose(dayRows);
  assert.equal(before.consolidated.total_paisa, 15000);
  assert.equal(before.branches.find((b) => b.branch_id === MAIN)?.total_paisa, 10000);
  assert.equal(before.branches.find((b) => b.branch_id === BRANCH2)?.total_paisa, 5000);

  // A full inter-branch transfer lifecycle runs on the same store.
  const created = await createTransfer(client, session(HO_USER, "owner"), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 4, batch_id: null }],
  });
  assert.ok(!("error" in created));
  if ("error" in created) return;
  const id = created.value.id as string;
  assert.ok(!("error" in await dispatchTransfer(client, session(HO_USER, "owner"), id)));
  assert.ok(!("error" in await receiveTransfer(client, session(HO_USER, "owner"), id)));

  // The day's sales rows are untouched by the transfer, so every
  // bucket ties exactly as before — and no transfer query ever
  // touched the sales table at all.
  const after = summarizeDayClose(dayRows);
  assert.deepEqual(after, before);
  assert.equal(
    db.queries.filter((sql) => sql.includes("retail_sales")).length,
    0,
  );
});

test("branch lock: staff send only from their own branch, receive only into it (owner Dec 8)", async () => {
  const db = seedDeptStore();
  db.businessType = "retail";
  const client = db.asClient();
  // SUP_B is bound to Branch 2: creating a Branch 1 -> Branch 2
  // transfer (From is not their branch) is refused, stock untouched.
  const refused = await createTransfer(client, session(SUP_B), {
    from_location_id: LOC_MAIN_STORE,
    to_location_id: LOC_B_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok("error" in refused && refused.status === 403, JSON.stringify(refused));
  assert.equal(db.batchQty(BATCH_A2), 5);
  // The reverse direction is theirs to send: Branch 2 -> Branch 1.
  const created = await createTransfer(client, session(SUP_B), {
    from_location_id: LOC_B_STORE,
    to_location_id: LOC_MAIN_STORE,
    items: [{ product_id: P1, qty: 1, batch_id: null }],
  });
  assert.ok(!("error" in created), JSON.stringify(created));
  if ("error" in created) return;
  const dispatched = await dispatchTransfer(client, session(SUP_B), created.value.id as string);
  assert.ok(!("error" in dispatched), JSON.stringify(dispatched));
  assert.equal(db.batchQty(BATCH_B1), 9);
  // Receiving into Branch 1 is not Branch 2 staff work.
  const receiveRefused = await receiveTransfer(client, session(SUP_B), created.value.id as string);
  assert.ok(
    "error" in receiveRefused && receiveRefused.status === 403,
    JSON.stringify(receiveRefused),
  );
});

// ---------------------------------------------------------------------------
// GRNs per branch
// ---------------------------------------------------------------------------

function seedGrn(
  db: FakeDb,
  id: string,
  branchId: string | null,
  status: "draft" | "received" | "posted",
  totalCostPaisa: number,
): Row {
  const row: Row = {
    id,
    tenant_id: TENANT,
    branch_id: branchId,
    supplier_id: SUP1,
    supplier_name: "Wholesale Supplier",
    grn_no: `GRN-${db.grns.length + 1}`,
    status,
    total_cost_paisa: totalCostPaisa,
    created_by: HO_USER,
    received_by: status === "draft" ? null : HO_USER,
    received_at: status === "draft" ? null : db.stamp(),
    posted_by: status === "posted" ? HO_USER : null,
    posted_at: status === "posted" ? db.stamp() : null,
    created_at: db.stamp(),
    updated_at: db.stamp(),
  };
  db.grns.push(row);
  return row;
}

test("GRN list: branch staff see only their branch's GRNs (legacy NULL-branch GRN is Main's)", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  seedGrn(db, "grn-main", MAIN, "draft", 1000);
  seedGrn(db, "grn-b", BRANCH2, "draft", 2000);
  seedGrn(db, "grn-null", null, "draft", 3000);
  const all = await fetchGrnList(client);
  assert.equal(all.length, 3);
  const main = await fetchGrnList(client, { branchId: MAIN });
  assert.deepEqual(
    main.map((g) => g.id).sort(),
    ["grn-main", "grn-null"].sort(),
  );
  const b = await fetchGrnList(client, { branchId: BRANCH2 });
  assert.deepEqual(b.map((g) => g.id), ["grn-b"]);
});

test("GRN create: a branch-bound creator can only raise a GRN for their own branch", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const refused = await createGrn(client, session(SUP_B), {
    supplier_name: "Wholesale Supplier",
    supplier_id: SUP1,
    branch_id: MAIN,
    items: [{ product_id: P1, qty: 2, cost_paisa: 100, batch_no: "BN-7", expiry_date: "2027-09-01" }],
  });
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.match(refused.error, /own branch/);
  const allowed = await createGrn(client, session(HO_USER, "owner"), {
    supplier_name: "Wholesale Supplier",
    supplier_id: SUP1,
    branch_id: BRANCH2,
    items: [{ product_id: P1, qty: 2, cost_paisa: 100, batch_no: "BN-7", expiry_date: "2027-09-01" }],
  });
  assert.ok(!("error" in allowed), JSON.stringify(allowed));
  if ("error" in allowed) return;
  assert.equal(allowed.grn!.branch_id, BRANCH2);
});

test("GRN receive + post: branch-bound staff post only their own branch's GRN into their own location; receive alone adds no stock", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const grn = seedGrn(db, "grn-recv", MAIN, "draft", 400);
  db.grnItems.push({
    id: "grni-1",
    tenant_id: TENANT,
    grn_id: grn.id,
    product_id: P1,
    qty: 4,
    cost_paisa: 100,
    batch_no: "BN-5",
    expiry_date: "2027-09-01",
    created_at: db.stamp(),
    updated_at: db.stamp(),
  });
  // (180) Receive records the delivery only — no stock lands, and
  // it carries no branch/location rule any more (that moved to post).
  const recorded = await receiveGrn(client, session(SUP_B), grn.id as string);
  assert.ok(!("error" in recorded), JSON.stringify(recorded));
  if ("error" in recorded) return;
  assert.equal(recorded.grn!.status, "received");
  assert.equal(db.batches.filter((b) => b.product_id === P1 && b.batch_no === "BN-5").length, 0);
  // Another branch's supervisor cannot post it at all.
  const refused = await postGrn(client, session(SUP_B), grn.id as string, { locationId: LOC_MAIN_STORE });
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.match(refused.error, /another branch/);
  // Own-branch supervisor cannot post it into the other branch.
  const wrongLoc = await postGrn(client, session(SUP_A), grn.id as string, { locationId: LOC_B_STORE });
  assert.ok("error" in wrongLoc);
  // Own branch + own location: stock lands at the Main Store.
  const posted = await postGrn(client, session(SUP_A), grn.id as string, { locationId: LOC_MAIN_STORE });
  assert.ok(!("error" in posted), JSON.stringify(posted));
  if ("error" in posted) return;
  assert.equal(posted.grn!.status, "posted");
  const landed = db.batches.find(
    (b) => b.product_id === P1 && b.batch_no === "BN-5" && b.location_id === LOC_MAIN_STORE,
  );
  assert.ok(landed);
  assert.equal(num(landed!.qty_on_hand), 4);
  assert.equal(db.branchQty(BRANCH2, P1), 10);
});

// (DoE combined (e)) A retail post (no location) merges only
// with the main-store (NULL-location) pile — the same batch at
// another location is a different pile and must be left alone.
// Before this fix the merge lookup had no location predicate, so a
// receive merged into a godown/branch pile and the main-store pile
// never formed (combined drive S3 3.4–3.6).
test("GRN post (retail, Main Store location): same-batch pile at another location is untouched; post lands in the Main Store", async () => {
  const db = seedDeptStore();
  db.businessType = "retail"; // retail is branch-scoped since Dec 8, 2026: the post takes the receiving location
  const client = db.asClient();
  // BN-9 sits at the Main Godown (qty 7 @ Rs 95); no Main Store pile exists.
  const grn = seedGrn(db, "grn-retail-recv", MAIN, "draft", 400);
  db.grnItems.push({
    id: "grni-retail-1",
    tenant_id: TENANT,
    grn_id: grn.id,
    product_id: P1,
    qty: 5,
    cost_paisa: 20000,
    batch_no: "BN-9",
    expiry_date: "2027-03-01",
    created_at: db.stamp(),
    updated_at: db.stamp(),
  });
  // (180) Receive records only — the godown pile is untouched AND
  // no main-store pile forms yet.
  const recorded = await receiveGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok(!("error" in recorded), JSON.stringify(recorded));
  if ("error" in recorded) return;
  assert.equal(recorded.grn!.status, "received");
  assert.equal(
    db.batches.filter((b) => b.product_id === P1 && b.batch_no === "BN-9" && (b.location_id ?? null) === null).length,
    0,
  );
  const posted = await postGrn(client, session(HO_USER, "owner"), grn.id as string, { locationId: LOC_MAIN_STORE });
  assert.ok(!("error" in posted), JSON.stringify(posted));
  if ("error" in posted) return;
  assert.equal(posted.grn!.status, "posted");
  // The godown pile is untouched — qty 7, cost Rs 95.
  const godown = db.batches.find((b) => b.id === BATCH_G1);
  assert.equal(num(godown!.qty_on_hand), 7);
  assert.equal(num(godown!.cost_paisa), 95);
  // The post created a NEW main-store pile (at the Main Store location).
  const main = db.batches.find(
    (b) => b.product_id === P1 && b.batch_no === "BN-9" && b.location_id === LOC_MAIN_STORE,
  );
  assert.ok(main, "retail post must create a Main Store pile");
  assert.equal(num(main!.qty_on_hand), 5);
  assert.equal(num(main!.cost_paisa), 20000);
  // A second post of the same batch merges into the Main Store pile
  // (weighted average: 5 @ 20000 + 5 @ 10000 → 10 @ 15000), and
  // the godown pile is still untouched.
  const grn2 = seedGrn(db, "grn-retail-recv-2", MAIN, "draft", 400);
  db.grnItems.push({
    id: "grni-retail-2",
    tenant_id: TENANT,
    grn_id: grn2.id,
    product_id: P1,
    qty: 5,
    cost_paisa: 10000,
    batch_no: "BN-9",
    expiry_date: "2027-03-01",
    created_at: db.stamp(),
    updated_at: db.stamp(),
  });
  const recorded2 = await receiveGrn(client, session(HO_USER, "owner"), grn2.id as string);
  assert.ok(!("error" in recorded2), JSON.stringify(recorded2));
  const posted2 = await postGrn(client, session(HO_USER, "owner"), grn2.id as string, { locationId: LOC_MAIN_STORE });
  assert.ok(!("error" in posted2), JSON.stringify(posted2));
  assert.equal(num(main!.qty_on_hand), 10);
  assert.equal(num(main!.cost_paisa), 15000);
  assert.equal(num(godown!.qty_on_hand), 7);
  assert.equal(num(godown!.cost_paisa), 95);
});

// ---------------------------------------------------------------------------
// Supplier ledger per branch + consolidated
// ---------------------------------------------------------------------------

function seedLedger(db: FakeDb): void {
  seedGrn(db, "grn-led-main", MAIN, "posted", 10000);
  seedGrn(db, "grn-led-b", BRANCH2, "posted", 5000);
  db.supplierTx.push({
    id: "tx-open-1",
    tenant_id: TENANT,
    supplier_id: SUP1,
    kind: "opening",
    amount_paisa: 2000,
    note: null,
    created_by: HO_USER,
    created_at: db.stamp(),
  });
  const mkReturn = (id: string, total: number, lineBatchIds: (string | null)[]) => {
    const row: Row = {
      id,
      tenant_id: TENANT,
      supplier_id: SUP1,
      supplier_name: "Wholesale Supplier",
      return_no: `RTV-${db.returns.length + 1}`,
      status: "sent",
      total_claim_paisa: total,
      created_by: HO_USER,
      sent_by: HO_USER,
      sent_at: db.stamp(),
      created_at: db.stamp(),
      updated_at: db.stamp(),
    };
    db.returns.push(row);
    for (const batchId of lineBatchIds) {
      db.returnLines.push({
        id: db.nextId("rtvl"),
        tenant_id: TENANT,
        return_id: id,
        product_id: P1,
        batch_id: batchId,
        qty: 1,
        cost_paisa: 100,
        claim_paisa: 100,
        created_at: db.stamp(),
        updated_at: db.stamp(),
      });
    }
  };
  // Attributed to Main (named batch at the Main Store).
  mkReturn("rtv-led-main", 1000, [BATCH_A1]);
  // Unattributed: no line names a batch — consolidated-only.
  mkReturn("rtv-led-none", 700, [null]);
  // Mixed branches — consolidated-only.
  mkReturn("rtv-led-mixed", 300, [BATCH_A1, BATCH_B1]);
}

test("supplier ledger: consolidated is whole; per-branch is attributable activity only", async () => {
  const db = seedDeptStore();
  seedLedger(db);
  const client = db.asClient();
  const all = await fetchSupplierLedger(client, null);
  assert.equal(all.length, 1);
  // Consolidated: opening 2000 + purchases 15000 - returns 2000.
  assert.equal(all[0].summary.remainingBalancePaisa, 15000);
  assert.equal(all[0].summary.totalPaisa, 17000);
  assert.equal(all[0].summary.purchasePendingPaisa, 15000);
  assert.equal(all[0].summary.manualPendingPaisa, 2000);
  assert.equal(all[0].summary.manualPaidPaisa, 2000);

  // Main Branch: its GRN (10000) minus its attributed RTV (1000).
  // The opening and the unattributed / mixed returns stay
  // consolidated-only — they carry no branch, so they are excluded
  // rather than guessed at.
  const main = await fetchSupplierLedger(client, null, { branchId: MAIN });
  assert.equal(main[0].summary.remainingBalancePaisa, 9000);
  assert.equal(main[0].summary.totalPaisa, 10000);
  assert.equal(main[0].summary.purchasePendingPaisa, 10000);
  assert.equal(main[0].summary.manualPendingPaisa, 0);
  assert.equal(main[0].summary.manualPaidPaisa, 1000);

  // Branch 2: its GRN only.
  const b = await fetchSupplierLedger(client, null, { branchId: BRANCH2 });
  assert.equal(b[0].summary.remainingBalancePaisa, 5000);
  assert.equal(b[0].summary.totalPaisa, 5000);
  assert.equal(b[0].summary.manualPaidPaisa, 0);
});

test("supplier detail per branch lists only that branch's entries", async () => {
  const db = seedDeptStore();
  seedLedger(db);
  const client = db.asClient();
  const detail = await fetchSupplierDetail(client, SUP1, null, { branchId: MAIN });
  assert.ok(detail);
  assert.equal(detail!.summary.remainingBalancePaisa, 9000);
  assert.deepEqual(
    detail!.entries.map((e) => e.kind).sort(),
    ["purchase", "return"].sort(),
  );
  const all = await fetchSupplierDetail(client, SUP1, null);
  assert.ok(all);
  assert.equal(all!.entries.length, 6);
});

// ---------------------------------------------------------------------------
// Purchase returns per branch
// ---------------------------------------------------------------------------

async function createRtv(
  db: FakeDb,
  userId: string,
  items: { product_id: string; batch_id: string | null; qty: number; cost_paisa: number | null }[],
) {
  return createPurchaseReturn(db.asClient(), session(userId), {
    supplier_name: "Wholesale Supplier",
    supplier_id: SUP1,
    reason: "test return",
    grn_id: null,
    items: items.map((i) => ({ ...i, grn_item_id: null })),
  });
}

test("RTV send: an unnamed line deducts FEFO from the sender's branch only", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createRtv(db, SUP_B, [
    { product_id: P1, batch_id: null, qty: 4, cost_paisa: 100 },
  ]);
  assert.ok(!("error" in created), JSON.stringify(created));
  if ("error" in created) return;
  const sent = await sendPurchaseReturn(client, session(SUP_B), created.purchaseReturn!.id as string);
  assert.ok(!("error" in sent), JSON.stringify(sent));
  if ("error" in sent) return;
  assert.equal(sent.purchaseReturn!.status, "sent");
  assert.equal(db.batchQty(BATCH_B1), 6);
  assert.equal(db.batchQty(BATCH_A1), 10);
  assert.equal(db.batchQty(BATCH_A2), 5);
});

test("RTV send: head office with no branch and no named batches must name the branch", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  const created = await createRtv(db, HO_USER, [
    { product_id: P1, batch_id: null, qty: 4, cost_paisa: 100 },
  ]);
  assert.ok(!("error" in created));
  if ("error" in created) return;
  const refused = await sendPurchaseReturn(client, session(HO_USER, "owner"), created.purchaseReturn!.id as string);
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.match(refused.error, /Choose the branch/);
  // With the branch named, the deduction lands there (Main FEFO:
  // earliest-expiry BN-2 first).
  const sent = await sendPurchaseReturn(client, session(HO_USER, "owner"), created.purchaseReturn!.id as string, { branchId: MAIN });
  assert.ok(!("error" in sent), JSON.stringify(sent));
  assert.equal(db.batchQty(BATCH_A2), 1);
  assert.equal(db.batchQty(BATCH_A1), 10);
  assert.equal(db.batchQty(BATCH_B1), 10);
});

test("RTV send: a branch-bound sender cannot send another branch's return; mixed lines are refused", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  // Named batch at the Main Store, created by head office.
  const mainRtv = await createRtv(db, HO_USER, [
    { product_id: P1, batch_id: BATCH_A1, qty: 2, cost_paisa: 100 },
  ]);
  assert.ok(!("error" in mainRtv));
  if ("error" in mainRtv) return;
  const refused = await sendPurchaseReturn(client, session(SUP_B), mainRtv.purchaseReturn!.id as string);
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.match(refused.error, /another branch/);
  assert.equal(db.batchQty(BATCH_A1), 10);

  // Lines spanning two branches cannot be sent until split.
  const mixed = await createRtv(db, HO_USER, [
    { product_id: P1, batch_id: BATCH_A1, qty: 1, cost_paisa: 100 },
    { product_id: P1, batch_id: BATCH_B1, qty: 1, cost_paisa: 100 },
  ]);
  assert.ok(!("error" in mixed));
  if ("error" in mixed) return;
  const mixedRefused = await sendPurchaseReturn(client, session(HO_USER, "owner"), mixed.purchaseReturn!.id as string);
  assert.ok("error" in mixedRefused);
  if (!("error" in mixedRefused)) return;
  assert.match(mixedRefused.error, /more than one branch/);
});

test("RTV create: a branch-bound creator cannot name another branch's batch", async () => {
  const db = seedDeptStore();
  const refused = await createRtv(db, SUP_B, [
    { product_id: P1, batch_id: BATCH_A1, qty: 1, cost_paisa: 100 },
  ]);
  assert.ok("error" in refused);
  if (!("error" in refused)) return;
  assert.match(refused.error, /not at your branch/);
});

test("RTV send (retail, branch-bound sender): FEFO deducts from the sender's branch only", async () => {
  const db = seedDeptStore();
  db.businessType = "retail";
  const client = db.asClient();
  // Retail is branch-scoped since Dec 8, 2026: an unnamed line
  // draws FEFO from the sender's branch (Main), never pooled
  // across branches — the old pooled-retail send is gone.
  const created = await createRtv(db, SUP_A, [
    { product_id: P1, batch_id: null, qty: 4, cost_paisa: 100 },
  ]);
  assert.ok(!("error" in created));
  if ("error" in created) return;
  const sent = await sendPurchaseReturn(client, session(SUP_A), created.purchaseReturn!.id as string);
  assert.ok(!("error" in sent), JSON.stringify(sent));
  // Branch FEFO: earliest expiry in Main (BN-2 at the Main Store).
  assert.equal(db.batchQty(BATCH_A2), 1);
  assert.equal(db.batchQty(BATCH_B1), 10);
});

function seedRtvRow(
  db: FakeDb,
  id: string,
  returnNo: string,
  createdBy: string,
  lineBatchIds: (string | null)[],
): void {
  db.returns.push({
    id,
    tenant_id: TENANT,
    supplier_id: SUP1,
    supplier_name: "Wholesale Supplier",
    return_no: returnNo,
    status: "draft",
    total_claim_paisa: 100,
    created_by: createdBy,
    sent_by: null,
    sent_at: null,
    created_at: db.stamp(),
    updated_at: db.stamp(),
  });
  for (const batchId of lineBatchIds) {
    db.returnLines.push({
      id: db.nextId("rtvl"),
      tenant_id: TENANT,
      return_id: id,
      product_id: P1,
      batch_id: batchId,
      qty: 1,
      cost_paisa: 100,
      claim_paisa: 100,
      created_at: db.stamp(),
      updated_at: db.stamp(),
    });
  }
}

test("RTV list visibility + derived branch on the detail", async () => {
  const db = seedDeptStore();
  const client = db.asClient();
  seedRtvRow(db, "rtv-a", "RTV-1", SUP_A, [BATCH_A1]);
  seedRtvRow(db, "rtv-b", "RTV-2", SUP_B, [BATCH_B1]);
  seedRtvRow(db, "rtv-none", "RTV-3", SUP_B, [null]);
  seedRtvRow(db, "rtv-mixed", "RTV-4", HO_USER, [BATCH_A1, BATCH_B1]);
  const all = await fetchReturns(client);
  assert.equal(all.length, 4);
  const main = await fetchReturns(client, { branchId: MAIN });
  assert.deepEqual(main.map((r) => r.id), ["rtv-a"]);
  const b = await fetchReturns(client, { branchId: BRANCH2 });
  assert.deepEqual(b.map((r) => r.id).sort(), ["rtv-b", "rtv-none"].sort());
  // Detail carries the derived branch: named batches agree, the
  // creator's branch when nothing is named, null when mixed.
  assert.equal((await fetchReturnDetail(client, "rtv-a"))?.branch_id, MAIN);
  assert.equal((await fetchReturnDetail(client, "rtv-none"))?.branch_id, BRANCH2);
  assert.equal((await fetchReturnDetail(client, "rtv-mixed"))?.branch_id, null);
});
