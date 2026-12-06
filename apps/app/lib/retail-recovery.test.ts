// Tests for lib/retail-recovery.ts (064, Wave 2 e5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupRecoveryBySalesman, oldestAgeingBucket, type RecoveryCustomer } from "./retail-recovery.ts";

const aging = (a: number, b: number, c: number) => ({ days0to30: a, days31to60: b, over60: c });
function cust(partial: Partial<RecoveryCustomer>): RecoveryCustomer {
  return {
    id: "c1",
    name: "Customer",
    outstanding_paisa: 1000,
    aging: aging(1000, 0, 0),
    last_payment_at: null,
    retail_salesman_id: null,
    salesman_name: null,
    ...partial,
  };
}

test("oldestAgeingBucket picks the oldest non-zero bucket", () => {
  assert.equal(oldestAgeingBucket(aging(5, 5, 5)), "over60");
  assert.equal(oldestAgeingBucket(aging(5, 5, 0)), "days31to60");
  assert.equal(oldestAgeingBucket(aging(5, 0, 0)), "current");
  assert.equal(oldestAgeingBucket(aging(0, 0, 0)), null);
});

test("grouping: only owing customers, unassigned last, totals summed", () => {
  const S1 = "11111111-1111-4111-8111-111111111111";
  const groups = groupRecoveryBySalesman([
    cust({ id: "a", outstanding_paisa: 5000, retail_salesman_id: S1, salesman_name: "Ahmed" }),
    cust({ id: "b", outstanding_paisa: 3000, retail_salesman_id: S1, salesman_name: "Ahmed" }),
    cust({ id: "c", outstanding_paisa: 9000 }),
    cust({ id: "d", outstanding_paisa: 0, retail_salesman_id: S1, salesman_name: "Ahmed" }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].salesman_id, S1);
  assert.equal(groups[0].total_outstanding_paisa, 8000);
  assert.equal(groups[0].customers.length, 2);
  assert.equal(groups[1].salesman_id, null);
  assert.equal(groups[1].salesman_name, "Unassigned");
});
