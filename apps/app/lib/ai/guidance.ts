// Asan — GUIDE-ONLY guidance texts (owner order, 19 Oct 2026).
//
// Asan no longer changes anything: when a user asks it to DO
// something (change a price, take stock in, create an order, …) the
// answer is the exact step-by-step path through the POS screens,
// naming the real English UI labels, plus the read-only fact when
// one is cheap to state (the item's current price, its current
// on/off state). This module is PURE (no database, no model) so the
// wording is unit-testable; the server layer (lib/ai/execute.ts)
// resolves names against the tenant's rows and passes the fact in.
//
// Languages mirror the asker's (owner refinement, 19 Oct 2026):
// English question → English steps; Roman Urdu → Roman Urdu steps;
// Urdu script → Urdu script steps. The steps themselves always name
// the POS's English screen labels, because the UI is English.

export type GuideLang = "en" | "roman" | "ur";

interface GuideTopic {
  /** One-line "what this does" subject, per language. */
  subject: Record<GuideLang, string>;
  /** Numbered steps (without the numbers — the composer adds them). */
  steps: Record<GuideLang, string[]>;
}

const MENU_ITEM_FORM: Record<GuideLang, string[]> = {
  en: [
    "Open Menu → Items.",
    "Find the item (use the search box if the list is long) and open it with Edit.",
    "Change what you need in the form, then press Preview.",
    "Check the preview and press “Confirm & Save changes” — only then is anything saved.",
  ],
  roman: [
    "Menu → Items kholein.",
    "Item dhoondein (list lambi ho to search box use karein) aur Edit se kholein.",
    "Form mein jo badalna hai badlein, phir Preview dabayein.",
    "Preview check karke “Confirm & Save changes” dabayein — tab hi kuch save hota hai.",
  ],
  ur: [
    "Menu ← Items کھولیں۔",
    "آئٹم تلاش کریں (فہرست لمبی ہو تو سرچ باکس استعمال کریں) اور Edit سے کھولیں۔",
    "فارم میں جو بدلنا ہے بدلیں، پھر Preview دبائیں۔",
    "پریویو چیک کر کے “Confirm & Save changes” دبائیں — تب ہی کچھ محفوظ ہوتا ہے۔",
  ],
};

export const GUIDE_TOPICS: Record<string, GuideTopic> = {
  "menu.set_price": {
    subject: {
      en: "change an item's price",
      roman: "item ki price badalna",
      ur: "آئٹم کی قیمت بدلنا",
    },
    steps: MENU_ITEM_FORM,
  },
  "menu.set_availability": {
    subject: {
      en: "switch an item on or off",
      roman: "item on ya off karna",
      ur: "آئٹم آن یا آف کرنا",
    },
    steps: {
      en: [
        "Open Menu → Items.",
        "Open the item with Edit.",
        "Use the “Available at the till” switch in the form (on = it shows and sells at the till; off = hidden).",
        "Press Preview, check it, then “Confirm & Save changes”.",
      ],
      roman: [
        "Menu → Items kholein.",
        "Item ko Edit se kholein.",
        "Form mein “Available at the till” wala switch use karein (on = till par nazar ayega aur bikega; off = chhup jayega).",
        "Preview dabayein, check karein, phir “Confirm & Save changes”.",
      ],
      ur: [
        "Menu ← Items کھولیں۔",
        "آئٹم کو Edit سے کھولیں۔",
        "فارم میں “Available at the till” والا سوئچ استعمال کریں (آن = ٹل پر نظر آئے گا اور بکے گا؛ آف = چھپ جائے گا)۔",
        "Preview دبائیں، چیک کریں، پھر “Confirm & Save changes”۔",
      ],
    },
  },
  "menu.add_item": {
    subject: {
      en: "add a new menu item",
      roman: "naya menu item add karna",
      ur: "نیا مینو آئٹم شامل کرنا",
    },
    steps: {
      en: [
        "Open Menu → Items and press “Add item”.",
        "Fill in the name, category and price (photo, kitchen station and prep time are optional).",
        "Press Preview and check the card.",
        "Press “Confirm & Add item” — the item appears at the till right away.",
      ],
      roman: [
        "Menu → Items kholein aur “Add item” dabayein.",
        "Naam, category aur price bharein (photo, kitchen station aur prep time optional hain).",
        "Preview dabayein aur card check karein.",
        "“Confirm & Add item” dabayein — item foran till par aa jayega.",
      ],
      ur: [
        "Menu ← Items کھولیں اور “Add item” دبائیں۔",
        "نام، کیٹیگری اور قیمت بھریں (تصویر، کچن اسٹیشن اور تیاری کا وقت اختیاری ہیں)۔",
        "Preview دبائیں اور کارڈ چیک کریں۔",
        "“Confirm & Add item” دبائیں — آئٹم فوراً ٹل پر آ جائے گا۔",
      ],
    },
  },
  "menu.delete_item": {
    subject: {
      en: "remove an item from sale",
      roman: "item ko sale se hatana",
      ur: "آئٹم کو فروخت سے ہٹانا",
    },
    steps: {
      en: [
        "Items are never erased once they have sales history — instead they are switched off, which removes them from the till completely.",
        "Open Menu → Items and open the item with Edit.",
        "Turn the “Available at the till” switch OFF.",
        "Press Preview, then “Confirm & Save changes”. The item disappears from the till but its history stays in reports.",
      ],
      roman: [
        "Jis item ki sales history ho wo hamesha ke liye erase nahi hota — usay off kar diya jata hai, jis se wo till se mukammal hat jata hai.",
        "Menu → Items kholein aur item ko Edit se kholein.",
        "“Available at the till” wala switch OFF kar dein.",
        "Preview dabayein, phir “Confirm & Save changes”. Item till se gayab ho jayega lekin us ki history reports mein rahegi.",
      ],
      ur: [
        "جس آئٹم کی فروخت کی ہسٹری ہو وہ ہمیشہ کے لیے ختم نہیں ہوتا — اسے آف کر دیا جاتا ہے، جس سے وہ ٹل سے مکمل ہٹ جاتا ہے۔",
        "Menu ← Items کھولیں اور آئٹم کو Edit سے کھولیں۔",
        "“Available at the till” والا سوئچ آف کر دیں۔",
        "Preview دبائیں، پھر “Confirm & Save changes”۔ آئٹم ٹل سے غائب ہو جائے گا لیکن اس کی ہسٹری رپورٹس میں رہے گی۔",
      ],
    },
  },
  "inventory.stock_in": {
    subject: {
      en: "record stock arriving",
      roman: "stock entry karna",
      ur: "اسٹاک انٹری کرنا",
    },
    steps: {
      en: [
        "Open Inventory → Movements.",
        "Record a new movement with type “Purchase (stock in)”: pick the ingredient, the quantity and the unit.",
        "If the stock came from a supplier against an order, use Inventory → Purchase Orders instead, so the supplier bill is tracked too.",
        "Save — the stock balance updates immediately and the movement stays in the ledger.",
      ],
      roman: [
        "Inventory → Movements kholein.",
        "Nayi movement record karein, type “Purchase (stock in)” rakhein: ingredient, miqdar aur unit chunein.",
        "Agar stock kisi supplier se order ke against aya hai to Inventory → Purchase Orders use karein, taake supplier ka bill bhi track ho.",
        "Save karein — stock balance foran update ho jayega aur movement ledger mein reh jayegi.",
      ],
      ur: [
        "Inventory ← Movements کھولیں۔",
        "نئی موومنٹ ریکارڈ کریں، قسم “Purchase (stock in)” رکھیں: خام مال، مقدار اور یونٹ چنیں۔",
        "اگر اسٹاک کسی سپلائر سے آرڈر کے بدلے آیا ہے تو Inventory ← Purchase Orders استعمال کریں، تاکہ سپلائر کا بل بھی ٹریک ہو۔",
        "محفوظ کریں — اسٹاک بیلنس فوراً اپڈیٹ ہو جائے گا اور موومنٹ لیجر میں رہ جائے گی۔",
      ],
    },
  },
  "orders.create_simple": {
    subject: {
      en: "create an order",
      roman: "order banana",
      ur: "آرڈر بنانا",
    },
    steps: {
      en: [
        "Open POS Till (open your till session first if the till asks for one).",
        "Tap the item cards to add them — for items with sizes or addons, the dialog opens so you can pick the variant first.",
        "Choose the order type (Dine-in, Takeaway or Delivery) and pick the customer — every order needs a customer (name and phone).",
        "Check the bill on the right, then press Pay and take the payment as usual.",
      ],
      roman: [
        "POS Till kholein (till session maange to pehle apna session kholein).",
        "Item cards tap karke items add karein — jin items ke sizes ya addons hon, un ka dialog khulega taake pehle variant chuna jaye.",
        "Order type chunein (Dine-in, Takeaway ya Delivery) aur customer select karein — har order ke liye customer lazmi hai (naam aur phone).",
        "Right side par bill check karein, phir Pay dabayein aur aam tareeqe se payment lein.",
      ],
      ur: [
        "POS Till کھولیں (ٹل سیشن مانگے تو پہلے اپنا سیشن کھولیں)۔",
        "آئٹم کارڈز ٹیپ کر کے آئٹمز شامل کریں — جن آئٹمز کے سائز یا ایڈ آنز ہوں، ان کا ڈائیلاگ کھلے گا تاکہ پہلے ویرینٹ چنا جائے۔",
        "آرڈر کی قسم چنیں (Dine-in، Takeaway یا Delivery) اور کسٹمر منتخب کریں — ہر آرڈر کے لیے کسٹمر لازمی ہے (نام اور فون)۔",
        "دائیں طرف بل چیک کریں، پھر Pay دبائیں اور عام طریقے سے ادائیگی لیں۔",
      ],
    },
  },
  "orders.void": {
    subject: {
      en: "void or cancel an order",
      roman: "order void / cancel karna",
      ur: "آرڈر منسوخ کرنا",
    },
    steps: {
      en: [
        "Open Orders and open the order (an unpaid order can also be voided from the till's order panel).",
        "Use the Void action on the order and give the reason.",
        "A supervisor's password is asked — voids and refunds are never silent.",
        "A paid order is refunded the same way; the owner is notified automatically.",
      ],
      roman: [
        "Orders kholein aur order open karein (unpaid order till ke order panel se bhi void ho sakta hai).",
        "Order par Void wala action use karein aur wajah likhein.",
        "Supervisor ka password manga jayega — void aur refund kabhi chhup kar nahi hote.",
        "Paid order isi tareeqe se refund hota hai; owner ko khud-ba-khud notification chala jata hai.",
      ],
      ur: [
        "Orders کھولیں اور آرڈر کھولیں (غیر ادا شدہ آرڈر ٹل کے آرڈر پینل سے بھی منسوخ ہو سکتا ہے)۔",
        "آرڈر پر Void والا ایکشن استعمال کریں اور وجہ لکھیں۔",
        "سپروائزر کا پاس ورڈ مانگا جائے گا — منسوخی اور ریفنڈ کبھی چھپ کر نہیں ہوتے۔",
        "ادا شدہ آرڈر اسی طریقے سے ریفنڈ ہوتا ہے؛ مالک کو خود بخود نوٹیفکیشن چلا جاتا ہے۔",
      ],
    },
  },
  "settings.storefront_toggle": {
    subject: {
      en: "switch online ordering on or off",
      roman: "online ordering on ya off karna",
      ur: "آن لائن آرڈرنگ آن یا آف کرنا",
    },
    steps: {
      en: [
        "Open Settings → Storefront (owner only).",
        "Use the online-ordering switch at the top of the page.",
        "Save — the web store starts or stops taking orders right away.",
      ],
      roman: [
        "Settings → Storefront kholein (sirf owner).",
        "Page ke top par online-ordering wala switch use karein.",
        "Save karein — web store foran orders lena shuru ya band kar dega.",
      ],
      ur: [
        "Settings ← Storefront کھولیں (صرف مالک)۔",
        "صفحے کے اوپر آن لائن آرڈرنگ والا سوئچ استعمال کریں۔",
        "محفوظ کریں — ویب اسٹور فوراً آرڈر لینا شروع یا بند کر دے گا۔",
      ],
    },
  },
  "promotions.set_active": {
    subject: {
      en: "switch a promotion campaign on or off",
      roman: "promotion campaign on ya off karna",
      ur: "پروموشن مہم آن یا آف کرنا",
    },
    steps: {
      en: [
        "Open Promotions.",
        "Find the campaign in the list.",
        "Use its On/Off switch — an active campaign applies at the till automatically.",
      ],
      roman: [
        "Promotions kholein.",
        "List mein campaign dhoondein.",
        "Us ka On/Off switch use karein — active campaign till par khud-ba-khud apply hota hai.",
      ],
      ur: [
        "Promotions کھولیں۔",
        "فہرست میں مہم تلاش کریں۔",
        "اس کا آن/آف سوئچ استعمال کریں — فعال مہم ٹل پر خود بخود لاگو ہوتی ہے۔",
      ],
    },
  },
};

const INTRO: Record<GuideLang, string> = {
  en: "I can't make changes myself — I'm here to guide you. Here's exactly how to do it:",
  roman:
    "Main khud kuch change nahi kar sakta — main sirf guide karne ke liye hoon. Is kaam ka mukammal tareeqa ye hai:",
  ur: "میں خود کچھ تبدیل نہیں کر سکتا — میں صرف رہنمائی کے لیے ہوں۔ یہ کام اس طرح کریں:",
};

/** The composed guidance answer for one topic, in the asker's
 *  language. `fact` is an optional read-only truth stated first
 *  (e.g. the item's current price, read from the canonical row). */
export function guidanceText(
  topicId: string,
  lang: GuideLang,
  fact?: string | null,
): string | null {
  const topic = GUIDE_TOPICS[topicId];
  if (!topic) return null;
  const steps = topic.steps[lang]
    .map((s, i) => `${i + 1}. ${s}`)
    .join("\n");
  return [INTRO[lang], fact ?? null, steps].filter(Boolean).join("\n");
}

/** The guide-only intro line alone (used when a mutation is asked
 *  for in words no parser recognises — the conversational layer
 *  still owes the user the honest boundary + the steps come from
 *  the knowledge base). */
export function guideOnlyIntro(lang: GuideLang): string {
  return INTRO[lang];
}

// ---------------------------------------------------------------------
// Imperative "delete / void" asks the action parser does not cover
// (there is deliberately no delete action in this POS's agent
// catalogue — items are switched off, orders are voided). Only
// IMPERATIVE shapes match: a how-to question ("how do I cancel an
// order?") is left to the knowledge path, which answers with the
// same steps.
// ---------------------------------------------------------------------

const HOWTO_MARKER =
  /\bhow\b|kesay|kaisay|kaise|tareeqa|طریقہ|کیسے/i;
const IMPERATIVE_MARKER =
  /\b(delete|remove|void)\b|kar do|kardo|kar dein|hata do|hatao|mita do|band kar do|ختم کر|حذف کر/i;

export function detectGuideTopic(question: string): string | null {
  const t = ` ${question.toLowerCase()} `;
  if (HOWTO_MARKER.test(t)) return null;
  if (!IMPERATIVE_MARKER.test(t)) return null;
  if (/\b(item|dish|menu)\b|آئٹم|ڈش/.test(t)) return "menu.delete_item";
  if (/\border\b|آرڈر/.test(t)) return "orders.void";
  return null;
}

// ---------------------------------------------------------------------
// Urdu-script topic recognition (staging fix, 19 Oct 2026).
//
// The staging drive proved the gap: EN + Roman Urdu asks reach the
// deterministic layers (command parser, bare hints, knowledge),
// but Urdu-script asks only had scattered keywords — a price how-to
// in Urdu script fell through to the small local model and came
// back as a refusal or gibberish, and a price command got a
// refusal instead of guidance. This detector is the Urdu-script
// counterpart of those layers for the GUIDE topics: a subject word
// AND an action verb must both be present (the same discipline as
// the parsers — a figure question like "اسٹاک کتنا بچا ہے؟" names
// a subject but no entry verb, so it never lands here). How-to
// shapes (کیسے / طریقہ) and imperative shapes (کر دو) both match:
// either way the answer is the topic's Urdu-script steps from
// GUIDE_TOPICS — never the model, never a refusal. Urdu script
// only; Latin text returns null untouched, so EN/Roman routing is
// exactly as before. Role gating stays with the caller (facts.ts),
// mirroring each action's own roles.
// ---------------------------------------------------------------------

const URDU_SCRIPT_RE = /[\u0600-\u06FF]/;

interface UrduTopicRule {
  topic: string;
  subject: RegExp;
  verb: RegExp;
}

const URDU_TOPIC_RULES: UrduTopicRule[] = [
  // Delete before availability: ہٹانا/حذف is the stronger signal.
  {
    topic: "menu.delete_item",
    subject: /آئٹم|ڈش|مینیو/,
    verb: /حذف|ہٹا|مٹا|ڈیلیٹ|ختم کر/,
  },
  // Price before add-item: "قیمت میں اضافہ" is a price ask even
  // though اضافہ is also an add verb.
  {
    topic: "menu.set_price",
    subject: /قیمت|دام/,
    verb: /بدل|تبدیل|سیٹ|رکھ|مقرر/,
  },
  {
    topic: "menu.add_item",
    subject: /آئٹم|ڈش|مینیو/,
    verb: /شامل|ایڈ|اضافہ|بنا(?!ی)|بنائیں/,
  },
  {
    topic: "menu.set_availability",
    subject: /آئٹم|ڈش|مینیو/,
    verb: /بند|چالو|آف|آن|دستیاب/,
  },
  {
    topic: "inventory.stock_in",
    subject: /اسٹاک|خام مال|انوینٹری/,
    verb: /انٹری|شامل|جمع|ڈال|خرید|منگوا|ریکارڈ/,
  },
  // Void before create: منسوخ is unambiguous.
  {
    topic: "orders.void",
    subject: /آرڈر/,
    verb: /منسوخ|کینسل|وائڈ|رد کر/,
  },
  {
    topic: "orders.create_simple",
    subject: /آرڈر/,
    // بنا/لگا but NOT their past-tense forms (بنایا، لگایا — "the
    // order WAS placed"), which belong to figure/status asks.
    verb: /بنا(?!ی)|بنائیں|لگا(?!ی)|لگائیں/,
  },
  {
    topic: "promotions.set_active",
    subject: /پروموشن|مہم|کیمپین|آفر/,
    verb: /بند|چالو|آف|آن|شروع|لگا/,
  },
  {
    topic: "settings.storefront_toggle",
    subject: /آن لائن|اسٹور فرنٹ|ویب اسٹور/,
    verb: /بند|چالو|آف|آن|کھول/,
  },
];

/** The guide topic an Urdu-script ask is about, or null. Covers
 *  every topic in GUIDE_TOPICS with the phrasings a Pakistani
 *  staff member actually types. */
export function detectUrduGuideTopic(question: string): string | null {
  if (!URDU_SCRIPT_RE.test(question)) return null;
  for (const rule of URDU_TOPIC_RULES) {
    if (rule.subject.test(question) && rule.verb.test(question)) {
      return rule.topic;
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// Latin-script how-to recognition (audit fix, Oct 2026 — M-2).
//
// The deterministic layers covered Latin-script IMPERATIVES (the
// action parser: "add item X, price 450") and bare hints ("price
// change karna hai"), and step 1d covered Urdu-script how-tos — but
// a Latin-script HOW-TO about adding a menu item fell through all
// of them to the knowledge paragraph: "menu item kasy add krty
// hain" and "menu item kaisay add karun?" came back as the ENGLISH
// knowledge text (byte-identical to the English answer, which
// itself was the paragraph instead of the numbered guide steps).
// This detector is the Latin counterpart of detectUrduGuideTopic
// for that one audited gap: a how-to marker AND a menu subject AND
// an add verb must all be present — the same subject+verb
// discipline, so figure questions and other topics are untouched.
// Scope is deliberately the add-item topic only: the other topics'
// Latin how-tos already route (price via the action layer) or were
// not part of the finding. Urdu script returns null untouched —
// step 1d owns it. Role gating stays with the caller, mirroring
// the topic's own roles, exactly like 1d.
// ---------------------------------------------------------------------

const LATIN_HOWTO_MARKER = /\bhow\b|kesay|kaisay|kaise|kasy|tareeqa/i;

export function detectLatinGuideTopic(question: string): string | null {
  if (URDU_SCRIPT_RE.test(question)) return null;
  const t = ` ${question.toLowerCase()} `;
  if (!LATIN_HOWTO_MARKER.test(t)) return null;
  // Adding a line to an ORDER is a different topic (orders) — the
  // add-item steps would send the asker to the wrong screen.
  if (/\bto (an?|the) (order|cart|bill)\b/.test(t)) return null;
  // Adding a CATEGORY/SECTION is menu organisation, not a new
  // item — unless an item/dish is itself the thing being added
  // ("add a new item in a category" stays an add-item ask).
  if (/\b(categor|section)/.test(t) && !/\b(item|dish)\b/.test(t)) return null;
  // A price-change HOW-TO is the price guide's — route it there
  // directly (the English "How do I change the price of a menu
  // item?" otherwise fell through to the knowledge paragraph:
  // the earlier layers only catch price IMPERATIVES and Roman
  // price phrasings). A figure question never reaches here — it
  // carries no change verb — and neither does "how do I CHECK
  // the price" (no change verb either).
  if (/\b(price|qeemat)\b/.test(t) && /\b(change|update|set|badal|tabdeel)\b/.test(t)) {
    return "menu.set_price";
  }
  if (
    /\b(menu|item|dish)\b/.test(t) &&
    /\b(add|shamil|create|include|naya|new)\b/.test(t)
  ) {
    return "menu.add_item";
  }
  return null;
}
