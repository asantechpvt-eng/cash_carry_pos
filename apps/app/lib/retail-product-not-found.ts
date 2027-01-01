// Product-not-found popup decision (owner Jan 1 2027: "Bill
// bnaty wkt agr m koi asa product add krta hu jo product e mn
// add ni kia to uska popup ana chahye").
//
// When the cashier submits a code at the till — a scanned
// barcode or a typed Item ID / SKU — and that code exists
// NOWHERE in Products (not in the counter's cache, not on the
// server), the add used to fail silently: the search text just
// stayed in the box and nothing on screen said why. Now a popup
// says plainly that the product is not in the system.
//
// Only an exact CODE lookup earns the popup: digits only, at
// least 4 of them (barcodes are 8–13 digits; Item IDs / SKUs in
// this catalog run 4+). A name typed in the search box is a
// search, not an add attempt — the dropdown already answers it
// ("No products match this search"), so names never popup.
// No quick-add: the popup only informs (owner has not approved
// a quick-add path).

export function isExactCodeLookup(text: string): boolean {
  return /^\d{4,}$/.test(text.trim());
}

export function productNotFoundMessage(code: string): string {
  return `No product with code "${code.trim()}" exists in Products. The item was not added to the bill.`;
}
