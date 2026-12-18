// Role landing (Staff PWA): after sign-in + PIN, every staff role
// lands DIRECTLY on the screen it works on all day — the cashier on
// the till, the waiter on tables, the kitchen on the KDS, the rider
// on their deliveries. Only owner/supervisor land on the Home
// dashboard (theirs is a supervision screen, not a work screen).
//
// The single enforcement point is the root page (app/page.tsx): it
// resolves the caller's DB role + the tenant's feature set server-side
// and redirects staff roles before rendering Home. That covers every
// entry path at once — the login → PIN flow, the installed PWA's
// start_url "/", and any bookmark — because they all resolve "/"
// through the same page. A staff role tapping "Home" in the nav is
// likewise returned to its work screen, which matches the fail-closed
// staff Home the dashboard already renders for them.
//
// Feature fallback: if the role's module is switched OFF for the
// tenant (platform feature control), the landing falls back to "/"
// (Home) instead of redirecting into a screen whose APIs would 403.
//
// Business type (035): the map above is the RESTAURANT suite. A
// RETAIL tenant has exactly one staff work screen — the retail
// counter — so a retail cashier lands on /retail/counter (same
// feature fallback: retail_counter OFF → "/"), and every other
// retail role lands on "/" rather than a restaurant screen (waiter/
// kitchen/rider are restaurant roles; a retail tenant's Home and
// sidebar are already retail-only). Restaurant behaviour is
// unchanged when businessType is "restaurant", absent, or unknown.
//
// Phase 4 (168): the retail family grows work screens per role —
// salesman sells (counter), stock keeper keeps (stock), purchaser
// buys (purchases), accountant reads the money (reports) — in
// retail AND in bakery / department_store, which share the retail
// engine. The karigar keeps his production board. Every landing
// falls back to "/" when its module is switched OFF.

export type FeatureFlags = Record<string, boolean | undefined> | null | undefined;

export function roleLandingPath(
  role: string | null | undefined,
  features: FeatureFlags,
  businessType?: string | null,
): string {
  const r = (role ?? "").toLowerCase();
  const on = (key: string) => !features || features[key] !== false;
  if (
    businessType === "retail" ||
    businessType === "bakery" ||
    businessType === "department_store"
  ) {
    // Retail family (035 retail + 144 bakery/department_store):
    // the same retail engine, so the work screens are shared.
    // Phase 4 (168): salesman → counter, stock_keeper → stock,
    // purchaser → purchases, accountant → reports. The karigar
    // keeps his production board (bakery only). Owner/supervisor
    // land on the retail dashboard for bakery / department_store
    // (the D1 rule) and on Home for plain retail (untouched).
    // Counter 1/2 (role "counter", owner Dec 15) login seedha
    // till — same work screen as cashier/salesman.
    if (r === "cashier" || r === "counter" || r === "salesman")
      return on("retail_counter") ? "/retail/counter" : "/";
    if (r === "stock_keeper")
      return on("retail_catalog") ? "/retail/stock" : "/";
    if (r === "purchaser")
      return on("retail_catalog") ? "/retail/purchases" : "/";
    if (r === "accountant")
      return on("retail_catalog") ? "/retail/reports" : "/";
    if (r === "karigar" && businessType === "bakery")
      // 169 — departments-as-sections: the karigar lands on his own
      // department (My Section: his stock, his demands, his
      // in-progress orders), not the shared production board.
      return on("bakery_karkhana") ? "/bakery/my-section" : "/";
    if (
      (r === "owner" || r === "supervisor") &&
      (businessType === "bakery" || businessType === "department_store")
    )
      return on("retail_counter") ? "/retail/dashboard" : "/";
    return "/";
  }
  switch (r) {
    case "cashier":
      // The till is always-on core (no feature key) — no fallback.
      return "/till";
    case "accountant":
      // The accountant's work screen is the Accounting Dashboard
      // (owner-dashboard route) — role+PIN gated, not feature-gated
      // (no feature key exists for it), so no fallback, like the till.
      return "/owner-dashboard";
    case "waiter":
      return on("waiter") ? "/waiter" : "/";
    case "kitchen":
      return on("kds") ? "/kds" : "/";
    case "rider":
      return on("rider") ? "/rider" : "/";
    case "purchaser":
      // The purchaser's work screen is the Demands book — the
      // purchase list is his queue (071). Feature-gated like the
      // other desi surfaces: the section-inventory module off →
      // Home fallback instead of a screen whose APIs would 403.
      return on("desi_section_inventory") ? "/demands" : "/";
    case "section_staff":
      // The Section Staff member's work screen is My Section —
      // his section's stock, usage and demands (076). Same
      // feature gate + Home fallback as the purchaser.
      return on("desi_section_inventory") ? "/my-section" : "/";
    default:
      // owner, supervisor, and anything unknown: the Home dashboard.
      return "/";
  }
}
