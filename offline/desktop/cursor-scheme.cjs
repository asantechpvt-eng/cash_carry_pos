// Windows busy-cursor — LEGACY scheme restore only (owner
// Dec 24, 2026, long-term hukm): "permanent solution chahiye,
// har kisi ke system mein setting nahi kar sakte — app apne
// andar hi circle wala masla khud handle kare."
//
// v1.1.155/.156-early mein app HKCU cursor scheme badal kar
// busy slots plain arrow par set karti thi. Wo SYSTEM ki
// setting thi — is app ke bahar har program par asar, aur har
// customer ke system par wahi change. Owner ke hukm par wo
// rasta band hai: ab circle app ke andar cursor-guard.cjs se
// handle hota hai (mouseMove reassert, koi registry write
// nahi, koi system change nahi).
//
// Is module ka ab SIRF ek kaam hai: jin PCs par purani build
// ne scheme badli thi, un ki asal values (jo pehli dafa
// DATA_DIR/cursor-scheme-backup.json mein save hui thi) EK
// dafa wapas restore karna — apni ki hui system tabdeeli ki
// safai — us ke baad registry ko kabhi haath nahi lagta.
// Restore ke baad bhi SPI_SETCURSORS reload lazmi hai warna
// chalta session purani (hamari badli hui) scheme hi dikhata
// rahega; reload helper is liye yahan barkarar hai.

const CURSOR_REG_KEY = "HKCU\\Control Panel\\Cursors";
const ARROW_VALUE = "%SystemRoot%\\cursors\\aero_arrow.cur";
const BUSY_SLOTS = ["AppStarting", "Wait"];

/** Pure plan: app AB scheme kabhi apply NAHI karti (apply
 *  hamesha false — circle app ke andar cursor-guard.cjs se
 *  handle hota hai, system setting se nahi). Sirf ek surat
 *  mein registry chhoota hai: purani build ka backup mojood
 *  ho to us ki asal values EK dafa restore (legacy cleanup) —
 *  backup na ho to restore bhi nahi, kuch bhi nahi. */
function cursorSchemePlan({ platform, backupExists } = {}) {
  if (platform !== "win32") return { apply: false, restore: false, entries: [], reason: "not-windows" };
  if (backupExists) return { apply: false, restore: true, entries: [], reason: "legacy-restore-once" };
  return { apply: false, restore: false, entries: [], reason: "in-app-guard" };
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
