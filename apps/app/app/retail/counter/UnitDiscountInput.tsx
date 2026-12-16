"use client";

// U.Dist cell (Dec 1, Candela completion T3): the per-unit
// discount in rupees, typeable in both views (Classic grid +
// Cards line card). Raw text while focused (the GridQtyInput
// pattern) so a half-typed "5." never fights the live figure;
// every keystroke forwards the text to the counter's
// setLineUnitDiscount, which converts rupees-per-unit to the
// line's discount percent (lib/retail-checkout.ts) — the Dis%
// cell and the line total reprice live from the same state.
// Blur resyncs to the line's live per-unit discount. Empty
// clears the discount, exactly like the Dis% cell.

import { useRef, useState } from "react";

export default function UnitDiscountInput({
  unitDiscPaisa,
  onInput,
  ariaLabel,
  disabled = false,
  title,
  className,
}: {
  /** The line's live per-unit discount in paisa (may be
   *  fractional — discount paisa spread over quantity). */
  unitDiscPaisa: number;
  onInput: (input: string) => boolean | void;
  ariaLabel: string;
  disabled?: boolean;
  title?: string;
  className: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const focusValueRef = useRef<string>("0");
  const liveText =
    unitDiscPaisa > 0 ? String(Math.round(unitDiscPaisa) / 100) : "0";
  return (
    <input
      className={className}
      type="text"
      inputMode="decimal"
      value={text ?? liveText}
      placeholder="0"
      onFocus={() => { focusValueRef.current = liveText; setText(liveText); }}
      onBlur={() => setText(null)}
      onChange={(e) => {
        // Below-cost block: counter false bole to typed value
        // revert — purani value hi field me rahegi.
        if (onInput(e.target.value) === false) {
          // Purani (focus wali) value wapas — beech ki valid
          // digits bhi revert, field khali nahi.
          onInput(focusValueRef.current);
          setText(focusValueRef.current);
          return;
        }
        setText(e.target.value);
      }}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
    />
  );
}
