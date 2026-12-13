// Chart-of-accounts codes — the stable account numbers every
// posting references (names are the tenant's labels; a rename never
// breaks a posting). Split out of lib/accounting.ts so client-safe
// modules (lib/retail-payment-method.ts) can name an account without
// importing the server journal machinery. lib/accounting.ts
// re-exports this object, so existing imports are unchanged.
export const ACCOUNT_CODES = {
  cash: "1000",
  cardClearing: "1010",
  otherClearing: "1020",
  recipeConsumables: "1030",
  bank: "1040",
  khataReceivable: "1100",
  inventory: "1200",
  taxPayable: "2000",
  // Supplier Payable (213): what the shop owes suppliers. A supplier
  // payment debits it and credits Cash/Bank — before 213 a supplier
  // payment posted no journal at all, so bank cash never moved.
  supplierPayable: "2010",
  // Owner's Equity (3000, owner Dec 10): owner capital in/out.
  // Head Office ledger entries move through here (Received credits
  // it, Paid Out debits it); the drawer and bank move on the
  // other leg. Not a pocket — a separate head-office ledger.
  ownerEquity: "3000",
  riderFeesPayable: "2030",
  salaryPayable: "2040",
  salesRevenue: "4000",
  deliveryIncome: "4010",
  serviceIncome: "4020",
  discountsGiven: "4030",
  otherIncome: "4040",
  operatingExpenses: "5000",
  cashShortage: "5060",
  cogs: "5100",
  riderFees: "5200",
  salaryExpense: "5300",
} as const;
