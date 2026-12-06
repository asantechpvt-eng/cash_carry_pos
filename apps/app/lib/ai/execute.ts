// Asan — GUIDE-ONLY intent layer (owner order, 19 Oct 2026; this
// file was the Action Agent's executor until that order reversed
// it).
//
// WHAT THIS LAYER DOES NOW
//   - Recognises ACTION INTENTS in English / Roman Urdu / Urdu
//     script (deterministic parser first, then the model
//     classifier under the same strict-JSON + validateParams gate
//     as before).
//   - For a MUTATING intent it NEVER executes anything. It answers
//     with step-by-step guidance (lib/ai/guidance.ts) naming the
//     exact POS screens, enriched with the read-only fact read from
//     the canonical row (the item's current price, the campaign's
//     current state). Every guided intent is audit-logged as
//     "agent.guided"; role/feature refusals stay "agent.refused".
//   - READ-ONLY actions (customer lookup, today's orders, one
//     order's status) still run — reading was always allowed; only
//     mutations are banned.
//   - The proposal/Confirm/PIN machinery is GONE: no proposal
//     tokens are issued, executeProposal no longer exists, and
//     /api/ai/act refuses every execution attempt (410 GUIDE_ONLY,
//     audit-logged). Nothing in this layer writes to the database
//     except the audit rows themselves.

import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/auth";
import { audit } from "@/lib/api";
import { featureEnabledWithClient } from "@/lib/features";
import type { FeatureKey } from "@/lib/feature-keys";
import { formatPaisa } from "@/lib/money";
import { getStorefrontSettings } from "@/lib/storefront";
import { CUSTOMER_COLUMNS, phoneCandidates } from "@/lib/customers";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import {
  actionAllowedForRole,
  getActionDef,
  validateParams,
  type OrderLineRef,
} from "@/lib/ai/actions";
import {
  isLookupQuery,
  looksLikeCommand,
  parseBareHint,
  parseCommand,
  type ParsedCommand,
} from "@/lib/ai/parse";
import { aiModelAvailable, getAiProvider } from "@/lib/ai/provider";
import { guidanceText, type GuideLang } from "@/lib/ai/guidance";
import type { Lang } from "@/lib/ai/facts";

/** The one outcome shape left: text. `guided` marks an answer that
 *  was step-by-step guidance for a refused mutation intent (the
 *  ask route records it as intent "guide:<actionId>"). */
export interface ActionOutcome {
  kind: "text";
  text: string;
  actionId?: string;
  guided?: boolean;
}

const pick = (lang: Lang, en: string, roman: string): string =>
  lang === "en" ? en : roman;

const pick3 = (
  lang: Lang,
  en: string,
  roman: string,
  ur: string,
): string => (lang === "en" ? en : lang === "ur" ? ur : roman);

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

// ---------------------------------------------------------------------
// Name resolution — the guide never guesses either: a typed name
// resolves to exactly one row (its facts enrich the guidance), a
// shortlist (named in the guidance), or none (said plainly).
// ---------------------------------------------------------------------

function normName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function scoreName(ref: string, name: string): number {
  const r = normName(ref);
  const n = normName(name);
  if (!r || !n) return 0;
  if (r === n) return 100;
  if (n.startsWith(r) || r.startsWith(n)) return 80;
  if (n.includes(r) || r.includes(n)) return 60;
  const rt = r.split(" ");
  const nt = new Set(n.split(" "));
  const shared = rt.filter((x) => nt.has(x)).length;
  if (shared === rt.length && shared > 0) return 50;
  if (shared > 0) return 30;
  return 0;
}

type Resolution<T> =
  | { kind: "match"; row: T }
  | { kind: "candidates"; rows: T[] }
  | { kind: "none" };

function resolveFrom<T extends { name: string }>(
  rows: T[],
  ref: string,
): Resolution<T> {
  const scored = rows
    .map((row) => ({ row, score: scoreName(ref, row.name) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scored.length === 0) return { kind: "none" };
  const top = scored[0];
  const tied = scored.filter((s) => s.score === top.score);
  if (top.score >= 50 && tied.length === 1) return { kind: "match", row: top.row };
  return {
    kind: "candidates",
    rows: scored.slice(0, 5).map((s) => s.row),
  };
}

// ---------------------------------------------------------------------
// Shared texts + audit
// ---------------------------------------------------------------------

function roleRefusalText(
  lang: Lang,
  role: string,
  defLabel: string,
  roles: readonly string[],
): string {
  const who = roles.join(" / ");
  return pick(
    lang,
    `That task (${defLabel}) isn't available to your role (${role}) — it needs ${who}. Nothing was changed.`,
    `Ye kaam (${defLabel}) aap ke role (${role}) se nahi ho sakta — is ke liye ${who} chahiye. Kuch change nahi hua.`,
  );
}

async function auditRefused(
  client: PoolClient,
  session: SessionClaims,
  action: string,
  reason: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await audit(client, session, "agent.refused", "ai_agent", null, {
    action,
    reason,
    ...details,
  });
}

/** The honest trail for the guide-only world: a mutation was
 *  asked for, guidance was given, nothing was executed. */
async function auditGuided(
  client: PoolClient,
  session: SessionClaims,
  action: string,
): Promise<void> {
  await audit(client, session, "agent.guided", "ai_agent", null, {
    action,
    outcome: "guidance_given",
  });
}

// ---------------------------------------------------------------------
// Model fallback parse — the same discipline as the Q&A
// classifier: the model may only return ONE catalogue action id +
// params as strict JSON; validateParams (the deterministic gate)
// judges it. A mutating id routes to GUIDANCE, never execution.
// Any failure → null, and the Q&A router carries on.
// ---------------------------------------------------------------------

const MODEL_ACTION_CATALOG: Record<string, string> = {
  "menu.set_price": '{"itemRef": string, "newPrice": number (rupees)} — change a menu item\'s price',
  "menu.set_availability": '{"itemRef": string, "available": boolean} — switch a menu item on/off',
  "menu.add_item": '{"name": string, "price": number (rupees), "categoryRef": string|null, "prepMinutes": number|null} — add a new menu item',
  "inventory.stock_in": '{"ingredientRef": string, "qty": number, "unit": string|null, "unitCost": number|null (rupees)} — record stock arriving',
  "orders.create_simple": '{"type": "dine_in"|"takeaway"|"delivery"|null, "lines": [{"ref": string, "qty": number, "variantRef": string|null}], "customerRef": string|null, "deliveryAddress": string|null, "deliveryFee": number|null} — create a simple order',
  "orders.list_today": "{} — list today's orders",
  "orders.status": '{"orderNumber": number} — status of one order',
  "customers.lookup": '{"query": string} — find a customer by name or phone',
  "settings.storefront_toggle": '{"enabled": boolean} — switch online ordering on/off',
  "promotions.set_active": '{"campaignRef": string, "active": boolean} — switch a promotion campaign on/off by name',
};

async function classifyActionViaModel(
  role: string,
  question: string,
): Promise<ParsedCommand | null> {
  const ids = Object.keys(MODEL_ACTION_CATALOG).filter((id) => {
    const def = getActionDef(id);
    return def !== null && def.enabled && actionAllowedForRole(def, role);
  });
  if (ids.length === 0) return null;
  if (!(await aiModelAvailable())) return null;
  try {
    const text = await getAiProvider().complete(
      [
        {
          role: "system",
          content:
            "You convert a restaurant staff member's command into exactly one JSON object: {\"action\": \"<id>\", \"params\": {...}}. If the text is a question, a greeting, or not one of these commands, reply NONE. Reply with ONLY the JSON or NONE — no explanation.",
        },
        {
          role: "user",
          content: `Actions:\n${ids.map((id) => `- ${id}: ${MODEL_ACTION_CATALOG[id]}`).join("\n")}\n\nCommand: ${question}\nJSON:`,
        },
      ],
      { timeoutMs: 7_000, maxTokens: 240 },
    );
    const jsonText = text.replace(/```(?:json)?/gi, "").trim();
    const start = jsonText.indexOf("{");
    const end = jsonText.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const parsed = JSON.parse(jsonText.slice(start, end + 1)) as {
      action?: unknown;
      params?: unknown;
    };
    if (typeof parsed.action !== "string") return null;
    if (!ids.includes(parsed.action)) return null;
    const v = validateParams(parsed.action, parsed.params);
    if (!v.ok) return null;
    return { actionId: parsed.action, params: v.params };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------
// Read-only actions — run immediately, answer from canonical rows.
// ---------------------------------------------------------------------

async function runCustomerLookup(
  client: PoolClient,
  query: string,
  lang: Lang,
): Promise<string> {
  const values: unknown[] = [];
  let where = "c.merged_into_id IS NULL AND c.is_active = true";
  const clauses: string[] = [];
  values.push(`%${query}%`);
  clauses.push(`c.name ILIKE $${values.length}`);
  for (const cand of phoneCandidates(query)) {
    values.push(`%${cand}%`);
    clauses.push(`c.phone_normalized LIKE $${values.length}`);
  }
  where += ` AND (${clauses.join(" OR ")})`;
  values.push(5);
  const res = await client.query(
    `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE ${where}
      ORDER BY c.name LIMIT $${values.length}`,
    values,
  );
  if (res.rows.length === 0) {
    return pick(
      lang,
      `No customer found for "${query}". Check the spelling, or add them on the Customers screen first.`,
      `"${query}" se koi customer nahi mila. Spelling check karein, ya pehle Customers screen par add karein.`,
    );
  }
  const lines = res.rows.map(
    (c) =>
      `${c.name} — ${c.phone} · ${int(c.total_orders)} orders · total spent ${formatPaisa(int(c.total_spent_paisa))} · khata balance ${formatPaisa(int(c.khata_balance_paisa))}`,
  );
  return lines.join("\n");
}

async function runOrdersListToday(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  lang: Lang,
): Promise<string> {
  const isManager = role === "owner" || role === "supervisor";
  const scopeSql = isManager ? "" : "AND created_by = $1";
  const args = isManager ? [] : [session.userId];
  const agg = await client.query<{ n: number; total: number }>(
    `SELECT count(*)::int AS n, COALESCE(sum(grand_total_paisa),0)::int AS total
       FROM orders WHERE trading_day = (${TRADING_DAY_SQL}) ${scopeSql}`,
    args,
  );
  const rows = await client.query<{
    order_number: number;
    type: string;
    status: string;
    grand_total_paisa: number;
  }>(
    `SELECT order_number, type, status, grand_total_paisa FROM orders
      WHERE trading_day = (${TRADING_DAY_SQL}) ${scopeSql}
      ORDER BY created_at DESC LIMIT 10`,
    args,
  );
  const n = int(agg.rows[0]?.n);
  if (n === 0) {
    return pick(
      lang,
      isManager ? "No orders yet today." : "You have no orders yet today.",
      isManager ? "Aaj abhi tak koi order nahi hai." : "Aaj abhi tak aap ka koi order nahi hai.",
    );
  }
  const list = rows.rows
    .map(
      (o) =>
        `#${o.order_number} · ${o.type} · ${o.status} · ${formatPaisa(int(o.grand_total_paisa))}`,
    )
    .join("\n");
  return (
    pick(
      lang,
      `Today: ${n} order(s), ${formatPaisa(int(agg.rows[0]?.total))} in total. Latest:`,
      `Aaj: kul ${n} order(s), total ${formatPaisa(int(agg.rows[0]?.total))}. Aakhri orders:`,
    ) +
    "\n" +
    list
  );
}

async function runOrderStatus(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  orderNumber: number,
  lang: Lang,
): Promise<string> {
  const isManager = role === "owner" || role === "supervisor";
  const res = await client.query<{
    order_number: number;
    type: string;
    status: string;
    grand_total_paisa: number;
    paid_at: Date | string | null;
    table_name: string | null;
  }>(
    `SELECT o.order_number, o.type, o.status, o.grand_total_paisa, o.paid_at,
            dt.name AS table_name
       FROM orders o LEFT JOIN dining_tables dt ON dt.id = o.table_id
      WHERE o.order_number = $1 ${isManager ? "" : "AND o.created_by = $2"}
      ORDER BY o.created_at DESC LIMIT 1`,
    isManager ? [orderNumber] : [orderNumber, session.userId],
  );
  const o = res.rows[0];
  if (!o) {
    return pick(
      lang,
      `Order #${orderNumber} was not found.`,
      `Order #${orderNumber} nahi mila.`,
    );
  }
  return pick(
    lang,
    `Order #${o.order_number}: ${o.type}${o.table_name ? ` · ${o.table_name}` : ""} · status ${o.status} · total ${formatPaisa(int(o.grand_total_paisa))}${o.paid_at ? " · paid" : ""}.`,
    `Order #${o.order_number}: ${o.type}${o.table_name ? ` · ${o.table_name}` : ""} · status ${o.status} · total ${formatPaisa(int(o.grand_total_paisa))}${o.paid_at ? " · paid hai" : ""}.`,
  );
}

// ---------------------------------------------------------------------
// Guidance builders — a mutating intent becomes step-by-step
// guidance (lib/ai/guidance.ts), enriched with the read-only fact
// from the canonical row when the name resolves. Ambiguity is
// answered by NAMING the matches inside the guidance (there is no
// Confirm card to re-send into any more).
// ---------------------------------------------------------------------

interface ItemRow {
  id: string;
  name: string;
  price_paisa: number;
  is_available: boolean;
}

async function loadItems(client: PoolClient): Promise<ItemRow[]> {
  const res = await client.query<ItemRow>(
    "SELECT id, name, price_paisa, is_available FROM menu_items ORDER BY name",
  );
  return res.rows;
}

interface CampaignRow {
  id: string;
  name: string;
  is_active: boolean;
}

async function loadCampaigns(client: PoolClient): Promise<CampaignRow[]> {
  const res = await client.query<CampaignRow>(
    "SELECT id, name, is_active FROM campaigns ORDER BY name",
  );
  return res.rows;
}

function guided(topicId: string, lang: Lang, fact: string | null): ActionOutcome {
  const text = guidanceText(topicId, lang as GuideLang, fact);
  return {
    kind: "text",
    text: text ?? "",
    actionId: topicId,
    guided: true,
  };
}

/** Fact line for a name resolution that did NOT land on one row. */
function unresolvedFact(
  lang: Lang,
  ref: string,
  res: Resolution<{ name: string }>,
  nounEn: string,
  nounRoman: string,
): string {
  if (res.kind === "candidates") {
    const names = res.rows.map((r) => r.name).join(", ");
    return pick3(
      lang,
      `"${ref}" matches more than one ${nounEn}: ${names}. The steps below are the same for each — pick the right one on the screen.`,
      `"${ref}" se aik se zyada ${nounRoman} miltay hain: ${names}. Steps neeche sab ke liye aik jaisay hain — screen par sahi wala chunein.`,
      `"${ref}" سے ایک سے زیادہ ملتے ہیں: ${names}۔ نیچے کے مراحل سب کے لیے ایک جیسے ہیں — اسکرین پر درست والا منتخب کریں۔`,
    );
  }
  return pick3(
    lang,
    `I couldn't find a ${nounEn} named "${ref}" — check the exact name on the screen first. The steps:`,
    `"${ref}" naam ka koi ${nounRoman} nahi mila — pehle screen par exact naam check kar lein. Steps ye hain:`,
    `"${ref}" نام کی کوئی چیز نہیں ملی — پہلے اسکرین پر درست نام دیکھ لیں۔ مراحل یہ ہیں:`,
  );
}

async function guideSetPrice(
  client: PoolClient,
  params: { itemRef: string; newPrice: number },
  lang: Lang,
): Promise<ActionOutcome> {
  const items = await loadItems(client);
  const res = resolveFrom(items, params.itemRef);
  if (res.kind === "match") {
    const item = res.row;
    const fact = pick3(
      lang,
      `${item.name} currently costs ${formatPaisa(int(item.price_paisa))} — you want ${formatPaisa(params.newPrice * 100)}.`,
      `${item.name} ki current price ${formatPaisa(int(item.price_paisa))} hai — aap ${formatPaisa(params.newPrice * 100)} karna chahte hain.`,
      `${item.name} کی موجودہ قیمت ${formatPaisa(int(item.price_paisa))} ہے — آپ ${formatPaisa(params.newPrice * 100)} کرنا چاہتے ہیں۔`,
    );
    return guided("menu.set_price", lang, fact);
  }
  return guided(
    "menu.set_price",
    lang,
    unresolvedFact(lang, params.itemRef, res, "item", "item"),
  );
}

async function guideSetAvailability(
  client: PoolClient,
  params: { itemRef: string; available: boolean },
  lang: Lang,
): Promise<ActionOutcome> {
  const items = await loadItems(client);
  const res = resolveFrom(items, params.itemRef);
  if (res.kind === "match") {
    const item = res.row;
    const fact = pick3(
      lang,
      `${item.name} is currently ${item.is_available ? "ON (selling at the till)" : "OFF (hidden from the till)"}.`,
      `${item.name} is waqt ${item.is_available ? "ON hai (till par bik raha hai)" : "OFF hai (till se chhupa hua hai)"}.`,
      `${item.name} اس وقت ${item.is_available ? "آن ہے (ٹل پر بک رہا ہے)" : "آف ہے (ٹل سے چھپا ہوا ہے)"}۔`,
    );
    return guided("menu.set_availability", lang, fact);
  }
  return guided(
    "menu.set_availability",
    lang,
    unresolvedFact(lang, params.itemRef, res, "item", "item"),
  );
}

function guideAddItem(
  params: { name: string; price: number },
  lang: Lang,
): ActionOutcome {
  const fact = pick3(
    lang,
    `For the new item "${params.name}" at ${formatPaisa(params.price * 100)}:`,
    `Naye item "${params.name}" (${formatPaisa(params.price * 100)}) ke liye:`,
    `نئے آئٹم "${params.name}" (${formatPaisa(params.price * 100)}) کے لیے:`,
  );
  return guided("menu.add_item", lang, fact);
}

async function guideStockIn(
  client: PoolClient,
  params: { ingredientRef: string; qty: number; unit: string | null },
  lang: Lang,
): Promise<ActionOutcome> {
  const ingRes = await client.query<{ id: string; name: string; unit: string }>(
    "SELECT id, name, unit FROM ingredients WHERE is_active = true ORDER BY name",
  );
  if (ingRes.rows.length === 0) {
    return {
      kind: "text",
      text: pick(
        lang,
        "Inventory isn't set up for this restaurant yet — no ingredients exist to add stock to. Add ingredients on the Inventory screen first; ask me how if you'd like the steps.",
        "Is restaurant mein abhi inventory setup nahi hai — koi ingredient hi nahi jis mein stock add ho. Pehle Inventory screen mein ingredients add karein; tareeqa chahiye to mujh se pooch lein.",
      ),
      actionId: "inventory.stock_in",
      guided: true,
    };
  }
  const res = resolveFrom(ingRes.rows, params.ingredientRef);
  if (res.kind === "match") {
    const ing = res.row;
    // Total on hand across branches, straight from the ledger —
    // the same sum the Inventory screen's balance is built from.
    const stockRes = await client.query<{ qty: string }>(
      `SELECT COALESCE(SUM(qty_delta), 0) AS qty FROM stock_movements
        WHERE ingredient_id = $1`,
      [ing.id],
    );
    const qty = Number(stockRes.rows[0]?.qty ?? 0);
    const fact = pick3(
      lang,
      `${ing.name} currently has ${qty} ${ing.unit} in stock — you want to add ${params.qty}${params.unit ? ` ${params.unit}` : ""}.`,
      `${ing.name} ka stock is waqt ${qty} ${ing.unit} hai — aap ${params.qty}${params.unit ? ` ${params.unit}` : ""} add karna chahte hain.`,
      `${ing.name} کا اسٹاک اس وقت ${qty} ${ing.unit} ہے — آپ ${params.qty}${params.unit ? ` ${params.unit}` : ""} شامل کرنا چاہتے ہیں۔`,
    );
    return guided("inventory.stock_in", lang, fact);
  }
  return guided(
    "inventory.stock_in",
    lang,
    unresolvedFact(lang, params.ingredientRef, res, "ingredient", "ingredient"),
  );
}

function guideCreateOrder(
  params: { type: string | null; lines: OrderLineRef[] },
  lang: Lang,
): ActionOutcome {
  const lines = params.lines
    .map((l) => `${l.qty} × ${l.ref}${l.variantRef ? ` (${l.variantRef})` : ""}`)
    .join(", ");
  const typeLabel =
    params.type === "delivery"
      ? "delivery"
      : params.type === "takeaway"
        ? "takeaway"
        : "dine-in";
  const fact = pick3(
    lang,
    `For this ${typeLabel} order — ${lines}:`,
    `Is ${typeLabel} order ke liye — ${lines}:`,
    `اس ${typeLabel} آرڈر کے لیے — ${lines}:`,
  );
  return guided("orders.create_simple", lang, fact);
}

async function guideStorefrontToggle(
  client: PoolClient,
  session: SessionClaims,
  params: { enabled: boolean },
  lang: Lang,
): Promise<ActionOutcome> {
  const current = await getStorefrontSettings(client, session.tenantId);
  const fact = pick3(
    lang,
    `Online ordering is currently ${current.enabled ? "ON" : "OFF"}.`,
    `Online ordering is waqt ${current.enabled ? "ON (chalu)" : "OFF (band)"} hai.`,
    `آن لائن آرڈرنگ اس وقت ${current.enabled ? "آن" : "آف"} ہے۔`,
  );
  return guided("settings.storefront_toggle", lang, fact);
}

async function guideCampaignToggle(
  client: PoolClient,
  params: { campaignRef: string; active: boolean },
  lang: Lang,
): Promise<ActionOutcome> {
  const campaigns = await loadCampaigns(client);
  const res = resolveFrom(campaigns, params.campaignRef);
  if (res.kind === "match") {
    const c = res.row;
    const fact = pick3(
      lang,
      `Campaign "${c.name}" is currently ${c.is_active ? "ON" : "OFF"}.`,
      `Campaign "${c.name}" is waqt ${c.is_active ? "ON (chalu)" : "OFF (band)"} hai.`,
      `مہم "${c.name}" اس وقت ${c.is_active ? "آن" : "آف"} ہے۔`,
    );
    return guided("promotions.set_active", lang, fact);
  }
  return guided(
    "promotions.set_active",
    lang,
    unresolvedFact(lang, params.campaignRef, res, "campaign", "campaign"),
  );
}

// ---------------------------------------------------------------------
// Dispatcher — parse (deterministic, then bare hint, then model),
// gate (enabled → role → feature), then GUIDE (mutations) or RUN
// (read-only). Returns null when the text is not a command at all:
// the Q&A router then answers exactly as it did before.
// ---------------------------------------------------------------------

async function handleParsed(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  question: string,
  parsed: ParsedCommand,
  lang: Lang,
): Promise<ActionOutcome> {
  const def = getActionDef(parsed.actionId);
  if (!def) return { kind: "text", text: "" };
  if (!def.enabled) {
    await auditRefused(client, session, def.id, "not_available");
    return {
      kind: "text",
      text: pick(
        lang,
        def.unavailableNote?.en ?? "That is not available yet.",
        def.unavailableNote?.roman ?? "Ye abhi available nahi hai.",
      ),
    };
  }
  if (!actionAllowedForRole(def, role)) {
    await auditRefused(client, session, def.id, "role", { role });
    return {
      kind: "text",
      text: roleRefusalText(lang, role, def.label, def.roles),
    };
  }
  if (def.feature) {
    const on = await featureEnabledWithClient(
      client,
      session.tenantId,
      def.feature as FeatureKey,
    );
    if (!on) {
      await auditRefused(client, session, def.id, "feature_off", {
        feature: def.feature,
      });
      return {
        kind: "text",
        text: pick(
          lang,
          `That feature is switched off for this restaurant, so I can't help with it right now.`,
          `Ye feature is restaurant ke liye band hai — main abhi is mein madad nahi kar sakta.`,
        ),
      };
    }
  }

  const p = parsed.params as Record<string, unknown>;
  let outcome: ActionOutcome;
  if (def.mutating) {
    // GUIDE-ONLY: a mutation intent is answered with steps, never
    // executed — and the guidance is audit-logged as given.
    switch (def.id) {
      case "menu.set_price":
        outcome = await guideSetPrice(
          client,
          p as unknown as { itemRef: string; newPrice: number },
          lang,
        );
        break;
      case "menu.set_availability":
        outcome = await guideSetAvailability(
          client,
          p as unknown as { itemRef: string; available: boolean },
          lang,
        );
        break;
      case "menu.add_item":
        outcome = guideAddItem(
          p as unknown as { name: string; price: number },
          lang,
        );
        break;
      case "inventory.stock_in":
        outcome = await guideStockIn(
          client,
          p as unknown as {
            ingredientRef: string;
            qty: number;
            unit: string | null;
          },
          lang,
        );
        break;
      case "orders.create_simple":
        outcome = guideCreateOrder(
          p as unknown as { type: string | null; lines: OrderLineRef[] },
          lang,
        );
        break;
      case "settings.storefront_toggle":
        outcome = await guideStorefrontToggle(
          client,
          session,
          p as unknown as { enabled: boolean },
          lang,
        );
        break;
      case "promotions.set_active":
        outcome = await guideCampaignToggle(
          client,
          p as unknown as { campaignRef: string; active: boolean },
          lang,
        );
        break;
      default:
        outcome = { kind: "text", text: "", actionId: def.id };
    }
    if (outcome.text) {
      await auditGuided(client, session, def.id);
    }
    return outcome;
  }

  switch (def.id) {
    case "customers.lookup": {
      const text = await runCustomerLookup(
        client,
        (p as { query: string }).query,
        lang,
      );
      outcome = { kind: "text", text };
      break;
    }
    case "orders.list_today": {
      const text = await runOrdersListToday(client, session, role, lang);
      outcome = { kind: "text", text };
      break;
    }
    case "orders.status": {
      const text = await runOrderStatus(
        client,
        session,
        role,
        (p as { orderNumber: number }).orderNumber,
        lang,
      );
      outcome = { kind: "text", text };
      break;
    }
    default:
      outcome = { kind: "text", text: "" };
  }
  if (!outcome.actionId) outcome.actionId = def.id;
  return outcome;
}

/** A customers.lookup — from EITHER parser — only proceeds when its
 *  query is genuinely lookup-shaped (a name or phone fragment). A
 *  sentence that merely contains the word "customer" (the 17 Oct
 *  advice-question defect) must fall through to the Q&A/conversation
 *  router instead of being answered by the not-found template. */
function lookupShaped(parsed: ParsedCommand): boolean {
  if (parsed.actionId !== "customers.lookup") return true;
  const q = (parsed.params as { query?: unknown }).query;
  return typeof q === "string" && isLookupQuery(q);
}

export async function tryAgentAction(
  client: PoolClient,
  session: SessionClaims,
  role: string,
  question: string,
  lang: Lang,
): Promise<ActionOutcome | null> {
  const parsed = parseCommand(question);
  if (parsed && lookupShaped(parsed)) {
    return handleParsed(client, session, role, question, parsed, lang);
  }
  const hint = parseBareHint(question);
  if (hint) {
    const def = getActionDef(hint);
    if (def && !actionAllowedForRole(def, role)) {
      await auditRefused(client, session, def.id, "role", { role });
      return {
        kind: "text",
        text: roleRefusalText(lang, role, def.label, def.roles),
      };
    }
    // A bare hint ("price change karna hai") gets the full steps —
    // the specific item/price can be added on the screen itself.
    if (def?.mutating) {
      const outcome = guided(hint, lang, null);
      if (outcome.text) {
        await auditGuided(client, session, def.id);
        return outcome;
      }
    }
  }
  if (looksLikeCommand(question)) {
    const modelParsed = await classifyActionViaModel(role, question);
    if (modelParsed && lookupShaped(modelParsed)) {
      return handleParsed(client, session, role, question, modelParsed, lang);
    }
  }
  return null;
}
