// Role-wise AI agents (AI Phase 1) — the permission-aware fact layer.
//
// THE security model (plan §2): the model is never asked to keep a
// secret. For every request the server —
//   1. identifies the session's role,
//   2. refuses out-of-scope topics BEFORE any figure is fetched,
//   3. fetches ONLY the figures that role may already see, using the
//      canonical report functions (dailySales / itemsSold /
//      theftRadar / salesByCashier / sessionSummary / computeRiderDay),
//   4. hands the model that small filtered fact block to phrase.
// A cashier asking for payroll never triggers a payroll query at all —
// the data simply never exists on their side of the wall.
//
// Every answer has a deterministic template built from the same
// figures; the model only re-phrases. Model down → template ships.
// Money figures for managers additionally require the PIN step,
// exactly like the Reports screens they mirror.

import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/auth";
import { dailySales, itemsSold, salesByCashier } from "@/lib/reports";
import { theftRadar } from "@/lib/reports-full";
import { fetchLowStock } from "@/lib/inventory";
import { sessionSummary } from "@/lib/till";
import { computeRiderDay, getSettlement } from "@/lib/delivery";
import { getSubscriptionState } from "@/lib/subscriptions";
import { featureEnabledWithClient } from "@/lib/features";
import { formatPaisa } from "@/lib/money";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import {
  computeSmartAlerts,
  alertThresholds,
} from "@/lib/ai/alerts";
import { aiModelAvailable, getAiProvider, AI_SYSTEM_PROMPT } from "@/lib/ai/provider";
import { retrieveKnowledge, knowledgeBlock, kbBody } from "@/lib/ai/knowledge";
import { howToGuardApplies, isHowToSeeking } from "@/lib/ai/howto-guard";
import { isStockValueQuestion } from "@/lib/ai/stock-value-guard";
import { detectLang } from "@/lib/ai/lang";
import type { Lang } from "@/lib/ai/lang";
import {
  answerRetailQuestion,
  buildRetailBrief,
  fetchBusinessType,
  isRetailTenant,
} from "@/lib/ai/retail-facts";
import { isDialogSeeking } from "@/lib/ai/dialog-guard";
import { tryAgentAction } from "@/lib/ai/execute";
import {
  detectGuideTopic,
  detectLatinGuideTopic,
  detectUrduGuideTopic,
  guidanceText,
} from "@/lib/ai/guidance";
import { getActionDef } from "@/lib/ai/actions";

export interface AiCard {
  key: string;
  title: string;
  lines: { label: string; value: string }[];
}

// Language detection lives in lib/ai/lang.ts (pure, unit-tested in
// isolation); re-exported here so the ask path's import surface
// is unchanged.
export { detectLang };
export type { Lang };

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

async function currentTradingDay(client: PoolClient): Promise<string> {
  const res = await client.query<{ day: string }>(
    `SELECT (${TRADING_DAY_SQL})::text AS day`,
  );
  return res.rows[0].day;
}

// ---------------------------------------------------------------------
// Scope guard — topics a role may not pull through the assistant.
// Checked before ANY fetch. Returns a refusal key or null.
// ---------------------------------------------------------------------

type Refusal = "payroll" | "accounting" | "others" | "totals" | "cross_tenant" | "stock_value";

// WORD BOUNDARIES MATTER here: the bare substring "khata" (ledger)
// also sits inside "kha-TAM" — "khatam honay wala hai" ("about to run
// out"), the most natural Roman Urdu way to ask about low stock. The
// first live owner test hit exactly that collision and got a payroll
// refusal for a stock question. Every Latin-script topic word is
// therefore boundary-anchored so it only matches as a whole word.
const TOPIC = {
  payroll: /\b(payroll|salar(y|ies)|tankhwa|tankhwah|pagar)\b|تنخواہ/i,
  accounting:
    /\b(profits?|munafa|accounting|ledger|journal|khata|expenses?|kharcha)\b|منافع|کھاتا/i,
  crossTenant: /doosr[ea] restaurant|another restaurant|dusra restaurant|other tenant/i,
  othersData:
    /(doosr[ea]|another|other|kisi aur)\s+(cashier|rider|waiter|staff|bande|banday)/i,
  totals:
    /total sale|poori sale|saari sale|sari sale|restaurant ki sale|overall sale|aaj ki sale/i,
  ownScope: /mer[ia]|apn[ia]|my own|\bmy\b/i,
};

export function scopeRefusal(role: string, question: string): Refusal | null {
  if (TOPIC.crossTenant.test(question)) return "cross_tenant";
  if (TOPIC.payroll.test(question)) return "payroll"; // no Phase-1 agent carries payroll — even the owner's
  if (TOPIC.accounting.test(question)) return "accounting";
  // Stock VALUE is refused for every role including the owner: without
  // this, "stock ki value kitni hai?" fell through to the intent layer
  // (cashier: bare "kitni" → my_sales) and the model once quoted the
  // cashier's own sales figure as the stock value. Asan never quotes
  // stock value — it lives on the Inventory screen.
  if (isStockValueQuestion(question)) return "stock_value";
  const isManager = role === "owner" || role === "supervisor";
  if (isManager) return null; // staff summaries + totals are a manager's own screens
  if (TOPIC.othersData.test(question)) return "others";
  if (TOPIC.totals.test(question) && !TOPIC.ownScope.test(question)) {
    return "totals";
  }
  return null;
}

const ROLE_SCOPE_TEXT: Record<string, { en: string; roman: string }> = {
  owner: {
    en: "today's sales, top items, low stock, staff flags, open sessions, alerts and your subscription",
    roman: "aaj ki sale, top items, low stock, staff flags, open sessions, alerts aur aap ki subscription",
  },
  supervisor: {
    en: "today's sales, top items, low stock, staff flags, open sessions and alerts",
    roman: "aaj ki sale, top items, low stock, staff flags, open sessions aur alerts",
  },
  cashier: {
    en: "your own session, your own sales today and your open orders",
    roman: "aap ki apni session, aaj ki apni sale aur aap ke open orders",
  },
  waiter: {
    en: "your own open orders and tables",
    roman: "aap ke apne open orders aur tables",
  },
  kitchen: {
    en: "the kitchen queue and what needs cooking first",
    roman: "kitchen ki queue aur pehle kya banana hai",
  },
  rider: {
    en: "your own deliveries and your own COD settlement",
    roman: "aap ki apni deliveries aur aap ka apna COD hisaab",
  },
};

export function refusalText(role: string, refusal: Refusal, lang: Lang): string {
  const scope = ROLE_SCOPE_TEXT[role] ?? ROLE_SCOPE_TEXT.cashier;
  // Payroll / accounting / stock-value asks get their OWN screen named
  // — and only those asks do. Every other refusal just states the role
  // boundary and lists what this role can ask; it never redirects a
  // stock (or any other) question to an unrelated module, and no
  // internal wording ("Phase 1", "template") ever reaches the user.
  if (refusal === "payroll" || refusal === "accounting" || refusal === "stock_value") {
    const screen =
      refusal === "payroll" ? "Payroll & HR" : refusal === "accounting" ? "Accounting" : "Inventory";
    if (lang === "ur") {
      return `یہ حساب میں نہیں دکھا سکتا — یہ ${screen} اسکرین میں PIN کے ساتھ محفوظ ہے، وہیں دیکھیں۔ میں ان چیزوں میں مدد کر سکتا ہوں: ${scope.roman}۔`;
    }
    return lang === "roman"
      ? `Ye hisaab main nahi dikha sakta — ye ${screen} screen mein PIN ke sath mehfooz hai, wahin dekhein. Main in cheezon mein madad kar sakta hoon: ${scope.roman}.`
      : `I can't show those figures — they live on the ${screen} screen behind a PIN. I can help with: ${scope.en}.`;
  }
  if (lang === "ur") {
    return `یہ معلومات آپ کے رول میں دستیاب نہیں ہیں۔ میں ان چیزوں میں مدد کر سکتا ہوں: ${scope.roman}۔`;
  }
  return lang === "roman"
    ? `Ye maloomat aap ke role mein available nahi hai. Main in cheezon mein madad kar sakta hoon: ${scope.roman}.`
    : `That information isn't available to your role. I can help with: ${scope.en}.`;
}

/** The honest answer for a question no intent — keyword or model —
 *  could place: say plainly that it is outside what the assistant
 *  can see, and list what THIS role can ask. In the user's language,
 *  no jargon, no figures, no unrelated module names. */
export function capabilityText(role: string, lang: Lang): string {
  const scope = ROLE_SCOPE_TEXT[role] ?? ROLE_SCOPE_TEXT.cashier;
  if (lang === "ur") {
    return `یہ سوال میرے پاس موجود معلومات سے باہر ہے۔ میں ان چیزوں میں مدد کر سکتا ہوں: ${scope.roman} — انہی میں سے کچھ پوچھیں۔`;
  }
  return lang === "roman"
    ? `Ye sawal mere paas mojood maloomat se bahir hai. Main in cheezon mein madad kar sakta hoon: ${scope.roman} — inhi mein se kuch poochein.`
    : `That question is outside the information I can see. I can help with: ${scope.en} — try asking about one of those.`;
}

function pinText(lang: Lang): string {
  return lang === "roman"
    ? "Sale aur reports wale figures ke liye pehle PIN verify karna lazmi hai (Reports ki tarah). Upar PIN laga kar phir poochein — figures foran mil jayen ge."
    : "Sales and report figures need your PIN first, exactly like the Reports screens. Verify your PIN above, then ask again — the figures will come straight away.";
}

// ---------------------------------------------------------------------
// Fact builders per role. Each returns display cards + a plain-text
// fact block for the model + a data bag for template answers.
// ---------------------------------------------------------------------

export interface RoleBrief {
  role: string;
  cards: AiCard[];
  factsText: string;
  /** The same facts, one line each — the ask path hands the model
   *  only the lines its intent needs (a small model conflates a full
   *  page of figures; one day's line it can phrase faithfully). */
  factLines: string[];
  pinRequired: boolean;
  data: Record<string, unknown>;
  suggestions: string[];
}

/** Every "Rs …" figure mentioned in a text, normalised ("Rs 1,220.40"
 *  → "1220.40", "Rs 380" → "380"). Used to police model answers: a
 *  phrasing may only contain money figures that exist in the facts it
 *  was given — anything else is invention and the answer is dropped
 *  in favour of the deterministic template. */
export function moneyFiguresIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/Rs\s?[\d,]+(?:\.\d{1,2})?/g)) {
    out.add(m[0].replace(/Rs\s?/, "").replace(/,/g, ""));
  }
  return out;
}

export function answerFiguresAreFaithful(answer: string, factsText: string): boolean {
  const allowed = moneyFiguresIn(factsText);
  for (const f of moneyFiguresIn(answer)) {
    if (!allowed.has(f)) return false;
  }
  return true;
}

const URDU_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
function digitsIn(text: string, n: number): boolean {
  const s = String(n);
  if (text.includes(s)) return true;
  return text.includes(s.replace(/\d/g, (d) => URDU_DIGITS[Number(d)]));
}

/** List intents (low stock, top items) have a second failure mode the
 *  money police can't see: the model names the item but drops its
 *  quantity ("Chicken."), or shortens the name away. An answer that
 *  doesn't carry every listed item (by name, last word at minimum)
 *  AND its quantity is incomplete — drop it for the template, which
 *  lists names and quantities exactly. */
export function listAnswerIsComplete(
  intent: string,
  answer: string,
  brief: RoleBrief,
): boolean {
  const t = answer.toLowerCase();
  const carries = (name: string, qty: number): boolean => {
    const lastWord = name.trim().split(/\s+/).pop()?.toLowerCase() ?? "";
    return (!lastWord || t.includes(lastWord)) && digitsIn(t, qty);
  };
  if (intent === "low_stock") {
    const low = (brief.data.lowStock as { name: string; stock_qty: number }[]) ?? [];
    return low.slice(0, 5).every((r) => carries(r.name, r.stock_qty));
  }
  if (intent === "top_items") {
    const top = (brief.data.topItems as { identity: string; qty: number }[]) ?? [];
    return top.slice(0, 5).every((r) => carries(r.identity, r.qty));
  }
  return true;
}

// Panel suggestion chips — ENGLISH by owner order (19 Oct 2026:
// the panel chrome is English; answers still mirror the asker's
// language). Each string is verified against matchIntent's keyword
// sets above so a tap lands on the intent it names.
const OWNER_SUGGESTIONS = [
  "What are today's sales?",
  "What are today's top items?",
  "What's low in stock?",
  "Any alerts?",
  "How is my subscription?",
  "How do I add a menu item?",
];
const SUPERVISOR_SUGGESTIONS = [
  "What are today's sales?",
  "What are today's top items?",
  "What's low in stock?",
  "Any alerts?",
  "How do I add a menu item?",
];
const CASHIER_SUGGESTIONS = [
  "What is my session balance?",
  "What are my sales today?",
  "What are my open orders?",
  "How does day close work?",
];
const WAITER_SUGGESTIONS = ["What are my open orders?", "What is the status of my tables?"];
const KITCHEN_SUGGESTIONS = ["What's pending in the kitchen?", "Which ticket is oldest?"];
const RIDER_SUGGESTIONS = ["How many deliveries are pending?", "What is my COD for today?"];

async function managerBrief(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  includeYesterday: boolean,
): Promise<RoleBrief> {
  const tenantId = session.tenantId;
  const pin = session.pinVerified === true;
  const cards: AiCard[] = [];
  const facts: string[] = [];
  const data: Record<string, unknown> = {};
  let pinRequired = false;

  const today = await currentTradingDay(client);
  data.tradingDay = today;

  const reportsOn = await featureEnabledWithClient(client, tenantId, "reports");
  if (reportsOn && pin) {
    const daily = await dailySales(client, {
      from: null, to: null, branchId: null, cashierId: null,
    });
    const t = daily.days.find((d) => d.trading_day === today)?.totals ?? daily.days[0]?.totals;
    const totals = t ?? {
      orders: 0, gross_paisa: 0, net_paisa: 0, avg_bill_paisa: 0, refunds_paisa: 0, refunds_count: 0, discount_paisa: 0,
    };
    data.salesToday = totals;
    cards.push({
      key: "sales_today",
      title: "Today's sales",
      lines: [
        { label: "Net sales", value: formatPaisa(totals.net_paisa) },
        { label: "Gross sales", value: formatPaisa(totals.gross_paisa) },
        { label: "Orders", value: String(totals.orders) },
        { label: "Average bill", value: formatPaisa(totals.avg_bill_paisa) },
        { label: "Refunds", value: `${formatPaisa(totals.refunds_paisa)} (${totals.refunds_count})` },
      ],
    });
    facts.push(
      `Today (${today}, trading day): net sales ${formatPaisa(totals.net_paisa)}, gross ${formatPaisa(totals.gross_paisa)}, ${totals.orders} paid orders, average bill ${formatPaisa(totals.avg_bill_paisa)}, refunds ${formatPaisa(totals.refunds_paisa)} across ${totals.refunds_count} orders.`,
    );

    if (includeYesterday) {
      const yRes = await client.query<{ day: string }>(
        `SELECT ((${TRADING_DAY_SQL}) - 1)::text AS day`,
      );
      const yDay = yRes.rows[0].day;
      const yDaily = await dailySales(client, {
        from: yDay, to: yDay, branchId: null, cashierId: null,
      });
      const yt = yDaily.days.find((d) => d.trading_day === yDay)?.totals;
      data.salesYesterday = yt ?? null;
      facts.push(
        yt
          ? `Yesterday (${yDay}): net sales ${formatPaisa(yt.net_paisa)}, gross ${formatPaisa(yt.gross_paisa)}, ${yt.orders} paid orders, average bill ${formatPaisa(yt.avg_bill_paisa)}.`
          : `Yesterday (${yDay}): no paid sales were recorded.`,
      );
    }

    const sold = await itemsSold(client, {
      from: null, to: null, branchId: null, cashierId: null,
    });
    const top = sold.items.slice(0, 5);
    data.topItems = top;
    if (top.length > 0) {
      cards.push({
        key: "top_items",
        title: "Top items today",
        lines: top.map((i) => ({
          label: i.identity,
          value: `×${i.qty} · ${formatPaisa(i.net_paisa)}`,
        })),
      });
      facts.push(
        `Top items today: ${top.map((i) => `${i.identity} x${i.qty} (${formatPaisa(i.net_paisa)})`).join(", ")}.`,
      );
    }

    const radar = await theftRadar(client, tenantId, {
      from: null, to: null, branchId: null, cashierId: null,
    });
    const flagged = radar.staff.filter((s) => s.flags.length > 0);
    data.radarFlagged = flagged;
    data.radarFlagCount = flagged.reduce((a, s) => a + s.flags.length, 0);
    facts.push(
      flagged.length === 0
        ? "Theft Radar today: no staff flags."
        : `Theft Radar today: ${flagged.map((s) => `${s.name ?? "Staff"} has ${s.flags.length} flag(s): ${s.flags.map((f) => f.label).join("; ")}`).join(". ")}.`,
    );
  } else if (reportsOn && !pin) {
    pinRequired = true;
  }

  if (await featureEnabledWithClient(client, tenantId, "inventory")) {
    const low = await fetchLowStock(client, null);
    data.lowStock = low;
    // Truthfulness: "nothing is low" and "nothing is tracked" are
    // different worlds. A tenant with zero ingredients (e.g. a menu-
    // only restaurant) must hear that inventory isn't set up — never
    // a breezy "stock is fine".
    const trackedRes = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM ingredients WHERE is_active = true",
    );
    const tracked = int(trackedRes.rows[0]?.n);
    data.ingredientsTracked = tracked;
    if (tracked === 0) {
      facts.push(
        "Low stock: inventory is not set up yet — no ingredients are being tracked, so nothing can be reported as running low. Ingredients and stock are added on the Inventory screen.",
      );
    } else if (low.length > 0) {
      cards.push({
        key: "low_stock",
        title: "Low stock",
        lines: [
          { label: "Ingredients at/below reorder", value: String(low.length) },
          ...low.slice(0, 5).map((r) => ({
            label: r.name,
            value: `${r.stock_qty} ${r.unit} left`,
          })),
        ],
      });
      facts.push(
        `Low stock: ${low.length} ingredient(s) at or below reorder level: ${low.slice(0, 5).map((r) => `${r.name} (${r.stock_qty} ${r.unit} left)`).join(", ")}.`,
      );
    } else {
      facts.push(
        `Low stock: nothing is at or below its reorder level (${tracked} ingredient(s) tracked).`,
      );
    }
  }

  const openSessions = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM till_sessions WHERE status = 'open'",
  );
  data.openSessions = int(openSessions.rows[0]?.n);
  cards.push({
    key: "open_sessions",
    title: "Till sessions",
    lines: [{ label: "Open now", value: String(data.openSessions) }],
  });
  facts.push(`Till sessions open right now: ${data.openSessions}.`);

  if (await featureEnabledWithClient(client, tenantId, "kds")) {
    const q = await client.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM kot_tickets
        WHERE status IN ('new', 'acknowledged', 'preparing', 'ready')
        GROUP BY status`,
    );
    const counts: Record<string, number> = {};
    let total = 0;
    for (const r of q.rows) {
      counts[r.status] = int(r.n);
      total += int(r.n);
    }
    data.kdsQueue = { counts, total };
    if (total > 0) {
      facts.push(
        `Kitchen queue right now: ${total} active ticket(s) — new ${counts.new ?? 0}, acknowledged ${counts.acknowledged ?? 0}, preparing ${counts.preparing ?? 0}, ready ${counts.ready ?? 0}.`,
      );
    }
  }

  if (role === "owner") {
    const sub = await getSubscriptionState(client, tenantId);
    data.subscription = sub.current;
    if (sub.current) {
      cards.push({
        key: "subscription",
        title: "Subscription",
        lines: [
          { label: "Plan", value: sub.current.planName },
          { label: "Status", value: sub.current.status },
          ...(sub.current.daysRemaining !== null
            ? [{ label: "Days remaining", value: String(sub.current.daysRemaining) }]
            : [{ label: "Period", value: "Open-ended" }]),
        ],
      });
      facts.push(
        `Subscription: plan ${sub.current.planName}, status ${sub.current.status}${sub.current.daysRemaining !== null ? `, ${sub.current.daysRemaining} day(s) remaining` : ", open-ended"}. Subscriptions never lock the POS — warnings only.`,
      );
    }
  }

  const alertsRes = await computeSmartAlerts(client, tenantId, {
    kind: "manager",
    isOwner: role === "owner",
    pinVerified: pin,
  });
  data.alerts = alertsRes.alerts;
  data.alertCount = alertsRes.alerts.length;
  if (alertsRes.alerts.length > 0) {
    cards.push({
      key: "alerts",
      title: "Smart alerts",
      lines: [
        { label: "Need attention", value: String(alertsRes.alerts.length) },
        ...alertsRes.alerts.slice(0, 3).map((a) => ({
          label: a.severity,
          value: a.title,
        })),
      ],
    });
    facts.push(
      `Smart alerts right now (${alertsRes.alerts.length}): ${alertsRes.alerts.map((a) => a.title).join(" | ")}.`,
    );
  } else {
    facts.push("Smart alerts right now: none — nothing needs attention.");
  }

  return {
    role,
    cards,
    factsText: facts.join("\n"),
    factLines: facts,
    pinRequired,
    data,
    suggestions: role === "owner" ? OWNER_SUGGESTIONS : SUPERVISOR_SUGGESTIONS,
  };
}

async function cashierBrief(
  client: PoolClient,
  session: SessionClaims,
): Promise<RoleBrief> {
  const cards: AiCard[] = [];
  const facts: string[] = [];
  const data: Record<string, unknown> = {};

  const sess = await client.query(
    `SELECT * FROM till_sessions
      WHERE opened_by = $1 AND status = 'open'
      ORDER BY opened_at DESC LIMIT 1`,
    [session.userId],
  );
  const row = sess.rows[0];
  if (row) {
    const sum = await sessionSummary(client, row);
    data.mySession = sum;
    cards.push({
      key: "my_session",
      title: "My open session",
      lines: [
        { label: "Expected cash", value: formatPaisa(sum.expected_paisa) },
        { label: "Paid orders", value: String(sum.paid_orders) },
        { label: "Gross so far", value: formatPaisa(sum.gross_paisa) },
        { label: "Cash sales", value: formatPaisa(sum.cash_paisa) },
        { label: "Open orders", value: String(sum.open_orders) },
      ],
    });
    facts.push(
      `My open till session: expected cash ${formatPaisa(sum.expected_paisa)}, ${sum.paid_orders} paid orders, gross ${formatPaisa(sum.gross_paisa)}, cash sales ${formatPaisa(sum.cash_paisa)}, ${sum.open_orders} open order(s).`,
    );
  } else {
    data.mySession = null;
    facts.push("I have no open till session right now.");
  }

  const mine = await salesByCashier(client, {
    from: null, to: null, branchId: null, cashierId: session.userId,
  });
  const me = mine.cashiers[0];
  data.mySales = me ?? null;
  if (me) {
    cards.push({
      key: "my_sales",
      title: "My sales today",
      lines: [
        { label: "Orders", value: String(me.orders) },
        { label: "Gross", value: formatPaisa(me.gross_paisa) },
        { label: "Average bill", value: formatPaisa(me.avg_bill_paisa) },
        { label: "Refunds on my orders", value: String(me.refunds_count) },
      ],
    });
    facts.push(
      `My sales today: ${me.orders} paid orders, gross ${formatPaisa(me.gross_paisa)}, average bill ${formatPaisa(me.avg_bill_paisa)}.`,
    );
  } else {
    facts.push("My sales today: no paid orders yet.");
  }

  const open = await client.query<{ order_number: number; grand_total_paisa: number; status: string }>(
    `SELECT order_number, grand_total_paisa, status FROM orders
      WHERE created_by = $1 AND status IN ('open', 'held')
      ORDER BY created_at ASC LIMIT 10`,
    [session.userId],
  );
  data.myOpenOrders = open.rows;
  if (open.rows.length > 0) {
    cards.push({
      key: "my_open_orders",
      title: "My open orders",
      lines: open.rows.slice(0, 5).map((o) => ({
        label: `Order #${o.order_number} (${o.status})`,
        value: formatPaisa(int(o.grand_total_paisa)),
      })),
    });
    facts.push(
      `My open/held orders: ${open.rows.map((o) => `#${o.order_number} ${formatPaisa(int(o.grand_total_paisa))} (${o.status})`).join(", ")}.`,
    );
  } else {
    facts.push("My open/held orders: none.");
  }

  return {
    role: "cashier",
    cards,
    factsText: facts.join("\n"),
    factLines: facts,
    pinRequired: false,
    data,
    suggestions: CASHIER_SUGGESTIONS,
  };
}

async function waiterBrief(
  client: PoolClient,
  session: SessionClaims,
): Promise<RoleBrief> {
  const cards: AiCard[] = [];
  const facts: string[] = [];
  const data: Record<string, unknown> = {};

  const open = await client.query<{
    order_number: number;
    grand_total_paisa: number;
    status: string;
    table_name: string | null;
  }>(
    `SELECT o.order_number, o.grand_total_paisa, o.status, dt.name AS table_name
       FROM orders o LEFT JOIN dining_tables dt ON dt.id = o.table_id
      WHERE o.created_by = $1 AND o.status IN ('open', 'held')
      ORDER BY o.created_at ASC LIMIT 15`,
    [session.userId],
  );
  data.myOpenOrders = open.rows;
  if (open.rows.length > 0) {
    cards.push({
      key: "my_open_orders",
      title: "My open orders",
      lines: open.rows.slice(0, 6).map((o) => ({
        label: o.table_name ? `${o.table_name} · #${o.order_number}` : `Order #${o.order_number}`,
        value: formatPaisa(int(o.grand_total_paisa)),
      })),
    });
    facts.push(
      `My open orders (${open.rows.length}): ${open.rows.map((o) => `#${o.order_number}${o.table_name ? ` at ${o.table_name}` : ""} ${formatPaisa(int(o.grand_total_paisa))}`).join(", ")}.`,
    );
  } else {
    facts.push("My open orders: none right now.");
  }

  const served = await client.query<{ n: number; gross: number }>(
    `SELECT count(*)::int AS n, COALESCE(sum(grand_total_paisa), 0)::int AS gross
       FROM orders
      WHERE created_by = $1 AND status = 'paid'
        AND trading_day = (${TRADING_DAY_SQL})`,
    [session.userId],
  );
  data.myPaidToday = served.rows[0];
  facts.push(
    `Orders I opened that are paid today: ${int(served.rows[0]?.n)} (${formatPaisa(int(served.rows[0]?.gross))}).`,
  );

  return {
    role: "waiter",
    cards,
    factsText: facts.join("\n"),
    factLines: facts,
    pinRequired: false,
    data,
    suggestions: WAITER_SUGGESTIONS,
  };
}

async function kitchenBrief(
  client: PoolClient,
  session: SessionClaims,
): Promise<RoleBrief> {
  const cards: AiCard[] = [];
  const facts: string[] = [];
  const data: Record<string, unknown> = {};
  const tenantId = session.tenantId;

  if (!(await featureEnabledWithClient(client, tenantId, "kds"))) {
    data.featureOff = "kds";
    return {
      role: "kitchen",
      cards,
      factsText: "The kitchen (KDS) feature is off for this restaurant.",
      factLines: ["The kitchen (KDS) feature is off for this restaurant."],
      pinRequired: false,
      data,
      suggestions: KITCHEN_SUGGESTIONS,
    };
  }

  const q = await client.query<{ status: string; n: number }>(
    `SELECT status, count(*)::int AS n FROM kot_tickets
      WHERE status IN ('new', 'acknowledged', 'preparing', 'ready')
      GROUP BY status`,
  );
  const counts: Record<string, number> = {};
  let total = 0;
  for (const r of q.rows) {
    counts[r.status] = int(r.n);
    total += int(r.n);
  }
  data.queue = { counts, total };

  const thresholds = await alertThresholds(client, tenantId);
  const oldest = await client.query<{ order_number: number; age_seconds: number }>(
    `SELECT o.order_number, EXTRACT(EPOCH FROM (now() - t.created_at))::int AS age_seconds
       FROM kot_tickets t JOIN orders o ON o.id = t.order_id
      WHERE t.status IN ('new', 'acknowledged', 'preparing')
      ORDER BY t.created_at ASC LIMIT 1`,
  );
  data.oldest = oldest.rows[0] ?? null;

  const items = await client.query<{ name: string; qty: number }>(
    `SELECT oi.name_snapshot AS name, sum(ti.qty)::int AS qty
       FROM kot_ticket_items ti
       JOIN kot_tickets t ON t.id = ti.ticket_id
       JOIN order_items oi ON oi.id = ti.order_item_id
      WHERE t.status IN ('new', 'acknowledged', 'preparing')
      GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
  );
  data.pendingItems = items.rows;

  cards.push({
    key: "queue",
    title: "Kitchen queue",
    lines: [
      { label: "Active tickets", value: String(total) },
      { label: "New", value: String(counts.new ?? 0) },
      { label: "Preparing", value: String(counts.preparing ?? 0) },
      { label: "Ready", value: String(counts.ready ?? 0) },
      ...(oldest.rows[0]
        ? [{
            label: "Oldest waiting",
            value: `Order #${oldest.rows[0].order_number} · ${Math.floor(int(oldest.rows[0].age_seconds) / 60)} min`,
          }]
        : []),
    ],
  });
  facts.push(
    total === 0
      ? "Kitchen queue: no active tickets right now."
      : `Kitchen queue: ${total} active ticket(s) — new ${counts.new ?? 0}, acknowledged ${counts.acknowledged ?? 0}, preparing ${counts.preparing ?? 0}, ready ${counts.ready ?? 0}. Tickets waiting over ${thresholds.kds_stale_minutes} minutes count as stale.`,
  );
  if (oldest.rows[0]) {
    facts.push(
      `Oldest waiting ticket: order #${oldest.rows[0].order_number}, waiting ${Math.floor(int(oldest.rows[0].age_seconds) / 60)} minutes.`,
    );
  }
  if (items.rows.length > 0) {
    facts.push(
      `Items to prepare: ${items.rows.map((i) => `${i.name} x${i.qty}`).join(", ")}.`,
    );
  }

  return {
    role: "kitchen",
    cards,
    factsText: facts.join("\n"),
    factLines: facts,
    pinRequired: false,
    data,
    suggestions: KITCHEN_SUGGESTIONS,
  };
}

async function riderBrief(
  client: PoolClient,
  session: SessionClaims,
): Promise<RoleBrief> {
  const cards: AiCard[] = [];
  const facts: string[] = [];
  const data: Record<string, unknown> = {};
  const tenantId = session.tenantId;

  if (!(await featureEnabledWithClient(client, tenantId, "rider"))) {
    data.featureOff = "rider";
    return {
      role: "rider",
      cards,
      factsText: "The rider feature is off for this restaurant.",
      factLines: ["The rider feature is off for this restaurant."],
      pinRequired: false,
      data,
      suggestions: RIDER_SUGGESTIONS,
    };
  }

  const today = await currentTradingDay(client);
  const mine = await client.query<{
    order_number: number;
    status: string;
    grand_total_paisa: number;
    branch_id: string;
  }>(
    `SELECT o.order_number, a.status, o.grand_total_paisa, o.branch_id
       FROM delivery_assignments a JOIN orders o ON o.id = a.order_id
      WHERE a.rider_user_id = $1 AND o.trading_day = $2::date
      ORDER BY o.created_at ASC`,
    [session.userId, today],
  );
  const pending = mine.rows.filter((r) => r.status !== "delivered");
  const delivered = mine.rows.filter((r) => r.status === "delivered");
  data.myDeliveries = { pending: pending.length, delivered: delivered.length };
  cards.push({
    key: "my_deliveries",
    title: "My deliveries today",
    lines: [
      { label: "Pending", value: String(pending.length) },
      { label: "Delivered", value: String(delivered.length) },
      ...pending.slice(0, 5).map((r) => ({
        label: `Order #${r.order_number} (${r.status})`,
        value: `Collect ${formatPaisa(int(r.grand_total_paisa))}`,
      })),
    ],
  });
  facts.push(
    pending.length === 0 && delivered.length === 0
      ? "My deliveries today: none assigned yet."
      : `My deliveries today: ${delivered.length} delivered, ${pending.length} pending${pending.length ? ` (${pending.map((r) => `#${r.order_number} collect ${formatPaisa(int(r.grand_total_paisa))}`).join(", ")})` : ""}.`,
  );

  const branchIds = [...new Set(mine.rows.map((r) => r.branch_id))];
  let cod = 0;
  let fees = 0;
  let net = 0;
  let settled = branchIds.length > 0;
  for (const b of branchIds) {
    const day = await computeRiderDay(client, b, session.userId, today);
    cod += day.cod_cash_paisa;
    fees += day.fees_earned_paisa;
    net += day.net_payable_paisa;
    const s = await getSettlement(client, b, session.userId, today);
    if (!s) settled = false;
  }
  data.mySettlement = { cod, fees, net, settled, branches: branchIds.length };
  if (branchIds.length > 0) {
    cards.push({
      key: "my_settlement",
      title: "My COD today",
      lines: [
        { label: "COD collected", value: formatPaisa(cod) },
        { label: "My delivery fees", value: formatPaisa(fees) },
        { label: "Net payable to restaurant", value: formatPaisa(net) },
        { label: "Settled", value: settled ? "Yes" : "Not yet" },
      ],
    });
    facts.push(
      `My COD today: collected ${formatPaisa(cod)} cash, my delivery fees ${formatPaisa(fees)}, net payable to the restaurant ${formatPaisa(net)}. Today is ${settled ? "settled" : "not settled yet"}.`,
    );
  }

  return {
    role: "rider",
    cards,
    factsText: facts.join("\n"),
    factLines: facts,
    pinRequired: false,
    data,
    suggestions: RIDER_SUGGESTIONS,
  };
}

export async function buildRoleBrief(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  opts: { includeYesterday?: boolean } = {},
): Promise<RoleBrief> {
  // (T9 3.1) Retail tenants get the retail brief (retail cards
  // + retail-scoped suggestions) so the widget home never shows
  // restaurant figures to a shop.
  const businessType = await fetchBusinessType(client, session.tenantId);
  if (isRetailTenant(businessType)) {
    return buildRetailBrief(client, session, role);
  }
  switch (role) {
    case "owner":
    case "supervisor":
      return managerBrief(client, session, role, opts.includeYesterday === true);
    case "cashier":
      return cashierBrief(client, session);
    case "waiter":
      return waiterBrief(client, session);
    case "kitchen":
      return kitchenBrief(client, session);
    case "rider":
      return riderBrief(client, session);
    default:
      return {
        role,
        cards: [],
        factsText: "",
        factLines: [],
        pinRequired: false,
        data: {},
        suggestions: [],
      };
  }
}

// ---------------------------------------------------------------------
// Templates — the deterministic answer built from the same figures.
// These ship whenever the model is unavailable, slow or disabled.
// ---------------------------------------------------------------------

const fmt = formatPaisa;

function templateAnswer(
  role: string,
  intent: string,
  brief: RoleBrief,
  lang: Lang,
): string {
  const d = brief.data;
  const roman = lang !== "en";
  // A matched intent on a switched-off feature answers THAT — an
  // empty queue/delivery book would be a lie about the tenant's day.
  if (d.featureOff === "kds") {
    return roman
      ? "Kitchen (KDS) feature is restaurant ke liye band hai — is liye queue ki maloomat nahi mil sakti."
      : "The kitchen (KDS) feature is off for this restaurant, so queue information isn't available.";
  }
  if (d.featureOff === "rider") {
    return roman
      ? "Rider/delivery feature is restaurant ke liye band hai — is liye deliveries aur COD ki maloomat nahi mil sakti."
      : "The rider/delivery feature is off for this restaurant, so delivery and COD information isn't available.";
  }
  switch (intent) {
    case "sales_today": {
      const t = d.salesToday as { net_paisa: number; orders: number; avg_bill_paisa: number } | undefined;
      if (!t) return roman ? "Aaj ki sale ka record abhi nahi mila." : "Today's sales record is not available yet.";
      return roman
        ? `Aaj ki sale: net ${fmt(t.net_paisa)}, kul ${t.orders} paid orders, average bill ${fmt(t.avg_bill_paisa)}.`
        : `Today's sales: net ${fmt(t.net_paisa)} across ${t.orders} paid orders, average bill ${fmt(t.avg_bill_paisa)}.`;
    }
    case "sales_yesterday": {
      const t = d.salesYesterday as { net_paisa: number; orders: number } | null | undefined;
      if (!t) return roman ? "Kal koi paid sale record nahi hui." : "No paid sales were recorded yesterday.";
      return roman
        ? `Kal ki sale: net ${fmt(t.net_paisa)}, kul ${t.orders} paid orders.`
        : `Yesterday's sales: net ${fmt(t.net_paisa)} across ${t.orders} paid orders.`;
    }
    case "top_items": {
      const items = (d.topItems as { identity: string; qty: number; net_paisa: number }[]) ?? [];
      if (items.length === 0) return roman ? "Aaj abhi tak koi item nahi bika." : "No items have sold yet today.";
      const list = items.map((i) => `${i.identity} ×${i.qty} (${fmt(i.net_paisa)})`).join(", ");
      return roman ? `Aaj ke top items: ${list}.` : `Top items today: ${list}.`;
    }
    case "low_stock": {
      // Zero tracked ingredients = inventory was never set up. The
      // truthful answer is the empty state, never "stock is fine"
      // and never a refusal.
      if (d.ingredientsTracked === 0) {
        if (lang === "ur") {
          return "آپ کے ریسٹورنٹ میں ابھی انوینٹری سیٹ اپ نہیں ہے — کوئی خام مال ٹریک نہیں ہو رہا، اس لیے ختم ہونے والی چیز کا حساب نہیں بن سکتا۔ پہلے Inventory اسکرین میں خام مال اور اسٹاک شامل کریں، پھر میں بتا سکوں گا کیا ختم ہونے والا ہے۔";
        }
        return roman
          ? "Aap ke restaurant mein abhi inventory setup nahi hai — koi ingredient track nahi ho raha, is liye khatam honay wali cheez ka hisaab nahi ban sakta. Pehle Inventory screen mein ingredients aur stock add karein, phir main bata sakoon ga kya khatam honay wala hai."
          : "Inventory isn't set up for this restaurant yet — no ingredients are being tracked, so nothing can be reported as running low. Add ingredients and stock on the Inventory screen first, and then I can tell you what is about to finish.";
      }
      const low = (d.lowStock as { name: string; stock_qty: number; unit: string }[]) ?? [];
      if (low.length === 0) return roman ? "Stock theek hai — koi ingredient reorder level par nahi hai." : "Stock is fine — no ingredient is at its reorder level.";
      return roman
        ? `${low.length} ingredients reorder level par hain: ${low.slice(0, 5).map((r) => `${r.name} (${r.stock_qty} ${r.unit} baqi)`).join(", ")}.`
        : `${low.length} ingredient(s) at reorder level: ${low.slice(0, 5).map((r) => `${r.name} (${r.stock_qty} ${r.unit} left)`).join(", ")}.`;
    }
    case "staff_flags": {
      const flagged = (d.radarFlagged as { name: string | null; flags: unknown[] }[]) ?? [];
      if (flagged.length === 0) return roman ? "Aaj Theft Radar par koi staff flag nahi hai." : "No Theft Radar staff flags today.";
      return roman
        ? `Aaj ${flagged.length} staff member(s) par radar flags hain: ${flagged.map((s) => `${s.name ?? "Staff"} (${s.flags.length})`).join(", ")}. Tafseel Reports → Theft Radar mein hai.`
        : `${flagged.length} staff member(s) have radar flags today: ${flagged.map((s) => `${s.name ?? "Staff"} (${s.flags.length})`).join(", ")}. Details are in Reports → Theft Radar.`;
    }
    case "sessions": {
      const n = (d.openSessions as number) ?? 0;
      return roman
        ? `Is waqt ${n} till session(s) khulay hain.`
        : `${n} till session(s) are open right now.`;
    }
    case "subscription": {
      const s = d.subscription as { planName: string; status: string; daysRemaining: number | null } | null | undefined;
      if (!s) return roman ? "Subscription ka koi record nahi mila." : "No subscription record found.";
      return roman
        ? `Aap ki subscription: ${s.planName} plan, status ${s.status}${s.daysRemaining !== null ? `, ${s.daysRemaining} din baqi` : " (open-ended)"}. Yaad rahe — subscription khatam honay par POS band nahi hota, sirf warning ati hai.`
        : `Your subscription: ${s.planName} plan, status ${s.status}${s.daysRemaining !== null ? `, ${s.daysRemaining} day(s) remaining` : " (open-ended)"}. Remember — the POS never locks at expiry; it only warns.`;
    }
    case "alerts": {
      const alerts = (d.alerts as { title: string }[]) ?? [];
      if (alerts.length === 0) return roman ? "Abhi koi alert nahi hai — sab theek chal raha hai." : "No alerts right now — everything looks fine.";
      return roman
        ? `${alerts.length} alert(s) hain: ${alerts.slice(0, 4).map((a) => a.title).join(" · ")}. Tafseel Reports → Alerts mein hai.`
        : `${alerts.length} alert(s): ${alerts.slice(0, 4).map((a) => a.title).join(" · ")}. Details are in Reports → Alerts.`;
    }
    case "my_session": {
      const s = d.mySession as { expected_paisa: number; paid_orders: number; gross_paisa: number } | null;
      if (!s) return roman ? "Aap ki koi session abhi khuli nahi hai." : "You have no open session right now.";
      return roman
        ? `Aap ki session: expected cash ${fmt(s.expected_paisa)}, ${s.paid_orders} paid orders, gross ${fmt(s.gross_paisa)}.`
        : `Your session: expected cash ${fmt(s.expected_paisa)}, ${s.paid_orders} paid orders, gross ${fmt(s.gross_paisa)}.`;
    }
    case "my_sales": {
      const m = (d.mySales as { orders: number; gross_paisa: number } | null) ??
        (d.myPaidToday as { n: number; gross: number } | undefined);
      if (!m) return roman ? "Aaj abhi tak aap ki koi paid sale nahi hai." : "You have no paid sales yet today.";
      const orders = "orders" in m ? m.orders : m.n;
      const gross = "gross_paisa" in m ? m.gross_paisa : m.gross;
      return roman
        ? `Aaj aap ki sale: ${orders} paid orders, gross ${fmt(gross)}.`
        : `Your sales today: ${orders} paid orders, gross ${fmt(gross)}.`;
    }
    case "my_orders": {
      const rows = (d.myOpenOrders as { order_number: number; grand_total_paisa: number }[]) ?? [];
      if (rows.length === 0) return roman ? "Aap ke koi open orders nahi hain." : "You have no open orders right now.";
      return roman
        ? `Aap ke ${rows.length} open orders hain: ${rows.slice(0, 5).map((o) => `#${o.order_number} (${fmt(int(o.grand_total_paisa))})`).join(", ")}.`
        : `You have ${rows.length} open order(s): ${rows.slice(0, 5).map((o) => `#${o.order_number} (${fmt(int(o.grand_total_paisa))})`).join(", ")}.`;
    }
    case "queue": {
      const q = d.queue as { counts: Record<string, number>; total: number } | undefined;
      if (!q || q.total === 0) return roman ? "Kitchen ki queue khaali hai — koi active ticket nahi." : "The kitchen queue is empty — no active tickets.";
      return roman
        ? `Kitchen mein ${q.total} active tickets hain: naye ${q.counts.new ?? 0}, preparing ${q.counts.preparing ?? 0}, ready ${q.counts.ready ?? 0}.`
        : `The kitchen has ${q.total} active ticket(s): new ${q.counts.new ?? 0}, preparing ${q.counts.preparing ?? 0}, ready ${q.counts.ready ?? 0}.`;
    }
    case "my_deliveries": {
      const m = d.myDeliveries as { pending: number; delivered: number } | undefined;
      if (!m) return roman ? "Aaj aap ko koi delivery assign nahi hui." : "No deliveries assigned to you today.";
      return roman
        ? `Aaj aap ki deliveries: ${m.delivered} delivered, ${m.pending} pending.`
        : `Your deliveries today: ${m.delivered} delivered, ${m.pending} pending.`;
    }
    case "my_settlement": {
      const s = d.mySettlement as { cod: number; fees: number; net: number; settled: boolean } | undefined;
      if (!s) return roman ? "Aaj ka COD hisaab abhi nahi bana (koi delivery nahi hui)." : "No COD figures yet today (no deliveries).";
      return roman
        ? `Aaj ka COD: cash jama ${fmt(s.cod)}, aap ki delivery fees ${fmt(s.fees)}, restaurant ko net dena ${fmt(s.net)}. Settlement ${s.settled ? "ho chuki hai" : "abhi baqi hai"}.`
        : `Today's COD: collected ${fmt(s.cod)}, your delivery fees ${fmt(s.fees)}, net payable to the restaurant ${fmt(s.net)}. Settlement ${s.settled ? "is done" : "is still pending"}.`;
    }
    default:
      return brief.factsText
        ? brief.factsText.split("\n").slice(0, 3).join(" ")
        : roman
          ? "Is sawal ka jawab mere paas maujood figures mein nahi hai."
          : "I don't have figures that answer that yet.";
  }
}

const HELP_TEXT: Record<string, { en: string; roman: string }> = {
  manager: {
    en: "Ask me about today's or yesterday's sales, top items, low stock, staff flags (Theft Radar), open sessions, alerts or your subscription — or ask me HOW to do anything in this POS and I'll walk you through the exact steps on the real screens: change a price, add an item, record a stock entry, switch online ordering, close the day, and more. I only guide and report — I never change, add or delete anything myself. Refunds, voids and payroll stay on their own screens, and I can explain those steps too.",
    roman: "Mujh se aaj ya kal ki sale, top items, low stock, staff flags (Theft Radar), open sessions, alerts ya subscription poochein — ya ye poochein ke POS mein koi kaam KAISE hota hai, main asal screens par mukammal steps bata dunga: price badalna, item add karna, stock entry, online ordering on/off, day close, aur bohat kuch. Main sirf guide aur report karta hoon — khud kuch change, add ya delete nahi karta. Refund, void aur payroll apni screens par hi rahen ge, un ke steps bhi main bata sakta hoon.",
  },
  cashier: {
    en: "Ask me about your open session, your sales today or your open orders — or ask me how to do anything at the till and I'll give you the exact steps. I can't create or change an order myself: I guide, you tap. For a refund or void you still need the normal process with a supervisor PIN — I can explain the steps but never apply one.",
    roman: "Mujh se apni session, aaj ki apni sale ya apne open orders poochein — ya till par koi kaam karne ka tareeqa poochein, main mukammal steps bata dunga. Main khud order bana ya change nahi sakta: main guide karta hoon, tap aap karte hain. Refund ya void ke liye wahi purana tareeqa hai — supervisor PIN lazmi hai; main sirf steps bata sakta hoon, apply nahi kar sakta.",
  },
  waiter: {
    en: "Ask me about your open orders and tables. I can see only the orders you opened.",
    roman: "Mujh se apne open orders aur tables poochein. Main sirf wohi orders dekh sakta hoon jo aap ne kholay hain.",
  },
  kitchen: {
    en: "Ask me what is pending in the kitchen or which ticket is oldest. I only see the KDS queue.",
    roman: "Mujh se poochein ke kitchen mein kya pending hai ya sab se purana ticket konsa hai. Main sirf KDS queue dekh sakta hoon.",
  },
  rider: {
    en: "Ask me about your pending deliveries or today's COD — only your own, never another rider's.",
    roman: "Mujh se apni pending deliveries ya aaj ka COD poochein — sirf aap ka apna hisaab, kisi doosre rider ka nahi.",
  },
};

// ---------------------------------------------------------------------
// Intent routing — the intent decides WHICH canonical figures get
// fetched (via the role brief) and which template applies. Two layers:
//   1. Deterministic keyword matching (below) — broad synonym sets in
//      English + Roman Urdu + Urdu script, because real staff phrase
//      questions every way imaginable ("khatam honay wala hai",
//      "kya kam ho raha hai", "running out"). A miss here used to
//      fall through to a wrong refusal — that was the owner's first
//      live complaint, so the sets are deliberately generous.
//   2. A MODEL-CLASSIFIED fallback (classifyIntent) for whatever the
//      keywords miss: the local model may only pick an intent id
//      from this role's catalogue — never figures, never a refusal.
//      Its pick flows through the SAME gates as a keyword hit (scope
//      guard already ran; money intents still need the PIN).
// Both layers missing → the honest capability answer, never a
// refusal written for some other topic.
// ---------------------------------------------------------------------

const ADVICE_WORDS = [
  "mashwara", "mashvara", "advice", "suggestion", "suggestions",
  "barhane", "barhao", "barhaun", "tips",
];

/** Advice / ideas-seeking questions are conversation, not data
 *  requests (see the guard in matchIntent). */
export function isAdviceSeeking(question: string): boolean {
  const t = question.toLowerCase();
  return ADVICE_WORDS.some((w) =>
    new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t),
  );
}

function matchIntent(role: string, q: string): string | null {
  const t = ` ${q.toLowerCase().replace(/\s+/g, " ")} `;
  const has = (...words: string[]) => words.some((w) => t.includes(w));

  // "What can you do" — the capability tour. (How-to phrasing —
  // kaise / how to / tareeqa — no longer lands here: since the
  // Knowledge Base landed, a how-to question falls through to the
  // conversational path and is answered from the product manual;
  // the figure intents below still win when the question carries a
  // figure word, exactly as before.)
  if (has("help", "madad", "what can you", "kar sakte", "kar sakta", "kya kya kar")) {
    return "help";
  }

  // An explicit "tell me everything" ask beats any single-figure
  // keyword it happens to contain ("sab kuch batao aaj ka" tripped
  // over the bare "aaj" → sales_today in the first staging battery).
  if (has("sab kuch", "sab batao", "saara haal", "overview", "summary", "briefing", "mukammal report")) {
    return "summary";
  }

  // Advice-seeking is conversation, never a figure intent: "Aaj
  // restaurant bohat slow hai, customers barhane ke liye kuch
  // mashwara do" contains the bare word "aaj" but asks for ideas,
  // not today's total (owner defect, 17 Oct 2026 — the same
  // sentence the lookup parser used to capture). Returning null
  // hands it to the conversational path; answerQuestion also skips
  // the model classifier for advice-shaped questions so a small
  // local model cannot drag them back into a figure intent.
  if (isAdviceSeeking(q)) {
    return null;
  }

  // How-to questions are conversation too, never a figure intent:
  // the substring sets below hand a figure intent to ANY question
  // containing a figure word, so "stock kesay add karte hain?"
  // got the low-stock figures and "discount kesay lagate hain?"
  // got the Theft Radar (Phase 2A residual, proven identical in
  // pre-2A code). A method-shaped question that does not ask for
  // a value belongs to the knowledge path. The guard in
  // lib/ai/howto-guard checks the value markers FIRST, so a
  // genuinely figure-shaped ask ("aaj ki sale kitni hai?") keeps
  // its figure intent exactly as before — figures-first
  // precedence for value questions is deliberate and unchanged.
  if (howToGuardApplies(q)) {
    return null;
  }

  // Dialog-behaviour questions are manual questions, never figure
  // intents (Oct 2026): "Does the item dialog open...?" hit the
  // sessions intent via the bare "till" keyword, and cashier /
  // waiter branches caught the same asks via "open". The dialog
  // rule (Desi direct-add vs standard dialog-always) lives in
  // the knowledge path, so these return null here exactly like
  // how-to questions do.
  if (isDialogSeeking(q)) {
    return null;
  }

  const isManager = role === "owner" || role === "supervisor";
  if (isManager) {
    const subWords = has("subscription", "plan", "package", "renew", "سبسکرپشن");
    if (subWords && (has("expire", "expiry", "khatam", "khatm", "end", "halat", "status", "kab", "kitne din", "mahina", "month") || role === "owner")) {
      // Subscription figures exist for the owner only; a supervisor
      // asking lands on the capability answer, not a fake record.
      if (role === "owner") return "subscription";
      return null;
    }
    if (has("alert", "attention", "warning", "koi masla", "garbar", "kuch ghalat", "الرٹ", "توجہ")) return "alerts";
    if (has("void", "refund", "discount", "radar", "flag", "theft", "chori", "staff", "عملہ")) return "staff_flags";
    if (
      has(
        "stock", "khatam", "khatm", "reorder", "ingredient",
        "kam hai", "kam ho raha", "kam hone", "kam honay", "kam hain", "kya kam", "kya kya kam",
        "low stock", "running out", "run out", "khaam maal", "kham mal",
        "اسٹاک", "ختم", "خام مال", "اجزاء",
      )
    ) return "low_stock";
    if (
      has(
        "top", "sab se zyada", "sab se ziada", "zyada bik", "best sell", "popular",
        "konsa item", "kon sa item", "kya bika", "bikne wala", "سب سے زیادہ",
      )
    ) return "top_items";
    if (has("session", "drawer", "khulay", "khuli", "khula", "till", "سیشن")) return "sessions";
    if (has("kal ", "kal?", "kal)", "yesterday", "pichla din", "pichle din", "کل")) return "sales_yesterday";
    if (has("sale", "sales", "aaj", "today", "kamai", "bikri", "revenue", "order", "آج", "فروخت", "بکری", "سیل")) return "sales_today";
  } else {
    switch (role) {
      case "cashier":
        if (has("session", "drawer", "expected", "cash", "khuli", "khula", "float", "سیشن")) return "my_session";
        if (has("open", "held", "pending", "rukay hue")) return "my_orders";
        if (has("sale", "bikri", "kitni", "kitna", "order", "aaj", "kamai", "فروخت")) return "my_sales";
        break;
      case "waiter":
        if (has("order", "table", "open", "khulay")) return "my_orders";
        if (has("paid", "serve", "bikri", "sale")) return "my_sales";
        break;
      case "kitchen":
        if (has("queue", "ticket", "pending", "banana", "purana", "oldest", "late", "kitchen", "کچن")) return "queue";
        break;
      case "rider":
        if (has("settle", "cod", "pais", "collection", "hisaab", "hisab", "fees", "jama", "dene")) return "my_settlement";
        if (has("deliver", "pending", "order", "assign")) return "my_deliveries";
        break;
      default:
        break;
    }
  }

  // Anything else unmatched returns null so the classifier (and
  // then the capability answer) can have its turn.
  return null;
}

// The catalogue the classifying model may choose from, per role.
// Ids only — descriptions exist purely to help the small model pick.
const CLASSIFY_CATALOG: Record<string, { id: string; desc: string }[]> = {
  owner: [
    { id: "sales_today", desc: "today's sales, revenue, or order count" },
    { id: "sales_yesterday", desc: "yesterday's sales" },
    { id: "top_items", desc: "best-selling or most sold items" },
    { id: "low_stock", desc: "stock or ingredients running low, about to finish, or needing reorder" },
    { id: "staff_flags", desc: "staff voids, refunds, discounts, or theft-radar flags" },
    { id: "sessions", desc: "open till sessions or drawers" },
    { id: "subscription", desc: "subscription plan, status, or expiry" },
    { id: "alerts", desc: "alerts, warnings, or anything needing attention" },
    { id: "summary", desc: "a general overview of everything today" },
  ],
  supervisor: [
    { id: "sales_today", desc: "today's sales, revenue, or order count" },
    { id: "sales_yesterday", desc: "yesterday's sales" },
    { id: "top_items", desc: "best-selling or most sold items" },
    { id: "low_stock", desc: "stock or ingredients running low, about to finish, or needing reorder" },
    { id: "staff_flags", desc: "staff voids, refunds, discounts, or theft-radar flags" },
    { id: "sessions", desc: "open till sessions or drawers" },
    { id: "alerts", desc: "alerts, warnings, or anything needing attention" },
    { id: "summary", desc: "a general overview of everything today" },
  ],
  cashier: [
    { id: "my_session", desc: "the cashier's own open till session and expected cash" },
    { id: "my_sales", desc: "the cashier's own sales today" },
    { id: "my_orders", desc: "the cashier's own open or held orders" },
    { id: "summary", desc: "a general overview of the cashier's own figures" },
  ],
  waiter: [
    { id: "my_orders", desc: "the waiter's own open orders and tables" },
    { id: "my_sales", desc: "orders the waiter opened that are paid today" },
    { id: "summary", desc: "a general overview of the waiter's own figures" },
  ],
  kitchen: [
    { id: "queue", desc: "the kitchen queue, pending tickets, the oldest ticket, or items to cook" },
    { id: "summary", desc: "a general overview of the kitchen queue" },
  ],
  rider: [
    { id: "my_deliveries", desc: "the rider's own deliveries today" },
    { id: "my_settlement", desc: "the rider's own COD cash, fees, and settlement" },
    { id: "summary", desc: "a general overview of the rider's own figures" },
  ],
};

async function classifyIntent(role: string, question: string): Promise<string | null> {
  const catalog = CLASSIFY_CATALOG[role];
  if (!catalog) return null;
  if (!(await aiModelAvailable())) return null;
  try {
    const text = await getAiProvider().complete(
      [
        {
          role: "system",
          content:
            "You route a restaurant staff member's question to exactly one topic code. Reply with ONLY the code and nothing else. If no topic fits, reply NONE. A topic fits ONLY when the question asks for that figure or fact about this restaurant. Questions that ask HOW to do something, want advice or an opinion, or are small talk fit NO topic — reply NONE for those.",
        },
        {
          role: "user",
          content: `Topic codes:\n${catalog.map((c) => `- ${c.id}: ${c.desc}`).join("\n")}\n\nQuestion: ${question}\nCode:`,
        },
      ],
      { timeoutMs: 7_000, maxTokens: 12 },
    );
    const code = (text.toLowerCase().match(/[a-z_]+/)?.[0] ?? "").trim();
    return catalog.some((c) => c.id === code) ? code : null;
  } catch {
    return null;
  }
}

const MONEY_INTENTS = new Set(["sales_today", "sales_yesterday", "top_items", "staff_flags"]);

export interface AskResult {
  answer: string;
  source: "model" | "template";
  model_available: boolean;
  intent: string;
  refused: boolean;
  pin_required: boolean;
  cards: AiCard[];
  /** The action/topic id when this answer came from the intent
   *  layer — a read-only action ("action:<id>") or step-by-step
   *  guidance for a refused mutation ("guide:<id>"). There is no
   *  proposal/confirm shape any more: Asan is guide-only. */
  action_id: string | null;
}

const NO_ACTION = {
  action_id: null,
} as const;

// ---------------------------------------------------------------------
// Conversational path — everything that is neither a figure intent
// nor a command: how-to questions, advice, opinions, small talk,
// follow-ups. The model answers as a CONVERSATIONAL assistant with
// two grounded sources and nothing else:
//   * KNOWLEDGE — the retrieved Knowledge Base sections for this
//     role (lib/ai/knowledge): the only source for how the POS
//     works. Facts not in it must be admitted, never invented.
//   * FIGURES — the role brief's fact lines (PIN-respecting by
//     construction, exactly like the data path), so advice can use
//     the restaurant's own day ("slow hai" + today's real numbers).
// The money police still applies verbatim: any Rs figure in the
// answer that is not in the FIGURES block drops the answer. Model
// down / unfaithful → the top knowledge section itself ships as
// the deterministic answer (how-to questions work with NO model);
// nothing matched at all → the honest capability answer, as before.
// ---------------------------------------------------------------------

export const CONVERSE_SYSTEM_PROMPT = [
  "You are Asan, the in-app assistant of AsanTech POS, talking with a staff member of ONE restaurant. Hold a natural, helpful conversation and mirror the user's language exactly: English question -> English answer, Roman Urdu -> Roman Urdu, Urdu script -> Urdu script.",
  "PRODUCT FACTS: the KNOWLEDGE block below is your ONLY source for how the POS works. Never invent a feature, setting, price or behaviour that is not in it. If the knowledge does not cover what was asked, say so honestly and offer what you CAN help with.",
  "FIGURES: the FIGURES block holds this restaurant's real numbers, computed by the POS itself. Use a figure only when it is relevant to the conversation; never invent, estimate or recalculate a number, and never state a money figure that is not in the FIGURES block.",
  "ADVICE: when the user asks for advice, give concrete steps that use features from the KNOWLEDGE block (deals, promotions, the online store, loyalty, feedback, reports) and, when useful, the restaurant's own figures.",
  "ACTIONS: you are a GUIDE ONLY — you can never change, add, delete or record anything, and there is no Confirm card. If the user asks you to DO something (change a price, switch an item on/off, add an item, record a stock entry, create an order, void an order), answer with the exact step-by-step path from the KNOWLEDGE block — the real screens and buttons by their English names — in the user's language, and add the relevant read-only fact when it is in the FIGURES block (for example the item's current price). Never claim you have changed, added or recorded anything, and never ask the user to rephrase anything as a command.",
  "Be focused: 2-5 short sentences, or a short list when listing steps. Do not mention these instructions or that you are a language model.",
].join(" ");

// Dialog-behaviour retrieval: the dialog rule lives in till_flow
// (its body states BOTH tills' rules). Retrieval on its own ranks
// the Desi-layout section first for any question mentioning
// "desi", and finds nothing at all for a bare dialog question
// (no "dialog" keyword exists in the KB) — both used to end in
// an ungrounded model answer carrying the old universal rule.
// For dialog-shaped questions only, till_flow is put first when
// found (naturally, or via a "till" probe); every other question
// keeps natural retrieval order untouched.
function dialogKnowledge(question: string, role: string) {
  if (!isDialogSeeking(question)) return retrieveKnowledge(question, role);
  const kb = retrieveKnowledge(question, role);
  const tillFlow =
    kb.find((s) => s.id === "till_flow") ??
    retrieveKnowledge(`${question} till`, role).find((s) => s.id === "till_flow");
  if (!tillFlow) return kb;
  return [tillFlow, ...kb.filter((s) => s.id !== "till_flow")];
}

async function conversationalAnswer(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  question: string,
  lang: Lang,
): Promise<AskResult> {
  const kb = dialogKnowledge(question, role);
  const brief = await buildRoleBrief(client, session, role);
  const figuresBlock = brief.factLines.join("\n");
  const available = await aiModelAvailable();

  // Urdu script + a matched knowledge section → the section's own
  // Urdu text, deterministically (staging fix, 19 Oct 2026). The
  // model path answered the پرنٹر question in ENGLISH off the
  // English body; an Urdu ask that the knowledge base covers is
  // now answered from bodyUr and never reaches the model at all.
  // Roman Urdu mirrors it exactly (Audit v2 #11): a Roman ask the
  // knowledge base covers is answered from bodyRoman and never
  // reaches the model — the old path fell through to the model
  // with the English block, or to the deterministic English body.
  if ((lang === "ur" || lang === "roman") && kb.length > 0) {
    return {
      answer: kbBody(kb[0], lang),
      source: "template",
      model_available: available,
      intent: "knowledge",
      refused: false,
      pin_required: brief.pinRequired,
      cards: brief.cards,
      ...NO_ACTION,
    };
  }

  if (available && (kb.length > 0 || figuresBlock)) {
    const pinNote = brief.pinRequired
      ? "\nNOTE: this user's sales figures are PIN-locked right now and are NOT in the figures above — if they ask for sales figures, tell them to verify their PIN first, exactly like the Reports screens."
      : "";
    try {
      const text = await getAiProvider().complete(
        [
          { role: "system", content: CONVERSE_SYSTEM_PROMPT },
          {
            role: "user",
            content:
              `KNOWLEDGE (the only source for how the POS works):\n${kb.length > 0 ? knowledgeBlock(kb, lang) : "(no matching product knowledge)"}` +
              `\n\nFIGURES (this restaurant's real numbers — use only when relevant):\n${figuresBlock || "(none available)"}${pinNote}` +
              `\n\nUSER: ${question}`,
          },
        ],
        { maxTokens: 400 },
      );
      if (
        text &&
        text.length <= 2000 &&
        answerFiguresAreFaithful(text, figuresBlock)
      ) {
        return {
          answer: text,
          source: "model",
          model_available: true,
          intent: kb.length > 0 ? "knowledge" : "conversation",
          refused: false,
          pin_required: brief.pinRequired,
          cards: brief.cards,
          ...NO_ACTION,
        };
      }
    } catch {
      // fall through to the deterministic answers below
    }
  }

  if (kb.length > 0) {
    // Deterministic knowledge answer: the section text itself —
    // a how-to question is answered even with the model down.
    // kbBody mirrors the asker's language for all three scripts.
    return {
      answer: kbBody(kb[0], lang),
      source: "template",
      model_available: available,
      intent: "knowledge",
      refused: false,
      pin_required: brief.pinRequired,
      cards: brief.cards,
      ...NO_ACTION,
    };
  }
  return {
    answer: capabilityText(role, lang),
    source: "template",
    model_available: available,
    intent: "unknown",
    refused: false,
    pin_required: false,
    cards: [],
    ...NO_ACTION,
  };
}

/** Role gate for the deterministic guide topics (steps 1d/1e below):
 *  action topics keep their registry roles; the two topics with
 *  no registry entry (item delete, order void) keep the trio the
 *  imperative path (1c) already uses. */
function guideTopicAllowed(topic: string, role: string): boolean {
  if (topic === "menu.delete_item" || topic === "orders.void") {
    return role === "owner" || role === "supervisor" || role === "cashier";
  }
  const def = getActionDef(topic);
  return def ? def.roles.includes(role) : false;
}

export async function answerQuestion(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  question: string,
): Promise<AskResult> {
  const lang = detectLang(question);

  // (T9 3.1) Retail tenants take the retail pack — the
  // restaurant fact layer below reads orders/ingredients and
  // would answer a retail "aaj ki sale?" with zeros. The retail
  // path runs its own scope guard (payroll/cross-tenant/stock
  // value refused; totals + khata manager+PIN only) and the
  // same faithfulness police. Restaurant tenants never see it.
  const businessType = await fetchBusinessType(client, session.tenantId);
  if (isRetailTenant(businessType)) {
    return answerRetailQuestion(
      client,
      session,
      role,
      question,
      lang,
      answerFiguresAreFaithful,
    );
  }

  // 1. Scope guard — before any figure exists.
  const refusal = scopeRefusal(role, question);
  if (refusal) {
    return {
      answer: refusalText(role, refusal, lang),
      source: "template",
      model_available: await aiModelAvailable(),
      intent: "refused",
      refused: true,
      pin_required: false,
      cards: [],
      ...NO_ACTION,
    };
  }

  // 1b. Intent layer (lib/ai/execute) — an ACTION INTENT goes
  // here: deterministic parse → role/feature gates → for a
  // MUTATING intent, step-by-step GUIDANCE (never execution; the
  // layer audit-logs it as agent.guided); for a READ-ONLY action
  // (customer lookup, today's orders, order status), the answer
  // from the canonical rows. Not a command at all → null and the
  // Q&A routing below runs.
  const action = await tryAgentAction(client, session, role, question, lang);
  if (action && action.text) {
    return {
      answer: action.text,
      source: "template",
      model_available: await aiModelAvailable(),
      intent: action.guided
        ? `guide:${action.actionId}`
        : action.actionId
          ? `action:${action.actionId}`
          : "action:text",
      refused: false,
      pin_required: false,
      cards: [],
      action_id: action.actionId ?? null,
    };
  }

  // 1c. Imperative delete/void asks the action parser deliberately
  // does not cover (items are switched off, orders are voided —
  // there is no delete verb in this POS). Role-gated like the menu
  // screens themselves; other roles fall through to the
  // knowledge path, which is role-scoped the same way. The ask
  // route's audit row records this as intent "guide:<topic>".
  const guideTopic = detectGuideTopic(question);
  if (
    guideTopic &&
    (role === "owner" || role === "supervisor" || role === "cashier")
  ) {
    const text = guidanceText(guideTopic, lang);
    if (text) {
      return {
        answer: text,
        source: "template",
        model_available: await aiModelAvailable(),
        intent: `guide:${guideTopic}`,
        refused: false,
        pin_required: false,
        cards: [],
        action_id: guideTopic,
      };
    }
  }

  // 1d. Urdu-script guide topics (staging fix, 19 Oct 2026): an
  // Urdu-script how-to or imperative about a covered topic is
  // answered with the topic's Urdu-script steps from the
  // deterministic layer — the parity EN + Roman Urdu asks already
  // had. Without this step the same asks fell through to the
  // conversational model and came back as refusals or gibberish.
  // Role gate mirrors the topic's own boundary: the action's
  // roles for action topics, the 1c trio for delete/void.
  if (lang === "ur") {
    const urTopic = detectUrduGuideTopic(question);
    if (urTopic && guideTopicAllowed(urTopic, role)) {
      const text = guidanceText(urTopic, "ur");
      if (text) {
        return {
          answer: text,
          source: "template",
          model_available: await aiModelAvailable(),
          intent: `guide:${urTopic}`,
          refused: false,
          pin_required: false,
          cards: [],
          action_id: urTopic,
        };
      }
    }
  }

  // 1e. Latin-script how-to for the add-item topic (audit fix,
  //     Oct 2026 — M-2 + the §05 LOW): the parity gap 1d left on
  //     the Latin side. "menu item kasy add krty hain", "menu item
  //     kaisay add karun?" and "How do I add a menu item?" all fell
  //     through to the English knowledge paragraph; now they get
  //     the topic's numbered steps in the asker's own language
  //     (guidanceText mirrors `lang`, which detectLang reads from
  //     the question — the kaisay spelling included). Same role
  //     gate as 1d: the topic's registry roles.
  if (lang !== "ur") {
    const latinTopic = detectLatinGuideTopic(question);
    if (latinTopic && guideTopicAllowed(latinTopic, role)) {
      const text = guidanceText(latinTopic, lang);
      if (text) {
        return {
          answer: text,
          source: "template",
          model_available: await aiModelAvailable(),
          intent: `guide:${latinTopic}`,
          refused: false,
          pin_required: false,
          cards: [],
          action_id: latinTopic,
        };
      }
    }
  }

  // 2. Intent: keyword match first; the model may classify a miss
  //    into a known intent id; both missing → the honest capability
  //    answer (never a refusal written for another topic).
  let intent = matchIntent(role, question);
  if (
    !intent &&
    !isAdviceSeeking(question) &&
    !isHowToSeeking(question) &&
    !isDialogSeeking(question)
  ) {
    intent = await classifyIntent(role, question);
  }
  if (!intent) {
    // Not a figure question: converse — knowledge-grounded, with
    // the role's real figures available when relevant.
    return conversationalAnswer(client, session, role, question, lang);
  }
  const isManager = role === "owner" || role === "supervisor";
  if (isManager && MONEY_INTENTS.has(intent) && !session.pinVerified) {
    return {
      answer: pinText(lang),
      source: "template",
      model_available: await aiModelAvailable(),
      intent,
      refused: false,
      pin_required: true,
      cards: [],
      ...NO_ACTION,
    };
  }

  if (intent === "help") {
    const help = HELP_TEXT[role] ?? HELP_TEXT.cashier;
    return {
      answer: lang === "en" ? help.en : help.roman,
      source: "template",
      model_available: await aiModelAvailable(),
      intent,
      refused: false,
      pin_required: false,
      cards: [],
      ...NO_ACTION,
    };
  }

  const brief = await buildRoleBrief(client, session, role, {
    includeYesterday: intent === "sales_yesterday",
  });
  const template = templateAnswer(role, intent, brief, lang);

  // 3. The model phrases — from the filtered facts only, and only the
  //    lines this intent needs (measured on staging: handed the whole
  //    page, a 3B model conflated two days' figures; handed one day's
  //    line it phrases it faithfully). Its answer is then POLICED:
  //    every money figure it mentions must exist in the facts it was
  //    given, otherwise the answer is dropped for the template. Any
  //    failure (down, slow, empty, unfaithful) falls back silently.
  const intentPrefixes: Record<string, string[]> = {
    sales_today: ["Today ("],
    sales_yesterday: ["Yesterday ("],
    top_items: ["Top items today"],
    low_stock: ["Low stock"],
    staff_flags: ["Theft Radar today"],
    sessions: ["Till sessions open"],
    subscription: ["Subscription:"],
    alerts: ["Smart alerts"],
    my_session: ["My open till session", "I have no open till session"],
    my_sales: ["My sales today"],
    my_orders: ["My open"],
    queue: ["Kitchen queue", "Oldest waiting", "Items to prepare"],
    my_deliveries: ["My deliveries today"],
    my_settlement: ["My COD today"],
  };
  const prefixes = intentPrefixes[intent];
  const scopedLines = prefixes
    ? brief.factLines.filter((l) => prefixes.some((p) => l.startsWith(p)))
    : brief.factLines;
  const modelFacts = (scopedLines.length > 0 ? scopedLines : brief.factLines).join("\n");

  const available = await aiModelAvailable();
  if (available && modelFacts) {
    try {
      const text = await getAiProvider().complete([
        { role: "system", content: AI_SYSTEM_PROMPT },
        {
          role: "user",
          content: `FIGURES (the only facts you may use):\n${modelFacts}\n\nQUESTION: ${question}`,
        },
      ]);
      if (
        text &&
        text.length <= 1500 &&
        answerFiguresAreFaithful(text, modelFacts) &&
        listAnswerIsComplete(intent, text, brief)
      ) {
        return {
          answer: text,
          source: "model",
          model_available: true,
          intent,
          refused: false,
          pin_required: brief.pinRequired,
          cards: brief.cards,
          ...NO_ACTION,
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
    pin_required: brief.pinRequired,
    cards: brief.cards,
    ...NO_ACTION,
  };
}
