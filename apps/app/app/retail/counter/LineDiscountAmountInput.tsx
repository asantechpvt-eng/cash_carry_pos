"use client";

// Disc cell (Dec 2, Candela grid columns — owner: "ham ny b
// bss yahi column show krvany hn": Sr# | Item Name | Price |
// Qty | Disc | Total): the line's discount AMOUNT in rupees
// (the total discount on the line), typeable like the old
// U.Dist cell — raw text while focused (the UnitDiscountInput
// pattern) so a half-typed "5." never fights the live figure;
// every keystroke forwards the text to the counter, which
// converts the typed total to the line's discount percent
// (the same percent the server recomputes from). Blur
// resyncs to the line's live discount amount. Empty clears
// the discount, exactly like the Disc % / U.Dist cells. The
// per-unit U.Dist entry stays reachable from the Columns
// chooser (U.Dist column, off by default).

import { useRef, useState } from "react";

export default function LineDiscountAmountInput({
  lineDiscPaisa,
  onInput,
  ariaLabel,
  disabled = false,
  title,
  className,
}: {
  /** The line's live total discount in paisa. */
  lineDiscPaisa: number;
  onInput: (input: string) => boolean | void;
  ariaLabel: string;
  disabled?: boolean;
  title?: string;
  className: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const focusValueRef = useRef<string>("0");
  const liveText =
    lineDiscPaisa > 0 ? String(Math.round(lineDiscPaisa) / 100) : "0";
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
