// Retail guidance topics — Asan for Cash & Carry (owner order,
// Dec 8 2026: the assistant must know the WHOLE software).
//
// One topic per retail screen/flow: what it is + numbered steps in
// en / Roman Urdu / Urdu script, naming the real English UI labels
// (the UI is English; the answer mirrors the asker's language).
// PURE module (no database, no model) so the wording is
// unit-testable; the server layer (lib/ai/retail-facts.ts) routes
// how-to / imperative / what-is asks here, figure asks to the
// figure intents, and anything unmatched to the honest fallback
// (menu pointer — never invented steps).
//
// Rules the topics are written under:
//   * Steps name screens/labels that EXIST in the live retail tree
//     at the base commit. A feature that is built but not live yet
//     gets NO topic until it ships (see REPORT.md checklist).
//   * No KKR / restaurant / bakery words anywhere — not in steps,
//     not in keywords, not in the menu labels.
//   * Every topic carries all three languages; the tests fail if
//     one is missing (parity with lib/ai/knowledge.ts).

export type GuideLang = "en" | "roman" | "ur";

export interface RetailGuideTopic {
  id: string;
  /** Where it lives in the menu (sidebar label + href) — also the
   *  honest fallback's pointer. */
  menu: { label: string; href: string };
  /** One line: what this screen/flow is for. */
  what: Record<GuideLang, string>;
  /** Numbered steps (without the numbers — the composer adds them). */
  steps: Record<GuideLang, string[]>;
  /** Match terms: English + Roman Urdu + Urdu script. Latin terms
   *  match on word boundaries; multi-word terms and Urdu-script
   *  terms match as substrings. */
  keywords: string[];
}

const INTRO: Record<GuideLang, string> = {
  en: "Here's exactly how to do it:",
  roman: "Is ka mukammal tareeqa ye hai:",
  ur: "یہ کام اس طرح کریں:",
};

export function retailGuidanceText(
  topic: RetailGuideTopic,
  _lang: GuideLang,
): string {
  // Cash & Carry English only: Roman Urdu/Urdu questions are
  // understood for matching, the answer is always simple English.
  const lang: GuideLang = "en";
  const steps = topic.steps[lang]
    .map((s, i) => `${i + 1}. ${s}`)
    .join("\n");
  return `${topic.what[lang]}\n${INTRO[lang]}\n${steps}`;
}

// ---------------------------------------------------------------------
// Detection — mirrors lib/ai/guidance.ts discipline: a subject word
// AND a question/action shape must both be present, so figure
// questions ("aaj ki sale kitni hai", "cheeni ka stock") never land
// here. Quantity patterns ("how much", "kitna") are figure asks
// even when they start with "how".
// ---------------------------------------------------------------------

const URDU_SCRIPT_RE = /[\u0600-\u06FF]/;

const HOWTO_MARKER =
  /\bhow\b|kesay|kaisay|kaise|kasy|tareeqa|kahan|kidhar|طریقہ|کیسے|کہاں/;
const WHATIS_MARKER =
  /\bwhat is\b|\bwhat does\b|\bwhat\'s\b|kya hai|kia hai|kya hota|کیا ہے|مطلب/;
const QUANTITY_MARKER =
  /\bhow (much|many)\b|kitna|kitni|kitne|total|کتی/;
const IMPERATIVE_MARKER =
  /\b(add|create|change|update|set|delete|remove|void|open|record|enter|start|close|give|make|do|run|print|send)\b|kar do|kardo|kar dein|karna hai|karun|karoon|batao|bataein|banao|banayen|badlo|badlein|kholo|kholein|کرو|کر دو|کریں|بتائیں|بنائیں|بدلیں|کھولیں|شامل کریں/;

function scoreTopic(question: string, topic: RetailGuideTopic): number {
  const t = ` ${question.toLowerCase()} `;
  let score = 0;
  for (const kw of topic.keywords) {
    const k = kw.toLowerCase();
    if (URDU_SCRIPT_RE.test(k)) {
      if (question.includes(k)) score += k.includes(" ") ? 3 : 2;
    } else if (k.includes(" ")) {
      if (t.includes(` ${k} `) || t.includes(` ${k}`)) score += 3;
    } else if (new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t)) {
      score += 1;
    }
  }
  return score;
}

function bestTopic(question: string): RetailGuideTopic | null {
  let best: RetailGuideTopic | null = null;
  let bestScore = 0;
  for (const topic of RETAIL_GUIDE_TOPICS) {
    const s = scoreTopic(question, topic);
    if (s > bestScore) {
      bestScore = s;
      best = topic;
    }
  }
  return bestScore > 0 ? best : null;
}

/** A how-to / imperative / what-is ask about a retail screen.
 *  Quantity questions never match (they are figure asks). */
export function detectRetailGuideTopic(
  question: string,
): RetailGuideTopic | null {
  const t = ` ${question.toLowerCase()} `;
  if (QUANTITY_MARKER.test(t)) return null;
  if (
    !HOWTO_MARKER.test(t) &&
    !WHATIS_MARKER.test(t) &&
    !IMPERATIVE_MARKER.test(t)
  ) {
    return null;
  }
  return bestTopic(question);
}

/** A bare subject typed alone ("day close", "GRN") — the user wants
 *  to know about that screen. Runs AFTER the figure intents, so
 *  "aaj ki sale" still answers with the figure, not the guide. */
export function detectRetailGuideTopicBare(
  question: string,
): RetailGuideTopic | null {
  return bestTopic(question);
}

/** The closest menu location for the honest fallback — the best
 *  keyword match, or null when nothing in the software matches. */
export function findRetailMenuHint(
  question: string,
): { label: string; href: string } | null {
  const topic = bestTopic(question);
  return topic ? topic.menu : null;
}

// ---------------------------------------------------------------------
// Topics — counter first (the most-asked surface), then products,
// stock, customers/suppliers, reports, branches, payroll, settings,
// day close and the rest. Order matters for ties: the more specific
// screen wins over the general one.
// ---------------------------------------------------------------------

export const RETAIL_GUIDE_TOPICS: RetailGuideTopic[] = [
  {
    id: "counter.make_sale",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "The counter (Sale And Return) is where every bill is made.",
      roman: "Counter (Sale And Return) woh jagah hai jahan har bill banta hai.",
      ur: "کاؤنٹر (Sale And Return) وہ جگہ ہے جہاں ہر بل بنتا ہے۔",
    },
    steps: {
      en: [
        "Open Sale And Return from the sidebar.",
        "Type the item name or code in the search bar (or scan the barcode), then press Enter — the item is added to the bill.",
        "Type the quantity first if you want more than 1, then search and press Enter.",
        "Check the bill total, then press End (Pay) and take the payment.",
      ],
      roman: [
        "Sidebar se Sale And Return kholein.",
        "Search bar mein item ka naam ya code likhein (ya barcode scan karein), phir Enter dabayein — item bill mein add ho jayega.",
        "Agar 1 se zyada chahiye to pehle quantity likhein, phir search karke Enter dabayein.",
        "Bill ka total check karein, phir End (Pay) dabayein aur payment lein.",
      ],
      ur: [
        "سائیڈبار سے Sale And Return کھولیں۔",
        "سرچ بار میں آئٹم کا نام یا کوڈ لکھیں (یا بارکوڈ اسکین کریں)، پھر Enter دبائیں — آئٹم بل میں شامل ہو جائے گا۔",
        "اگر 1 سے زیادہ چاہیے تو پہلے مقدار لکھیں، پھر سرچ کر کے Enter دبائیں۔",
        "بل کا کل چیک کریں، پھر End (Pay) دبائیں اور ادائیگی لیں۔",
      ],
    },
    keywords: [
      "make a sale", "complete a sale", "create a bill", "new bill", "sale karna",
      "bill banana", "bill banao", "sale kaise", "bill kaise", "بل بنانا", "سیل کرنا",
      "counter", "sale and return", "کاؤنٹر",
    ],
  },
  {
    id: "counter.pay",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Pay (End key) finishes the bill — cash, card, split payment, partial payment or credit.",
      roman: "Pay (End key) bill mukammal karta hai — cash, card, split payment, partial payment ya credit.",
      ur: "Pay (End key) بل مکمل کرتا ہے — کیش، کارڈ، سپلٹ پیمنٹ، جزوی ادائیگی یا ادھار۔",
    },
    steps: {
      en: [
        "On the counter, press End (or the Pay button) when the bill is ready.",
        "Pick the payment method: Cash, Card, or Split (F1 cycles the payment mode).",
        "Type the cash received in Cash Paid — the change is shown at once.",
        "For a credit sale, attach the customer first and keep Allowed ON; the balance goes to their khata.",
        "Press Enter to finish — the bill prints and a new bill starts.",
      ],
      roman: [
        "Counter par bill tayyar ho to End (ya Pay button) dabayein.",
        "Payment method chunein: Cash, Card, ya Split (F1 se payment mode badalta hai).",
        "Cash Paid mein mili hui raqam likhein — baqaya foran nazar aayega.",
        "Credit sale ke liye pehle customer attach karein aur Allowed ON rakhein; balance us ke khata mein jayega.",
        "Enter dabayein — bill print hoga aur naya bill shuru ho jayega.",
      ],
      ur: [
        "کاؤنٹر پر بل تیار ہو تو End (یا Pay بٹن) دبائیں۔",
        "ادائیگی کا طریقہ چنیں: Cash، Card، یا Split (F1 سے ادائیگی کا طریقہ بدلتا ہے)۔",
        "Cash Paid میں ملی ہوئی رقم لکھیں — بقایا فوراً نظر آئے گا۔",
        "ادھار سیل کے لیے پہلے کسٹمر منسلک کریں اور Allowed ON رکھیں؛ بیلنس اس کے کھاتے میں جائے گا۔",
        "Enter دبائیں — بل پرنٹ ہوگا اور نیا بل شروع ہو جائے گا۔",
      ],
    },
    keywords: [
      "pay", "payment", "end key", "cash paid", "split payment", "partial payment",
      "credit sale", "payment method", "pay karna", "payment karna", "ادائیگی", "پے کرنا",
    ],
  },
  {
    id: "counter.shortcuts",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Counter shortcut keys — the fast way to work the till.",
      roman: "Counter ke shortcut keys — till par tez kaam karne ka tareeqa.",
      ur: "کاؤنٹر کے شارٹ کٹ کیز — ٹل پر تیز کام کرنے کا طریقہ۔",
    },
    steps: {
      en: [
        "F1 cycles the payment mode. F3 opens the Product List. F6 shows the cost figure. F7 switches Retail and Wholesale. F8 shows the profit figure. F9 opens Recent Bills.",
        "End is Pay. Alt+G holds the bill. Alt+T retrieves a held bill. Alt+R opens a return.",
        "Plus (+) moves focus between search and entry quantity. Page Up deletes the last line. Home opens the serial-delete popup.",
        "Slash (/) moves to the Receipt Disc Rs field, then to Cash Paid. Up/Down arrows move the selected line. Esc closes the topmost popup.",
      ],
      roman: [
        "F1 se payment mode badalta hai. F3 se Product List khulti hai. F6 se cost figure nazar aata hai. F7 se Retail aur Wholesale badalta hai. F8 se profit figure nazar aata hai. F9 se Recent Bills khulte hain.",
        "End Pay hai. Alt+G se bill hold hota hai. Alt+T se held bill wapas aata hai. Alt+R se return khulta hai.",
        "Plus (+) se focus search aur entry quantity ke darmiyan badalta hai. Page Up se aakhri line delete hoti hai. Home se serial-delete popup khulta hai.",
        "Slash (/) Receipt Disc Rs field phir Cash Paid par le jata hai. Up/Down arrow se selected line badalti hai. Esc se upar wala popup band hota hai.",
      ],
      ur: [
        "F1 سے ادائیگی کا طریقہ بدلتا ہے۔ F3 سے Product List کھلتی ہے۔ F6 سے قیمتِ خرید نظر آتی ہے۔ F7 سے Retail اور Wholesale بدلتا ہے۔ F8 سے منافع نظر آتا ہے۔ F9 سے Recent Bills کھلتے ہیں۔",
        "End Pay ہے۔ Alt+G سے بل ہولڈ ہوتا ہے۔ Alt+T سے ہولڈ بل واپس آتا ہے۔ Alt+R سے واپسی کھلتی ہے۔",
        "Plus (+) سے فوکس سرچ اور انٹری مقدار کے درمیان بدلتا ہے۔ Page Up سے آخری لائن حذف ہوتی ہے۔ Home سے سیریل ڈیلیٹ پاپ اپ کھلتا ہے۔",
        "Slash (/) Receipt Disc Rs فیلڈ پھر Cash Paid پر لے جاتا ہے۔ Up/Down تیر سے منتخب لائن بدلتی ہے۔ Esc سے اوپر والا پاپ اپ بند ہوتا ہے۔",
      ],
    },
    keywords: [
      "shortcut", "shortcut key", "function key", "f1", "f3", "f6", "f7", "f8", "f9",
      "end key", "keyboard", "shortcut keys", "شارٹ کٹ", "کی بورڈ",
    ],
  },
  {
    id: "counter.hold_retrieve",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Hold keeps an unfinished bill aside so you can serve the next customer, then retrieve it.",
      roman: "Hold adhoora bill side par rakh deta hai taake agla customer serve ho, phir wapas la sakte hain.",
      ur: "Hold ادھورا بل ایک طرف رکھ دیتا ہے تاکہ اگلا گاہک سنبھالا جا سکے، پھر واپس لایا جا سکتا ہے۔",
    },
    steps: {
      en: [
        "On the counter, press Alt+G (or the Hold button) — the bill is held and the counter clears for the next bill.",
        "To bring it back, press Alt+T (Retrieve) and pick the held bill from the list.",
        "The held bill comes back exactly as it was — items, customer and discounts included.",
      ],
      roman: [
        "Counter par Alt+G (ya Hold button) dabayein — bill hold ho jayega aur counter agle bill ke liye saaf ho jayega.",
        "Wapas lane ke liye Alt+T (Retrieve) dabayein aur list se held bill chunein.",
        "Held bill bilkul waisa hi wapas aayega — items, customer aur discounts ke sath.",
      ],
      ur: [
        "کاؤنٹر پر Alt+G (یا Hold بٹن) دبائیں — بل ہولڈ ہو جائے گا اور کاؤنٹر اگلے بل کے لیے صاف ہو جائے گا۔",
        "واپس لانے کے لیے Alt+T (Retrieve) دبائیں اور فہرست سے ہولڈ بل چنیں۔",
        "ہولڈ بل بالکل ویسا ہی واپس آئے گا — آئٹمز، کسٹمر اور ڈسکاؤنٹس سمیت۔",
      ],
    },
    keywords: [
      "hold", "hold bill", "retrieve", "held bill", "hold karna", "bill hold",
      "ہولڈ", "بل روکنا",
    ],
  },
  {
    id: "counter.return_item",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Returns take items back from a customer — the refund is the net price they actually paid.",
      roman: "Return mein customer se item wapas liya jata hai — refund wohi net price hoti hai jo us ne asal mein ada ki thi.",
      ur: "واپسی میں گاہک سے آئٹم واپس لیا جاتا ہے — رقم کی واپسی وہی خالص قیمت ہوتی ہے جو اس نے اصل میں ادا کی تھی۔",
    },
    steps: {
      en: [
        "On the counter, press Alt+R (or open Return) and pick the bill to return from.",
        "Choose the item and the quantity to return, and give the reason (reason is required).",
        "Minus-quantity lines work too: type a minus quantity on a bill line and it becomes a return line.",
        "Finish the bill — the refund is the net paid price per line, and the stock goes back.",
      ],
      roman: [
        "Counter par Alt+R (ya Return) dabayein aur woh bill chunein jis se return karna hai.",
        "Item aur quantity chunein, aur wajah likhein (wajah lazmi hai).",
        "Minus-quantity lines bhi chalti hain: bill line par minus quantity likhein to wo return line ban jati hai.",
        "Bill mukammal karein — refund har line ki net ada shuda price hogi, aur stock wapas aa jayega.",
      ],
      ur: [
        "کاؤنٹر پر Alt+R (یا Return) دبائیں اور وہ بل چنیں جس سے واپسی کرنی ہے۔",
        "آئٹم اور مقدار چنیں، اور وجہ لکھیں (وجہ لازمی ہے)۔",
        "منفی مقدار والی لائنیں بھی چلتی ہیں: بل لائن پر منفی مقدار لکھیں تو وہ واپسی کی لائن بن جاتی ہے۔",
        "بل مکمل کریں — رقم کی واپسی ہر لائن کی خالص ادا شدہ قیمت ہوگی، اور اسٹاک واپس آ جائے گا۔",
      ],
    },
    keywords: [
      "return", "return item", "refund", "return karna", "wapas", "wapsi",
      "واپسی", "ریفنڈ", "واپس کرنا",
    ],
  },
  {
    id: "counter.discount",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Discounts on a bill: line discount, receipt discount, and the product's Default Discount.",
      roman: "Bill par discounts: line discount, receipt discount, aur product ka Default Discount.",
      ur: "بل پر ڈسکاؤنٹس: لائن ڈسکاؤنٹ، رسید ڈسکاؤنٹ، اور پروڈکٹ کا Default Discount۔",
    },
    steps: {
      en: [
        "Line discount: type an amount in the Disc column of a bill line (Rs amount).",
        "Receipt discount: press Slash (/) to reach the Receipt Disc Rs field and type the amount — the percent discount applies on the NET total, after line discounts.",
        "Default Discount comes from the product itself (set on the product form) and applies automatically on every sale.",
        "Percentage discounts only apply when % Age Allowed is ON for the bill.",
      ],
      roman: [
        "Line discount: bill line ke Disc column mein raqam likhein (Rs amount).",
        "Receipt discount: Slash (/) dabakar Receipt Disc Rs field par jayein aur raqam likhein — percent discount NET total par lagta hai, line discounts ke baad.",
        "Default Discount product se aata hai (product form par set hota hai) aur har sale par khud-ba-khud lagta hai.",
        "Percentage discounts sirf tab lagte hain jab bill par % Age Allowed ON ho.",
      ],
      ur: [
        "لائن ڈسکاؤنٹ: بل لائن کے Disc کالم میں رقم لکھیں (روپے کی رقم)۔",
        "رسید ڈسکاؤنٹ: Slash (/) دبا کر Receipt Disc Rs فیلڈ پر جائیں اور رقم لکھیں — فیصد ڈسکاؤنٹ NET کل پر لگتا ہے، لائن ڈسکاؤنٹس کے بعد۔",
        "Default Discount پروڈکٹ سے آتا ہے (پروڈکٹ فارم پر سیٹ ہوتا ہے) اور ہر سیل پر خود بخود لگتا ہے۔",
        "فیصد ڈسکاؤنٹس صرف تب لگتے ہیں جب بل پر % Age Allowed ON ہو۔",
      ],
    },
    keywords: [
      "discount", "disc", "receipt discount", "line discount", "default discount",
      "discount dena", "discount karna", "ڈسکاؤنٹ", "رعایت",
    ],
  },
  {
    id: "counter.customer",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Attach a customer to a bill so the sale goes on their khata, or add a new customer from the counter.",
      roman: "Bill par customer attach karein taake sale us ke khata mein jaye, ya counter se naya customer add karein.",
      ur: "بل پر کسٹمر منسلک کریں تاکہ سیل اس کے کھاتے میں جائے، یا کاؤنٹر سے نیا کسٹمر شامل کریں۔",
    },
    steps: {
      en: [
        "On the counter, press F4 to reach the customer field, then type the name or phone.",
        "Pick the customer from the list — their khata balance (Prev. Bal) shows in the header.",
        "To add a new customer, press F4 again and use Add customer.",
        "Without a customer the bill is for Walking Customer, and credit is not available.",
      ],
      roman: [
        "Counter par F4 dabakar customer field par jayein, phir naam ya phone likhein.",
        "List se customer chunein — un ka khata balance (Prev. Bal) header mein nazar aayega.",
        "Naya customer add karne ke liye F4 dobara dabayein aur Add customer use karein.",
        "Customer ke baghair bill Walking Customer ka hota hai, aur credit nahi milta.",
      ],
      ur: [
        "کاؤنٹر پر F4 دبا کر کسٹمر فیلڈ پر جائیں، پھر نام یا فون لکھیں۔",
        "فہرست سے کسٹمر چنیں — ان کا کھاتہ بیلنس (Prev. Bal) ہیڈر میں نظر آئے گا۔",
        "نیا کسٹمر شامل کرنے کے لیے F4 دوبارہ دبائیں اور Add customer استعمال کریں۔",
        "کسٹمر کے بغیر بل Walking Customer کا ہوتا ہے، اور ادھار نہیں ملتا۔",
      ],
    },
    keywords: [
      "customer", "attach customer", "add customer", "walking customer", "customer attach",
      "customer add", "کسٹمر", "گاہک",
    ],
  },
  {
    id: "counter.wholesale",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Wholesale mode sells at the wholesale price — the cashier types the price, it is never saved back.",
      roman: "Wholesale mode mein wholesale price par sale hoti hai — cashier price type karta hai, wo save nahi hoti.",
      ur: "Wholesale موڈ میں تھوک قیمت پر سیل ہوتی ہے — کیشیئر قیمت ٹائپ کرتا ہے، وہ محفوظ نہیں ہوتی۔",
    },
    steps: {
      en: [
        "On the counter, press F7 to switch between Retail and Wholesale (the Wholesale button turns red when active).",
        "In Wholesale, type the price for the item — the product has one price, the wholesale price starts empty.",
        "Press F7 again to go back to Retail.",
      ],
      roman: [
        "Counter par F7 dabakar Retail aur Wholesale ke darmiyan badlein (Wholesale button active ho to laal ho jata hai).",
        "Wholesale mein item ki price type karein — product ki aik price hoti hai, wholesale price khaali se shuru hoti hai.",
        "Wapas Retail par jane ke liye F7 dobara dabayein.",
      ],
      ur: [
        "کاؤنٹر پر F7 دبا کر Retail اور Wholesale کے درمیان بدلیں (Wholesale بٹن فعال ہو تو سرخ ہو جاتا ہے)۔",
        "Wholesale میں آئٹم کی قیمت ٹائپ کریں — پروڈکٹ کی ایک قیمت ہوتی ہے، تھوک قیمت خالی سے شروع ہوتی ہے۔",
        "واپس Retail پر جانے کے لیے F7 دوبارہ دبائیں۔",
      ],
    },
    keywords: [
      "wholesale", "wholesale price", "wholesale mode", "thok", "تھوک",
    ],
  },
  {
    id: "counter.recent_bills",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Recent Bills shows today's bills — open one to reprint it, check it, or void it.",
      roman: "Recent Bills mein aaj ke bills nazar aate hain — kisi ko khol kar dobara print karein, check karein, ya void karein.",
      ur: "Recent Bills میں آج کے بل نظر آتے ہیں — کسی کو کھول کر دوبارہ پرنٹ کریں، چیک کریں، یا منسوخ کریں۔",
    },
    steps: {
      en: [
        "On the counter, press F9 to open Recent Bills.",
        "Pick a bill to see its items, total and payment.",
        "Use Print to reprint it. Void needs a reason and a supervisor password.",
        "Bill Search (from the Sales screen) finds older bills by number, customer or date.",
      ],
      roman: [
        "Counter par F9 dabakar Recent Bills kholein.",
        "Bill chunein to us ke items, total aur payment nazar aayenge.",
        "Dobara print ke liye Print dabayein. Void ke liye wajah aur supervisor password chahiye.",
        "Bill Search (Sales screen se) purane bills number, customer ya date se dhoondta hai.",
      ],
      ur: [
        "کاؤنٹر پر F9 دبا کر Recent Bills کھولیں۔",
        "بل چنیں تو اس کے آئٹمز، کل اور ادائیگی نظر آئے گی۔",
        "دوبارہ پرنٹ کے لیے Print دبائیں۔ منسوخی کے لیے وجہ اور سپروائزر پاس ورڈ چاہیے۔",
        "Bill Search (Sales اسکرین سے) پرانے بل نمبر، کسٹمر یا تاریخ سے ڈھونڈتا ہے۔",
      ],
    },
    keywords: [
      "recent bills", "old bill", "reprint", "bill search", "void bill",
      "purana bill", "bill dobara", "پرانا بل",
    ],
  },
  {
    id: "counter.check_price",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Check Price (F3 Product List) looks up any product's price and stock without starting a bill.",
      roman: "Check Price (F3 Product List) kisi bhi product ki price aur stock dekhta hai, bill shuru kiye baghair.",
      ur: "Check Price (F3 Product List) کسی بھی پروڈکٹ کی قیمت اور اسٹاک دیکھتا ہے، بل شروع کیے بغیر۔",
    },
    steps: {
      en: [
        "On the counter, press F3 to open the Product List popup.",
        "Type the name or code — the price shown is net of the Default Discount.",
        "Pick the item to add it to the bill, or press Esc to close without adding.",
      ],
      roman: [
        "Counter par F3 dabakar Product List popup kholein.",
        "Naam ya code likhein — jo price nazar aayegi wo Default Discount ke baad ki net price hogi.",
        "Item chunein to wo bill mein add ho jayega, ya Esc dabakar baghair add kiye band kar dein.",
      ],
      ur: [
        "کاؤنٹر پر F3 دبا کر Product List پاپ اپ کھولیں۔",
        "نام یا کوڈ لکھیں — جو قیمت نظر آئے گی وہ Default Discount کے بعد کی خالص قیمت ہوگی۔",
        "آئٹم چنیں تو وہ بل میں شامل ہو جائے گا، یا Esc دبا کر بغیر شامل کیے بند کر دیں۔",
      ],
    },
    keywords: [
      "check price", "product list", "price check", "price dekhna", "price maloom",
      "قیمت چیک", "قیمت دیکھنا",
    ],
  },
  {
    id: "counter.offline",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "If the internet goes down, the counter keeps selling — bills are queued on the device and sent when the net returns.",
      roman: "Agar internet band ho jaye to counter bechta rehta hai — bills device par queue hote hain aur net aate hi bhej diye jate hain.",
      ur: "اگر انٹرنیٹ بند ہو جائے تو کاؤنٹر بیچتا رہتا ہے — بل ڈیوائس پر قطار میں لگتے ہیں اور نیٹ آتے ہی بھیج دیے جاتے ہیں۔",
    },
    steps: {
      en: [
        "Keep selling normally — the counter screen stays open with no signal.",
        "Bills completed offline are queued on this device (nothing is lost).",
        "When Wi-Fi returns, the counter connects by itself and the queued bills are sent.",
        "A duplicate bill is never punched twice — the guard drops the repeat on sync.",
      ],
      roman: [
        "Aam tareeqe se bechte rahein — counter screen baghair signal ke bhi khuli rehti hai.",
        "Offline mukammal hone wale bills is device par queue hote hain (kuch zaya nahi hota).",
        "Wi-Fi wapas aate hi counter khud connect ho jata hai aur queued bills bhej diye jate hain.",
        "Duplicate bill dobara nahi banta — sync par repeat khud khatam ho jata hai.",
      ],
      ur: [
        "عام طریقے سے بیچتے رہیں — کاؤنٹر اسکرین بغیر سگنل کے بھی کھلی رہتی ہے۔",
        "آف لائن مکمل ہونے والے بل اس ڈیوائس پر قطار میں لگتے ہیں (کچھ ضائع نہیں ہوتا)۔",
        "وائی فائی واپس آتے ہی کاؤنٹر خود جڑ جاتا ہے اور قطار والے بل بھیج دیے جاتے ہیں۔",
        "ڈپلیکیٹ بل دوبارہ نہیں بنتا — سنک پر دہرایا ہوا خود ختم ہو جاتا ہے۔",
      ],
    },
    keywords: [
      "offline", "no internet", "no signal", "internet band", "net nahi",
      "آف لائن", "انٹرنیٹ بند",
    ],
  },
  {
    id: "counter.printer",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "\"Printer not connected\" means the slip could not go to the receipt printer, so the browser print dialog opened instead — the bill itself is saved, nothing is lost.",
      roman: "\"Printer not connected\" ka matlab hai slip receipt printer par nahi ja saki, is liye browser print dialog khul gaya hai — bill save hai, kuch zaya nahi hua.",
      ur: "\"Printer not connected\" کا مطلب ہے پرچی رسید پرنٹر پر نہیں جا سکی، اس لیے براؤزر پرنٹ ڈائیلاگ کھل گیا ہے — بل محفوظ ہے، کچھ ضائع نہیں ہوا۔",
    },
    steps: {
      en: [
        "Print from the browser dialog that opened — the slip prints from there.",
        "Check the receipt printer is switched on and connected to the till.",
        "If it keeps happening, tell the owner — the till PC's printer link needs checking.",
        "Reprint any bill later from Recent Bills (F9) — open the bill and press Print.",
      ],
      roman: [
        "Jo browser dialog khula hai us se print karein — slip wahin se print hogi.",
        "Check karein receipt printer on hai aur till se connected hai.",
        "Agar baar baar ho to owner ko batayein — till PC ka printer link check karna hoga.",
        "Kisi bhi bill ko baad mein Recent Bills (F9) se dobara print karein — bill khol kar Print dabayein.",
      ],
      ur: [
        "جو براؤزر ڈائیلاگ کھلا ہے اس سے پرنٹ کریں — پرچی وہیں سے پرنٹ ہوگی۔",
        "چیک کریں رسید پرنٹر آن ہے اور ٹل سے جڑا ہے۔",
        "اگر بار بار ہو تو مالک کو بتائیں — ٹل پی سی کا پرنٹر لنک چیک کرنا ہوگا۔",
        "کسی بھی بل کو بعد میں Recent Bills (F9) سے دوبارہ پرنٹ کریں — بل کھول کر Print دبائیں۔",
      ],
    },
    keywords: [
      "printer", "printer not connected", "print nahi", "slip nahi",
      "print problem", "printer issue", "پرنٹر",
    ],
  },
  {
    id: "products.add",
    menu: { label: "Product Definition", href: "/retail/products" },
    what: {
      en: "Product Definition is where products are added — name, code, price and stock unit.",
      roman: "Product Definition woh jagah hai jahan products add hote hain — naam, code, price aur stock unit.",
      ur: "Product Definition وہ جگہ ہے جہاں پروڈکٹس شامل ہوتے ہیں — نام، کوڈ، قیمت اور اسٹاک یونٹ۔",
    },
    steps: {
      en: [
        "Open Product Definition from the sidebar and press Add product.",
        "Fill the name, code (SKU/barcode), category and price. Enter moves to the next field.",
        "Set the Default Discount (Rs or %) if this product always sells cheaper — it applies on every bill automatically.",
        "Save — the product appears on the counter and in the Products list right away.",
      ],
      roman: [
        "Sidebar se Product Definition kholein aur Add product dabayein.",
        "Naam, code (SKU/barcode), category aur price bharein. Enter se agle field par jate hain.",
        "Default Discount (Rs ya %) set karein agar ye product hamesha sasta bikta hai — ye har bill par khud-ba-khud lagta hai.",
        "Save karein — product foran counter aur Products list mein aa jayega.",
      ],
      ur: [
        "سائیڈبار سے Product Definition کھولیں اور Add product دبائیں۔",
        "نام، کوڈ (SKU/barcode)، کیٹیگری اور قیمت بھریں۔ Enter سے اگلے فیلڈ پر جاتے ہیں۔",
        "Default Discount (روپے یا ٪) سیٹ کریں اگر یہ پروڈکٹ ہمیشہ سستا بکتا ہے — یہ ہر بل پر خود بخود لگتا ہے۔",
        "محفوظ کریں — پروڈکٹ فوراً کاؤنٹر اور Products فہرست میں آ جائے گا۔",
      ],
    },
    keywords: [
      "add product", "new product", "naya product", "product kaise",
      "create product", "product add", "product banana",
      "product add karna", "نیا پروڈکٹ", "پروڈکٹ شامل",
    ],
  },
  {
    id: "products.edit_price",
    menu: { label: "Product Price", href: "/retail/prices" },
    what: {
      en: "Product Price changes a product's selling price — from the product form or the Prices screen.",
      roman: "Product Price se product ki selling price badalti hai — product form se ya Prices screen se.",
      ur: "Product Price سے پروڈکٹ کی فروخت کی قیمت بدلتی ہے — پروڈکٹ فارم سے یا Prices اسکرین سے۔",
    },
    steps: {
      en: [
        "Open Product Price from the sidebar, find the product and open it.",
        "Type the new retail price and save. The price change is recorded in Price Change History.",
        "The price on old bills never changes — only new bills use the new price.",
        "Branch prices are separate: use Branch Prices when one branch sells the same item at a different price.",
      ],
      roman: [
        "Sidebar se Product Price kholein, product dhoondein aur kholein.",
        "Nayi retail price likhein aur save karein. Price ki tabdeeli Price Change History mein record hoti hai.",
        "Purane bills ki price kabhi nahi badalti — sirf naye bills mein nayi price lagti hai.",
        "Branch prices alag hain: jab aik branch mein wohi item mukhtalif price par bikta ho to Branch Prices use karein.",
      ],
      ur: [
        "سائیڈبار سے Product Price کھولیں، پروڈکٹ ڈھونڈیں اور کھولیں۔",
        "نئی retail قیمت لکھیں اور محفوظ کریں۔ قیمت کی تبدیلی Price Change History میں ریکارڈ ہوتی ہے۔",
        "پرانے بلوں کی قیمت کبھی نہیں بدلتی — صرف نئے بلوں میں نئی قیمت لگتی ہے۔",
        "برانچ کی قیمتیں الگ ہیں: جب ایک برانچ میں وہی آئٹم مختلف قیمت پر بکتا ہو تو Branch Prices استعمال کریں۔",
      ],
    },
    keywords: [
      "change price", "set price", "price change", "edit price", "product price",
      "price badalna", "qeemat badalna", "price update", "قیمت بدلنا",
    ],
  },
  {
    id: "products.list",
    menu: { label: "Product Definition", href: "/retail/products" },
    what: {
      en: "The Products list shows every product with its price, stock and category — filter by category or search by name, code or phone.",
      roman: "Products list mein har product nazar aata hai — price, stock aur category ke sath. Category se filter karein ya naam, code se search karein.",
      ur: "Products فہرست میں ہر پروڈکٹ نظر آتا ہے — قیمت، اسٹاک اور کیٹیگری کے ساتھ۔ کیٹیگری سے فلٹر کریں یا نام، کوڈ سے تلاش کریں۔",
    },
    steps: {
      en: [
        "Open Product Definition from the sidebar.",
        "Use the category chips at the top (All + counts) or the search box to find a product.",
        "Open a product to see its detail, edit it, or check its price history.",
      ],
      roman: [
        "Sidebar se Product Definition kholein.",
        "Upar wale category chips (All + counts) ya search box se product dhoondein.",
        "Product khol kar us ki detail dekhein, edit karein, ya price history check karein.",
      ],
      ur: [
        "سائیڈبار سے Product Definition کھولیں۔",
        "اوپر والے کیٹیگری چپس (All + counts) یا سرچ باکس سے پروڈکٹ ڈھونڈیں۔",
        "پروڈکٹ کھول کر اس کی تفصیل دیکھیں، ایڈٹ کریں، یا قیمت کی تاریخ چیک کریں۔",
      ],
    },
    keywords: [
      "products list", "product list", "all products", "find product", "search product",
      "products dekhna", "پروڈکٹس لسٹ",
    ],
  },
  {
    id: "products.categories",
    menu: { label: "Categories", href: "/retail/categories" },
    what: {
      en: "Categories group products (Rice, Oil, Tea…) so the counter, stock and reports can filter by them.",
      roman: "Categories products ko group karti hain (Rice, Oil, Tea…) taake counter, stock aur reports un se filter ho sakein.",
      ur: "Categories پروڈکٹس کو گروپ کرتی ہیں (Rice, Oil, Tea…) تاکہ کاؤنٹر، اسٹاک اور رپورٹس ان سے فلٹر ہو سکیں۔",
    },
    steps: {
      en: [
        "Open Categories from the sidebar.",
        "Press Add to create a category, or open one to rename it.",
        "Assign products to the category from the product form.",
      ],
      roman: [
        "Sidebar se Categories kholein.",
        "Add dabakar nayi category banayein, ya kisi ko khol kar rename karein.",
        "Product form se products ko category mein daalein.",
      ],
      ur: [
        "سائیڈبار سے Categories کھولیں۔",
        "Add دبا کر نئی کیٹیگری بنائیں، یا کسی کو کھول کر نام بدلیں۔",
        "پروڈکٹ فارم سے پروڈکٹس کو کیٹیگری میں ڈالیں۔",
      ],
    },
    keywords: [
      "category", "categories", "category add", "category banana", "کیٹیگری",
    ],
  },
  {
    id: "products.promotion",
    menu: { label: "Promotion", href: "/retail/schemes" },
    what: {
      en: "Promotion holds every automatic offer: a product's Default Discount (flat Rs or percent), Buy X Get Y free (one item or a whole category, cheapest free), Happy Hours (percent or Rs off inside set days and hours), bundles and percent/flat offers — on one item, a category or the whole bill, for all branches or one branch. The biggest saving wins on each item; schemes never stack.",
      roman: "Promotion (Default Discount) product ki apni mustaqil discount hai — flat Rs ya percent off, har sale par khud-ba-khud lagti hai.",
      ur: "Promotion (Default Discount) پروڈکٹ کی اپنی مستقل ڈسکاؤنٹ ہے — فلیٹ روپے یا فیصد، ہر سیل پر خود بخود لگتی ہے۔",
    },
    steps: {
      en: [
        "Open Promotion from the sidebar to see all discount schemes.",
        "To set one, open the product form and fill Default Discount (Rs or %) — or set it from the Dead Stock list for slow items.",
        "Clear it (or set 0) to switch the discount off.",
        "The counter, Check Price, product list and slips all show the net price after this discount.",
        "For Buy X Get Y or Happy Hours, open Promotion, pick the type, choose item/category/whole bill, set the quantities or days and hours, and create — the counter applies it automatically and shows a Happy Hours sign while it is live.",
      ],
      roman: [
        "Sidebar se Promotion khol kar saari discount schemes dekhein.",
        "Set karne ke liye product form khol kar Default Discount (Rs ya %) bharein — ya slow items ke liye Dead Stock list se set karein.",
        "Band karne ke liye clear karein (ya 0 likhein).",
        "Counter, Check Price, product list aur slips par is discount ke baad ki net price nazar aati hai.",
      ],
      ur: [
        "سائیڈبار سے Promotion کھول کر ساری ڈسکاؤنٹ اسکیمیں دیکھیں۔",
        "سیٹ کرنے کے لیے پروڈکٹ فارم کھول کر Default Discount (روپے یا ٪) بھریں — یا سست آئٹمز کے لیے Dead Stock فہرست سے سیٹ کریں۔",
        "بند کرنے کے لیے صاف کریں (یا 0 لکھیں)۔",
        "کاؤنٹر، Check Price، پروڈکٹ فہرست اور پرچیوں پر اس ڈسکاؤنٹ کے بعد کی خالص قیمت نظر آتی ہے۔",
      ],
    },
    keywords: [
      "promotion", "scheme", "default discount", "discount scheme", "offer",
      "buy one get one", "buy 2 get 1", "happy hours", "free item",
      "پروموشن", "اسکیم", "آفر",
    ],
  },
  {
    id: "products.branch_prices",
    menu: { label: "Branch Prices", href: "/retail/branch-prices" },
    what: {
      en: "Branch Prices override a product's price in one branch only — the other branch keeps the normal price.",
      roman: "Branch Prices se product ki price sirf aik branch mein badalti hai — doosri branch mein normal price rehti hai.",
      ur: "Branch Prices سے پروڈکٹ کی قیمت صرف ایک برانچ میں بدلتی ہے — دوسری برانچ میں عام قیمت رہتی ہے۔",
    },
    steps: {
      en: [
        "Open Branch Prices from the sidebar (owner only).",
        "Pick the branch, find the product and type its price for that branch.",
        "Save — only that branch sells at the new price.",
      ],
      roman: [
        "Sidebar se Branch Prices kholein (sirf owner).",
        "Branch chunein, product dhoondein aur us branch ke liye price likhein.",
        "Save karein — sirf wohi branch nayi price par bechegi.",
      ],
      ur: [
        "سائیڈبار سے Branch Prices کھولیں (صرف مالک)۔",
        "برانچ چنیں، پروڈکٹ ڈھونڈیں اور اس برانچ کے لیے قیمت لکھیں۔",
        "محفوظ کریں — صرف وہی برانچ نئی قیمت پر بیچے گی۔",
      ],
    },
    keywords: [
      "branch price", "branch prices", "branch ki price", "برانچ قیمت",
    ],
  },
  {
    id: "products.labels",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Print Labels prints shelf labels for products — name and price, net of the Default Discount.",
      roman: "Print Labels se products ke shelf labels print hote hain — naam aur price, Default Discount ke baad ki net price.",
      ur: "Print Labels سے پروڈکٹس کے شیلف لیبل پرنٹ ہوتے ہیں — نام اور قیمت، Default Discount کے بعد کی خالص قیمت۔",
    },
    steps: {
      en: [
        "Open Stock, then Print Labels from the tools strip.",
        "Pick the products (or a category) and print.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Print Labels dabayein.",
        "Products (ya category) chunein aur print karein.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Print Labels دبائیں۔",
        "پروڈکٹس (یا کیٹیگری) چنیں اور پرنٹ کریں۔",
      ],
    },
    keywords: [
      "print labels", "shelf label", "label print", "labels", "لیبل",
    ],
  },
  {
    id: "stock.view",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Stock shows what is on hand, batch by batch — with GRNs, Adjustments, Purchase Returns, Stock Counts and Supplier Schemes on their own tabs.",
      roman: "Stock mein dikhta hai kya maujood hai, batch by batch — GRNs, Adjustments, Purchase Returns, Stock Counts aur Supplier Schemes apne tabs par hain.",
      ur: "Stock میں دکھتا ہے کیا موجود ہے، بیچ بہ بیچ — GRNs، Adjustments، Purchase Returns، Stock Counts اور Supplier Schemes اپنے ٹیبز پر ہیں۔",
    },
    steps: {
      en: [
        "Open Stock from the sidebar.",
        "Use the category bar at the top and the search box to find an item.",
        "Open an item to see its batches (expiry, cost, quantity), its movement history and its price history.",
        "Use the tabs for GRNs, Adjustments, Purchase Returns, Stock Counts and Supplier Schemes.",
      ],
      roman: [
        "Sidebar se Stock kholein.",
        "Upar wali category bar aur search box se item dhoondein.",
        "Item khol kar us ke batches (expiry, cost, quantity), movement history aur price history dekhein.",
        "GRNs, Adjustments, Purchase Returns, Stock Counts aur Supplier Schemes ke liye tabs use karein.",
      ],
      ur: [
        "سائیڈبار سے Stock کھولیں۔",
        "اوپر والی کیٹیگری بار اور سرچ باکس سے آئٹم ڈھونڈیں۔",
        "آئٹم کھول کر اس کے بیچز (ایکسپائری، قیمتِ خرید، مقدار)، موومنٹ ہسٹری اور قیمت کی تاریخ دیکھیں۔",
        "GRNs، Adjustments، Purchase Returns، Stock Counts اور Supplier Schemes کے لیے ٹیبز استعمال کریں۔",
      ],
    },
    keywords: [
      "stock", "stock dekhna", "stock check", "check stock", "on hand",
      "inventory", "stock kitna", "vendor scheme", "vendor schemes",
      "اسٹاک", "موجودہ اسٹاک",
    ],
  },
  {
    id: "stock.grn",
    menu: { label: "Goods Received Note", href: "/retail/purchases" },
    what: {
      en: "Goods Received Note (GRN) records stock arriving from a supplier — items, quantities, cost and expiry.",
      roman: "Goods Received Note (GRN) se supplier se aaya hua stock record hota hai — items, quantities, cost aur expiry.",
      ur: "Goods Received Note (GRN) سے سپلائر سے آیا ہوا اسٹاک ریکارڈ ہوتا ہے — آئٹمز، مقداریں، قیمتِ خرید اور ایکسپائری۔",
    },
    steps: {
      en: [
        "Open Goods Received Note from the sidebar and start a new GRN.",
        "Pick the supplier, then add items with quantity and cost. Expiry is optional.",
        "Save as draft to check it later, or receive it — received stock adds to the shop stock at once.",
        "The supplier's payable grows by the GRN total; pay it from Supplier.",
      ],
      roman: [
        "Sidebar se Goods Received Note kholein aur naya GRN shuru karein.",
        "Supplier chunein, phir items quantity aur cost ke sath add karein. Expiry optional hai.",
        "Draft save karein taake baad mein check ho, ya receive karein — received stock foran shop stock mein add ho jata hai.",
        "Supplier ka payable GRN total se barhta hai; Supplier se pay karein.",
      ],
      ur: [
        "سائیڈبار سے Goods Received Note کھولیں اور نیا GRN شروع کریں۔",
        "سپلائر چنیں، پھر آئٹمز مقدار اور قیمتِ خرید کے ساتھ شامل کریں۔ ایکسپائری اختیاری ہے۔",
        "ڈرافٹ محفوظ کریں تاکہ بعد میں چیک ہو، یا وصول کریں — موصول اسٹاک فوراً دکان کے اسٹاک میں شامل ہو جاتا ہے۔",
        "سپلائر کا واجب الادا GRN کل سے بڑھتا ہے؛ Supplier سے ادا کریں۔",
      ],
    },
    keywords: [
      "grn", "goods received", "purchase", "stock entry", "maal ana", "purchase karna",
      "خریداری", "اسٹاک انٹری", "جی آر این",
    ],
  },
  {
    id: "stock.direct_purchase",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Add Purchase on the Stock screen records a quick purchase straight onto a batch — no GRN wizard needed.",
      roman: "Stock screen par Add Purchase se foran khareed record hoti hai, seedha batch par — GRN wizard ki zaroorat nahi.",
      ur: "Stock اسکرین پر Add Purchase سے فوراً خرید ریکارڈ ہوتی ہے، سیدھا بیچ پر — GRN وزرڈ کی ضرورت نہیں۔",
    },
    steps: {
      en: [
        "Open Stock, find the item and open Add Purchase.",
        "Fill quantity, cost and supplier, then save — the batch and the stock update at once.",
        "To fix a batch, open it and use Edit on the batch row (cost, quantity, bin, expiry).",
      ],
      roman: [
        "Stock kholein, item dhoondein aur Add Purchase kholein.",
        "Quantity, cost aur supplier bharein, phir save karein — batch aur stock foran update ho jate hain.",
        "Batch theek karne ke liye usay khol kar batch row par Edit use karein (cost, quantity, bin, expiry).",
      ],
      ur: [
        "Stock کھولیں، آئٹم ڈھونڈیں اور Add Purchase کھولیں۔",
        "مقدار، قیمتِ خرید اور سپلائر بھریں، پھر محفوظ کریں — بیچ اور اسٹاک فوراً اپڈیٹ ہو جاتے ہیں۔",
        "بیچ درست کرنے کے لیے اسے کھول کر بیچ والی قطار پر Edit استعمال کریں (قیمتِ خرید، مقدار، بن، ایکسپائری)۔",
      ],
    },
    keywords: [
      "direct purchase", "add purchase", "quick purchase", "foran khareed",
      "فوری خریداری",
    ],
  },
  {
    id: "stock.counts",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Stock Counts is a physical count: count what is actually on the shelf and compare it with the system.",
      roman: "Stock Counts physical gintee hai: shelf par jo asal mein hai usay gin kar system se milayein.",
      ur: "Stock Counts جسمانی گنتی ہے: شیلف پر جو اصل میں ہے اسے گن کر سسٹم سے ملائیں۔",
    },
    steps: {
      en: [
        "Open Stock, then the Stock Counts tab, and start a new count.",
        "Count each item physically and type the counted quantity.",
        "Save the count — differences show as variance; adjusting applies the counted figure to the stock.",
      ],
      roman: [
        "Stock kholein, phir Stock Counts tab, aur nayi count shuru karein.",
        "Har item ko physically ginein aur gini hui quantity likhein.",
        "Count save karein — farq variance ke tor par nazar aayega; adjust karne se gini hui figure stock par lag jati hai.",
      ],
      ur: [
        "Stock کھولیں، پھر Stock Counts ٹیب، اور نئی گنتی شروع کریں۔",
        "ہر آئٹم کو جسمانی طور پر گنیں اور گنی ہوئی مقدار لکھیں۔",
        "گنتی محفوظ کریں — فرق ویرینس کے طور پر نظر آئے گا؛ ایڈجسٹ کرنے سے گنی ہوئی تعداد اسٹاک پر لگ جاتی ہے۔",
      ],
    },
    keywords: [
      "stock count", "physical count", "gintee", "stock ginna", "count karna",
      "گنتی", "اسٹاک گنتی",
    ],
  },
  {
    id: "stock.adjust",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Adjustments fix the stock when items are damaged, lost or found — signed values: 10 adds 10, -10 removes 10.",
      roman: "Adjustments se stock theek hota hai jab items kharab, gum ya mile hon — signed values: 10 likhne se 10 barhta hai, -10 se 10 kam hota hai.",
      ur: "Adjustments سے اسٹاک درست ہوتا ہے جب آئٹمز خراب، گم یا ملے ہوں — دستخطی اقدار: 10 لکھنے سے 10 بڑھتا ہے، -10 سے 10 کم ہوتا ہے۔",
    },
    steps: {
      en: [
        "Open Stock, then the Adjustments tab.",
        "Pick the item, type the adjustment (10 = +10, -10 = -10) and give the reason.",
        "Save — the stock and the movement ledger update at once.",
      ],
      roman: [
        "Stock kholein, phir Adjustments tab.",
        "Item chunein, adjustment likhein (10 = +10, -10 = -10) aur wajah likhein.",
        "Save karein — stock aur movement ledger foran update ho jate hain.",
      ],
      ur: [
        "Stock کھولیں، پھر Adjustments ٹیب۔",
        "آئٹم چنیں، ایڈجسٹمنٹ لکھیں (10 = +10، -10 = -10) اور وجہ لکھیں۔",
        "محفوظ کریں — اسٹاک اور موومنٹ لیجر فوراً اپڈیٹ ہو جاتے ہیں۔",
      ],
    },
    keywords: [
      "adjustment", "adjust stock", "stock adjust", "damage", "wastage",
      "ایڈجسٹمنٹ", "اسٹاک درست",
    ],
  },
  {
    id: "stock.purchase_return",
    menu: { label: "Purchase Return", href: "/retail/purchase-returns" },
    what: {
      en: "Purchase Returns send bought stock back to the supplier — stock goes down and the supplier payable drops.",
      roman: "Purchase Returns se khareeda hua stock supplier ko wapas jata hai — stock kam hota hai aur supplier ka payable bhi kam hota hai.",
      ur: "Purchase Returns سے خریدا ہوا اسٹاک سپلائر کو واپس جاتا ہے — اسٹاک کم ہوتا ہے اور سپلائر کا واجب الادا بھی کم ہوتا ہے۔",
    },
    steps: {
      en: [
        "Open Purchase Return from the sidebar, beside Goods Received Note.",
        "Pick the GRN (purchase) to return from, then the item and quantity — never more than received.",
        "Give the reason and save — the stock drops and Supplier updates.",
        "A batch row also has its own Return button for a quick return.",
      ],
      roman: [
        "Sidebar se Purchase Return kholein, Goods Received Note ke saath hai.",
        "Woh GRN (purchase) chunein jis se return karna hai, phir item aur quantity — received se zyada kabhi nahi.",
        "Wajah likhein aur save karein — stock kam ho jayega aur Supplier update ho jayega.",
        "Batch row par apna Return button bhi hai, foran return ke liye.",
      ],
      ur: [
        "سائیڈبار سے Purchase Return کھولیں، Goods Received Note کے ساتھ ہے۔",
        "وہ GRN (خریداری) چنیں جس سے واپسی کرنی ہے، پھر آئٹم اور مقدار — موصول سے زیادہ کبھی نہیں۔",
        "وجہ لکھیں اور محفوظ کریں — اسٹاک کم ہو جائے گا اور سپلائر لیجر اپڈیٹ ہو جائے گا۔",
        "بیچ والی قطار پر اپنا Return بٹن بھی ہے، فوری واپسی کے لیے۔",
      ],
    },
    keywords: [
      "purchase return", "return to supplier", "supplier return", "supplier ko wapas",
      "خریداری واپسی", "سپلائر واپسی",
    ],
  },
  {
    id: "stock.rate_compare",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Compare Rates shows one item's rates from different suppliers side by side, cheapest first.",
      roman: "Compare Rates se aik item ke mukhtalif suppliers ke rates aik sath nazar aate hain, sasta pehle.",
      ur: "Compare Rates سے ایک آئٹم کے مختلف سپلائرز کے ریٹس ایک ساتھ نظر آتے ہیں، سستا پہلے۔",
    },
    steps: {
      en: [
        "Open Stock, then Compare Rates from the tools strip (or the Rates link on a stock row).",
        "Pick the item — the latest posted-GRN rate per supplier shows, cheapest first with a Cheapest mark.",
        "The standing cost and the retail price show next to the rates.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Compare Rates (ya stock row par Rates link).",
        "Item chunein — har supplier ki aakhri posted-GRN rate nazar aayegi, sasti pehle Cheapest mark ke sath.",
        "Standing cost aur retail price rates ke sath nazar aate hain.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Compare Rates (یا اسٹاک قطار پر Rates لنک)۔",
        "آئٹم چنیں — ہر سپلائر کی آخری posted-GRN قیمت نظر آئے گی، سستی پہلے Cheapest نشان کے ساتھ۔",
        "موجودہ قیمتِ خرید اور retail قیمت ریٹس کے ساتھ نظر آتی ہیں۔",
      ],
    },
    keywords: [
      "compare rates", "rate compare", "supplier rate", "cheapest supplier", "rate compare karna",
      "ریٹ موازنہ", "سستا سپلائر",
    ],
  },
  {
    id: "stock.movement",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Movement History is the full stock ledger — every receipt, sale, return, adjustment and transfer for an item, with a Today view.",
      roman: "Movement History stock ka mukammal ledger hai — item ki har receipt, sale, return, adjustment aur transfer, Today view ke sath.",
      ur: "Movement History اسٹاک کا مکمل لیجر ہے — آئٹم کی ہر وصولی، سیل، واپسی، ایڈجسٹمنٹ اور منتقلی، Today ویو کے ساتھ۔",
    },
    steps: {
      en: [
        "Open Stock, then Movement History from the tools strip (or the History link on a stock row).",
        "Pick the item and the date range — the date range defaults to Today, blank means all time.",
        "Use the tabs to see one kind only: Sale, Purchase, Purchase Return, Sale Return, Voided Sales, Adjustments, Transfer In, Transfer Out, Production Use, Production, Return movement.",
        "Open Complete Item History for current stock with batches, moved in/out totals and supplier-wise receipts.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Movement History (ya stock row par History link).",
        "Item aur date range chunein — date range default Today hota hai, khaali ka matlab all time hai.",
        "Tabs se aik qism dekhein: Sale, Purchase, Purchase Return, Sale Return, Voided Sales, Adjustments, Transfer In, Transfer Out, Production Use, Production, Return movement.",
        "Complete Item History khol kar current stock batches ke sath, moved in/out totals aur supplier-wise receipts dekhein.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Movement History (یا اسٹاک قطار پر History لنک)۔",
        "آئٹم اور تاریخ کی حد چنیں — تاریخ کی حد بطور پیش فرض Today ہوتی ہے، خالی کا مطلب تمام وقت ہے۔",
        "ٹیبز سے ایک قسم دیکھیں: Sale، Purchase، Purchase Return، Sale Return، Voided Sales، Adjustments، Transfer In، Transfer Out، Production Use، Production، Return movement۔",
        "Complete Item History کھول کر موجودہ اسٹاک بیچز کے ساتھ، moved in/out کل اور وینڈر کے حساب سے وصولیاں دیکھیں۔",
      ],
    },
    keywords: [
      "movement", "movement history", "item history", "stock history", "stock ledger",
      "موومنٹ", "اسٹاک ہسٹری", "آئٹم ہسٹری",
    ],
  },
  {
    id: "stock.transfer",
    menu: { label: "Transfers", href: "/retail/transfers" },
    what: {
      en: "Transfers move stock from Branch 1 to Branch 2 (or back) with a proper record — draft, in transit, received.",
      roman: "Transfers se stock Branch 1 se Branch 2 (ya wapas) jata hai, proper record ke sath — draft, in transit, received.",
      ur: "Transfers سے اسٹاک Branch 1 سے Branch 2 (یا واپس) جاتا ہے، مناسب ریکارڈ کے ساتھ — draft، in transit، received۔",
    },
    steps: {
      en: [
        "Open Transfers from the sidebar and start a new transfer.",
        "Pick the from-branch and the to-branch, then add items and quantities.",
        "Dispatch it — the stock leaves the from-branch. Receive it at the to-branch to add the stock there.",
        "Cancel returns the stock to the from-branch. The Branch Transfers Report (Reports + Stock) shows every transfer, category-wise.",
      ],
      roman: [
        "Sidebar se Transfers kholein aur naya transfer shuru karein.",
        "From-branch aur to-branch chunein, phir items aur quantities add karein.",
        "Dispatch karein — stock from-branch se nikal jayega. To-branch par receive karein to stock wahan add ho jayega.",
        "Cancel karne se stock from-branch wapas aa jata hai. Branch Transfers Report (Reports + Stock) mein har transfer category-wise nazar aata hai.",
      ],
      ur: [
        "سائیڈبار سے Transfers کھولیں اور نیا ٹرانسفر شروع کریں۔",
        "From-branch اور to-branch چنیں، پھر آئٹمز اور مقداریں شامل کریں۔",
        "Dispatch کریں — اسٹاک from-branch سے نکل جائے گا۔ To-branch پر receive کریں تو اسٹاک وہاں شامل ہو جائے گا۔",
        "Cancel کرنے سے اسٹاک from-branch واپس آ جاتا ہے۔ Branch Transfers Report (Reports + Stock) میں ہر ٹرانسفر کیٹیگری کے حساب سے نظر آتا ہے۔",
      ],
    },
    keywords: [
      "transfer", "branch transfer", "move stock", "transfer karna", "stock transfer",
      "ٹرانسفر", "برانچ ٹرانسفر",
    ],
  },
  {
    id: "stock.health",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Stock Health (Slow / Dead Stock) lists items that have not sold for months — with a discount action to move them.",
      roman: "Stock Health (Slow / Dead Stock) mein woh items hain jo mahino se nahi bike — un par discount lagane ka option bhi hai.",
      ur: "Stock Health (Slow / Dead Stock) میں وہ آئٹمز ہیں جو مہینوں سے نہیں بکے — ان پر ڈسکاؤنٹ لگانے کا آپشن بھی ہے۔",
    },
    steps: {
      en: [
        "Open Reports, then Stock Health (or the Slow/Dead Stock view).",
        "Pick the threshold — 1, 3 or 6 months without a sale.",
        "The list shows the item, last sold date, days since sold, on-hand quantity and stock value.",
        "Use Discount on a row to set a Default Discount (Rs or %) for that item; discounted items are marked Discounted.",
      ],
      roman: [
        "Reports kholein, phir Stock Health (ya Slow/Dead Stock view).",
        "Threshold chunein — 1, 3 ya 6 mahine baghair sale ke.",
        "List mein item, aakhri sale ki date, kitne din hue, on-hand quantity aur stock value nazar aayegi.",
        "Row par Discount dabakar us item par Default Discount (Rs ya %) set karein; discounted items par Discounted likha aayega.",
      ],
      ur: [
        "Reports کھولیں، پھر Stock Health (یا Slow/Dead Stock ویو)۔",
        "حد چنیں — 1، 3 یا 6 مہینے بغیر سیل کے۔",
        "فہرست میں آئٹم، آخری سیل کی تاریخ، کتنے دن ہوئے، موجودہ مقدار اور اسٹاک ویلیو نظر آئے گی۔",
        "قطار پر Discount دبا کر اس آئٹم پر Default Discount (روپے یا ٪) سیٹ کریں؛ ڈسکاؤنٹ والے آئٹمز پر Discounted لکھا آئے گا۔",
      ],
    },
    keywords: [
      "dead stock", "slow stock", "stock health", "not selling", "dead items",
      "ڈیڈ اسٹاک", "سلو اسٹاک",
    ],
  },
  {
    id: "stock.top_selling",
    menu: { label: "Top Selling", href: "/retail/top-selling" },
    what: {
      en: "Top Selling ranks the most-sold items — with current stock, daily sale and days cover, so stock never runs out.",
      roman: "Top Selling mein sab se zyada bikne wale items hain — current stock, daily sale aur days cover ke sath, taake stock kabhi khatam na ho.",
      ur: "Top Selling میں سب سے زیادہ بکنے والے آئٹمز ہیں — موجودہ اسٹاک، روزانہ سیل اور دنوں کی کوریج کے ساتھ، تاکہ اسٹاک کبھی ختم نہ ہو۔",
    },
    steps: {
      en: [
        "Open Top Selling from the sidebar.",
        "The list is ranked by units sold. Days Cover tells you how many days the stock lasts at the current daily sale.",
        "“Order now” (red, under 7 days) and “Low stock” (amber, under 14 days) mark what to buy first.",
        "Use the category bar, the Needs-order-only switch and the branch picker to narrow it down.",
      ],
      roman: [
        "Sidebar se Top Selling kholein.",
        "List units sold ke hisaab se ranked hoti hai. Days Cover batata hai current daily sale par stock kitne din chalega.",
        "“Order now” (laal, 7 din se kam) aur “Low stock” (amber, 14 din se kam) batate hain pehle kya khareedna hai.",
        "Category bar, Needs-order-only switch aur branch picker se list chhoti karein.",
      ],
      ur: [
        "سائیڈبار سے Top Selling کھولیں۔",
        "فہرست یونٹس فروخت کے حساب سے ترتیب دی گئی ہے۔ Days Cover بتاتا ہے موجودہ روزانہ سیل پر اسٹاک کتنے دن چلے گا۔",
        "“Order now” (سرخ، 7 دن سے کم) اور “Low stock” (امبر، 14 دن سے کم) بتاتے ہیں پہلے کیا خریدنا ہے۔",
        "کیٹیگری بار، Needs-order-only سوئچ اور برانچ پکر سے فہرست چھوٹی کریں۔",
      ],
    },
    keywords: [
      "top selling", "fast moving", "best selling", "most sold", "fast items",
      "سب سے زیادہ بکنے والا", "فاسٹ موونگ",
    ],
  },
  {
    id: "stock.matrix",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Stock by Location shows the same item's stock in each branch and location, side by side.",
      roman: "Stock by Location se aik item ka stock har branch aur location mein aik sath nazar aata hai.",
      ur: "Stock by Location سے ایک آئٹم کا اسٹاک ہر برانچ اور لوکیشن میں ایک ساتھ نظر آتا ہے۔",
    },
    steps: {
      en: [
        "Open Stock, then Stock by Location from the tools strip.",
        "Find the item — its quantity per branch and location shows in one row.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Stock by Location dabayein.",
        "Item dhoondein — har branch aur location mein us ki quantity aik row mein nazar aayegi.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Stock by Location دبائیں۔",
        "آئٹم ڈھونڈیں — ہر برانچ اور لوکیشن میں اس کی مقدار ایک قطار میں نظر آئے گی۔",
      ],
    },
    keywords: [
      "stock by location", "location stock", "branch stock", "لوکیشن اسٹاک",
    ],
  },
  {
    id: "stock.markdown",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Markdown cuts the price of near-expiry or slow stock for a while, so it sells instead of expiring.",
      roman: "Markdown se near-expiry ya slow stock ki price kuch waqt ke liye kam ki jati hai, taake wo expire hone ke bajaye bik jaye.",
      ur: "Markdown سے قریب الختم یا سست اسٹاک کی قیمت کچھ وقت کے لیے کم کی جاتی ہے، تاکہ وہ ختم ہونے کے بجائے بک جائے۔",
    },
    steps: {
      en: [
        "Open Stock, then Markdown from the tools strip.",
        "Pick the item and set the markdown percent — the marked price shows at once.",
        "Clear the markdown to bring the price back.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Markdown dabayein.",
        "Item chunein aur markdown percent set karein — marked price foran nazar aayegi.",
        "Markdown clear karne se price wapas aa jati hai.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Markdown دبائیں۔",
        "آئٹم چنیں اور مارک ڈاؤن فیصد سیٹ کریں — نشان زدہ قیمت فوراً نظر آئے گی۔",
        "مارک ڈاؤن صاف کرنے سے قیمت واپس آ جاتی ہے۔",
      ],
    },
    keywords: [
      "markdown", "price cut", "clearance", "مارک ڈاؤن",
    ],
  },
  {
    id: "stock.opening",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Opening Stock records the stock that was already in the shop when the POS started.",
      roman: "Opening Stock woh stock record karta hai jo POS shuru hone se pehle hi shop mein tha.",
      ur: "Opening Stock وہ اسٹاک ریکارڈ کرتا ہے جو POS شروع ہونے سے پہلے ہی دکان میں تھا۔",
    },
    steps: {
      en: [
        "Open Stock, then Opening Stock from the tools strip.",
        "Add each item with its opening quantity and cost.",
        "Save — the opening stock becomes the starting balance for reports.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Opening Stock dabayein.",
        "Har item opening quantity aur cost ke sath add karein.",
        "Save karein — opening stock reports ke liye starting balance ban jata hai.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Opening Stock دبائیں۔",
        "ہر آئٹم افتتاحی مقدار اور قیمتِ خرید کے ساتھ شامل کریں۔",
        "محفوظ کریں — افتتاحی اسٹاک رپورٹس کے لیے ابتدائی بیلنس بن جاتا ہے۔",
      ],
    },
    keywords: [
      "opening stock", "initial stock", "starting stock", "افتتاحی اسٹاک",
    ],
  },
  {
    id: "stock.assembly",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Product Assembly packs loose items into a bundle (for example 12 pieces into one pack) and tracks the pack as stock.",
      roman: "Product Assembly se khule items ko bundle banaya jata hai (masalan 12 pieces ka aik pack) aur pack ko stock ke tor par track kiya jata hai.",
      ur: "Product Assembly سے کھلے آئٹمز کو بنڈل بنایا جاتا ہے (مثلاً 12 پیس کا ایک پیک) اور پیک کو اسٹاک کے طور پر ٹریک کیا جاتا ہے۔",
    },
    steps: {
      en: [
        "Open Stock, then Product Assembly from the tools strip.",
        "Pick the loose item and how many pieces make one pack, then assemble.",
        "The loose stock drops by the pieces used and the pack stock grows.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Product Assembly dabayein.",
        "Khula item chunein aur batayein kitne pieces ka aik pack banta hai, phir assemble karein.",
        "Khula stock istemal hone wale pieces se kam ho jayega aur pack stock barh jayega.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Product Assembly دبائیں۔",
        "کھلا آئٹم چنیں اور بتائیں کتنے پیس کا ایک پیک بنتا ہے، پھر اسمبل کریں۔",
        "کھلا اسٹاک استعمال ہونے والے پیس سے کم ہو جائے گا اور پیک اسٹاک بڑھ جائے گا۔",
      ],
    },
    keywords: [
      "assembly", "pack", "bundle", "assemble", "پیک", "بنڈل",
    ],
  },
  {
    id: "stock.recall",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Lot Recall pulls a bad batch (lot) out of sale — every unit of that batch is blocked at once.",
      roman: "Lot Recall se kharab batch (lot) ko sale se hata diya jata hai — us batch ki har unit aik sath block ho jati hai.",
      ur: "Lot Recall سے خراب بیچ (lot) کو سیل سے ہٹا دیا جاتا ہے — اس بیچ کی ہر یونٹ ایک ساتھ بلاک ہو جاتی ہے۔",
    },
    steps: {
      en: [
        "Open Stock, then Lot Recall from the tools strip.",
        "Pick the batch (lot) to recall and confirm — its stock is blocked from sale.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Lot Recall dabayein.",
        "Woh batch (lot) chunein jisay recall karna hai aur confirm karein — us ka stock sale se block ho jayega.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Lot Recall دبائیں۔",
        "وہ بیچ (lot) چنیں جسے واپس بلانا ہے اور تصدیق کریں — اس کا اسٹاک سیل سے بلاک ہو جائے گا۔",
      ],
    },
    keywords: [
      "lot recall", "recall", "bad batch", "lot wapas", "ریکال",
    ],
  },
  {
    id: "stock.purchase_counter",
    menu: { label: "Stock", href: "/retail/stock" },
    what: {
      en: "Purchase Counter is a fast buying screen — scan or type items and record the purchase in one flow.",
      roman: "Purchase Counter tez khareed ki screen hai — items scan ya type karein aur khareed aik flow mein record karein.",
      ur: "Purchase Counter تیز خرید کی اسکرین ہے — آئٹمز اسکین یا ٹائپ کریں اور خرید ایک بہاؤ میں ریکارڈ کریں۔",
    },
    steps: {
      en: [
        "Open Stock, then Purchase Counter from the tools strip.",
        "Pick the supplier, add items with quantity and cost, then finish — the stock updates at once.",
      ],
      roman: [
        "Stock kholein, phir tools strip se Purchase Counter dabayein.",
        "Supplier chunein, items quantity aur cost ke sath add karein, phir finish karein — stock foran update ho jayega.",
      ],
      ur: [
        "Stock کھولیں، پھر ٹولز پٹی سے Purchase Counter دبائیں۔",
        "سپلائر چنیں، آئٹمز مقدار اور قیمتِ خرید کے ساتھ شامل کریں، پھر مکمل کریں — اسٹاک فوراً اپڈیٹ ہو جائے گا۔",
      ],
    },
    keywords: [
      "purchase counter", "quick purchase", "buying screen", "خریداری کاؤنٹر",
    ],
  },
  {
    id: "customers.list",
    menu: { label: "Customers", href: "/retail/customers" },
    what: {
      en: "Customers is the customer list — names, phones and khata balances, with a filter bar and search.",
      roman: "Customers mein customers ki list hai — naam, phone aur khata balance, filter bar aur search ke sath.",
      ur: "Customers میں گاہکوں کی فہرست ہے — نام، فون اور کھاتہ بیلنس، فلٹر بار اور سرچ کے ساتھ۔",
    },
    steps: {
      en: [
        "Open Customers from the sidebar.",
        "Use the filter bar (code, name or phone) or the search box to find a customer.",
        "Open a customer to see their detail, khata entries and bills — or press Add to create one.",
      ],
      roman: [
        "Sidebar se Customers kholein.",
        "Filter bar (code, naam ya phone) ya search box se customer dhoondein.",
        "Customer khol kar us ki detail, khata entries aur bills dekhein — ya Add dabakar naya banayein.",
      ],
      ur: [
        "سائیڈبار سے Customers کھولیں۔",
        "فلٹر بار (کوڈ، نام یا فون) یا سرچ باکس سے کسٹمر ڈھونڈیں۔",
        "کسٹمر کھول کر اس کی تفصیل، کھاتہ اندراجات اور بل دیکھیں — یا Add دبا کر نیا بنائیں۔",
      ],
    },
    keywords: [
      "customers", "customer list", "customer dekhna", "customer add",
      "کسٹمرز", "گاہکوں کی فہرست",
    ],
  },
  {
    id: "customers.khata",
    menu: { label: "Customer Ledger", href: "/retail/credit" },
    what: {
      en: "Credit is a customer's credit balance — sales on credit add to it, payments bring it down.",
      roman: "Khata (udhaar) customer ka credit balance hai — credit par sale se barhta hai, payment se kam hota hai.",
      ur: "کھاتہ (ادھار) کسٹمر کا کریڈٹ بیلنس ہے — ادھار پر سیل سے بڑھتا ہے، ادائیگی سے کم ہوتا ہے۔",
    },
    steps: {
      en: [
        "Open Customer from the sidebar to see every owing customer.",
        "Open a customer to see their entries. Receive Payment takes money against the khata — set the Payment Date (past dates allowed, future refused).",
        "On the counter, a credit sale needs the customer attached and Allowed ON.",
        "A customer's khata never mixes with another customer's — each balance is separate.",
      ],
      roman: [
        "Sidebar se Customer khol kar har udhaar wala customer dekhein.",
        "Customer khol kar us ki entries dekhein. Receive Payment se khata ke against paisa jama karein — Payment Date set karein (past dates allowed, future refused).",
        "Counter par credit sale ke liye customer attach aur Allowed ON lazmi hai.",
        "Aik customer ka khata doosre se kabhi mix nahi hota — har balance alag hai.",
      ],
      ur: [
        "سائیڈبار سے Customer کھول کر ہر ادھار والا کسٹمر دیکھیں۔",
        "کسٹمر کھول کر اس کی اندراجات دیکھیں۔ Receive Payment سے کھاتے کے خلاف رقم جمع کریں — Payment Date سیٹ کریں (ماضی کی تاریخیں جائز، مستقبل نامنظور)۔",
        "کاؤنٹر پر کریڈٹ سیل کے لیے کسٹمر منسلک اور Allowed ON لازمی ہے۔",
        "ایک کسٹمر کا کھاتہ دوسرے سے کبھی ملتا نہیں — ہر بیلنس الگ ہے۔",
      ],
    },
    keywords: [
      "khata", "udhaar", "udhar", "credit", "customer credit", "outstanding",
      "receivable", "khata dekhna", "کھاتہ", "ادھار",
    ],
  },
  {
    id: "customers.ledger",
    menu: { label: "Customer Ledger (A-03)", href: "/retail/ledgers/customers" },
    what: {
      en: "The Customer Ledger (A-03) is one customer's full money trail — every sale, payment and balance, with a running balance.",
      roman: "Customer Ledger (A-03) aik customer ka mukammal money trail hai — har sale, payment aur balance, running balance ke sath.",
      ur: "Customer Ledger (A-03) ایک کسٹمر کا مکمل مالی ریکارڈ ہے — ہر سیل، ادائیگی اور بیلنس، چلتے بیلنس کے ساتھ۔",
    },
    steps: {
      en: [
        "Open the Customer Ledger (A-03) from Reports (or the Customer screen).",
        "Pick the customer and a From/To range — or use Custom range.",
        "Every entry has a Report shortcut to its own bill report.",
        "Download gives the same rows as the screen (CSV, PDF or Excel).",
      ],
      roman: [
        "Reports (ya Customer screen) se Customer Ledger (A-03) kholein.",
        "Customer aur From/To range chunein — ya Custom range use karein.",
        "Har entry par Report shortcut hai, us ke apne bill report ke liye.",
        "Download se wohi rows milti hain jo screen par hain (CSV, PDF ya Excel).",
      ],
      ur: [
        "Reports (یا Customer اسکرین) سے Customer Ledger (A-03) کھولیں۔",
        "کسٹمر اور From/To حد چنیں — یا Custom range استعمال کریں۔",
        "ہر اندراج پر Report شارٹ کٹ ہے، اس کے اپنے بل رپورٹ کے لیے۔",
        "ڈاؤن لوڈ سے وہی قطاریں ملتی ہیں جو اسکرین پر ہیں (CSV، PDF یا Excel)۔",
      ],
    },
    keywords: [
      "customer ledger", "customer ledger report", "customer statement",
      "کسٹمر لیجر",
    ],
  },
  {
    id: "customers.reminders",
    menu: { label: "Customer Ledger", href: "/retail/credit" },
    what: {
      en: "Credit Reminders lists every customer who owes money, with the due date — and lets you send them a WhatsApp reminder. A customer's due date is the oldest unpaid bill's date plus the credit due days (default 30 days).",
      roman: "Udhaar Reminders mein har wo customer hai jis ke paise baqi hain, due date ke sath — aur aap use WhatsApp par reminder bhej sakte hain. Customer ki due date us ke sab se purane unpaid bill ki date plus khata due days hoti hai (default 30 din).",
      ur: "Udhaar Reminders میں ہر وہ کسٹمر ہے جس کے پیسے باقی ہیں، مقررہ تاریخ کے ساتھ — اور آپ اسے WhatsApp پر یاد دہانی بھیج سکتے ہیں۔ کسٹمر کی مقررہ تاریخ اس کے سب سے پرانے غیر ادا شدہ بل کی تاریخ جمع کھاتہ مقررہ دن ہوتی ہے (بطور پیش فرض 30 دن)۔",
    },
    steps: {
      en: [
        "Open the Customer tab and press the Credit Reminders button at the top.",
        "The list shows every owing customer with the outstanding amount, due date and status — Overdue, Due today, or Due in a few days — overdue first.",
        "Press Send Reminder on a customer — a WhatsApp message opens with the shop name, amount and due date already written. Nothing is sent by itself; you press send in WhatsApp.",
        "Once reminded, the date is saved as \"Reminded on\" so nobody is chased twice.",
        "To change the due window (owner/supervisor only): change the due days on the same page — the default is 30 days.",
      ],
      roman: [
        "Customer tab kholein aur upar Credit Reminders button dabayein.",
        "List mein har owing customer nazar aata hai — outstanding amount, due date aur status (Overdue, Due today, ya Due in a few days) — overdue pehle.",
        "Customer par Send Reminder dabayein — WhatsApp message khul jayega jis mein shop ka naam, amount aur due date pehle se likhi hogi. Khud kuch send nahi hota; aap WhatsApp mein send dabate hain.",
        "Reminder bhejne ke baad date \"Reminded on\" ke tor par save ho jati hai taake kisi ko do dafa na kaha jaye.",
        "Due window badalne ke liye (sirf owner/supervisor): usi page par due days badlein — default 30 din hai.",
      ],
      ur: [
        "Customer tab کھولیں اور اوپر Credit Reminders بٹن دبائیں۔",
        "فہرست میں ہر واجب الادا کسٹمر نظر آتا ہے — واجب الادا رقم، مقررہ تاریخ اور حیثیت (Overdue، Due today، یا Due in a few days) — واجب الادا پہلے۔",
        "کسٹمر پر Send Reminder دبائیں — WhatsApp پیغام کھل جائے گا جس میں دکان کا نام، رقم اور مقررہ تاریخ پہلے سے لکھی ہوگی۔ خود کچھ نہیں بھیجا جاتا؛ آپ WhatsApp میں بھیجیں دبائیں۔",
        "یاد دہانی بھیجنے کے بعد تاریخ \"Reminded on\" کے طور پر محفوظ ہو جاتی ہے تاکہ کسی کو دو دفعہ نہ کہا جائے۔",
        "مقررہ مدت بدلنے کے لیے (صرف مالک/سپروائزر): اسی صفحے پر مقررہ دن بدلیں — بطور پیش فرض 30 دن ہے۔",
      ],
    },
    keywords: [
      "udhaar reminder", "reminder", "reminders", "khata reminder",
      "due date", "remind customer", "send reminder", "overdue",
      "ادھار یاد دہانی", "یاد دہانی", "واجب الادا",
    ],
  },
  {
    id: "suppliers.list",
    menu: { label: "Supplier", href: "/retail/suppliers" },
    what: {
      en: "Supplier is the supplier list — names, phones and payables, with a filter bar and search.",
      roman: "Supplier mein suppliers ki list hai — naam, phone aur payables, filter bar aur search ke sath.",
      ur: "Supplier میں سپلائرز کی فہرست ہے — نام، فون اور واجب الادا، فلٹر بار اور سرچ کے ساتھ۔",
    },
    steps: {
      en: [
        "Open Supplier Ledger from the sidebar.",
        "Use the filter bar or the search box to find a supplier.",
        "Open a supplier to see their detail, GRNs and payable — or press Add to create one.",
      ],
      roman: [
        "Sidebar se Supplier kholein.",
        "Filter bar ya search box se supplier dhoondein.",
        "Supplier khol kar us ki detail, GRNs aur payable dekhein — ya Add dabakar naya banayein.",
      ],
      ur: [
        "سائیڈبار سے Supplier کھولیں۔",
        "فلٹر بار یا سرچ باکس سے سپلائر ڈھونڈیں۔",
        "سپلائر کھول کر اس کی تفصیل، GRNs اور واجب الادا دیکھیں — یا Add دبا کر نیا بنائیں۔",
      ],
    },
    keywords: [
      "supplier", "suppliers", "supplier list", "vendor", "supplier add",
      "سپلائر", "وینڈر",
    ],
  },
  {
    id: "suppliers.ledger",
    menu: { label: "Supplier Ledger", href: "/retail/ledgers/suppliers" },
    what: {
      en: "The Supplier Ledger page is one supplier's full money trail — every GRN, payment and balance, with a running balance.",
      roman: "Supplier page aik supplier ka mukammal money trail hai — har GRN, payment aur balance, running balance ke sath.",
      ur: "Supplier صفحہ ایک سپلائر کا مکمل مالی ریکارڈ ہے — ہر GRN، ادائیگی اور بیلنس، چلتے بیلنس کے ساتھ۔",
    },
    steps: {
      en: [
        "Open Supplier Ledger from the sidebar (or the Supplier Ledger (A-04) in Reports).",
        "Pick the supplier and a From/To range — or use Custom range.",
        "Pay Supplier pays the supplier against the payable — set the Payment Date (past dates allowed, future refused).",
        "Download gives the same rows as the screen (CSV, PDF or Excel).",
      ],
      roman: [
        "Sidebar (ya Reports mein Supplier Ledger (A-04)) se Supplier kholein.",
        "Supplier aur From/To range chunein — ya Custom range use karein.",
        "Pay Supplier se supplier ko payable ke against pay karein — Payment Date set karein (past dates allowed, future refused).",
        "Download se wohi rows milti hain jo screen par hain (CSV, PDF ya Excel).",
      ],
      ur: [
        "سائیڈبار (یا Reports میں Supplier Ledger (A-04)) سے Supplier کھولیں۔",
        "سپلائر اور From/To حد چنیں — یا Custom range استعمال کریں۔",
        "Pay Supplier سے سپلائر کو واجب الادا کے خلاف ادا کریں — Payment Date سیٹ کریں (ماضی کی تاریخیں جائز، مستقبل نامنظور)۔",
        "ڈاؤن لوڈ سے وہی قطاریں ملتی ہیں جو اسکرین پر ہیں (CSV، PDF یا Excel)۔",
      ],
    },
    keywords: [
      "supplier ledger", "supplier ledger report", "supplier payable", "pay supplier",
      "سپلائر لیجر", "سپلائر کو ادائیگی",
    ],
  },
  {
    id: "reports.hub",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Reports is the report hub — every report grouped (Account, Audit, Sales, Stock, Purchases, Shift Close & Printer, Downloads), each with Nimbus-style filters.",
      roman: "Reports report hub hai — har report grouped hai (Account, Audit, Sales, Stock, Purchases, Shift Close & Printer, Downloads), har aik mein Nimbus-style filters hain.",
      ur: "Reports رپورٹ ہب ہے — ہر رپورٹ گروپ شدہ ہے (Account، Audit، Sales، Stock، Purchases، Shift Close & Printer، Downloads)، ہر ایک میں Nimbus-style فلٹرز ہیں۔",
    },
    steps: {
      en: [
        "Open Reports from the sidebar (owner/supervisor).",
        "Pick a group, then a report. Use the sidebar Find box to search a report by name.",
        "Every report has From/To dates, Customer / Item Code (F1) / Supplier / Department filters where they apply, and Apply checkboxes.",
        "Press GENERATE REPORT to run it, DOWNLOAD for the same rows as the screen (CSV, PDF or Excel).",
        "Use Clear all to reset the filters.",
      ],
      roman: [
        "Sidebar se Reports kholein (owner/supervisor).",
        "Group chunein, phir report. Report naam se dhoondne ke liye sidebar Find box use karein.",
        "Har report mein From/To dates, Customer / Item Code (F1) / Supplier / Department filters hain jahan lagte hain, aur Apply checkboxes hain.",
        "GENERATE REPORT dabakar report chaliyen, DOWNLOAD se wohi rows milein gi jo screen par hain (CSV, PDF ya Excel).",
        "Filters reset karne ke liye Clear all dabayein.",
      ],
      ur: [
        "سائیڈبار سے Reports کھولیں (مالک/سپروائزر)۔",
        "گروپ چنیں، پھر رپورٹ۔ رپورٹ نام سے ڈھونڈنے کے لیے سائیڈبار Find باکس استعمال کریں۔",
        "ہر رپورٹ میں From/To تاریخیں، Customer / Item Code (F1) / Supplier / Department فلٹرز ہیں جہاں لگتے ہیں، اور Apply چیک باکسز ہیں۔",
        "GENERATE REPORT دبا کر رپورٹ چلائیں، DOWNLOAD سے وہی قطاریں ملیں گی جو اسکرین پر ہیں (CSV، PDF یا Excel)۔",
        "فلٹرز ری سیٹ کرنے کے لیے Clear all دبائیں۔",
      ],
    },
    keywords: [
      "report", "reports", "report hub", "report dekhna", "report banana",
      "رپورٹ", "رپورٹس",
    ],
  },
  {
    id: "reports.custom_builder",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Custom Report Builder builds your own report — pick a Report Type (All Items, Customers, Suppliers, Sales, Stock, Receipts, Purchases, Expenses and more), then filters, columns, and generate.",
      roman: "Custom Report Builder se apni report banayein — Report Type chunein (All Items, Customers, Suppliers, Sales, Stock, Receipts, Purchases, Expenses aur mazeed), phir filters, columns, aur generate karein.",
      ur: "Custom Report Builder سے اپنی رپورٹ بنائیں — Report Type چنیں (All Items، Customers، Suppliers، Sales، Stock، Receipts، Purchases، Expenses اور مزید)، پھر فلٹرز، کالمز، اور تیار کریں۔",
    },
    steps: {
      en: [
        "Open Reports, then the Custom Reports group (open by default) and Custom Report Builder.",
        "Step 1: pick the Report Type — the fields change with the type.",
        "Step 2: set the Filters (for Items: From/To, Customer, Item Code with F1, Supplier, Department, Apply checkboxes — like the Nimbus panel).",
        "Step 3: pick the Columns. Step 4: Generate & download (CSV, PDF or Excel).",
        "“Back to Builder” keeps your filters when you go back.",
      ],
      roman: [
        "Reports kholein, phir Custom Reports group (default open) aur Custom Report Builder.",
        "Step 1: Report Type chunein — fields type ke sath badal jate hain.",
        "Step 2: Filters set karein (Items ke liye: From/To, Customer, Item Code F1 ke sath, Supplier, Department, Apply checkboxes — Nimbus panel jaisa).",
        "Step 3: Columns chunein. Step 4: Generate & download karein (CSV, PDF ya Excel).",
        "“Back to Builder” se wapas jane par filters mehfooz rehte hain.",
      ],
      ur: [
        "Reports کھولیں، پھر Custom Reports گروپ (بطور پیش فرض کھلا) اور Custom Report Builder۔",
        "مرحلہ 1: Report Type چنیں — فیلڈز قسم کے ساتھ بدل جاتے ہیں۔",
        "مرحلہ 2: Filters سیٹ کریں (Items کے لیے: From/To، Customer، Item Code F1 کے ساتھ، Supplier، Department، Apply چیک باکسز — Nimbus پینل جیسا)۔",
        "مرحلہ 3: Columns چنیں۔ مرحلہ 4: Generate & download کریں (CSV، PDF یا Excel)۔",
        "“Back to Builder” سے واپس جانے پر فلٹرز محفوظ رہتے ہیں۔",
      ],
    },
    keywords: [
      "custom report", "custom report builder", "report builder", "build a report",
      "custom report banana", "اپنی رپورٹ",
    ],
  },
  {
    id: "reports.sales",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Sales reports (group C): sales by day, by salesperson, product profit, store-wise summary, return items, top selling, discounted items, missed sales and customer sales.",
      roman: "Sales reports (group C): din ke hisaab se sale, salesperson ke hisaab se, product profit, store-wise summary, return items, top selling, discounted items, missed sales aur customer sales.",
      ur: "Sales رپورٹس (گروپ C): دن کے حساب سے سیل، سیلزپرسن کے حساب سے، پروڈکٹ منافع، اسٹور وار سمری، واپس شدہ آئٹمز، ٹاپ سیلنگ، ڈسکاؤنٹ والے آئٹمز، مس شدہ سیلز اور کسٹمر سیلز۔",
    },
    steps: {
      en: [
        "Open Reports, then the C — Sales Reports group.",
        "Pick the report: Sales by day, Sales by Salesperson (C-11), Product Profit / Margin, Store Wise Sale Summary, Return Items, Top selling products, Discounted Items Detail, Missed Sales, or Customer Sales / Visit Analysis.",
        "Set From/To and the filters (Customer, Item Code with F1, Supplier, Department), then GENERATE REPORT.",
        "DOWNLOAD gives the same rows as the screen.",
      ],
      roman: [
        "Reports kholein, phir C — Sales Reports group.",
        "Report chunein: Sales by day, Sales by Salesperson (C-11), Product Profit / Margin, Store Wise Sale Summary, Return Items, Top selling products, Discounted Items Detail, Missed Sales, ya Customer Sales / Visit Analysis.",
        "From/To aur filters set karein (Customer, Item Code F1 ke sath, Supplier, Department), phir GENERATE REPORT dabayein.",
        "DOWNLOAD se wohi rows milti hain jo screen par hain.",
      ],
      ur: [
        "Reports کھولیں، پھر C — Sales Reports گروپ۔",
        "رپورٹ چنیں: Sales by day، Sales by Salesperson (C-11)، Product Profit / Margin، Store Wise Sale Summary، Return Items، Top selling products، Discounted Items Detail، Missed Sales، یا Customer Sales / Visit Analysis۔",
        "From/To اور فلٹرز سیٹ کریں (Customer، Item Code F1 کے ساتھ، Supplier، Department)، پھر GENERATE REPORT دبائیں۔",
        "DOWNLOAD سے وہی قطاریں ملتی ہیں جو اسکرین پر ہیں۔",
      ],
    },
    keywords: [
      "sales report", "sales by day", "sales by salesperson", "product profit",
      "store wise", "return items report", "discounted items", "missed sales",
      "customer sales", "sales insights", "سیلز رپورٹ",
    ],
  },
  {
    id: "reports.account",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Account reports (group A): income statement, ledgers, ageing, cash position and bank summaries — the shop's money picture.",
      roman: "Account reports (group A): income statement, ledgers, ageing, cash position aur bank summaries — shop ki money picture.",
      ur: "Account رپورٹس (گروپ A): انکم اسٹیٹمنٹ، لیجرز، ایجنگ، کیش پوزیشن اور بینک سمریز — دکان کی مالی تصویر۔",
    },
    steps: {
      en: [
        "Open Reports, then the A — Account Reports group.",
        "Pick the report: Shop Income Statement (A-01), Customer Ledger (A-03), Supplier Ledger (A-04), Day Wise Bank Summary (A-27), Account Ledger, Receivable and Payable (A-05), Shop Accounting Transaction / Expense (A-06), Ageing Receivable (A-25), Date Wise Customer Receipt/Payment (A-09), Date Wise Supplier Payments (A-10), Daily Cash Position (A-23), Bank Deposit Summary (A-21), or Consolidated.",
        "Set From/To and the filters, then GENERATE REPORT.",
      ],
      roman: [
        "Reports kholein, phir A — Account Reports group.",
        "Report chunein: Shop Income Statement (A-01), Customer Ledger (A-03), Supplier Ledger (A-04), Day Wise Bank Summary (A-27), Account Ledger, Receivable and Payable (A-05), Shop Accounting Transaction / Expense (A-06), Ageing Receivable (A-25), Date Wise Customer Receipt/Payment (A-09), Date Wise Supplier Payments (A-10), Daily Cash Position (A-23), Bank Deposit Summary (A-21), ya Consolidated.",
        "From/To aur filters set karein, phir GENERATE REPORT dabayein.",
      ],
      ur: [
        "Reports کھولیں، پھر A — Account Reports گروپ۔",
        "رپورٹ چنیں: Shop Income Statement (A-01)، Customer Ledger (A-03)، Supplier Ledger (A-04)، Day Wise Bank Summary (A-27)، Account Ledger، Receivable and Payable (A-05)، Shop Accounting Transaction / Expense (A-06)، Ageing Receivable (A-25)، Date Wise Customer Receipt/Payment (A-09)، Date Wise Supplier Payments (A-10)، Daily Cash Position (A-23)، Bank Deposit Summary (A-21)، یا Consolidated۔",
        "From/To اور فلٹرز سیٹ کریں، پھر GENERATE REPORT دبائیں۔",
      ],
    },
    keywords: [
      "account report", "income statement", "ageing", "cash position", "bank summary",
      "receivable", "payable", "accounting report", "اکاؤنٹ رپورٹ", "انکم اسٹیٹمنٹ",
    ],
  },
  {
    id: "reports.stock_reports",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Stock reports (group D): average cost, snapshot, cut size, ageing (purchase and sale based), stock health and net inventory worth.",
      roman: "Stock reports (group D): average cost, snapshot, cut size, ageing (purchase aur sale based), stock health aur net inventory worth.",
      ur: "Stock رپورٹس (گروپ D): اوسط قیمت، سنیپ شاٹ، کٹ سائز، ایجنگ (خریداری اور سیل کی بنیاد پر)، اسٹاک ہیلتھ اور خالص انوینٹری مالیت۔",
    },
    steps: {
      en: [
        "Open Reports, then the D — Stock Reports group.",
        "Pick the report: Inventory Average Cost, Inventory Snapshot, Cut Size, Inventory Ageing (Purchase Based), Inventory Ageing (Sale Based), Stock Health, or Net Inventory Worth (A-02).",
        "Set the filters, then GENERATE REPORT. Stock reports are point-in-time — there is no date range on the stock itself.",
      ],
      roman: [
        "Reports kholein, phir D — Stock Reports group.",
        "Report chunein: Inventory Average Cost, Inventory Snapshot, Cut Size, Inventory Ageing (Purchase Based), Inventory Ageing (Sale Based), Stock Health, ya Net Inventory Worth (A-02).",
        "Filters set karein, phir GENERATE REPORT dabayein. Stock reports point-in-time hote hain — stock par date range nahi hoti.",
      ],
      ur: [
        "Reports کھولیں، پھر D — Stock Reports گروپ۔",
        "رپورٹ چنیں: Inventory Average Cost، Inventory Snapshot، Cut Size، Inventory Ageing (Purchase Based)، Inventory Ageing (Sale Based)، Stock Health، یا Net Inventory Worth (A-02)۔",
        "فلٹرز سیٹ کریں، پھر GENERATE REPORT دبائیں۔ Stock رپورٹس ایک وقت کی ہوتی ہیں — اسٹاک پر تاریخ کی حد نہیں ہوتی۔",
      ],
    },
    keywords: [
      "stock report", "inventory report", "inventory ageing", "stock health report",
      "net inventory worth", "average cost", "snapshot", "اسٹاک رپورٹ", "انوینٹری رپورٹ",
    ],
  },
  {
    id: "reports.audit",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Audit reports (group B): the Audit Trail (who changed what, when) and Cashier exceptions.",
      roman: "Audit reports (group B): Audit Trail (kis ne kya, kab badla) aur Cashier exceptions.",
      ur: "Audit رپورٹس (گروپ B): Audit Trail (کس نے کیا، کب بدلا) اور Cashier exceptions۔",
    },
    steps: {
      en: [
        "Open Reports, then the B — Audit Reports group.",
        "Audit Trail shows every change with the user and time. Cashier exceptions lists unusual cashier activity.",
        "Set From/To and the filters, then GENERATE REPORT.",
      ],
      roman: [
        "Reports kholein, phir B — Audit Reports group.",
        "Audit Trail mein har tabdeeli user aur time ke sath nazar aati hai. Cashier exceptions mein cashier ki ghair-mamooli activity hoti hai.",
        "From/To aur filters set karein, phir GENERATE REPORT dabayein.",
      ],
      ur: [
        "Reports کھولیں، پھر B — Audit Reports گروپ۔",
        "Audit Trail میں ہر تبدیلی صارف اور وقت کے ساتھ نظر آتی ہے۔ Cashier exceptions میں کیشیئر کی غیر معمولی سرگرمی ہوتی ہے۔",
        "From/To اور فلٹرز سیٹ کریں، پھر GENERATE REPORT دبائیں۔",
      ],
    },
    keywords: [
      "audit trail", "audit report", "cashier exceptions", "audit", "آڈٹ",
    ],
  },
  {
    id: "reports.printer",
    menu: { label: "Reports", href: "/retail/reports" },
    what: {
      en: "Receipt Printer Reports (Z / X) are the day's printer totals — Z closes the day, X is a mid-day check without closing.",
      roman: "Receipt Printer Reports (Z / X) din ke printer totals hain — Z se din band hota hai, X din ke darmiyan check hai baghair band kiye.",
      ur: "Receipt Printer Reports (Z / X) دن کے پرنٹر کل ہیں — Z سے دن بند ہوتا ہے، X دن کے درمیان چیک ہے بغیر بند کیے۔",
    },
    steps: {
      en: [
        "Open Reports, then the F — Shift Close & Printer group.",
        "Run the X report any time to check the day so far.",
        "Run the Z report at day end — it is the closing total.",
      ],
      roman: [
        "Reports kholein, phir F — Shift Close & Printer group.",
        "X report din ke darmiyan kabhi bhi chala kar ab tak ka hisaab check karein.",
        "Z report din ke end par chaliyen — ye closing total hai.",
      ],
      ur: [
        "Reports کھولیں، پھر F — Shift Close & Printer گروپ۔",
        "X رپورٹ دن کے درمیان کبھی بھی چلا کر اب تک کا حساب چیک کریں۔",
        "Z رپورٹ دن کے آخر میں چلائیں — یہ اختتامی کل ہے۔",
      ],
    },
    keywords: [
      "z report", "x report", "printer report", "z/x", "زیڈ رپورٹ",
    ],
  },
  {
    id: "branches.switch",
    menu: { label: "Branches", href: "/retail/branches" },
    what: {
      en: "Branch 1 and Branch 2 are two shops under one system — each has its own stock, customers and sales, and the data never mixes.",
      roman: "Branch 1 aur Branch 2 aik system ke neeche do shops hain — har aik ka apna stock, customers aur sales hain, aur data kabhi mix nahi hota.",
      ur: "Branch 1 اور Branch 2 ایک سسٹم کے نیچے دو دکانیں ہیں — ہر ایک کا اپنا اسٹاک، کسٹمرز اور سیلز ہیں، اور ڈیٹا کبھی ملتا نہیں۔",
    },
    steps: {
      en: [
        "Use the branch switcher in the header to change branch — Branch 1 is the default.",
        "The header always shows clearly which branch you are on (Branch 1 or Branch 2).",
        "Reports, Stock, Customers and Suppliers all follow the selected branch — a Branch 2 sale never touches Branch 1 stock.",
        "To move stock between branches, use Transfers.",
      ],
      roman: [
        "Branch badalne ke liye header mein branch switcher use karein — Branch 1 default hai.",
        "Header mein hamesha saaf likha hota hai aap kis branch par hain (Branch 1 ya Branch 2).",
        "Reports, Stock, Customers aur Suppliers sab selected branch ko follow karte hain — Branch 2 ki sale Branch 1 ke stock ko kabhi nahi chhooti.",
        "Branches ke darmiyan stock move karne ke liye Transfers use karein.",
      ],
      ur: [
        "برانچ بدلنے کے لیے ہیڈر میں برانچ سوئچر استعمال کریں — Branch 1 بطور پیش فرض ہے۔",
        "ہیڈر میں ہمیشہ صاف لکھا ہوتا ہے آپ کس برانچ پر ہیں (Branch 1 یا Branch 2)۔",
        "Reports، Stock، Customers اور Suppliers سب منتخب برانچ کو فالو کرتے ہیں — Branch 2 کی سیل Branch 1 کے اسٹاک کو کبھی نہیں چھوتی۔",
        "برانچوں کے درمیان اسٹاک منتقل کرنے کے لیے Transfers استعمال کریں۔",
      ],
    },
    keywords: [
      "branch", "branch 1", "branch 2", "switch branch", "branch badalna",
      "badlun", "branch change", "برانچ",
    ],
  },
  {
    id: "branches.manage",
    menu: { label: "Branches", href: "/retail/branches" },
    what: {
      en: "Branches is where the shop's branches are managed — names, addresses and phones.",
      roman: "Branches woh jagah hai jahan shop ki branches manage hoti hain — naam, address aur phone.",
      ur: "Branches وہ جگہ ہے جہاں دکان کی برانچیں منظم ہوتی ہیں — نام، پتہ اور فون۔",
    },
    steps: {
      en: [
        "Open Branches from the sidebar (owner/supervisor).",
        "Open a branch to see or change its name, address and phone.",
        "Branch 1 is the main branch; Branch 2 is the second shop.",
      ],
      roman: [
        "Sidebar se Branches kholein (owner/supervisor).",
        "Branch khol kar us ka naam, address aur phone dekhein ya badlein.",
        "Branch 1 main branch hai; Branch 2 doosri shop hai.",
      ],
      ur: [
        "سائیڈبار سے Branches کھولیں (مالک/سپروائزر)۔",
        "برانچ کھول کر اس کا نام، پتہ اور فون دیکھیں یا بدلیں۔",
        "Branch 1 مرکزی برانچ ہے؛ Branch 2 دوسری دکان ہے۔",
      ],
    },
    keywords: [
      "branches", "manage branches", "branch settings", "branch address",
      "برانچیں",
    ],
  },
  {
    id: "departments.manage",
    menu: { label: "Departments", href: "/retail/departments" },
    what: {
      en: "Departments group products into shop departments (for example Grocery, Household) for reports and filters.",
      roman: "Departments products ko shop departments mein group karte hain (masalan Grocery, Household), reports aur filters ke liye.",
      ur: "Departments پروڈکٹس کو دکان کے شعبوں میں گروپ کرتے ہیں (مثلاً Grocery، Household)، رپورٹس اور فلٹرز کے لیے۔",
    },
    steps: {
      en: [
        "Open Departments from the sidebar.",
        "Press Add to create a department, or open one to rename it.",
        "Assign products to the department from the product form — reports can then filter by it.",
      ],
      roman: [
        "Sidebar se Departments kholein.",
        "Add dabakar naya department banayein, ya kisi ko khol kar rename karein.",
        "Product form se products ko department mein daalein — phir reports us se filter ho sakti hain.",
      ],
      ur: [
        "سائیڈبار سے Departments کھولیں۔",
        "Add دبا کر نیا ڈیپارٹمنٹ بنائیں، یا کسی کو کھول کر نام بدلیں۔",
        "پروڈکٹ فارم سے پروڈکٹس کو ڈیپارٹمنٹ میں ڈالیں — پھر رپورٹس اس سے فلٹر ہو سکتی ہیں۔",
      ],
    },
    keywords: [
      "department", "departments", "department add", "ڈیپارٹمنٹ",
    ],
  },
  {
    id: "payroll.attendance",
    menu: { label: "Payroll & HR", href: "/payroll" },
    what: {
      en: "Attendance records who came in and out — IN and OUT punches, two a day, with present / absent / leave shown on every employee's row.",
      roman: "Attendance mein hota hai kon aaya aur gaya — IN aur OUT punches, din mein 2 dafa, har employee ki row par present / absent / leave ke sath.",
      ur: "حاضری میں ہوتا ہے کون آیا اور گیا — IN اور OUT پنچز، دن میں 2 دفعہ، ہر ملازم کی قطار پر present / absent / leave کے ساتھ۔",
    },
    steps: {
      en: [
        "Open Payroll & HR from the sidebar.",
        "Staff punch IN when they arrive and OUT when they leave (two punches a day).",
        "The Employees list shows each person's Present / Absent / Leave days for the selected month.",
        "My Attendance (sidebar) shows your own record.",
      ],
      roman: [
        "Sidebar se Payroll & HR kholein.",
        "Staff aate waqt IN aur jate waqt OUT punch karte hain (din mein 2 punches).",
        "Employees list mein har shakhs ke Present / Absent / Leave din selected month ke liye nazar aate hain.",
        "My Attendance (sidebar) mein apna record dekhein.",
      ],
      ur: [
        "سائیڈبار سے Payroll & HR کھولیں۔",
        "عملہ آتے وقت IN اور جاتے وقت OUT پنچ کرتا ہے (دن میں 2 پنچز)۔",
        "Employees فہرست میں ہر شخص کے Present / Absent / Leave دن منتخب مہینے کے لیے نظر آتے ہیں۔",
        "My Attendance (سائیڈبار) میں اپنا ریکارڈ دیکھیں۔",
      ],
    },
    keywords: [
      "attendance", "punch", "present", "absent", "leave", "hazri", "حاضری",
    ],
  },
  {
    id: "payroll.employees",
    menu: { label: "Payroll & HR", href: "/payroll" },
    what: {
      en: "Employees is the staff list — add a staff member with their login, role and branch. Salary settings live in Payroll & HR (owner only).",
      roman: "Employees staff ki list hai — staff member add karein login, role aur branch ke sath. Salary settings Payroll & HR mein hain (sirf owner).",
      ur: "Employees عملے کی فہرست ہے — عملے کا رکن شامل کریں لاگ ان، کردار اور برانچ کے ساتھ۔ تنخواہ کی سیٹنگز Payroll & HR میں ہیں (صرف مالک)۔",
    },
    steps: {
      en: [
        "Open Payroll & HR, then Employees.",
        "Press Add staff member and fill Full name, Login email, Phone, Role, Branch and Inventory section (required).",
        "Set the Login password (at least 4 characters).",
        "Save — the staff member can log in with the email and password. Salary and pay settings are not on this form; they live in Payroll & HR (owner only).",
      ],
      roman: [
        "Payroll & HR kholein, phir Employees.",
        "Add staff member dabayein aur Full name, Login email, Phone, Role, Branch aur Inventory section (required) bharein.",
        "Login password (kam se kam 4 characters) set karein.",
        "Save karein — staff member email aur password se log in kar sakta hai. Salary aur pay settings is form par nahi hain; wo Payroll & HR mein hain (sirf owner).",
      ],
      ur: [
        "Payroll & HR کھولیں، پھر Employees۔",
        "Add staff member دبائیں اور Full name، Login email، Phone، Role، Branch اور Inventory section (required) بھریں۔",
        "Login password (کم سے کم 4 حروف) سیٹ کریں۔",
        "محفوظ کریں — عملے کا رکن ای میل اور پاس ورڈ سے لاگ ان کر سکتا ہے۔ تنخواہ اور ادائیگی کی سیٹنگز اس فارم پر نہیں ہیں؛ وہ Payroll & HR میں ہیں (صرف مالک)۔",
      ],
    },
    keywords: [
      "employee", "employees", "add staff", "staff add", "staff member",
      "employee add", "ملازم", "اسٹاف",
    ],
  },
  {
    id: "payroll.salary",
    menu: { label: "Payroll & HR", href: "/payroll" },
    what: {
      en: "Payroll & HR pays the staff — monthly salary sheets from attendance, with leave and absence deductions.",
      roman: "Payroll & HR staff ko salary deta hai — attendance se monthly salary sheets, leave aur absence deductions ke sath.",
      ur: "Payroll & HR عملے کو تنخواہ دیتا ہے — حاضری سے ماہانہ تنخواہ شیٹس، چھٹی اور غیر حاضری کی کٹوتیوں کے ساتھ۔",
    },
    steps: {
      en: [
        "Open Payroll & HR (owner/supervisor).",
        "Open the salary sheet for the month — it is built from attendance (present / absent / leave).",
        "Check the sheet, correct any day if needed, then run payroll to pay.",
        "My Salary (sidebar) shows your own salary record.",
      ],
      roman: [
        "Payroll & HR kholein (owner/supervisor).",
        "Month ki salary sheet kholein — ye attendance se banti hai (present / absent / leave).",
        "Sheet check karein, zaroorat ho to kisi din ko correct karein, phir payroll run karke pay karein.",
        "My Salary (sidebar) mein apni salary record dekhein.",
      ],
      ur: [
        "Payroll & HR کھولیں (مالک/سپروائزر)۔",
        "مہینے کی تنخواہ شیٹ کھولیں — یہ حاضری سے بنتی ہے (present / absent / leave)۔",
        "شیٹ چیک کریں، ضرورت ہو تو کسی دن کو درست کریں، پھر payroll چلا کر ادا کریں۔",
        "My Salary (سائیڈبار) میں اپنی تنخواہ کا ریکارڈ دیکھیں۔",
      ],
    },
    keywords: [
      "payroll", "salary", "tankhwa", "pagar", "payroll run", "salary sheet",
      "تنخواہ",
    ],
  },
  {
    id: "payroll.leave_advance",
    menu: { label: "Payroll & HR", href: "/payroll" },
    what: {
      en: "Leave and advance requests — staff file them from My Requests; the owner/supervisor approves them in Payroll & HR.",
      roman: "Leave aur advance requests — staff My Requests se file karte hain; owner/supervisor Payroll & HR mein approve karte hain.",
      ur: "چھٹی اور پیشگی درخواستیں — عملہ My Requests سے فائل کرتا ہے؛ مالک/سپروائزر Payroll & HR میں منظور کرتا ہے۔",
    },
    steps: {
      en: [
        "To file a request: open My Requests from the sidebar, choose Leave or Advance, fill it and send.",
        "To decide one (owner/supervisor): open Payroll & HR and the leave / advance queue, then approve or reject.",
        "Approved leave shows as Leave in attendance and never deducts salary.",
      ],
      roman: [
        "Request file karne ke liye: sidebar se My Requests kholein, Leave ya Advance chunein, bharein aur bhej dein.",
        "Decide karne ke liye (owner/supervisor): Payroll & HR khol kar leave / advance queue dekhein, phir approve ya reject karein.",
        "Approved leave attendance mein Leave dikhti hai aur salary se kabhi nahi kat-ti.",
      ],
      ur: [
        "درخواست فائل کرنے کے لیے: سائیڈبار سے My Requests کھولیں، Leave یا Advance چنیں، بھریں اور بھیج دیں۔",
        "فیصلہ کرنے کے لیے (مالک/سپروائزر): Payroll & HR کھول کر leave / advance قطار دیکھیں، پھر منظور یا مسترد کریں۔",
        "منظور شدہ چھٹی حاضری میں Leave دکھتی ہے اور تنخواہ سے کبھی نہیں کٹتی۔",
      ],
    },
    keywords: [
      "leave", "advance", "leave request", "advance request", "chhutti", "chutti",
      "چھٹی", "ایڈوانس",
    ],
  },
  {
    id: "self.views",
    menu: { label: "My Salary", href: "/my-salary" },
    what: {
      en: "My Salary, My Attendance and My Requests are your own pages — your pay, your attendance and your requests, nothing else's.",
      roman: "My Salary, My Attendance aur My Requests aap ke apne pages hain — aap ki pay, aap ki attendance aur aap ki requests, aur kuch nahi.",
      ur: "My Salary، My Attendance اور My Requests آپ کے اپنے صفحات ہیں — آپ کی تنخواہ، آپ کی حاضری اور آپ کی درخواستیں، اور کچھ نہیں۔",
    },
    steps: {
      en: [
        "Open My Salary to see your own salary record.",
        "Open My Attendance to see your own IN/OUT punches and days.",
        "Open My Requests to file a leave or advance request and to see its decision.",
      ],
      roman: [
        "Apni salary record dekhne ke liye My Salary kholein.",
        "Apne IN/OUT punches aur din dekhne ke liye My Attendance kholein.",
        "Leave ya advance request file karne aur us ka faisla dekhne ke liye My Requests kholein.",
      ],
      ur: [
        "اپنی تنخواہ کا ریکارڈ دیکھنے کے لیے My Salary کھولیں۔",
        "اپنے IN/OUT پنچز اور دن دیکھنے کے لیے My Attendance کھولیں۔",
        "چھٹی یا پیشگی درخواست فائل کرنے اور اس کا فیصلہ دیکھنے کے لیے My Requests کھولیں۔",
      ],
    },
    keywords: [
      "my salary", "my attendance", "my requests", "meri salary", "meri hazri",
      "میری تنخواہ",
    ],
  },
  {
    id: "settings.counter",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Counter Behaviour (System Configuration) sets how the counter acts — entry, printing and till behaviour.",
      roman: "Counter Behaviour (System Configuration) se tay hota hai counter kaisa behave kare — entry, printing aur till behaviour.",
      ur: "Counter Behaviour (System Configuration) سے طے ہوتا ہے کاؤنٹر کیسا برتاؤ کرے — انٹری، پرنٹنگ اور ٹل کا برتاؤ۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Counter Behaviour card and change what you need, then save.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Counter Behaviour card khol kar jo badalna hai badlein, phir save karein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Counter Behaviour کارڈ کھول کر جو بدلنا ہے بدلیں، پھر محفوظ کریں۔",
      ],
    },
    keywords: [
      "counter behaviour", "counter settings", "counter setting",
      "کاؤنٹر سیٹنگز",
    ],
  },
  {
    id: "settings.cash",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Cash Handling (System Configuration) sets the cash rules — opening float, safe drops and the cash drawer.",
      roman: "Cash Handling (System Configuration) se cash ke rules tay hote hain — opening float, safe drops aur cash drawer.",
      ur: "Cash Handling (System Configuration) سے نقدی کے قواعد طے ہوتے ہیں — اوپننگ فلوٹ، سیف ڈراپس اور کیش دراز۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Cash Handling card and change what you need, then save.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Cash Handling card khol kar jo badalna hai badlein, phir save karein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Cash Handling کارڈ کھول کر جو بدلنا ہے بدلیں، پھر محفوظ کریں۔",
      ],
    },
    keywords: [
      "cash handling", "cash settings", "opening float", "safe drop", "cash drawer",
      "کیش ہینڈلنگ",
    ],
  },
  {
    id: "settings.business",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Business Profile (System Configuration) is the shop's own details — name, address and phone, printed on every slip.",
      roman: "Business Profile (System Configuration) shop ki apni details hain — naam, address aur phone, har slip par print hota hai.",
      ur: "Business Profile (System Configuration) دکان کی اپنی تفصیلات ہیں — نام، پتہ اور فون، ہر پرچی پر پرنٹ ہوتا ہے۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Business Profile card, change the name, address or phone, then save.",
        "The slip shows the new details from the next bill.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Business Profile card khol kar naam, address ya phone badlein, phir save karein.",
        "Agli bill se slip par nayi details nazar aayengi.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Business Profile کارڈ کھول کر نام، پتہ یا فون بدلیں، پھر محفوظ کریں۔",
        "اگلے بل سے پرچی پر نئی تفصیلات نظر آئیں گی۔",
      ],
    },
    keywords: [
      "business profile", "shop name", "shop ka naam", "shop address",
      "shop phone", "shop details", "دکان کا نام",
    ],
  },
  {
    id: "settings.stock_pricing",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Stock & Pricing Operations (System Configuration) sets how stock and prices behave — low-stock levels, expiry warnings and pricing rules.",
      roman: "Stock & Pricing Operations (System Configuration) se tay hota hai stock aur prices kaisa behave karein — low-stock levels, expiry warnings aur pricing rules.",
      ur: "Stock & Pricing Operations (System Configuration) سے طے ہوتا ہے اسٹاک اور قیمتیں کیسا برتاؤ کریں — کم اسٹاک کی سطحیں، ایکسپائری وارننگز اور قیمتوں کے قواعد۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Stock & Pricing Operations card and change what you need, then save.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Stock & Pricing Operations card khol kar jo badalna hai badlein, phir save karein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Stock & Pricing Operations کارڈ کھول کر جو بدلنا ہے بدلیں، پھر محفوظ کریں۔",
      ],
    },
    keywords: [
      "stock pricing", "stock operations", "pricing operations", "low stock level",
      "اسٹاک سیٹنگز",
    ],
  },
  {
    id: "settings.roles",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Users is the one tab for users and security: add users there and tick each person's access in the access matrix (Counter 1, Counter 2, everyone).",
      roman: "Roles & Access (System Configuration) se tay hota hai kon sa role kon si screen khol sakta hai. Security Users usi area ki users list hai.",
      ur: "Roles & Access (System Configuration) سے طے ہوتا ہے کون سا کردار کون سی اسکرین کھول سکتا ہے۔ Security Users اسی حصے کی صارفین کی فہرست ہے۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Roles & Access card to allow or block a module per role.",
        "Open Users from the sidebar — the access matrix there ticks what each user may do.",
        "The owner can never be restricted.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Roles & Access card khol kar har role ke liye module allow ya block karein.",
        "Roles list manage karne ke liye sidebar se Security Users kholein.",
        "Owner ko kabhi restrict nahi kiya ja sakta.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Roles & Access کارڈ کھول کر ہر کردار کے لیے ماڈیول اجازت دیں یا روکیں۔",
        "کرداروں کی فہرست منظم کرنے کے لیے سائیڈبار سے Security Users کھولیں۔",
        "مالک کو کبھی محدود نہیں کیا جا سکتا۔",
      ],
    },
    keywords: [
      "roles", "roles and access", "security users", "permissions", "access control",
      "رولز", "اجازتیں",
    ],
  },
  {
    id: "settings.hours",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Store Hours (System Configuration) sets the shop's opening and closing hours.",
      roman: "Store Hours (System Configuration) se shop ke khulne aur band hone ke hours tay hote hain.",
      ur: "Store Hours (System Configuration) سے دکان کے کھلنے اور بند ہونے کے اوقات طے ہوتے ہیں۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Store Hours card, set the hours and save.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Store Hours card khol kar hours set karein aur save karein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Store Hours کارڈ کھول کر اوقات سیٹ کریں اور محفوظ کریں۔",
      ],
    },
    keywords: [
      "store hours", "opening hours", "shop hours", "shop timing", "دکان کے اوقات",
    ],
  },
  {
    id: "settings.scale",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Weighing Scale Test (System Configuration) checks the weighing scale connection before you use it at the counter.",
      roman: "Weighing Scale Test (System Configuration) se counter par istemal se pehle weighing scale ka connection check hota hai.",
      ur: "Weighing Scale Test (System Configuration) سے کاؤنٹر پر استعمال سے پہلے وزن کرنے والی مشین کا کنکشن چیک ہوتا ہے۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Weighing Scale Test card and run the test.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Weighing Scale Test card khol kar test chaliyen.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Weighing Scale Test کارڈ کھول کر ٹیسٹ چلائیں۔",
      ],
    },
    keywords: [
      "weighing scale", "scale test", "weight scale", "tarazu", "ترازو",
    ],
  },
  {
    id: "settings.data_reset",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Data Reset (System Configuration) wipes shop data for a fresh start — it is destructive, so it asks first.",
      roman: "Data Reset (System Configuration) se shop ka data saaf karke fresh start hota hai — ye destructive hai, is liye pehle poochta hai.",
      ur: "Data Reset (System Configuration) سے دکان کا ڈیٹا صاف کر کے نئی شروعات ہوتی ہے — یہ تباہ کن ہے، اس لیے پہلے پوچھتا ہے۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Data Reset card, read what it will delete, and confirm only if you are sure.",
        "Take a backup first from Settings → Backup & Import.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Data Reset card khol kar parhein kya delete hoga, aur sirf tab confirm karein jab yaqeen ho.",
        "Pehle Settings → Backup & Import se backup lein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Data Reset کارڈ کھول کر پڑھیں کیا حذف ہوگا، اور صرف تب تصدیق کریں جب یقین ہو۔",
        "پہلے Settings → Backup & Import سے بیک اپ لیں۔",
      ],
    },
    keywords: [
      "data reset", "reset data", "wipe data", "fresh start", "data delete",
      "ڈیٹا ری سیٹ",
    ],
  },
  {
    id: "settings.month_close",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Month Closing (System Configuration) closes a month so its figures are frozen for reports.",
      roman: "Month Closing (System Configuration) se mahina band hota hai taake us ke figures reports ke liye freeze ho jayein.",
      ur: "Month Closing (System Configuration) سے مہینہ بند ہوتا ہے تاکہ اس کے اعداد رپورٹس کے لیے منجمد ہو جائیں۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Month Closing card, pick the month and close it.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Month Closing card khol kar month chunein aur close karein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Month Closing کارڈ کھول کر مہینہ چنیں اور بند کریں۔",
      ],
    },
    keywords: [
      "month closing", "close month", "month close", "مہینہ بند",
    ],
  },
  {
    id: "settings.tax_fbr",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Tax & FBR (System Configuration) sets the tax profiles and the FBR link (POS ID, NTN, test/live mode) for receipts.",
      roman: "Tax & FBR (System Configuration) se tax profiles aur FBR link tay hota hai (POS ID, NTN, test/live mode), receipts ke liye.",
      ur: "Tax & FBR (System Configuration) سے ٹیکس پروفائلز اور FBR لنک طے ہوتا ہے (POS ID، NTN، test/live موڈ)، رسیدوں کے لیے۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Tax & FBR card and fill the POS ID, NTN and mode, then save.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Tax & FBR card khol kar POS ID, NTN aur mode bharein, phir save karein.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Tax & FBR کارڈ کھول کر POS ID، NTN اور موڈ بھریں، پھر محفوظ کریں۔",
      ],
    },
    keywords: [
      "tax", "fbr", "gst", "ntn", "tax settings", "ٹیکس", "ایف بی آر",
    ],
  },
  {
    id: "settings.platform",
    menu: { label: "Settings", href: "/settings" },
    what: {
      en: "Settings (the Settings home) holds Taxes, Payment Methods, Branches, FBR Integration, Display and Backup & Import.",
      roman: "Settings (Settings home) mein Taxes, Payment Methods, Branches, FBR Integration, Display aur Backup & Import hain.",
      ur: "Settings (Settings ہوم) میں Taxes، Payment Methods، Branches، FBR Integration، Display اور Backup & Import ہیں۔",
    },
    steps: {
      en: [
        "Open Settings from the sidebar (owner only).",
        "Taxes: tax profiles (GST, PRA…) and the default rate.",
        "Payment Methods: cash, card and wallets — what the till accepts.",
        "Display: which cards and sections appear on the Home dashboard.",
        "Backup & Import: download a full backup of your shop, or restore from one.",
      ],
      roman: [
        "Sidebar se Settings kholein (sirf owner).",
        "Taxes: tax profiles (GST, PRA…) aur default rate.",
        "Payment Methods: cash, card aur wallets — till kya accept karta hai.",
        "Display: Home dashboard par kon se cards aur sections nazar aayenge.",
        "Backup & Import: apni shop ka full backup download karein, ya us se restore karein.",
      ],
      ur: [
        "سائیڈبار سے Settings کھولیں (صرف مالک)۔",
        "Taxes: ٹیکس پروفائلز (GST، PRA…) اور ڈیفالٹ شرح۔",
        "Payment Methods: کیش، کارڈ اور والیٹس — ٹل کیا قبول کرتا ہے۔",
        "Display: Home ڈیش بورڈ پر کون سے کارڈز اور حصے نظر آئیں گے۔",
        "Backup & Import: اپنی دکان کا مکمل بیک اپ ڈاؤن لوڈ کریں، یا اس سے بحال کریں۔",
      ],
    },
    keywords: [
      "settings", "setting", "payment methods", "taxes", "display settings",
      "backup", "import", "سیٹنگز", "بیک اپ",
    ],
  },
  {
    id: "settings.color_scheme",
    menu: { label: "System Configuration", href: "/retail/settings" },
    what: {
      en: "Color Scheme (System Configuration) lets the owner build the shop's own light-mode and dark-mode colours — including button colours — instead of using the default green.",
      roman: "Color Scheme (System Configuration) se owner shop ke apne light-mode aur dark-mode colours bana sakta hai — button colours ke sath — default green ki jagah.",
      ur: "Color Scheme (System Configuration) سے مالک دکان کے اپنے لائٹ موڈ اور ڈارک موڈ کے رنگ بنا سکتا ہے — بٹن کے رنگوں سمیت — ڈیفالٹ سبز کی جگہ۔",
    },
    steps: {
      en: [
        "Open System Configuration from the sidebar (owner only).",
        "Open the Color Scheme card.",
        "Pick a preset — Alkareem default, Royal Blue, Gold, Teal, Violet or Crimson — or set each colour yourself with the picker or hex, for Light and Dark separately.",
        "Watch the live preview, then press Save. Reset returns to the default colours.",
      ],
      roman: [
        "Sidebar se System Configuration kholein (sirf owner).",
        "Color Scheme card kholein.",
        "Preset chunein — Alkareem default, Royal Blue, Gold, Teal, Violet ya Crimson — ya har colour khud set karein picker ya hex se, Light aur Dark ke liye alag alag.",
        "Live preview dekhein, phir Save dabayein. Reset se default colours wapas aate hain.",
      ],
      ur: [
        "سائیڈبار سے System Configuration کھولیں (صرف مالک)۔",
        "Color Scheme کارڈ کھولیں۔",
        "پری سیٹ چنیں — Alkareem default، Royal Blue، Gold، Teal، Violet یا Crimson — یا ہر رنگ خود سیٹ کریں پکر یا ہیکس سے، Light اور Dark کے لیے الگ الگ۔",
        "لائیو پیش نظارہ دیکھیں، پھر Save دبائیں۔ Reset سے ڈیفالٹ رنگ واپس آتے ہیں۔",
      ],
    },
    keywords: [
      "color scheme", "colour scheme", "theme", "dark mode", "light mode",
      "button color", "button colour", "colors", "colours", "رنگ",
    ],
  },
  {
    id: "day_close",
    menu: { label: "Shift Close", href: "/retail/day-close" },
    what: {
      en: "Shift Close ends the day — it counts the drawer, checks the cash against what should be there, and closes the day's books.",
      roman: "Shift Close se din band hota hai — drawer gintee hoti hai, cash ko us se milaya jata hai jo hona chahiye, aur din ke books band hote hain.",
      ur: "Shift Close سے دن بند ہوتا ہے — دراز گنتی ہوتی ہے، نقدی کو اس سے ملایا جاتا ہے جو ہونی چاہیے، اور دن کی کتابیں بند ہوتی ہیں۔",
    },
    steps: {
      en: [
        "Open Shift Close from the sidebar (owner/supervisor).",
        "The Cash Drawer Note card shows Expected cash (opening float + cash sale + money received − expenses − safe drops).",
        "Count the drawer by denominations (notes Rs 5000/1000/500/100/50/20/10 and coins Rs 5/2/1) — Enter walks the fields, Enter on the last one saves.",
        "The difference shows at once: SHORT in red, EXTRA in green, exact 0 is Balanced. Then close the day.",
      ],
      roman: [
        "Sidebar se Shift Close kholein (owner/supervisor).",
        "Cash Drawer Note card mein Expected cash nazar aata hai (opening float + cash sale + money received − expenses − safe drops).",
        "Drawer ko denominations se ginein (notes Rs 5000/1000/500/100/50/20/10 aur coins Rs 5/2/1) — Enter se fields badalte hain, aakhri par Enter se save hota hai.",
        "Farq foran nazar aata hai: SHORT laal mein, EXTRA hare mein, exact 0 Balanced hai. Phir din band karein.",
      ],
      ur: [
        "سائیڈبار سے Shift Close کھولیں (مالک/سپروائزر)۔",
        "Cash Drawer Note کارڈ میں Expected cash نظر آتا ہے (opening float + cash sale + money received − expenses − safe drops)۔",
        "دراز کو مالیتوں سے گنیں (نوٹ Rs 5000/1000/500/100/50/20/10 اور سکے Rs 5/2/1) — Enter سے فیلڈز بدلتے ہیں، آخری پر Enter سے محفوظ ہوتا ہے۔",
        "فرق فوراً نظر آتا ہے: SHORT سرخ میں، EXTRA سبز میں، بالکل 0 Balanced ہے۔ پھر دن بند کریں۔",
      ],
    },
    keywords: [
      "day close", "close day", "day closing", "close the day", "end the day",
      "band", "cash drawer", "drawer note", "expected cash", "counted cash",
      "دن بند", "ڈے کلوز", "دراز",
    ],
  },
  {
    id: "sales.view",
    menu: { label: "Sales", href: "/retail/sales" },
    what: {
      en: "Sales is the bills list — every completed bill with its items, total and payment, searchable by number, customer or date.",
      roman: "Sales bills ki list hai — har mukammal bill items, total aur payment ke sath, number, customer ya date se searchable.",
      ur: "Sales بلوں کی فہرست ہے — ہر مکمل بل آئٹمز، کل اور ادائیگی کے ساتھ، نمبر، کسٹمر یا تاریخ سے قابلِ تلاش۔",
    },
    steps: {
      en: [
        "Open Sales from the sidebar.",
        "Use Bill Search to find a bill by number, customer or date.",
        "Open a bill to see its detail, reprint it, or send it on WhatsApp (Send on WhatsApp button).",
      ],
      roman: [
        "Sidebar se Sales kholein.",
        "Bill Search se bill number, customer ya date se dhoondein.",
        "Bill khol kar us ki detail dekhein, dobara print karein, ya WhatsApp par bhejein (Send on WhatsApp button).",
      ],
      ur: [
        "سائیڈبار سے Sales کھولیں۔",
        "Bill Search سے بل نمبر، کسٹمر یا تاریخ سے ڈھونڈیں۔",
        "بل کھول کر اس کی تفصیل دیکھیں، دوبارہ پرنٹ کریں، یا WhatsApp پر بھیجیں (Send on WhatsApp بٹن)۔",
      ],
    },
    keywords: [
      "sales", "bills", "bill list", "sales dekhna", "bills dekhna", "بلز", "سیلز",
    ],
  },
  {
    id: "expenses.add",
    menu: { label: "Expenses", href: "/retail/expenses" },
    what: {
      en: "Expenses records the shop's spending — rent, electricity, transport — so the income statement is true.",
      roman: "Expenses mein shop ke kharchay record hote hain — rent, electricity, transport — taake income statement sahi ho.",
      ur: "Expenses میں دکان کے اخراجات ریکارڈ ہوتے ہیں — کرایہ، بجلی، ٹرانسپورٹ — تاکہ انکم اسٹیٹمنٹ درست ہو۔",
    },
    steps: {
      en: [
        "Open Expenses from the sidebar (owner/supervisor).",
        "Press Add, fill the amount, head and date, then save.",
        "The expense shows in the Shop Accounting Transaction / Expense Report (A-06).",
      ],
      roman: [
        "Sidebar se Expenses kholein (owner/supervisor).",
        "Add dabayein, amount, head aur date bharein, phir save karein.",
        "Expense Shop Accounting Transaction / Expense Report (A-06) mein nazar aayega.",
      ],
      ur: [
        "سائیڈبار سے Expenses کھولیں (مالک/سپروائزر)۔",
        "Add دبائیں، رقم، ہیڈ اور تاریخ بھریں، پھر محفوظ کریں۔",
        "خرچہ Shop Accounting Transaction / Expense Report (A-06) میں نظر آئے گا۔",
      ],
    },
    keywords: [
      "expense", "expenses", "kharcha", "expense add", "خرچہ", "اخراجات",
    ],
  },
  {
    id: "manual_profits",
    menu: { label: "Other Income", href: "/retail/manual-profits" },
    what: {
      en: "Other Income records profit that did not come from a bill — other income the shop earned.",
      roman: "Other Income woh profit record karta hai jo bill se nahi aaya — shop ki doosri income.",
      ur: "Other Income وہ منافع ریکارڈ کرتا ہے جو بل سے نہیں آیا — دکان کی دوسری آمدنی۔",
    },
    steps: {
      en: [
        "Open Other Income from the sidebar (owner/supervisor).",
        "Press Add, fill the amount and reason, then save.",
      ],
      roman: [
        "Sidebar se Other Income kholein (owner/supervisor).",
        "Add dabayein, amount aur wajah bharein, phir save karein.",
      ],
      ur: [
        "سائیڈبار سے Other Income کھولیں (مالک/سپروائزر)۔",
        "Add دبائیں، رقم اور وجہ بھریں، پھر محفوظ کریں۔",
      ],
    },
    keywords: [
      "manual profit", "manual profits", "other income", "دوسری آمدنی",
    ],
  },
  {
    id: "dashboard.home",
    menu: { label: "Retail Dashboard", href: "/retail/dashboard" },
    what: {
      en: "The Retail Dashboard is the shop's home screen — today's sales, graphs, top products and low stock at a glance.",
      roman: "Retail Dashboard shop ki home screen hai — aaj ki sale, graphs, top products aur low stock aik nazar mein.",
      ur: "Retail Dashboard دکان کی ہوم اسکرین ہے — آج کی سیل، گرافس، ٹاپ پروڈکٹس اور کم اسٹاک ایک نظر میں۔",
    },
    steps: {
      en: [
        "Open Retail Dashboard from the sidebar.",
        "The hero counters show today's sales and bills; the graphs show the 14-day trend and payment split.",
        "Use Settings → Display to choose which cards appear on the Home dashboard.",
      ],
      roman: [
        "Sidebar se Retail Dashboard kholein.",
        "Hero counters mein aaj ki sale aur bills nazar aate hain; graphs mein 14-din ka trend aur payment split hota hai.",
        "Settings → Display se chunein Home dashboard par kon se cards nazar aayenge.",
      ],
      ur: [
        "سائیڈبار سے Retail Dashboard کھولیں۔",
        "ہیرو کاؤنٹرز میں آج کی سیل اور بل نظر آتے ہیں؛ گرافس میں 14 دن کا رجحان اور ادائیگی کی تقسیم ہوتی ہے۔",
        "Settings → Display سے چنیں Home ڈیش بورڈ پر کون سے کارڈز نظر آئیں گے۔",
      ],
    },
    keywords: [
      "dashboard", "home", "home screen", "graphs", "ڈیش بورڈ", "ہوم",
    ],
  },
  {
    id: "login_pin",
    menu: { label: "Sale And Return", href: "/retail/counter" },
    what: {
      en: "Login signs a staff member in with username + password. Sensitive actions (voids, approvals, day close) ask for a supervisor password at the moment of the action.",
      roman: "Login se staff member username + password se sign in hota hai. Sensitive actions (voids, approvals, day close) ke waqt supervisor password manga jata hai.",
      ur: "لاگ ان سے عملے کا رکن یوزر نیم + پاس ورڈ سے سائن ان ہوتا ہے۔ حساس اقدامات (voids، منظوریاں، day close) کے وقت سپروائزر پاس ورڈ مانگا جاتا ہے۔",
    },
    steps: {
      en: [
        "Open the POS and sign in with your email and password.",
        "When an action asks for a supervisor password, type the supervisor password and press Enter.",
        "If you forget your password, ask the owner — only the owner can reset it from the Users screen.",
        "Log out from the header when you leave the till so the next person signs in as themselves.",
      ],
      roman: [
        "POS khol kar email aur password se sign in karein.",
        "Jab koi action supervisor password maange to supervisor password likhein aur Enter dabayein.",
        "Password bhool jayein to owner se poochein — sirf owner Users screen se reset kar sakta hai.",
        "Till chhorne se pehle header se log out karein taake agla shakhs apne naam se sign in kare.",
      ],
      ur: [
        "POS کھول کر ای میل اور پاس ورڈ سے سائن ان کریں۔",
        "جب کوئی اقدام سپروائزر پاس ورڈ مانگے تو سپروائزر پاس ورڈ لکھیں اور Enter دبائیں۔",
        "پاس ورڈ بھول جائیں تو مالک سے پوچھیں — صرف مالک Users اسکرین سے ری سیٹ کر سکتا ہے۔",
        "ٹل چھوڑنے سے پہلے ہیڈر سے لاگ آؤٹ کریں تاکہ اگلا شخص اپنے نام سے سائن ان کرے۔",
      ],
    },
    keywords: [
      "login", "log in", "sign in", "pin", "password", "log out", "logout",
      "لاگ ان", "پن", "پاس ورڈ",
    ],
  },
  {
    id: "find.search",
    menu: { label: "AI Assistant", href: "/assistant" },
    what: {
      en: "Find (the sidebar search box) jumps to any screen — type a name and pick it. The AI Assistant answers how-to questions about the whole software.",
      roman: "Find (sidebar search box) se kisi bhi screen par jump karein — naam likhein aur chunein. AI Assistant pure software ke bare mein how-to sawal ka jawab deta hai.",
      ur: "Find (سائیڈبار سرچ باکس) سے کسی بھی اسکرین پر جائیں — نام لکھیں اور چنیں۔ AI Assistant پورے سافٹ ویئر کے بارے میں کیسے کریں کے سوال کا جواب دیتا ہے۔",
    },
    steps: {
      en: [
        "Type the screen name in the Find box at the top of the sidebar.",
        "Pick the screen from the list to open it.",
        "If you need steps for something, tap Asan (bottom-left corner) or open AI Assistant and ask — in English, Roman Urdu or Urdu.",
      ],
      roman: [
        "Sidebar ke upar Find box mein screen ka naam likhein.",
        "List se screen chunein to wo khul jayegi.",
        "Kisi kaam ke steps chahiye hon to Asan par tap karein (neeche-left corner) ya AI Assistant khol kar poochein — English, Roman Urdu ya Urdu mein.",
      ],
      ur: [
        "سائیڈبار کے اوپر Find باکس میں اسکرین کا نام لکھیں۔",
        "فہرست سے اسکرین چنیں تو وہ کھل جائے گی۔",
        "کسی کام کے مراحل چاہیے ہوں تو Asan پر ٹیپ کریں (نیچے بائیں کونا) یا AI Assistant کھول کر پوچھیں — انگریزی، رومن اردو یا اردو میں۔",
      ],
    },
    keywords: [
      "find", "search", "search screen", "dhoondna", "find karna", "تلاش",
      "ai assistant", "asan", "help", "madad", "guide", "guidance", "مدد",
    ],
  },
  {
    id: "users.manage",
    menu: { label: "Users", href: "/retail/users" },
    what: {
      en: "Users is where the owner adds staff logins — role, email and password, with supervisor rails (a supervisor can never create or touch an owner account, or delete themselves).",
      roman: "Users woh jagah hai jahan owner staff logins add karta hai — role, email aur password, supervisor rails ke sath (supervisor owner account kabhi create ya touch nahi kar sakta, aur khud ko delete nahi kar sakta).",
      ur: "Users وہ جگہ ہے جہاں مالک عملے کے لاگ ان شامل کرتا ہے — کردار، ای میل اور پاس ورڈ، سپروائزر ریلز کے ساتھ (سپروائزر مالک کا اکاؤنٹ کبھی بنا یا چھو نہیں سکتا، اور خود کو حذف نہیں کر سکتا)۔",
    },
    steps: {
      en: [
        "Open Users from the sidebar (owner + supervisor).",
        "Press Add, fill the name, email, role and password, then save.",
        "To remove someone, deactivate them — their history stays safe.",
      ],
      roman: [
        "Sidebar se Users kholein (owner + supervisor).",
        "Add dabayein, naam, email, role aur password bharein, phir save karein.",
        "Kisi ko hatane ke liye deactivate karein — us ki history mehfooz rehti hai.",
      ],
      ur: [
        "سائیڈبار سے Users کھولیں (مالک + سپروائزر)۔",
        "Add دبائیں، نام، ای میل، کردار اور پاس ورڈ بھریں، پھر محفوظ کریں۔",
        "کسی کو ہٹانے کے لیے غیر فعال کریں — اس کی تاریخ محفوظ رہتی ہے۔",
      ],
    },
    keywords: [
      "user", "users", "add user", "staff login", "create user", "user add",
      "صارف", "یوزر",
    ],
  },
];
