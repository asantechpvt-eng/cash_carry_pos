// Branch lock matrix (owner order Dec 8, 2026 ~14:46 PKT):
// branch switching is the OWNER's right only. Supervisor, cashier
// and every other staff role are bound to their own branch; a
// non-owner with no branch on their row defaults to Branch 1.
// Run: node --test lib/retail-branch-lock.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  branchLockRefused,
  canSwitchBranch,
  crossBranchSaleRefused,
  lockedBranchId,
} from "./branch-stock.ts";
import {
  resolveCounterSession,
  resolveReportScope,
} from "./retail-counter-session.ts";
import {
  isBranchSwitchAllowed,
  resolveRetailBranchSelection,
} from "./retail-branch-selection.ts";

const B1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALI = "11111111-1111-4111-8111-111111111111";
const BRANCHES = [
  { id: B1, name: "Branch 1" },
  { id: B2, name: "Branch 2" },
];

test("only the owner may switch branches", () => {
  assert.equal(canSwitchBranch("owner"), true);
  assert.equal(isBranchSwitchAllowed("owner"), true);
  for (const role of ["supervisor", "cashier", "accountant", null, undefined, ""]) {
    assert.equal(canSwitchBranch(role), false, String(role));
    assert.equal(isBranchSwitchAllowed(role), false, String(role));
  }
});

test("branch lock refusal matrix: explicit other/all refused, absent = own", () => {
  const owner = { isOwner: true, boundBranchId: null };
  for (const req of [B1, B2, "all", null, undefined, ""]) {
    assert.equal(branchLockRefused(owner, req), null, String(req));
  }
  assert.equal(lockedBranchId(owner, "all"), null);
  assert.equal(lockedBranchId(owner, null), null);
  assert.equal(lockedBranchId(owner, B2), B2);

  const staff = { isOwner: false, boundBranchId: B2 };
  assert.equal(branchLockRefused(staff, B2), null);
  assert.equal(branchLockRefused(staff, null), null);
  assert.equal(branchLockRefused(staff, undefined), null);
  assert.match(branchLockRefused(staff, B1) ?? "", /Only the owner/);
  assert.match(branchLockRefused(staff, "all") ?? "", /Only the owner/);
  assert.equal(lockedBranchId(staff, null), B2);
  assert.equal(lockedBranchId(staff, B2), B2);
});

test("report scope matrix: supervisor bound, cashier bound+own sales, NULL -> Branch 1", () => {
  for (const role of ["supervisor", "cashier"]) {
    const own = resolveReportScope({
      role, businessType: "retail", userBranchId: B2, userId: ALI, mainBranchId: B1,
    });
    assert.ok("scope" in own, role);
    assert.equal(own.scope.branchId, B2);
    assert.equal(own.scope.branchLocked, true);
    assert.equal(own.scope.cashierUserId, role === "cashier" ? ALI : null);

    const other = resolveReportScope({
      role, businessType: "retail", userBranchId: B2, userId: ALI,
      mainBranchId: B1, requestedBranchId: B1,
    });
    assert.ok("error" in other, role);

    const all = resolveReportScope({
      role, businessType: "retail", userBranchId: B2, userId: ALI,
      mainBranchId: B1, requestedAll: true,
    });
    assert.ok("error" in all, role);

    const noBranch = resolveReportScope({
      role, businessType: "retail", userBranchId: null, userId: ALI, mainBranchId: B1,
    });
    assert.ok("scope" in noBranch, role);
    assert.equal(noBranch.scope.branchId, B1);
  }
  const ownerAll = resolveReportScope({
    role: "owner", businessType: "retail", userBranchId: null, userId: ALI,
    mainBranchId: B1, requestedAll: true,
  });
  assert.ok("scope" in ownerAll);
  assert.equal(ownerAll.scope.branchId, null);
  assert.equal(ownerAll.scope.branchLocked, false);
});

test("counter session + sale refusal: staff bound, NULL -> Branch 1, owner free", () => {
  for (const role of ["supervisor", "cashier"]) {
    const ok = resolveCounterSession({
      businessType: "retail", userBranchId: B2, userId: ALI, role, mainBranchId: B1,
    });
    assert.ok("session" in ok, role);
    assert.equal(ok.session.branchId, B2);
    const cross = resolveCounterSession({
      businessType: "retail", userBranchId: B2, userId: ALI, role,
      mainBranchId: B1, requestedBranchId: B1,
    });
    assert.ok("error" in cross, role);
    const noBranch = resolveCounterSession({
      businessType: "retail", userBranchId: null, userId: ALI, role, mainBranchId: B1,
    });
    assert.ok("session" in noBranch, role);
    assert.equal(noBranch.session.branchId, B1);
    assert.match(
      crossBranchSaleRefused({
        businessType: "retail", requestedBranchId: B2,
        cashierBranchId: null, role, mainBranchId: B1,
      }) ?? "",
      /own branch/,
    );
  }
  assert.equal(
    crossBranchSaleRefused({
      businessType: "retail", requestedBranchId: B2,
      cashierBranchId: B1, role: "owner", mainBranchId: B1,
    }),
    null,
  );
});

test("header selection: staff always own branch, stored all/other ignored", () => {
  for (const role of ["supervisor", "cashier"]) {
    for (const stored of ["all", B1, null]) {
      assert.equal(
        resolveRetailBranchSelection({ branches: BRANCHES, userBranchId: B2, role, stored }),
        B2,
      );
    }
    // No branch on the row = Branch 1, bound there.
    assert.equal(
      resolveRetailBranchSelection({ branches: BRANCHES, userBranchId: null, role, stored: "all" }),
      B1,
    );
  }
  assert.equal(
    resolveRetailBranchSelection({ branches: BRANCHES, userBranchId: null, role: "owner", stored: "all" }),
    "all",
  );
  assert.equal(
    resolveRetailBranchSelection({ branches: BRANCHES, userBranchId: null, role: "owner", stored: B2 }),
    B2,
  );
});

test("stale branch after live import falls back to Branch 1 (Dec 16)", () => {
  const branches = [
    { id: B2, name: "Branch 2" },
    { id: B1, name: "Branch 1" },
  ];
  const stale = "99999999-9999-4999-8999-999999999999";
  // Owner with stale stored seed-branch id -> Branch 1, not empty.
  assert.equal(
    resolveRetailBranchSelection({ branches, userBranchId: null, role: "owner", stored: stale }),
    B1,
  );
  // Staff whose user row points at the archived seed branch -> Branch 1.
  assert.equal(
    resolveRetailBranchSelection({ branches, userBranchId: stale, role: "counter", stored: stale }),
    B1,
  );
  // Real Branch 2 selection still honoured for the owner.
  assert.equal(
    resolveRetailBranchSelection({ branches, userBranchId: null, role: "owner", stored: B2 }),
    B2,
  );
});

test("lockedBranchId: stale/inactive requested branch -> Branch 1 (Dec 16)", () => {
  const lock = {
    isOwner: true,
    boundBranchId: null,
    mainBranchId: B1,
    branches: [
      { id: B1, name: "Branch 1", is_active: true },
      { id: B2, name: "Branch 2", is_active: true },
      { id: "99999999-9999-4999-8999-999999999999", name: "Offline Demo Branch", is_active: false },
    ],
  };
  assert.equal(lockedBranchId(lock, "99999999-9999-4999-8999-999999999999"), B1);
  assert.equal(lockedBranchId(lock, "88888888-8888-4888-8888-888888888888"), B1);
  assert.equal(lockedBranchId(lock, B2), B2);
  assert.equal(lockedBranchId(lock, "all"), null);
});
