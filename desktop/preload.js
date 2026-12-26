"use strict";
// The only bridge between the window and the computer: a handful of file actions.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("vaultFS", {
  info: () => ipcRenderer.invoke("vault:info"),
  read: () => ipcRenderer.invoke("vault:read"),            // Uint8Array | null
  write: bytes => ipcRenderer.invoke("vault:write", bytes),
  showInFolder: () => ipcRenderer.invoke("vault:showInFolder"),
  saveBackup: () => ipcRenderer.invoke("vault:saveBackup"),
  pickFile: purpose => ipcRenderer.invoke("vault:pickFile", purpose),
  moveTo: () => ipcRenderer.invoke("vault:moveTo"),
  fallbacks: () => ipcRenderer.invoke("vault:fallbacks"),
  pickXlsx: () => ipcRenderer.invoke("money:pickXlsx"),
  exportXlsx: spec => ipcRenderer.invoke("money:exportXlsx", spec),
  savePdf: (html, name) => ipcRenderer.invoke("doc:pdf", { html, name }),
  onLock: fn => ipcRenderer.on("vault:lock", () => fn()),
});
contextBridge.exposeInMainWorld("oneDrive", {
  signIn: () => ipcRenderer.invoke("od:signin"),
  signOut: () => ipcRenderer.invoke("od:signout"),
  status: () => ipcRenderer.invoke("od:status"),
  req: r => ipcRenderer.invoke("od:req", r),               // { method, url, body, type } -> { status, body }
});
