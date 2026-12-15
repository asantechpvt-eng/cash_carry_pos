const { contextBridge, ipcRenderer } = require("electron");

// Only the first-run / role screens use this bridge. The POS itself
// runs with no preload and no Node access.
contextBridge.exposeInMainWorld("offlineSetup", {
  chooseRole: (role) => ipcRenderer.invoke("offline:choose-role", role),
});
