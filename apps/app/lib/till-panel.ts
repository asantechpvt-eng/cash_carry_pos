// Till order-panel layout (schema 024) — the Customize model.
//
// The panel body is ONE ordered list of blocks. Two of them are CORE
// anchors that always render and can be reordered around but never
// hidden or removed:
//
//   items   — the cart items list
//   totals  — the totals card (subtotal / charges / tax / TOTAL)
//
// The Hold/KOT/Void row and the Pay button sit after the list, fixed —
// the money path is never customizable. The five OPTIONAL blocks:
//
//   customer  — the customer attach/search block
//   dine      — dine-in details (table picker + guests), for dine-in
//   delivery  — delivery details (address + fee), shown for delivery
//   counter   — counter-type details, content switches by type:
//               takeaway (pickup note + handled-by), service (service
//               type + waiter + guests), drive-thru (vehicle fields)
//   discount  — the discount entry row (rides just above totals by
//               default; can be moved like any optional block)
//
// Stored as tenant_settings.till_panel_layout jsonb:
//   { "sections": [{ "id": <block id>, "visible": bool }, ...ordered],
//     "panelWidthPx": 360..480 | null }
// panelWidthPx null = the standard width (400px, 410px on 2xl).

export const PANEL_SECTION_IDS = [
  "customer",
  "dine",
  "delivery",
  "counter",
  "items",
  "discount",
  "totals",
] as const;

export type PanelSectionId = (typeof PANEL_SECTION_IDS)[number];

/** Blocks the tenant may hide. Core anchors (items, totals) are not
 *  in this list — their visibility is forced on everywhere. */
export const PANEL_OPTIONAL_IDS = [
  "customer",
  "dine",
  "delivery",
  "counter",
  "discount",
] as const;

export type PanelOptionalId = (typeof PANEL_OPTIONAL_IDS)[number];

export interface PanelSectionPref {
  id: PanelSectionId;
  visible: boolean;
}

export interface TillPanelLayout {
  sections: PanelSectionPref[];
  panelWidthPx: number | null;
}

export const PANEL_SECTION_LABELS: Record<PanelSectionId, string> = {
  customer: "Customer",
  dine: "Dine-in details (table + guests)",
  delivery: "Delivery details",
  counter: "Counter details (takeaway / service / drive-thru)",
  items: "Cart items",
  discount: "Discount",
  totals: "Totals",
};

export const PANEL_WIDTH_MIN = 360;
export const PANEL_WIDTH_MAX = 480;

export function isCoreSection(id: PanelSectionId): boolean {
  return id === "items" || id === "totals";
}

export function defaultPanelLayout(): TillPanelLayout {
  return {
    sections: PANEL_SECTION_IDS.map((id) => ({ id, visible: true })),
    panelWidthPx: null,
  };
}

function isSectionId(v: unknown): v is PanelSectionId {
  return typeof v === "string" && (PANEL_SECTION_IDS as readonly string[]).includes(v);
}

/** Normalize a stored/parsed layout value. Anything malformed falls
 *  back toward the standard layout — a bad row must never break the
 *  till, only lose the customization. Core anchors are forced visible. */
export function normalizePanelLayout(raw: unknown): TillPanelLayout {
  const out = defaultPanelLayout();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (Array.isArray(r.sections)) {
    const seen = new Set<PanelSectionId>();
    const sections: PanelSectionPref[] = [];
    for (const entry of r.sections) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      if (!isSectionId(e.id) || seen.has(e.id)) continue;
      seen.add(e.id);
      sections.push({
        id: e.id,
        visible: isCoreSection(e.id) ? true : e.visible !== false,
      });
    }
    // Blocks a stored layout predates are appended, visible.
    for (const id of PANEL_SECTION_IDS) {
      if (!seen.has(id)) sections.push({ id, visible: true });
    }
    out.sections = sections;
  }
  if (
    typeof r.panelWidthPx === "number" &&
    Number.isFinite(r.panelWidthPx) &&
    r.panelWidthPx >= PANEL_WIDTH_MIN &&
    r.panelWidthPx <= PANEL_WIDTH_MAX
  ) {
    out.panelWidthPx = Math.round(r.panelWidthPx);
  }
  return out;
}

/** Strict validation for a layout being SAVED. Returns the normalized
 *  layout, or an error message. */
export function validatePanelLayoutInput(
  raw: unknown,
): { layout: TillPanelLayout } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "tillPanelLayout must be an object" };
  }
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.sections)) {
    return { error: "tillPanelLayout.sections must be an array" };
  }
  const seen = new Set<string>();
  for (const entry of r.sections) {
    if (!entry || typeof entry !== "object") {
      return { error: "tillPanelLayout.sections entries must be objects" };
    }
    const e = entry as Record<string, unknown>;
    if (!isSectionId(e.id)) {
      return { error: `tillPanelLayout section id must be one of: ${PANEL_SECTION_IDS.join(", ")}` };
    }
    if (seen.has(e.id)) return { error: `tillPanelLayout section "${e.id}" appears twice` };
    seen.add(e.id);
    if (typeof e.visible !== "boolean") {
      return { error: `tillPanelLayout section "${e.id}" visible must be a boolean` };
    }
  }
  if (seen.size !== PANEL_SECTION_IDS.length) {
    return { error: `tillPanelLayout must list every block: ${PANEL_SECTION_IDS.join(", ")}` };
  }
  if (
    r.panelWidthPx !== undefined &&
    r.panelWidthPx !== null &&
    (typeof r.panelWidthPx !== "number" ||
      !Number.isInteger(r.panelWidthPx) ||
      r.panelWidthPx < PANEL_WIDTH_MIN ||
      r.panelWidthPx > PANEL_WIDTH_MAX)
  ) {
    return { error: `tillPanelLayout.panelWidthPx must be null or an integer ${PANEL_WIDTH_MIN}–${PANEL_WIDTH_MAX}` };
  }
  return { layout: normalizePanelLayout(r) };
}
