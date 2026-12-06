// Unit tests for the bakery P1 delivery pure rules
// (lib/bakery-deliveries.ts, 164). Run:
// npm test lib/bakery-deliveries.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canDeliveryAction,
  cashToCollectPaisa,
  deliveryActionRefusal,
  parseDeliveryAssignBody,
  parseDeliveryDeliveredBody,
  parseDeliveryFailedBody,
  parseRiderBody,
  parseRiderPatch,
} from "./bakery-deliveries.ts";

const RIDER = "11111111-1111-4111-8111-111111111111";

test("delivery state machine: scheduled assigns and goes out, out delivers or fails, delivered is terminal", () => {
  // There is no "assigned" status: assigning a rider happens while
  // the delivery is still scheduled, and it goes out from scheduled.
  assert.equal(canDeliveryAction("scheduled", "assign"), true);
  assert.equal(canDeliveryAction("scheduled", "out"), true);
  assert.equal(canDeliveryAction("scheduled", "delivered"), false);
  assert.equal(canDeliveryAction("out_for_delivery", "delivered"), true);
  assert.equal(canDeliveryAction("out_for_delivery", "failed"), true);
  assert.equal(canDeliveryAction("out_for_delivery", "assign"), false);
  assert.equal(canDeliveryAction("delivered", "delivered"), false);
  assert.equal(canDeliveryAction("delivered", "failed"), false);
  assert.equal(canDeliveryAction("failed", "out"), false);
  assert.match(
    deliveryActionRefusal("ADV-1", "delivered", "out"),
    /already delivered/,
  );
});

test("cash to collect is the balance due — total minus advance, floored at zero", () => {
  // Rs 2,500 total, Rs 500 advance → Rs 2,000 to collect.
  assert.equal(cashToCollectPaisa(250000, 50000), 200000);
  // Advance covers the whole order → nothing to collect.
  assert.equal(cashToCollectPaisa(100000, 150000), 0);
  // No advance yet → the full total.
  assert.equal(cashToCollectPaisa(100000, 0), 100000);
});

test("rider create: a name is required, the phone is optional and trimmed", () => {
  const ok = parseRiderBody({ name: "  Ahmed  ", phone: " 0300 1234567 " });
  assert.equal("rider" in ok, true);
  if ("rider" in ok) {
    assert.equal(ok.rider.name, "Ahmed");
    assert.equal(ok.rider.phone, "0300 1234567");
  }
  assert.match(
    (parseRiderBody({ name: "   " }) as { error: string }).error,
    /name/,
  );
  const patch = parseRiderPatch({ isActive: false });
  assert.equal("patch" in patch, true);
  assert.match(
    (parseRiderPatch({}) as { error: string }).error,
    /at least one/,
  );
  assert.match(
    (parseRiderPatch({ isActive: "yes" }) as { error: string }).error,
    /isActive/,
  );
});

test("assign needs a valid rider id; delivered needs a balance method; failed needs a reason", () => {
  assert.equal("assign" in parseDeliveryAssignBody({ riderId: RIDER }), true);
  assert.match(
    (parseDeliveryAssignBody({ riderId: "nope" }) as { error: string }).error,
    /rider/,
  );
  const delivered = parseDeliveryDeliveredBody({
    balanceMethod: "cash",
    cashCollectedPaisa: 200000,
    notes: "Paid at the door",
  });
  assert.equal("delivered" in delivered, true);
  assert.match(
    (parseDeliveryDeliveredBody({ balanceMethod: "bank" }) as { error: string }).error,
    /balanceMethod/,
  );
  assert.match(
    (parseDeliveryDeliveredBody({ balanceMethod: "cash", cashCollectedPaisa: -1 }) as { error: string }).error,
    /cashCollectedPaisa/,
  );
  assert.equal(
    "failed" in parseDeliveryFailedBody({ notes: "Customer not home" }),
    true,
  );
  assert.match(
    (parseDeliveryFailedBody({ notes: "   " }) as { error: string }).error,
    /reason/,
  );
});
