// Tables the offline main computer may pull from live (owner
// Dec 15, 2026: live data sara offline — products, stock, prices,
// customers, suppliers, users, settings; first full, then delta).
//
// This is an allowlist, never a generic table reader: the device
// token can only ever read these tenant-scoped master/settings
// tables (plus the ledger rows that make customer/supplier
// balances tie), only for the tenant pinned server-side by
// OFFLINE_SYNC_TENANT_ID. Sales/orders/sessions/audit/platform
// tables are deliberately absent. Sales/returns and held bills
// DO pull (owner Dec 22: live and offline hold the same data);
// the importer skips the live copy of a bill already recorded
// offline (client_ref mirror) so a bill never doubles.
//
// pk = primary-key columns (cursor + upsert conflict target).
// delta = high-water column for delta pulls. nullFields are
// references to tables that do not travel (journal entries, sale
// history, purchase orders, chart of accounts, kitchen sections);
// the importer nulls them instead of failing the whole import.

export interface OfflineSyncTable {
  table: string;
  pk: string[];
  delta: string;
  nullFields?: string[];
}

export const OFFLINE_SYNC_TABLES: OfflineSyncTable[] = [
  { table: "tenants", pk: ["id"], delta: "updated_at" },
  { table: "branches", pk: ["id"], delta: "updated_at" },
  { table: "roles", pk: ["id"], delta: "updated_at" },
  { table: "retail_line_items", pk: ["id"], delta: "updated_at" },
  { table: "retail_subcategories", pk: ["id"], delta: "updated_at" },
  { table: "retail_product_groups", pk: ["id"], delta: "updated_at" },
  // manager_user_id is repaired by the second departments pass in
  // the importer, after users exist locally.
  { table: "departments", pk: ["id"], delta: "updated_at", nullFields: ["manager_user_id"] },
  { table: "stock_locations", pk: ["id"], delta: "updated_at" },
  { table: "suppliers", pk: ["id"], delta: "updated_at" },
  { table: "retail_customer_types", pk: ["id"], delta: "updated_at" },
  { table: "users", pk: ["id"], delta: "updated_at", nullFields: ["section_id"] },
  // Password/PIN hashes travel only over HTTPS to the token-
  // authorised main computer so the same logins work offline.
  // The importer clears lockout counters on arrival.
  { table: "user_credentials", pk: ["user_id"], delta: "updated_at" },
  { table: "retail_salespersons", pk: ["id"], delta: "updated_at" },
  { table: "customers", pk: ["id"], delta: "updated_at" },
  { table: "products", pk: ["id"], delta: "updated_at" },
  { table: "product_units", pk: ["id"], delta: "updated_at" },
  { table: "product_barcodes", pk: ["id"], delta: "updated_at" },
  { table: "retail_branch_prices", pk: ["id"], delta: "updated_at" },
  { table: "retail_customer_prices", pk: ["id"], delta: "updated_at" },
  { table: "stock_batches", pk: ["id"], delta: "updated_at" },
  // Stock records (owner Dec 22): adjustments/counts/transfers
  // pull as records; quantities themselves ride the batch
  // snapshot above, so nothing double-moves.
  { table: "retail_stock_adjustments", pk: ["id"], delta: "created_at", nullFields: ["batch_id", "count_id"] },
  { table: "retail_stock_counts", pk: ["id"], delta: "updated_at" },
  { table: "retail_stock_count_lines", pk: ["id"], delta: "updated_at", nullFields: ["batch_id"] },
  { table: "stock_transfers", pk: ["id"], delta: "updated_at" },
  { table: "stock_transfer_items", pk: ["id"], delta: "updated_at", nullFields: ["batch_id"] },
  { table: "stock_transfer_batches", pk: ["id"], delta: "created_at" },
  // Sales & returns (owner Dec 22): live bills arrive offline
  // exact; offline-origin bills are recognised by client_ref
  // and skipped by the importer, never duplicated.
  { table: "retail_sales", pk: ["id"], delta: "updated_at" },
  { table: "retail_sale_items", pk: ["id"], delta: "created_at" },
  { table: "retail_sale_returns", pk: ["id"], delta: "created_at" },
  { table: "retail_sale_return_items", pk: ["id"], delta: "created_at" },
  { table: "retail_banks", pk: ["id"], delta: "updated_at" },
  // Money tables (mix audit Dec 18, slice C): live expenses,
  // till Receiving / Head Office movements and session closes
  // travel down by the same UUID the push receiver dedupes on,
  // so a row recorded on either side shows exactly once on
  // both. Journal entries themselves do not travel; the link
  // column is nulled on arrival and the importer preserves a
  // local link it already has.
  { table: "accounts", pk: ["id"], delta: "updated_at" },
  { table: "expense_categories", pk: ["id"], delta: "updated_at" },
  { table: "h_office_accounts", pk: ["id"], delta: "updated_at" },
  { table: "retail_cash_counts", pk: ["id"], delta: "updated_at" },
  // Held bills (owner Dec 22): full-snapshot pull with reconcile
  // in the importer, so a hold resumed/discarded on live leaves
  // offline too and can never be punched twice.
  { table: "retail_held_receipts", pk: ["id"], delta: "updated_at" },
  {
    table: "expenses",
    pk: ["id"],
    delta: "updated_at",
    nullFields: ["journal_entry_id"],
  },
  {
    table: "retail_cash_movements",
    pk: ["id"],
    delta: "created_at",
    nullFields: ["journal_entry_id"],
  },
  {
    table: "credit_transactions",
    pk: ["id"],
    delta: "created_at",
    nullFields: ["sale_id", "journal_entry_id"],
  },
  {
    table: "retail_grns",
    pk: ["id"],
    delta: "updated_at",
    nullFields: ["po_id", "journal_entry_id"],
  },
  { table: "retail_grn_items", pk: ["id"], delta: "updated_at" },
  {
    table: "retail_purchase_returns",
    pk: ["id"],
    delta: "updated_at",
    nullFields: ["journal_entry_id"],
  },
  { table: "retail_purchase_return_lines", pk: ["id"], delta: "updated_at" },
  {
    table: "supplier_transactions",
    pk: ["id"],
    delta: "created_at",
    nullFields: ["journal_entry_id"],
  },
  { table: "retail_schemes", pk: ["id"], delta: "updated_at" },
  { table: "payment_methods", pk: ["id"], delta: "updated_at" },
  { table: "tax_profiles", pk: ["id"], delta: "updated_at" },
  { table: "retail_label_templates", pk: ["id"], delta: "updated_at" },
  { table: "retail_receipt_designs", pk: ["tenant_id", "kind"], delta: "updated_at" },
  { table: "loyalty_settings", pk: ["tenant_id"], delta: "updated_at" },
  // printer_settings excluded: per-PC device setting, sync
  // must never overwrite the locally set POS-80 name.
  { table: "tenant_settings", pk: ["tenant_id"], delta: "updated_at" },
  // Sync settings themselves (owner Dec 22): live header Sync
  // popup writes here, the offline main adopts newer settings.
  { table: "offline_sync_settings", pk: ["tenant_id"], delta: "updated_at", nullFields: ["updated_by"] },
  { table: "retail_role_permissions", pk: ["tenant_id", "role", "module"], delta: "updated_at" },
  { table: "retail_user_permissions", pk: ["tenant_id", "user_id", "permission"], delta: "updated_at" },
];

export function offlineSyncTable(name: string): OfflineSyncTable | null {
  return OFFLINE_SYNC_TABLES.find((t) => t.table === name) ?? null;
}
