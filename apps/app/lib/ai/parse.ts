// POS Action Agent — deterministic command parsers.
//
// The Q&A router's discipline, extended to commands: broad synonym
// sets in English + Roman Urdu + Urdu script, WORD-BOUNDARY care
// everywhere (the khata⊂khatam lesson: a stock question — "khatam
// honay wala hai" — must never parse as a command, and a stock ENTRY
// command that happens to contain "khatam honay wala" must). A parse
// produces reference params only (names as typed); the server
// resolves them against the tenant's real data before anything is
// proposed, and every parse is re-checked by validateParams — the
// same gate the model fallback's JSON must pass.
//
// Pure functions only (plus the registry validators): unit-testable
// under node --test, no database, no model.

import {
  validateParams,
  type ActionParams,
  type OrderLineRef,
  type OrderType,
} from "./actions.ts";

export interface ParsedCommand {
  actionId: string;
  params: ActionParams;
}

/** Urdu/Arabic-Indic digits → Latin, so "۲۴ bottles" parses like 24. */
export function normalizeDigits(text: string): string {
  return text.replace(/[۰-۹٠-٩]/g, (d) => {
    const ur = "۰۱۲۳۴۵۶۷۸۹".indexOf(d);
    if (ur >= 0) return String(ur);
    return String("٠١٢٣٤٥٦٧٨٩".indexOf(d));
  });
}

function finish(actionId: string, raw: Record<string, unknown>): ParsedCommand | null {
  const v = validateParams(actionId, raw);
  return v.ok ? { actionId, params: v.params } : null;
}

const NUM = "(\\d+(?:\\.\\d+)?)";
const RS = "(?:rs\\.?|rupees?)?\\s*";

// ---------------------------------------------------------------------
// inventory.stock_in — "coke ka stock khatam honay wala hai entry kar
// do 24 bottles", "add 24 coke bottles to stock", "chicken stock in
// 10 kg". The entry marker is what separates a COMMAND from the
// low-stock QUESTION ("stock mein kya khatam honay wala hai" has no
// entry marker and no quantity — it must stay a question).
// ---------------------------------------------------------------------

const UNIT_WORDS =
  "bottles?|botal|pcs|pieces?|kg|grams?|g|litres?|liters?|l|ml|packets?|cartons?|dabba|dozens?|cans?|tins?";

function parseStockIn(t: string): ParsedCommand | null {
  const hasEntryMarker =
    /\b(entry|entries|jama|restock|received?|daal|dal)\b|انٹری|جمع/i.test(t) ||
    /\badd\b/i.test(t) ||
    /\bstock\s+in\b/i.test(t);
  if (!hasEntryMarker) return null;
  // The word "stock" itself is mandatory — without it, "add new item
  // Loaded Fries for 450" would be misread as a stock entry.
  if (!/\bstock\b|اسٹاک/i.test(t)) return null;

  let rest = t;
  let unitCost: number | null = null;
  const costM = rest.match(
    new RegExp(`${RS}${NUM}\\s*(?:per|/)\\s*(?:${UNIT_WORDS})`, "i"),
  );
  if (costM) {
    unitCost = Number(costM[1]);
    rest = rest.replace(costM[0], " ");
  }

  // Quantity = the LAST bare number left (the entry amount; any item
  // code digits ride inside the ref text, not after the verbs).
  const numbers = [...rest.matchAll(new RegExp(`${NUM}\\s*(${UNIT_WORDS})?`, "gi"))];
  if (numbers.length === 0) return null;
  const last = numbers[numbers.length - 1];
  const qty = Number(last[1]);
  const unit = last[2] ? last[2].toLowerCase().replace(/s$/, "") : null;

  // Ref = the noun phrase before "ka stock"; failing that, whatever
  // noun phrase survives stripping verbs + the quantity from either
  // side of the word "stock" ("add 24 coke bottles to stock" → coke;
  // "stock entry kar do 24 coke bottles" → coke).
  let ref: string | null = null;
  const m1 = t.match(/^(.+?)\s+(?:ka|ki|ke|کا|کی)\s+stock\b/i);
  if (m1) ref = m1[1];
  if (!ref) {
    const strip = (s: string) =>
      s
        .replace(new RegExp(`${NUM}\\s*(${UNIT_WORDS})?`, "gi"), " ")
        .replace(
          /\b(add|stock|entry|jama|kar do|kardo|kar dein|in|to|the|please|daal do|dal do|restock|receive|received)\b/gi,
          " ",
        )
        .replace(/\s+/g, " ")
        .trim()
        .replace(/\s+(ka|ki|ke)$/i, "")
        .replace(new RegExp(`\\s+(${UNIT_WORDS})$`, "i"), "")
        .trim();
    ref = strip(t.split(/\bstock\b/i)[0] ?? "") || null;
    if (!ref) {
      ref = strip(rest.slice((last.index ?? 0) + last[0].length)) || null;
    }
  }
  if (!ref || ref.length < 2) return null;
  return finish("inventory.stock_in", {
    ingredientRef: ref,
    qty,
    unit,
    unitCost,
  });
}

// ---------------------------------------------------------------------
// menu.set_price — "Zinger ki price 400 kar do", "set price of Zinger
// to 400", "Zinger price 400 kar do", "price Zinger 400".
// ---------------------------------------------------------------------

function parseSetPrice(t: string): ParsedCommand | null {
  if (!/price|qeemat|قیمت/i.test(t)) return null;
  const patterns: RegExp[] = [
    new RegExp(`^(.+?)\\s+ki\\s+(?:price|qeemat)\\s+${RS}${NUM}`, "i"),
    new RegExp(`(?:set|change|update|badal|badlo)\\s+(?:the\\s+)?(?:price|qeemat)\\s+(?:of\\s+)?(.+?)\\s+(?:to|=)\\s*${RS}${NUM}`, "i"),
    new RegExp(`^(.+?)\\s+(?:price|qeemat)\\s+${RS}${NUM}`, "i"),
    new RegExp(`(?:price|qeemat)\\s+(?:of\\s+)?(.+?)\\s+${RS}${NUM}\\s*(?:kar do|kardo|kar dein)?\\s*$`, "i"),
    // Urdu script: "چکن کڑاہی کی قیمت 999 کر دو" — the possessive
    // کی sits between the item name and قیمت, exactly where the
    // Roman "ki price" sits in the first pattern.
    new RegExp(`^(.+?)\\s+کی\\s+قیمت\\s*(?:[:\\-=]\\s*)?${RS}${NUM}`, "i"),
    new RegExp(`^(.+?)\\s+قیمت\\s*(?:[:\\-=]\\s*)?${RS}${NUM}`, "i"),
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) {
      const ref = m[1].replace(/\s+(ka|ki|ke)$/i, "").trim();
      const price = Number(m[2]);
      if (ref.length >= 2 && price > 0) {
        return finish("menu.set_price", { itemRef: ref, newPrice: price });
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// settings.storefront_toggle — checked BEFORE item availability:
// "online ordering band kar do" is about the storefront, not an item.
// ---------------------------------------------------------------------

function parseStorefrontToggle(t: string): ParsedCommand | null {
  const subject = /online\s+ordering|online\s+store|storefront|online\s+orders?|آن لائن/i.test(t);
  if (!subject) return null;
  const off = /\b(off|band|disable|deactivate|stop|close|بند)\b/i.test(t);
  const on = /\b(on|chalu|enable|activate|start|kholo|open|چالو)\b/i.test(t);
  if (off === on) return null; // neither or both — not a clean toggle
  return finish("settings.storefront_toggle", { enabled: on });
}

// ---------------------------------------------------------------------
// menu.set_availability — "Zinger band kar do", "mark Mint Margarita
// unavailable", "Zinger chalu kar do".
// ---------------------------------------------------------------------

function parseAvailability(t: string): ParsedCommand | null {
  const offPatterns: RegExp[] = [
    /^(.+?)\s+(?:ko\s+)?(?:band|off|disable|sold\s*out|unavailable)\s*(?:kar do|kardo|kar dein|karein)?\s*$/i,
    /mark\s+(.+?)\s+(?:as\s+)?(?:unavailable|sold\s*out|off)\s*$/i,
    /^(.+?)\s+menu\s+se\s+(?:hata|band)\b/i,
    /^(.+?)\s+بند\s*(?:کر دو|کرو)?\s*$/i,
  ];
  const onPatterns: RegExp[] = [
    /^(.+?)\s+(?:ko\s+)?(?:chalu|on|enable|available|shuru)\s*(?:kar do|kardo|kar dein|karein)?\s*$/i,
    /mark\s+(.+?)\s+(?:as\s+)?available\s*$/i,
    /^(.+?)\s+چالو\s*(?:کر دو|کرو)?\s*$/i,
  ];
  const clean = (ref: string) =>
    ref.replace(/\s+(ka|ki|ke)$/i, "").trim();
  const isItemRef = (ref: string) =>
    ref.length >= 2 && !/online|storefront|order|campaign|promotion/i.test(ref);
  for (const re of offPatterns) {
    const m = t.match(re);
    if (m && isItemRef(clean(m[1]))) {
      return finish("menu.set_availability", {
        itemRef: clean(m[1]),
        available: false,
      });
    }
  }
  for (const re of onPatterns) {
    const m = t.match(re);
    if (m && isItemRef(clean(m[1]))) {
      return finish("menu.set_availability", {
        itemRef: clean(m[1]),
        available: true,
      });
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// menu.add_item — "naya item add kar do: Loaded Fries, price 450,
// category Fries", "add new item Loaded Fries for 450 in Fries",
// "Loaded Fries naam ka item add karo price 450".
// ---------------------------------------------------------------------

function parseAddItem(t: string): ParsedCommand | null {
  if (!/\bitem\b|آئٹم/i.test(t)) return null;
  if (!/\b(add|shamil|banao|bana|new|naya|dal|daal)\b|شامل/i.test(t)) return null;

  const priceM =
    t.match(new RegExp(`(?:price|qeemat|قیمت)\\s*[:\\-]?\\s*${RS}${NUM}`, "i")) ??
    t.match(new RegExp(`(?:for|at)\\s+${RS}${NUM}`, "i")) ??
    t.match(new RegExp(`${NUM}\\s*(?:rs\\.?|rupees|روپے)`, "i"));
  if (!priceM) return null;
  const price = Number(priceM[1]);

  let name: string | null = null;
  const naamM = t.match(/^["']?(.+?)["']?\s+naam\s+ka\b/i);
  const afterItemM = t.match(
    /\bitem\b\s*(?:add|shamil)?\s*(?:kar\s+do|kardo|karo)?\s*[:\-]?\s*["']?(.+?)["']?\s*(?:,|\s+(?:price|qeemat|for|at|category)\b)/i,
  );
  const addM = t.match(
    /add\s+(?:a\s+)?(?:new\s+)?(?:item\s+)?["']?(.+?)["']?\s+(?:for|at|price|qeemat)\b/i,
  );
  // Urdu script: "نیا آئٹم شامل کرو: لوڈڈ فرائز، قیمت 450" — the
  // name runs from after the شامل imperative to the قیمت phrase
  // (or a comma). Urdu names are usually typed in Urdu script, but
  // a Latin dish name works the same way here.
  const urduNameM = t.match(
    /آئٹم\s*(?:شامل\s*)?(?:کرو|کریں|کر دو|کرنا)?\s*[:\-]?\s*(.+?)\s*(?:،|,|\s+قیمت\b|\s+price\b)/i,
  );
  if (urduNameM) name = urduNameM[1];
  else if (naamM) name = naamM[1];
  else if (afterItemM) name = afterItemM[1];
  else if (addM) name = addM[1];
  if (!name) return null;
  name = name.replace(/["']/g, "").replace(/\s+/g, " ").trim();
  if (name.length < 2) return null;

  let categoryRef: string | null = null;
  const catM = t.match(/(?:category|catagory|قسم)\s*[:\-]?\s*(?:mein\s+|main\s+)?(.+?)\s*$/i);
  if (catM) categoryRef = catM[1].replace(/\s+(mein|main)$/i, "").trim() || null;

  let prepMinutes: number | null = null;
  const prepM = t.match(/prep(?:\s*time)?\s*[:\-]?\s*(\d+)\s*(?:min|minutes|mint|منٹ)?/i);
  if (prepM) prepMinutes = Number(prepM[1]);

  return finish("menu.add_item", { name, price, categoryRef, prepMinutes });
}

// ---------------------------------------------------------------------
// orders.create_simple — natural ("2 zinger aur 1 mint margarita ka
// takeaway order bana do") and canonical ("Takeaway order: 2 x Zinger
// Burger (Large), 1 x Mint Margarita | customer: … | address: …").
// The canonical form is what clarification option buttons re-send, so
// both MUST parse to the same params.
// ---------------------------------------------------------------------

const TYPE_WORDS: { re: RegExp; type: OrderType }[] = [
  { re: /\bdelivery\b|ڈیلیوری/i, type: "delivery" },
  { re: /take\s?away|takeaway|ٹیک\s*اوے/i, type: "takeaway" },
  { re: /dine[\s-]?in|ڈائن\s*ان/i, type: "dine_in" },
];

export function buildOrderCommand(args: {
  type: OrderType | null;
  lines: OrderLineRef[];
  customerRef?: string | null;
  deliveryAddress?: string | null;
  deliveryFee?: number | null;
}): string {
  const label =
    args.type === "delivery"
      ? "Delivery"
      : args.type === "dine_in"
        ? "Dine-in"
        : "Takeaway";
  const lines = args.lines
    .map(
      (l) =>
        `${l.qty} x ${l.ref}${l.variantRef ? ` (${l.variantRef})` : ""}`,
    )
    .join(", ");
  let out = `${label} order: ${lines}`;
  if (args.customerRef) out += ` | customer: ${args.customerRef}`;
  if (args.deliveryAddress) out += ` | address: ${args.deliveryAddress}`;
  if (args.deliveryFee !== null && args.deliveryFee !== undefined) {
    out += ` | fee: ${args.deliveryFee}`;
  }
  return out;
}

function parseOrderLines(segment: string): OrderLineRef[] | null {
  const chunks = segment
    .split(/\s+aur\s+|\s*,\s*|\s*&\s*|\s+and\s+|\s+اور\s+|\s*،\s*/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (chunks.length === 0) return null;
  const lines: OrderLineRef[] = [];
  for (const chunk of chunks) {
    let s = chunk;
    let variantRef: string | null = null;
    const varM = s.match(/\(([^)]+)\)\s*$/);
    if (varM) {
      variantRef = varM[1].trim();
      s = s.replace(/\([^)]+\)\s*$/, "").trim();
    }
    let qty = 1;
    const qtyM = s.match(/^(\d+)\s*(?:x|×)?\s+/i);
    if (qtyM) {
      qty = Number(qtyM[1]);
      s = s.slice(qtyM[0].length).trim();
    } else if (/^ek\s+/i.test(s)) {
      s = s.replace(/^ek\s+/i, "").trim();
    } else if (/^ایک\s+/.test(s)) {
      s = s.replace(/^ایک\s+/, "").trim();
    }
    s = s
      .replace(/\s+(ka|ki|ke)$/i, "")
      .replace(/\s+(کا|کی|کے)$/, "")
      .replace(/\s+(takeaway|delivery|dine[\s-]?in)$/i, "")
      .trim();
    if (!s || s.length < 2) return null;
    lines.push({ ref: s, qty, variantRef });
  }
  return lines;
}

function parseCreateOrder(t: string): ParsedCommand | null {
  const hasOrderWord = /\border\b|آرڈر/i.test(t);
  if (!hasOrderWord) return null;
  const hasVerb =
    /\b(bana|lagaa|lagao|place|create|make|kar)\b|بنا|لگا/i.test(t) ||
    /order\s*[:\-]/i.test(t);
  if (!hasVerb) return null;

  // Pipe segments carry the structured extras (canonical + natural).
  const segments = t.split("|").map((s) => s.trim());
  let main = segments[0];
  let customerRef: string | null = null;
  let deliveryAddress: string | null = null;
  let deliveryFee: number | null = null;
  for (const seg of segments.slice(1)) {
    const custM = seg.match(/^customer\s*[:\-]\s*(.+)$/i);
    if (custM) customerRef = custM[1].trim();
    const addrM = seg.match(/^address\s*[:\-]\s*(.+)$/i);
    if (addrM) deliveryAddress = addrM[1].trim();
    const feeM = seg.match(new RegExp(`^(?:delivery\\s+)?fee\\s*[:\\-]?\\s*${RS}${NUM}$`, "i"));
    if (feeM) deliveryFee = Number(feeM[1]);
  }
  // Inline "customer: …" without pipes (address then runs to the end).
  if (!customerRef) {
    const custM = main.match(/customer\s*[:\-]\s*([^,]+?)(?:\s+address\s*[:\-]|$)/i);
    if (custM) customerRef = custM[1].trim();
  }
  if (!deliveryAddress) {
    const addrM = t.match(/address\s*[:\-]\s*(.+)$/i);
    if (addrM) deliveryAddress = addrM[1].trim();
  }

  let type: OrderType | null = null;
  for (const tw of TYPE_WORDS) {
    if (tw.re.test(main)) {
      type = tw.type;
      break;
    }
  }

  // Strip the command scaffolding, leaving only the items segment.
  main = main
    .replace(
      /^(?:please\s+)?(?:create\s+|place\s+|make\s+)?(?:a\s+)?(?:takeaway|take\saway|delivery|dine[\s-]?in)?\s*order\s*[:\-]\s*/i,
      "",
    )
    .replace(
      /^(?:please\s+)?order\s+(?:bana|lagaa|lagao|place|create|make)(?:\s+(?:do|dein|day))?\s*(?:ka|ki|ke)?\s*[:\-]?\s*/i,
      "",
    )
    .replace(
      /\s+(?:ka|ki|ke)?\s*(?:takeaway|take\saway|delivery|dine[\s-]?in)?\s*order\s*(?:bana|lagaa|lagao|place|create|make)?\s*(?:do|dein|day)?\s*$/i,
      "",
    )
    // Urdu-script tail: "… کا ٹیک اوے آرڈر بنا دو" strips to the
    // items segment, mirroring the Latin tail above.
    .replace(
      /\s+(?:کا|کی|کے)?\s*(?:ٹیک\s*اوے|ڈیلیوری|ڈائن\s*ان)?\s*آرڈر\s*(?:بنا|لگا)?\s*(?:دو|دیں|دے)?\s*$/,
      "",
    )
    .replace(/customer\s*[:\-]\s*[^,]+?(?:\s+address\s*[:\-].*)?$/i, "")
    .trim();
  if (!main) return null;

  const lines = parseOrderLines(main);
  if (!lines) return null;
  return finish("orders.create_simple", {
    type,
    lines,
    customerRef,
    deliveryAddress,
    deliveryFee,
  });
}

// ---------------------------------------------------------------------
// customers.lookup — "customer Ahmed ka number", "find customer
// 03001234567", "Ahmed naam ka customer dhundo".
//
// LOOKUP SHAPE ONLY (owner defect, 17 Oct 2026): this parser used to
// fire on ANY text containing the word "customer" — the remainder of
// the sentence became the "query". A conversational question —
// "customers barhane ke liye kuch mashwara do" (advice on getting
// MORE customers) — was force-matched here and answered with the
// not-found template. A lookup now needs a genuinely lookup-shaped
// request: a find verb, a possessive "<name> ka number…" pattern, a
// "<name> naam ka customer" pattern, an explicit "customer: X", a
// phone number, or a short trailing "customer <name>" — and the
// extracted query must itself pass isLookupQuery (short, name/phone
// shaped, no sentence words). The same shape gate is applied to
// model-parsed lookups in execute.ts.
// ---------------------------------------------------------------------

const LOOKUP_SENTENCE_WORDS =
  /\b(mashwara|mashvara|barhane|barhao|barhaun|chahiye|karna|karein|karke|batao|bataein|slow|zyada|kuch|liye|kyun|kaise|kaisa|kaisi|advice|suggest\w*|idea|tips?|help|madad)\b/i;

/** Is this string a plausible customer-lookup query — a name or a
 *  phone fragment — rather than a sentence that happens to contain
 *  the word "customer"? Exported for the model-parse guard. */
export function isLookupQuery(query: string): boolean {
  const q = query.trim();
  if (q.length < 2 || q.length > 60) return false;
  if (/[?؟!]/.test(q)) return false;
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 4) return false;
  if (LOOKUP_SENTENCE_WORDS.test(q)) return false;
  return true;
}

function parseCustomerLookup(t: string): ParsedCommand | null {
  const hasCustomerWord = /customer|کسٹمر|grahak/i.test(t);
  const hasFindVerb = /^(find|look\s?up|search|dhundo|talash)\b/i.test(t);
  if (!hasCustomerWord && !hasFindVerb) return null;

  let query: string | null = null;
  // A phone number anywhere in a customer/find context IS the query.
  const phoneM = t.match(/\+?\d[\d\s-]{6,}\d/);
  if (phoneM && phoneM[0].replace(/\D/g, "").length >= 7) {
    query = phoneM[0].replace(/[\s-]/g, "");
  }
  // "<name> naam ka customer …"
  const naamM = t.match(/^(.+?)\s+(?:naam\s+(?:ka|ki|ke)|name\s+ka)\s+(?:customer|کسٹمر)/i);
  // "customer <name> ka number / phone / record / details …"
  const possM = t.match(
    /(?:customer|کسٹمر)\s+(.+?)\s+(?:ka|ki|ke)\s+(?:number|phone|record|details?|hisaab|hisab|maloomat|info)\b/i,
  );
  // "<find verb> [customer] <query>"
  const findM = t.match(
    /^(?:find|look\s?up|search|dhundo|talash)\s+(?:customer\s+|کسٹمر\s*)?(.+?)\s*$/i,
  );
  // "customer: <query>" — an explicit colon makes the tail a query.
  const colonM = t.match(/(?:customer|کسٹمر)\s*[:\-]\s*(.+?)\s*$/i);
  // "customer <name>" as the WHOLE (short) text.
  const bareM =
    t.split(/\s+/).filter(Boolean).length <= 5
      ? t.match(/(?:customer|کسٹمر)\s+(.+?)\s*$/i)
      : null;

  if (!query) {
    if (naamM) query = naamM[1];
    else if (possM) query = possM[1];
    else if (findM) query = findM[1];
    else if (colonM) query = colonM[1];
    else if (bareM) query = bareM[1];
  }
  if (!query) return null;
  query = query
    .replace(/\s+(ka|ki|ke)\s+(number|phone|record|details?|hisaab|hisab).*$/i, "")
    .replace(/\s+(dhundo|dekho|batao|nikaal|nikalo|dhund|talash)\s*$/i, "")
    .replace(/\s+(ka|ki|ke)\s*$/i, "")
    .replace(/^(ka|ki|ke)\s+/i, "")
    .trim();
  if (!query || /^customer$/i.test(query)) return null;
  if (!isLookupQuery(query)) return null;
  return finish("customers.lookup", { query });
}

// ---------------------------------------------------------------------
// orders.status / orders.list_today — read-only, execute immediately.
// ---------------------------------------------------------------------

function parseOrderStatus(t: string): ParsedCommand | null {
  const patterns = [
    /(?:order|آرڈر)\s*(?:#|no\.?|number|نمبر)?\s*(\d+)\s*(?:ka|ki|کی)?\s*(?:status|haal|kahan|کہاں|kya hai)/i,
    /(?:status|haal)\s+(?:of\s+)?(?:order\s+)?#?\s*(\d+)/i,
    /order\s+#\s*(\d+)/i,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) return finish("orders.status", { orderNumber: Number(m[1]) });
  }
  return null;
}

function parseListToday(t: string): ParsedCommand | null {
  const patterns = [
    /(?:aaj|aj|today)[^.]*\borders?\b[^.]*(?:dikhao|list|show|konsay|batao)/i,
    /\borders?\s+ki\s+list\b/i,
    /^(?:show|dikhao|list)\s+(?:me\s+)?(?:today'?s\s+|aaj\s+ke\s+)?orders?\b/i,
  ];
  for (const re of patterns) {
    if (re.test(t)) return finish("orders.list_today", {});
  }
  return null;
}

// ---------------------------------------------------------------------
// promotions.set_active — "Weekend Deal campaign on kar do" and
// friends. Executes through the registry like every other action
// (feature-gated on `promotions`).
// ---------------------------------------------------------------------

function parsePromotionToggle(t: string): ParsedCommand | null {
  if (!/campaign|promotion|promo/i.test(t)) return null;
  const state = (w: string) => /^(on|chalu|activate|enable)$/i.test(w);
  const m1 = t.match(/^(.+?)\s+(?:campaign|promotion|promo)\s+(on|off|chalu|band|activate|deactivate|enable|disable)\b/i);
  if (m1) {
    return finish("promotions.set_active", {
      campaignRef: m1[1].trim(),
      active: state(m1[2]),
    });
  }
  const m2 = t.match(/(?:campaign|promotion|promo)\s+(.+?)\s+(on|off|chalu|band)\s*(?:kar do|kardo)?\s*$/i);
  if (m2) {
    return finish("promotions.set_active", {
      campaignRef: m2[1].trim(),
      active: state(m2[2]),
    });
  }
  return null;
}

// ---------------------------------------------------------------------
// Entry point + helpers.
// ---------------------------------------------------------------------

export function parseCommand(rawText: string): ParsedCommand | null {
  const t = normalizeDigits(rawText).replace(/\s+/g, " ").trim();
  if (!t || t.length > 500) return null;
  return (
    parseStockIn(t) ??
    parseStorefrontToggle(t) ??
    // Add-item before set-price: "naya item add kar do X price 450"
    // contains a price phrase, but it is a creation, not a change.
    parseAddItem(t) ??
    parseSetPrice(t) ??
    parseCreateOrder(t) ??
    // Promotions before availability: "Weekend Deal campaign on kar
    // do" is a campaign toggle, not an item named "… campaign".
    parsePromotionToggle(t) ??
    parseAvailability(t) ??
    parseOrderStatus(t) ??
    parseListToday(t) ??
    parseCustomerLookup(t) ??
    null
  );
}

/** A bare command word with no usable params ("price badlo", "stock
 *  entry", "order banao") — the agent answers with how-to guidance
 *  for that action instead of the generic capability text. */
export function parseBareHint(rawText: string): string | null {
  const t = normalizeDigits(rawText).replace(/\s+/g, " ").trim().toLowerCase();
  if (/\d/.test(t)) return null;
  if (
    t.length <= 40 &&
    /(price|qeemat)/.test(t) &&
    /(badlo|badalna|change|set)/.test(t)
  ) {
    return "menu.set_price";
  }
  if (t.length <= 40 && /stock/.test(t) && /(entry|add|jama)/.test(t)) {
    return "inventory.stock_in";
  }
  if (t.length <= 30 && /order/.test(t) && /(banao|bana|lagao|lagaa|create|place)/.test(t)) {
    return "orders.create_simple";
  }
  // Urdu script bare imperatives ("قیمت بدلو", "اسٹاک انٹری کرو") —
  // the same three hints (plus add-item) in Urdu words.
  if (/[\u0600-\u06FF]/.test(rawText)) {
    if (t.length <= 40 && /قیمت/.test(t) && /(بدل|تبدیل|سیٹ)/.test(t)) {
      return "menu.set_price";
    }
    if (t.length <= 40 && /آئٹم/.test(t) && /شامل/.test(t)) {
      return "menu.add_item";
    }
    if (t.length <= 40 && /اسٹاک/.test(t) && /(انٹری|شامل|جمع)/.test(t)) {
      return "inventory.stock_in";
    }
    if (t.length <= 30 && /آرڈر/.test(t) && /(بنا|لگا)/.test(t)) {
      return "orders.create_simple";
    }
  }
  return null;
}

/** Does this text smell like a command at all? Gates the (slower)
 *  model fallback parse — pure questions never pay that cost. */
export function looksLikeCommand(rawText: string): boolean {
  const t = normalizeDigits(rawText).toLowerCase();
  if (
    /(kar do|kardo|kar dein|karein|bana do|lagaa do|laga do|badal do|badlo|add kar|set kar|band kar|chalu kar|on kar|off kar|daal do|dal do|jama kar|bhej do|shamil kar)/.test(
      t,
    )
  ) {
    return true;
  }
  if (/کر دو|بنا دو|بند کرو|چالو کرو|شامل کرو|لگا دو/.test(rawText)) return true;
  // Leading imperative verbs. "stock"/"order" are deliberately NOT
  // here: "Stock mein kya khatam honay wala hai?" is a QUESTION and
  // must never pay the model-fallback cost or risk a command parse.
  if (
    /^(add|set|change|create|place|mark|turn|switch|update|make|book|find)\b/.test(
      t,
    )
  ) {
    return true;
  }
  return false;
}
