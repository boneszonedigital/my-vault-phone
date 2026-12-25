"use strict";
/* ==========================================================================
   💬 Quotes, 📚 Things I've learned, 🎧 Recordings: "my collection".
   They're ordinary entries (saved and encrypted like notes). Extra details live in it.x,
   and it.area links an entry to a Compass area. Shared by the phone and computer apps.
   ========================================================================== */
window.VaultCollection = (() => {
  const $ = id => document.getElementById(id);
  let host = null;   // { add(item), areas(), touch() }
  const SECTIONS = {
    quotes: { label: "Quotes", one: "quote", icon: "💬", body: "Quote", hideTitle: true, placeholder: "Type or paste the quote…",
      fields: [{ k: "author", label: "Who said it" }, { k: "source", label: "Where it's from (book, talk, etc.)" }, { k: "why", label: "Why it matters to me", multi: true }] },
    learned: { label: "Things I've learned", one: "lesson", icon: "📚", body: "What I learned", hideTitle: true, placeholder: "What did you learn?",
      fields: [{ k: "where", label: "Where I learned it" }, { k: "use", label: "How I'll use it", multi: true }] },
    recordings: { label: "Recordings", one: "recording", icon: "🎧", body: "Notes or transcript", hideTitle: false, placeholder: "Notes, key points, or the transcript…",
      fields: [{ k: "speaker", label: "Speaker" }, { k: "kind", label: "Type", options: ["", "Audio", "Video", "Podcast", "Talk"] }, { k: "link", label: "Link", copy: true }] },
  };
  const is = sec => !!SECTIONS[sec];
  const short = (s, n) => { s = (s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  }

  function setup(it) { if (is(it.section)) { it.x = {}; it.fav = false; } }
  function onBody(it) { if (is(it.section) && SECTIONS[it.section].hideTitle) it.title = short(it.body, 70); }
  function title(it) {
    const s = SECTIONS[it.section];
    if (!s) return it.title || "Untitled";
    const t = it.section === "quotes" ? (it.body ? "“" + short(it.body, 80) + "”" : "New quote") : (it.title || (it.body ? short(it.body, 80) : "Untitled"));
    return (it.fav ? "⭐ " : "") + t;
  }
  function meta(it) {
    const x = it.x || {}, a = areaName(it.area);
    const bits = it.section === "quotes" ? [x.author && "— " + x.author, x.source]
      : it.section === "recordings" ? [x.speaker, x.kind] : [x.where, new Date(it.created).toLocaleDateString()];
    return [...bits, a].filter(Boolean).join(" · ") || new Date(it.updated).toLocaleDateString();
  }
  const text = it => Object.values(it.x || {}).join(" ") + " " + (areaName(it.area) || "");
  function areaName(id) { if (!id || !host) return ""; const a = (host.areas() || []).find(z => z.id === id); return a ? a.icon + " " + a.name : ""; }

  // Extra fields under the title, plus the Compass area and favourite star.
  function decorate(it) {
    const box = $("xfields"); box.innerHTML = "";
    const s = SECTIONS[it.section];
    $("f-title").classList.toggle("hidden", !!(s && s.hideTitle));
    $("f-title").placeholder = s ? "Title" : "Title";
    $("f-body").placeholder = s ? s.placeholder : "";
    if (s) $("body-lbl").textContent = s.body;
    const showArea = s || it.section === "notes" || it.section === "journal";
    if (!showArea) return;
    const row = el("div", { class: "xrow" });
    const areas = host.areas() || [];
    const sel = el("select", { class: "xarea", title: "Which part of your compass does this belong to?" },
      el("option", { value: "" }, "🧭 Compass area…"), ...areas.map(a => { const o = el("option", { value: a.id }, a.icon + " " + a.name); if (a.id === it.area) o.selected = true; return o; }));
    sel.onchange = () => { it.area = sel.value || null; host.touch(); };
    row.append(sel);
    if (s) {
      const fav = el("button", { type: "button", class: "xfav" + (it.fav ? " on" : ""), title: "Favorite" }, it.fav ? "⭐ Favorite" : "☆ Favorite");
      fav.onclick = () => { it.fav = !it.fav; host.touch(); decorate(it); };
      row.append(fav);
    }
    box.append(row);
    if (!s) return;
    it.x = it.x || {};
    for (const f of s.fields) {
      const wrap = el("div", { class: "xfield" }, el("label", { class: "lbl" }, f.label));
      let input;
      if (f.options) { input = el("select", {}, ...f.options.map(o => { const op = el("option", { value: o }, o || "—"); if ((it.x[f.k] || "") === o) op.selected = true; return op; })); input.onchange = () => { it.x[f.k] = input.value; host.touch(); }; }
      else { input = el(f.multi ? "textarea" : "input", { class: f.multi ? "xmulti" : "" }); input.value = it.x[f.k] || ""; input.oninput = () => { it.x[f.k] = input.value; host.touch(); }; }
      if (f.copy) {
        const line = el("div", { class: "xcopy" }, input, el("button", { type: "button", class: "thumb-ok", onclick: async () => {
          if (!input.value.trim()) return;
          try { await navigator.clipboard.writeText(input.value.trim()); } catch {}
          host.toast("Link copied. Paste it into your web browser.");
        } }, "📋 Copy link"));
        wrap.append(line);
      } else wrap.append(input);
      box.append(wrap);
    }
  }

  // "Paste many quotes": one per line, author after a dash.
  function parseQuotes(textIn) {
    const out = [];
    for (let line of textIn.split(/\r?\n/)) {
      line = line.trim(); if (!line) continue;
      let author = "";
      const m = line.match(/^(.*\S)\s+[—–~-]{1,2}\s*([^—–~"“”]{2,80})$/);
      if (m) { line = m[1]; author = m[2].trim(); }
      line = line.replace(/^["“”']+|["“”']+$/g, "").trim();
      if (line) out.push({ body: line, author });
    }
    return out;
  }
  function bulkDialog() {
    let d = $("dlg-bulk");
    if (!d) {
      d = el("dialog", { id: "dlg-bulk" },
        el("h3", {}, "📋 Paste many quotes"),
        el("p", { class: "small" }, "One quote per line. Put who said it after a dash, like:  The obstacle is the way. — Marcus Aurelius"),
        el("textarea", { id: "bulk-text", class: "bulk-text", placeholder: "Paste your quotes here, one per line…" }),
        el("p", { class: "small" }, "Or pick a text file (.txt) of quotes: ", el("input", { type: "file", id: "bulk-file", accept: ".txt,.csv,text/plain" })),
        el("div", { class: "actions" }, el("button", { id: "bulk-cancel", type: "button" }, "Cancel"), el("button", { id: "bulk-ok", type: "button", class: "primary" }, "Add quotes")));
      document.body.append(d);
      $("bulk-cancel").onclick = () => d.close();
      $("bulk-file").onchange = async e => { const f = e.target.files[0]; if (!f) return; const t = await f.text(); $("bulk-text").value = ($("bulk-text").value ? $("bulk-text").value + "\n" : "") + t; e.target.value = ""; };
      $("bulk-ok").onclick = () => {
        const qs = parseQuotes($("bulk-text").value);
        if (!qs.length) return d.close();
        const now = Date.now();
        qs.forEach((q, i) => host.add({ id: crypto.randomUUID(), section: "quotes", title: short(q.body, 70), body: q.body, x: { author: q.author }, fav: false, tags: [], photos: [], created: now + i, updated: now + i }));
        d.close(); host.toast(`Added ${qs.length} quote${qs.length === 1 ? "" : "s"}.`);
      };
    }
    $("bulk-text").value = "";
    d.showModal(); $("bulk-text").focus();
  }

  return { init(h) { host = h; }, SECTIONS, is, setup, onBody, title, meta, text, decorate, bulkDialog, parseQuotes, areaName };
})();
