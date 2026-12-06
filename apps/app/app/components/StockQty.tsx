import { formatStockQty } from "@/lib/stock-format";

/**
 * A current-stock quantity in human units (owner order, Oct 22,
 * 2026): the glanceable figure — "152 kg" — with the exact stored
 * figure as a smaller muted secondary — "152,000 g" — so a weighed
 * ingredient's stock can be read at a glance without losing the
 * exact number. Renders inline and inherits the caller's text
 * styling for the primary; use formatStockQtyText where a plain
 * string is needed (hints, cards, messages).
 */
export default function StockQty({
  qty,
  baseUnit,
}: {
  qty: number;
  baseUnit: string;
}) {
  const d = formatStockQty(qty, baseUnit);
  return (
    <>
      {d.primary}
      {d.secondary && (
        <span className="ml-1.5 text-xs font-normal text-faint">{d.secondary}</span>
      )}
    </>
  );
}
