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
    books: { label: "Books", one: "book", icon: "📕", body: "Summary", hideTitle: false, placeholder: "The big picture, in your words or pasted from Claude…",
      fields: [{ k: "author", label: "Author" }, { k: "lessons", label: "Top lessons", multi: true }, { k: "cheat", label: "Cheat sheet", multi: true }] },
  };
  const BOOK_PROMPT = `Read the whole book I attached, in sections. Use only the book, not
outside summaries. Never invent quotes or page numbers. Tell me if
any part can't be read.

1. BIG PICTURE: the problem, the author's answer and the one main
   message, in under 150 words.
2. CHAPTER MAP: two or three sentences per chapter.
3. TOP 7 LESSONS, ranked: what it means, why it matters, a
   real-life example and one action for today.
4. BEST EXERCISES: up to 3, with how to do them.
5. PUSH BACK: what's well supported, what's opinion, and what to be
   careful with.
6. QUESTIONS: ask me 5, one at a time, and wait for my answers.
7. MY 30 DAYS: from my answers, pick ONE practice, with a daily
   action and a weekly check.
8. FOR MY COMPASS: up to 3 lessons, each tagged Energy, Work, Love
   or Freedom. Flag any that conflict with what's already there.
   (I'll paste my compass if you need it.)
9. REMEMBER IT: a one-page cheat sheet and 10 flashcards.`;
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

  function setup(it) { if (is(it.section)) { it.x = {}; it.fav = false; } if (it.section === "books") { it.x.cards = []; it.x.compass = []; } }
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
      : it.section === "recordings" ? [x.speaker, x.kind]
      : it.section === "books" ? [x.author, x.cards && x.cards.length && x.cards.length + " flashcards"] : [x.where, new Date(it.created).toLocaleDateString()];
    return [...bits, a].filter(Boolean).join(" · ") || new Date(it.updated).toLocaleDateString();
  }
  const text = it => Object.values(it.x || {}).map(v => Array.isArray(v) ? v.map(o => Object.values(o).join(" ")).join(" ") : v).join(" ") + " " + (areaName(it.area) || "");
  function areaName(id) { if (!id || !host) return ""; const a = (host.areas() || []).find(z => z.id === id); return a ? a.icon + " " + a.name : ""; }

  // Extra fields under the title, plus the Compass area and favourite star.
  function decorate(it) {
    const fbb = $("fb-btn");
    if (fbb) { fbb.classList.toggle("hidden", it.section === "info"); const n = (it.feedback || []).length; fbb.innerHTML = "🤖<span class=\"lb\"> Feedback" + (n ? " (" + n + ")" : "") + "</span>"; }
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
        const line = el("div", { class: "xcopy" }, input, el("button", { type: "button", class: "keep", onclick: async () => {
          if (!input.value.trim()) return;
          try { await navigator.clipboard.writeText(input.value.trim()); } catch {}
          host.toast("Link copied. Paste it into your web browser.");
        } }, "📋 Copy link"));
        wrap.append(line);
      } else wrap.append(input);
      box.append(wrap);
    }
    if (it.section === "books") box.append(bookExtras(it));
  }

  /* ---------- 📕 Books: flashcards and lessons for the compass ---------- */
  function bookExtras(it) {
    const x = it.x; x.cards = x.cards || []; x.compass = x.compass || [];
    const out = el("div", { class: "bookx" });
    // flashcards
    const ch = el("div", { class: "xrow" }, el("div", { class: "lbl grow" }, `🃏 Flashcards (${x.cards.length})`),
      x.cards.length && el("button", { type: "button", class: "keep primary", onclick: () => study(it) }, "▶ Study"),
      el("button", { type: "button", onclick: () => pasteDialog("📋 Paste flashcards", "Paste the flashcards from Claude. Lines starting with Q: and A: work, or “question | answer” on one line.", t => {
        const cards = parseCards(t); if (!cards.length) return host.toast("No flashcards found. Use Q: and A: lines.");
        x.cards.push(...cards); host.touch(); decorate(it); host.toast(`Added ${cards.length} flashcards.`);
      }) }, "📋 Paste cards"));
    out.append(ch);
    x.cards.forEach((c, i) => {
      const q = el("input", { type: "text", placeholder: "Question" }); q.value = c.q || ""; q.oninput = () => { c.q = q.value; host.touch(); };
      const a = el("input", { type: "text", placeholder: "Answer" }); a.value = c.a || ""; a.oninput = () => { c.a = a.value; host.touch(); };
      out.append(el("div", { class: "card-row" }, el("span", { class: "small" }, String(i + 1)), q, a,
        el("button", { type: "button", class: "ghost", title: "Remove card", onclick: () => { x.cards.splice(i, 1); host.touch(); decorate(it); } }, "×")));
    });
    out.append(el("button", { type: "button", class: "ghost addrow", onclick: () => { x.cards.push({ q: "", a: "" }); host.touch(); decorate(it); const qs = out.ownerDocument.querySelectorAll(".card-row input"); const n = $("xfields").querySelectorAll(".card-row input"); if (n.length) n[n.length - 2].focus(); } }, "＋ Add a card"));
    // lessons for the compass
    out.append(el("div", { class: "lbl" }, "🧭 Add to my compass (up to 3 lessons)"));
    const areas = host.areas() || [];
    x.compass.forEach((l, i) => {
      const t = el("input", { type: "text", placeholder: "The lesson, in a few words" }); t.value = l.text || ""; t.oninput = () => { l.text = t.value; host.touch(); };
      const sel = el("select", {}, el("option", { value: "" }, "Area…"), ...areas.map(a => { const o = el("option", { value: a.id }, a.icon + " " + a.name); if (a.id === l.area) o.selected = true; return o; }));
      sel.onchange = () => { l.area = sel.value || null; host.touch(); };
      out.append(el("div", { class: "card-row" }, t, sel,
        el("button", { type: "button", class: "keep", title: "Practice this for 30 days", onclick: () => {
          if (!l.text || !l.text.trim()) return host.toast("Type the lesson first.");
          if (window.VaultPlanner.startPractice(l.text.trim(), l.area || null, it.title || "a book")) host.toast("🎯 30-day practice started. Check it off on Today.");
        } }, "🎯 30 days"),
        el("button", { type: "button", class: "ghost", title: "Remove", onclick: () => { x.compass.splice(i, 1); host.touch(); decorate(it); } }, "×")));
    });
    if (x.compass.length < 3) out.append(el("button", { type: "button", class: "ghost addrow", onclick: () => { x.compass.push({ text: "", area: it.area || null }); host.touch(); decorate(it); } }, "＋ Add a lesson"));
    return out;
  }
  function parseCards(t) {
    const cards = []; let curq = null;
    for (let line of t.split(/\r?\n/)) {
      line = line.replace(/\*\*/g, "").trim(); if (!line) continue;
      let m;
      if ((m = line.match(/^(?:\d+[.)]\s*)?(?:Q|Question)\s*\d*\s*[:.)-]\s*(.+)$/i))) { curq = { q: m[1].trim(), a: "" }; cards.push(curq); }
      else if ((m = line.match(/^(?:A|Answer)\s*\d*\s*[:.)-]\s*(.+)$/i)) && curq) { curq.a = m[1].trim(); curq = null; }
      else if (line.includes("|")) { const [q, ...a] = line.split("|"); if (q.trim() && a.join("|").trim()) cards.push({ q: q.replace(/^\d+[.)]\s*/, "").trim(), a: a.join("|").trim() }); }
      else if (curq && !curq.a) curq.q += " " + line;
    }
    return cards.filter(c => c.q && c.a);
  }
  function study(it) {
    const cards = (it.x.cards || []).filter(c => c.q); if (!cards.length) return;
    let i = 0, flipped = false, order = cards.map((_, k) => k);
    let d = $("dlg-cards");
    if (!d) { d = el("dialog", { id: "dlg-cards" }); document.body.append(d); }
    const draw = () => {
      const c = cards[order[i]];
      d.innerHTML = "";
      d.append(el("h3", {}, "🃏 " + (it.title || "Flashcards")),
        el("div", { class: "small" }, `Card ${i + 1} of ${cards.length}`),
        el("div", { class: "flash" + (flipped ? " back" : ""), onclick: () => { flipped = !flipped; draw(); } },
          el("div", { class: "small" }, flipped ? "Answer" : "Question"), el("div", { class: "ftext" }, flipped ? c.a : c.q), el("div", { class: "small" }, "Tap to flip")),
        el("div", { class: "actions" },
          el("button", { type: "button", onclick: () => { order.sort(() => Math.random() - .5); i = 0; flipped = false; draw(); } }, "🔀 Shuffle"),
          el("span", { class: "grow" }),
          el("button", { type: "button", disabled: i === 0, onclick: () => { i--; flipped = false; draw(); } }, "‹ Back"),
          el("button", { type: "button", class: "primary", onclick: () => { if (i < cards.length - 1) { i++; flipped = false; draw(); } else d.close(); } }, i < cards.length - 1 ? "Next ›" : "Done"),
          el("button", { type: "button", onclick: () => d.close() }, "Close")));
    };
    draw(); d.showModal();
  }
  function pasteDialog(title, hint, onOk) {
    let d = $("dlg-paste"); if (d) d.remove();
    d = el("dialog", { id: "dlg-paste" });
    const ta = el("textarea", { class: "bulk-text" });
    const file = el("input", { type: "file", accept: ".txt,.md,.csv,text/plain" });
    file.onchange = async () => { const f = file.files[0]; if (f) ta.value = (ta.value ? ta.value + "\n" : "") + await f.text(); file.value = ""; };
    d.append(el("h3", {}, title), el("p", { class: "small" }, hint), ta, el("p", { class: "small" }, "Or pick a text file: ", file),
      el("div", { class: "actions" }, el("button", { type: "button", onclick: () => d.close() }, "Cancel"),
        el("button", { type: "button", class: "primary", onclick: () => { const v = ta.value; d.close(); if (v.trim()) onOk(v); } }, "Add")));
    document.body.append(d); d.showModal(); ta.focus();
  }

  /* ---------- 🤖 Get feedback: copy one thing out for Claude, paste the answer back ---------- */
  const ASKS = [
    { id: "challenge", label: "Challenge my thinking", text: "Challenge my thinking on this. Point out weak spots, blind spots and assumptions I'm making, and ask me the hard questions." },
    { id: "quiz", label: "Quiz me on this", text: "Quiz me on this. Ask one question at a time, wait for my answer, then tell me how I did before the next one." },
    { id: "apply", label: "Help me apply this", text: "Help me apply this to my life. Give me specific, practical steps I can start this week." },
    { id: "summarize", label: "Summarize this", text: "Summarize this in plain words: the main points and what matters most." },
    { id: "own", label: "My own question", text: "" },
  ];
  async function copyText(t, ta) {
    try { await navigator.clipboard.writeText(t); return true; }
    catch { try { ta.select(); return document.execCommand("copy"); } catch { return false; } }
  }
  const stamp = ts => new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  // opts: { title, text, history (array, newest added last), save() }
  function feedback(opts) {
    let d = $("dlg-fb"); if (d) d.remove();
    d = el("dialog", { id: "dlg-fb", class: "fbdlg" });
    let ask = ASKS[0];
    const own = el("textarea", { class: "xmulti hidden", placeholder: "Type what you want Claude to do with this…" });
    const preview = el("textarea", { class: "fbprev", readonly: true });
    const full = () => (ask.id === "own" ? own.value.trim() || "Give me feedback on this." : ask.text) + "\n\nHere it is, from my private journal app:\n\n" + opts.text;
    const upd = () => { preview.value = full(); };
    const chips = el("div", { class: "fbchips" }, ...ASKS.map(a => el("button", { type: "button", class: a === ask ? "on" : "", onclick: e => {
      ask = a; chips.querySelectorAll("button").forEach(b => b.classList.toggle("on", b === e.currentTarget)); own.classList.toggle("hidden", a.id !== "own"); if (a.id === "own") own.focus(); upd();
    } }, a.label)));
    own.oninput = upd;
    const answer = el("textarea", { class: "fbans", placeholder: "Paste Claude's answer here…" });
    const file = el("input", { type: "file", accept: ".txt,.md,text/plain" });
    file.onchange = async () => { const f = file.files[0]; if (f) answer.value = (answer.value ? answer.value + "\n\n" : "") + await f.text(); file.value = ""; };
    const hist = el("div", { class: "fbhist" });
    const drawHist = () => {
      hist.innerHTML = "";
      const h = opts.history || [];
      if (!h.length) return;
      hist.append(el("div", { class: "lbl" }, `Saved answers (${h.length})`));
      for (const f of h.slice().reverse())
        hist.append(el("details", {}, el("summary", {}, stamp(f.date) + " · " + f.ask), el("div", { class: "fbtext" }, f.text)));
    };
    d.append(
      el("h3", {}, "🤖 Get feedback"), el("div", { class: "small" }, opts.title),
      el("div", { class: "lbl" }, "1. What do you want?"), chips, own,
      el("div", { class: "lbl" }, "2. This is exactly what gets copied (nothing else from your vault):"), preview,
      el("div", { class: "actions" }, el("button", { type: "button", class: "primary", onclick: async e => {
        const btn = e.currentTarget, ok = await copyText(full(), preview);
        btn.textContent = ok ? "✓ Copied" : "Select the text above and copy it";
        host.toast(ok ? "Copied. Paste it into a Claude chat." : "Couldn't copy. Select the text and copy it yourself.");
      } }, "📋 Copy it")),
      el("p", { class: "small" }, "Paste it into a Claude chat. When you get the answer, copy it and paste it below (or pick a saved text file)."),
      el("div", { class: "lbl" }, "3. Claude's answer"), answer, el("p", { class: "small" }, "Or pick a file: ", file),
      el("div", { class: "actions" },
        el("button", { type: "button", onclick: () => d.close() }, "Close"),
        el("button", { type: "button", class: "primary", onclick: () => {
          if (!answer.value.trim()) return answer.focus();
          opts.history.push({ date: Date.now(), ask: ask.id === "own" ? (own.value.trim().slice(0, 60) || "My own question") : ask.label, text: answer.value.trim() });
          opts.save(); answer.value = ""; drawHist(); host.toast("💾 Answer saved.");
        } }, "💾 Save answer")),
      hist);
    upd(); drawHist();
    document.body.append(d); d.showModal();
  }
  const KIND = { journal: "Journal entry", notes: "Note", quotes: "Quote", learned: "Something I learned", recordings: "Recording", books: "Book" };
  function entryText(it) {
    const s = SECTIONS[it.section], x = it.x || {}, out = [`[${KIND[it.section] || "Entry"}]`];
    if (it.title && !(s && s.hideTitle)) out.push("Title: " + it.title);
    if (it.section === "journal" && it.date) out.push("Date: " + it.date + (it.mood ? "  Mood: " + it.mood : ""));
    if (it.body) out.push((s ? s.body : it.section === "journal" ? "Entry" : "Text") + ":\n" + it.body);
    if (s) for (const f of s.fields) if (x[f.k]) out.push(f.label + ": " + x[f.k]);
    if (it.section === "books") {
      if ((x.compass || []).some(l => l.text)) out.push("Lessons for my compass:\n" + x.compass.filter(l => l.text).map(l => "- " + l.text + (l.area ? " (" + areaName(l.area) + ")" : "")).join("\n"));
      if ((x.cards || []).length) out.push("Flashcards:\n" + x.cards.map((c, i) => `${i + 1}. Q: ${c.q}\n   A: ${c.a}`).join("\n"));
    }
    if (it.area) out.push("Compass area: " + areaName(it.area).replace(/^\S+\s/, ""));
    if ((it.tags || []).length) out.push("Tags: " + it.tags.join(", "));
    return out.join("\n");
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

  async function copyBookPrompt() { const ok = await copyText(BOOK_PROMPT, document.createElement("textarea")); host.toast(ok ? "Book prompt copied. Paste it into Claude with your book attached." : "Couldn't copy."); }
  return { init(h) { host = h; }, SECTIONS, is, setup, onBody, title, meta, text, decorate, bulkDialog, parseQuotes, parseCards, areaName, feedback, entryText, KIND, copyBookPrompt, BOOK_PROMPT };
})();
