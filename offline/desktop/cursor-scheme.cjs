// Windows busy-cursor scheme override (owner Dec 24, 2026,
// urgent: ".154 par bhi circle ghoom raha hai, jaisay marzi
// hatao").
//
// Saboot (video forensics, Dec 24 04:19 wali video): Sync popup
// khula hai, Sync OFF hai, waiting 0, mouse ruka hua hai — phir
// bhi poori 7s video ke har frame mein arrow ke sath neela ring
// ghoom raha hai. Ye Windows ka animated "Working in
// background" cursor hai (IDC_APPSTARTING: arrow + spinning
// ring) jo Chromium/Windows OS level par set karta hai jab
// renderer busy/loading ho. Ye cursor page CSS se aata hi nahi,
// is liye cursor-mode.cjs ki CSS suppression (globals.css +
// insertCSS) is tak pohanch hi nahi sakti — CSS sirf us cursor
// ko badalti hai jo page compute kare; OS wala busy cursor CSS
// ke upar lagta hai. Pichle saare fixes (CSS hide sameet) is
// liye is screen par be-asar rahe.
//
// Pakka hal OS level par hi hai: Windows ki apni cursor scheme
// (HKCU\Control Panel\Cursors) mein "AppStarting" aur "Wait"
// dono slots ko plain arrow wali file (%SystemRoot%\cursors\
// aero_arrow.cur) par set kar do. Phir Chromium jitni marzi
// dafa IDC_APPSTARTING/IDC_WAIT mange, Windows use wahi plain
// arrow dikhayega — circle ban hi nahi sakta, kisi bhi screen
// par, kisi bhi busy lamhe mein. Ye per-user setting hai, admin
// nahi chahiye, aur poori tarah reversible hai: pehli dafa
// badalne se pehle purani values DATA_DIR/cursor-scheme-
// backup.json mein save hoti hain, aur CC_SHOW_BUSY_CURSOR=1
// (support opt-out, cursor-mode.cjs wala hi switch) par backup
// wapas restore ho jata hai aur aage koi change nahi hota.
//
// Timing: app apne startup par, koi window banne se pehle, ye
// values likhta hai (async, main process block nahi hota) —
// update ke baad app naye process mein khulti hai, is liye
// nayi scheme usi pehle khulne se lagu ho jati hai. Sirf cursor
// ki shakal badalti hai; koi kaam, hisaab ya data nahi badalta.
// Linux par ye masla is shakal mein hai hi nahi (wahan koi
// registry scheme nahi) — wahan ye module kuch nahi karta.

const CURSOR_REG_KEY = "HKCU\\Control Panel\\Cursors";
const ARROW_VALUE = "%SystemRoot%\\cursors\\aero_arrow.cur";
const BUSY_SLOTS = ["AppStarting", "Wait"];

/** Pure plan: kya karna hai, bina koi side effect ke (tests isi
 *  ko pin karte hain). Sirf Windows par, aur opt-out na ho to,
 *  dono busy slots plain arrow par jayenge. */
function cursorSchemePlan({ platform, env } = {}) {
  const e = env || (typeof process !== "undefined" ? process.env : {});
  const optedOut = e && e.CC_SHOW_BUSY_CURSOR === "1";
  if (platform !== "win32") return { apply: false, restore: false, entries: [], reason: "not-windows" };
  if (optedOut) return { apply: false, restore: true, entries: [], reason: "opt-out" };
  return {
    apply: true,
    restore: false,
    entries: BUSY_SLOTS.map((name) => ({ name, value: ARROW_VALUE })),
    reason: "suppress-busy-cursor",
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

module.exports = {
  CURSOR_REG_KEY,
  ARROW_VALUE,
  BUSY_SLOTS,
  SPI_SETCURSORS,
  cursorSchemePlan,
  regAddArgs,
  regQueryArgs,
  parseRegValue,
  cursorReloadScript,
  cursorReloadArgs,
  schemeApplied,
};
