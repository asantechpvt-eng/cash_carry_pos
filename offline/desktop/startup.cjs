// Windows startup auto-launch (owner Dec 16): computer on / user
// sign-in par POS khud khulay, main ya counter jo role saved hai
// wahi preserve rahe. Installer HKCU Run entry likhta hai; app har
// boot par apni current exe path se entry self-heal kar deti hai,
// taake update ya folder change ke baad purani path na reh jaye.

const STARTUP_ARG = "--startup";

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
  log = () => {},
} = {}) {
  const settings = loginItemSettings({
    platform,
    isPackaged: !!app?.isPackaged,
    execPath,
  });
  if (!settings || typeof app?.setLoginItemSettings !== "function") {
    return { ok: false, skipped: true };
  }
  try {
    app.setLoginItemSettings(settings);
    let openAtLogin = true;
    if (typeof app.getLoginItemSettings === "function") {
      openAtLogin = app.getLoginItemSettings({
        path: settings.path,
        args: settings.args,
      })?.openAtLogin === true;
    }
    log(openAtLogin
      ? "Windows startup auto-launch is ON for this computer."
      : "Windows startup auto-launch could not be verified; POS will still open normally.");
    return { ok: openAtLogin, skipped: false, settings };
  } catch (error) {
    // Startup registration kabhi POS opening ko block na kare.
    log(`Windows startup auto-launch setup: ${error.message}`);
    return { ok: false, skipped: false, error };
  }
}

module.exports = { STARTUP_ARG, loginItemSettings, ensureAutoLaunch };
