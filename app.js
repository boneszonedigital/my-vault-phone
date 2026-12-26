"use strict";
(() => {
/* ==========================================================================
   My Vault (sync edition)

   Security model
   - A random 256-bit "data key" encrypts every entry and photo (AES-256-GCM).
   - Your password (PBKDF2-SHA256, 600,000 rounds) makes a second key that locks
     the data key. Only the locked data key is stored (on this device and in
     OneDrive, in meta.json). Changing your password re-locks the data key;
     nothing else has to be re-encrypted.
   - Everything is encrypted on this device before it is saved or uploaded.
     OneDrive only ever receives scrambled files. Your password never leaves
     this device.

   OneDrive layout (inside the app's own folder: OneDrive › Apps › My Vault)
     meta.json            locked data key + password settings (no content)
     items/<id>.json      one encrypted entry each
     photos/<id>.bin      one encrypted photo each
   ========================================================================== */

const ITER = 600000;
const AUTOLOCK_MS = 10 * 60 * 1000;
const HIDDEN_LOCK_MS = 60 * 1000;          // lock if the app is in the background for over a minute
const PHOTO_MAX_EDGE = 2000;
const MOODS = ["😄","🙂","😐","😔","😢","😠","😴","🤒","🥰","🤩"];
const SCOPES = ["Files.ReadWrite.AppFolder"];
const GRAPH = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
const GRAPH_ITEM = "https://graph.microsoft.com/v1.0/me/drive/items/";
const TEST = location.hostname === "localhost" && !!localStorage.getItem("__test_token"); // automated tests only

const $ = id => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => { let s = ""; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const sleep = ms => new Promise(r => setTimeout(r, ms));
function toast(msg, ms = 3500) { const t = $("toast"); t.textContent = msg; t.classList.remove("hidden"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), ms); }
function show(screen) { for (const s of ["setup", "lock", "app"]) $(s).classList.toggle("hidden", s !== screen); }

if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

/* ---------------- Crypto ---------------- */
async function passwordKey(password, salt, iter = ITER) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function aesEncrypt(key, bytes, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const p = { name: "AES-GCM", iv }; if (aad) p.additionalData = enc.encode(aad);
  return { iv, ct: new Uint8Array(await crypto.subtle.encrypt(p, key, bytes)) };
}
async function aesDecrypt(key, iv, ct, aad) {
  const p = { name: "AES-GCM", iv }; if (aad) p.additionalData = enc.encode(aad);
  return new Uint8Array(await crypto.subtle.decrypt(p, key, ct));
}
const importDataKey = raw => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

async function makeMeta(password, dataKeyRaw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await passwordKey(password, salt);
  const w = await aesEncrypt(kek, dataKeyRaw, "my-vault-data-key");
  return { app: "my-vault-sync", v: 1, iter: ITER, salt: b64(salt), wiv: b64(w.iv), wkey: b64(w.ct), changed: Date.now() };
}
// Returns the raw data key, or throws "BAD_PASSWORD".
async function unlockMeta(meta, password) {
  const kek = await passwordKey(password, unb64(meta.salt), meta.iter || ITER);
  try { return await aesDecrypt(kek, unb64(meta.wiv), unb64(meta.wkey), "my-vault-data-key"); }
  catch { throw new Error("BAD_PASSWORD"); }
}

/* ---------------- Local database (IndexedDB, encrypted records only) ---------------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open("my-vault-sync", 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("kv");
      d.createObjectStore("items", { keyPath: "id" });
      d.createObjectStore("photos", { keyPath: "id" });
      d.createObjectStore("pdel", { keyPath: "id" });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    let out; const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const dbGet = (store, key) => tx(store, "readonly", s => s.get(key));
const dbAll = store => tx(store, "readonly", s => s.getAll());
const dbPut = (store, val, key) => tx(store, "readwrite", s => key === undefined ? s.put(val) : s.put(val, key));
const dbDel = (store, key) => tx(store, "readwrite", s => s.delete(key));

/* ---------------- Session state (memory only, while unlocked) ---------------- */
let K = null;          // { key: CryptoKey, raw: Uint8Array }
let items = new Map(); // id -> decrypted entry (including deleted "tombstones")
let section = "today", currentId = null;
const localOnly = () => localStorage.getItem("localOnly") === "1";   // vault lives only on this phone (no OneDrive yet)
const needsConnect = () => localOnly() || (typeof signedIn === "function" && !signedIn());
const urlCache = new Map();

/* ---------------- Microsoft sign-in ---------------- */
let msalApp = null, account = null;
const clientId = () => localStorage.getItem("clientId") || window.MY_VAULT_CLIENT_ID || "";
async function initMsal() {
  if (TEST || !clientId() || !window.msal) return;
  const base = location.origin + location.pathname.replace(/[^/]*$/, "");
  msalApp = new msal.PublicClientApplication({
    auth: { clientId: clientId(), authority: "https://login.microsoftonline.com/consumers", redirectUri: base + "redirect.html", postLogoutRedirectUri: base },
    cache: { cacheLocation: "localStorage" },
  });
  await msalApp.initialize();
  try {
    const r = await msalApp.handleRedirectPromise();
    if (r && r.account) msalApp.setActiveAccount(r.account);
  } catch (e) { sessionStorage.setItem("authError", e.errorMessage || e.message || String(e)); }
  account = msalApp.getActiveAccount() || msalApp.getAllAccounts()[0] || null;
  if (account) msalApp.setActiveAccount(account);
}
const signedIn = () => TEST ? localStorage.getItem("__test_connected") === "1" : !!account;
async function signIn() {
  if (TEST) { localStorage.setItem("__test_connected", "1"); location.reload(); return; }
  await msalApp.loginRedirect({ scopes: SCOPES, prompt: "select_account" });
}
class NeedsSignIn extends Error {}
async function token() {
  if (TEST) return localStorage.getItem("__test_token");
  if (!msalApp || !account) throw new NeedsSignIn("Not connected");
  try { return (await msalApp.acquireTokenSilent({ scopes: SCOPES, account })).accessToken; }
  catch (e) {
    if (e instanceof msal.InteractionRequiredAuthError || /interaction_required|login_required|consent_required|no_tokens_found/i.test(e.errorCode || "")) throw new NeedsSignIn(e.message);
    throw e;
  }
}

/* ---------------- OneDrive (Microsoft Graph) ---------------- */
async function graph(url, opts = {}, tries = 0) {
  const t = await token();
  const headers = { Authorization: "Bearer " + t, ...(opts.headers || {}) };
  let r;
  try { r = await fetch(url, { ...opts, headers }); }
  catch (e) { if (tries < 2) { await sleep(1500 * (tries + 1)); return graph(url, opts, tries + 1); } throw e; }
  if ((r.status === 429 || r.status >= 500) && tries < 4) {
    await sleep((parseInt(r.headers.get("Retry-After")) || 2 ** tries) * 1000);
    return graph(url, opts, tries + 1);
  }
  if (r.status === 401 && tries < 1) return graph(url, opts, tries + 1);
  if (r.status === 401) throw new NeedsSignIn("Unauthorized");
  return r;
}
const pathUrl = p => `${GRAPH}:/${p.split("/").map(encodeURIComponent).join("/")}`;
// Downloads: Microsoft answers "/content" with a redirect that phone browsers refuse, so use the
// item's own pre-signed download link ("@microsoft.graph.downloadUrl") instead.
const DLU = "@microsoft.graph.downloadUrl";
async function fetchDownload(info) {
  let url = info && info[DLU];
  if (!url) { const m = await graph(GRAPH_ITEM + info.id); if (!m.ok) throw new Error("OneDrive error " + m.status); url = (await m.json())[DLU]; }
  if (!url) throw new Error("OneDrive gave no download link");
  let r;
  for (let t = 0; ; t++) {
    try { r = await fetch(url); } catch (e) { if (t < 2) { await sleep(1500 * (t + 1)); continue; } throw e; }
    if (r.status >= 500 && t < 3) { await sleep(1000 * (t + 1)); continue; }
    break;
  }
  if (!r.ok) throw new Error("OneDrive download error " + r.status);
  return new Uint8Array(await r.arrayBuffer());
}
async function odGetJSON(path) {             // -> { etag, data } | null
  const m = await graph(pathUrl(path));
  if (m.status === 404) return null;
  if (!m.ok) throw new Error("OneDrive error " + m.status);
  const info = await m.json();
  return { etag: info.eTag, data: JSON.parse(dec.decode(await fetchDownload(info))) };
}
async function odPut(path, body, type) {      // -> eTag
  const r = await graph(pathUrl(path) + ":/content", { method: "PUT", headers: { "Content-Type": type }, body });
  if (!r.ok) throw new Error("OneDrive upload error " + r.status);
  return (await r.json()).eTag;
}
async function odList(folder) {               // -> [{ id, name, eTag }]
  let url = pathUrl(folder) + ":/children?$top=999";
  const out = [];
  while (url) {
    const r = await graph(url);
    if (r.status === 404) return out;
    if (!r.ok) throw new Error("OneDrive list error " + r.status);
    const j = await r.json();
    out.push(...j.value);
    url = j["@odata.nextLink"] || null;
  }
  return out;
}
const odDownload = f => fetchDownload(f);
async function odDelete(path) {
  const r = await graph(pathUrl(path), { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw new Error("OneDrive delete error " + r.status);
}

/* ---------------- Records: encrypt/store entries and photos ---------------- */
async function saveItem(it) {                 // encrypt + store locally, mark for upload
  const { iv, ct } = await aesEncrypt(K.key, enc.encode(JSON.stringify(it)), "item:" + it.id);
  const prev = await dbGet("items", it.id);
  await dbPut("items", { id: it.id, iv, ct, etag: prev ? prev.etag : null, dirty: 1, ver: (prev?.ver || 0) + 1 });
}
const decryptItemRec = async (rec) => JSON.parse(dec.decode(await aesDecrypt(K.key, rec.iv, rec.ct, "item:" + rec.id)));

let saveTimers = new Map();
function saveSoon(it) {
  $("save-status").textContent = "Saving…";
  clearTimeout(saveTimers.get(it.id));
  saveTimers.set(it.id, setTimeout(async () => {
    saveTimers.delete(it.id);
    try { await saveItem(it); if (!saveTimers.size) $("save-status").textContent = "Saved on this device"; scheduleSync(4000); }
    catch (e) { $("save-status").textContent = "⚠ Couldn't save: " + e.message; }
  }, 500));
}
async function flushSaves() {
  const pending = [...saveTimers.keys()];
  for (const id of pending) { clearTimeout(saveTimers.get(id)); saveTimers.delete(id); const it = items.get(id); if (it) await saveItem(it); }
}

async function photoURL(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  let rec = await dbGet("photos", id);
  if (!rec || !rec.ct) {                       // not on this device yet: fetch from OneDrive
    const bytes = await graphPhoto(id);
    rec = { id, iv: bytes.slice(0, 12), ct: bytes.slice(12), dirty: 0 };
    await dbPut("photos", rec);
  }
  const plain = await aesDecrypt(K.key, rec.iv, rec.ct, "photo:" + id);
  const url = URL.createObjectURL(new Blob([plain], { type: "image/jpeg" }));
  urlCache.set(id, url);
  return url;
}
async function graphPhoto(id) {
  if (!navigator.onLine || !signedIn()) throw new Error("offline");
  const m = await graph(pathUrl(`photos/${id}.bin`));
  if (!m.ok) throw new Error("missing");
  return fetchDownload(await m.json());
}
function referencedPhotos() {
  const s = new Set();
  for (const it of items.values()) if (!it.deleted) for (const p of it.photos || []) s.add(p.id);
  return s;
}
// After the user removes photos: delete unreferenced copies here and queue removal from OneDrive.
async function dropUnreferenced(ids) {
  const used = referencedPhotos();
  for (const id of ids) if (!used.has(id)) {
    await dbDel("photos", id); await dbPut("pdel", { id });
    const u = urlCache.get(id); if (u) { URL.revokeObjectURL(u); urlCache.delete(id); }
  }
}

/* ---------------- Sync ---------------- */
let syncing = null, syncAgain = false, syncTimer = null, lastSync = 0, syncState = "idle";
function scheduleSync(ms = 3000) { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(), ms); }
function setSync(state, text) {
  syncState = state;
  const os = $("od-state");
  if (os) { os.classList.toggle("hidden", needsConnect()); os.textContent = "☁️ Connected to OneDrive · " + text.replace(/^☁\s*/, ""); }
  const p = $("sync-pill"); p.textContent = text; p.className = "sync-pill " + (state === "ok" ? "ok" : state === "warn" ? "warn" : "");
}
function syncLabel() {
  if (!lastSync) return;
  setSync("ok", "☁ Synced " + new Date(lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
}
async function sync() {
  if (!K) return;
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    try {
      if (localOnly()) return setSync("idle", "📱 Saved on this phone (encrypted)");
      if (!navigator.onLine) return setSync("idle", "📴 Offline: changes are saved on this device");
      if (!signedIn()) return setSync("warn", "⚠ Tap to reconnect OneDrive");
      setSync("busy", "☁ Syncing…");
      await flushSaves();
      const changed = await syncOnce();
      lastSync = Date.now(); syncLabel();
      if (changed && document.body.classList.contains("planner-mode")) window.VaultPlanner.show(section);
      if (changed) { renderList(); const it = cur(); if (it && changed.has(it.id) && !saveTimers.has(it.id)) renderEditor(); else if (!it && currentId) { currentId = null; renderEditor(); } }
    } catch (e) {
      if (e instanceof NeedsSignIn) setSync("warn", "⚠ Tap to reconnect OneDrive");
      else setSync("warn", "⚠ Sync problem (" + String(e && e.message || e).slice(0, 60) + "). Tap to retry");
      console.warn("sync failed", e);
    } finally {
      syncing = null;
      if (syncAgain) { syncAgain = false; scheduleSync(500); }
    }
  })();
  return syncing;
}
async function syncOnce() {
  const changed = new Set();
  // 1. Password settings (meta.json)
  const localMeta = await dbGet("kv", "meta");
  const metaEtag = await dbGet("kv", "metaEtag");
  const remote = await odGetJSON("meta.json");
  if (!remote) {                                  // folder was emptied: restore everything from this device
    const et = await odPut("meta.json", JSON.stringify(localMeta), "application/json");
    await dbPut("kv", et, "metaEtag");
    for (const r of await dbAll("items")) { r.dirty = 1; r.etag = null; await dbPut("items", r); }
    for (const r of await dbAll("photos")) if (r.ct) { r.dirty = 1; await dbPut("photos", r); }
  } else if (remote.etag !== metaEtag) {
    if (remote.data.wkey !== localMeta.wkey) {
      if ((localMeta.changed || 0) > (remote.data.changed || 0)) {   // our password change is newer
        await dbPut("kv", await odPut("meta.json", JSON.stringify(localMeta), "application/json"), "metaEtag");
      } else {                                    // password was changed on another device
        await dbPut("kv", remote.data, "meta"); await dbPut("kv", remote.etag, "metaEtag");
        toast("Your password was changed on another device. Use the new password next time you unlock.", 7000);
      }
    } else await dbPut("kv", remote.etag, "metaEtag");
  }

  // 2. Download entries changed elsewhere
  for (const f of await odList("items")) {
    if (!f.name.endsWith(".json")) continue;
    const id = f.name.slice(0, -5);
    const rec = await dbGet("items", id);
    if (rec && rec.etag === f.eTag) continue;
    const raw = JSON.parse(dec.decode(await odDownload(f)));
    const rrec = { id, iv: unb64(raw.iv), ct: unb64(raw.ct) };
    let r;
    try { r = await decryptItemRec(rrec); } catch { console.warn("skipping unreadable entry", id); continue; }
    const l = items.get(id);
    const fresh = await dbGet("items", id);    // re-read: the user may have typed meanwhile
    if (!l || r.updated > l.updated || (r.updated === l.updated && !(fresh && fresh.dirty))) {
      if (saveTimers.has(id)) continue;          // being edited right now; next sync settles it
      await dbPut("items", { ...rrec, etag: f.eTag, dirty: 0, ver: (fresh?.ver || 0) + 1 });
      items.set(id, r); changed.add(id);
    } else {
      fresh.etag = f.eTag; fresh.dirty = 1; await dbPut("items", fresh);   // ours is newer: upload it
    }
  }

  // 3. Upload photos first (so other devices never see an entry whose photo isn't there yet)
  for (const p of await dbAll("photos")) {
    if (!p.dirty || !p.ct) continue;
    const body = new Uint8Array(12 + p.ct.length); body.set(p.iv, 0); body.set(p.ct, 12);
    await odPut(`photos/${p.id}.bin`, body, "application/octet-stream");
    const now = await dbGet("photos", p.id); if (now) { now.dirty = 0; await dbPut("photos", now); }
  }
  // 4. Upload entries changed here
  for (const rec of await dbAll("items")) {
    if (!rec.dirty) continue;
    const etag = await odPut(`items/${rec.id}.json`, JSON.stringify({ v: 1, iv: b64(rec.iv), ct: b64(rec.ct) }), "application/json");
    const now = await dbGet("items", rec.id);
    if (now) { now.etag = etag; if (now.ver === rec.ver) now.dirty = 0; await dbPut("items", now); }
  }
  // 5. Remove photos deleted here from OneDrive
  const used = referencedPhotos();
  for (const d of await dbAll("pdel")) {
    if (!used.has(d.id)) await odDelete(`photos/${d.id}.bin`);
    await dbDel("pdel", d.id);
  }
  // 6. Tidy: drop local copies of photos no entry uses any more (removed on another device)
  for (const p of await dbAll("photos")) if (!p.dirty && !used.has(p.id)) await dbDel("photos", p.id);
  // 7. Fetch photos for offline viewing (in the background)
  prefetchPhotos(used);
  return changed;
}
let prefetching = false;
async function prefetchPhotos(used) {
  if (prefetching) return; prefetching = true;
  try {
    for (const id of used) {
      if (!K) break;
      const rec = await dbGet("photos", id);
      if (rec && rec.ct) continue;
      try { const bytes = await graphPhoto(id); await dbPut("photos", { id, iv: bytes.slice(0, 12), ct: bytes.slice(12), dirty: 0 }); } catch {}
    }
  } finally { prefetching = false; }
}
$("sync-pill").onclick = () => { if (/reconnect/i.test($("sync-pill").textContent)) reconnect(); else sync(); };
$("sync-btn").onclick = () => { closeMore(); sync(); };
async function reconnect() {
  if (!confirm("Reconnect to OneDrive? You'll sign in with Microsoft, then unlock the vault again.")) return;
  await flushSaves();
  if (TEST) return signIn();
  if (!msalApp) await initMsal();
  try { await flushSaves(); } catch {}
  await msalApp.acquireTokenRedirect({ scopes: SCOPES, account: account || undefined });
}
window.addEventListener("online", () => scheduleSync(1000));
window.addEventListener("offline", () => K && setSync("idle", "📴 Offline: changes are saved on this device"));
setInterval(() => { if (K && document.visibilityState === "visible") sync(); }, 90 * 1000);

/* ---------------- Start-up & setup ---------------- */
async function start() {
  await initMsal();
  const meta = await dbGet("kv", "meta");
  if (meta) return showLock();
  show("setup");
  if (localOnly()) { for (const s of ["st-client", "st-connect", "st-wait", "st-join"]) $(s).classList.add("hidden"); $("st-create").classList.remove("hidden"); $("new-pw1").focus(); return; }
  for (const s of ["st-client", "st-connect", "st-wait", "st-join", "st-create"]) $(s).classList.add("hidden");
  if (!TEST && !clientId()) return $("st-client").classList.remove("hidden");
  if (!signedIn()) {
    $("st-connect").classList.remove("hidden");
    const ae = sessionStorage.getItem("authError"); if (ae) { $("connect-err").textContent = "Sign-in didn't finish: " + ae; sessionStorage.removeItem("authError"); }
    return;
  }
  $("st-wait").classList.remove("hidden");
  try {
    const remote = await odGetJSON("meta.json");
    $("st-wait").classList.add("hidden");
    if (remote) { setupRemote = remote; $("st-join").classList.remove("hidden"); $("join-pw").focus(); }
    else { $("st-create").classList.remove("hidden"); $("new-pw1").focus(); }
  } catch (e) {
    $("wait-msg").innerHTML = "";
    $("wait-msg").append("Couldn't reach OneDrive (" + (e.message || e) + "). Check your internet connection. ");
    const b = document.createElement("button"); b.textContent = "Try again"; b.onclick = start; $("wait-msg").append(b);
    if (e instanceof NeedsSignIn) { $("st-wait").classList.add("hidden"); $("st-connect").classList.remove("hidden"); }
  }
}
let setupRemote = null;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
$("client-save").onclick = () => {
  const v = $("client-id").value.trim();
  if (!GUID.test(v)) return $("client-err").textContent = "That doesn't look right. It should look like 1a2b3c4d-1234-5678-9abc-1234567890ab.";
  localStorage.setItem("clientId", v); location.reload();
};
$("local-btn").onclick = () => { localStorage.setItem("localOnly", "1"); start(); };
if ($("change-client")) $("change-client").onclick = () => { localStorage.removeItem("clientId"); location.reload(); };
$("connect-btn").onclick = async () => {
  $("connect-btn").disabled = true;
  try { await signIn(); } catch (e) { $("connect-err").textContent = e.errorMessage || e.message; $("connect-btn").disabled = false; }
};

$("st-join").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("join-btn"); btn.disabled = true; btn.textContent = "Unlocking…"; $("join-err").textContent = "";
  try {
    const raw = await unlockMeta(setupRemote.data, $("join-pw").value);
    await dbPut("kv", setupRemote.data, "meta"); await dbPut("kv", setupRemote.etag, "metaEtag");
    await enterApp(raw);
    toast("Downloading your vault…");
  } catch (ex) {
    $("join-err").textContent = ex.message === "BAD_PASSWORD" ? "Wrong password." : "Something went wrong: " + ex.message;
  } finally { btn.disabled = false; btn.textContent = "Unlock"; }
});
$("st-create").addEventListener("submit", async e => {
  e.preventDefault();
  const pw = $("new-pw1").value, err = $("create-err"), btn = $("create-btn");
  if (pw.length < 8) return err.textContent = "Use at least 8 characters.";
  if (pw !== $("new-pw2").value) return err.textContent = "Passwords don't match.";
  btn.disabled = true; btn.textContent = "Creating…"; err.textContent = "";
  try {
    if (!localOnly() && await odGetJSON("meta.json")) { location.reload(); return; }  // created on another device meanwhile
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const meta = await makeMeta(pw, raw);
    if (!localOnly()) await dbPut("kv", await odPut("meta.json", JSON.stringify(meta), "application/json"), "metaEtag");
    await dbPut("kv", meta, "meta");
    await enterApp(raw);
  } catch (ex) { err.textContent = "Couldn't create the vault: " + ex.message; }
  finally { btn.disabled = false; btn.textContent = "Create vault"; }
});

/* ---------------- Lock / unlock ---------------- */
function showLock(msg) {
  show("lock");
  if (localOnly()) $("lock-foot").textContent = "Saved only on this phone, encrypted. Tap Connect OneDrive to sync with your computer.";
  $("lock-od").classList.toggle("hidden", !needsConnect() || !clientId());
  $("pw1").value = ""; $("lock-err").textContent = msg || "";
  $("pw1").focus();
}
$("lock-form").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("lock-btn"); btn.disabled = true; btn.textContent = "Unlocking…"; $("lock-err").textContent = "";
  try {
    const raw = await unlockMeta(await dbGet("kv", "meta"), $("pw1").value);
    await enterApp(raw);
  } catch (ex) {
    $("lock-err").textContent = ex.message === "BAD_PASSWORD" ? "Wrong password. (If you changed it on another device, use the new one.)" : "Error: " + ex.message;
    $("pw1").select();
  } finally { btn.disabled = false; btn.textContent = "Unlock"; }
});


// One-time: a locked "How My Vault works" guide note.
const GUIDE_TEXT = "THE IDEA\nEverything flows down from who you want to be to what you do today, and links back up:\nArea → Goals → Habits → Today\n\n1. SET IT UP ONCE\n• Area (⋯ More → Area): for Energy, Work, Love and Freedom, fill in who you are at your best, a value (pick one or type your own) and your next step. Tap an area's name to rename it.\n• Goals: start at 10 Years and work down to This Week. Give the big goals a 🧭 area. On smaller goals, use the \"↑ supports…\" dropdown on the goal itself to pick the bigger goal it serves. It takes that goal's area automatically.\n• Habits: add them, and link each one to an area or a goal (\"Part of an area\").\n• Quotes (⋯ More → Quotes): tap \"📋 Add many quotes\" and paste a list, or pick a text file. One quote per line, with the author after a dash.\n\n2. EVERY DAY: open Today\n• 💬 Today's quote: a new one each day. \"Show another ↻\" skips ahead.\n• 🌅 Morning line: one small action per area (\"Today in Energy I'll show Discipline by ___\"). Leave any blank.\n• 🎯 30-day practice: tap \"Did it today?\" (only shows when you've started one).\n• Top 3: your most important to-dos. Unfinished ones carry over to tomorrow on their own.\n• 📋 To-dos due today: personal to-dos with a date show here. Add one right there.\n• This week's goals: a reminder of what you're aiming at.\n• Habits: tap to check them off.\n• 🌙 Evening check: for each morning action, tap Yes, Partly or No, then write what helped or got in the way.\n• 💡 Ideas and 📚 Learned: type and press Enter.\n• Use the › arrow at the top to plan tomorrow.\n\n3. AS YOU GO\n• 📋 To-dos (bottom bar): all your personal to-dos, sorted by category (Personal, Business, Home, Errands, Health, Money, or your own). Give one a date and it shows on Today when it's due. Tap a category to see only that one. 🔔 Remind me puts it in your calendar, which alerts you.\n• Journal and Notes: write anytime. You can give them an Area too.\n• 📕 Books: tap \"📋 Copy the book prompt\", paste it into Claude with the book attached, and paste the results back into the book. \"📋 Paste cards\" adds flashcards, then \"▶ Study\". Add up to 3 lessons to an Area, or tap \"🎯 30 days\" on one to practice it.\n• 🎧 Recordings: a link (with a Copy button) plus your notes.\n\n4. CHECK IN WEEKLY\nOpen Area. Each area shows everything linked to it (goals, habits, quotes, book lessons) and how many morning actions you kept this week.\n\n5. GET FEEDBACK FROM CLAUDE\nTap 🤖 Feedback on an entry, a whole section, an Area, or a page (Goals, Habits, Area, or the bottom of Today). Pick what you want, tap \"Copy it\", paste it into Claude, then paste the answer back in and tap \"Save answer\". Answers are kept with dates.\n\n30-DAY PRACTICE vs HABITS\nA 30-day practice is a short experiment: one thing, 30 days, one at a time. A habit is ongoing, with no end date. They're separate.\n\nKEEPING IT SAFE\n• 🔒 Lock anything important. It can't be changed or deleted until you unlock it with your password.\n• Everything is encrypted with your password. Nothing leaves your device unless you copy it.\n• Computer only: Personal Info, Money, backups and PDF export.\n• For now the phone and computer don't share entries. OneDrive sync is the next step.\n• Lost? ⋯ More → ℹ️ How to update My Vault gives you the line to paste into a new Claude chat.";
function addGuideNote() {
  if (items.has("guide-v1") || localStorage.guideAdded) return;
  const now = Date.now();
  const it = { id: "guide-v1", section: "notes", title: "📘 How My Vault works", body: GUIDE_TEXT, tags: ["guide"], photos: [], locked: true, created: now, updated: now };
  items.set(it.id, it); saveSoon(it); localStorage.guideAdded = "1";
}
async function enterApp(raw) {
  K = { raw, key: await importDataKey(raw) };
  items = new Map();
  for (const rec of await dbAll("items")) {
    try { const it = await decryptItemRec(rec); items.set(it.id, it); } catch { console.warn("unreadable entry", rec.id); }
  }
  $("pw1").value = ""; $("join-pw").value = ""; $("new-pw1").value = ""; $("new-pw2").value = "";
  addGuideNote();
  $("od-btn").classList.toggle("hidden", !needsConnect());
  $("sync-btn").classList.toggle("hidden", needsConnect());
  show("app");
  setSection(section || "today");
  bumpActivity();
  setSync("idle", "☁ …");
  if (localStorage.getItem("connectPending") === "1") await finishConnect();
  sync();
}
// A phone that started "on this phone only" joins OneDrive: everything on it is uploaded (still encrypted).
$("lock-od").onclick = () => startConnect(true);
$("od-btn").onclick = () => { closeMore(); startConnect(false); };
async function startConnect(fromLock) {
  if (!confirm("Connect OneDrive?\n\nYou'll sign in with your Microsoft account. Then unlock My Vault again, and everything on this phone is uploaded to your OneDrive, still encrypted with your password.")) return;
  if (fromLock) { localStorage.setItem("connectPending", "1"); try { if (!msalApp) await initMsal(); await signIn(); } catch (e) { localStorage.removeItem("connectPending"); alert("Sign-in didn't start: " + (e.errorMessage || e.message)); } return; }
  if (!clientId()) return alert("OneDrive isn't set up in this version yet.");
  localStorage.setItem("connectPending", "1");
  try { await flushSaves(); } catch {}
  try { if (!msalApp) await initMsal(); await signIn(); }
  catch (e) { localStorage.removeItem("connectPending"); alert("Sign-in didn't start: " + (e.errorMessage || e.message)); }
}
async function finishConnect() {
  if (!signedIn()) { localStorage.removeItem("connectPending"); const ae = sessionStorage.getItem("authError"); sessionStorage.removeItem("authError"); alert("OneDrive sign-in didn't finish" + (ae ? ": " + ae : ".") + " Nothing changed. You can try again from ⋯ More."); return; }
  try {
    const remote = await odGetJSON("meta.json");
    if (remote && remote.data.wkey !== (await dbGet("kv", "meta")).wkey) {
      localStorage.removeItem("connectPending");
      alert("There's already a different vault in your OneDrive, so nothing was changed. Ask Claude for help before trying again.");
      return;
    }
    localStorage.removeItem("localOnly"); localStorage.removeItem("connectPending");
    $("od-btn").classList.add("hidden"); $("lock-od").classList.add("hidden"); $("sync-btn").classList.remove("hidden");
    toast("☁️ Connected. Uploading your vault to OneDrive (encrypted)…", 6000);
  } catch (e) {
    alert("Couldn't reach OneDrive (" + (e.message || e) + "). Check your internet and try again from ⋯ More.");
    localStorage.removeItem("connectPending");
  }
}
// Today / Habits / Goals live in one encrypted record (id "planner"), saved and synced like an entry.
function plannerRec() {
  let p = items.get("planner");
  if (!p || p.deleted) { p = { id: "planner", section: "planner", today: { days: {} }, habits: [], goals: [], created: Date.now(), updated: Date.now() }; items.set("planner", p); }
  if (!Object.getOwnPropertyDescriptor(p, "items")) Object.defineProperty(p, "items", { get: live, enumerable: false, configurable: true });
  return p;
}
window.VaultPlanner.init({
  unlock: what => askUnlock(what),
  toast: m => toast(m),
  getData: () => K ? plannerRec() : null,
  changed: () => { const p = plannerRec(); p.updated = Date.now(); saveSoon(p); renderCounts(); },
  select: sec => setSection(sec),
  addNote: note => { items.set(note.id, note); saveSoon(note); renderCounts(); },
  openItem: id => { const it = items.get(id); if (!it) return; setSection(it.section); openItem(id); },
  newJournal: date => { setSection("journal"); newEntry(); const it = cur(); if (it && date && it.date !== date) { it.date = date; it.title = fmtDate(date); touch(); renderEditor(); } },
  filterNotes: tag => { setSection("notes"); $("search").value = tag; renderList(); },
});
function renderCounts() {
  for (const s of ["journal", "notes"]) $("c-" + s).textContent = itemsIn(s).length || "";
  for (const b of document.querySelectorAll("nav button.sec2[data-sec]")) { const n = itemsIn(b.dataset.sec).length; b.dataset.n = n || ""; }
  const p = plannerRec(), t = today(), rec = p.today.days[t];
  $("c-today").textContent = (rec ? rec.top.filter(x => !x.done && !x.movedTo && x.text.trim()).length : 0) || "";
  $("c-tasks").textContent = (p.tasks || []).filter(x => !x.done).length || "";
  const dow = new Date(t + "T00:00:00").getDay();
  $("c-habits").textContent = p.habits.filter(h => !h.archived && h.created <= t && (!h.days || !h.days.length || h.days.includes(dow)) && !h.log[t]).length || "";
}
async function lockNow(msg) {
  if (!K) return;
  try { await flushSaves(); } catch {}
  K.raw.fill(0); K = null; items = new Map(); currentId = null;
  for (const u of urlCache.values()) URL.revokeObjectURL(u);
  urlCache.clear(); closeViewer(); closeMore(); window.VaultPlanner.clear(); document.body.classList.remove("planner-mode");
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  document.body.classList.remove("m-edit");
  showLock(msg);
}
$("lock-now").onclick = () => lockNow();

let lastActive = Date.now(), hiddenAt = 0;
const bumpActivity = () => { lastActive = Date.now(); };
["pointerdown", "keydown", "scroll", "wheel", "touchstart", "mousemove"].forEach(ev => document.addEventListener(ev, bumpActivity, { passive: true, capture: true }));
setInterval(() => { if (K && Date.now() - lastActive > AUTOLOCK_MS) lockNow("Locked after 10 minutes of inactivity."); }, 15000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { hiddenAt = Date.now(); if (K) flushSaves().then(() => sync()); }
  else if (K && hiddenAt && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lockNow("Locked while the app was in the background.");
  else if (K) scheduleSync(500);
});
window.addEventListener("pagehide", () => { if (K) flushSaves(); });

/* ---------------- Lists ---------------- */
document.querySelectorAll("nav button.sec[data-sec], nav button.sec2[data-sec]").forEach(b => b.onclick = () => { closeMore(); setSection(b.dataset.sec); });
const PANES = ["today", "tasks", "habits", "goals", "compass"];
function setSection(sec) {
  section = sec; currentId = null; $("search").value = "";
  document.body.classList.remove("m-edit");
  document.querySelectorAll("nav button.sec[data-sec], nav button.sec2[data-sec]").forEach(b => b.classList.toggle("active", b.dataset.sec === sec));
  $("more-btn").classList.toggle("active", ["compass", "quotes", "learned", "recordings", "books"].includes(sec));
  $("bulk-btn").classList.toggle("hidden", sec !== "quotes");
  $("bookprompt-btn").classList.toggle("hidden", sec !== "books");
  $("secfb-btn").classList.toggle("hidden", !["journal", "notes", "quotes", "learned", "recordings", "books"].includes(sec));
  $("search").placeholder = window.VaultCollection.is(sec) ? "Search " + window.VaultCollection.SECTIONS[sec].label.toLowerCase() + "…" : "Search…";
  const pane = PANES.includes(sec);
  document.body.classList.toggle("planner-mode", pane);
  if (pane) { renderCounts(); window.VaultPlanner.show(sec); return; }
  window.VaultPlanner.clear();
  renderList(); renderEditor();
}
const fmtDate = d => d ? new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" }) : "";
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const live = () => [...items.values()].filter(i => !i.deleted);
const itemsIn = sec => live().filter(i => i.section === sec);
function matches(it, q) {
  if (!q) return true;
  const hay = [it.title, it.body, it.category, window.VaultCollection.text(it), (it.tags || []).join(" "), ...(it.fields || []).flatMap(f => [f.k, f.v])].join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
}
function renderList() {
  if (!K) return;
  renderCounts();
  const q = $("search").value.trim();
  let list = itemsIn(section).filter(i => matches(i, q));
  if (section === "journal") list.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.updated - a.updated);
  else if (section === "info") list.sort((a, b) => (a.category || "").localeCompare(b.category || "") || (a.title || "").localeCompare(b.title || ""));
  else list.sort((a, b) => b.updated - a.updated);
  const box = $("list"); box.innerHTML = "";
  if (!list.length) { box.innerHTML = `<div class="empty">${q ? "No matches." : "Nothing here yet."}</div>`; return; }
  for (const it of list) {
    const el = document.createElement("div");
    el.className = "item" + (it.id === currentId ? " active" : "");
    const t = document.createElement("div"); t.className = "t"; t.textContent = (it.locked ? "🔒 " : "") + (it.mood ? it.mood + " " : "") + (window.VaultCollection.is(it.section) ? window.VaultCollection.title(it) : (it.title || "Untitled"));
    const m = document.createElement("div"); m.className = "m";
    const pc = (it.photos || []).length ? `📷${it.photos.length} ` : "";
    const nf = (it.fields || []).length;
    if (section === "journal") m.textContent = pc + fmtDate(it.date) + (it.body ? " — " + it.body.slice(0, 80) : "");
    else if (section === "info") m.textContent = pc + (it.category || "Uncategorized") + (nf ? ` · ${nf} detail${nf === 1 ? "" : "s"}` : "");
    else if (window.VaultCollection.is(section)) m.textContent = pc + window.VaultCollection.meta(it);
    else m.textContent = pc + new Date(it.updated).toLocaleString() + (it.body ? " — " + it.body.slice(0, 60) : "");
    el.append(t, m);
    el.onclick = () => openItem(it.id);
    box.appendChild(el);
  }
}
$("search").addEventListener("input", renderList);
function openItem(id) { currentId = id; document.body.classList.add("m-edit"); renderList(); renderEditor(); $("editor").scrollTop = 0; }
$("back-btn").onclick = () => { document.body.classList.remove("m-edit"); currentId = null; renderList(); renderEditor(); };

function newEntry() {
  const now = Date.now();
  const it = { id: crypto.randomUUID(), section, title: "", body: "", tags: [], photos: [], created: now, updated: now };
  if (section === "journal") { it.date = today(); it.title = fmtDate(it.date); it.mood = ""; }
  if (section === "info") { it.category = ""; it.fields = [{ k: "", v: "", secret: false }]; }
  window.VaultCollection.setup(it);
  items.set(it.id, it); saveSoon(it);
  openItem(it.id);
  (section === "journal" || (window.VaultCollection.SECTIONS[section] || {}).hideTitle ? $("f-body") : $("f-title")).focus();
}
$("new-btn").onclick = newEntry;

/* ---------------- Editor ---------------- */
const cur = () => { const it = K && items.get(currentId); return it && !it.deleted ? it : null; };
let listTimer;
function touch() { const it = cur(); if (!it) return; it.updated = Date.now(); saveSoon(it); clearTimeout(listTimer); listTimer = setTimeout(renderList, 300); }
function renderEditor() {
  const it = cur();
  $("noentry").classList.toggle("hidden", !!it);
  $("edit-wrap").classList.toggle("hidden", !it);
  if (!it) { document.body.classList.remove("m-edit"); return; }
  $("f-title").value = it.title || "";
  $("f-body").value = it.body || "";
  $("f-tags").value = (it.tags || []).join(", ");
  $("date-wrap").classList.toggle("hidden", it.section !== "journal");
  $("mood-wrap").classList.toggle("hidden", it.section !== "journal");
  $("cat-wrap").classList.toggle("hidden", it.section !== "info");
  $("fields-wrap").classList.toggle("hidden", it.section !== "info");
  $("body-lbl").textContent = it.section === "info" ? "Notes" : it.section === "journal" ? "Dear diary…" : "Note";
  window.VaultCollection.decorate(it);
  if (it.section === "journal") { $("f-date").value = it.date || ""; renderMoods(it); }
  if (it.section === "info") {
    $("f-cat").value = it.category || "";
    const cats = [...new Set(["IDs & Documents", "Accounts", "Medical", "Contacts", "Financial", "Addresses", ...itemsIn("info").map(i => i.category).filter(Boolean)])];
    $("cats").innerHTML = ""; cats.forEach(c => { const o = document.createElement("option"); o.value = c; $("cats").appendChild(o); });
    renderFields(it);
  }
  renderPhotos(it);
  applyLock(it);
  if (!saveTimers.size) $("save-status").textContent = "Saved";
}
function renderMoods(it) {
  const box = $("moods"); box.innerHTML = "";
  for (const m of MOODS) {
    const b = document.createElement("button"); b.textContent = m; b.type = "button"; b.className = it.mood === m ? "on" : "";
    b.onclick = () => { it.mood = it.mood === m ? "" : m; renderMoods(it); touch(); };
    box.appendChild(b);
  }
}
function renderFields(it) {
  const box = $("fields"); box.innerHTML = "";
  (it.fields || []).forEach((f, idx) => {
    const row = document.createElement("div"); row.className = "field";
    const k = document.createElement("input"); k.className = "k"; k.placeholder = "Label (e.g. Passport #)"; k.value = f.k;
    const v = document.createElement("input"); v.className = "v"; v.placeholder = "Value"; v.value = f.v; v.type = f.secret ? "password" : "text"; v.autocomplete = "off";
    const eye = document.createElement("button"); eye.type = "button"; eye.title = f.secret ? "Show value" : "Hide value"; eye.textContent = f.secret ? "👁" : "🙈";
    const copy = document.createElement("button"); copy.type = "button"; copy.title = "Copy"; copy.textContent = "📋";
    const del = document.createElement("button"); del.type = "button"; del.title = "Remove"; del.textContent = "✕";
    k.oninput = () => { f.k = k.value; touch(); };
    v.oninput = () => { f.v = v.value; touch(); };
    eye.onclick = () => { f.secret = !f.secret; touch(); renderFields(it); };
    copy.onclick = async () => { try { await navigator.clipboard.writeText(f.v); copy.textContent = "✓"; setTimeout(() => copy.textContent = "📋", 1000); } catch {} };
    del.onclick = () => { it.fields.splice(idx, 1); touch(); renderFields(it); };
    row.append(k, v, eye, copy, del); box.appendChild(row);
  });
}
$("add-field").onclick = () => { const it = cur(); it.fields = it.fields || []; it.fields.push({ k: "", v: "", secret: false }); touch(); renderFields(it); $("fields").lastChild.querySelector(".k").focus(); };
$("f-title").oninput = e => { cur().title = e.target.value; touch(); };
$("f-body").oninput = e => { cur().body = e.target.value; window.VaultCollection.onBody(cur()); touch(); };
$("bulk-btn").onclick = () => window.VaultCollection.bulkDialog();
$("bookprompt-btn").onclick = () => window.VaultCollection.copyBookPrompt();
$("secfb-btn").onclick = () => window.VaultPlanner.sectionFeedback(section);
$("fb-btn").onclick = () => {
  const it = cur(); if (!it) return;
  it.feedback = it.feedback || [];
  const name = window.VaultCollection.is(it.section) ? window.VaultCollection.title(it) : (it.title || "Untitled");
  window.VaultCollection.feedback({ title: (window.VaultCollection.KIND[it.section] || "Entry") + ": " + name, text: window.VaultCollection.entryText(it), history: it.feedback,
    save: () => { const c = cur(); if (c && c.id === it.id) { touch(); window.VaultCollection.decorate(it); } else { it.updated = Date.now(); saveSoon(it); } } });
};
window.VaultCollection.init({
  add: it => { items.set(it.id, it); saveSoon(it); renderList(); },
  areas: () => K ? window.VaultPlanner.areas() : [],
  touch: () => touch(),
  toast: m => toast(m),
});
$("f-tags").oninput = e => { cur().tags = e.target.value.split(",").map(s => s.trim()).filter(Boolean); touch(); };
$("f-date").oninput = e => { cur().date = e.target.value; touch(); };
$("f-cat").oninput = e => { cur().category = e.target.value; touch(); };


// ---------- Locking: a locked item can't be changed or deleted until you unlock it with your password ----------
async function verifyPassword(pw) { try { await unlockMeta(await dbGet("kv", "meta"), pw); return true; } catch { return false; } }
async function askUnlock(what) {
  for (;;) {
    const pw = await askPassword("Unlock " + what, "Type your vault password to unlock it. Then it can be changed or deleted again.");
    if (pw === null) return false;
    if (await verifyPassword(pw)) return true;
    alert("Wrong password. Try again.");
  }
}
function applyLock(it) {
  const L = !!(it && it.locked);
  $("lockbanner").classList.toggle("hidden", !L);
  $("lockitem-btn").innerHTML = L ? "🔓<span class=\"lb\"> Unlock</span>" : "🔒<span class=\"lb\"> Lock</span>";
  $("lockitem-btn").classList.toggle("on", L);
  $("del-btn").classList.toggle("hidden", L);
  $("photo-btn").classList.toggle("hidden", L);
  document.querySelectorAll("#edit-wrap .body input, #edit-wrap .body textarea").forEach(e => { e.readOnly = L; });
  document.querySelectorAll("#edit-wrap .body button:not(.thumb):not(.keep), #edit-wrap .body select, #edit-wrap .body input[type=date]").forEach(e => { e.disabled = L; });
}
$("lockitem-btn").onclick = async () => {
  const it = cur(); if (!it) return;
  if (it.locked) { if (!(await askUnlock("this entry"))) return; it.locked = false; }
  else { it.locked = true; toast("🔒 Locked. It can't be changed or deleted until you unlock it."); }
  touch(); renderList(); renderEditor();
};
$("help-btn").onclick = async () => {
  const line = "Continue My Vault. Code is in github.com/boneszonedigital/my-vault-phone.";
  try { await navigator.clipboard.writeText(line); } catch {}
  alert("To change or fix My Vault later, start a new Claude chat and paste this line (it's been copied for you):\n\n" + line);
};

$("del-btn").onclick = async () => {
  const it = cur(); if (!it) return;
  if (it.locked) return toast("It\'s locked. Unlock it first.");
  const pc = (it.photos || []).length;
  if (!confirm(`Delete "${it.title || "Untitled"}"${pc ? ` and its ${pc} photo${pc > 1 ? "s" : ""}` : ""}? It will be deleted on all your devices.`)) return;
  const photoIds = (it.photos || []).map(p => p.id);
  const tomb = { id: it.id, section: it.section, deleted: true, updated: Date.now() };
  items.set(it.id, tomb);
  clearTimeout(saveTimers.get(it.id)); saveTimers.delete(it.id);
  await saveItem(tomb);
  await dropUnreferenced(photoIds);
  currentId = null; document.body.classList.remove("m-edit"); renderList(); renderEditor();
  scheduleSync(1000);
};

/* ---------------- Photos ---------------- */
function renderPhotos(it) {
  const list = it.photos || [];
  $("photos-wrap").classList.toggle("hidden", !list.length);
  const box = $("photos"); box.innerHTML = "";
  list.forEach((p, idx) => {
    const b = document.createElement("button"); b.className = "thumb"; b.type = "button"; b.title = "View photo";
    const ph = document.createElement("div"); ph.className = "ph"; ph.textContent = "…";
    const img = document.createElement("img"); img.alt = "";
    b.append(ph, img); box.appendChild(b);
    b.onclick = () => openViewer(it, idx);
    const k = K;
    photoURL(p.id).then(u => { if (K === k) { img.src = u; ph.remove(); } })
      .catch(() => { ph.textContent = navigator.onLine ? "Photo not synced yet" : "Connect to the internet to see this photo"; });
  });
}
async function prepPhoto(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { throw new Error(/heic|heif/i.test(file.type + file.name) ? "This photo format (HEIC) isn't supported. Please use a JPG." : "That file isn't a photo this app can read."); }
  let edge = PHOTO_MAX_EDGE, q = 0.85, blob;
  for (;;) {                                         // keep under 3.5 MB so uploads stay simple
    const s = Math.min(1, edge / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
    blob = await new Promise(r => c.toBlob(r, "image/jpeg", q));
    if (blob.size < 3.5e6 || q < 0.5) { bmp.close(); return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h }; }
    q -= 0.15; edge = Math.round(edge * 0.85);
  }
}
async function addPhotos(files) {
  const it = cur(); if (!it) return toast("Open an entry first, then add photos.");
  if (it.locked) return toast("It\'s locked. Unlock it first to add photos.");
  files = [...files]; if (!files.length) return;
  $("save-status").textContent = `Adding ${files.length} photo${files.length > 1 ? "s" : ""}…`;
  let added = 0;
  for (const f of files) {
    try {
      const { bytes, w, h } = await prepPhoto(f);
      const id = "p" + crypto.randomUUID().replace(/-/g, "");
      const { iv, ct } = await aesEncrypt(K.key, bytes, "photo:" + id);
      await dbPut("photos", { id, iv, ct, dirty: 1 });
      (it.photos = it.photos || []).push({ id, w, h, added: Date.now() });
      added++;
    } catch (e) { toast(e.message, 7000); }
  }
  if (added) { touch(); renderPhotos(it); }
}
$("photo-btn").onclick = () => $("photo-input").click();
$("photo-input").onchange = e => { addPhotos(e.target.files); e.target.value = ""; };
$("editor").addEventListener("dragover", e => e.preventDefault());
$("editor").addEventListener("drop", e => { e.preventDefault(); addPhotos([...e.dataTransfer.files].filter(f => f.type.startsWith("image/"))); });
document.addEventListener("paste", e => {
  if (!K || !cur()) return;
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
  if (files.length) { e.preventDefault(); addPhotos(files); }
});

let vItem = null, vIdx = 0;
async function openViewer(it, idx) { vItem = it; vIdx = idx; $("viewer").classList.remove("hidden"); await showViewerPhoto(); }
async function showViewerPhoto() {
  const p = vItem && vItem.photos[vIdx]; if (!p) return closeViewer();
  try { $("v-img").src = await photoURL(p.id); } catch { $("v-img").removeAttribute("src"); toast("This photo isn't on this device yet."); }
  $("v-prev").style.visibility = vIdx > 0 ? "visible" : "hidden";
  $("v-next").style.visibility = vIdx < vItem.photos.length - 1 ? "visible" : "hidden";
}
function closeViewer() { $("viewer").classList.add("hidden"); $("v-img").removeAttribute("src"); vItem = null; }
$("v-close").onclick = closeViewer;
$("v-prev").onclick = () => { if (vIdx > 0) { vIdx--; showViewerPhoto(); } };
$("v-next").onclick = () => { if (vIdx < vItem.photos.length - 1) { vIdx++; showViewerPhoto(); } };
$("viewer").addEventListener("click", e => { if (e.target.id === "viewer") closeViewer(); });
$("v-del").onclick = async () => {
  if (vItem && vItem.locked) return toast("It\'s locked. Unlock it first.");
  if (!confirm("Delete this photo from all your devices?")) return;
  const it = vItem; const [p] = it.photos.splice(vIdx, 1);
  touch(); await dropUnreferenced([p.id]);
  if (!it.photos.length) closeViewer(); else { vIdx = Math.min(vIdx, it.photos.length - 1); showViewerPhoto(); }
  if (cur() === it) renderPhotos(it);
};
$("v-save").onclick = async () => {
  const p = vItem.photos[vIdx];
  const a = document.createElement("a"); a.href = await photoURL(p.id);
  a.download = `${(vItem.title || "photo").replace(/[\\/:*?"<>|]+/g, "").slice(0, 60)} ${vIdx + 1}.jpg`;
  document.body.appendChild(a); a.click(); a.remove();
};
document.addEventListener("keydown", e => {
  if (!K) return;
  if (!$("viewer").classList.contains("hidden")) {
    if (e.key === "Escape") closeViewer(); if (e.key === "ArrowLeft") $("v-prev").click(); if (e.key === "ArrowRight") $("v-next").click();
    return;
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (k === "l") { e.preventDefault(); lockNow(); }
  if (k === "n" && !document.body.classList.contains("planner-mode")) { e.preventDefault(); newEntry(); }
  if (k === "s") { e.preventDefault(); flushSaves().then(() => sync()); }
});

/* ---------------- "More" menu (phone) ---------------- */
$("more-btn").onclick = e => { e.stopPropagation(); $("tools").classList.toggle("open"); };
function closeMore() { $("tools").classList.remove("open"); }
document.addEventListener("click", e => { if (!e.target.closest("#tools") && !e.target.closest("#more-btn")) closeMore(); });

/* ---------------- Password prompt ---------------- */
function askPassword(title, text) {
  return new Promise(resolve => {
    const d = $("dlg-ask");
    $("ask-title").textContent = title; $("ask-text").textContent = text; $("ask-pw").value = ""; $("ask-err").textContent = "";
    let done = false;
    const finish = v => { if (done) return; done = true; d.close(); resolve(v); };
    $("ask-ok").onclick = () => finish($("ask-pw").value);
    $("ask-cancel").onclick = () => finish(null);
    $("ask-pw").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); finish($("ask-pw").value); } };
    d.onclose = () => finish(null);
    d.showModal(); $("ask-pw").focus();
  });
}

/* ---------------- Change password ---------------- */
$("chpw-btn").onclick = () => { closeMore(); ["cp-old", "cp-new1", "cp-new2"].forEach(i => $(i).value = ""); $("cp-err").textContent = ""; $("dlg-pw").showModal(); };
$("cp-cancel").onclick = () => $("dlg-pw").close();
$("cp-ok").onclick = async () => {
  const err = $("cp-err"), btn = $("cp-ok");
  const n = $("cp-new1").value;
  if (n.length < 8) return err.textContent = "Use at least 8 characters.";
  if (n !== $("cp-new2").value) return err.textContent = "New passwords don't match.";
  if (!localOnly() && (!navigator.onLine || !signedIn())) return err.textContent = "Connect to the internet first, so every device gets the new password.";
  btn.disabled = true; btn.textContent = "Changing…";
  try {
    try { await unlockMeta(await dbGet("kv", "meta"), $("cp-old").value); } catch { err.textContent = "Current password is wrong."; return; }
    const meta = await makeMeta(n, K.raw);
    if (!localOnly()) await dbPut("kv", await odPut("meta.json", JSON.stringify(meta), "application/json"), "metaEtag");
    await dbPut("kv", meta, "meta");
    $("dlg-pw").close();
    alert("Password changed on all devices.\n\nOld downloaded backups still open with the OLD password.");
  } catch (e) { err.textContent = "Couldn't change it: " + e.message; }
  finally { btn.disabled = false; btn.textContent = "Change"; }
};

/* ---------------- Backups: desktop-app compatible (.vault) ---------------- */
const MAGIC = "MYVAULT2";
function parseContainer(bytes) {
  if (dec.decode(bytes.subarray(0, 8)) !== MAGIC) throw new Error("NOT_VAULT");
  const hlen = new DataView(bytes.buffer, bytes.byteOffset + 8, 4).getUint32(0, true);
  const header = JSON.parse(dec.decode(bytes.subarray(12, 12 + hlen)));
  let off = 12 + hlen; const chunks = new Map();
  for (const c of header.chunks) { chunks.set(c.id, { iv: unb64(c.iv), ct: bytes.slice(off, off + c.len) }); off += c.len; }
  return { header, chunks };
}
function buildContainer(salt, chunks) {
  const header = enc.encode(JSON.stringify({ app: "my-vault", v: 2, iter: ITER, salt: b64(salt), chunks: chunks.map(c => ({ id: c.id, iv: b64(c.iv), len: c.ct.length })) }));
  const out = new Uint8Array(12 + header.length + chunks.reduce((n, c) => n + c.ct.length, 0));
  out.set(enc.encode(MAGIC), 0); new DataView(out.buffer).setUint32(8, header.length, true); out.set(header, 12);
  let off = 12 + header.length; for (const c of chunks) { out.set(c.ct, off); off += c.ct.length; }
  return out;
}
$("import-btn").onclick = () => { closeMore(); $("import-input").click(); };
$("import-input").onchange = async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  const kind = dec.decode(bytes.subarray(0, 8)) === MAGIC ? "desktop" : bytes[0] === 0x7b ? "browser" : null;
  if (!kind) return alert("That file isn't a My Vault backup.");
  for (;;) {
    const pw = await askPassword("Import entries", `Enter the password "${f.name}" was made with. Its entries and photos will be ADDED to your vault; nothing is removed.`);
    if (pw === null) return;
    try {
      let srcItems = [], srcPhotos = new Map();
      if (kind === "desktop") {
        const { header, chunks } = parseContainer(bytes);
        const key = await passwordKey(pw, unb64(header.salt), header.iter || ITER);
        const main = chunks.get("main");
        let data; try { data = JSON.parse(dec.decode(await aesDecrypt(key, main.iv, main.ct))); } catch { throw new Error("BAD_PASSWORD"); }
        srcItems = data.items || [];
        for (const [id, c] of chunks) if (id !== "main") srcPhotos.set(id, { key, ...c });
      } else {
        const b = JSON.parse(dec.decode(bytes));
        if (b.app !== "my-vault") throw new Error("NOT_VAULT");
        const key = await passwordKey(pw, unb64(b.salt), b.iter || ITER);
        try { srcItems = JSON.parse(dec.decode(await aesDecrypt(key, unb64(b.iv), unb64(b.ct)))).items || []; } catch { throw new Error("BAD_PASSWORD"); }
      }
      toast("Importing…", 60000);
      let n = 0, np = 0;
      for (const it of srcItems) {
        if (items.has(it.id)) continue;
        const photos = [];
        for (const p of it.photos || []) {
          const c = srcPhotos.get(p.id); if (!c) continue;
          const plain = await aesDecrypt(c.key, c.iv, c.ct);
          const nid = "p" + crypto.randomUUID().replace(/-/g, "");
          const x = await aesEncrypt(K.key, plain, "photo:" + nid);
          await dbPut("photos", { id: nid, iv: x.iv, ct: x.ct, dirty: 1 });
          photos.push({ ...p, id: nid }); np++;
        }
        const ni = { ...it, photos, updated: it.updated || Date.now(), created: it.created || Date.now() };
        items.set(ni.id, ni); await saveItem(ni); n++;
      }
      renderList(); scheduleSync(500);
      return toast(`Imported ${n} entr${n === 1 ? "y" : "ies"}${np ? ` and ${np} photo${np === 1 ? "" : "s"}` : ""}. Syncing to OneDrive…`, 6000);
    } catch (ex) {
      if (ex.message === "NOT_VAULT") return alert("That file isn't a My Vault backup.");
      if (ex.message === "BAD_PASSWORD") { alert("Wrong password for that backup. Try again."); continue; }
      return alert("Import failed: " + ex.message);
    }
  }
};
$("backup-btn").onclick = async () => {
  closeMore();
  const pw = await askPassword("Download a backup", "Enter your vault password. The backup is encrypted with it, and it also opens in the My Vault desktop app.");
  if (pw === null) return;
  try { await unlockMeta(await dbGet("kv", "meta"), pw); } catch { return alert("Wrong password."); }
  toast("Preparing backup…", 60000);
  try {
    await flushSaves();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await passwordKey(pw, salt);
    const list = live(); const chunks = []; let missing = 0;
    for (const it of list) for (const p of it.photos || []) {
      let rec = await dbGet("photos", p.id);
      if (!rec || !rec.ct) { try { const b = await graphPhoto(p.id); rec = { iv: b.slice(0, 12), ct: b.slice(12) }; } catch { missing++; continue; } }
      const plain = await aesDecrypt(K.key, rec.iv, rec.ct, "photo:" + p.id);
      chunks.push({ id: p.id, ...(await aesEncrypt(key, plain)) });
    }
    const main = await aesEncrypt(key, enc.encode(JSON.stringify({ items: list })));
    const blob = new Blob([buildContainer(salt, [{ id: "main", ...main }, ...chunks])], { type: "application/octet-stream" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `My Diary backup ${today()}.vault`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(missing ? `Backup saved, but ${missing} photo(s) couldn't be downloaded (offline?).` : "Backup saved to your Downloads.", 6000);
  } catch (e) { toast("Backup failed: " + e.message, 6000); }
};

/* ---------------- Remove from this device ---------------- */
$("reset-btn").onclick = async () => {
  closeMore();
  const unsynced = (await dbAll("items")).filter(r => r.dirty).length + (await dbAll("photos")).filter(p => p.dirty).length;
  const warn = unsynced ? `\n\n⚠ ${unsynced} change(s) haven't reached OneDrive yet and will be LOST. Connect to the internet and sync first.` : "";
  if (!confirm("Remove the vault from THIS device and sign out of OneDrive here?\n\nYour diary stays safe in OneDrive and on your other devices." + warn)) return;
  K = null; (await db()).close(); dbp = null;
  await new Promise(r => { const q = indexedDB.deleteDatabase("my-vault-sync"); q.onsuccess = q.onerror = q.onblocked = r; });
  for (const k of Object.keys(localStorage)) if (k !== "clientId") localStorage.removeItem(k);
  sessionStorage.clear();
  location.reload();
};

start().catch(e => { document.body.innerHTML = "<p style='padding:30px'>Couldn't start: " + (e.message || e) + "</p>"; });
})();
