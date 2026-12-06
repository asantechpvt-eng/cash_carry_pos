// Retail Home premium graphs (owner Dec 6 2026: "home mpr hma ny
// premium animated graphs show krvany animated type vip premium"
// + "kuch 3d tpe") — the pure geometry/math behind the Home
// graphs, kept out of the component so it is unit-testable:
// donut segment layout (SVG stroke-dasharray), the month/day
// percent change (the dashboard's own rounding), the count-up
// easing, and the Catmull-Rom smooth path the trend line draws.
// No figures are computed here — every paisa comes from
// /api/retail/home-graphs, which derives from the same
// lib/retail-dashboard functions as the Retail Dashboard.

export interface DonutPart {
  key: string;
  value: number;
}

export interface DonutSegment extends DonutPart {
  /** Share of the total, 0..1 (0 when the total is 0). */
  fraction: number;
  /** Share as a whole percent for the legend (0 when total is 0). */
  pct: number;
  /** SVG stroke-dasharray length for this segment on a circle of
   *  the given circumference. */
  dash: number;
  /** SVG stroke-dashoffset that places this segment after the
   *  previous ones (segments start at 12 o'clock, clockwise —
   *  the caller rotates the circle -90deg). */
  offset: number;
}

/**
 * Lay out donut segments for the stroke-dasharray technique: each
 * segment is a full circle whose visible dash is its share of the
 * circumference, offset by the shares before it. Zero-value parts
 * keep a zero dash (they render nothing but stay in the legend).
 * A small gap (in circumference units) is shaved off every
 * non-zero segment so neighbours read as separate slices.
 */
export function donutSegments(
  parts: readonly DonutPart[],
  circumference: number,
  gap = 0,
): DonutSegment[] {
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  // 3-decimal rounding keeps the SVG numbers clean (0.6 × 100 is
  // 59.999… in binary — the dash must read 60).
  const r3 = (n: number) => {
    const v = Math.round(n * 1000) / 1000;
    return v === 0 ? 0 : v; // never -0 (SVG + strict equality)
  };
  let acc = 0;
  return parts.map((p) => {
    const value = Math.max(0, p.value);
    const fraction = total > 0 ? value / total : 0;
    const raw = fraction * circumference;
    const dash = value > 0 ? Math.max(0, raw - gap) : 0;
    const seg: DonutSegment = {
      key: p.key,
      value,
      fraction,
      pct: Math.round(fraction * 100),
      dash: r3(dash),
      offset: r3(-acc),
    };
    acc += raw;
    return seg;
  });
}

/**
 * Percent change of `current` vs `previous`, one decimal — the
 * Retail Dashboard's own rounding (Math.round(x * 1000) / 10), so
 * a Home chip can never disagree with the dashboard's Change
 * pill. Null when there is nothing to compare against.
 */
export function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Count-up easing: fast start, gentle settle (t in 0..1). */
export function easeOutCubic(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - c, 3);
}

/** The eased intermediate value of a count-up at progress t. */
export function countUpValue(target: number, t: number): number {
  return Math.round(target * easeOutCubic(t));
}

/** Catmull-Rom → cubic Bézier smooth path through the points
 *  (the same curve the Retail Dashboard's Daily Sales Analysis
 *  draws). Pure geometry — dots/tooltips stay on real data. */
export function smoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x},${pts[0].y}`;
  let d = `M ${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
  }
  return d;
}
