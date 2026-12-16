"use client";

// Disc % cell (audit fix Dec 15): the line's TOTAL discount
// percent (manual + scheme/Default Discount), typeable in both
// views (Classic grid + Cards line card). Raw text while focused
// (the LineDiscountAmountInput / UnitDiscountInput pattern) —
// this cell was the one plain derived-value input left, and it
// broke digit-by-digit typing: on a Rs 1,000 line with a 5%
// Default Discount, select-all + "2" is below the scheme slice,
// so the derived display snapped back to "5", the next digit
// "0" appended to the snapped value, and the bill landed on
// 50% / Rs 500 instead of the typed 20% / Rs 200. Keeping the
// raw typed text while focused means "2" then "20" reaches the
// counter exactly as typed; every keystroke still forwards to
// setLineDiscountPercent so the DISC Rs figure, the line total
// and the footer reprice live. Blur resyncs to the line's live
// total percent. Empty clears the manual slice, exactly like
// the Disc Rs / U.Dist cells.

import { useRef, useState } from "react";
import { formatDiscountPercent } from "@/lib/retail-checkout";

export default function LineDiscountPercentInput({
  totalPercent,
  onInput,
  ariaLabel,
  disabled = false,
  title,
  className,
  placeholder = "0",
}: {
  /** The line's live total discount percent (manual + scheme). */
  totalPercent: number;
  onInput: (input: string) => boolean | void;
  ariaLabel: string;
  disabled?: boolean;
  title?: string;
  className: string;
  placeholder?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const focusValueRef = useRef<string>("0");
  const liveText = formatDiscountPercent(totalPercent);
  return (
    <input
      className={className}
      type="text"
      inputMode="decimal"
      value={text ?? liveText}
      placeholder={placeholder}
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
