// Tests for lib/retail-cash-movements.ts (165, Phase 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCashRetainedPaisa,
  computeExpectedDrawerPaisa,
  movementWithinDrawerPaisa,
  parseCashMovementBody,
} from "./retail-cash-movements.ts";

test("expected drawer = float + cash sales − safe drops", () => {
  assert.equal(computeExpectedDrawerPaisa(50000, 125000, 30000), 145000);
  assert.equal(computeExpectedDrawerPaisa(0, 0, 0), 0);
  assert.equal(computeExpectedDrawerPaisa(50000, 0, 60000), -10000);
});

test("cash retained = counted − bank deposit", () => {
  assert.equal(computeCashRetainedPaisa(145000, 140000), 5000);
  assert.equal(computeCashRetainedPaisa(145000, 0), 145000);
});

test("movement cap: at most what the drawer holds, never zero or negative", () => {
  assert.equal(movementWithinDrawerPaisa(145000, 145000), true);
  assert.equal(movementWithinDrawerPaisa(145001, 145000), false);
  assert.equal(movementWithinDrawerPaisa(0, 145000), false);
  assert.equal(movementWithinDrawerPaisa(-100, 145000), false);
  assert.equal(movementWithinDrawerPaisa(100, 0), false);
});

test("parse accepts both kinds, rejects bad kind/date/amount", () => {
  const drop = parseCashMovementBody({ kind: "safe_drop", businessDate: "2026-11-10", amountPaisa: 30000 });
  assert.ok("input" in drop);
  if ("input" in drop) {
    assert.equal(drop.input.kind, "safe_drop");
    assert.equal(drop.input.counter_no, 1);
    assert.equal(drop.input.amount_paisa, 30000);
  }
  const deposit = parseCashMovementBody({
    kind: "bank_deposit",
    businessDate: "2026-11-10",
    counterNo: 2,
    amountPaisa: 100000,
    note: "HBL",
  });
  assert.ok("input" in deposit);
  if ("input" in deposit) assert.equal(deposit.input.note, "HBL");
  assert.ok("error" in parseCashMovementBody({ kind: "transfer", businessDate: "2026-11-10", amountPaisa: 1 }));
  assert.ok("error" in parseCashMovementBody({ kind: "safe_drop", businessDate: "2026-11-10", amountPaisa: 0 }));
  assert.ok("error" in parseCashMovementBody({ kind: "safe_drop", businessDate: "10-11-2026", amountPaisa: 1 }));
  assert.ok("error" in parseCashMovementBody({ kind: "safe_drop", businessDate: "2026-11-10", amountPaisa: 1.5 }));
});

test("branchId 'all' is a view selection, not a branch (owner Dec 23): parses as no branch, real id kept, junk refused", () => {
  const hoId = "44444444-4444-4444-8444-444444444444";
  const all = parseCashMovementBody({
    kind: "owner_cash_out",
    businessDate: "2026-12-23",
    amountPaisa: 5000000,
    branchId: "all",
    hOfficeAccountId: hoId,
    partyName: "waqas",
  });
  assert.ok("input" in all);
  if ("input" in all) assert.equal(all.input.branch_id, null);
  const branchId = "22222222-2222-4222-8222-222222222222";
  const real = parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-23",
    amountPaisa: 5000000,
    branchId,
    hOfficeAccountId: hoId,
  });
  assert.ok("input" in real);
  if ("input" in real) assert.equal(real.input.branch_id, branchId);
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-23",
    amountPaisa: 100,
    branchId: "branch-1",
  }));
});

test("bank capture (175): a deposit may name a bank; a safe drop may not", () => {
  const bankId = "33333333-3333-4333-8333-333333333333";
  const deposit = parseCashMovementBody({
    kind: "bank_deposit",
    businessDate: "2026-11-10",
    amountPaisa: 100000,
    bankId,
  });
  assert.ok("input" in deposit);
  if ("input" in deposit) assert.equal(deposit.input.bank_id, bankId);
  const drop = parseCashMovementBody({
    kind: "safe_drop",
    businessDate: "2026-11-10",
    amountPaisa: 1000,
    bankId,
  });
  assert.ok("error" in drop);
  if ("error" in drop) assert.match(drop.error, /no bank/);
  const badId = parseCashMovementBody({
    kind: "bank_deposit",
    businessDate: "2026-11-10",
    amountPaisa: 1000,
    bankId: "not-a-uuid",
  });
  assert.ok("error" in badId);
});

test("receiving type (225): head select or new head, receiving only", () => {
  const headId = "44444444-4444-4444-8444-444444444444";
  const picked = parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-10",
    amountPaisa: 50000,
    accountHeadId: headId,
  });
  assert.ok("input" in picked);
  if ("input" in picked) {
    assert.equal(picked.input.account_head_id, headId);
    assert.equal(picked.input.new_head_name, null);
  }
  const made = parseCashMovementBody({
    kind: "receiving",
    businessDate: "2026-12-10",
    amountPaisa: 50000,
    newHeadName: "  Scrap Sale  ",
  });
  assert.ok("input" in made);
  if ("input" in made) assert.equal(made.input.new_head_name, "Scrap Sale");
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10", amountPaisa: 1,
    accountHeadId: headId, newHeadName: "Scrap Sale",
  }));
  assert.ok("error" in parseCashMovementBody({
    kind: "safe_drop", businessDate: "2026-12-10", amountPaisa: 1,
    accountHeadId: headId,
  }));
  assert.ok("error" in parseCashMovementBody({
    kind: "receiving", businessDate: "2026-12-10", amountPaisa: 1,
    accountHeadId: "not-a-uuid",
  }));
});
