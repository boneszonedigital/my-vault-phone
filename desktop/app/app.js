"use strict";
(() => {
/*
  File format (one file holds everything):
    "MYVAULT2" (8 bytes) | header length (uint32, little-endian) | header JSON | encrypted chunks...
  header = { app, v, iter, salt, chunks: [{ id, iv, len }] }
  Chunk "main" = your entries (JSON). Every other chunk = one photo (JPEG bytes).
  Each chunk is encrypted separately with AES-256-GCM using a key made from your password
  (PBKDF2-SHA256, 600,000 rounds). Photos are encrypted once when added, so typing in an
  entry only re-encrypts the text, which keeps saving fast even with lots of photos.
*/
const MAGIC = "MYVAULT2";
const ITER = 600000;
const AUTOLOCK_MS = 10 * 60 * 1000;
const PHOTO_MAX_EDGE = 2000, PHOTO_QUALITY = 0.85;
const MOODS = ["😄","🙂","😐","😔","😢","😠","😴","🤒","🥰","🤩"];

const $ = id => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => { let s = ""; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toast = (msg, ms = 3500) => {
  let t = $("toast"); if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.classList.remove("hidden"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), ms);
};

// ---------- Crypto ----------
async function deriveKey(password, salt, iter = ITER) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function encryptBytes(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  return { iv, ct };
}
const decryptBytes = async (key, iv, ct) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct));

function parseContainer(bytes) {
  bytes = new Uint8Array(bytes);
  if (dec.decode(bytes.subarray(0, 8)) !== MAGIC) throw new Error("NOT_VAULT");
  const hlen = new DataView(bytes.buffer, bytes.byteOffset + 8, 4).getUint32(0, true);
  const header = JSON.parse(dec.decode(bytes.subarray(12, 12 + hlen)));
  let off = 12 + hlen;
  const chunks = new Map();
  for (const c of header.chunks) {
    chunks.set(c.id, { iv: unb64(c.iv), ct: bytes.slice(off, off + c.len) });
    off += c.len;
  }
  return { header, chunks };
}
function buildContainer(salt, chunks /* [{id, iv, ct}] */) {
  const header = enc.encode(JSON.stringify({
    app: "my-vault", v: 2, iter: ITER, salt: b64(salt),
    chunks: chunks.map(c => ({ id: c.id, iv: b64(c.iv), len: c.ct.length })),
  }));
  const total = 12 + header.length + chunks.reduce((n, c) => n + c.ct.length, 0);
  const out = new Uint8Array(total);
  out.set(enc.encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(8, header.length, true);
  out.set(header, 12);
  let off = 12 + header.length;
  for (const c of chunks) { out.set(c.ct, off); off += c.ct.length; }
  return out;
}
// Open a vault file with a password. Throws "NOT_VAULT" or "BAD_PASSWORD".
async function openContainer(bytes, password) {
  const { header, chunks } = parseContainer(bytes);
  const salt = unb64(header.salt);
  const key = await deriveKey(password, salt, header.iter || ITER);
  const main = chunks.get("main");
  let data;
  try { data = JSON.parse(dec.decode(await decryptBytes(key, main.iv, main.ct))); }
  catch { throw new Error("BAD_PASSWORD"); }
  chunks.delete("main");
  return { key, salt, data, photos: chunks };
}
// Old browser version (my-vault.html) backup files.
async function openV1(text, password) {
  let b; try { b = JSON.parse(text); } catch { throw new Error("NOT_VAULT"); }
  if (b.app !== "my-vault" || b.v !== 1) throw new Error("NOT_VAULT");
  const key = await deriveKey(password, unb64(b.salt), b.iter || ITER);
  try { return JSON.parse(dec.decode(await decryptBytes(key, unb64(b.iv), unb64(b.ct)))); }
  catch { throw new Error("BAD_PASSWORD"); }
}

// ---------- State (exists only while unlocked) ----------
// S = { key, salt, data: { items: [] }, photos: Map(id -> {iv, ct}) }
let S = null;
let section = "journal", currentId = null, saveTimer = null, saveChain = Promise.resolve(), dirty = false;
const urlCache = new Map(); // photo id -> blob URL (decrypted, in memory only)

function persistSoon() {
  dirty = true;
  if (window.VaultSync.isOn()) window.VaultSync.soon();
  $("save-status").textContent = "Saving…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 600);
}
function persist() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!S) return saveChain;
  const snap = S;
  saveChain = saveChain.then(async () => {
    if (!dirty || snap !== S) return;
    dirty = false;
    try {
      // Drop photos no longer used by any entry.
      const used = new Set(snap.data.items.flatMap(i => (i.photos || []).map(p => p.id)));
      for (const id of [...snap.photos.keys()]) if (!used.has(id)) snap.photos.delete(id);
      const main = await encryptBytes(snap.key, enc.encode(JSON.stringify(snap.data)));
      const chunks = [{ id: "main", ...main }, ...[...snap.photos].map(([id, c]) => ({ id, ...c }))];
      await window.vaultFS.write(buildContainer(snap.salt, chunks));
      if (S === snap && !dirty) $("save-status").textContent = "Saved · encrypted";
    } catch (e) {
      dirty = true;
      $("save-status").textContent = "⚠ Could not save: " + e.message;
      toast("⚠ Could not save to your vault file: " + e.message, 8000);
    }
  });
  return saveChain;
}

// ---------- Lock screen ----------
let vaultExists = false;
async function showLock(msg) {
  for (const u of urlCache.values()) URL.revokeObjectURL(u);
  urlCache.clear();
  S = null; currentId = null; closeViewer();
  window.VaultMoney.clear(); window.VaultPlanner.clear(); document.body.classList.remove("money-mode", "planner-mode");
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  $("app").classList.add("hidden"); $("lock").classList.remove("hidden");
  $("pw1").value = ""; $("pw2").value = ""; $("lock-err").textContent = msg || "";
  const info = await window.vaultFS.info();
  vaultExists = info.exists;
  $("pw2").classList.toggle("hidden", vaultExists);
  $("lock-msg").textContent = vaultExists
    ? "Enter your password to unlock."
    : "Welcome! Create a password to protect your vault.";
  $("lock-btn").textContent = vaultExists ? "Unlock" : "Create vault";
  $("lock-foot").innerHTML = "";
  const foot = $("lock-foot");
  if (!vaultExists) {
    foot.innerHTML = "⚠️ <b>There is no password recovery.</b> If you forget it, nobody can open the vault, including you. Write it down and keep it somewhere safe.<br><br>";
  }
  foot.append("Your vault file: ");
  const code = document.createElement("code"); code.textContent = info.path; foot.append(code);
  $("pw1").focus();
}

$("lock-form").addEventListener("submit", async e => {
  e.preventDefault();
  const pw = $("pw1").value, err = $("lock-err"), btn = $("lock-btn");
  err.textContent = "";
  btn.disabled = true;
  try {
    if (!vaultExists) {
      if (pw.length < 8) return err.textContent = "Use at least 8 characters.";
      if (pw !== $("pw2").value) return err.textContent = "Passwords don't match.";
      btn.textContent = "Creating…";
      const salt = crypto.getRandomValues(new Uint8Array(16));
      S = { key: await deriveKey(pw, salt), salt, data: { items: [] }, photos: new Map() };
      dirty = true; await persist();
      enterApp();
    } else {
      btn.textContent = "Unlocking…";
      let opened = null, firstErr = null, from = null;
      try { opened = await openContainer(await window.vaultFS.read(), pw); }
      catch (ex) { firstErr = ex; }
      // Main file unreadable (not a wrong password)? Try the newest good copy automatically.
      if (!opened && firstErr.message !== "BAD_PASSWORD") {
        for (const f of await window.vaultFS.fallbacks()) {
          try { opened = await openContainer(f.data, pw); from = f; break; } catch {}
        }
        if (opened) await window.vaultFS.write(from.data);   // put the good copy back as the main file
      }
      if (opened) {
        S = opened; enterApp();
        if (from) toast("Your vault file was damaged (probably by OneDrive syncing), so it was restored from the " + from.name + " copy.", 9000);
      } else {
        err.textContent = firstErr.message === "BAD_PASSWORD" ? "Wrong password."
          : "The vault file is damaged and no backup copy opened with that password. Use \"Restore from backup file\" below, or OneDrive's Version history.";
        $("pw1").select();
      }
    }
  } finally {
    btn.disabled = false;
    if (!S) btn.textContent = vaultExists ? "Unlock" : "Create vault";
  }
});

function enterApp() {
  S.data.items = S.data.items || [];
  $("lock").classList.add("hidden"); $("app").classList.remove("hidden");
  $("pw1").value = ""; $("pw2").value = "";
  setSection("today");
  bumpActivity();
  odMenu(); window.VaultSync.start();
}
// ---------- OneDrive sync with the phone ----------
function odMenu() {
  const on = window.VaultSync.isOn();
  $("od-connect").classList.toggle("hidden", on);
  $("od-syncnow").classList.toggle("hidden", !on);
  $("od-off").classList.toggle("hidden", !on);
}
let odState = "off";
window.VaultSync.init({
  getS: () => S,
  persist: () => { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(persist, 300); },
  isEditing: id => id === currentId && !!saveTimer,
  askPassword: (t, x) => askPassword(t, x),
  verifyPassword: async pw => { try { await openContainer(await window.vaultFS.read(), pw); return true; } catch { return false; } },
  status: (text, state) => {
    odState = state; const b = $("od-status");
    b.textContent = text; b.className = "odstat " + (state || "") + (text ? "" : " hidden");
  },
  applied: (ids, planner) => {
    renderCounts();
    if (planner && PANES.includes(section)) window.VaultPlanner.show(section);
    if (!PANES.includes(section) && section !== "money") {
      renderList();
      if (currentId && !S.data.items.find(i => i.id === currentId)) currentId = null;
      if (!currentId || ids.has(currentId)) renderEditor();
    }
  },
});
$("od-connect").onclick = async () => {
  if (!confirm("Connect OneDrive?\n\nA Microsoft sign-in window opens. Then your journal, notes, quotes, lessons, recordings, books, Today, To-dos, Habits, Goals and Areas sync with your phone, always encrypted.\n\nPersonal Info and Money stay on this computer only.")) return;
  if (await window.VaultSync.connect()) toast("☁️ Connected. Your phone and computer now share My Vault.", 6000);
  odMenu();
};
$("od-syncnow").onclick = () => window.VaultSync.sync();
$("od-off").onclick = async () => {
  if (!confirm("Stop syncing with OneDrive? Everything stays on this computer. (Your phone keeps its copy too.)")) return;
  await window.VaultSync.disconnect(); odMenu();
};
$("od-status").onclick = () => odState === "signin" ? window.VaultSync.reconnect() : window.VaultSync.sync();

async function lockNow(msg) {
  if (saveTimer || dirty) await persist();
  await saveChain;
  await showLock(msg);
}
$("lock-now").onclick = () => lockNow();
window.vaultFS.onLock(() => { if (S) lockNow("Locked because your computer was locked or went to sleep."); });

let lastActive = Date.now();
const bumpActivity = () => { lastActive = Date.now(); };
["mousemove","keydown","mousedown","touchstart","scroll","wheel"].forEach(ev =>
  document.addEventListener(ev, bumpActivity, { passive: true, capture: true }));
setInterval(() => {
  if (S && Date.now() - lastActive > AUTOLOCK_MS) lockNow("Locked automatically after 10 minutes of inactivity.");
}, 15000);

// Don't close with unsaved changes: save first, then close.
let closingAfterSave = false;
window.addEventListener("beforeunload", e => {
  if ((saveTimer || dirty) && !closingAfterSave) {
    e.preventDefault(); e.returnValue = "";
    closingAfterSave = true;
    persist().then(() => {
      if (dirty) { closingAfterSave = false; toast("⚠ Couldn't save your last changes, so the window was kept open.", 8000); }
      else window.close();
    });
  }
});

// ---------- Sections & list ----------
document.querySelectorAll("nav button.sec").forEach(b => b.onclick = () => setSection(b.dataset.sec));
function setSection(sec) {
  section = sec; currentId = null; $("search").value = "";
  document.querySelectorAll("nav button.sec").forEach(b => b.classList.toggle("active", b.dataset.sec === sec));
  document.body.classList.toggle("money-mode", sec === "money");
  document.body.classList.toggle("planner-mode", PANES.includes(sec));
  $("bulk-btn").classList.toggle("hidden", sec !== "quotes");
  $("bookprompt-btn").classList.toggle("hidden", sec !== "books");
  $("secfb-btn").classList.toggle("hidden", !["journal", "notes", "quotes", "learned", "recordings", "books"].includes(sec));
  if (sec === "money") { window.VaultPlanner.clear(); window.VaultMoney.show(); renderCounts(); return; }
  window.VaultMoney.clear();
  if (PANES.includes(sec)) { window.VaultPlanner.show(sec); renderCounts(); return; }
  window.VaultPlanner.clear();
  renderList(); renderEditor();
}
const PANES = ["today", "tasks", "habits", "goals", "compass"];
const isPane = () => section === "money" || PANES.includes(section);
window.VaultPlanner.init({
  unlock: what => askUnlock(what),
  toast: m => toast(m),
  addNote: note => { S.data.items.push(note); persistSoon(); renderCounts(); },
  getData: () => S && S.data,
  changed: () => { if (S) S.data.plannerUpdated = Date.now(); persistSoon(); renderCounts(); },
  select: sec => setSection(sec),
  openItem: id => { const it = S.data.items.find(i => i.id === id); if (!it) return; setSection(it.section); currentId = id; renderList(); renderEditor(); },
  newJournal: date => { setSection("journal"); newEntry(); const it = cur(); if (date && it.date !== date) { it.date = date; it.title = autoTitle(it); renderList(); renderEditor(); } },
  filterNotes: tag => { setSection("notes"); $("search").value = "#" + tag; renderList(); },
});
window.VaultMoney.init({ getData: () => S && S.data, changed: () => { persistSoon(); } });
const fmtDate = d => d ? new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" }) : "";
const fmtTime = ts => new Date(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const fmtStamp = ts => new Date(ts).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const localDay = ts => { const d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
// Default journal title: date plus the time you started writing, so same-day entries are easy to tell apart.
const autoTitle = it => fmtDate(it.date) + " · " + fmtTime(it.created);
const isAutoTitle = (it, date = it.date) => !it.title || it.title === fmtDate(date) || it.title === fmtDate(date) + " · " + fmtTime(it.created);
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const itemsIn = sec => S.data.items.filter(i => i.section === sec);
function matches(it, q) {
  if (!q) return true;
  const hay = [it.title, it.body, it.category, window.VaultCollection.text(it), (it.tags || []).join(" "),
    ...(it.fields || []).flatMap(f => [f.k, f.v])].join(" ").toLowerCase();
  const tags = (it.tags || []).map(t => t.toLowerCase());
  return q.toLowerCase().split(/\s+/).every(w => w.startsWith("#") && w.length > 1 ? tags.includes(w.slice(1)) : hay.includes(w));
}
function renderCounts() {
  for (const s of ["journal","info","notes","quotes","learned","recordings","books"]) $("c-" + s).textContent = itemsIn(s).length || "";
  // Today: to-dos left; Habits: habits still to do today
  const t = today(), d = S.data, rec = d.today && d.today.days[t];
  const left = rec ? rec.top.filter(x => !x.done && !x.movedTo && x.text.trim()).length : 0;
  $("c-today").textContent = left || "";
  $("c-tasks").textContent = (d.tasks || []).filter(x => !x.done).length || "";
  const dow = new Date(t + "T00:00:00").getDay();
  const hl = (d.habits || []).filter(h => !h.archived && h.created <= t && (!h.days || !h.days.length || h.days.includes(dow)) && !h.log[t]).length;
  $("c-habits").textContent = hl || "";
}
// ---------- Tags ----------
function allTags(sec, skip) {
  const n = new Map();
  for (const it of S.data.items) if ((!sec || it.section === sec) && it !== skip) for (const t of it.tags || []) { const k = t.toLowerCase(); const e = n.get(k) || { name: t, n: 0 }; e.n++; n.set(k, e); }
  return [...n.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
function filterTag(t) {
  const q = "#" + t.toLowerCase(), s = $("search");
  s.value = s.value.trim().toLowerCase() === q ? "" : q;
  renderList();
}
function tagChips(tags) {
  const box = document.createElement("div"); box.className = "tags";
  for (const t of tags) {
    const c = document.createElement("span"); c.className = "tag"; c.textContent = "#" + t; c.title = "Show everything tagged #" + t;
    c.onclick = e => { e.stopPropagation(); filterTag(t); };
    box.appendChild(c);
  }
  return box;
}
function renderTagBar() {
  const bar = $("tagbar"); bar.innerHTML = "";
  const tags = allTags(section).slice(0, 14);
  if (!tags.length) return;
  const q = $("search").value.trim().toLowerCase();
  for (const t of tags) {
    const c = document.createElement("button");
    c.className = "tag" + (q === "#" + t.name.toLowerCase() ? " on" : "");
    c.textContent = "#" + t.name; c.title = `${t.n} entr${t.n === 1 ? "y" : "ies"}`;
    c.onclick = () => filterTag(t.name);
    bar.appendChild(c);
  }
}
function renderTagSugg() {
  const it = cur(), box = $("tag-sugg"); box.innerHTML = "";
  if (!it) return;
  const raw = $("f-tags").value, parts = raw.split(",").map(x => x.trim());
  const typed = /,\s*$/.test(raw) ? "" : (parts.pop() || "").toLowerCase();   // the tag being typed right now
  const have = new Set(parts.filter(Boolean).map(t => t.toLowerCase().replace(/^#+/, "")));
  const sugg = allTags(null, it).filter(t => !have.has(t.name.toLowerCase()) && (!typed || t.name.toLowerCase().startsWith(typed))).slice(0, 8);
  for (const t of sugg) {
    const c = document.createElement("button"); c.className = "tag add"; c.textContent = "+ #" + t.name; c.type = "button";
    c.title = "Add this tag";
    c.onmousedown = e => e.preventDefault();   // keep focus in the tags box
    c.onclick = () => {
      const next = [...parts.filter(Boolean), t.name];   // replaces the half-typed tag
      $("f-tags").value = next.join(", ") + ", ";
      it.tags = next; touch(); renderList(); renderTagSugg();
    };
    box.appendChild(c);
  }
}

function renderList() {
  renderCounts(); renderTagBar();
  const q = $("search").value.trim();
  let items = itemsIn(section).filter(i => matches(i, q));
  if (section === "journal") items.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.created - a.created);
  else if (section === "info") items.sort((a, b) => (a.category || "").localeCompare(b.category || "") || (a.title || "").localeCompare(b.title || ""));
  else items.sort((a, b) => b.updated - a.updated);
  const list = $("list"); list.innerHTML = "";
  if (!items.length) { list.innerHTML = `<div class="empty">${q ? "No matches." : "Nothing here yet."}</div>`; return; }
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "item" + (it.id === currentId ? " active" : "");
    const t = document.createElement("div"); t.className = "t";
    t.textContent = (it.locked ? "🔒 " : "") + (it.mood ? it.mood + " " : "") + (window.VaultCollection.is(it.section) ? window.VaultCollection.title(it) : (it.title || "Untitled"));
    const m = document.createElement("div"); m.className = "m";
    const pc = (it.photos || []).length ? `📷${it.photos.length} ` : "";
    if (section === "journal") {
      const when = [(it.title || "").includes(fmtDate(it.date)) ? "" : fmtDate(it.date),
        localDay(it.created) === it.date ? ((it.title || "").includes(fmtTime(it.created)) ? "" : fmtTime(it.created)) : "written " + fmtStamp(it.created)].filter(Boolean).join(" · ");
      m.textContent = pc + [when, it.body ? it.body.slice(0, 80) : ""].filter(Boolean).join(" — ");
    }
    else if (section === "info") m.textContent = pc + (it.category || "Uncategorized") + ((it.fields || []).length ? ` · ${it.fields.length} detail${it.fields.length === 1 ? "" : "s"}` : "");
    else if (window.VaultCollection.is(section)) m.textContent = pc + window.VaultCollection.meta(it);
    else m.textContent = pc + new Date(it.updated).toLocaleString() + (it.body ? " — " + it.body.slice(0, 60) : "");
    el.append(t, m);
    if ((it.tags || []).length) el.append(tagChips(it.tags));
    el.onclick = () => { currentId = it.id; renderList(); renderEditor(); };
    list.appendChild(el);
  }
}
$("search").addEventListener("input", renderList);

function newEntry() {
  const now = Date.now();
  const it = { id: crypto.randomUUID(), section, title: "", body: "", tags: [], photos: [], created: now, updated: now };
  if (section === "journal") { it.date = today(); it.title = autoTitle(it); it.mood = ""; }
  if (section === "info") { it.category = ""; it.fields = [{ k: "", v: "", secret: false }]; }
  window.VaultCollection.setup(it);
  S.data.items.push(it);
  currentId = it.id; persistSoon(); renderList(); renderEditor();
  (section === "journal" || (window.VaultCollection.SECTIONS[section] || {}).hideTitle ? $("f-body") : $("f-title")).focus();
}
$("new-btn").onclick = newEntry;

// ---------- Editor ----------
const cur = () => S && S.data.items.find(i => i.id === currentId);
let listTimer;
function renderStamp(it) { $("f-stamp").textContent = "Created " + fmtStamp(it.created) + (it.updated - it.created > 60000 ? " · Last edited " + fmtStamp(it.updated) : ""); }
function touch() { const it = cur(); if (it) { it.updated = Date.now(); renderStamp(it); } persistSoon(); clearTimeout(listTimer); listTimer = setTimeout(renderList, 300); }

function renderEditor() {
  const it = cur();
  $("noentry").classList.toggle("hidden", !!it);
  $("edit-wrap").classList.toggle("hidden", !it);
  if (!it) return;
  $("f-title").value = it.title || "";
  renderStamp(it);
  $("f-body").value = it.body || "";
  $("f-tags").value = (it.tags || []).join(", ");
  renderTagSugg();
  $("date-wrap").classList.toggle("hidden", it.section !== "journal");
  $("mood-wrap").classList.toggle("hidden", it.section !== "journal");
  $("cat-wrap").classList.toggle("hidden", it.section !== "info");
  $("fields-wrap").classList.toggle("hidden", it.section !== "info");
  $("body-lbl").textContent = it.section === "info" ? "Notes" : it.section === "journal" ? "Dear diary…" : "Note";
  window.VaultCollection.decorate(it);
  $("f-body").style.minHeight = it.section === "info" ? "140px" : "360px";
  if (it.section === "journal") { $("f-date").value = it.date || ""; renderMoods(it); }
  if (it.section === "info") {
    $("f-cat").value = it.category || "";
    const cats = [...new Set(["IDs & Documents","Accounts","Medical","Contacts","Financial","Addresses",
      ...itemsIn("info").map(i => i.category).filter(Boolean)])];
    $("cats").innerHTML = "";
    cats.forEach(c => { const o = document.createElement("option"); o.value = c; $("cats").appendChild(o); });
    renderFields(it);
  }
  renderPhotos(it);
  applyLock(it);
  if (!dirty) $("save-status").textContent = "Saved · encrypted";
}
function renderMoods(it) {
  const box = $("moods"); box.innerHTML = "";
  for (const m of MOODS) {
    const b = document.createElement("button"); b.textContent = m; b.type = "button";
    b.className = it.mood === m ? "on" : "";
    b.onclick = () => { it.mood = it.mood === m ? "" : m; renderMoods(it); touch(); };
    box.appendChild(b);
  }
}
function renderFields(it) {
  const box = $("fields"); box.innerHTML = "";
  (it.fields || []).forEach((f, idx) => {
    const row = document.createElement("div"); row.className = "field";
    const k = document.createElement("input"); k.className = "k"; k.placeholder = "Label (e.g. Passport #)"; k.value = f.k;
    const v = document.createElement("input"); v.className = "v"; v.placeholder = "Value"; v.value = f.v;
    v.type = f.secret ? "password" : "text"; v.autocomplete = "off";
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
    save: () => { const c = cur(); if (c && c.id === it.id) { touch(); window.VaultCollection.decorate(it); } else { it.updated = Date.now(); persistSoon(); } } });
};
window.VaultCollection.init({
  add: it => { S.data.items.push(it); persistSoon(); renderCounts(); renderList(); },
  areas: () => S ? window.VaultPlanner.areas() : [],
  touch: () => touch(),
  toast: m => toast(m),
});
$("f-tags").oninput = e => {
  const seen = new Set();
  cur().tags = e.target.value.split(",").map(s => s.trim().replace(/^#+/, "")).filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  touch(); renderTagSugg(); renderList();
};
$("f-date").oninput = e => {
  const it = cur(); const wasAuto = isAutoTitle(it);
  it.date = e.target.value;
  if (wasAuto && it.date) { it.title = autoTitle(it); $("f-title").value = it.title; }
  touch();
};
$("f-cat").oninput = e => { cur().category = e.target.value; touch(); };


// ---------- Locking: a locked item can't be changed or deleted until you unlock it with your password ----------
async function verifyPassword(pw) { try { await openContainer(await window.vaultFS.read(), pw); return true; } catch { return false; } }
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

$("del-btn").onclick = () => {
  const it = cur(); if (!it) return;
  if (it.locked) return toast("It\'s locked. Unlock it first.");
  const pc = (it.photos || []).length;
  if (!confirm(`Delete "${it.title || "Untitled"}"${pc ? ` and its ${pc} photo${pc > 1 ? "s" : ""}` : ""}? This cannot be undone.`)) return;
  S.data.items = S.data.items.filter(i => i.id !== it.id);
  currentId = null; persistSoon(); renderList(); renderEditor();
};

// ---------- Photos ----------
async function photoURL(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const c = S.photos.get(id); if (!c) return "";
  const bytes = await decryptBytes(S.key, c.iv, c.ct);
  const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
  urlCache.set(id, url);
  return url;
}
function renderPhotos(it) {
  const list = it.photos || [];
  $("photos-wrap").classList.toggle("hidden", !list.length);
  const box = $("photos"); box.innerHTML = "";
  list.forEach((p, idx) => {
    const b = document.createElement("button"); b.className = "thumb loading"; b.type = "button"; b.title = "View photo";
    const img = document.createElement("img"); img.alt = "";
    b.appendChild(img); box.appendChild(b);
    b.onclick = () => openViewer(it, idx);
    const snap = S;
    photoURL(p.id).then(u => { if (S === snap) { img.src = u; b.classList.remove("loading"); } });
  });
}
// Shrink and re-save as JPEG. This also strips hidden data like GPS location from phone photos.
async function prepPhoto(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { throw new Error(/heic|heif/i.test(file.type + file.name) ? "iPhone HEIC photos aren't supported. On the iPhone, choose Settings › Camera › Formats › Most Compatible, or convert the photo to JPG first." : "That file isn't a photo this app can read."); }
  const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h); bmp.close();
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: PHOTO_QUALITY });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
}
async function addPhotos(files) {
  const it = cur(); if (!it) return toast("Open or create an entry first, then add photos.");
  if (it.locked) return toast("It\'s locked. Unlock it first to add photos.");
  files = [...files].filter(f => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
  if (!files.length) return;
  const snap = S; let added = 0;
  $("save-status").textContent = `Adding ${files.length} photo${files.length > 1 ? "s" : ""}…`;
  for (const f of files) {
    try {
      const { bytes, w, h } = await prepPhoto(f);
      if (S !== snap) return;
      const id = "p_" + crypto.randomUUID();
      snap.photos.set(id, await encryptBytes(snap.key, bytes));
      (it.photos = it.photos || []).push({ id, w, h, added: Date.now() });
      added++;
    } catch (e) { toast(e.message, 8000); }
  }
  if (added) { touch(); if (cur() === it) renderPhotos(it); }
}
$("photo-btn").onclick = () => $("photo-input").click();
$("photo-input").onchange = e => { addPhotos(e.target.files); e.target.value = ""; };

let dragDepth = 0;
const editorEl = $("editor");
editorEl.addEventListener("dragenter", e => { if (cur() && e.dataTransfer.types.includes("Files")) { dragDepth++; $("drop-hint").classList.remove("hidden"); } });
editorEl.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop-hint").classList.add("hidden"); } });
editorEl.addEventListener("dragover", e => e.preventDefault());
editorEl.addEventListener("drop", e => { e.preventDefault(); dragDepth = 0; $("drop-hint").classList.add("hidden"); addPhotos(e.dataTransfer.files); });
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => e.preventDefault());
document.addEventListener("paste", e => {
  if (!S || !cur()) return;
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
  if (files.length) { e.preventDefault(); addPhotos(files); }
});

// Viewer
let vItem = null, vIdx = 0;
async function openViewer(it, idx) {
  vItem = it; vIdx = idx;
  $("viewer").classList.remove("hidden");
  await showViewerPhoto();
}
async function showViewerPhoto() {
  const p = vItem.photos[vIdx]; if (!p) return closeViewer();
  $("v-img").src = await photoURL(p.id);
  $("v-prev").style.visibility = vIdx > 0 ? "visible" : "hidden";
  $("v-next").style.visibility = vIdx < vItem.photos.length - 1 ? "visible" : "hidden";
}
function closeViewer() { $("viewer").classList.add("hidden"); $("v-img").removeAttribute("src"); vItem = null; }
$("v-close").onclick = closeViewer;
$("v-prev").onclick = () => { if (vIdx > 0) { vIdx--; showViewerPhoto(); } };
$("v-next").onclick = () => { if (vIdx < vItem.photos.length - 1) { vIdx++; showViewerPhoto(); } };
$("viewer").addEventListener("click", e => { if (e.target.id === "viewer") closeViewer(); });
$("v-del").onclick = () => {
  if (vItem && vItem.locked) return toast("It\'s locked. Unlock it first.");
  if (!confirm("Delete this photo? This cannot be undone.")) return;
  const [p] = vItem.photos.splice(vIdx, 1);
  const u = urlCache.get(p.id); if (u) { URL.revokeObjectURL(u); urlCache.delete(p.id); }
  touch();
  const it = vItem;
  if (!it.photos.length) closeViewer(); else { vIdx = Math.min(vIdx, it.photos.length - 1); showViewerPhoto(); }
  if (cur() === it) renderPhotos(it);
};
$("v-save").onclick = async () => {
  const p = vItem.photos[vIdx];
  const a = document.createElement("a");
  a.href = await photoURL(p.id);
  a.download = `${(vItem.title || "photo").replace(/[\\/:*?"<>|]+/g, "").slice(0, 60)} ${vIdx + 1}.jpg`;
  document.body.appendChild(a); a.click(); a.remove();
};

// ---------- Save entries as PDF ----------
const escH = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
async function photoDataURL(id) {
  const c = S.photos.get(id); if (!c) return null;
  return "data:image/jpeg;base64," + b64(await decryptBytes(S.key, c.iv, c.ct));
}
async function entryHTML(it, showSecrets) {
  const meta = [];
  if (it.section === "journal" && it.date && !(it.title || "").includes(fmtDate(it.date))) meta.push(escH(fmtDate(it.date)));
  if (it.mood) meta.push(escH(it.mood));
  if (it.category) meta.push(escH(it.category));
  if ((it.tags || []).length) meta.push(escH(it.tags.map(t => "#" + t).join(" ")));
  let h = `<article><h1>${escH(it.title || "Untitled")}</h1>${meta.length ? `<div class="meta">${meta.join(" &nbsp;·&nbsp; ")}</div>` : ""}`;
  const fields = (it.fields || []).filter(f => f.k || f.v);
  if (fields.length) h += `<table class="fields">${fields.map(f => `<tr><th>${escH(f.k)}</th><td>${f.secret && !showSecrets ? "••••••••" : escH(f.v)}</td></tr>`).join("")}</table>`;
  if (it.body) h += `<div class="body">${escH(it.body)}</div>`;
  const photos = [];
  for (const p of it.photos || []) { const u = await photoDataURL(p.id); if (u) photos.push(`<img src="${u}" alt="">`); }
  if (photos.length) h += `<div class="photos">${photos.join("")}</div>`;
  return h + `<div class="foot">Created ${escH(new Date(it.created).toLocaleString())}${it.updated && it.updated !== it.created ? " · Last edited " + escH(new Date(it.updated).toLocaleString()) : ""}</div></article>`;
}
function pdfPage(title, inner) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escH(title)}</title><style>
  body { font: 12pt/1.6 "Segoe UI", system-ui, sans-serif; color: #222; margin: 0; }
  article { page-break-after: always; } article:last-child { page-break-after: auto; }
  h1 { font-size: 20pt; margin: 0 0 4px; } .meta { color: #666; margin-bottom: 14px; }
  .body { white-space: pre-wrap; margin: 12px 0; }
  table.fields { border-collapse: collapse; margin: 10px 0; } table.fields th, table.fields td { text-align: left; padding: 5px 14px 5px 0; border-bottom: 1px solid #ddd; vertical-align: top; } table.fields th { color: #555; font-weight: 600; }
  .photos { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; } .photos img { max-width: 100%; max-height: 4.2in; border-radius: 6px; page-break-inside: avoid; }
  .foot { color: #999; font-size: 9pt; margin-top: 14px; } .cover { color: #888; font-size: 10pt; margin-bottom: 18px; }
  </style></head><body>${inner}</body></html>`;
}
async function savePdf(list, name) {
  const hasSecrets = list.some(it => (it.fields || []).some(f => f.secret && f.v));
  const showSecrets = hasSecrets ? confirm("Some details are hidden (like passwords or ID numbers).\n\nOK = include them in the PDF\nCancel = show them as ••••••••") : false;
  $("save-status").textContent = "Making PDF…";
  try {
    let inner = list.length > 1 ? `<div class="cover">${escH(name)} · ${list.length} entries · saved ${escH(new Date().toLocaleDateString())}</div>` : "";
    for (const it of list) inner += await entryHTML(it, showSecrets);
    const r = await window.vaultFS.savePdf(pdfPage(name, inner), name);
    if (r && r.ok) toast("PDF saved: " + r.path + ". Note: the PDF is not encrypted, so keep it somewhere safe or delete it after printing.", 9000);
  } catch (e) { toast("Couldn't make the PDF: " + e.message, 8000); }
  finally { $("save-status").textContent = dirty ? "Saving…" : "Saved · encrypted"; }
}
$("pdf-btn").onclick = async () => { const it = cur(); if (!it) return; if (saveTimer || dirty) await persist(); savePdf([it], it.title || "Entry"); };
$("pdf-section-btn").onclick = async () => {
  if (section === "money") return toast("For Money, use 📤 Export to Excel on the Money Overview page.");
  if (section === "today" || section === "habits" || section === "goals") return toast("Open Journal, Personal Info or Notes to save a section as PDF.");
  const q = $("search").value.trim();
  let list = itemsIn(section).filter(i => matches(i, q));
  if (section === "journal") list.sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.created - b.created);
  else list.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  if (!list.length) return toast("Nothing to save in this section" + (q ? " for that search." : "."));
  const label = { journal: "Journal", info: "Personal Info", notes: "Notes" }[section];
  if (!confirm(`Save ${list.length} ${label} entr${list.length === 1 ? "y" : "ies"}${q ? ` matching "${q}"` : ""} as one PDF?`)) return;
  savePdf(list, `My ${label}${q ? " - " + q : ""} ${today()}`);
};

// ---------- Keyboard ----------
document.addEventListener("keydown", e => {
  if (!S) return;
  if (e.key === "Escape" && !$("viewer").classList.contains("hidden")) { closeViewer(); return; }
  if (!$("viewer").classList.contains("hidden")) {
    if (e.key === "ArrowLeft") $("v-prev").click();
    if (e.key === "ArrowRight") $("v-next").click();
    return;
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (k === "s") { e.preventDefault(); dirty = true; persist(); }
  if (k === "l") { e.preventDefault(); lockNow(); }
  if (k === "n" && !isPane()) { e.preventDefault(); newEntry(); }
  if (k === "f") { e.preventDefault(); $("search").focus(); }
});

// ---------- Password prompt helper ----------
function askPassword(title, text) {
  return new Promise(resolve => {
    const d = $("dlg-ask");
    $("ask-title").textContent = title; $("ask-text").textContent = text;
    $("ask-pw").value = ""; $("ask-err").textContent = "";
    const done = v => { d.close(); $("ask-ok").onclick = $("ask-cancel").onclick = null; d.onclose = null; resolve(v); };
    $("ask-ok").onclick = () => done($("ask-pw").value);
    $("ask-cancel").onclick = () => done(null);
    $("ask-pw").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); done($("ask-pw").value); } };
    d.onclose = () => resolve(null);
    d.showModal(); $("ask-pw").focus();
  });
}

// ---------- Backup / restore / import / move ----------
$("backup-btn").onclick = async () => {
  dirty = true; await persist();
  const r = await window.vaultFS.saveBackup();
  if (r.ok) toast("Backup saved: " + r.path, 6000);
  else if (r.error) toast(r.error);
};

async function restoreFlow() {
  const f = await window.vaultFS.pickFile("restore");
  if (!f) return;
  for (;;) {
    const pw = await askPassword("Restore backup", `Enter the password that "${f.name}" was made with. This will REPLACE everything currently in your vault with the backup.`);
    if (pw === null) return;
    try {
      const opened = await openContainer(f.data, pw);
      if (vaultExists && !confirm("Replace your current vault with this backup? Anything written since the backup was made will be lost.")) return;
      if (S && (saveTimer || dirty)) await persist();
      await saveChain;
      await window.vaultFS.write(f.data);
      for (const u of urlCache.values()) URL.revokeObjectURL(u);
      urlCache.clear();
      S = opened; dirty = false; vaultExists = true;
      enterApp();
      toast("Backup restored.");
      return;
    } catch (e) {
      if (e.message === "NOT_VAULT") return alert(/\.vault$/i.test(f.name) && dec.decode(new Uint8Array(f.data).subarray(0, 1)) === "{"
        ? "That's a backup from the browser version. Unlock (or create) your vault first, then use \"Import from browser version\"."
        : "That file isn't a My Vault backup.");
      alert("Wrong password for that backup. Try again.");
    }
  }
}
$("restore-btn").onclick = restoreFlow;
$("restore-btn2").onclick = restoreFlow;

$("import-btn").onclick = async () => {
  const f = await window.vaultFS.pickFile("import");
  if (!f) return;
  const text = dec.decode(new Uint8Array(f.data));
  for (;;) {
    const pw = await askPassword("Import from browser version", `Enter the password you used in the browser version (my-vault.html). Entries will be ADDED to this vault; nothing here is removed.`);
    if (pw === null) return;
    try {
      const data = await openV1(text, pw);
      const have = new Set(S.data.items.map(i => i.id));
      let n = 0;
      for (const it of data.items || []) if (!have.has(it.id)) { it.photos = it.photos || []; S.data.items.push(it); n++; }
      touch(); renderList();
      return toast(`Imported ${n} entr${n === 1 ? "y" : "ies"}.`);
    } catch (e) {
      if (e.message === "NOT_VAULT") return alert("That isn't a backup from the browser version.");
      alert("Wrong password. Try again.");
    }
  }
};

$("folder-btn").onclick = () => window.vaultFS.showInFolder();
$("move-btn").onclick = async () => {
  dirty = true; await persist();
  const r = await window.vaultFS.moveTo();
  if (r.ok) alert("Your vault is now saved at:\n" + r.path + (r.note ? "\n\n" + r.note : ""));
};

// ---------- Change password ----------
$("chpw-btn").onclick = () => { ["cp-old","cp-new1","cp-new2"].forEach(i => $(i).value = ""); $("cp-err").textContent = ""; $("dlg-pw").showModal(); };
$("cp-cancel").onclick = () => $("dlg-pw").close();
$("cp-ok").onclick = async () => {
  const err = $("cp-err"), btn = $("cp-ok");
  const oldKey = await deriveKey($("cp-old").value, S.salt);
  const main = await encryptBytes(S.key, enc.encode("check"));
  try { await decryptBytes(oldKey, main.iv, main.ct); } catch { return err.textContent = "Current password is wrong."; }
  const n = $("cp-new1").value;
  if (n.length < 8) return err.textContent = "Use at least 8 characters.";
  if (n !== $("cp-new2").value) return err.textContent = "New passwords don't match.";
  btn.disabled = true; btn.textContent = "Re-encrypting…";
  try {
    await persist(); await saveChain;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(n, salt);
    const photos = new Map();
    for (const [id, c] of S.photos) photos.set(id, await encryptBytes(key, await decryptBytes(S.key, c.iv, c.ct)));
    S.key = key; S.salt = salt; S.photos = photos;
    dirty = true; await persist();
    $("dlg-pw").close();
    alert("Password changed.\n\nOld backup copies still open with the OLD password. Save a new backup now.");
  } finally { btn.disabled = false; btn.textContent = "Change"; }
};

// ---------- Start ----------
showLock();
// ---------- Settings menu (keeps the sidebar tidy) ----------
$("settings-btn").onclick = e => { e.stopPropagation(); $("settings-menu").classList.toggle("hidden"); };
$("settings-menu").addEventListener("click", () => $("settings-menu").classList.add("hidden"));
document.addEventListener("click", e => { if (!e.target.closest("#settings-menu, #settings-btn")) $("settings-menu").classList.add("hidden"); });
document.addEventListener("keydown", e => { if (e.key === "Escape") $("settings-menu").classList.add("hidden"); });

})();

