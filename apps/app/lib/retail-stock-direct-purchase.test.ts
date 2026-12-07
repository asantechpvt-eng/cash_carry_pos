// Stock direct purchase (owner Dec 7, 2026 ~19:57): "yrr idr sy
// ham direct purchase b add kr skyn jasy ham ny kkr k liye
// inventory mn bnaya tha k adjust kr skyn direct purchase yaha
// sy e add kr skyn popup open hota tha etc ....or edit kr skyn
// etc fully customized ho" — the Stock screen gets an Add
// Purchase popup (KKR QuickPurchase pattern) and a per-batch
// Edit popup. These are wiring pins: the endpoint must run the
// ONE existing GRN writer (create -> receive -> post) inside one
// transaction with a throw-on-error rollback, the batch edit
// must never touch quantity on hand (that is the adjustment
// ledger's job), and both popups must close on Esc with the
// shared close chip.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const route = read("../app/api/retail/stock/direct-purchase/route.ts");
const batchesRoute = read("../app/api/retail/stock/batches/route.ts");
const popup = read("../app/retail/stock/DirectPurchasePopup.tsx");
const editPopup = read("../app/retail/stock/BatchEditPopup.tsx");
const stockApp = read("../app/retail/stock/StockApp.tsx");

// The endpoint is only a front end to the ONE GRN writer: create,
// receive and post in one withTenant transaction, and any step
// failing throws so the whole purchase rolls back — a failed
// direct purchase never leaves a draft behind.
test("direct purchase: one transaction, create -> receive -> post, throw rolls back", () => {
  assert.ok(route.includes("createGrn(client, session, parsed)"), "must create the GRN first");
  assert.ok(route.includes("receiveGrn(client, session, created.grn.id)"), "must receive it next");
  assert.ok(
    route.includes("postGrn(client, session, created.grn.id, { locationId })"),
    "must post it last, into the receiving location",
  );
  assert.ok(
    route.includes("throw new DirectPurchaseError(created.error)") &&
      route.includes("throw new DirectPurchaseError(received.error)") &&
      route.includes("throw new DirectPurchaseError(posted.error)"),
    "every step failure must throw so withTenant rolls the transaction back",
  );
  assert.ok(route.includes("parseGrnBody(body)"), "the GRN body parser is the one gate");
  assert.ok(route.includes('requireRetailModule(session, "purchases")'), "purchases module gate");
  assert.ok(route.includes('"owner", "supervisor"'), "owner + supervisor only");
});

// The batch edit never rewrites quantity on hand: cost / expiry /
// bin are metadata edits; a quantity change goes through the
// adjustment ledger with a reason.
test("batch edit: metadata only, quantity goes through adjustments", () => {
  assert.ok(batchesRoute.includes("updateBatchDetails"), "cost/expiry/bin route to updateBatchDetails");
  assert.ok(
    batchesRoute.includes("updateBatchBinCode"),
    "the bin-only path stays intact for BinEditor",
  );
  assert.ok(
    editPopup.includes('"/api/retail/stock/adjustments"'),
    "a quantity change posts to the adjustment ledger",
  );
  assert.ok(
    editPopup.includes("reasonCode,") && editPopup.includes('useState<string>("correction")'),
    "a quantity change posts to the adjustment ledger with a reason (correction by default)",
  );
  assert.ok(
    editPopup.includes("retail.stock.batch_edit") === false,
    "the client never names the audit event (the server owns it)",
  );
});

// Both popups close on Esc through the shared stack and carry the
// shared 40px close chip. (Owner Dec 7 price confirmation: Batch
// Edit's Esc first dismisses the cost-change confirmation and only
// then closes the popup — the close behaviour itself is unchanged.)
test("direct purchase popups: Esc closes, shared close chip", () => {
  assert.ok(popup.includes("useEscapeClose(true, onClose)"), "Add Purchase closes on Esc");
  assert.ok(
    editPopup.includes("useEscapeClose(true,") &&
      editPopup.includes("if (confirmCost) setConfirmCost(null)") &&
      editPopup.includes("else onClose()"),
    "Batch Edit closes on Esc (confirm first, then close)",
  );
  assert.ok(popup.includes("<DialogCloseButton"), "Add Purchase carries the shared close chip");
  assert.ok(editPopup.includes("<DialogCloseButton"), "Batch Edit carries the shared close chip");
});

// The Stock screen wires both: an Add Purchase button next to
// Goods Receipt Note, and an Edit button on every batch row.
test("stock screen: Add Purchase button + per-batch Edit button", () => {
  assert.ok(stockApp.includes("Add Purchase"), "the Stock header offers Add Purchase");
  assert.ok(stockApp.includes("<DirectPurchasePopup"), "the popup is mounted from Stock");
  assert.ok(stockApp.includes("<BatchEditPopup"), "the batch edit popup is mounted from Stock");
  assert.ok(
    stockApp.includes("setEditingBatch({ batch: b, product: r })"),
    "each batch row opens its own edit",
  );
});

// The popup's expiry is optional (owner Dec 7, 2026) — a blank
// line saves with no expiry; the server enforces today-or-later
// only when a date is given.
test("direct purchase popup: expiry optional, blank stays blank", () => {
  assert.ok(popup.includes('expiryDate: ""'), "a new line starts with no expiry");
  assert.ok(popup.includes("expiryDate: l.expiryDate || null"), "blank expiry posts as null");
  assert.ok(
    popup.includes("Expiry (optional)"),
    "the field is labelled optional",
  );
});
