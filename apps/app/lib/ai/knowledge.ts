// POS Knowledge Base — the assistant's product knowledge.
//
// WHY this exists: the fact layer (lib/ai/facts.ts) knows today's
// FIGURES but nothing about how the product WORKS, so how-to and
// advice questions ("receipt print kaise karun?", "customers
// barhane ka mashwara do") died on a data-only refusal (proven live,
// 17 Oct 2026). This module is the curated, code-versioned product
// manual the conversational path answers from: sections distilled
// from the system's own documentation and demo guide.
//
// RULES the sections are written under:
//   * Product facts come ONLY from here — the answering model is
//     instructed to never invent a feature, setting or behaviour
//     that is not in the retrieved sections.
//   * Sections are role-tagged with the SAME access rules as the
//     screens they describe (payroll knowledge is owner-only,
//     inventory/reports owner+supervisor, till/kitchen flows for the
//     roles that run them). A role never receives guidance for a
//     module it cannot open.
//   * Bodies are short prose in plain English; the model mirrors the
//     user's language when it phrases the answer.

export interface KbSection {
  id: string;
  title: string;
  /** Match terms: English + Roman Urdu (+ a few Urdu-script words).
   *  Latin terms match on word boundaries; multi-word terms and
   *  Urdu-script terms match as substrings. */
  keywords: string[];
  /** When set, only these roles may receive the section. */
  roles?: readonly string[];
  body: string;
  /** The same content in Urdu script. An Urdu-script question is
   *  answered from THIS text — deterministically, in the asker's
   *  own script — never from the English body through the small
   *  local model (staging fix, 19 Oct 2026: the model answered the
   *  پرنٹر question in English off the English body). English UI
   *  labels stay English inside the Urdu text, exactly like the
   *  guidance templates. Every section carries one; the parity
   *  tests fail if a section is missing it. */
  bodyUr: string;
  /** The same content in Roman Urdu (Latin script). A Roman Urdu
   *  question is answered from THIS text — deterministically, in
   *  the asker's own script — mirroring the Urdu-script fix
   *  exactly (Audit v2 #11: KB topics printing + offline answered
   *  in English to Roman Urdu questions because the deterministic
   *  fallback returned `body` for every non-Urdu ask and
   *  knowledgeBlock handed the model the English body for
   *  "roman"). English UI labels stay English inside the Roman
   *  text, exactly like the guidance templates. Every section
   *  carries one; the parity tests fail if a section is missing
   *  it. */
  bodyRoman: string;
}

const ALL = undefined; // no roles field = every signed-in role
const MANAGERS = ["owner", "supervisor"] as const;
const OWNER = ["owner"] as const;

export const KB_SECTIONS: KbSection[] = [
  {
    id: "printing",
    title: "Printing receipts (paper, long slips)",
    keywords: [
      "print", "printer", "printing", "paper", "receipt print", "slip",
      "lambi", "lambee", "80mm", "58mm", "112mm", "kiosk",
      "پرنٹ", "پرنٹر", "رسید", "کاغذ",
    ],
    roles: ALL,
    body:
      "Receipts print through the browser's print path — any printer brand works. In the print dialog choose paper size \"80mm x Receipt\" (automatic length, never a fixed 200mm), Margins: None, and Headers and footers OFF; the destination must be the real printer, not a virtual one. The slip's own width is a restaurant setting (Settings → Invoice Studio / receipt settings: 58, 80 or 112mm, or A4 for office printing); 80mm is the standard. If a slip still comes out as a long sheet, print through Chrome's SYSTEM dialog (Ctrl+Shift+P) instead of Chrome's own preview. The permanent till setup: make the receipt printer the Windows default printer and run the POS from a Chrome shortcut with --kiosk-printing, so slips print directly with no dialog at all.",
    bodyUr:
      "رسیدیں براؤزر کے پرنٹ راستے سے چھپتی ہیں — کسی بھی کمپنی کا پرنٹر چلتا ہے۔ پرنٹ ڈائیلاگ میں کاغذ کا سائز \"80mm x Receipt\" منتخب کریں (لمبائی خودکار ہوتی ہے، کبھی مقررہ 200mm نہیں)، Margins: None رکھیں اور Headers and footers بند کر دیں؛ پرنٹر اصلی والا منتخب کریں، ورچوئل نہیں۔ پرچی کی چوڑائی ریستوران کی سیٹنگ ہے (Settings ← Invoice Studio / receipt settings: 58، 80 یا 112mm، یا دفتری پرنٹ کے لیے A4)؛ 80mm معیاری ہے۔ اگر پرچی پھر بھی لمبی شیٹ کی صورت نکلے تو Chrome کے اپنے پریویو کے بجائے SYSTEM ڈائیلاگ (Ctrl+Shift+P) سے پرنٹ کریں۔ ٹل کا مستقل حل: رسید والے پرنٹر کو Windows کا default printer بنا دیں اور POS کو Chrome شارٹ کٹ سے --kiosk-printing کے ساتھ چلائیں، پھر پرچیاں بغیر کسی ڈائیلاگ کے سیدھی چھپتی ہیں۔",
    bodyRoman:
      "Receipts browser ke print path se chhapti hain — kisi bhi company ka printer chalta hai. Print dialog mein paper size \"80mm x Receipt\" chunein (length automatic hoti hai, kabhi fixed 200mm nahi), Margins: None rakhein aur Headers and footers OFF kar dein; destination asli printer hona chahiye, virtual nahi. Slip ki apni width restaurant ki setting hai (Settings → Invoice Studio / receipt settings: 58, 80 ya 112mm, ya office printing ke liye A4); 80mm standard hai. Agar slip phir bhi lambi sheet ki surat nikle to Chrome ke apne preview ki bajaye SYSTEM dialog (Ctrl+Shift+P) se print karein. Till ka permanent setup: receipt printer ko Windows ka default printer bana dein aur POS ko Chrome shortcut se --kiosk-printing ke saath chalayein, to slips baghair kisi dialog ke seedhi chhapti hain.",
  },
  {
    id: "slips",
    title: "Kitchen KOT, pre-bill and session slip",
    keywords: [
      "slip lambi", "lambi slip", "slip", "kot", "kitchen copy", "kot print",
      "pre-bill", "pre bill", "prebill", "bill print", "session slip",
      "long slip", "extra paper", "blank paper", "not a paid", "پرچی",
    ],
    roles: ALL,
    body:
      "Three extra slips exist besides the customer receipt. The KOT (kitchen copy) prints only the items of that round for the kitchen, WITH per-line prices and an Items total — and the cashier's copy of the same slip additionally carries the full bill (subtotal, discount, service charge, tax and total). Variant items print as (Half) or (Full) wherever chosen. A copy is marked REPRINT only when that same copy was genuinely printed before; the first kitchen copy of an order carries no REPRINT mark. The kitchen screen's own cards stay price-free; prices belong on the printed slips. The pre-bill (Print bill on the till or an order) is stamped \"BILL — NOT A PAID RECEIPT\" and never consumes an FBR invoice number. The session-close slip prints from the close screen using the close summary; a past session's slip can be reprinted from Reports → Z-report → Print. All of them use the same browser print path as receipts.",
    bodyUr:
      "کسٹمر رسید کے علاوہ تین مزید پرچیاں ہیں۔ KOT (کچن کاپی) میں صرف اس راؤنڈ کے آئٹمز چھپتے ہیں، ہر آئٹم کی قیمت کے ساتھ اور Items total کے ساتھ — اور اسی پرچی کی کیشیئر کاپی پر مکمل بل بھی ہوتا ہے (subtotal، discount، service charge، tax اور total)۔ Variant والے آئٹمز (Half) یا (Full) کے ساتھ چھپتے ہیں۔ کسی کاپی پر REPRINT صرف تب لکھا ہوتا ہے جب وہی کاپی پہلے واقعی پرنٹ ہو چکی ہو؛ کسی آرڈر کی پہلی کچن کاپی پر REPRINT نہیں ہوتا۔ کچن اسکرین کے اپنے کارڈز پر قیمتیں نہیں ہوتیں؛ قیمتیں صرف پرنٹ شدہ پرچیوں پر ہوتی ہیں۔ پری بل (ٹل یا آرڈر پر Print bill) پر \"BILL — NOT A PAID RECEIPT\" کی مہر ہوتی ہے اور اس سے FBR انوائس نمبر کبھی خرچ نہیں ہوتا۔ سیشن بند کرنے کی پرچی close اسکرین سے close summary کے ساتھ چھپتی ہے؛ پرانے سیشن کی پرچی Reports ← Z-report ← Print سے دوبارہ چھپ سکتی ہے۔ یہ سب رسیدوں والے ہی براؤزر پرنٹ راستے سے چھپتی ہیں۔",
    bodyRoman:
      "Customer receipt ke ilawa teen mazeed slips hain. KOT (kitchen copy) mein sirf us round ke items chhapte hain, har item ki price ke saath aur Items total ke saath — aur usi slip ki cashier copy par poora bill bhi hota hai (subtotal, discount, service charge, tax aur total). Variant wale items (Half) ya (Full) ke saath chhapte hain. Kisi copy par REPRINT sirf tab likha hota hai jab wohi copy pehle waqai print ho chuki ho; kisi order ki pehli kitchen copy par REPRINT nahi hota. Kitchen screen ke apne cards par prices nahi hotin; prices sirf printed slips par hoti hain. Pre-bill (till ya order par Print bill) par \"BILL — NOT A PAID RECEIPT\" ki stamp hoti hai aur is se FBR invoice number kabhi kharch nahi hota. Session-close slip close screen se close summary ke saath chhapti hai; purane session ki slip Reports → Z-report → Print se dobara chhap sakti hai. Ye sab receipts wale hi browser print path se chhapti hain.",
  },
  {
    id: "till_flow",
    title: "Making a sale on the till",
    keywords: [
      "sale kaise", "bechna", "order bana", "create order", "create an order", "make an order", "new order", "till", "counter", "checkout",
      "hold", "resume", "order types", "dine-in", "dine in", "takeaway", "drive-thru", "drive thru",
    ],
    roles: ALL,
    body:
      "A sale needs an open till session (opened with a cash float). Tap an item card: on the Desi till a plain item is added directly to the order (×1) with no dialog, and the item dialog opens only for items with variants or add-ons — pick variant/add-ons/quantity there and press Add. On the standard restaurant till, the item dialog ALWAYS opens for every item, plain or not. Order types are Dine-in (pick a table), Takeaway, Delivery, Service and Drive-Thru, each with its own small detail fields. Items can also be dragged onto the order panel (a plain item adds ×1; an item with variants opens the dialog). Pay takes cash/card, split payments included, and shows the change. A bill can be Held and resumed from the slim strip above the items, and unpaid orders wait in the Open strip — including \"Send to kitchen — cash on delivery\" delivery orders. The order panel can be customised (sections, width) from the panel's Customize option.",
    bodyUr:
      "فروخت کے لیے کھلا ہوا ٹل سیشن چاہیے (جو cash float کے ساتھ کھلتا ہے)۔ آئٹم کارڈ ٹیپ کریں: Desi ٹل پر سادہ آئٹم سیدھا آرڈر میں شامل ہو جاتا ہے (×1)، کوئی ڈائیلاگ نہیں کھلتا؛ آئٹم ڈائیلاگ صرف variant یا add-ons والے آئٹمز کے لیے کھلتا ہے — وہاں variant/add-ons/مقدار منتخب کر کے Add دبائیں۔ Standard restaurant ٹل پر آئٹم ڈائیلاگ ہر آئٹم کے لیے ہمیشہ کھلتا ہے، سادہ ہو یا نہ ہو۔ آرڈر کی اقسام Dine-in (میز منتخب کریں)، Takeaway، Delivery، Service اور Drive-Thru ہیں، ہر ایک کے اپنے چھوٹے تفصیلی خانے ہیں۔ آئٹمز کو گھسیٹ کر آرڈر پینل پر بھی ڈالا جا سکتا ہے (سادہ آئٹم ×1 شامل ہوتا ہے؛ variant والا آئٹم ڈائیلاگ کھولتا ہے)۔ Pay نقد/کارڈ لیتا ہے، تقسیم شدہ ادائیگی سمیت، اور بقایا دکھاتا ہے۔ بل کو Hold کر کے آئٹمز کے اوپر والی پٹی سے واپس کھولا جا سکتا ہے، اور غیر ادا شدہ آرڈر Open پٹی میں رہتے ہیں — بشمول \"Send to kitchen — cash on delivery\" والے ڈیلیوری آرڈر۔ آرڈر پینل کو اس کے Customize آپشن سے بدلا جا سکتا ہے (حصے، چوڑائی)۔",
    bodyRoman:
      "Sale ke liye khula hua till session chahiye (jo cash float ke saath khulta hai). Item card tap karein: Desi till par plain item seedha order mein add ho jata hai (×1), koi dialog nahi khulta; item dialog sirf variant ya add-ons wale items ke liye khulta hai — wahan variant/add-ons/quantity chunein aur Add dabayein. Standard restaurant till par item dialog HAR item ke liye HAMESHA khulta hai, plain ho ya na ho. Order types hain Dine-in (table chunein), Takeaway, Delivery, Service aur Drive-Thru, har aik ke apne chhote detail fields. Items ko order panel par drag bhi kiya ja sakta hai (plain item ×1 add hota hai; variant wala item dialog kholta hai). Pay cash/card leta hai, split payments samet, aur change dikhata hai. Bill ko Hold karke items ke upar wali slim strip se resume kiya ja sakta hai, aur unpaid orders Open strip mein rehte hain — \"Send to kitchen — cash on delivery\" wale delivery orders samet. Order panel ko panel ke Customize option se badla ja sakta hai (sections, width).",
  },
  {
    id: "blind_close",
    title: "Blind close and session variance",
    keywords: [
      "blind close", "close session", "session band", "variance", "farq",
      "expected cash", "din khatam", "band karna", "day close",
      "close the day", "end of day", "سیشن",
    ],
    roles: ["owner", "supervisor", "cashier"],
    body:
      "At the end of the day the cashier closes the till session by counting the drawer and entering the counted cash WITHOUT seeing the expected amount — that is the blind close. The system compares the count with its own expected figure (opening float + cash sales − refunds) and records any difference openly as the session variance; nothing is hidden or adjusted silently. The owner sees variances in Reports (Z-report / sessions) and repeated or large variances raise a Theft Radar flag and an owner-only notification. After closing, the session slip can be printed from the close summary.",
    bodyUr:
      "دن کے آخر میں کیشیئر دراز گن کر گنی ہوئی نقدی درج کر کے ٹل سیشن بند کرتا ہے — متوقع رقم دیکھے بغیر؛ اسی کو blind close کہتے ہیں۔ سسٹم گنتی کا موازنہ اپنی متوقع رقم سے کرتا ہے (ابتدائی float + نقد فروخت − ریفنڈ) اور کوئی بھی فرق کھلے عام session variance کے طور پر ریکارڈ کرتا ہے؛ کچھ بھی چھپایا یا خاموشی سے برابر نہیں کیا جاتا۔ مالک یہ فرق Reports (Z-report / sessions) میں دیکھتا ہے اور بار بار یا بڑا فرق Theft Radar کا جھنڈا اور صرف مالک کے لیے نوٹیفکیشن اٹھاتا ہے۔ بند کرنے کے بعد سیشن پرچی close summary سے چھپ سکتی ہے۔",
    bodyRoman:
      "Din ke akhir mein cashier drawer gin kar gini hui cash darj karke till session band karta hai — expected amount dekhe baghair; isi ko blind close kehte hain. System ginati ka apne expected figure se muqabla karta hai (opening float + cash sales − refunds) aur koi bhi farq khule aam session variance ke tor par record karta hai; kuch bhi chhupaya ya khamoshi se adjust nahi kiya jata. Owner variances Reports (Z-report / sessions) mein dekhta hai aur bar bar ya bare variances par Theft Radar flag aur owner-only notification uthta hai. Close ke baad session slip close summary se print ki ja sakti hai.",
  },
  {
    id: "offline",
    title: "Offline selling and automatic sync",
    keywords: [
      "offline", "internet band", "net nahi", "sync", "connection",
      "آف لائن", "انٹرنیٹ",
    ],
    roles: ALL,
    body:
      "The till keeps selling when the internet drops: sales queue on the device and sync AUTOMATICALLY when the connection returns — there is no Sync button to press, no sale is lost and no order is duplicated (each sale carries an idempotency key). A sale made offline is booked at the price it was sold at, even if prices changed meanwhile; the difference is recorded openly as price variance for the owner. A few things need a live connection: creating a delivery order from the till is refused offline, and promotion campaign codes apply online only (deals still work offline).",
    bodyUr:
      "انٹرنیٹ بند ہو جائے تو بھی ٹل فروخت جاری رکھتا ہے: فروخت ڈیوائس پر قطار میں لگ جاتی ہے اور کنکشن واپس آتے ہی خود بخود sync ہو جاتی ہے — کوئی Sync بٹن دبانا نہیں پڑتا، نہ کوئی فروخت ضائع ہوتی ہے نہ کوئی آرڈر دوہرا بنتا ہے (ہر فروخت کے ساتھ idempotency key ہوتی ہے)۔ آف لائن فروخت اسی قیمت پر درج ہوتی ہے جس پر بکی تھی، چاہے اس دوران قیمتیں بدل گئی ہوں؛ فرق مالک کے لیے کھلے عام price variance کے طور پر ریکارڈ ہوتا ہے۔ چند چیزوں کے لیے لائیو کنکشن چاہیے: ٹل سے ڈیلیوری آرڈر بنانا آف لائن مسترد ہوتا ہے، اور پروموشن مہم کے کوڈ صرف آن لائن لگتے ہیں (ڈیلز آف لائن بھی چلتی ہیں)۔",
    bodyRoman:
      "Internet band ho jaye to bhi till bechta rehta hai: sales device par queue ho jati hain aur connection wapas aate hi AUTOMATICALLY sync ho jati hain — koi Sync button dabana nahi parta, na koi sale zaya hoti hai na koi order duplicate banta hai (har sale ke saath idempotency key hoti hai). Offline ki gayi sale usi price par book hoti hai jis par bechi gayi thi, chahe darmiyan mein prices badal gayi hon; farq owner ke liye khule aam price variance ke tor par record hota hai. Chand cheezon ke liye live connection chahiye: till se delivery order banana offline refuse ho jata hai, aur promotion campaign codes sirf online lagte hain (deals offline bhi chalti hain).",
  },
  {
    id: "fbr",
    title: "FBR invoicing (test and live)",
    keywords: ["fbr", "invoice number", "tax invoice", "ntn", "strn", "ایف بی آر"],
    roles: MANAGERS,
    body:
      "Every paid sale receives a sequential FBR invoice number and a QR on the receipt — including offline sales, which are numbered when they sync. FBR settings live per branch (POS ID and mode). Test mode works without real credentials. Live mode needs the restaurant's own FBR credentials from its NTN/STRN, entered in the branch FBR settings. If a live submission fails, the sale still completes but the order is visibly flagged as failed with a retry action — never a silent fake success. The FBR report's tax total equals the Tax Collected report for the same period.",
    bodyUr:
      "ہر ادا شدہ فروخت کو ترتیب وار FBR انوائس نمبر اور رسید پر QR ملتا ہے — بشمول آف لائن فروخت، جنہیں sync ہوتے وقت نمبر ملتا ہے۔ FBR سیٹنگز ہر برانچ کی الگ ہیں (POS ID اور mode)۔ Test mode اصلی اسناد کے بغیر چلتا ہے۔ Live mode کے لیے ریستوران کے اپنے NTN/STRN سے ملے FBR اسناد چاہئیں، جو برانچ کی FBR سیٹنگز میں درج ہوتے ہیں۔ اگر live جمع کرانا ناکام ہو تو فروخت پھر بھی مکمل ہوتی ہے لیکن آرڈر واضح طور پر failed نشان زد ہوتا ہے اور دوبارہ کوشش کا ایکشن ملتا ہے — کبھی خاموش جعلی کامیابی نہیں۔ FBR رپورٹ کا ٹیکس ٹوٹل اسی مدت کی Tax Collected رپورٹ کے برابر ہوتا ہے۔",
    bodyRoman:
      "Har paid sale ko tarteeb war FBR invoice number aur receipt par QR milta hai — offline sales samet, jinhein sync hote waqt number milta hai. FBR settings har branch ki alag hain (POS ID aur mode). Test mode asli credentials ke baghair chalta hai. Live mode ke liye restaurant ke apne NTN/STRN se mile FBR credentials chahiye, jo branch ki FBR settings mein darj hote hain. Agar live submission fail ho jaye to sale phir bhi mukammal hoti hai lekin order wazeh tor par failed flag hota hai aur retry action milta hai — kabhi khamoshi se fake success nahi. FBR report ka tax total usi period ki Tax Collected report ke barabar hota hai.",
  },
  {
    id: "subscription",
    title: "Subscription (warning only, never a lock)",
    keywords: ["subscription", "plan khatam", "expire", "renewal", "سبسکرپشن"],
    roles: OWNER,
    body:
      "The subscription is record-keeping managed by AsanTech from the platform. When it is near expiry or expired, the owner sees a slim warning banner — and that is all: the POS NEVER locks, blocks a sale or switches anything off at expiry; everything keeps working. Statuses are Active, Expiring (within 7 days), Expired and Cancelled, with an append-only history. The owner can see the current state by asking the assistant or on the platform record.",
    bodyUr:
      "سبسکرپشن صرف ریکارڈ رکھنا ہے جو پلیٹ فارم سے AsanTech سنبھالتا ہے۔ ختم ہونے کے قریب یا ختم ہو جانے پر مالک کو ایک باریک انتباہی بینر نظر آتا ہے — اور بس: POS کبھی مقفل نہیں ہوتا، نہ کوئی فروخت روکتا ہے نہ کچھ بند کرتا ہے؛ سب کچھ چلتا رہتا ہے۔ درجے Active، Expiring (7 دن کے اندر)، Expired اور Cancelled ہیں، اور تاریخ صرف آگے بڑھتی ہے (append-only)۔ موجودہ حالت مالک اسسٹنٹ سے پوچھ کر یا پلیٹ فارم ریکارڈ پر دیکھ سکتا ہے۔",
    bodyRoman:
      "Subscription sirf record-keeping hai jo platform se AsanTech sambhalta hai. Expiry ke qareeb ya expiry par owner ko aik slim warning banner nazar aata hai — aur bas: POS expiry par KABHI lock nahi hota, na koi sale rokta hai na kuch band karta hai; sab kuch chalta rehta hai. Statuses hain Active, Expiring (7 din ke andar), Expired aur Cancelled, append-only history ke saath. Owner current state assistant se pooch kar ya platform record par dekh sakta hai.",
  },
  {
    id: "storefront",
    title: "Online store, delivery location and table QR",
    keywords: [
      "online store", "storefront", "online ordering", "website order",
      "table qr", "qr card", "location", "gps", "pin location",
      "آن لائن", "آرڈر",
    ],
    roles: ALL,
    body:
      "Customers order from the restaurant's own page, pos.sheco.pk/store/<restaurant-slug>, for pickup or delivery — prices always come from the same billing engine, never from the browser. A delivery order CANNOT be placed without the customer's map location (GPS or a dropped pin) plus a typed address; pickup needs no location. Online orders arrive as pending: staff Accept before any kitchen ticket exists, and rejecting an order excludes it from every sales figure. The restaurant controls the store (on/off, accepting orders, minimum order) in Settings → Storefront. Table QR cards (Settings → Storefront → Table QR Cards) let dine-in guests order straight to their table; the order shows the table name in Orders and the KDS. Online ordering is switched on/off by the owner in Settings → Storefront.",
    bodyUr:
      "کسٹمر ریستوران کے اپنے صفحے pos.sheco.pk/store/<restaurant-slug> سے پک اپ یا ڈیلیوری کے لیے آرڈر کرتے ہیں — قیمتیں ہمیشہ اسی بلنگ انجن سے آتی ہیں، براؤزر سے کبھی نہیں۔ ڈیلیوری آرڈر کسٹمر کے نقشے والے مقام (GPS یا ڈراپ کیا گیا پن) اور لکھے گئے پتے کے بغیر ہو ہی نہیں سکتا؛ پک اپ کے لیے مقام نہیں چاہیے۔ آن لائن آرڈر pending کی صورت آتے ہیں: عملہ قبول کرے تو کچن ٹکٹ بنتا ہے، اور مسترد شدہ آرڈر ہر فروخت کے اعداد سے باہر رہتا ہے۔ اسٹور کا کنٹرول (آن/آف، آرڈر قبول کرنا، کم از کم آرڈر) Settings ← Storefront میں ہے۔ Table QR کارڈز (Settings ← Storefront ← Table QR Cards) سے ڈائن اِن مہمان سیدھا اپنی میز پر آرڈر کرتے ہیں؛ آرڈر پر میز کا نام Orders اور KDS دونوں میں نظر آتا ہے۔ آن لائن آرڈرنگ مالک Settings ← Storefront سے آن/آف کرتا ہے۔",
    bodyRoman:
      "Customers restaurant ke apne page, pos.sheco.pk/store/<restaurant-slug>, se pickup ya delivery ke liye order karte hain — prices hamesha usi billing engine se aati hain, browser se kabhi nahi. Delivery order customer ki map location (GPS ya dropped pin) aur typed address ke baghair lag hi nahi sakta; pickup ke liye location nahi chahiye. Online orders pending ki surat aate hain: staff Accept kare to kitchen ticket banta hai, aur reject kiya gaya order har sales figure se bahar rehta hai. Restaurant store ko control karta hai (on/off, orders accept karna, minimum order) Settings → Storefront mein. Table QR cards (Settings → Storefront → Table QR Cards) se dine-in guests seedha apni table par order karte hain; order par table ka naam Orders aur KDS dono mein nazar aata hai. Online ordering owner Settings → Storefront se on/off karta hai.",
  },
  {
    id: "roles_pin",
    title: "Roles, logins and PINs",
    keywords: [
      "pin", "password", "login", "role", "staff add", "account",
      "bhool gaya", "reset", "پن", "لاگ ان", "پاس ورڈ",
    ],
    roles: ALL,
    body:
      "Each staff member has their own login (email + password) and their own PIN; the PIN belongs to the account, so a PIN page only accepts the PIN of the account that is logged in. Roles: owner (everything), supervisor (operations and approvals), accountant (accounting and payroll only — no till, menu or settings), cashier (till), waiter (tables), kitchen (KDS), rider (own deliveries only). Everyone sets or changes their OWN PIN on the Account page (a first PIN needs the password; a change needs the current PIN or the password). Nobody — not even the owner or AsanTech — can VIEW an old password or PIN: they are stored as one-way hashes, so a forgotten one is reset, never shown. Money screens (Reports, Accounting, Payroll) additionally need the role's PIN verified in the session. New staff are created by the platform staff management or the owner-side staff screens, with roles and an optional starting PIN.",
    bodyUr:
      "ہر عملے کے فرد کا اپنا لاگ اِن (ای میل + پاس ورڈ) اور اپنا PIN ہے؛ PIN اکاؤنٹ کا ہوتا ہے، اس لیے PIN والا صفحہ صرف اسی اکاؤنٹ کا PIN قبول کرتا ہے جو لاگ اِن ہو۔ کردار: owner (سب کچھ)، supervisor (عملیات اور منظوریاں)، accountant (صرف اکاؤنٹنگ اور پے رول — نہ ٹل، نہ مینو، نہ سیٹنگز)، cashier (ٹل)، waiter (میزیں)، kitchen (KDS)، rider (صرف اپنی ڈیلیوریاں)۔ ہر کوئی اپنا PIN خود Account صفحے پر لگاتا یا بدلتا ہے (پہلے PIN کے لیے پاس ورڈ چاہیے؛ تبدیلی کے لیے موجودہ PIN یا پاس ورڈ)۔ کوئی بھی — نہ مالک نہ AsanTech — پرانا پاس ورڈ یا PIN دیکھ نہیں سکتا: یہ یک طرفہ hash میں محفوظ ہوتے ہیں، اس لیے بھولا ہوا reset ہوتا ہے، دکھایا کبھی نہیں جاتا۔ رقمی اسکرینوں (Reports، Accounting، Payroll) کے لیے سیشن میں اس کردار کے PIN کی تصدیق بھی چاہیے۔ نیا عملہ پلیٹ فارم کی staff management یا مالک والی staff اسکرینوں سے بنتا ہے، کردار اور اختیاری ابتدائی PIN کے ساتھ۔",
    bodyRoman:
      "Har staff member ka apna login (email + password) aur apna PIN hai; PIN account ka hota hai, is liye PIN page sirf us account ka PIN qabool karta hai jo logged in hai. Roles: owner (sab kuch), supervisor (operations aur approvals), accountant (sirf accounting aur payroll — na till, na menu, na settings), cashier (till), waiter (tables), kitchen (KDS), rider (sirf apni deliveries). Har koi apna PIN Account page par khud lagata ya badalta hai (pehle PIN ke liye password chahiye; change ke liye current PIN ya password). Koi bhi — na owner na AsanTech — purana password ya PIN DEKH nahi sakta: ye one-way hashes mein store hote hain, is liye bhoola hua reset hota hai, kabhi dikhaya nahi jata. Money screens (Reports, Accounting, Payroll) ke liye session mein role ke PIN ki verification bhi chahiye. Naye staff platform staff management ya owner-side staff screens se bante hain, roles aur optional starting PIN ke saath.",
  },
  {
    id: "deals_promotions",
    title: "Deals and promotions (campaigns)",
    keywords: [
      "deal", "deals", "promotion", "campaign", "discount offer",
      "offer lagana", "combo", "مہم", "آفر",
    ],
    roles: MANAGERS,
    body:
      "Deals are combo items on the menu with their own price; a deal can be scheduled (date range, weekdays, a same-day time window) and limited to the till or the storefront, and an ineligible deal is simply skipped at billing. Promotions (campaigns) apply rule-based discounts automatically inside the billing engine: a line receives only its single best campaign, and campaign codes work online only. The tenant's stacking setting decides whether campaign savings combine with a bill-level discount or only the larger of the two applies. Savings are reported in the Combos & Deals overview, computed from the orders themselves. Campaigns are switched on/off from the Promotions screen's list.",
    bodyUr:
      "ڈیلز مینو پر کمبو آئٹمز ہیں جن کی اپنی قیمت ہوتی ہے؛ ڈیل کا شیڈول بنایا جا سکتا ہے (تاریخوں کا عرصہ، ہفتے کے دن، اسی دن کا وقت) اور اسے ٹل یا اسٹور فرنٹ تک محدود کیا جا سکتا ہے، اور نااہل ڈیل بلنگ میں بس چھوڑ دی جاتی ہے۔ پروموشنز (مہمات) بلنگ انجن کے اندر اصولوں پر مبنی رعایت خود بخود لگاتی ہیں: کسی لائن کو صرف اس کی سب سے بہترین اکیلی مہم ملتی ہے، اور مہم کوڈ صرف آن لائن چلتے ہیں۔ کرایہ دار (tenant) کی stacking سیٹنگ طے کرتی ہے کہ مہم کی بچت بل والی رعایت کے ساتھ ملے گی یا دونوں میں سے بڑی والی لگے گی۔ بچت Combos & Deals جائزے میں رپورٹ ہوتی ہے، خود آرڈرز سے گنی ہوئی۔ مہمات Promotions اسکرین کی فہرست سے آن/آف ہوتی ہیں۔",
    bodyRoman:
      "Deals menu par combo items hain jin ki apni price hoti hai; deal ko schedule kiya ja sakta hai (date range, weekdays, same-day time window) aur till ya storefront tak limit kiya ja sakta hai, aur ineligible deal billing mein bas skip ho jati hai. Promotions (campaigns) billing engine ke andar rule-based discounts automatically lagati hain: aik line ko sirf uski single best campaign milti hai, aur campaign codes sirf online chalte hain. Tenant ki stacking setting tay karti hai ke campaign savings bill-level discount ke saath combine hongi ya dono mein se bari wali lagegi. Savings Combos & Deals overview mein report hoti hain, orders se hi compute kar ke. Campaigns Promotions screen ki list se on/off hoti hain.",
  },
  {
    id: "loyalty",
    title: "Loyalty points and coupons",
    keywords: ["loyalty", "points", "coupon", "وفاداری", "پوائنٹس"],
    roles: MANAGERS,
    body:
      "Customers earn loyalty points automatically on every paid order that has a customer attached: points = floor(total ÷ Rs 100) × the tenant's earn rate, and the rupee value per point is configurable in Loyalty settings. Redemption runs through the billing engine as a named discount, capped by the customer's balance and minimums; if an order is refunded, its points are clawed back exactly. Coupons (percent or fixed, with minimum bill, validity and usage limits) validate through the same path and every refusal returns a clear reason code.",
    bodyUr:
      "کسٹمر ہر ادا شدہ آرڈر پر خود بخود loyalty پوائنٹس کماتے ہیں جس کے ساتھ کسٹمر منسلک ہو: پوائنٹس = floor(ٹوٹل ÷ Rs 100) × tenant کی کمائی شرح، اور فی پوائنٹ روپیہ قدر Loyalty سیٹنگز میں بدلی جا سکتی ہے۔ استعمال بلنگ انجن سے ایک نامزد رعایت کے طور پر ہوتا ہے، کسٹمر کے بیلنس اور کم از کم حدوں تک محدود؛ اگر آرڈر ریفنڈ ہو تو اس کے پوائنٹس عین اسی طرح واپس لے لیے جاتے ہیں۔ کوپن (فیصد یا مقررہ، کم از کم بل، مدت اور استعمال کی حدوں کے ساتھ) اسی راستے سے تصدیق ہوتے ہیں اور ہر انکار واضح وجہ کوڈ کے ساتھ آتا ہے۔",
    bodyRoman:
      "Customers har paid order par automatically loyalty points kamate hain jis ke saath customer attached ho: points = floor(total ÷ Rs 100) × tenant ka earn rate, aur per point rupee value Loyalty settings mein configurable hai. Redemption billing engine se aik named discount ke tor par chalti hai, customer ke balance aur minimums se capped; agar order refund ho jaye to uske points exactly wapas le liye jate hain. Coupons (percent ya fixed, minimum bill, validity aur usage limits ke saath) usi path se validate hote hain aur har refusal aik clear reason code ke saath aati hai.",
  },
  {
    id: "inventory",
    title: "Inventory, recipes and stock",
    keywords: [
      "inventory", "ingredient", "recipe", "stock entry", "purchase",
      "supplier", "wastage", "انوینٹری", "اسٹاک", "خام مال", "انٹری",
    ],
    roles: MANAGERS,
    body:
      "Inventory tracks ingredients with a cost per unit; each menu item can have a recipe, and stock then deducts automatically the moment a sale is paid — on every path (till, waiter, delivery, offline sync) — and is restored exactly on refunds. Stock is a ledger of movements (purchases, sale deductions, wastage, count variances), never an editable balance, so the stock on screen always equals the sum of its movements. Ingredients at or below their reorder level raise low-stock alerts. Items without recipes are listed openly in the coverage view instead of silently deducting nothing. The module also carries suppliers, purchase orders with goods-received notes, branch transfers and production batching. Stock arrivals are recorded on the Inventory screen: a \"Purchase (stock in)\" movement under Movements for a direct entry, or through Purchase Orders when the stock came from a supplier.",
    bodyUr:
      "انوینٹری خام مال کو فی یونٹ لاگت کے ساتھ ٹریک کرتی ہے؛ ہر مینو آئٹم کی ترکیب (recipe) ہو سکتی ہے، اور پھر فروخت ادا ہوتے ہی اسٹاک خود بخود کٹتا ہے — ہر راستے پر (ٹل، ویٹر، ڈیلیوری، آف لائن sync) — اور ریفنڈ پر عین واپس آ جاتا ہے۔ اسٹاک نقل و حرکت کا لیجر ہے (خریداری، فروخت کی کٹوتیاں، ضیاع، گنتی کا فرق)، کبھی بدلا جا سکنے والا بیلنس نہیں، اس لیے اسکرین والا اسٹاک ہمیشہ اس کی نقل و حرکت کے مجموعے کے برابر ہوتا ہے۔ خام مال جو اس کی reorder سطح پر یا اس سے نیچے ہو، low-stock الرٹ اٹھاتا ہے۔ بغیر ترکیب والے آئٹم coverage منظر میں کھلے عام درج ہوتے ہیں، خاموشی سے کچھ نہ کاٹنے کے بجائے۔ اس ماڈیول میں سپلائرز، goods-received نوٹ کے ساتھ purchase orders، برانچ منتقلیاں اور پروڈکشن بیچنگ بھی ہیں۔ اسٹاک کی آمد Inventory اسکرین پر ریکارڈ ہوتی ہے: براہِ راست انٹری کے لیے Movements میں \"Purchase (stock in)\" حرکت، یا جب اسٹاک سپلائر سے آیا ہو تو Purchase Orders کے ذریعے۔",
    bodyRoman:
      "Inventory ingredients ko cost per unit ke saath track karta hai; har menu item ki recipe ho sakti hai, aur phir sale paid hote hi stock automatically deduct ho jata hai — har path par (till, waiter, delivery, offline sync) — aur refunds par exactly restore ho jata hai. Stock movements ka ledger hai (purchases, sale deductions, wastage, count variances), kabhi editable balance nahi, is liye screen par stock hamesha uski movements ke sum ke barabar hota hai. Ingredients jo apne reorder level par ya us se neeche hon, low-stock alerts uthate hain. Bina recipe wale items coverage view mein khule aam list hote hain, khamoshi se kuch deduct na karne ki bajaye. Module mein suppliers, goods-received notes ke saath purchase orders, branch transfers aur production batching bhi hain. Stock arrivals Inventory screen par record hoti hain: direct entry ke liye Movements mein \"Purchase (stock in)\" movement, ya jab stock supplier se aaya ho to Purchase Orders ke zariye.",
  },
  {
    id: "kds",
    title: "Kitchen display (KDS) flow",
    keywords: [
      "kds", "kitchen", "ticket", "mark ready", "mark served", "chef",
      "کچن", "ٹکٹ", "تیار",
    ],
    roles: ALL,
    body:
      "Kitchen tickets are created inside the same transaction as the order, so a ticket can never go missing; categories route to their station and anything unmapped lands on Main Kitchen. The flow is New → Acknowledged → Preparing → Ready → Served: Start preparing when cooking begins, Mark ready when the food is done, and \"Mark served ✓\" clears the ticket once it leaves the kitchen. The number on a ready ticket is its AGE since the order was placed, ticking every second — it is not a countdown. New tickets reach the kitchen by live push with a sound and a notification; a ticket nobody touches raises a stale-ticket alert.",
    bodyUr:
      "کچن ٹکٹ آرڈر والی ہی transaction کے اندر بنتے ہیں، اس لیے کوئی ٹکٹ گم ہو ہی نہیں سکتا؛ کیٹیگریاں اپنے اسٹیشن پر جاتی ہیں اور جو منسلک نہ ہو وہ Main Kitchen پر آتا ہے۔ بہاؤ یہ ہے: New ← Acknowledged ← Preparing ← Ready ← Served: پکانا شروع ہو تو Start preparing، کھانا تیار ہو تو Mark ready، اور \"Mark served ✓\" ٹکٹ کو اس وقت صاف کرتا ہے جب وہ کچن سے نکل جائے۔ تیار ٹکٹ پر دکھنے والا نمبر آرڈر لگنے سے اب تک کی عمر ہے، ہر سیکنڈ بڑھتی ہوئی — یہ الٹی گنتی نہیں ہے۔ نئے ٹکٹ کچن کو لائیو push سے آواز اور نوٹیفکیشن کے ساتھ پہنچتے ہیں؛ جس ٹکٹ کو کوئی نہ چھوئے وہ stale-ticket الرٹ اٹھاتا ہے۔",
    bodyRoman:
      "Kitchen tickets usi transaction ke andar bante hain jis mein order, is liye koi ticket kabhi gum nahi ho sakta; categories apne station par route hoti hain aur jo unmapped ho wo Main Kitchen par aata hai. Flow hai New → Acknowledged → Preparing → Ready → Served: cooking shuru ho to Start preparing, khana tayar ho to Mark ready, aur \"Mark served ✓\" ticket ko tab clear karta hai jab wo kitchen se nikal jaye. Ready ticket par number order lagne se ab tak ki AGE hai, har second barhti hui — ye countdown nahi hai. Naye tickets kitchen tak live push se sound aur notification ke saath pahunchte hain; jis ticket ko koi na chhuye wo stale-ticket alert uthata hai.",
  },
  {
    id: "delivery",
    title: "Delivery orders, riders and settlement",
    keywords: [
      "delivery", "rider", "cod", "settle", "ڈیلیوری", "رائیڈر",
    ],
    roles: ["owner", "supervisor", "cashier", "rider"],
    body:
      "Delivery orders are made on the till (customer and address required; the delivery fee field blank uses the tenant's default fee and an explicit 0 waives it) and can be paid now or sent to the kitchen as cash-on-delivery — the order stays open and the cashier settles it when the rider returns. A rider is assigned in the till or on the order's detail screen; riders see only their own deliveries in the rider app, with a Navigate button when the customer shared a location. The rider day settlement is collected COD cash minus the rider's earned fees = net payable to the restaurant; once a day is settled it cannot receive new deliveries or be re-settled. The Delivery Board shows the day's delivery orders on a map with COD due, and delivery zones (Settings → Delivery Zones) set fees by area for till orders.",
    bodyUr:
      "ڈیلیوری آرڈر ٹل پر بنتے ہیں (کسٹمر اور پتہ لازمی؛ ڈیلیوری فیس کا خانہ خالی ہو تو tenant کی طے شدہ فیس لگتی ہے اور واضح 0 لکھنے سے معاف ہو جاتی ہے) اور انہیں ابھی ادا بھی کیا جا سکتا ہے یا cash-on-delivery کے طور پر کچن بھیجا جا سکتا ہے — آرڈر کھلا رہتا ہے اور رائیڈر واپس آئے تو کیشیئر اسے نمٹاتا ہے۔ رائیڈر ٹل میں یا آرڈر کی تفصیلی اسکرین پر لگایا جاتا ہے؛ رائیڈر اپنی ایپ میں صرف اپنی ڈیلیوریاں دیکھتے ہیں، اور کسٹمر نے مقام بانٹا ہو تو Navigate بٹن ملتا ہے۔ رائیڈر کے دن کا تصفیہ اس طرح ہے: جمع شدہ COD نقدی منفی رائیڈر کی کمائی ہوئی فیسیں = ریستوران کو خالص ادائیگی؛ ایک دن کا تصفیہ ہو جائے تو اس میں نئی ڈیلیوریاں نہیں آ سکتیں نہ دوبارہ تصفیہ ہو سکتا ہے۔ Delivery Board دن کے ڈیلیوری آرڈر نقشے پر COD واجب الادا کے ساتھ دکھاتا ہے، اور delivery zones (Settings ← Delivery Zones) ٹل آرڈرز کے لیے علاقے کے حساب سے فیس طے کرتے ہیں۔",
    bodyRoman:
      "Delivery orders till par bante hain (customer aur address required; delivery fee field khali ho to tenant ka default fee lagta hai aur explicit 0 usay waive kar deta hai) aur abhi pay kiye ja sakte hain ya cash-on-delivery ke tor par kitchen bheje ja sakte hain — order khula rehta hai aur rider wapas aaye to cashier usay settle karta hai. Rider till mein ya order ki detail screen par assign hota hai; riders rider app mein sirf apni deliveries dekhte hain, aur customer ne location share ki ho to Navigate button milta hai. Rider day settlement hai collected COD cash minus rider ki earned fees = restaurant ko net payable; aik din settle ho jaye to us mein nayi deliveries nahi aa saktin na dobara settle ho sakta hai. Delivery Board din ke delivery orders map par COD due ke saath dikhata hai, aur delivery zones (Settings → Delivery Zones) till orders ke liye area ke hisab se fees set karte hain.",
  },
  {
    id: "reservations",
    title: "Reservations",
    keywords: ["reservation", "booking", "table book", "رزرویشن", "بکنگ"],
    roles: ["owner", "supervisor", "cashier", "waiter"],
    body:
      "A reservation books a table for a guest (name, optional phone, date/time, number of guests). If the same table already has an active booking within ±90 minutes, the system warns about the conflict — but booking anyway is always allowed with one tap; it is never a hard block. Seating a reservation does not create an empty order: it links the table's existing open dine-in order when there is one, otherwise it deep-links to the waiter screen for that table. New bookings notify the owner and cashier, and a booking starting soon raises a reminder notification.",
    bodyUr:
      "رزرویشن مہمان کے لیے میز بک کرتی ہے (نام، اختیاری فون، تاریخ/وقت، مہمانوں کی تعداد)۔ اگر اسی میز پر ±90 منٹ کے اندر پہلے سے کوئی فعال بکنگ ہو تو سسٹم تنازعے کی وارننگ دیتا ہے — لیکن پھر بھی بکنگ ایک ٹیپ سے ہمیشہ ممکن ہے؛ یہ کبھی سخت رکاوٹ نہیں ہے۔ رزرویشن کو بٹھانے سے خالی آرڈر نہیں بنتا: اگر اس میز کا کھلا ڈائن اِن آرڈر موجود ہو تو یہ اسی سے جڑ جاتا ہے، ورنہ اس میز کی ویٹر اسکرین کا گہرا لنک کھلتا ہے۔ نئی بکنگز مالک اور کیشیئر کو مطلع کرتی ہیں، اور جلد شروع ہونے والی بکنگ یاد دہانی کا نوٹیفکیشن اٹھاتی ہے۔",
    bodyRoman:
      "Reservation guest ke liye table book karti hai (naam, optional phone, date/time, guests ki tadaad). Agar usi table par ±90 minutes ke andar pehle se koi active booking ho to system conflict ki warning deta hai — lekin phir bhi booking aik tap se hamesha allowed hai; ye kabhi hard block nahi hai. Reservation ko seat karne se khaali order nahi banta: ye table ke maujooda open dine-in order se link ho jata hai jab koi ho, warna us table ki waiter screen ka deep-link khulta hai. Nayi bookings owner aur cashier ko notify karti hain, aur jald shuru hone wali booking reminder notification uthati hai.",
  },
  {
    id: "customers_khata",
    title: "Customers and khata (credit)",
    keywords: [
      "customer", "grahak", "khata", "udhaar", "credit",
      "date of birth", "کسٹمر", "کھاتا", "ادھار",
    ],
    roles: ["owner", "supervisor", "cashier"],
    body:
      "There is one shared customer list for the till and the online store; customers are matched or created by their phone number. Khata is customer credit: paying with the credit method requires a customer on the order and writes the due into the customer's khata automatically; collections reduce the balance exactly. A customer's date of birth is an optional field (used for customer care; there are no automatic birthday campaigns). Any staff role that works with customers can look a customer up by name or phone — including by asking Asan (\"customer Ahmed ka number batao\"); Asan only reads the record, it never edits a customer.",
    bodyUr:
      "ٹل اور آن لائن اسٹور کے لیے ایک مشترکہ کسٹمر لسٹ ہے؛ کسٹمر ان کے فون نمبر سے ملائے یا بنائے جاتے ہیں۔ کھاتا کسٹمر کا ادھار ہے: credit طریقے سے ادائیگی کے لیے آرڈر پر کسٹمر چاہیے اور واجب الادا رقم خود بخود کسٹمر کے کھاتے میں لکھ جاتی ہے؛ وصولیاں بیلنس بالکل اسی قدر کم کرتی ہیں۔ کسٹمر کی تاریخِ پیدائش اختیاری خانہ ہے (کسٹمر کی دیکھ بھال کے لیے؛ سالگرہ کی خودکار مہمات نہیں ہیں)۔ جو بھی عملے کا کردار کسٹمرز کے ساتھ کام کرتا ہے وہ کسٹمر کو نام یا فون سے تلاش کر سکتا ہے — Asan سے پوچھ کر بھی (\"customer Ahmed ka number batao\")؛ Asan صرف ریکارڈ پڑھتا ہے، کسٹمر کو کبھی نہیں بدلتا۔",
    bodyRoman:
      "Till aur online store ke liye aik shared customer list hai; customers unke phone number se match ya create kiye jate hain. Khata customer credit hai: credit method se pay karne ke liye order par customer chahiye aur due customer ke khata mein automatically likh di jati hai; collections balance ko exactly kam karti hain. Customer ki date of birth optional field hai (customer care ke liye; koi automatic birthday campaigns nahi hain). Jo bhi staff role customers ke saath kaam karta hai wo customer ko naam ya phone se dekh sakta hai — Asan se pooch kar bhi (\"customer Ahmed ka number batao\"); Asan sirf record parhta hai, customer ko kabhi edit nahi karta.",
  },
  {
    id: "reports",
    title: "Reports and Theft Radar",
    keywords: [
      "report", "reports", "z-report", "z report", "daily sales report",
      "theft radar", "chori", "رپورٹ",
    ],
    roles: MANAGERS,
    body:
      "Reports are the system's canonical figures — every screen reads the same definitions, so a Z-report and Daily Sales always agree. The pack includes Daily Sales, Items Sold, Payment Modes, Hourly Sales (peak hour marked), Tax Collected, Voids & Refunds, and a customer report, most with CSV export. Theft Radar (Reports, owner/supervisor + PIN) shows per-staff bills, voids, refunds, discounts and session cash variance, with transparent flag chips that name the exact rule and figure — never a black-box score; its thresholds are editable by the owner in the same screen. Two honest limits are printed on the page itself: drawer-opened-without-a-sale is not tracked (no such event exists), and per-line void actor/time is not stored.",
    bodyUr:
      "رپورٹس سسٹم کے مستند اعداد ہیں — ہر اسکرین یہی تعریفیں پڑھتی ہے، اس لیے Z-report اور Daily Sales ہمیشہ متفق رہتی ہیں۔ اس پیک میں شامل ہیں: Daily Sales، Items Sold، Payment Modes، Hourly Sales (مصروف ترین گھنٹہ نشان زد)، Tax Collected، Voids & Refunds، اور کسٹمر رپورٹ — زیادہ تر CSV export کے ساتھ۔ Theft Radar (Reports، owner/supervisor + PIN) فی عملہ بل، منسوخیاں، ریفنڈ، رعایتیں اور سیشن نقدی فرق دکھاتا ہے، شفاف جھنڈوں کے ساتھ جو عین اصول اور عدد بتاتے ہیں — کبھی بلیک باکس اسکور نہیں؛ اس کی حدیں مالک اسی اسکرین میں بدل سکتا ہے۔ دو ایماندارانہ حدیں صفحے پر ہی لکھی ہیں: بغیر فروخت دراز کھلنا ٹریک نہیں ہوتا (ایسا کوئی ایونٹ ہی نہیں)، اور فی لائن منسوخی کرنے والے/وقت کا ریکارڈ نہیں رکھا جاتا۔",
    bodyRoman:
      "Reports system ke canonical figures hain — har screen wohi definitions parhti hai, is liye Z-report aur Daily Sales hamesha agree karte hain. Pack mein shamil hain Daily Sales, Items Sold, Payment Modes, Hourly Sales (peak hour marked), Tax Collected, Voids & Refunds, aur customer report, aksar CSV export ke saath. Theft Radar (Reports, owner/supervisor + PIN) per-staff bills, voids, refunds, discounts aur session cash variance dikhata hai, transparent flag chips ke saath jo exact rule aur figure batate hain — kabhi black-box score nahi; uske thresholds owner usi screen mein edit kar sakta hai. Do honest limits page par hi chhapi hain: drawer-opened-without-a-sale track nahi hota (aisa koi event hi nahi hai), aur per-line void actor/time store nahi hota.",
  },
  {
    id: "owner_finance",
    title: "Owner Dashboard — profit & loss",
    keywords: [
      "owner dashboard", "profit", "loss", "munafa", "nuksan",
      "p&l", "p l", "finance", "منافع", "نقصان",
    ],
    roles: OWNER,
    body:
      "The Owner Dashboard is owner-only and PIN-verified (a supervisor gets a clear refusal). It builds a proper profit & loss: net sales, minus stock used (COGS from the inventory ledger), gives gross profit; then operating expenses itemised by account, payroll cost and rider fees are deducted to reach the estimated net profit — it is labelled \"Estimated\" because unposted money is not in it. It also compares the period with the preceding equal period, compares branches (their rows sum exactly to the combined total), shows cash & bank balances from the journal, a daily net-sales/gross-profit chart, and offers CSV export and a print view. Expense, payroll and rider-fee lines stay at Rs 0 until such entries actually exist — a salary sheet posts its journal entry only when it is finalised.",
    bodyUr:
      "Owner Dashboard صرف مالک کے لیے ہے اور PIN سے تصدیق شدہ ہے (supervisor کو واضح انکار ملتا ہے)۔ یہ باقاعدہ نفع و نقصان بناتا ہے: خالص فروخت، منفی استعمال شدہ اسٹاک (انوینٹری لیجر سے COGS)، برابر مجموعی منافع؛ پھر کھاتے کے حساب سے درج عملی اخراجات، پے رول لاگت اور رائیڈر فیسیں کٹ کر تخمینی خالص منافع تک پہنچتے ہیں — اس پر \"Estimated\" کا لیبل اس لیے ہے کہ اس میں وہ رقم شامل نہیں جو درج (posted) نہیں ہوئی۔ یہ مدت کا موازنہ پچھلی برابر مدت سے بھی کرتا ہے، برانچوں کا موازنہ بھی (ان کی قطاروں کا مجموعہ عین مشترکہ ٹوٹل بنتا ہے)، جرنل سے نقد و بینک بیلنس دکھاتا ہے، روزانہ خالص فروخت/مجموعی منافع کا چارٹ دیتا ہے، اور CSV export اور پرنٹ منظر پیش کرتا ہے۔ اخراجات، پے رول اور رائیڈر فیس کی لائنیں Rs 0 پر رہتی ہیں جب تک ایسی اندراجات اصل میں موجود نہ ہوں — تنخواہ شیٹ اپنی جرنل انٹری تبھی درج کرتی ہے جب اسے حتمی (finalise) کیا جائے۔",
    bodyRoman:
      "Owner Dashboard sirf owner ka hai aur PIN-verified hai (supervisor ko clear refusal milta hai). Ye proper profit & loss banata hai: net sales, minus stock used (inventory ledger se COGS), gross profit deta hai; phir account ke hisab se itemised operating expenses, payroll cost aur rider fees deduct karke estimated net profit tak pahunchta hai — is par \"Estimated\" ka label is liye hai ke unposted money is mein nahi hai. Ye period ka pichhle equal period se muqabla bhi karta hai, branches ka muqabla bhi (unki rows ka sum exactly combined total banta hai), journal se cash & bank balances dikhata hai, daily net-sales/gross-profit chart deta hai, aur CSV export aur print view offer karta hai. Expense, payroll aur rider-fee lines Rs 0 par rehti hain jab tak aisi entries asal mein maujood na hon — salary sheet apni journal entry sirf tab post karti hai jab finalise ho jaye.",
  },
  {
    id: "payroll",
    title: "Payroll & HR",
    keywords: [
      "payroll", "salary", "tankhwa", "tankhwah", "staff pay",
      "advance", "leave", "chutti", "تنخواہ", "چھٹی",
    ],
    roles: OWNER,
    body:
      "Payroll & HR is restricted to the owner and the accountant, and PIN-verified — managers and other staff never see salaries. It holds employee profiles (designation, monthly salary, joining date), attendance (staff clock in/out themselves; approved leave is never deducted as absence), leave requests (staff apply from their own Account page; a new request notifies the owner), advances and staff commission. Advances are deducted from salary but never take the net below zero — any remainder carries forward to the next sheet. The monthly salary sheet computes net = base − absence deduction − advances − fines + bonuses; finalising a sheet (owner PIN) freezes it and posts the total into the accounts (Dr Salary Expense / Cr Salary Payable). Every staff member also carries a permanent staff code (role prefix + number) shown across the module.",
    bodyUr:
      "Payroll & HR صرف مالک اور اکاؤنٹنٹ تک محدود ہے، اور PIN سے تصدیق شدہ — منتظمین اور باقی عملہ تنخواہیں کبھی نہیں دیکھتے۔ اس میں ملازمین کے پروفائل (عہدہ، ماہانہ تنخواہ، شمولیت کی تاریخ)، حاضری (عملہ خود clock in/out کرتا ہے؛ منظور شدہ چھٹی کبھی غیر حاضری کے طور پر نہیں کٹتی)، چھٹی کی درخواستیں (عملہ اپنے Account صفحے سے دیتا ہے؛ نئی درخواست مالک کو مطلع کرتی ہے)، ایڈوانس اور عملے کا کمیشن ہوتا ہے۔ ایڈوانس تنخواہ سے کٹتے ہیں لیکن خالص رقم کو کبھی صفر سے نیچے نہیں لے جاتے — جو بچے وہ اگلی شیٹ میں چلا جاتا ہے۔ ماہانہ تنخواہ شیٹ اس طرح گنتی ہے: خالص = بنیادی − غیر حاضری کٹوتی − ایڈوانس − جرمانے + بونس؛ شیٹ کو حتمی کرنے (مالک کا PIN) سے وہ مقفل ہو جاتی ہے اور ٹوٹل کھاتوں میں درج ہو جاتا ہے (Dr Salary Expense / Cr Salary Payable)۔ ہر عملے کے فرد کا مستقل staff code بھی ہوتا ہے (کردار کا سابقہ + نمبر) جو پورے ماڈیول میں دکھتا ہے۔",
    bodyRoman:
      "Payroll & HR sirf owner aur accountant tak restricted hai, aur PIN-verified hai — managers aur doosra staff salaries kabhi nahi dekhte. Is mein employee profiles hain (designation, monthly salary, joining date), attendance (staff khud clock in/out karte hain; approved leave kabhi absence ke tor par deduct nahi hoti), leave requests (staff apne Account page se apply karte hain; nayi request owner ko notify karti hai), advances aur staff commission. Advances salary se deduct hote hain lekin net ko kabhi zero se neeche nahi le jate — jo remainder bache wo agli sheet mein carry forward ho jata hai. Monthly salary sheet net compute karti hai = base − absence deduction − advances − fines + bonuses; sheet ko finalise karna (owner PIN) usay freeze kar deta hai aur total ko accounts mein post karta hai (Dr Salary Expense / Cr Salary Payable). Har staff member ka aik permanent staff code bhi hota hai (role prefix + number) jo pure module mein nazar aata hai.",
  },
  {
    id: "menu_management",
    title: "Menu management (items, photos, variants)",
    keywords: [
      "menu", "item add", "naya item", "photo", "tasveer", "image",
      "variant", "addon", "add-on", "urdu name", "مینیو", "تصویر",
      "قیمت", "دام", "نیا آئٹم",
    ],
    roles: MANAGERS,
    body:
      "Creating or editing a menu item never saves directly: the form leads to a Preview (\"Nothing is saved yet\"), Edit keeps every value, and only Confirm writes. Photos upload per item (JPG/PNG/WebP up to 2 MB), and the \"Suggest image\" search can stage a stock photo with its photographer's credit — nothing is written until Confirm. Items carry variants (e.g. Small/Large, shown as letter pills on till cards) and reusable add-on groups; an optional prep time (minutes) shows as a chip on the till card and in the item dialog. Items can carry an Urdu name, and the receipt language (English / Urdu / both) is a receipt setting. Menu CSV import is safe to re-run — duplicates are skipped. Switching an item on/off is its availability toggle.",
    bodyUr:
      "مینو آئٹم بنانا یا بدلنا کبھی سیدھا محفوظ نہیں ہوتا: فارم پہلے Preview پر لے جاتا ہے (\"Nothing is saved yet\")، Edit ہر قدر برقرار رکھتا ہے، اور صرف Confirm لکھتا ہے۔ تصاویر فی آئٹم اپ لوڈ ہوتی ہیں (JPG/PNG/WebP، 2 MB تک)، اور \"Suggest image\" تلاش فوٹوگرافر کے کریڈٹ کے ساتھ اسٹاک تصویر منتخب کر سکتی ہے — Confirm سے پہلے کچھ نہیں لکھا جاتا۔ آئٹمز میں variants ہوتے ہیں (مثلاً Small/Large، جو ٹل کارڈز پر حروف والی گولیوں کی صورت دکھتے ہیں) اور دوبارہ استعمال ہونے والے add-on گروپ؛ اختیاری تیاری کا وقت (منٹ) ٹل کارڈ اور آئٹم ڈائیلاگ میں chip کی صورت دکھتا ہے۔ آئٹمز کا اردو نام بھی ہو سکتا ہے، اور رسید کی زبان (English / Urdu / دونوں) رسید کی سیٹنگ ہے۔ Menu CSV import دوبارہ چلانا محفوظ ہے — دوہرے آئٹم چھوڑ دیے جاتے ہیں۔ آئٹم آن/آف کرنا اس کا availability ٹوگل ہے۔",
    bodyRoman:
      "Menu item banana ya edit karna kabhi seedha save nahi hota: form Preview par le jata hai (\"Nothing is saved yet\"), Edit har value barqarar rakhta hai, aur sirf Confirm likhta hai. Photos har item par upload hoti hain (JPG/PNG/WebP, 2 MB tak), aur \"Suggest image\" search photographer ke credit ke saath stock photo stage kar sakti hai — Confirm tak kuch bhi write nahi hota. Items mein variants hote hain (masalan Small/Large, jo till cards par letter pills ki surat dikhte hain) aur reusable add-on groups; optional prep time (minutes) till card par aur item dialog mein chip ki surat dikhta hai. Items ka Urdu naam bhi ho sakta hai, aur receipt language (English / Urdu / dono) receipt setting hai. Menu CSV import dobara chalana safe hai — duplicates skip ho jate hain. Item ko on/off karna uska availability toggle hai.",
  },
  {
    id: "backup",
    title: "Backup & Export (tenant)",
    keywords: ["backup", "export", "restore", "بیک اپ"],
    roles: OWNER,
    body:
      "Settings → Backup & Export is owner-only and asks for the owner's PIN again inside the action. Export downloads ONE JSON file with the restaurant's setup, menu, customers, suppliers, inventory setup and settings (plus order history as read-only reference). Restore validates the file, first writes a safety snapshot of the current state (if the snapshot cannot be written, the restore never starts), then replaces the setup in a single transaction; rows that history depends on are deactivated rather than deleted, and branches are never deleted. Passwords and PINs are never in the file, the FBR token is never exported, and orders/accounting history is never overwritten by a restore. Separately, the whole system's database is backed up daily at 3 AM with an encrypted offsite copy.",
    bodyUr:
      "Settings ← Backup & Export صرف مالک کے لیے ہے اور ایکشن کے اندر مالک کا PIN دوبارہ مانگتا ہے۔ Export ایک JSON فائل ڈاؤن لوڈ کرتا ہے جس میں ریستوران کا سیٹ اپ، مینو، کسٹمرز، سپلائرز، انوینٹری سیٹ اپ اور سیٹنگز ہوتی ہیں (ساتھ میں صرف حوالے کے لیے آرڈر ہسٹری)۔ Restore فائل کی تصدیق کرتا ہے، پہلے موجودہ حالت کا حفاظتی snapshot لکھتا ہے (اگر snapshot نہ لکھا جا سکے تو restore شروع ہی نہیں ہوتا)، پھر ایک ہی transaction میں سیٹ اپ بدل دیتا ہے؛ جن قطاروں پر ہسٹری منحصر ہے وہ حذف ہونے کے بجائے غیر فعال ہو جاتی ہیں، اور برانچیں کبھی حذف نہیں ہوتیں۔ پاس ورڈ اور PIN فائل میں کبھی نہیں ہوتے، FBR ٹوکن کبھی export نہیں ہوتا، اور restore سے آرڈرز/اکاؤنٹنگ ہسٹری کبھی اوپر نہیں لکھی جاتی۔ الگ سے، پورے سسٹم کے ڈیٹا بیس کا بیک اپ روزانہ رات 3 بجے ہوتا ہے جس کی خفیہ (encrypted) کاپی آف سائٹ جاتی ہے۔",
    bodyRoman:
      "Settings → Backup & Export sirf owner ka hai aur action ke andar owner ka PIN dobara mangta hai. Export AIK JSON file download karta hai jis mein restaurant ka setup, menu, customers, suppliers, inventory setup aur settings hoti hain (plus order history read-only reference ke tor par). Restore file ko validate karta hai, pehle current state ka safety snapshot likhta hai (agar snapshot na likha ja sake to restore kabhi shuru nahi hota), phir setup ko aik hi transaction mein replace kar deta hai; jin rows par history depend karti hai wo delete hone ki bajaye deactivate ho jati hain, aur branches kabhi delete nahi hoti hain. Passwords aur PINs file mein kabhi nahi hote, FBR token kabhi export nahi hota, aur orders/accounting history restore se kabhi overwrite nahi hoti. Alag se, pure system ka database daily 3 AM par backup hota hai, encrypted offsite copy ke saath.",
  },
  {
    id: "feedback",
    title: "Customer feedback",
    keywords: ["feedback", "rating", "review", "stars", "رائے"],
    roles: MANAGERS,
    body:
      "Customers can rate an order from the storefront confirmation card or from the restaurant's public feedback link/QR (printed from the Feedback screen); one feedback per order — sending again updates the same record. The Feedback screen (owner/supervisor) shows the overall and per-category averages with rater counts, the rating distribution, a searchable list and CSV export, for Today / Last 7 days / This month / All time. New feedback notifies the owner and supervisor.",
    bodyUr:
      "کسٹمر اسٹور فرنٹ کے تصدیقی کارڈ سے یا ریستوران کے عوامی feedback لنک/QR (جو Feedback اسکرین سے چھپتا ہے) سے آرڈر کی درجہ بندی کر سکتے ہیں؛ فی آرڈر ایک feedback — دوبارہ بھیجنے سے وہی ریکارڈ اپڈیٹ ہوتا ہے۔ Feedback اسکرین (owner/supervisor) مجموعی اور فی کیٹیگری اوسط درجہ بندیاں، درجہ دینے والوں کی تعداد، درجہ بندی کی تقسیم، تلاش کے قابل فہرست اور CSV export دکھاتی ہے — Today / Last 7 days / This month / All time کے لیے۔ نیا feedback مالک اور supervisor کو مطلع کرتا ہے۔",
    bodyRoman:
      "Customers storefront confirmation card se ya restaurant ke public feedback link/QR (jo Feedback screen se print hota hai) se order ko rate kar sakte hain; aik order par aik feedback — dobara bhejne se wohi record update ho jata hai. Feedback screen (owner/supervisor) overall aur per-category averages rater counts ke saath, rating distribution, searchable list aur CSV export dikhati hai, Today / Last 7 days / This month / All time ke liye. Naya feedback owner aur supervisor ko notify karta hai.",
  },
  {
    id: "features_platform",
    title: "Modules, feature switches and the platform",
    keywords: [
      "feature", "module", "band hai", "nazar nahi", "gayab",
      "on karna", "platform", "branch", "شاخ",
    ],
    roles: OWNER,
    body:
      "The suite's modules — KDS, Waiter, Rider, Online Store, Loyalty, Accounting, Inventory, Payroll, Customers, Reports, AI Assistant, Reservations, Promotions and Feedback — can each be switched on or off PER RESTAURANT from the AsanTech platform console; a module that is switched off disappears from the menus and its APIs refuse with a clear message, while the core (login, till, orders, menu, settings) is always on. If a module seems missing, it is most likely switched off at the platform — the restaurant itself cannot flip these switches. Restaurants, their owners and staff accounts are likewise created from the platform (Onboard restaurant), which is also where subscriptions and per-restaurant statistics live.",
    bodyUr:
      "اس سوٹ کے ماڈیولز — KDS، Waiter، Rider، Online Store، Loyalty، Accounting، Inventory، Payroll، Customers، Reports، AI Assistant، Reservations، Promotions اور Feedback — ہر ریستوران کے لیے الگ الگ AsanTech پلیٹ فارم کنسول سے آن یا آف کیے جا سکتے ہیں؛ جو ماڈیول آف ہو وہ مینوز سے غائب ہو جاتا ہے اور اس کی APIs واضح پیغام کے ساتھ انکار کرتی ہیں، جبکہ بنیادی حصہ (لاگ اِن، ٹل، آرڈرز، مینو، سیٹنگز) ہمیشہ آن رہتا ہے۔ اگر کوئی ماڈیول غائب لگے تو غالب امکان یہی ہے کہ وہ پلیٹ فارم سے آف ہے — ریستوران خود یہ سوئچ نہیں بدل سکتا۔ ریستوران، ان کے مالکان اور عملے کے اکاؤنٹ بھی پلیٹ فارم سے ہی بنتے ہیں (Onboard restaurant)، اور سبسکرپشنز اور فی ریستوران اعداد و شمار بھی وہیں ہوتے ہیں۔",
    bodyRoman:
      "Suite ke modules — KDS, Waiter, Rider, Online Store, Loyalty, Accounting, Inventory, Payroll, Customers, Reports, AI Assistant, Reservations, Promotions aur Feedback — har restaurant ke liye alag alag AsanTech platform console se on ya off kiye ja sakte hain; jo module off ho wo menus se ghaib ho jata hai aur uski APIs clear message ke saath refuse karti hain, jabke core (login, till, orders, menu, settings) hamesha on rehta hai. Agar koi module missing lage to sab se zyada mumkin yehi hai ke wo platform se off hai — restaurant khud ye switches flip nahi kar sakta. Restaurants, unke owners aur staff accounts bhi platform se hi bante hain (Onboard restaurant), jahan subscriptions aur per-restaurant statistics bhi hote hain.",
  },
  {
    id: "notifications",
    title: "Notifications, sounds and Smart Alerts",
    keywords: [
      "notification", "alert", "sound", "awaz", "bell", "ghanti",
      "smart alert", "نوٹیفکیشن", "آواز",
    ],
    roles: ALL,
    body:
      "The bell in the top bar keeps a per-user notification history with an unread badge; clicking an entry opens the related screen. Live events also pop a toast with a sound — each category has its own sound (new online order and kitchen tickets chime, order ready dings, warnings use the alert tone). Who receives what follows the work: new online orders go to cashier + owner, kitchen tickets to the kitchen, order ready to waiter + cashier, delivery updates to rider + cashier, reservations to owner + cashier, low stock to owner + supervisor, and session variance / theft flags to the OWNER only. Browsers only allow sound after the first click on the page, so one click anywhere unlocks it for that tab. The top-bar mute silences sounds (the bell still records everything), and per-category toast/sound choices live on the Account page. Asan also SPEAKS the important events out loud — an order being paid, a new online order, a bill request, a void or refund, low stock — in the announcement language set in Asan's own settings (Account → AI Avatar — Asan → Announcement language: English or Urdu; the same choice sits in Asan's corner ⚙ menu). Voice announcements are OFF (mute) by default; switch them on in Asan's settings if wanted; the voice switch lives in the same two places, and the top-bar mute silences the voice as well. Smart Alerts (low stock, stale kitchen tickets, long sessions, COD and more) are rules-based, so they fire even if the AI model is off.",
    bodyUr:
      "اوپر والے بار کی گھنٹی ہر صارف کی نوٹیفکیشن ہسٹری رکھتی ہے جس پر نہ پڑھے ہوئے کا بیج ہوتا ہے؛ کسی اندراج پر کلک کرنے سے متعلقہ اسکرین کھلتی ہے۔ لائیو واقعات آواز کے ساتھ ٹوسٹ بھی دکھاتے ہیں — ہر قسم کی اپنی آواز ہے (نئے آن لائن آرڈر اور کچن ٹکٹ چائم، آرڈر تیار ڈنگ، وارننگ الرٹ ٹون)۔ کسے کیا ملتا ہے یہ کام کے حساب سے ہے: نئے آن لائن آرڈر cashier + owner کو، کچن ٹکٹ کچن کو، آرڈر تیار waiter + cashier کو، ڈیلیوری اپڈیٹس rider + cashier کو، رزرویشنز owner + cashier کو، کم اسٹاک owner + supervisor کو، اور سیشن فرق / چوری کے جھنڈے صرف OWNER کو۔ براؤزر آواز کی اجازت صفحے پر پہلے کلک کے بعد دیتے ہیں، اس لیے ایک کلک اس ٹیب کے لیے آواز کھول دیتا ہے۔ اوپر والے بار کی خاموشی (mute) آوازیں بند کر دیتی ہے (گھنٹی سب کچھ ریکارڈ کرتی رہتی ہے)، اور فی قسم ٹوسٹ/آواز کے انتخاب Account صفحے پر ہیں۔ Asan اہم واقعات بول کر بھی سناتا ہے — آرڈر کی ادائیگی، نیا آن لائن آرڈر، بل کی درخواست، منسوخی یا ریفنڈ، کم اسٹاک — Asan کی اپنی سیٹنگز میں مقرر اعلان کی زبان میں (Account ← AI Avatar — Asan ← Announcement language: English یا Urdu؛ یہی انتخاب Asan کے کونے والے ⚙ مینو میں بھی ہے)۔ صوتی اعلانات بطورِ طے شدہ آن ہیں؛ آواز کا سوئچ انہی دونوں جگہوں پر ہے، اور اوپر والے بار کی خاموشی آواز کو بھی بند کر دیتی ہے۔ Smart Alerts (کم اسٹاک، پرانے کچن ٹکٹ، لمبے سیشن، COD اور مزید) اصولوں پر مبنی ہیں، اس لیے AI ماڈل آف ہو تب بھی چلتے ہیں۔",
    bodyRoman:
      "Top bar ki bell har user ki notification history rakhti hai, unread badge ke saath; kisi entry par click karne se related screen khulti hai. Live events toast bhi dikhate hain, sound ke saath — har category ki apni sound hai (naye online order aur kitchen tickets chime, order ready ding, warnings alert tone use karti hain). Kisko kya milega ye kaam ke hisab se hai: naye online orders cashier + owner ko, kitchen tickets kitchen ko, order ready waiter + cashier ko, delivery updates rider + cashier ko, reservations owner + cashier ko, low stock owner + supervisor ko, aur session variance / theft flags sirf OWNER ko. Browsers sound ki ijazat page par pehle click ke baad dete hain, is liye aik click us tab ke liye sound unlock kar deta hai. Top-bar mute sounds ko silence kar deta hai (bell phir bhi sab record karti hai), aur per-category toast/sound choices Account page par hain. Asan important events ko bol kar bhi sunata hai — order ka pay hona, naya online order, bill request, void ya refund, low stock — Asan ki apni settings mein set announcement language mein (Account → AI Avatar — Asan → Announcement language: English ya Urdu; wohi choice Asan ke corner ⚙ menu mein bhi hai). Voice announcements by default OFF (mute) hain; chahiye to Asan ki settings se on kar lein; voice switch wohi dono jagahon par hai, aur top-bar mute voice ko bhi silence kar deta hai. Smart Alerts (low stock, stale kitchen tickets, long sessions, COD aur mazeed) rules-based hain, is liye AI model off ho tab bhi chalte hain.",
  },
  {
    id: "grow_business",
    title: "Growing the restaurant's sales",
    keywords: [
      "mashwara", "mashvara", "barhane", "barhao", "barhaun",
      "customers barh", "sale barh", "slow hai", "slow chal",
      "advice", "suggestion", "tips", "idea",
      "grahak barh", "bikri barh",
    ],
    roles: MANAGERS,
    body:
      "Ways this POS itself helps a slow day, using features that already exist: run a time-bound Deal or a Promotions campaign for the slow hours (deals can be scheduled for specific weekdays and a same-day time window, and limited to the storefront or the till); switch the Online Store on so customers can order for pickup or delivery; use Table QR cards so dine-in guests order without waiting; attach customers to orders so Loyalty points accrue and bring them back; and read the Hourly Sales report to find the actual slow hours before discounting blindly, plus the Feedback screen to see what guests already like or dislike. Discounts should stay inside the billing engine (deals/campaigns/discount rules) so reports and stock stay exact.",
    bodyUr:
      "یہ POS خود سست دن میں کیسے مدد کرتا ہے، ان خصوصیات سے جو پہلے سے موجود ہیں: سست اوقات کے لیے وقت کی پابند Deal یا Promotions مہم چلائیں (ڈیلز مخصوص ہفتے کے دنوں اور اسی دن کے وقت کے لیے شیڈول ہو سکتی ہیں، اور اسٹور فرنٹ یا ٹل تک محدود کی جا سکتی ہیں)؛ Online Store آن کریں تاکہ کسٹمر پک اپ یا ڈیلیوری کے لیے آرڈر کر سکیں؛ Table QR کارڈ استعمال کریں تاکہ ڈائن اِن مہمان انتظار کیے بغیر آرڈر کریں؛ آرڈرز کے ساتھ کسٹمر منسلک کریں تاکہ Loyalty پوائنٹس بنیں اور وہ واپس آئیں؛ اور اندھا دھند رعایت سے پہلے Hourly Sales رپورٹ پڑھ کر اصل سست اوقات معلوم کریں، ساتھ Feedback اسکرین سے دیکھیں کہ مہمان پہلے سے کیا پسند یا ناپسند کرتے ہیں۔ رعایتیں بلنگ انجن کے اندر رہنی چاہئیں (ڈیلز/مہمات/رعایت کے اصول) تاکہ رپورٹس اور اسٹاک درست رہیں۔",
    bodyRoman:
      "Is POS se slow day mein madad ke tareeqe, maujooda features se: slow hours ke liye time-bound Deal ya Promotions campaign chalayein (deals specific weekdays aur same-day time window ke liye schedule ho sakti hain, aur storefront ya till tak limit ki ja sakti hain); Online Store on karein taake customers pickup ya delivery ke liye order kar sakein; Table QR cards use karein taake dine-in guests baghair wait kiye order karein; orders ke saath customers attach karein taake Loyalty points jama hon aur wo wapas aayein; aur andha dhund discount dene se pehle Hourly Sales report parh kar asal slow hours maloom karein, plus Feedback screen se dekhein ke guests pehle se kya pasand ya napasand karte hain. Discounts billing engine ke andar rehni chahiye (deals/campaigns/discount rules) taake reports aur stock exact rahein.",
  },
  {
    id: "waiter_flow",
    title: "Waiter flow — tables, orders and bill requests",
    keywords: [
      "waiter", "waiter screen", "my tables", "table status",
      "request bill", "bill request", "bill", "serve order", "served",
      "waiter order", "ویٹر", "میز",
    ],
    roles: ["waiter", "cashier", "owner", "supervisor"],
    body:
      "The Waiter — Tables screen shows every floor's tables as cards with their live state (free, running order, bill requested). Tap a table to open its order or start a new one; items are added through the item dialog (variant first for sized items) and each round is fired to the kitchen with the order button. When the kitchen marks items ready, the waiter is notified, serves them and marks the order served. When the guests are done, the waiter taps \"🧾 Request bill\" on the order — the till's cashier is alerted and takes the payment at the till; the waiter never takes payment. A waiter sees only their own tables and orders; the order keeps the waiter's name on it for the record.",
    bodyUr:
      "Waiter — Tables اسکرین ہر منزل کی میزیں کارڈز کی صورت ان کی لائیو حالت کے ساتھ دکھاتی ہے (خالی، جاری آرڈر، بل مانگا گیا)۔ میز پر ٹیپ کریں تو اس کا آرڈر کھلتا ہے یا نیا شروع ہوتا ہے؛ آئٹمز آئٹم ڈائیلاگ سے شامل ہوتے ہیں (سائز والے آئٹم کے لیے پہلے variant) اور ہر راؤنڈ آرڈر بٹن سے کچن بھیجا جاتا ہے۔ جب کچن آئٹمز تیار نشان زد کرے تو ویٹر کو اطلاع ملتی ہے، وہ پیش کرتا ہے اور آرڈر کو served نشان زد کرتا ہے۔ جب مہمان فارغ ہوں تو ویٹر آرڈر پر \"🧾 Request bill\" ٹیپ کرتا ہے — ٹل کے کیشیئر کو الرٹ جاتا ہے اور وہ ٹل پر ادائیگی لیتا ہے؛ ویٹر کبھی ادائیگی نہیں لیتا۔ ویٹر صرف اپنی میزیں اور آرڈر دیکھتا ہے؛ ریکارڈ کے لیے آرڈر پر ویٹر کا نام رہتا ہے۔",
    bodyRoman:
      "Waiter — Tables screen har floor ki tables ko cards ki surat unki live state ke saath dikhati hai (free, running order, bill requested). Table tap karein to uska order khulta hai ya naya shuru hota hai; items item dialog se add hote hain (sized items ke liye pehle variant) aur har round order button se kitchen bhej di jati hai. Jab kitchen items ready mark kare to waiter ko notify kiya jata hai, wo serve karta hai aur order ko served mark karta hai. Jab guests farigh hon to waiter order par \"🧾 Request bill\" tap karta hai — till ka cashier alert ho jata hai aur till par payment leta hai; waiter kabhi payment nahi leta. Waiter sirf apni tables aur orders dekhta hai; record ke liye order par waiter ka naam rehta hai.",
  },
  {
    id: "tables_floors",
    title: "Setting up floors and tables",
    keywords: [
      "add table", "new table", "add floor", "new floor",
      "tables setup", "floor setup", "table names", "میز", "فلور",
    ],
    roles: MANAGERS,
    body:
      "Floors (halls and zones) and their tables are set up in Settings → Branches, Floors & Tables: add a floor first, then add its tables with short names or codes (for example GH1–GH4 for a main hall, F1–F2 for a family hall, O1–O2 outdoors). The Waiter — Tables board, the till's table picker and the Table QR cards all use exactly these tables, and a deactivated table disappears from all of them. Table names print on kitchen tickets and bills, so keep them short.",
    bodyUr:
      "منزلیں (ہال اور زون) اور ان کی میزیں Settings ← Branches, Floors & Tables میں بنتی ہیں: پہلے منزل شامل کریں، پھر اس کی میزیں مختصر ناموں یا کوڈز کے ساتھ (مثلاً مرکزی ہال کے لیے GH1–GH4، فیملی ہال کے لیے F1–F2، باہر کے لیے O1–O2)۔ Waiter — Tables بورڈ، ٹل کا میز منتخب کنندہ اور Table QR کارڈز سب عین یہی میزیں استعمال کرتے ہیں، اور غیر فعال میز ان سب سے غائب ہو جاتی ہے۔ میزوں کے نام کچن ٹکٹ اور بلوں پر چھپتے ہیں، اس لیے مختصر رکھیں۔",
    bodyRoman:
      "Floors (halls aur zones) aur unki tables Settings → Branches, Floors & Tables mein set hoti hain: pehle floor add karein, phir uski tables short names ya codes ke saath (masalan main hall ke liye GH1–GH4, family hall ke liye F1–F2, outdoors ke liye O1–O2). Waiter — Tables board, till ka table picker aur Table QR cards sab exactly yehi tables use karte hain, aur deactivated table un sab se ghaib ho jata hai. Table names kitchen tickets aur bills par print hote hain, is liye unhein short rakhein.",
  },
  {
    id: "discounts",
    title: "Giving a discount on a bill",
    keywords: [
      "discount", "bill discount", "percent off", "discount kaise",
      "رعایت", "ڈسکاؤنٹ",
    ],
    roles: ["owner", "supervisor", "cashier"],
    body:
      "To give a discount on the till: build the order, then use the discount control on the order panel — enter a percent or a fixed amount and the bill totals update before you press Pay. Menu-level price rules live elsewhere: scheduled Deals under Menu → Deals and automatic campaign discounts under Promotions. Every discount is reported per bill in Reports and watched by Theft Radar, where unusually large discounts flag for the owner. A discount is not a cancellation: to cancel a whole order use Void on the Orders screen, which needs a supervisor PIN.",
    bodyUr:
      "ٹل پر رعایت دینے کے لیے: آرڈر بنائیں، پھر آرڈر پینل پر discount کنٹرول استعمال کریں — فیصد یا مقررہ رقم درج کریں اور Pay دبانے سے پہلے بل کے ٹوٹل اپڈیٹ ہو جاتے ہیں۔ مینو سطح کے قیمت اصول اور جگہ ہیں: شیڈول شدہ Deals، Menu ← Deals کے تحت اور خودکار مہم رعایتیں Promotions کے تحت۔ ہر رعایت Reports میں فی بل رپورٹ ہوتی ہے اور Theft Radar اس پر نظر رکھتا ہے، جہاں غیر معمولی بڑی رعایتیں مالک کے لیے نشان زد ہوتی ہیں۔ رعایت منسوخی نہیں ہے: پورا آرڈر منسوخ کرنے کے لیے Orders اسکرین پر Void استعمال کریں، جس کے لیے supervisor کا PIN چاہیے۔",
    bodyRoman:
      "Till par discount dene ke liye: order banayein, phir order panel par discount control use karein — percent ya fixed amount darj karein aur Pay dabane se pehle bill totals update ho jate hain. Menu-level price rules aur jagah hain: scheduled Deals Menu → Deals mein aur automatic campaign discounts Promotions mein. Har discount Reports mein per bill report hota hai aur Theft Radar us par nazar rakhta hai, jahan ghair mamuli bare discounts owner ke liye flag hote hain. Discount cancellation nahi hai: poora order cancel karne ke liye Orders screen par Void use karein, jis ke liye supervisor PIN chahiye.",
  },
  {
    id: "accounting",
    title: "Accounting — journal, expenses and ledgers",
    keywords: [
      "accounting", "journal", "ledger", "chart of accounts",
      "expense entry", "double entry", "اکاؤنٹنگ", "کھاتہ",
    ],
    roles: MANAGERS,
    body:
      "The Accounting screen holds the restaurant's books: the chart of accounts, the journal — every money event posts here automatically (sales, purchases, payroll) — manual expense entries, and per-account ledgers. Day-to-day money questions (profit, who owes what, salaries and dues) are usually answered faster on the Owner Dashboard, which reads the same postings. Posted entries are never edited after the fact: a mistake is fixed with a reversing entry, so the audit trail stays complete.",
    bodyUr:
      "Accounting اسکرین ریستوران کی کھاتا کتاب رکھتی ہے: کھاتوں کا چارٹ، جرنل — ہر رقمی واقعہ یہاں خود بخود درج ہوتا ہے (فروخت، خریداری، پے رول) — دستی خرچ اندراجات، اور فی کھاتا لیجر۔ روزمرہ کے رقمی سوالات (منافع، کس کے ذمے کیا ہے، تنخواہیں اور واجبات) کا جواب عموماً Owner Dashboard پر تیز ملتا ہے، جو یہی اندراجات پڑھتا ہے۔ درج شدہ اندراجات بعد میں کبھی بدلے نہیں جاتے: غلطی الٹی انٹری (reversing entry) سے ٹھیک ہوتی ہے، تاکہ آڈٹ کا سلسلہ مکمل رہے۔",
    bodyRoman:
      "Accounting screen restaurant ki books rakhti hai: chart of accounts, journal — har money event yahan automatically post hota hai (sales, purchases, payroll) — manual expense entries, aur per-account ledgers. Day-to-day money sawal (profit, kisko kya dena hai, salaries aur dues) aam tor par Owner Dashboard par zyada tez jawab milte hain, jo wohi postings parhta hai. Posted entries baad mein kabhi edit nahi hoti hain: ghalti reversing entry se theek hoti hai, taake audit trail mukammal rahe.",
  },
  {
    id: "desi_till",
    title: "The Desi Till (desi restaurants)",
    keywords: [
      "desi", "desi till", "karahi section", "bbq", "tandoor",
      "signature dish", "signature", "دیسی",
    ],
    roles: ALL,
    body:
      "Tenants whose business type is Desi Restaurant get the Desi Till: a white-and-orange, Costco-style layout with the menu on the left and the order panel on the right. Dishes are grouped by kitchen section (Karahi, BBQ, Tandoor, Rice, Chinese and more) and signature dishes carry a star. Tapping a plain item adds it directly to the order panel (×1) with no dialog; the dialog opens only for items with variants or addons, where you pick the variant (Half/Full) and any addons first. Dine-in orders pick their table from the table strip. The bill adds the restaurant's service charge (set in Settings) automatically on top of the items. Everything else follows the standard till rules: an open session first, a customer on every order, and payment by cash or card at Pay.",
    bodyUr:
      "جن tenants کی کاروباری قسم Desi Restaurant ہے انہیں Desi Till ملتا ہے: سفید و نارنجی، Costco طرز کی ترتیب جس میں مینو بائیں اور آرڈر پینل دائیں ہوتا ہے۔ پکوان کچن کے حصوں کے حساب سے گروپ ہوتے ہیں (Karahi، BBQ، Tandoor، Rice، Chinese اور مزید) اور دستخطی پکوانوں پر ستارہ ہوتا ہے۔ سادہ آئٹم ٹیپ کرنے سے وہ سیدھا آرڈر پینل میں شامل ہو جاتا ہے (×1)، کوئی ڈائیلاگ نہیں کھلتا؛ ڈائیلاگ صرف variant یا addons والے آئٹمز کے لیے کھلتا ہے — پہلے variant (Half/Full) اور کوئی addons منتخب کریں، پھر وہ آرڈر پینل میں شامل ہوتا ہے؛ ڈائن اِن آرڈر اپنی میز میزوں والی پٹی سے منتخب کرتے ہیں۔ بل میں ریستوران کا service charge (Settings میں مقرر) آئٹمز کے اوپر خود بخود لگتا ہے۔ باقی سب معیاری ٹل اصولوں پر ہے: پہلے کھلا سیشن، ہر آرڈر پر کسٹمر، اور Pay پر نقد یا کارڈ سے ادائیگی۔",
    bodyRoman:
      "Jin tenants ki business type Desi Restaurant hai unhein Desi Till milta hai: white-and-orange, Costco-style layout jis mein menu left par aur order panel right par hai. Dishes kitchen section ke hisab se grouped hain (Karahi, BBQ, Tandoor, Rice, Chinese aur mazeed) aur signature dishes par star hota hai. Plain item tap karne se wo seedha order panel mein add ho jata hai (×1), koi dialog nahi khulta; dialog sirf variant ya addons wale items ke liye khulta hai — pehle variant (Half/Full) aur koi addons chunein, phir wo order panel mein shamil hota hai; dine-in orders apni table table strip se chunte hain. Bill mein restaurant ka service charge (Settings mein set) items ke upar automatically lag jata hai. Baaki sab standard till rules ke mutabiq hai: pehle open session, har order par customer, aur Pay par cash ya card se payment.",
  },
];

// ---------------------------------------------------------------------
// Retrieval — keyword scoring over the section text. Deliberately
// simple and deterministic: the same discipline as the intent
// router. Latin keywords match on word boundaries (the
// khata⊂khatam lesson); phrases and Urdu-script terms match as
// substrings. Only sections the role may receive are eligible.
// ---------------------------------------------------------------------

function normalize(text: string): string {
  return ` ${text.toLowerCase().replace(/\s+/g, " ")} `;
}

function keywordHit(normalizedQuestion: string, keyword: string): boolean {
  const k = keyword.toLowerCase();
  if (/[\u0600-\u06FF]/.test(k)) return normalizedQuestion.includes(k);
  if (k.includes(" ")) return normalizedQuestion.includes(` ${k} `) || normalizedQuestion.includes(k);
  return normalizedQuestion.includes(` ${k} `) || normalizedQuestion.includes(` ${k}`) || normalizedQuestion.includes(`${k} `);
}

/** The sections relevant to a question, best first. Empty when the
 *  question carries no product topic we know — the caller then
 *  answers from figures/conversation alone. */
export function retrieveKnowledge(
  question: string,
  role: string,
  limit = 3,
): KbSection[] {
  const q = normalize(question);
  const scored: { section: KbSection; score: number; order: number }[] = [];
  KB_SECTIONS.forEach((section, order) => {
    if (section.roles && !section.roles.includes(role)) return;
    let score = 0;
    for (const kw of section.keywords) {
      if (keywordHit(q, kw)) score += kw.includes(" ") ? 2 : 1;
    }
    if (score > 0) scored.push({ section, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, limit).map((s) => s.section);
}

/** The section body in the asker's language: Urdu script → bodyUr,
 *  Roman Urdu → bodyRoman, anything else → the English body. One
 *  helper for every answer site so the three languages can never
 *  drift apart again (Audit v2 #11). */
export function kbBody(
  section: KbSection,
  lang?: "en" | "roman" | "ur",
): string {
  if (lang === "ur") return section.bodyUr;
  if (lang === "roman") return section.bodyRoman;
  return section.body;
}

/** The knowledge block handed to the answering model. For an
 *  Urdu-script conversation the Urdu bodies are handed over, and
 *  for a Roman Urdu conversation the Roman bodies — so anything
 *  the model phrases stays grounded in the asker's own script's
 *  text. */
export function knowledgeBlock(
  sections: KbSection[],
  lang?: "en" | "roman" | "ur",
): string {
  return sections
    .map((s) => `## ${s.title}\n${kbBody(s, lang)}`)
    .join("\n\n");
}
