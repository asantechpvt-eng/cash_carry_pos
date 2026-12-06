// Phase 9 (M13) client row types — Accounting, Khata, FBR.
// Kept beside lib/client.ts; screens import from here.

export interface AccountRow {
  id: string; code: string; name: string; type: string;
  is_system: boolean; is_contra: boolean; is_active: boolean;
}

export interface ExpenseCategoryRow {
  id: string; name: string; account_id: string;
  account_code: string; account_name: string;
  is_system: boolean; is_active: boolean;
}

export interface JournalLineRow {
  id: string; account_id: string; account_code: string;
  account_name: string; account_type: string;
  debit_paisa: number; credit_paisa: number;
}

export interface JournalEntryRow {
  id: string; branch_id: string | null; branch_name: string | null;
  entry_date: string; trading_day: string | null;
  source: string; source_ref: string | null; memo: string | null;
  reverses_entry_id: string | null; is_reversed: boolean;
  posted_by_name: string | null; total_paisa: number; created_at: string;
  lines: JournalLineRow[];
}

export interface ExpenseRow {
  id: string; branch_id: string; branch_name: string;
  category_id: string; category_name: string;
  account_id: string; account_code: string; account_name: string;
  amount_paisa: number; expense_date: string; note: string | null;
  status: string; paid_from?: string; journal_entry_id: string | null;
  created_by_name: string; created_at: string;
}

export interface DayPostingFigures {
  branch_id: string; trading_day: string; orders: number;
  subtotal_paisa: number; discount_paisa: number; service_paisa: number;
  delivery_paisa: number; tax_paisa: number; gross_paisa: number;
  cash_paisa: number; card_paisa: number; other_paisa: number;
  credit_paisa: number; cogs_paisa: number;
  stock_cogs_paisa: number; other_cogs_paisa: number;
  rider_fees_paisa: number; settlements: number;
}

export interface PlReportRow {
  month: string; branch_id: string | null;
  sales_revenue_paisa: number; service_income_paisa: number;
  delivery_income_paisa: number; discounts_paisa: number;
  other_income_paisa: number; net_sales_paisa: number;
  tax_collected_paisa: number; gross_sales_paisa: number;
  cogs_paisa: number; gross_profit_paisa: number;
  expenses: { code: string; name: string; amount_paisa: number }[];
  expenses_total_paisa: number; rider_fees_paisa: number;
  net_profit_paisa: number;
}

export interface PeriodBlockerRow {
  kind: string; message: string; details: Record<string, unknown>;
}

export interface AccountingPeriodRow {
  id: string; branch_id: string | null; branch_name: string | null;
  period: string; snapshot: PlReportRow; closed_at: string;
  closed_by_name: string | null;
}

export interface KhataEntryRow {
  id: string; customer_id: string; kind: "due" | "payment";
  amount_paisa: number; note: string | null;
  order_id: string | null; order_number: number | null;
  journal_entry_id: string | null; created_by_name: string | null;
  created_at: string; running_balance_paisa: number;
}

export interface FbrSettingsView {
  enabled: boolean; mode: "test" | "live";
  pos_id: string | null; api_url: string | null;
  has_token: boolean; configured: boolean;
}

export interface FbrSalesReportRow {
  invoices: {
    order_id: string; order_number: number; invoice_no: string;
    status: string; trading_day: string; paid_at: string | null;
    total_paisa: number; tax_paisa: number;
  }[];
  totals: { invoices: number; total_paisa: number; tax_paisa: number };
  failed_count: number;
}
