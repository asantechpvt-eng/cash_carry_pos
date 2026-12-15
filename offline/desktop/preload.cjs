const { contextBridge, ipcRenderer } = require("electron");

// Only the first-run / role / startup-error screens use this bridge.
// The POS itself runs with no preload and no Node access.
contextBridge.exposeInMainWorld("offlineSetup", {
  chooseRole: (role) => ipcRenderer.invoke("offline:choose-role", role),
  retry: () => ipcRenderer.invoke("offline:retry"),
  openLog: () => ipcRenderer.invoke("offline:open-log"),
});
