// Startup auto-launch (owner Dec 16 Windows, Dec 17 Linux):
// computer on / user
// sign-in par POS khud khulay, main ya counter jo role saved hai
// wahi preserve rahe. Installer HKCU Run entry likhta hai; app har
// boot par apni current exe path se entry self-heal kar deti hai,
// taake update ya folder change ke baad purani path na reh jaye.

const STARTUP_ARG = "--startup";
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

// Linux: XDG autostart .desktop file. AppImage mein asal file
// $APPIMAGE hai (process.execPath temp mount hota hai, restart par
// gaib) — is liye caller APPIMAGE path deta hai.
function linuxDesktopEntry({ execPath }) {
  const q = (v) => `"${String(v).replace(/(["$`\\])/g, "\\$1")}"`;
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Cash & Carry Offline POS",
    "Comment=Cash & Carry Offline POS - counter, database and printer in one app",
    `Exec=${q(execPath)} ${STARTUP_ARG}`,
    "Icon=cash-carry-offline-pos",
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}
function linuxAutostartFile(home = homedir()) {
  return join(home, ".config", "autostart", "cash-carry-offline-pos.desktop");
}
function ensureLinuxAutoLaunch({ execPath, home, log = () => {} } = {}) {
  if (!execPath) return { ok: false, skipped: true };
  try {
    const file = linuxAutostartFile(home);
    const entry = linuxDesktopEntry({ execPath });
    mkdirSync(join(file, ".."), { recursive: true });
    let current = null;
    try { current = readFileSync(file, "utf8"); } catch { /* first run */ }
    if (current !== entry) writeFileSync(file, entry, { mode: 0o644 });
    const ok = existsSync(file) && readFileSync(file, "utf8") === entry;
    log(ok
      ? "Linux startup auto-launch is ON for this computer."
      : "Linux startup auto-launch could not be verified; POS will still open normally.");
    return { ok, skipped: false, file };
  } catch (error) {
    log(`Linux startup auto-launch setup: ${error.message}`);
    return { ok: false, skipped: false, error };
  }
}

function loginItemSettings({ platform, isPackaged, execPath }) {
  if (platform !== "win32" || !isPackaged || !execPath) return null;
  return {
    openAtLogin: true,
    openAsHidden: false,
    path: execPath,
    args: [STARTUP_ARG],
  };
}

function ensureAutoLaunch(app, {
  platform = process.platform,
  execPath = process.execPath,
  home,
  log = () => {},
} = {}) {
  if (platform === "linux") {
    if (!app?.isPackaged) return { ok: false, skipped: true };
    return ensureLinuxAutoLaunch({ execPath, home, log });
  }
  const settings = loginItemSettings({
    platform,
    isPackaged: !!app?.isPackaged,
    execPath,
  });
  if (!settings || typeof app?.setLoginItemSettings !== "function") {
    return { ok: false, skipped: true };
  }
  try {
    // Har boot par check (owner Dec 18: system on par app khud
    // nahi khulti thi): Run entry Task Manager se OFF, delete, ya
    // purani exe path par reh jaye to yahin theek ho jata hai.
    // Entry pehle se sahi ho to registry write nahi — boot slow
    // nahi hota, aur check har dafa hota hai.
    const query = { path: settings.path, args: settings.args };
    const alreadyOn = typeof app.getLoginItemSettings === "function"
      && app.getLoginItemSettings(query)?.openAtLogin === true;
    if (!alreadyOn) app.setLoginItemSettings(settings);
    let openAtLogin = true;
    if (typeof app.getLoginItemSettings === "function") {
      openAtLogin = app.getLoginItemSettings(query)?.openAtLogin === true;
    }
    log(openAtLogin
      ? "Windows startup auto-launch is ON for this computer."
      : "Windows startup auto-launch could not be verified; POS will still open normally.");
    return { ok: openAtLogin, skipped: false, settings, changed: !alreadyOn };
  } catch (error) {
    // Startup registration kabhi POS opening ko block na kare.
    log(`Windows startup auto-launch setup: ${error.message}`);
    return { ok: false, skipped: false, error };
  }
}

module.exports = { STARTUP_ARG, loginItemSettings, ensureAutoLaunch, linuxDesktopEntry, linuxAutostartFile, ensureLinuxAutoLaunch };
