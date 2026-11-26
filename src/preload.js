"use strict";
const { contextBridge, ipcRenderer } = require("electron");

// The only desktop features the page gets: saving exports and opening folders.
contextBridge.exposeInMainWorld("desktop", {
  saveExport: (format, proxies) => ipcRenderer.invoke("export", { format, proxies }),
  showInFolder: (file) => ipcRenderer.invoke("show-in-folder", file),
  openDataFolder: () => ipcRenderer.invoke("open-data-folder"),
});
