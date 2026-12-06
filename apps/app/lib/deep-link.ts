// Deep-link param helpers for /orders?order=<id> (schema 028).
//
// The Orders page keeps the `order` param in the URL until the order's
// detail is actually OPEN, and strips it only then. That ordering
// matters: the app's service-worker bootstrap reloads the page once per
// tab session on the first controlled load (InstallPrompt
// bootstrapOnce), and stripping the param before the fetch resolves
// loses the id forever when that reload lands in between — the board
// then loads with no detail and no error (Oct 2026). Keeping the param
// until the detail is open lets the reloaded instance retry the fetch
// from the still-present param.

/** The order id carried by `?order=`, or null when absent/empty. */
export function readDeepLinkOrderId(search: string): string | null {
  const id = new URLSearchParams(search).get("order");
  return id ? id : null;
}

/** The URL with only the `order` param removed; other params survive. */
export function stripDeepLinkOrderId(
  pathname: string,
  search: string,
): string {
  const params = new URLSearchParams(search);
  if (!params.has("order")) return pathname + search;
  params.delete("order");
  const rest = params.toString();
  return rest ? `${pathname}?${rest}` : pathname;
}
