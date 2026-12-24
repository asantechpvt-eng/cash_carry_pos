// In-app busy-cursor guard (owner Dec 24, 2026): renderer ke
// andar atak jane wale PAGE cursor ke liye doosri layer.
// Pehli aur asal layer ab cursor-scheme.cjs hai (owner ka
// naya hukm Dec 24: manual setting restart par reset ho
// jati hai, is liye app har start par busy slots khud plain
// arrow par set karti hai + watchdog). Guard us ke sath
// barkarar hai kyunke ye page ke andar ke stuck cursor ko
// bhi saaf karta hai — lekin akela ye restart wale OS
// cold-start circle ko rok hi nahi sakta tha (wajah
// cursor-scheme.cjs ke header mein hai).
//
// Asal masla (video forensics Dec 24): Windows ka animated
// "Working in background" cursor (IDC_APPSTARTING) Chromium
// window par atak jata hai — renderer idle hota hai, koi load
// nahi chal raha hota, phir bhi circle ghoomta rehta hai jab
// tak mouse hile nahi. Cursor ki ye "stuck" halat Chromium
// sirf mouse-move par dobara compute karta hai. Guard wahi
// karta hai, app ke andar se, bina pointer ko hilaye:
//
//   - har load ke baad, window focus par, aur har
//     REASSERT_INTERVAL_MS par (sirf focused + visible window
//     par) Electron ke apne API se current cursor position par
//     ek mouseMove input event bheja jata hai
//     (screen.getCursorScreenPoint + webContents.sendInputEvent)
//   - Chromium cursor dobara compute karta hai — page ki CSS
//     (cursor-mode.cjs suppression: default/pointer/text) jeet
//     jati hai aur OS busy circle usi lamhe khatam ho jata hai
//   - pointer ek pixel bhi nahi hilta, koi click nahi banta,
//     koi system setting nahi badalti, kisi bhi customer ke
//     system par khud-bakhud chalta hai — yahi permanent
//     long-term hal hai
//
// Ye module sirf PURE plan hai (kab bhejna hai, kis point par);
// Electron wiring main.cjs mein hai, taake plan yahan tests se
// pin ho sakay. Linux par ye masla is shakal mein hai hi nahi,
// lekin guard wahan bhi be-zarar hai (CSS cursor hi recompute
// hota hai) — platform gate ki zaroorat nahi.

const REASSERT_INTERVAL_MS = 2000;

/** Cursor ka window-relative point, ya null jab reassert nahi
 *  karna: window focused/visible/minimized-na-ho aur cursor
 *  asal mein window ke andar ho — bahar ke point par event
 *  bhejna bekaar hai aur doosri app ke cursor ko nahi chherna. */
function cursorReassertPoint({ cursor, bounds, focused, minimized, visible } = {}) {
  if (!cursor || !bounds) return null;
  if (!focused || minimized || visible === false) return null;
  const x = Math.round(cursor.x - bounds.x);
  const y = Math.round(cursor.y - bounds.y);
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return null;
  return { x, y };
}

function shouldReassert(state) {
  return cursorReassertPoint(state) !== null;
}

module.exports = {
  REASSERT_INTERVAL_MS,
  cursorReassertPoint,
  shouldReassert,
};
