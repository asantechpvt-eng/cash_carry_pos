// Windows busy-cursor — app ke andar se PERMANENT scheme
// apply (owner Dec 24, 2026, naya hukm jo purane "scheme
// kabhi apply na karo" wale faislay ko badalta hai): owner ne
// khud Settings se busy cursor band karke dekha — laptop
// restart par woh manual setting reset ho jati hai. Hukm:
// "hal app ke andar se permanent hona chahiye jo restart ke
// baad bhi barkarar rahe."
//
// Deep research se asal wajah (Dec 24, 2026):
//  1. In-app cursor guard (cursor-guard.cjs, mouseMove
//     reassert) sirf PAGE ka cursor recompute karta hai.
//     Restart ke baad wala circle page cursor hai hi nahi:
//     cold start par (bundled Postgres + server + pehla page
//     load) Windows khud starting/busy process ke liye
//     IDC_APPSTARTING / IDC_WAIT dikhata hai, aur bilkul usi
//     doran renderer sab se zyada busy hota hai — guard ke
//     synthetic events queue mein atak jate hain. Warm
//     session mein guard chalta lagta tha, restart par
//     fail hona is ki sakhti hadd hai.
//  2. Manual pointer change HKCU scheme + session cache
//     mein rehti hai; logon par Windows saved theme/scheme
//     dobara apply karta hai aur session-only change kho
//     jati hai. EK dafa ki gayi tabdeeli — manual ho ya
//     app ki one-time — reset ho sakti hai.
//  3. Busy cursor ko BAN hi na honay denay wali ek hi
//     layer hai: scheme mapping khud. AppStarting/Wait
//     slots plain arrow par hon to Windows busy cursor
//     maangne wale har hisse ko arrow hi deta hai — circle
//     draw ho hi nahi sakta, kisi bhi screen par, cold
//     start par bhi.
//
// Is liye ab app WAHI kaam apne andar se karti hai jo owner
// haath se karta tha — lekin HAR start par, pehli window se
// pehle, aur phir watchdog se: kuch bhi (theme, driver,
// Windows khud) values reset kare to app pakar kar dobara
// apply kar deti hai. Restart ke baad barkarar is liye
// rehta hai ke app har boot par khud apply karti hai —
// kisi ke system par haath se setting karne ki zaroorat
// hi nahi (purana "har kisi ke system mein setting nahi
// kar sakte" wala maqsad bhi yahi se pura hota hai).
//
// Hifazat:
//  - Sirf do busy slots (AppStarting, Wait); baaki saare
//    pointers bilkul nahi chhoote.
//  - Asal values pehli apply se pehle EK dafa backup
//    (cursor-scheme-backup.json) — kabhi overwrite nahi
//    hota; purani build ka .restored.json backup bhi asal
//    maan kar reuse hota hai.
//  - Opt-out: CC_SHOW_BUSY_CURSOR=1 (support switch) par
//    asal values restore ho jati hain aur apply + watchdog
//    band rehte hain.
//  - Saari registry/PowerShell calls async spawn hain;
//    watchdog 60s par sirf 2 halki queries karta hai,
//    timer unref'd hai — freeze ka koi chance nahi
//    (freeze-safety pins).

const CURSOR_REG_KEY = "HKCU\\Control Panel\\Cursors";
const ARROW_VALUE = "%SystemRoot%\\cursors\\aero_arrow.cur";
const BUSY_SLOTS = ["AppStarting", "Wait"];
const WATCHDOG_INTERVAL_MS = 60_000;

/** Pure plan:
 *  - Windows na ho to kuch nahi.
 *  - Opt-out (CC_SHOW_BUSY_CURSOR=1) ho to: backup mojood
 *    ho to asal values EK dafa restore, apply/watchdog band.
 *  - Warna: har start par apply (busy slots -> plain arrow)
 *    + watchdog ON, taake restart ho ya mid-session reset,
 *    circle kabhi wapas na aaye. */
function cursorSchemePlan({ platform, optOut, backupExists } = {}) {
  if (platform !== "win32") return { apply: false, restore: false, watchdog: false, entries: [], reason: "not-windows" };
  if (optOut) {
    return backupExists
      ? { apply: false, restore: true, watchdog: false, entries: [], reason: "opt-out-restore-originals" }
      : { apply: false, restore: false, watchdog: false, entries: [], reason: "opt-out" };
  }
  return {
    apply: true,
    restore: false,
    watchdog: true,
    entries: BUSY_SLOTS.map((name) => ({ name, value: ARROW_VALUE })),
    reason: "apply-every-start",
  };
}

/** reg.exe ke arguments ek entry ke liye (REG_EXPAND_SZ taake
 *  %SystemRoot% Windows khud expand kare). */
function regAddArgs(entry) {
  return ["add", CURSOR_REG_KEY, "/v", entry.name, "/t", "REG_EXPAND_SZ", "/d", entry.value, "/f"];
}

function regQueryArgs(name) {
  return ["query", CURSOR_REG_KEY, "/v", name];
}

/** `reg query` ke output se value nikaalna (tests pin karte
 *  hain). Na mile to null. */
function parseRegValue(output, name) {
  if (!output) return null;
  const lines = String(output).split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*(\S+)\s+REG_(?:EXPAND_SZ|SZ)\s+(.+?)\s*$/);
    if (m && m[1].toLowerCase() === String(name).toLowerCase()) return m[2];
  }
  return null;
}

// ── Session reload (v1.1.155 ka asal gap, owner video Dec 24
// 04:52): sirf registry value badalna KAAFI NAHI. Windows apni
// cursor scheme logon par session mein load karke cache kar
// leta hai; `reg add` ke baad chalte session ke cursors waisay
// hi rehte hain jab tak SystemParametersInfo(SPI_SETCURSORS)
// na bulaya jaye ya user log off na kare. v1.1.155 in-app Update
// se relaunched hua — naya process, wahi session, koi logoff
// nahi — is liye registry badal bhi gaya ho to bhi screen par
// circle waisa hi raha. Reload lazmi hai: SPI_SETCURSORS
// (0x0057) SPIF_UPDATEINIFILE|SPIF_SENDCHANGE (0x03) ke sath,
// PowerShell ke built-in Add-Type P/Invoke se (koi native
// module nahi chahiye). Yahi woh call hai jo Control Panel ka
// Mouse applet scheme apply karte waqt khud karta hai.
const SPI_SETCURSORS = 0x0057;
const SPIF_RELOAD_FLAGS = 0x03; // UPDATEINIFILE | SENDCHANGE

function cursorReloadScript() {
  return (
    "Add-Type -Namespace CcWin32 -Name CursorNative -MemberDefinition " +
    "'[System.Runtime.InteropServices.DllImport(\"user32.dll\", SetLastError=true)] " +
    "public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, System.IntPtr pvParam, uint fWinIni);'; " +
    "[void][CcWin32.CursorNative]::SystemParametersInfo(" +
    SPI_SETCURSORS + ", 0, [System.IntPtr]::Zero, " + SPIF_RELOAD_FLAGS + ")"
  );
}

function cursorReloadArgs() {
  return ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", cursorReloadScript()];
}

/** Verify state: registry se wapas parhi hui values asal mein
 *  plain arrow par hain ya nahi. Success ka dawa sirf isi par
 *  hoga — pehle wali unconditional log line jhooti sabit hui. */
function schemeApplied(values) {
  if (!values) return false;
  return BUSY_SLOTS.every((name) => {
    const v = values[name];
    return typeof v === "string" && v.trim().toLowerCase() === ARROW_VALUE.toLowerCase();
  });
}

/** Watchdog ka faisla: values arrow par na hon (reset ho
 *  gayi hon ya kabhi apply na hui hon) to dobara apply lazmi
 *  hai. Ek bhi slot na parha ja sakay (null) to bhi apply —
 *  verify na honay par dawa nahi, amal hai. */
function schemeNeedsApply(values) {
  return !schemeApplied(values);
}

module.exports = {
  CURSOR_REG_KEY,
  ARROW_VALUE,
  BUSY_SLOTS,
  SPI_SETCURSORS,
  WATCHDOG_INTERVAL_MS,
  cursorSchemePlan,
  schemeNeedsApply,
  regAddArgs,
  regQueryArgs,
  parseRegValue,
  cursorReloadScript,
  cursorReloadArgs,
  schemeApplied,
};
