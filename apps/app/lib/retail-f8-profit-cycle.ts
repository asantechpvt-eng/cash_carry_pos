// F8 profit press cycle (owner Dec 20, 2026): first F8 press
// shows the SELECTED item's profit, second F8 press shows the
// profit of ALL cart items together, third F8 press hides it
// (owner Dec 20 15:18: teesri dafa gaib ho jana chahye tha).
// A fresh bill starts hidden.
// Client-safe (no server imports).

export type F8ProfitMode = "hidden" | "selected" | "all";

export function nextF8ProfitMode(mode: F8ProfitMode): F8ProfitMode {
  return mode === "hidden" ? "selected" : mode === "selected" ? "all" : "hidden";
}
