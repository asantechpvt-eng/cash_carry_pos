// Section colours (owner order, Oct 21, 2026 — "hr section ko
// differentiate krny k light sa color b chahye"): ONE canonical
// palette so a section reads as the same colour everywhere it
// appears — ingredient boxes, stock boxes, recipe groups, movement
// chips, demand headings. The treatment is deliberately quiet:
// a translucent TINT of the hue for header bands and chips (it
// alpha-blends with whatever panel sits behind it, so the same
// value is safe in the dark and light themes) and a mid-tone solid
// ACCENT for the small identifying marks — dots, bars, chip text —
// where a colour must read at a glance.
//
// Assignment rules (pinned by section-colors.test.ts):
//   * The eight standard sections (lib/section-inventory.ts
//     DEFAULT_SECTION_NAMES) are matched BY NAME (trimmed,
//     case-insensitive) to hand-picked hues — a renamed standard
//     section falls through to the fallback like any custom one.
//   * Custom sections get a deterministic colour from a fallback
//     hue rotation, hashed from the section id (or the name when
//     there is no id): the same section always lands on the same
//     colour, on every device, with no storage.
//   * No section / unknown → a neutral gray, so the ABSENCE of a
//     section never borrows a real section's identity. The
//     synthetic "No section" group (a name with no id) resolves
//     here too; an id-bearing ref always keeps its own colour.

export interface SectionColor {
  /** Solid mid-tone accent — dots, bars, small coloured marks. */
  accent: string;
  /** Low-alpha wash of the same hue — header bands, chips. */
  tint: string;
}

/** The colour of "no section": present enough to mark the group,
 *  quiet enough to never be mistaken for a real section. */
export const NO_SECTION_COLOR: SectionColor = {
  accent: "#8e959e",
  tint: "rgba(142, 149, 158, 0.10)",
};

const STANDARD_COLORS: Record<string, SectionColor> = {
  pakistani: { accent: "#1fa87a", tint: "rgba(31, 168, 122, 0.13)" },
  chinese: { accent: "#de4b4b", tint: "rgba(222, 75, 75, 0.13)" },
  shinwari: { accent: "#8b5fd6", tint: "rgba(139, 95, 214, 0.13)" },
  tandoor: { accent: "#cf9413", tint: "rgba(207, 148, 19, 0.13)" },
  bbq: { accent: "#d95f26", tint: "rgba(217, 95, 38, 0.13)" },
  bar: { accent: "#3d8bfd", tint: "rgba(61, 139, 253, 0.13)" },
  "staff food": { accent: "#cf5f92", tint: "rgba(207, 95, 146, 0.13)" },
  front: { accent: "#5d6fd6", tint: "rgba(93, 111, 214, 0.13)" },
};

/** Hues the fallback rotation walks for custom sections — spread
 *  around the wheel so neighbours rarely collide. */
const FALLBACK_HUES = [96, 174, 288, 24, 340, 130, 200, 48, 262, 12] as const;

/** FNV-1a — small, stable across runs and platforms. */
function hashKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export type SectionColorRef =
  | { id?: string | null; name?: string | null }
  | string
  | null
  | undefined;

/** The canonical colour for a section, referenced by object, by
 *  bare name, or by nothing (→ the neutral no-section colour). */
export function sectionColorFor(section: SectionColorRef): SectionColor {
  if (section === null || section === undefined) return NO_SECTION_COLOR;
  const name = typeof section === "string" ? section : (section.name ?? "");
  const id = typeof section === "string" ? null : (section.id ?? null);
  const standard = STANDARD_COLORS[name.trim().toLowerCase()];
  if (standard) return standard;
  // The synthetic "No section" group is the one ref that carries a
  // display name but NO id — it must take the neutral colour, never
  // a hashed one, or the absence of a section would borrow a
  // plausible-looking identity. A real section literally renamed
  // "No section" still has its id and keeps its own hashed colour.
  const normalized = name.trim().toLowerCase();
  if (!id && (normalized === "" || normalized === "no section")) {
    return NO_SECTION_COLOR;
  }
  const key = (id ?? name).trim();
  if (key === "") return NO_SECTION_COLOR;
  const hue = FALLBACK_HUES[hashKey(key) % FALLBACK_HUES.length];
  return {
    accent: `hsl(${hue} 60% 48%)`,
    tint: `hsl(${hue} 60% 48% / 0.12)`,
  };
}
