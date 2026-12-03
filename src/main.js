"use strict";
const { app, BrowserWindow, protocol, ipcMain, dialog, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { Catalog } = require("./catalog");
const { Collection, HttpError } = require("./collection");

const STATIC = path.join(__dirname, "..", "static");
const ICON = path.join(__dirname, "..", "build", "icon.png");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png" };

// The UI is served from app://mtg/ - a private in-app origin, no web server or port involved.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// MTG_DATA_DIR lets you run a second copy on test data (development only)
if (process.env.MTG_DATA_DIR) app.setPath("userData", process.env.MTG_DATA_DIR);

// One window only: two copies writing the same database would be asking for trouble.
if (!app.requestSingleInstanceLock()) app.quit();

let win, collection, catalog;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

async function handleRequest(req) {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) {
    let body = {};
    if (req.method === "POST" || req.method === "PATCH") body = await req.json().catch(() => ({}));
    try {
      return json(collection.handle(req.method, url.pathname, url.searchParams, body));
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: `Unexpected error: ${e.message}` }, 500);
    }
  }
  const file = path.normalize(path.join(STATIC, url.pathname === "/" ? "index.html" : url.pathname));
  if (!file.startsWith(STATIC + path.sep)) return new Response("Not found", { status: 404 });
  try {
    const data = await fs.promises.readFile(file);
    // no-store: after an app update the new UI files must be used, never a cached copy
    return new Response(data, { headers: { "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-store" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 760, minHeight: 500,
    title: "MTG Collection",
    icon: fs.existsSync(ICON) ? ICON : undefined,
    backgroundColor: "#0a0d12",
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  // links to websites open in the normal browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("app://")) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
  win.loadURL("app://mtg/index.html");
}

ipcMain.handle("export", async (_e, { format, proxies, minPrice, currency }) => {
  const { filename, text } = collection.exportAs(format, proxies, minPrice, currency);
  const ext = path.extname(filename).slice(1);
  const res = await dialog.showSaveDialog(win, {
    title: "Export collection",
    defaultPath: path.join(app.getPath("downloads"), filename),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (res.canceled || !res.filePath) return { saved: null };
  await fs.promises.writeFile(res.filePath, text, "utf8");
  return { saved: res.filePath };
});
ipcMain.handle("show-in-folder", (_e, p) => shell.showItemInFolder(p));
ipcMain.handle("open-data-folder", () => shell.openPath(app.getPath("userData")));

app.on("second-instance", () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  // Your data lives in the per-user app folder (Linux: ~/.config/MTG Collection),
  // so updating or moving the app never touches it.
  const dataDir = app.getPath("userData");
  fs.mkdirSync(dataDir, { recursive: true });
  catalog = new Catalog(path.join(dataDir, "scryfall.db"));
  collection = new Collection(path.join(dataDir, "collection.db"), catalog);
  catalog.onUpdated = () => { collection.syncPrices(); collection.history.snapshot(); };
  try { collection.history.snapshot(); } catch (e) { console.error(e); } // today's prices into the price history
  collection.history.fillNewCardsSoon(10000); // cards added since the history import (from the saved files)
  if (!catalog.usable()) catalog.startUpdate(); // first start: fetch the card database once
  else if (catalog.needsRefresh) catalog.startUpdate(true); // card data from an older app version

  protocol.handle("app", handleRequest);
  createWindow();
});

app.on("window-all-closed", () => app.quit());
