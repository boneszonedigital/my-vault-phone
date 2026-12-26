"use strict";
/* ==========================================================================
   OneDrive sync with the phone app.
   The phone keeps one encrypted file per entry in OneDrive › Apps › My Vault:
     meta.json         the data key, locked with the phone's vault password
     items/<id>.json   one entry each, encrypted with the data key
     photos/<id>.bin   one photo each, encrypted with the data key
   This computer keeps the data key inside its own vault file (encrypted with its
   password), and swaps entries both ways. Personal Info, Money and anything
   else not on the phone stay on this computer only.
   ========================================================================== */
window.VaultSync = (() => {
  const GRAPH = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
  const GRAPH_ITEM = "https://graph.microsoft.com/v1.0/me/drive/items/";
  const SHARE = new Set(["journal", "notes", "quotes", "learned", "recordings", "books"]);
  const PK = ["today", "habits", "goals", "compass", "feedback", "tasks", "taskCats"];   // the phone's "planner" record
  const ITER = 600000;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = buf => { let s = ""; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  let host = null, dk = null, dkFor = null, running = null, again = false, timer = null, lastOk = 0;

  /* ---- crypto (same as the phone) ---- */
  async function passwordKey(pw, salt, iter) {
    const base = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function aesEnc(key, bytes, aad) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return { iv, ct: new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, bytes)) };
  }
  const aesDec = async (key, iv, ct, aad) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, ct));
  async function unlockMeta(meta, pw) {
    const kek = await passwordKey(pw, unb64(meta.salt), meta.iter || ITER);
    try { return await aesDec(kek, unb64(meta.wiv), unb64(meta.wkey), "my-vault-data-key"); } catch { throw new Error("BAD_PASSWORD"); }
  }
  async function makeMeta(pw, raw) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const w = await aesEnc(await passwordKey(pw, salt, ITER), raw, "my-vault-data-key");
    return { app: "my-vault-sync", v: 1, iter: ITER, salt: b64(salt), wiv: b64(w.iv), wkey: b64(w.ct), changed: Date.now() };
  }
  async function dataKey(st) {
    if (!dk || dkFor !== st.dk) { dk = await crypto.subtle.importKey("raw", unb64(st.dk), "AES-GCM", false, ["encrypt", "decrypt"]); dkFor = st.dk; }
    return dk;
  }

  /* ---- OneDrive, through the main process ---- */
  class NeedsSignIn extends Error {}
  async function req(method, url, body, type) {
    const r = await window.oneDrive.req({ method, url, body, type });
    if (r.needsSignIn) throw new NeedsSignIn("sign in");
    if (r.status === 0) throw new Error("offline");
    return r;
  }
  const pathUrl = p => `${GRAPH}:/${p.split("/").map(encodeURIComponent).join("/")}`;
  async function getJSON(path) {
    const m = await req("GET", pathUrl(path) + "?$select=id,eTag");
    if (m.status === 404) return null;
    if (m.status !== 200) throw new Error("OneDrive error " + m.status);
    const info = JSON.parse(dec.decode(m.body));
    const c = await req("GET", GRAPH_ITEM + info.id + "/content");
    if (c.status !== 200) throw new Error("OneDrive download error " + c.status);
    return { etag: info.eTag, data: JSON.parse(dec.decode(c.body)) };
  }
  async function put(path, body, type) {
    const r = await req("PUT", pathUrl(path) + ":/content", body, type);
    if (r.status !== 200 && r.status !== 201) throw new Error("OneDrive upload error " + r.status);
    return JSON.parse(dec.decode(r.body)).eTag;
  }
  async function list(folder) {
    let url = pathUrl(folder) + ":/children?$select=id,name,eTag&$top=999";
    const out = [];
    while (url) {
      const r = await req("GET", url);
      if (r.status === 404) return out;
      if (r.status !== 200) throw new Error("OneDrive list error " + r.status);
      const j = JSON.parse(dec.decode(r.body));
      out.push(...j.value); url = j["@odata.nextLink"] || null;
    }
    return out;
  }
  async function download(id) {
    const r = await req("GET", GRAPH_ITEM + id + "/content");
    if (r.status !== 200) throw new Error("OneDrive download error " + r.status);
    return r.body;
  }

  /* ---- the planner (Today, Habits, Goals, Compass) as one record ---- */
  function plannerOf(data) {
    const p = { id: "planner", section: "planner", created: data.plannerCreated || Date.now(), updated: data.plannerUpdated || 0 };
    for (const k of PK) if (data[k] !== undefined) p[k] = data[k];
    return p;
  }
  const byId = (a, b, newerIsA) => {   // union of two arrays of {id}; the newer side wins a tie
    const m = new Map();
    for (const x of (newerIsA ? b : a) || []) m.set(x.id, x);
    for (const x of (newerIsA ? a : b) || []) m.set(x.id, x);
    return [...m.values()];
  };
  // First time this computer meets the phone: keep everything from both sides.
  function mergePlanner(L, R) {
    const rNew = (R.updated || 0) >= (L.updated || 0), N = rNew ? R : L, O = rNew ? L : R, out = {};
    out.habits = byId(O.habits, N.habits, false).map(h => {
      const o = (O.habits || []).find(x => x.id === h.id); return o && o !== h ? { ...h, log: { ...(o.log || {}), ...(h.log || {}) } } : h;
    });
    out.goals = byId(O.goals, N.goals, false);
    if (N.tasks || O.tasks) out.tasks = byId(O.tasks, N.tasks, false);
    if (N.taskCats || O.taskCats) out.taskCats = [...new Set([...(N.taskCats || []), ...(O.taskCats || [])])];
    const days = {}, od = (O.today && O.today.days) || {}, nd = (N.today && N.today.days) || {};
    for (const k of new Set([...Object.keys(od), ...Object.keys(nd)])) {
      const a = od[k], b = nd[k];
      if (!a || !b) { days[k] = a || b; continue; }
      days[k] = { ...a, ...b, top: byId(a.top, b.top, false), morning: { ...(a.morning || {}), ...(b.morning || {}) }, evening: { ...(a.evening || {}), ...(b.evening || {}) }, eveningNote: b.eveningNote || a.eveningNote };
    }
    out.today = { ...(O.today || {}), ...(N.today || {}), days };
    if (N.compass || O.compass) {
      const nc = N.compass || {}, oc = O.compass || {};
      const areas = (nc.areas || oc.areas || []).map(a => {
        const o = (oc.areas || []).find(x => x.id === a.id) || {};
        const r = { ...o, ...a }; for (const k of ["best", "virtue", "next"]) if (!a[k] && o[k]) r[k] = o[k]; return r;
      });
      out.compass = { ...oc, ...nc, areas, practice: nc.practice || oc.practice || null, past: byId(oc.past, nc.past, false) };
    }
    const fb = {}, of = O.feedback || {}, nf = N.feedback || {};
    for (const k of new Set([...Object.keys(of), ...Object.keys(nf)])) {
      const seen = new Set(), all = [];
      for (const f of [...(of[k] || []), ...(nf[k] || [])]) { const key = f.date + "|" + f.text.slice(0, 40); if (!seen.has(key)) { seen.add(key); all.push(f); } }
      fb[k] = all.sort((x, y) => x.date - y.date);
    }
    out.feedback = fb;
    return out;
  }

  /* ---- photos: this computer's copy is locked with its own password key ---- */
  async function photoUp(S, st, id) {
    const c = S.photos.get(id); if (!c) return;
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: c.iv }, S.key, c.ct));
    const e = await aesEnc(await dataKey(st), plain, "photo:" + id);
    const body = new Uint8Array(12 + e.ct.length); body.set(e.iv, 0); body.set(e.ct, 12);
    await put(`photos/${id}.bin`, body, "application/octet-stream");
    st.photosUp[id] = 1;
  }
  async function photoDown(S, st, id) {
    const r = await req("GET", pathUrl(`photos/${id}.bin`) + ":/content");
    if (r.status !== 200) return false;
    const b = r.body, plain = await aesDec(await dataKey(st), b.slice(0, 12), b.slice(12), "photo:" + id);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    S.photos.set(id, { iv, ct: new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, S.key, plain)) });
    st.photosUp[id] = 1; return true;
  }

  /* ---- one sync round ---- */
  async function syncOnce() {
    const S = host.getS(); if (!S || !S.data.sync || !S.data.sync.on) return;
    const st = S.data.sync; st.etags = st.etags || {}; st.synced = st.synced || {}; st.sec = st.sec || {}; st.photosUp = st.photosUp || {}; st.tomb = st.tomb || {};
    const alive = () => host.getS() === S;
    const changed = new Set(); let plannerChanged = false;
    const key = await dataKey(st);

    // 1. Password settings
    const remote = await getJSON("meta.json");
    if (!alive()) return;
    if (!remote) {                                  // the OneDrive folder was emptied: put everything back
      st.metaEtag = await put("meta.json", JSON.stringify(st.meta), "application/json");
      st.etags = {}; st.synced = {}; st.photosUp = {};
    } else if (remote.etag !== st.metaEtag) { st.meta = remote.data; st.metaEtag = remote.etag; }   // e.g. password changed on the phone

    // 2. Bring in what changed elsewhere
    const files = await list("items");
    for (const f of files) {
      if (!alive()) return;
      if (!f.name.endsWith(".json")) continue;
      const id = f.name.slice(0, -5);
      if (st.etags[id] === f.eTag) continue;
      let r;
      try { const raw = JSON.parse(dec.decode(await download(f.id))); r = JSON.parse(dec.decode(await aesDec(key, unb64(raw.iv), unb64(raw.ct), "item:" + id))); }
      catch { console.warn("skipping unreadable entry", id); continue; }
      if (!alive()) return;
      if (id === "planner") {
        const L = plannerOf(S.data);
        if (!st.synced.planner) {                   // first meeting: merge both sides
          Object.assign(S.data, mergePlanner(L, r)); S.data.plannerUpdated = Date.now(); plannerChanged = true;
        } else if ((r.updated || 0) > (L.updated || 0)) {
          for (const k of PK) S.data[k] = r[k] !== undefined ? r[k] : S.data[k];
          S.data.plannerUpdated = r.updated; st.synced.planner = r.updated; plannerChanged = true;
        }
        st.etags[id] = f.eTag;
        continue;
      }
      const items = S.data.items, idx = items.findIndex(i => i.id === id), l = idx >= 0 ? items[idx] : null;
      if (r.deleted) {
        if (l && (l.updated || 0) <= r.updated) { items.splice(idx, 1); changed.add(id); }
        if (!l || (l.updated || 0) <= r.updated) { st.tomb[id] = r.updated; delete st.synced[id]; }
        st.etags[id] = f.eTag; continue;
      }
      if (l && host.isEditing(id)) continue;        // you're typing in it right now; next round settles it
      if (!l && st.tomb[id] && st.tomb[id] >= r.updated) { st.etags[id] = f.eTag; continue; }
      if (!l || (r.updated || 0) > (l.updated || 0)) {
        if (l) items[idx] = r; else items.push(r);
        delete st.tomb[id];
        st.synced[id] = r.updated; st.sec[id] = r.section; changed.add(id);
        for (const p of r.photos || []) if (!S.photos.has(p.id)) { try { await photoDown(S, st, p.id); } catch {} }
      }
      st.etags[id] = f.eTag;
    }
    if (!alive()) return;

    // 3. Send what changed here (photos first, so the phone never sees an entry without its photo)
    for (const it of S.data.items.slice()) {
      if (!SHARE.has(it.section) || st.synced[it.id] === it.updated) continue;
      for (const p of it.photos || []) if (!st.photosUp[p.id]) await photoUp(S, st, p.id);
      const e = await aesEnc(key, enc.encode(JSON.stringify(it)), "item:" + it.id);
      const sentAt = it.updated;
      st.etags[it.id] = await put(`items/${it.id}.json`, JSON.stringify({ v: 1, iv: b64(e.iv), ct: b64(e.ct) }), "application/json");
      st.synced[it.id] = sentAt; st.sec[it.id] = it.section; delete st.tomb[it.id];
      if (!alive()) return;
    }
    const P = plannerOf(S.data);
    if (PK.some(k => P[k] !== undefined) && st.synced.planner !== P.updated) {
      if (!P.updated) { S.data.plannerUpdated = P.updated = Date.now(); }
      const e = await aesEnc(key, enc.encode(JSON.stringify(P)), "item:planner");
      st.etags.planner = await put("items/planner.json", JSON.stringify({ v: 1, iv: b64(e.iv), ct: b64(e.ct) }), "application/json");
      st.synced.planner = P.updated;
    }
    // 4. Entries deleted here
    const here = new Set(S.data.items.map(i => i.id));
    for (const id of Object.keys(st.synced)) {
      if (id === "planner" || here.has(id)) continue;
      const tomb = { id, section: st.sec[id] || "notes", deleted: true, updated: Date.now() };
      const e = await aesEnc(key, enc.encode(JSON.stringify(tomb)), "item:" + id);
      st.etags[id] = await put(`items/${id}.json`, JSON.stringify({ v: 1, iv: b64(e.iv), ct: b64(e.ct) }), "application/json");
      st.tomb[id] = tomb.updated; delete st.synced[id];
    }
    if (!alive()) return;
    host.persist();
    if (changed.size || plannerChanged) host.applied(changed, plannerChanged);
  }

  function status(text, state) { host.status(text, state); }
  async function sync() {
    const S = host.getS(); if (!S || !S.data.sync || !S.data.sync.on) return;
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        if (!navigator.onLine) { status("📴 Offline. Syncs when you're back online.", "idle"); return; }
        status("☁ Syncing…", "busy");
        await syncOnce();
        lastOk = Date.now();
        status("☁ Synced " + new Date(lastOk).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), "ok");
      } catch (e) {
        if (e instanceof NeedsSignIn) status("⚠ Click to sign in to OneDrive again", "signin");
        else status("⚠ Sync problem. Click to try again.", "warn");
        console.warn("sync failed", e);
      } finally {
        running = null;
        if (again) { again = false; soon(1500); }
      }
    })();
    return running;
  }
  function soon(ms = 6000) { clearTimeout(timer); timer = setTimeout(sync, ms); }
  setInterval(() => { const S = host && host.getS(); if (S && S.data.sync && S.data.sync.on && document.visibilityState === "visible") sync(); }, 90 * 1000);
  window.addEventListener("online", () => soon(1500));

  /* ---- connect / disconnect ---- */
  async function connect() {
    const S = host.getS(); if (!S) return;
    status("Opening Microsoft sign-in…", "busy");
    const r = await window.oneDrive.signIn();
    if (!r.ok) { status(r.error === "closed" ? "" : "⚠ Sign-in didn't finish: " + r.error, r.error === "closed" ? "off" : "warn"); return false; }
    status("☁ Checking your OneDrive…", "busy");
    let remote;
    try { remote = await getJSON("meta.json"); } catch (e) { status("⚠ Couldn't reach OneDrive: " + e.message, "warn"); return false; }
    let raw, meta, metaEtag;
    if (remote) {
      for (;;) {
        const pw = await host.askPassword("Your phone's My Vault password", "Your phone's vault is already in OneDrive. Type the password you use to unlock My Vault on the phone. (If it's the same as this computer's, type that.)");
        if (pw === null) { status("", "off"); await window.oneDrive.signOut(); return false; }
        try { raw = await unlockMeta(remote.data, pw); break; } catch { alert("That's not the phone's password. Try again."); }
      }
      meta = remote.data; metaEtag = remote.etag;
    } else {
      for (;;) {
        const pw = await host.askPassword("Choose the password for syncing", "Your phone will use this password to open My Vault. Type this computer's vault password to use the same one.");
        if (pw === null) { status("", "off"); await window.oneDrive.signOut(); return false; }
        if (pw.length >= 8 && await host.verifyPassword(pw)) { raw = crypto.getRandomValues(new Uint8Array(32)); meta = await makeMeta(pw, raw); break; }
        alert("That's not this computer's vault password. Try again.");
      }
      metaEtag = await put("meta.json", JSON.stringify(meta), "application/json");
    }
    if (host.getS() !== S) return false;
    S.data.sync = { on: true, meta, metaEtag, dk: b64(raw), etags: {}, synced: {}, sec: {}, photosUp: {}, tomb: {}, since: Date.now() };
    host.persist();
    await sync();
    return true;
  }
  async function disconnect() {
    const S = host.getS(); if (!S) return;
    if (S.data.sync) S.data.sync.on = false;
    await window.oneDrive.signOut();
    host.persist(); status("", "off");
  }
  async function reconnect() {
    const r = await window.oneDrive.signIn();
    if (r.ok) return sync();
    status("⚠ Sign-in didn't finish", "signin");
  }
  async function start() {
    const S = host.getS();
    if (!S || !S.data.sync || !S.data.sync.on) { status("", "off"); return; }
    const s = await window.oneDrive.status();
    if (!s.connected) { status("⚠ Click to sign in to OneDrive again", "signin"); return; }
    sync();
  }
  return { init(h) { host = h; }, connect, disconnect, reconnect, sync, soon, start, isOn: () => { const S = host && host.getS(); return !!(S && S.data.sync && S.data.sync.on); }, _merge: mergePlanner };
})();
