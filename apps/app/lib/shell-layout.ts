// Shell layout width rule (AppShell): which routes render as
// full-bleed work surfaces, and the exact wrapper class strings for
// the wide vs capped variants.
//
// The till ("/till") has always been full-bleed: its header, warning
// strips and content wrappers drop the 1600px cap and use slim
// padding, so the work zones take the whole width beside the sidebar
// (and gain it back when the sidebar collapses to the 68px rail).
//
// The RETAIL COUNTER ("/retail/counter") is the same kind of work
// surface — product area + bill rail — and joins the wide set on the
// owner's order (21 Oct 2026: with the sidebar collapsed the capped,
// centred column left dead "extra spaces" on both sides of the
// counter at wide resolutions). ONLY the exact counter path is wide:
// "/retail/counter/display" (the customer display) and every other
// route — restaurant, Desi, platform, and all other retail pages —
// keep the capped, centred column byte-identical to before.
//
// The strings below are copied verbatim from the AppShell ternaries
// they replaced; lib/shell-layout.test.ts pins them byte-for-byte so
// a future edit cannot silently widen or re-space another route.

export function isWideShellRoute(pathname: string): boolean {
  return pathname === "/till" || pathname === "/retail/counter";
}

/** Top header bar wrapper. (Nov 30, owner order) Retail-family
 *  tenants get the compact header: py-1.5 instead of py-3 — a
 *  shorter bar with smaller type (AppShell shrinks the title /
 *  date / avatar to match). Restaurant surfaces never pass
 *  retailCompact, so their strings stay byte-identical. */
export function shellHeaderClass(wide: boolean, retailCompact = false): string {
  if (retailCompact) {
    return wide
      ? "flex w-full items-center gap-3 px-4 py-1.5 lg:px-5"
      : "mx-auto flex w-full max-w-[1600px] items-center gap-3 px-4 py-1.5 sm:px-6 lg:px-8";
  }
  return wide
    ? "flex w-full items-center gap-3 px-4 py-3 lg:px-5"
    : "mx-auto flex w-full max-w-[1600px] items-center gap-3 px-4 py-3 sm:px-6 lg:px-8";
}

/** Warning/info strip wrapper (subscription, offline, PIN-confirm). */
export function shellStripClass(wide: boolean): string {
  return wide
    ? "flex w-full items-center gap-2.5 px-4 py-2.5 lg:px-5"
    : "mx-auto flex w-full max-w-[1600px] items-center gap-2.5 px-4 py-2.5 sm:px-6 lg:px-8";
}

/** Page content wrapper. (Nov 30, owner order) Retail-family
 *  tenants get less empty space under the header: wide pt-2
 *  (was pt-4), capped pt-3 (was py-6's pt-6). Restaurant
 *  surfaces never pass retailCompact — byte-identical. */
export function shellContentClass(wide: boolean, retailCompact = false): string {
  if (retailCompact) {
    return wide
      ? "rise w-full px-4 pb-5 pt-2 lg:px-5"
      : "rise mx-auto w-full max-w-[1600px] px-4 pb-6 pt-3 sm:px-6 lg:px-8";
  }
  return wide
    ? "rise w-full px-4 pb-5 pt-4 lg:px-5"
    : "rise mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8";
}
