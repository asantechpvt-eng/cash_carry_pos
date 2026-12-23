// Busy-cursor suppression (owner Dec 24, 2026: ".153 mein bhi
// mouse cursor ke sath circle ghoom raha hai" — aur hukm: circle
// hide kar do, app level par busy cursor kabhi show hi na ho).
//
// Ruled out pehle (Dec 23 ke audits + is branch ki grep se
// dobara verify — in mein se koi bhi dobara "naya fix" nahi hai):
//   - App ke apne code mein cursor: wait / progress kahin nahi
//     hai (poora tree grep, 0 hits) — circle CSS ka apna nahi tha.
//   - Request timeouts (v1.1.135), polling adaptive/change-only
//     (v1.1.138 + permanent pass), realtime dead-host bounded
//     reconnect (v1.1.143), dashboard queries halki (v1.1.136).
//   - GPU: unconditional software rendering khatam (v1.1.146),
//     paint-probe tri-state + confirmed-blank streak (v1.1.151/
//     152), error-page loophole band + GPU flag one-shot +
//     version gate (v1.1.153). Flag ab kisi PC ko permanent CPU
//     rendering par nahi rakh sakta.
//   - AppShell sync fallback + NotificationCenter poll bhi
//     v1.1.153 mein bounded/single-flight/change-only ho gaye.
// Phir bhi owner PC par v1.1.153 mein circle aaya. Jo bacha, woh
// Chromium/Windows ka apna busy cursor hai: renderer jab bhi
// kisi lamhe ke liye busy ho (page load, ek bhaari paint, ek
// lamba task), Chromium window ka cursor wait/progress par set
// kar deta hai — ye kisi page CSS se nahi aata, is liye upar
// wale saare fixes ke bawajood nazar aata raha.
//
// Is liye ab app-level setting: POS ki kisi bhi screen par koi
// bhi element kabhi wait/progress cursor compute hi nahi karega.
// Do jagah se lagta hai taake koi rasta na bache:
//   1. Web app ki globals.css mein wahi rule (live + offline
//      dono par, kyunke offline app bhi yahi web app hai).
//   2. Desktop shell har window ke har page load par yahi CSS
//      insertCSS se inject karta hai — shell ki apni data-URL
//      screens (splash, disconnected, setup) aur koi bhi cached
//      purani CSS wali surat bhi cover ho jati hai.
// Clickable cheezon par pointer aur likhne wali fields mein
// text cursor barkarar hai — sirf busy (wait/progress) aur
// baaki saare cursors default ho jate hain. Ye sirf cursor ki
// shakal badalta hai, koi kaam, hisaab ya data nahi badalta.
//
// Support ke liye opt-out: CC_SHOW_BUSY_CURSOR=1 rakhne se
// suppression band ho jati hai (diagnosis ke liye asal busy
// cursor dekhna ho to). Default: suppressed.
//
// Ek hadd saaf likhi hai: app khulne se PEHLE Windows shell jo
// APPSTARTING circle shortcut click par dikhata hai, woh kisi
// bhi app ke ikhtiyar mein nahi hota (app abhi chala hi nahi
// hota). Ye setting app ke ANDAR ka circle band karti hai —
// wahi jo owner ki videos mein kaam ke doran ghoomta hai.

/** CSS that makes wait/progress (busy) cursors impossible in
 *  the POS UI while keeping pointer/text cursors intact. The
 *  universal rule carries !important so no page style can bring
 *  a busy cursor back; the interactive/text exceptions are
 *  element/attribute selectors, which outrank `*`. */
const BUSY_CURSOR_CSS = [
  "/* busy-cursor suppression (cursor-mode.cjs) */",
  "*, *::before, *::after { cursor: default !important; }",
  "a, button, select, label, summary, [role=\"button\"], [role=\"tab\"], [role=\"menuitem\"], input[type=\"checkbox\"], input[type=\"radio\"], input[type=\"button\"], input[type=\"submit\"], input[type=\"file\"] { cursor: pointer !important; }",
  "button:disabled, [aria-disabled=\"true\"] { cursor: default !important; }",
  "input, textarea, [contenteditable=\"true\"] { cursor: text !important; }",
  "input[type=\"checkbox\"], input[type=\"radio\"], input[type=\"button\"], input[type=\"submit\"], input[type=\"file\"] { cursor: pointer !important; }",
  ".cursor-wait, .cursor-progress { cursor: default !important; }",
].join("\n");

/** Suppression is ON by default. Only an explicit
 *  CC_SHOW_BUSY_CURSOR=1 (support diagnosis) turns it off. */
function busyCursorSuppressed(env) {
  const e = env || (typeof process !== "undefined" ? process.env : {});
  return !(e && e.CC_SHOW_BUSY_CURSOR === "1");
}

module.exports = { BUSY_CURSOR_CSS, busyCursorSuppressed };
