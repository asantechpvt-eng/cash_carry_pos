// Retail AI pack (T9 advanced, 3.1) — Asan for retail tenants.
//
// The platform fact layer (lib/ai/facts.ts) reads RESTAURANT
// tables (orders, ingredients, riders). A retail tenant asking
// "aaj ki sale?" there would get restaurant-table zeros — wrong.
// This module is the retail twin: same security model, same
// shape (scope guard → intent → PIN gate for money → template,
// model only phrases), but every figure comes from the RETAIL
// canonical stores (retail_sales, retail_sale_items,
// stock_batches via fetchStock, credit_transactions, products).
// Guide-only: nothing here writes, ever.
//
// facts.ts hooks in by business type: retail-family tenants
// (retail / bakery / department_store) take this path for BOTH
// /api/ai/ask and /api/ai/brief; restaurant tenants never see
// it. The faithfulness police (answerFiguresAreFaithful) is
// passed in by facts.ts so there is exactly one implementation
// of the rule "a phrasing may only contain money figures that
// exist in the facts it was given".
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/auth";
import { formatPaisa } from "@/lib/money";
import { fetchStock } from "@/lib/retail-stock-store";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { aiModelAvailable, getAiProvider, AI_SYSTEM_PROMPT_RETAIL } from "@/lib/ai/provider";
import { isStockValueQuestion } from "@/lib/ai/stock-value-guard";
import {
  matchRetailIntent,
  productNameCandidate,
  type RetailIntent,
} from "@/lib/ai/retail-intents";
import {
  detectRetailGuideTopic,
  detectRetailGuideTopicBare,
  findRetailMenuHint,
  retailGuidanceText,
} from "@/lib/ai/retail-guidance";
import { detectLang, type Lang } from "@/lib/ai/lang";
import type { AiCard, AskResult, RoleBrief } from "@/lib/ai/facts";

const fmt = formatPaisa;
const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** The tenant's business type, or null when unreadable. */
export async function fetchBusinessType(
  client: PoolClient,
  tenantId: string,
): Promise<string | null> {
  const res = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  return res.rows[0]?.business_type ?? null;
}

export function isRetailTenant(businessType: string | null): boolean {
  return businessType !== null && isRetailFamilyBusinessType(businessType);
}

// ---------------------------------------------------------------------
// Scope guard — the retail twin of facts.ts's. Checked before any
// figure exists. Payroll and cross-tenant asks are refused for
// everyone; stock VALUE keeps the platform refusal (Asan never
// quotes it); shop totals + khata are manager-only (a cashier's
// own screens never show them).
// ---------------------------------------------------------------------

const PAYROLL_WORDS = /\b(payroll|salar(y|ies)|tankhwa|tankhwah|pagar)\b|تنخواہ/i;
const CROSS_TENANT = /doosr[ea] (shop|restaurant|dukaan)|another (shop|restaurant)|other tenant/i;

const RETAIL_SCOPE_TEXT: Record<string, { en: string; roman: string }> = {
  manager: {
    en: "today's sales, top items, low stock, expiring stock, any product's stock or price, and customer credit",
    roman: "aaj ki sale, top items, low stock, expire honay wala stock, kisi bhi product ka stock ya price, aur customer ka khata",
  },
  cashier: {
    en: "low stock, expiring stock, top items, and any product's stock or price",
    roman: "low stock, expire honay wala stock, top items, aur kisi bhi product ka stock ya price",
  },
};

function retailRefusalText(kind: "payroll" | "scope" | "stock_value", isManager: boolean, lang: Lang): string {
  const scope = isManager ? RETAIL_SCOPE_TEXT.manager : RETAIL_SCOPE_TEXT.cashier;
  if (kind === "payroll") {
    return lang === "en"
      ? `I can't show payroll figures — they live on the Payroll screen behind a PIN. I can help with: ${scope.en}.`
      : `Ye hisaab main nahi dikha sakta — ye Payroll screen mein PIN ke sath mehfooz hai, wahin dekhein. Main in cheezon mein madad kar sakta hoon: ${scope.roman}.`;
  }
  if (kind === "stock_value") {
    return lang === "en"
      ? `I never quote stock value — it lives on the Stock screen. I can help with: ${scope.en}.`
      : `Stock ki value main nahi batata — woh Stock screen par hai. Main in cheezon mein madad kar sakta hoon: ${scope.roman}.`;
  }
  return lang === "en"
    ? `That information isn't available to your role. I can help with: ${scope.en}.`
    : `Ye maloomat aap ke role mein available nahi hai. Main in cheezon mein madad kar sakta hoon: ${scope.roman}.`;
}

function retailPinText(lang: Lang): string {
  return lang === "en"
    ? "Sales and credit figures need your PIN first, exactly like the Reports screens. Verify your PIN above, then ask again — the figures will come straight away."
    : "Sale aur khata wale figures ke liye pehle PIN verify karna lazmi hai (Reports ki tarah). Upar PIN laga kar phir poochein — figures foran mil jayen ge.";
}

// Intent matching lives in lib/ai/retail-intents.ts (pure, so
// its unit tests load under plain node --test).

const RETAIL_MONEY_INTENTS = new Set<RetailIntent>(["retail_sales_today", "retail_khata"]);

const RETAIL_MANAGER_SUGGESTIONS = [
  "What are today's sales?",
  "What's low in stock?",
  "What is expiring soon?",
  "How much credit is outstanding?",
  "What are today's top items?",
];
const RETAIL_CASHIER_SUGGESTIONS = [
  "What's low in stock?",
  "What is expiring soon?",
  "What are today's top items?",
];

const RETAIL_HELP: Record<"manager" | "cashier", { en: string; roman: string }> = {
  manager: {
    en: "Ask me about today's sales, top items, low stock, expiring stock, any product's stock or price, or customer credit — total or by name. You can also ask me how to do anything in the software — making a sale, a GRN, day close, a report — and I will walk you through it step by step. I only guide and report — I never change, add or delete anything myself.",
    roman: "Mujh se aaj ki sale, top items, low stock, expire honay wala stock, kisi product ka stock ya price (\"cheeni ka stock?\"), ya customer ka khata — total ya naam se — poochein. Aap mujh se software mein koi bhi kaam karne ka tareeqa bhi pooch sakte hain — sale, GRN, day close, report — main step by step bata doon ga. Main sirf guide aur report karta hoon — khud kuch change, add ya delete nahi karta.",
  },
  cashier: {
    en: "Ask me about low stock, expiring stock, top items, or any product's stock or price. You can also ask me how to do anything in the software — making a sale, a return, a hold — and I will walk you through it step by step. Shop totals and credit stay on the owner's screens. I only guide and report — I never change anything myself.",
    roman: "Mujh se low stock, expire honay wala stock, top items, ya kisi product ka stock ya price (\"cheeni ka stock?\") poochein. Aap mujh se software mein koi bhi kaam karne ka tareeqa bhi pooch sakte hain — sale, return, hold — main step by step bata doon ga. Shop ke totals aur khata owner ki screens par hi rahen ge. Main sirf guide aur report karta hoon — khud kuch change nahi karta.",
  },
};

// ---------------------------------------------------------------------
// Brief — the retail figures, fetched once from the canonical
// stores. Cards for the widget home + fact lines for the model +
// a data bag for the templates.
// ---------------------------------------------------------------------

interface RetailProductMatch {
  name: string;
  base_unit: string;
  stock_qty: number;
  retail_price_paisa: number;
}

export async function buildRetailBrief(
  client: PoolClient,
  session: SessionClaims,
  role: string,
): Promise<RoleBrief> {
  const isManager = role === "owner" || role === "supervisor";
  const pin = session.pinVerified === true;
  const today = todayInTenantTz();
  const cards: AiCard[] = [];
  const facts: string[] = [];
  const data: Record<string, unknown> = {};
  let pinRequired = false;

  // Today's completed sales + top items (one pair of queries).
  const salesRes = await client.query(
    `SELECT COALESCE(SUM(total_paisa), 0) AS total_paisa, COUNT(*) AS bills
       FROM retail_sales
      WHERE status = 'completed'
        AND (created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
    [today],
  );
  const salesToday = {
    total_paisa: int(salesRes.rows[0]?.total_paisa),
    bills: int(salesRes.rows[0]?.bills),
  };
  data.salesToday = salesToday;
  facts.push(`Retail sales today (${today}): ${fmt(salesToday.total_paisa)} across ${salesToday.bills} bills.`);

  const topRes = await client.query(
    `SELECT i.product_name, SUM(i.base_qty) AS qty, SUM(i.line_total_paisa) AS revenue
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
      WHERE s.status = 'completed'
        AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date
      GROUP BY i.product_name
      ORDER BY revenue DESC
      LIMIT 5`,
    [today],
  );
  const topItems = topRes.rows.map((r) => ({
    name: r.product_name as string,
    qty: int(r.qty),
    revenue_paisa: int(r.revenue),
  }));
  data.topItems = topItems;
  facts.push(
    topItems.length > 0
      ? `Top items today: ${topItems.map((i) => `${i.name} ×${i.qty} (${fmt(i.revenue_paisa)})`).join(", ")}.`
      : "Top items today: nothing sold yet today.",
  );

  // Stock position — the same fetchStock rows the dashboard uses.
  const stockRows = await fetchStock(client);
  const lowStock = stockRows
    .filter((s) => s.low_stock)
    .sort((a, b) => a.total_qty - b.total_qty || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map((s) => ({ name: s.name, stock_qty: s.total_qty, unit: s.base_unit }));
  const lowStockCount = stockRows.filter((s) => s.low_stock).length;
  data.lowStock = lowStock;
  data.lowStockCount = lowStockCount;
  data.productsTracked = stockRows.length;
  facts.push(
    lowStock.length > 0
      ? `Low stock: ${lowStockCount} product(s) at low level — ${lowStock.map((r) => `${r.name} (${r.stock_qty} ${r.unit} left)`).join(", ")}.`
      : "Low stock: no product is at its low-stock level.",
  );

  const expiring = stockRows
    .filter((s) => s.expiring_soon && s.nearest_expiry !== null)
    .sort((a, b) => String(a.nearest_expiry).localeCompare(String(b.nearest_expiry)))
    .slice(0, 5)
    .map((s) => ({
      name: s.name,
      stock_qty: s.total_qty,
      unit: s.base_unit,
      nearest_expiry: s.nearest_expiry as string,
    }));
  const expiringCount = stockRows.filter((s) => s.expiring_soon).length;
  data.expiring = expiring;
  data.expiringCount = expiringCount;
  facts.push(
    expiring.length > 0
      ? `Expiring soon: ${expiringCount} product(s) — ${expiring.map((r) => `${r.name} (${r.stock_qty} ${r.unit}, expires ${r.nearest_expiry})`).join(", ")}.`
      : "Expiring soon: nothing is expiring soon.",
  );

  if (isManager) {
    const khataRes = await client.query(
      `SELECT c.name, COALESCE(SUM(t.amount_paisa), 0) AS outstanding
         FROM customers c
         JOIN credit_transactions t ON t.customer_id = c.id
        GROUP BY c.id, c.name
       HAVING COALESCE(SUM(t.amount_paisa), 0) > 0
        ORDER BY outstanding DESC`,
    );
    const debtors = khataRes.rows.map((r) => ({
      name: r.name as string,
      outstanding_paisa: int(r.outstanding),
    }));
    const khataTotal = debtors.reduce((s, d) => s + d.outstanding_paisa, 0);
    data.khata = { total_paisa: khataTotal, debtors: debtors.slice(0, 5), count: debtors.length };
    facts.push(
      debtors.length > 0
        ? `Credit outstanding: ${fmt(khataTotal)} across ${debtors.length} customer(s) — top: ${debtors.slice(0, 5).map((d) => `${d.name} ${fmt(d.outstanding_paisa)}`).join(", ")}.`
        : "Credit outstanding: no customer owes anything.",
    );
    if (!pin) pinRequired = true;
  }

  if (isManager) {
    cards.push({
      key: "retail_sales_today",
      title: "Today's Sales",
      lines: [
        { label: "Total", value: fmt(salesToday.total_paisa) },
        { label: "Bills", value: String(salesToday.bills) },
      ],
    });
    const khata = data.khata as { total_paisa: number; count: number } | undefined;
    if (khata) {
      cards.push({
        key: "retail_khata",
        title: "Credit Outstanding",
        lines: [
          { label: "Total", value: fmt(khata.total_paisa) },
          { label: "Customers", value: String(khata.count) },
        ],
      });
    }
  }
  cards.push({
    key: "retail_low_stock",
    title: "Low Stock",
    lines: [{ label: "Products at low level", value: String(lowStockCount) }],
  });
  cards.push({
    key: "retail_expiring",
    title: "Expiring Soon",
    lines: [{ label: "Products", value: String(expiringCount) }],
  });

  return {
    role,
    cards,
    factsText: facts.join("\n"),
    factLines: facts,
    pinRequired,
    data,
    suggestions: isManager ? RETAIL_MANAGER_SUGGESTIONS : RETAIL_CASHIER_SUGGESTIONS,
  };
}

/** Product lookup by the name candidate in the question — stock
 *  (summed batches) + retail price, up to 3 matches. */
async function lookupProducts(
  client: PoolClient,
  candidate: string,
): Promise<RetailProductMatch[]> {
  if (!candidate) return [];
  const like = `%${candidate}%`;
  const res = await client.query(
    `SELECT p.name, p.base_unit, p.retail_price_paisa,
            COALESCE((SELECT SUM(qty_on_hand) FROM stock_batches b WHERE b.product_id = p.id), 0) AS stock_qty
       FROM products p
      WHERE p.is_active = true AND p.name ILIKE $1
      ORDER BY p.name
      LIMIT 3`,
    [like],
  );
  if (res.rows.length > 0) {
    return res.rows.map((r) => ({
      name: r.name as string,
      base_unit: r.base_unit as string,
      stock_qty: int(r.stock_qty),
      retail_price_paisa: int(r.retail_price_paisa),
    }));
  }
  // Phrase missed — try the longest single token.
  const tokens = candidate.split(/\s+/).filter((t) => t.length >= 3);
  const longest = tokens.sort((a, b) => b.length - a.length)[0];
  if (!longest || longest === candidate) return [];
  const retry = await client.query(
    `SELECT p.name, p.base_unit, p.retail_price_paisa,
            COALESCE((SELECT SUM(qty_on_hand) FROM stock_batches b WHERE b.product_id = p.id), 0) AS stock_qty
       FROM products p
      WHERE p.is_active = true AND p.name ILIKE $1
      ORDER BY p.name
      LIMIT 3`,
    [`%${longest}%`],
  );
  return retry.rows.map((r) => ({
    name: r.name as string,
    base_unit: r.base_unit as string,
    stock_qty: int(r.stock_qty),
    retail_price_paisa: int(r.retail_price_paisa),
  }));
}

/** One customer's khata by name candidate, or null. */
async function lookupCustomerKhata(
  client: PoolClient,
  candidate: string,
): Promise<{ name: string; outstanding_paisa: number } | null> {
  if (!candidate) return null;
  const res = await client.query(
    `SELECT c.name, COALESCE(SUM(t.amount_paisa), 0) AS outstanding
       FROM customers c
       LEFT JOIN credit_transactions t ON t.customer_id = c.id
      WHERE c.name ILIKE $1
      GROUP BY c.id, c.name
      ORDER BY c.name
      LIMIT 1`,
    [`%${candidate}%`],
  );
  if (res.rows.length === 0) return null;
  return {
    name: res.rows[0].name as string,
    outstanding_paisa: int(res.rows[0].outstanding),
  };
}

// ---------------------------------------------------------------------
// Templates — deterministic answers from the brief's figures.
// ---------------------------------------------------------------------

function retailTemplateAnswer(
  intent: RetailIntent,
  brief: RoleBrief,
  lang: Lang,
  extra: { products?: RetailProductMatch[]; customer?: { name: string; outstanding_paisa: number } | null; candidate?: string },
): string {
  const d = brief.data;
  const roman = lang !== "en";
  switch (intent) {
    case "retail_sales_today": {
      const s = d.salesToday as { total_paisa: number; bills: number };
      return roman
        ? `Aaj ki sale: ${fmt(s.total_paisa)}, kul ${s.bills} bills.`
        : `Today's sales: ${fmt(s.total_paisa)} across ${s.bills} bills.`;
    }
    case "retail_top_items": {
      const items = (d.topItems as { name: string; qty: number; revenue_paisa: number }[]) ?? [];
      if (items.length === 0) return roman ? "Aaj abhi tak koi item nahi bika." : "No items have sold yet today.";
      const list = items.map((i) => `${i.name} ×${i.qty} (${fmt(i.revenue_paisa)})`).join(", ");
      return roman ? `Aaj ke top items: ${list}.` : `Top items today: ${list}.`;
    }
    case "retail_low_stock": {
      if ((d.productsTracked as number) === 0) {
        return roman
          ? "Abhi koi product setup nahi hai — pehle Products screen mein items aur stock add karein, phir main bata sakoon ga kya khatam honay wala hai."
          : "No products are set up yet — add items and stock on the Products screen first, and then I can tell you what is running low.";
      }
      const low = (d.lowStock as { name: string; stock_qty: number; unit: string }[]) ?? [];
      const count = (d.lowStockCount as number) ?? low.length;
      if (count === 0) return roman ? "Stock theek hai — koi product low level par nahi hai." : "Stock is fine — no product is at its low-stock level.";
      return roman
        ? `${count} product(s) low stock par hain: ${low.map((r) => `${r.name} (${r.stock_qty} ${r.unit} baqi)`).join(", ")}.`
        : `${count} product(s) at low stock: ${low.map((r) => `${r.name} (${r.stock_qty} ${r.unit} left)`).join(", ")}.`;
    }
    case "retail_expiring": {
      const exp = (d.expiring as { name: string; stock_qty: number; unit: string; nearest_expiry: string }[]) ?? [];
      const count = (d.expiringCount as number) ?? exp.length;
      if (count === 0) return roman ? "Koi cheez expire honay wali nahi hai." : "Nothing is expiring soon.";
      return roman
        ? `${count} product(s) expire honay wale hain: ${exp.map((r) => `${r.name} (${r.stock_qty} ${r.unit}, expiry ${r.nearest_expiry})`).join(", ")}.`
        : `${count} product(s) expiring soon: ${exp.map((r) => `${r.name} (${r.stock_qty} ${r.unit}, expires ${r.nearest_expiry})`).join(", ")}.`;
    }
    case "retail_khata": {
      if (extra.customer) {
        const c = extra.customer;
        return roman
          ? c.outstanding_paisa > 0
            ? `${c.name} ka khata: ${fmt(c.outstanding_paisa)} baqi hai.`
            : `${c.name} ka khata saaf hai — kuch baqi nahi.`
          : c.outstanding_paisa > 0
            ? `${c.name}'s khata: ${fmt(c.outstanding_paisa)} outstanding.`
            : `${c.name}'s khata is clear — nothing outstanding.`;
      }
      const k = d.khata as { total_paisa: number; count: number; debtors: { name: string; outstanding_paisa: number }[] } | undefined;
      if (!k || k.count === 0) return roman ? "Kisi customer ka khata baqi nahi hai." : "No customer owes anything.";
      const top = k.debtors.map((x) => `${x.name} ${fmt(x.outstanding_paisa)}`).join(", ");
      return roman
        ? `Total khata baqi: ${fmt(k.total_paisa)} (${k.count} customers). Sab se zyada: ${top}.`
        : `Total khata outstanding: ${fmt(k.total_paisa)} (${k.count} customers). Top: ${top}.`;
    }
    case "retail_product_stock": {
      const products = extra.products ?? [];
      if (products.length === 0) {
        return roman
          ? `"${extra.candidate ?? ""}" naam ka product nahi mila — naam check kar ke phir poochein.`
          : `No product matching "${extra.candidate ?? ""}" — check the name and ask again.`;
      }
      const list = products.map((p) => `${p.name}: ${p.stock_qty} ${p.base_unit}`).join(", ");
      return roman ? `Stock: ${list}.` : `Stock: ${list}.`;
    }
    case "retail_product_price": {
      const products = extra.products ?? [];
      if (products.length === 0) {
        return roman
          ? `"${extra.candidate ?? ""}" naam ka product nahi mila — naam check kar ke phir poochein.`
          : `No product matching "${extra.candidate ?? ""}" — check the name and ask again.`;
      }
      const list = products.map((p) => `${p.name}: ${fmt(p.retail_price_paisa)} per ${p.base_unit}`).join(", ");
      return roman ? `Price: ${list}.` : `Price: ${list}.`;
    }
    default:
      return roman
        ? "Is sawal ka jawab mere paas maujood figures mein nahi hai."
        : "I don't have figures that answer that yet.";
  }
}

// ---------------------------------------------------------------------
// The retail ask path — mirror of facts.ts's answerQuestion flow.
// ---------------------------------------------------------------------

export async function answerRetailQuestion(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  question: string,
  lang: Lang,
  police: (answer: string, factsText: string) => boolean,
): Promise<AskResult> {
  // English only in Cash & Carry (owner Dec 14, 2026): Asan always
  // answers in simple English, whatever language the question is in.
  lang = "en";
  const isManager = role === "owner" || role === "supervisor";
  const base = { source: "template" as const, model_available: await aiModelAvailable(), cards: [] as AiCard[], action_id: null };

  // 1. Scope guard — cross-tenant and stock value first: those
  // refusals are absolute, even for a how-to ask.
  if (CROSS_TENANT.test(question)) {
    return { ...base, answer: retailRefusalText("scope", isManager, lang), intent: "refused", refused: true, pin_required: false };
  }
  if (isStockValueQuestion(question)) {
    return { ...base, answer: retailRefusalText("stock_value", isManager, lang), intent: "refused", refused: true, pin_required: false };
  }

  // 1b. How-to / imperative / what-is guide — BEFORE the payroll
  // figures guard and the figure intents. A guide answer carries
  // NO figures (steps only, pointing at the screen that holds the
  // figures behind its own PIN), so the payroll-figures refusal
  // does not apply to it — and if the guide ran after that guard,
  // the payroll how-to topics could never fire at all, since every
  // one of them names salary/payroll. Quantity patterns never match
  // here (they stay figure asks and hit the guards below). No role
  // refusal for guidance: it executes nothing, and the screen
  // itself enforces access (steps say "(owner/supervisor only)"
  // where the screen is role-gated).
  const guideTopic = detectRetailGuideTopic(question);
  if (guideTopic) {
    return {
      ...base,
      answer: retailGuidanceText(guideTopic, lang),
      intent: "retail_guide",
      refused: false,
      pin_required: false,
      action_id: `guide:${guideTopic.id}`,
    };
  }

  // 1c. Payroll figures guard — money figures only, never guidance.
  if (PAYROLL_WORDS.test(question)) {
    return { ...base, answer: retailRefusalText("payroll", isManager, lang), intent: "refused", refused: true, pin_required: false };
  }

  // 2. Intent.
  const intent = matchRetailIntent(question);
  if (!intent) {
    // 2b. Bare-subject guide — runs AFTER the figure intents, so
    // "aaj ki sale" still answers with the figure, not the guide.
    const bareTopic = detectRetailGuideTopicBare(question);
    if (bareTopic) {
      return {
        ...base,
        answer: retailGuidanceText(bareTopic, lang),
        intent: "retail_guide",
        refused: false,
        pin_required: false,
        action_id: `guide:${bareTopic.id}`,
      };
    }
    // 2c. Honest unknown fallback — never invented steps. When the
    // closest menu location is known, point at it; otherwise say so.
    const hint = findRetailMenuHint(question);
    const scope = isManager ? RETAIL_SCOPE_TEXT.manager : RETAIL_SCOPE_TEXT.cashier;
    const pointer = hint
      ? lang === "en"
        ? ` You can find it under ${hint.label} in the sidebar.`
        : ` Aap ise sidebar mein ${hint.label} ke neeche pa sakte hain.`
      : "";
    return {
      ...base,
      answer:
        lang === "en"
          ? `That question is outside the information I can see. I can help with: ${scope.en} — try asking about one of those.${pointer}`
          : `Ye sawal mere paas mojood maloomat se bahir hai. Main in cheezon mein madad kar sakta hoon: ${scope.roman} — inhi mein se kuch poochein.${pointer}`,
      intent: "unknown",
      refused: false,
      pin_required: false,
    };
  }
  if (intent === "retail_help") {
    const help = isManager ? RETAIL_HELP.manager : RETAIL_HELP.cashier;
    return { ...base, answer: lang === "en" ? help.en : help.roman, intent, refused: false, pin_required: false };
  }

  // 3. Money gates: totals + khata are manager-only, PIN-first.
  if (RETAIL_MONEY_INTENTS.has(intent)) {
    if (!isManager) {
      return { ...base, answer: retailRefusalText("scope", isManager, lang), intent: "refused", refused: true, pin_required: false };
    }
    if (!session.pinVerified) {
      return { ...base, answer: retailPinText(lang), intent, refused: false, pin_required: true };
    }
  }

  // 4. Figures + template.
  const brief = await buildRetailBrief(client, session, role);
  const candidate = productNameCandidate(question);
  const extra: Parameters<typeof retailTemplateAnswer>[3] = { candidate };
  if (intent === "retail_product_stock" || intent === "retail_product_price") {
    extra.products = await lookupProducts(client, candidate);
  }
  if (intent === "retail_khata" && candidate) {
    extra.customer = await lookupCustomerKhata(client, candidate);
  }
  const template = retailTemplateAnswer(intent, brief, lang, extra);

  // 5. The model phrases — scoped facts only, policed the same
  // way as the restaurant path; any failure ships the template.
  const intentPrefixes: Record<string, string[]> = {
    retail_sales_today: ["Retail sales today"],
    retail_top_items: ["Top items today"],
    retail_low_stock: ["Low stock"],
    retail_expiring: ["Expiring soon"],
    retail_khata: ["Credit outstanding"],
  };
  const prefixes = intentPrefixes[intent];
  const scopedLines = prefixes
    ? brief.factLines.filter((l) => prefixes.some((p) => l.startsWith(p)))
    : [];
  const modelFacts = scopedLines.join("\n");
  const available = await aiModelAvailable();
  if (available && modelFacts) {
    try {
      const text = await getAiProvider().complete([
        { role: "system", content: AI_SYSTEM_PROMPT_RETAIL },
        {
          role: "user",
          content: `FIGURES (the only facts you may use):\n${modelFacts}\n\nQUESTION: ${question}`,
        },
      ]);
      // English only (owner Dec 21, 2026): the model sometimes
      // mirrors a Roman Urdu question despite the system prompt
      // ("Aaj ki sale Rs ... hai") — a non-English phrasing is
      // rejected and the English template below ships instead.
      if (text && text.length <= 1500 && detectLang(text) === "en" && police(text, modelFacts)) {
        return {
          answer: text,
          source: "model",
          model_available: true,
          intent,
          refused: false,
          pin_required: false,
          cards: brief.cards,
          action_id: null,
        };
      }
    } catch {
      // fall through to the template
    }
  }
  return {
    answer: template,
    source: "template",
    model_available: available,
    intent,
    refused: false,
    pin_required: false,
    cards: brief.cards,
    action_id: null,
  };
}
