// Owner Dec 23, 2026 — Product Definition popup: "fields ki width
// type ke hisb sy honi chahye" (the same rule as the Purchase
// grid). Counts stay narrow, money/percent short, codes medium,
// dates date-width; names, barcodes, selects and notes stay full.
// Presentation only — no field, payload or formula changes.
// Run: node --test lib/retail-product-field-widths.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const catalog = read("../app/retail/products/ProductsCatalog.tsx");

test("Row carries the type-width scale and applies it to the control wrapper", () => {
  assert.ok(catalog.includes('medium: "max-w-[230px]"'), "medium width token");
  assert.ok(catalog.includes('short: "max-w-[160px]"'), "short width token");
  assert.ok(catalog.includes('tiny: "max-w-[110px]"'), "tiny width token");
  assert.ok(catalog.includes('date: "max-w-[190px]"'), "date width token");
  assert.ok(catalog.includes("ROW_WIDTH_CLS[width]"), "Row applies the width token");
});

test("counts, money, codes and dates carry their type width; long fields stay full", () => {
  for (const label of ["Minimum stock", "Shelf life (days)", "Optimal stock", "Maximum stock"]) {
    assert.ok(catalog.includes(`<Row label="${label}" width="tiny">`), `${label} is tiny`);
  }
  for (const label of ["Base unit", "Cost price (Rs)", "Retail Price (Unit)", "Sales Tax (Purchase) %", "Percentage", "Value"]) {
    assert.ok(catalog.includes(`<Row label="${label}" width="short">`), `${label} is short`);
  }
  for (const label of ["Product Code", "Brand", "Tax Code", "Default Discount", "Product Type"]) {
    assert.ok(catalog.includes(`<Row label="${label}" width="medium">`), `${label} is medium`);
  }
  assert.ok(catalog.includes('<Row label="Price Date" width="date">'), "Price Date is date width");
  assert.ok(catalog.includes('<Row label="Product name">'), "Product name stays full width");
  assert.ok(catalog.includes('<Row label="Barcode">'), "Barcode stays full width");
  assert.ok(catalog.includes('<Row label="Supplier">'), "Supplier select stays full width");
});

test("row editors size their columns by type too", () => {
  assert.ok(
    catalog.includes("md:grid-cols-[minmax(0,1fr)_7rem_10rem_10rem_auto]"),
    "tier rows: scope wide, min qty narrow, prices money-width",
  );
  assert.ok(
    catalog.includes("md:grid-cols-[9rem_minmax(0,1fr)_auto]"),
    "child rows: unit name short, barcode wide",
  );
  assert.ok(
    catalog.includes("md:grid-cols-[8rem_10rem_auto]"),
    "child rows: contains-count narrow, level price money-width",
  );
  assert.ok(
    catalog.includes("md:grid-cols-[1fr_0.5fr_auto]"),
    "BOM rows keep component wide / qty narrow",
  );
});
