// Home dashboard widgets (Display Customize) — which blocks of the
// Home operations dashboard a tenant sees. Modelled on the till panel
// pack's lib/till-panel.ts: a lenient normalizer for reads, a strict
// validator for saves, one shared shape everywhere.
//
// The blocks are exactly the blocks HomeDashboard renders today:
//
//   summary       — the "Today so far: N orders · Rs X · peak hour" line
//   kpi_sales     — "Net sales today" KPI card
//   kpi_orders    — "Orders today" KPI card
//   kpi_avg       — "Average ticket" KPI card
//   kpi_sessions  — "Open till sessions" KPI card
//   attention     — the "Needs attention" strip (low stock, KDS
//                   tickets, Smart Alerts, Theft Radar chips)
//   chart         — "Sales by hour" chart
//   top_items     — "Top items today" card
//   quick_actions — the quick-action shortcut row
//   retail_graphs — the retail Home premium graphs section
//                   (today/month counters, sales trend, payment
//                   mix, top products — retail-family only)
//
// Stored as tenant_settings.home_widgets jsonb (schema 029):
// a flat { "<id>": bool } map. NULL — and any tenant that has
// never opened Settings → Display — means the standard dashboard:
// every block ON. Role gates are untouched by this map: a block the
// tenant turns on still only renders for roles/features that may see
// it (HomeDashboard's fail-closed gates run first, as before).

export const HOME_WIDGET_IDS = [
  "summary",
  "kpi_sales",
  "kpi_orders",
  "kpi_avg",
  "kpi_sessions",
  "attention",
  "chart",
  "top_items",
  "quick_actions",
  "retail_graphs",
] as const;

export type HomeWidgetId = (typeof HOME_WIDGET_IDS)[number];

/** The resolved map Home renders from: every block, explicit on/off. */
export type HomeWidgetMap = Record<HomeWidgetId, boolean>;

export const HOME_WIDGET_LABELS: Record<HomeWidgetId, string> = {
  summary: "“Today so far” summary line",
  kpi_sales: "Net sales card",
  kpi_orders: "Orders card",
  kpi_avg: "Average ticket card",
  kpi_sessions: "Open till sessions card",
  attention: "Needs-attention alerts",
  chart: "Sales-by-hour chart",
  top_items: "Top items",
  quick_actions: "Quick actions",
  retail_graphs: "Sales graphs",
};

export const HOME_WIDGET_HINTS: Record<HomeWidgetId, string> = {
  summary: "One line above the cards: orders, net sales and the peak hour.",
  kpi_sales: "The “Net sales today” card in the KPI row.",
  kpi_orders: "The “Orders today” card in the KPI row.",
  kpi_avg: "The “Average ticket” card in the KPI row.",
  kpi_sessions: "The “Open till sessions” card in the KPI row.",
  attention:
    "Chips for low stock, kitchen tickets, Smart Alerts and Theft Radar flags.",
  chart: "Today's sales drawn hour by hour.",
  top_items: "The five best-selling items today.",
  quick_actions: "New order, Add item, Open kitchen and View reports shortcuts.",
  retail_graphs:
    "Animated sales graphs for the shop: today and this month, the sales trend, payment mix and top products.",
};

/** Settings-page grouping (display only — storage stays one flat map). */
export const HOME_WIDGET_GROUPS: { title: string; ids: HomeWidgetId[] }[] = [
  {
    title: "Summary & KPI cards",
    ids: ["summary", "kpi_sales", "kpi_orders", "kpi_avg", "kpi_sessions"],
  },
  {
    title: "Sections",
    ids: ["attention", "chart", "top_items", "quick_actions", "retail_graphs"],
  },
];

export function defaultHomeWidgets(): HomeWidgetMap {
  return {
    summary: true,
    kpi_sales: true,
    kpi_orders: true,
    kpi_avg: true,
    kpi_sessions: true,
    attention: true,
    chart: true,
    top_items: true,
    quick_actions: true,
    retail_graphs: true,
  };
}

function isWidgetId(v: unknown): v is HomeWidgetId {
  return (
    typeof v === "string" && (HOME_WIDGET_IDS as readonly string[]).includes(v)
  );
}

/** Normalize a stored value for rendering. Anything malformed falls
 *  back toward the standard dashboard — a bad row must never hide a
 *  block, only a deliberate validated save may. Unknown keys (from a
 *  newer app version) are ignored; keys a stored map predates default
 *  ON. */
export function normalizeHomeWidgets(raw: unknown): HomeWidgetMap {
  const out = defaultHomeWidgets();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const id of HOME_WIDGET_IDS) {
    if (typeof r[id] === "boolean") out[id] = r[id] as boolean;
  }
  return out;
}

/** Strict validation for a map being SAVED (Settings → Display sends
 *  the full map). Returns the map to store, or an error message. */
export function validateHomeWidgetsInput(
  raw: unknown,
): { widgets: HomeWidgetMap } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "homeWidgets must be an object" };
  }
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r)) {
    if (!isWidgetId(key)) {
      return {
        error: `homeWidgets key "${key}" is not one of: ${HOME_WIDGET_IDS.join(", ")}`,
      };
    }
    if (typeof r[key] !== "boolean") {
      return { error: `homeWidgets "${key}" must be a boolean` };
    }
  }
  for (const id of HOME_WIDGET_IDS) {
    if (!(id in r)) {
      return { error: `homeWidgets must list every block: ${HOME_WIDGET_IDS.join(", ")}` };
    }
  }
  return { widgets: normalizeHomeWidgets(r) };
}
