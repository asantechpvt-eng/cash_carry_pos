// BarcodeSvg (166, Phase 3 People/Shop) — renders a real Code 128-B
// barcode as an SVG from lib/barcode-code128.ts. Replaces the CSS
// pattern bars the labels page used to draw (a visual pattern no
// scanner can read). Quiet zones of 10 modules sit on both sides so
// a scanner can find the symbol's edges; the value prints under the
// bars in plain text.
"use client";

import { useMemo } from "react";
import { encodeCode128B } from "@/lib/barcode-code128";

const QUIET_MODULES = 10;

export default function BarcodeSvg({
  value,
  height = 64,
  moduleWidth = 2,
  showValue = true,
  fluid = false,
}: {
  value: string;
  height?: number;
  moduleWidth?: number;
  showValue?: boolean;
  /** Scale to the container width (label printing) instead of a fixed pixel width. */
  fluid?: boolean;
}) {
  const widths = useMemo(() => encodeCode128B(value), [value]);
  const totalModules = widths.reduce((a, b) => a + b, 0) + QUIET_MODULES * 2;
  const width = totalModules * moduleWidth;
  const rects: { x: number; w: number }[] = [];
  let x = QUIET_MODULES * moduleWidth;
  let isBar = true;
  for (const w of widths) {
    if (isBar) rects.push({ x, w: w * moduleWidth });
    x += w * moduleWidth;
    isBar = !isBar;
  }
  return (
    <svg
      role="img"
      aria-label={`Barcode for ${value}`}
      width={fluid ? "100%" : width}
      height={showValue ? height + 18 : height}
      viewBox={`0 0 ${width} ${showValue ? height + 18 : height}`}
      className="max-w-full"
      preserveAspectRatio="none"
    >
      <rect x={0} y={0} width={width} height={showValue ? height + 18 : height} fill="#ffffff" />
      {rects.map((r, i) => (
        <rect key={i} x={r.x} y={0} width={r.w} height={height} fill="#111111" />
      ))}
      {showValue && (
        <text
          x={width / 2}
          y={height + 14}
          textAnchor="middle"
          fontSize={12}
          fontFamily="monospace"
          fill="#111111"
        >
          {value}
        </text>
      )}
    </svg>
  );
}
