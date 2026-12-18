// Same-name user identity (owner Dec 19, 2026): "Counter 1",
// "counter1", "Counter-1" ek hi naam hai. App side ka twin
// lib/retail-users.ts normalizeRetailUserName — dono ka rule
// ek hi rakho, warna live par band naam offline par ban jayega.
export function normalizeUserName(name) {
  return String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
