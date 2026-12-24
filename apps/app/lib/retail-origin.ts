// Live / Offline origin labels (owner Dec 24, 2026): live aur
// offline ka data kabhi mix na lage — har record par saaf pata
// chale ke woh live se hai ya offline se. Sessions `origin`
// (migration 261) carry karte hain, bills `invoice_series`
// (migration 260) — dono ki values "live" | "offline" hain.
// UI pill app/retail/components/OriginTag.tsx mein hai; ye
// plain-text form CSV / print outputs ke liye hai.
export type RetailOrigin = "live" | "offline";

export function originTagLabel(
  origin?: RetailOrigin | string | null,
): string {
  return origin === "offline" ? "Offline" : "Live";
}
