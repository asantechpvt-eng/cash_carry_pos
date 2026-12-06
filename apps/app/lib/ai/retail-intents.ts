// Retail AI intents (T9 3.1) — pure, dependency-free so the
// unit tests can load it under plain `node --test` (the full
// retail-facts module pulls in the AI provider, which Node's
// type-stripping cannot parse).
//
// Deterministic keyword matching (English + Roman Urdu), the
// same generous-synonym approach as lib/ai/facts.ts. Product
// questions ("cheeni ka stock") match by shape: a stock / price
// word PLUS leftover name tokens after intent words are
// stripped.

export type RetailIntent =
  | "retail_sales_today"
  | "retail_top_items"
  | "retail_low_stock"
  | "retail_expiring"
  | "retail_khata"
  | "retail_product_stock"
  | "retail_product_price"
  | "retail_help";

const NAME_STOP_WORDS = new Set([
  "ka", "ki", "ke", "ko", "stock", "price", "qeemat", "qemat", "rate", "kitna", "kitni",
  "kitne", "hai", "hain", "of", "the", "a", "an", "what", "is", "whats", "what's",
  "please", "batao", "bata", "do", "mujhe", "mujhay", "kya", "mein", "me", "par",
  "per", "unit", "bag", "available", "baki", "baqi", "left", "remaining", "check",
  "dekho", "dekhna", "chahiye", "aur", "and",
]);

/** The product-name candidate left after intent words are
 *  stripped from the question ("cheeni ka stock kitna hai" →
 *  "cheeni"). Empty when the question carries no name. */
export function productNameCandidate(question: string): string {
  const tokens = question
    .toLowerCase()
    .replace(/[?.,!]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !NAME_STOP_WORDS.has(t));
  return tokens.join(" ").trim();
}

export function matchRetailIntent(question: string): RetailIntent | null {
  // Punctuation → spaces so short words can be matched on word
  // boundaries (" khata " must not fire inside "khatam").
  const t = ` ${question.toLowerCase().replace(/[?.,!;:()"']/g, " ").replace(/\s+/g, " ")} `;
  const has = (...words: string[]) => words.some((w) => t.includes(w));

  if (has("help", "madad", "what can you", "kar sakte", "kar sakta", "kya kya kar")) {
    return "retail_help";
  }
  // Khata before sales: "khata" never means today's sale.
  if (has(" khata ", " udhaar ", " udhar ", "outstanding", "receivable", "baqi hai", "lena hai", "lene hain", "customer balance")) {
    return "retail_khata";
  }
  if (has("expir", "muddat khatam", "expiry date", "expire honay")) {
    return "retail_expiring";
  }
  if (has("low stock", "low in stock", "stock kam", "kam stock", "khatam honay", "khatam hone", "running out", "reorder", "stock khatam", "cheezein khatam", "items khatam")) {
    return "retail_low_stock";
  }
  if (has("top item", "top selling", "best selling", "sab se zyada bik", "zyada bikne", "zyada bikta", "most sold")) {
    return "retail_top_items";
  }
  // Sales totals before product questions: "aaj ki sale kitni
  // hui?" carries kitni + leftover words but is a totals ask,
  // never a product-stock ask.
  if (has("aaj ki sale", "aaj ki sales", "today s sale", "today sale", "sales today", "sale kitni", "sale kitna", "aaj kitni sale", "aaj kitna bika", "total sale")) {
    return "retail_sales_today";
  }
  // Product stock / price by name — needs a leftover name.
  // Price BEFORE stock: a natural price question carries a
  // generic quantity word too ("cheeni ki qeemat kitni hai?"),
  // and the stock branch's kitna/kitni would swallow it. An
  // explicit price word (qeemat/price/rate) always means price.
  const candidate = productNameCandidate(question);
  if (candidate && has("price", "qeemat", "qemat", "rate", "kitne ka", "kitne ki", "kitnay")) {
    return "retail_product_price";
  }
  if (candidate && has("stock", "kitna", "kitni", "baki", "baqi", "available", "left")) {
    return "retail_product_stock";
  }
  return null;
}
