"use strict";
// My Vault — main process.
// Owns the window and the one encrypted file on disk. All encryption/decryption
// happens in the window (renderer); this process only ever sees ciphertext.
const { app, BrowserWindow, ipcMain, dialog, shell, session, powerMonitor, Menu } = require("electron");
const path = require("path");
const fs = require("fs");

if (!app.requestSingleInstanceLock()) { app.quit(); }

const SETTINGS = () => path.join(app.getPath("userData"), "settings.json");
const DEFAULT_VAULT = () => path.join(app.getPath("documents"), "My Vault", "My Diary.vault");

function readSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS(), "utf8")); } catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(SETTINGS()), { recursive: true });
  fs.writeFileSync(SETTINGS(), JSON.stringify(s, null, 2));
}
function vaultPath() { return readSettings().vaultPath || DEFAULT_VAULT(); }

// Write safely: write a temp file, keep the previous version as .bak, then swap in.
// OneDrive (and antivirus) briefly lock files while syncing, so retry instead of failing.
function retry(fn, tries = 12) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (e) {
      if (i >= tries || !/EBUSY|EPERM|EACCES|UNKNOWN|EIO/.test(e.code || "")) throw e;
      const until = Date.now() + 150 * (i + 1); while (Date.now() < until) {}
    }
  }
}
const isVault = b => b && b.length > 12 && b.subarray(0, 8).toString("latin1") === "MYVAULT2";
function atomicWrite(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  retry(() => {
    const fd = fs.openSync(tmp, "w");
    try { fs.writeSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  });
  // Only replace the backup with a copy that's a complete, readable vault.
  try { if (fs.existsSync(file) && isVault(retry(() => fs.readFileSync(file)))) retry(() => fs.copyFileSync(file, file + ".bak")); } catch {}
  retry(() => fs.renameSync(tmp, file));
}

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 720, minHeight: 500,
    title: "My Vault",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: "#f6f3ee",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      devTools: !app.isPackaged,
    },
  });
  win.loadFile(path.join(__dirname, "app", "index.html"));

  // Never navigate away or open other windows; send links to the real browser instead.
  win.webContents.on("will-navigate", e => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // Spell-check suggestions on right-click, plus copy/paste.
  win.webContents.on("context-menu", (_e, p) => {
    const items = [];
    for (const s of p.dictionarySuggestions || []) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
    if (p.misspelledWord) {
      items.push({ label: "Add to dictionary", click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
      items.push({ type: "separator" });
    }
    if (p.isEditable) items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" });
    else if (p.selectionText) items.push({ role: "copy" });
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}

app.whenReady().then(() => {
  // Block every network request. The app only loads its own local files.
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const ok = /^(file|devtools|blob|data|chrome-extension):/i.test(details.url);
    cb({ cancel: !ok });
  });
  // Spell-check uses the Windows built-in dictionary; never download dictionaries from the internet.
  session.defaultSession.setSpellCheckerDictionaryDownloadURL("http://download.invalid/");
  // Deny camera, microphone, location, notifications, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === "clipboard-sanitized-write"));

  // Lock the vault when Windows locks or the computer sleeps.
  const lock = () => win && win.webContents.send("vault:lock");
  powerMonitor.on("lock-screen", lock);
  powerMonitor.on("suspend", lock);

  createWindow();
});
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on("window-all-closed", () => app.quit());

// ---------- File operations exposed to the window ----------
ipcMain.handle("vault:info", () => {
  const p = vaultPath();
  return { path: p, exists: fs.existsSync(p), isDefault: p === DEFAULT_VAULT() };
});
ipcMain.handle("vault:read", () => {
  const p = vaultPath();
  return fs.existsSync(p) ? retry(() => fs.readFileSync(p)) : null;
});
// Other copies to try if the main file won't open: the backup, and a save that didn't finish being renamed.
ipcMain.handle("vault:fallbacks", () => {
  const p = vaultPath(), out = [];
  for (const [name, f] of [["backup", p + ".bak"], ["unfinished save", p + ".tmp"]]) {
    try { if (fs.existsSync(f)) { const b = retry(() => fs.readFileSync(f)); if (isVault(b)) out.push({ name, data: b, mtime: fs.statSync(f).mtimeMs }); } } catch {}
  }
  return out.sort((a, b) => b.mtime - a.mtime);
});
ipcMain.handle("vault:write", (_e, data) => {
  atomicWrite(vaultPath(), Buffer.from(data));
  return true;
});
ipcMain.handle("vault:showInFolder", () => { shell.showItemInFolder(vaultPath()); });

ipcMain.handle("vault:saveBackup", async () => {
  const src = vaultPath();
  if (!fs.existsSync(src)) return { ok: false, error: "Nothing to back up yet." };
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const r = await dialog.showSaveDialog(win, {
    title: "Save a backup copy of your vault",
    defaultPath: path.join(app.getPath("documents"), `My Diary backup ${stamp}.vault`),
    filters: [{ name: "Vault file", extensions: ["vault"] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  if (path.resolve(r.filePath) === path.resolve(src)) return { ok: false, error: "Choose a different file than the vault itself." };
  fs.copyFileSync(src, r.filePath);
  return { ok: true, path: r.filePath };
});

// Pick a file (backup to restore, or an old browser-version backup to import). Returns its bytes.
ipcMain.handle("vault:pickFile", async (_e, purpose) => {
  const r = await dialog.showOpenDialog(win, {
    title: purpose === "import" ? "Choose a backup from the browser version" : "Choose a vault backup to restore",
    properties: ["openFile"],
    filters: [{ name: "Vault file", extensions: ["vault", "json"] }, { name: "All files", extensions: ["*"] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return { name: path.basename(r.filePaths[0]), data: fs.readFileSync(r.filePaths[0]) };
});

// Move the vault to a new location the user chooses (e.g. a USB stick or synced folder).
ipcMain.handle("vault:moveTo", async () => {
  const cur = vaultPath();
  const r = await dialog.showSaveDialog(win, {
    title: "Choose where to keep your vault file",
    defaultPath: cur,
    filters: [{ name: "Vault file", extensions: ["vault"] }],
  });
  if (r.canceled || !r.filePath || path.resolve(r.filePath) === path.resolve(cur)) return { ok: false };
  if (fs.existsSync(cur)) atomicWrite(r.filePath, fs.readFileSync(cur));
  const s = readSettings(); s.vaultPath = r.filePath; writeSettings(s);
  return { ok: true, path: r.filePath, note: fs.existsSync(cur) ? `The old file is still at ${cur}. You can delete it once you've checked the new one opens.` : "" };
});

// ---------- Money: read a budget spreadsheet (.xlsx) chosen by the user ----------
// Returns plain cell data only (values, formulas, cached results); the window maps it into the vault.
ipcMain.handle("money:pickXlsx", async () => {
  const r = await dialog.showOpenDialog(win, {
    title: "Choose your budget spreadsheet",
    properties: ["openFile"],
    filters: [{ name: "Excel workbook", extensions: ["xlsx"] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(r.filePaths[0]);
  const sheets = wb.worksheets.map(ws => {
    const cells = {};
    ws.eachRow({ includeEmpty: false }, row => row.eachCell({ includeEmpty: false }, c => {
      let v = c.value, f = null, res = null;
      if (v && typeof v === "object") {
        if ("formula" in v || "sharedFormula" in v) { f = v.formula || v.sharedFormula || null; res = v.result ?? null; v = null; }
        else if ("richText" in v) v = v.richText.map(t => t.text).join("");
        else if ("text" in v) v = v.text;
        else if (v instanceof Date) v = v.toISOString();
        else v = String(v);
      }
      if (res && typeof res === "object") res = res.error ? null : (res.result ?? null);
      cells[c.address] = { v, f, r: res };
    }));
    return { name: ws.name, cells };
  });
  return { name: require("path").basename(r.filePaths[0]), sheets };
});

// ---------- Money: write an Excel workbook from a plain description built by the window ----------
// spec = { name, sheets: [{ name, widths: [..], rows: [[cell|null,...]] }] }, cell = { v, f, b, i, fmt, muted, wrap, size }
ipcMain.handle("money:exportXlsx", async (_e, spec) => {
  const r = await dialog.showSaveDialog(win, {
    title: "Save your budget as an Excel file",
    defaultPath: path.join(app.getPath("documents"), spec.name || "My Budget.xlsx"),
    filters: [{ name: "Excel workbook", extensions: ["xlsx"] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "My Vault";
  const FMT = { money: '"$"#,##0.00;[Red]-"$"#,##0.00', money0: '"$"#,##0;[Red]-"$"#,##0', pct: "0.0%", int: "0" };
  for (const sh of spec.sheets) {
    const ws = wb.addWorksheet(String(sh.name).replace(/[\\/?*[\]:]/g, "-").slice(0, 31));
    (sh.widths || []).forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    sh.rows.forEach((row, ri) => (row || []).forEach((c, ci) => {
      if (c == null) return;
      const cell = ws.getCell(ri + 1, ci + 1);
      cell.value = c.f ? { formula: c.f, result: c.v } : c.v;
      if (c.fmt) cell.numFmt = FMT[c.fmt] || c.fmt;
      const font = {};
      if (c.b) font.bold = true;
      if (c.i) font.italic = true;
      if (c.size) font.size = c.size;
      if (c.muted) font.color = { argb: "FF8A857C" };
      if (c.input) font.color = { argb: "FF1F4E9E" };
      if (Object.keys(font).length) cell.font = font;
      if (c.wrap) cell.alignment = { wrapText: true, vertical: "top" };
    }));
    if (sh.freeze) ws.views = [{ state: "frozen", xSplit: sh.freeze[0], ySplit: sh.freeze[1] }];
  }
  await wb.xlsx.writeFile(r.filePath);
  return { ok: true, path: r.filePath };
});

// ---------- Save entries as PDF ----------
// The window sends a self-contained HTML page (photos embedded). It's rendered in a hidden,
// sandboxed window that can't reach the network, then turned into a PDF.
ipcMain.handle("doc:pdf", async (_e, { html, name }) => {
  const r = await dialog.showSaveDialog(win, {
    title: "Save as PDF",
    defaultPath: path.join(app.getPath("documents"), (name || "My Vault").replace(/[\\/:*?"<>|]+/g, "").slice(0, 80) + ".pdf"),
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  const target = r.filePath;
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  w.webContents.on("will-navigate", e => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  try {
    await w.loadURL("about:blank");
    await w.webContents.executeJavaScript(`document.open(); document.write(${JSON.stringify(html)}); document.close();
      Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))).then(() => true)`);
    const pdf = await w.webContents.printToPDF({ pageSize: "Letter", printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
    fs.writeFileSync(target, pdf);
    return { ok: true, path: target };
  } finally {
    w.destroy();
  }
});
