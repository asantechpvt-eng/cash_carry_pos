"use client";

// Shared list paging (owner Dec 13, 2026: "hr tab mn apny check
// krna paginations jaha jaha zrurt h lgao" + "jitni b reports hn
// isi flow k sath set kro phrr ta k scroll na krna pry"). Every
// long list shows 100 rows a page with the same Previous/Next +
// Showing X-Y of N controls; totals and exports always cover the
// full filtered set.

import { useEffect, useState } from "react";
import { btnCls, btnGhostCls } from "../../components/ui";

export const REPORT_PAGE_SIZE = 100;

export function ReportPager({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (total <= REPORT_PAGE_SIZE) return null;
  const totalPages = Math.ceil(total / REPORT_PAGE_SIZE);
  const from = (page - 1) * REPORT_PAGE_SIZE + 1;
  const to = Math.min(total, page * REPORT_PAGE_SIZE);
  const lo = Math.max(1, Math.min(page - 2, totalPages - 4));
  const numbers: number[] = [];
  for (let n = lo; n <= Math.min(totalPages, lo + 4); n += 1) numbers.push(n);
  return (
    <div className="no-print mt-3 flex flex-wrap items-center gap-2 text-sm">
      <button type="button" className={btnGhostCls} disabled={page <= 1} onClick={() => onPage(Math.max(1, page - 1))}>
        ← Previous
      </button>
      {numbers.map((n) => (
        <button
          key={n}
          type="button"
          className={n === page ? btnCls : btnGhostCls}
          onClick={() => onPage(n)}
          aria-current={n === page ? "page" : undefined}
        >
          {n}
        </button>
      ))}
      <button type="button" className={btnGhostCls} disabled={page >= totalPages} onClick={() => onPage(Math.min(totalPages, page + 1))}>
        Next →
      </button>
      <span className="text-muted">
        Showing {from}–{to} of {total} rows
      </span>
    </div>
  );
}

export function usePagedRows<T>(rows: readonly T[]) {
  const [page, setPage] = useState(1);
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / REPORT_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  useEffect(() => {
    setPage(1);
  }, [total]);
  return {
    paged: rows.slice((safePage - 1) * REPORT_PAGE_SIZE, safePage * REPORT_PAGE_SIZE),
    page: safePage,
    total,
    setPage,
    pager: <ReportPager page={safePage} total={total} onPage={setPage} />,
  };
}
