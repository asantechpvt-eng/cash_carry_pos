// Stock-value guard — leaf module, run via `node --test`
// lib/ai/stock-value-guard.test.ts (from apps/app).
//
// A stock-VALUE question ("stock ki value kitni hai?", "what is the
// total value of our stock?") must never reach the intent classifier
// or the model: the classifier's cashier branch matches the bare word
// "kitni" as my_sales, so the question was answered with the cashier's
// own sales figure (and once with that figure mislabelled as the stock
// value). Asan never quotes stock value to anyone — the owner reads it
// on the Inventory screen. facts.ts wires this predicate into
// scopeRefusal, before the manager early-return, so it refuses for
// every role including the owner.
//
// The pattern needs BOTH "stock" and a value word (value / worth /
// keemat …) within a short window, in either order, so low-stock
// questions ("stock khatam honay wala hai", "what's low in stock?",
// "stock kam hai") never match: they carry no value word.
export function isStockValueQuestion(question: string): boolean {
  return STOCK_VALUE_RE.test(question);
}

const STOCK_VALUE_RE =
  /\bstock\b.{0,30}\b(value|worth|valuation|keemat|qeemat|qimat|kimat)\b|\b(value|worth|keemat|qeemat|qimat|kimat)\b.{0,30}\bstock\b|\bstock\s+kitn[ey]\s+ka\b|اسٹاک.{0,30}(قیمت|ویلیو)|(قیمت|ویلیو).{0,30}اسٹاک/i;
