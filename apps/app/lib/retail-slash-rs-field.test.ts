// Slash lands on the Receipt Disc RS field (Dec 6, owner
// correction ~04:46: "/ slash sy discount field m cursor jta h
// ... ye percentage wali field m ni rs wali field m jay phr
// cash paid m"). The "/" cycle used to land on the % box when
// "% Age Allowed" was on; it must land on the Rs box, then
// toggle Rs <-> Cash Paid. The % box stays usable by click/Tab.
// Cards has ONE Discount input with a Rs/% toggle — slash puts
// it in rupees mode first (a typed % converts to its rupee
// amount, so the figure never changes).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");

test("classic slash: lands on the Rs box, toggles Rs <-> Cash Paid", () => {
  const slash = classic.slice(
    classic.indexOf("if (slashSignal === prevSlashSignalRef.current) return;"),
    classic.indexOf("if (slashSignal === prevSlashSignalRef.current) return;") + 1100,
  );
  assert.ok(
    slash.includes(
      "active === discPercentRef.current || active === discRupeesRef.current\n        ? cashPaidRef.current\n        : discRupeesRef.current",
    ),
    "from either disc box slash goes to Cash Paid; from anywhere else it lands on the Rs box",
  );
  assert.ok(
    !slash.includes("? discPercentRef.current"),
    "the % box must no longer be a slash landing target",
  );
});

test("cards slash: landing puts the Discount input in rupees mode", () => {
  const slash = counterApp.slice(
    counterApp.indexOf("if (!slashSignal || isClassic) return;"),
    counterApp.indexOf("if (!slashSignal || isClassic) return;") + 1400,
  );
  assert.ok(
    slash.includes('if (discountMode === "percent")'),
    "slash landing checks the discount mode before focusing",
  );
  assert.ok(
    slash.includes("paisaToRupeesInput(discountPaisa)"),
    "a typed % discount converts to its rupee amount (figure preserved)",
  );
  assert.ok(
    slash.includes('setDiscountMode("rupees")'),
    "slash landing switches the Cards Discount input to rupees mode",
  );
  assert.ok(
    slash.includes("cardsDiscountRef.current?.focus()"),
    "slash still focuses the Cards Discount input",
  );
});
