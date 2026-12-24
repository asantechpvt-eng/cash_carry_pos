// Live / Offline origin tag (owner Dec 24, 2026): live aur
// offline ka data kabhi mix na lage — har row par saaf tag ke
// konsa record live se hai aur konsa offline se. Sessions carry
// `origin` (migration 261), bills carry `invoice_series` — dono
// ki values "live" | "offline" hain aur ye ek hi pill dono ko
// dikhata hai, taake har screen par tag bilkul ek jaisa lage.
// Pehle ye pill sirf Session History mein inline tha; ab har
// surface (Sales, Recent Bills, Counter Session Report) yehi
// shared component use karta hai. Plain-text label (CSV/print)
// lib/retail-origin.ts mein hai.
export { originTagLabel } from "@/lib/retail-origin";

export function OriginTag({
  origin,
  className = "",
}: {
  origin?: "live" | "offline" | string | null;
  className?: string;
}) {
  const offline = origin === "offline";
  return (
    <span
      className={`ml-1 inline-block rounded-full px-1.5 py-0.5 align-middle text-[10px] font-extrabold uppercase tracking-wide ${
        offline ? "bg-amber-100 text-amber-800" : "bg-sky-100 text-sky-800"
      } ${className}`}
    >
      {offline ? "Offline" : "Live"}
    </span>
  );
}
