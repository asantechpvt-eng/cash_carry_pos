const { contextBridge, ipcRenderer } = require("electron");

// First-run / role / startup-error screens use offlineSetup.
// The login page (offline desktop app only) uses offlineSavedLogin:
// username + password kept in Windows secure storage (DPAPI via
// Electron safeStorage), never plain text on disk. The main process
// only answers these calls from the local/LAN login page.
contextBridge.exposeInMainWorld("offlineSetup", {
  chooseRole: (role) => ipcRenderer.invoke("offline:choose-role", role),
  resetRole: () => ipcRenderer.invoke("offline:reset-role"),
  counterRetry: () => ipcRenderer.invoke("offline:counter-retry"),
  counterStatus: () => ipcRenderer.invoke("offline:counter-status"),
  setManualMain: (ip) => ipcRenderer.invoke("offline:set-manual-main", ip),
  connectedSystems: () => ipcRenderer.invoke("offline:connected-systems"),
  setCounterAccess: (key, allowed) => ipcRenderer.invoke("offline:set-counter-access", key, allowed),
  checkUpdate: () => ipcRenderer.invoke("offline:check-updates"),
  retry: () => ipcRenderer.invoke("offline:retry"),
  openLog: () => ipcRenderer.invoke("offline:open-log"),
});
contextBridge.exposeInMainWorld("offlineSavedLogin", {
  get: () => ipcRenderer.invoke("offline:saved-login-get"),
  save: (username, password) =>
    ipcRenderer.invoke("offline:saved-login-save", username, password),
  clear: () => ipcRenderer.invoke("offline:saved-login-clear"),
});
contextBridge.exposeInMainWorld("offlineApp", {
  version: () => ipcRenderer.invoke("offline:app-version"),
  checkForUpdates: () => ipcRenderer.invoke("offline:check-updates"),
  updateStatus: () => ipcRenderer.invoke("offline:update-status"),
  syncStatus: () => ipcRenderer.invoke("offline:sync-status"),
  syncNow: (quiet, mode) => ipcRenderer.invoke("offline:sync-now", quiet === true, mode),
  onOpenSync: (cb) => ipcRenderer.on("offline:open-sync", () => cb()),
  syncRegister: (username, password, serverUrl) => ipcRenderer.invoke("offline:sync-register", username, password, serverUrl),
  syncTest: (serverUrl) => ipcRenderer.invoke("offline:sync-test", serverUrl),
  syncDisconnect: () => ipcRenderer.invoke("offline:sync-disconnect"),
  syncSettings: (next) => ipcRenderer.invoke("offline:sync-settings", next),
  licenseStatus: () => ipcRenderer.invoke("offline:license-status"),
  licenseActivate: (key) => ipcRenderer.invoke("offline:license-activate", key),
  licenseOpenDataFolder: () => ipcRenderer.invoke("offline:license-open-data-folder"),
});
