// Shared report design components (Dec 12, 2026 — owner: reports
// premium, Nimbus-style: dark header band, shaded column headers,
// short clear column names, shaded totals, green/red money sense).
// The pure colour rule lives in ./retail-report-design.ts.
import { formatPaisa } from "./money";
import { moneyClsFor, type ReportMoneyMode } from "./retail-report-design";

/** One money amount, coloured by the green/red sense. Figures are
 *  exactly formatPaisa — never re-signed, never rounded here. */
export function ReportMoney({
  paisa,
  mode = "auto",
  className = "",
}: {
  paisa: number;
  mode?: ReportMoneyMode;
  className?: string;
}) {
  return (
    <span className={`${moneyClsFor(paisa, mode)}${className ? ` ${className}` : ""}`}>
      {formatPaisa(paisa)}
    </span>
  );
}

/** Nimbus-style header band for one report: dark green band, white
 *  title, code chip (C-01 / A-01 …), and a meta line (shop, date
 *  range, branch, generated). Same band on screen; the print header
 *  in ReportPrintShell carries the same words on paper. */
export function ReportHeaderBand({
  title,
  code,
  shop,
  meta,
}: {
  title: string;
  code?: string;
  shop?: string | null;
  meta?: string[];
}) {
  const metaLine = [...(shop ? [shop] : []), ...(meta ?? []).filter(Boolean)].join(" · ");
  return (
    <div className="mb-4 rounded-xl bg-gradient-to-r from-emerald-900 via-emerald-800 to-emerald-700 px-5 py-4 text-white shadow-md">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-bold leading-tight tracking-tight">{title}</h3>
        {code && (
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-bold tracking-wide ring-1 ring-inset ring-white/25">
            {code}
          </span>
        )}
      </div>
      {metaLine && <p className="mt-1 text-xs font-medium leading-relaxed text-emerald-100">{metaLine}</p>}
    </div>
  );
}

export type { ReportMoneyMode };
