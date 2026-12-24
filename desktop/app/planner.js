"use strict";
/* ==========================================================================
   ☀️ Today and ✅ Habits. Stored inside the encrypted vault, like everything else:
     S.data.today  = { days: { "YYYY-MM-DD": { top: [{ id, text, done, carriedFrom?, movedTo? }] } } }
     S.data.habits = [{ id, name, emoji, days: [0..6] (0 = Sunday), created: "YYYY-MM-DD", log: { "YYYY-MM-DD": true } }]
   Ideas are ordinary Notes tagged "idea", so they're searchable and can grow into full notes.
   Unfinished to-dos roll over to the next day you open the app.
   ========================================================================== */
window.VaultPlanner = (() => {
  const $ = id => document.getElementById(id);
  let host = null;      // { getData, changed, openItem(id), newJournal(date), filterNotes(tag) }
  let page = "today", viewDay = null, editing = null;

  const uid = () => crypto.randomUUID();
  const dayKey = d => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10); };
  const todayKey = () => dayKey(new Date());
  const parse = k => new Date(k + "T00:00:00");
  const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return dayKey(d); };
  const longDate = k => parse(k).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const shortDate = k => parse(k).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const EMOJI = ["✅", "💧", "🏃", "🏋️", "🧘", "📖", "🙏", "🥗", "😴", "🚭", "💊", "🧹", "✍️", "💰", "🚶", "🎸"];
  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "style") e.style.cssText = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  }

  /* ---------- data ---------- */
  function D() {
    const d = host.getData();
    if (!d.today) d.today = { days: {} };
    if (!d.habits) d.habits = [];
    if (!d.goals) d.goals = [];
    return d;
  }
  const changed = () => host.changed();

  // First time a day is opened, bring along unfinished to-dos from the most recent earlier day.
  function rollover() {
    const T = D().today, t = todayKey();
    if (T.days[t] && (T.days[t].rolled || T.days[t].rolled === undefined && !T.days[t].planned)) return;
    const prev = Object.keys(T.days).filter(k => k < t).sort().pop();
    const carried = [];
    if (prev) for (const it of T.days[prev].top) {
      if (!it.done && !it.movedTo && it.text.trim()) {
        carried.push({ id: uid(), text: it.text, done: false, carriedFrom: it.carriedFrom || prev });
        it.movedTo = t;
      }
    }
    const planned = T.days[t] ? T.days[t].top : [];   // to-dos you set ahead of time come first
    T.days[t] = { top: [...planned, ...carried], rolled: true };
    changed();
  }
  const dayRec = (k, create) => { const T = D().today; if (!T.days[k] && create) T.days[k] = { top: [] }; return T.days[k]; };

  const scheduled = (h, k) => !h.days || !h.days.length || h.days.includes(parse(k).getDay());
  function streaks(h) {
    const t = todayKey();
    let cur = 0;
    for (let k = t; k >= h.created; k = addDays(k, -1)) {
      if (!scheduled(h, k)) continue;
      if (h.log[k]) cur++;
      else if (k === t) continue;   // today isn't over yet
      else break;
    }
    let best = 0, run = 0;
    for (let k = h.created; k <= t; k = addDays(k, 1)) {
      if (!scheduled(h, k)) continue;
      if (h.log[k]) { run++; best = Math.max(best, run); } else if (k !== t) run = 0;
    }
    return { cur, best };
  }
  const schedText = h => !h.days || !h.days.length || h.days.length === 7 ? "Every day"
    : h.days.join() === "1,2,3,4,5" ? "Weekdays" : h.days.join() === "0,6" ? "Weekends" : h.days.map(d => DOW[d]).join(", ");

  function toggleHabit(h, k) {
    if (h.log[k]) delete h.log[k]; else h.log[k] = true;
    changed(); render();
  }

  /* ---------- Today ---------- */
  function todayPage() {
    const t = todayKey(), k = viewDay || t, isToday = k === t;
    const rec = dayRec(k, false) || { top: [] };
    const wrap = el("div", { class: "mbody planner" });

    wrap.append(el("div", { class: "mhead" },
      el("h2", {}, isToday ? "☀️ Today" : k === addDays(t, 1) ? "🌙 Tomorrow" : "📅 " + shortDate(k)),
      el("span", { class: "small" }, longDate(k)),
      el("span", { class: "grow" }),
      el("div", { class: "mpick" },
        el("button", { title: "Previous day", onclick: () => { viewDay = addDays(k, -1); render(); } }, "‹"),
        !isToday && el("button", { onclick: () => { viewDay = null; render(); } }, "Back to today"),
        el("button", { title: "Next day", onclick: () => { viewDay = addDays(k, 1); render(); } }, "›"))));

    // Top 3
    const future = k > t;
    const top = el("div", { class: "msec" }, el("h3", {}, isToday ? "🎯 Top 3 for today" : future ? "🎯 Plan your top 3" : "🎯 Top 3"));
    const items = rec.top;
    const addItem = text => { const r = dayRec(k, true); if (k > t) r.planned = true; else if (k === t) r.rolled = true; const it = { id: uid(), text, done: false }; r.top.push(it); changed(); return it; };
    items.forEach((it, i) => {
      const box = el("input", { type: "checkbox", class: "tick" }); box.checked = it.done;
      box.onchange = () => { it.done = box.checked; changed(); render(); };
      const txt = el("input", { type: "text", class: "todo" + (it.done ? " done" : ""), value: it.text, placeholder: "To-do" });
      txt.oninput = () => { it.text = txt.value; changed(); };
      txt.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); const n = $("todo-new"); if (n) n.focus(); } };
      top.append(el("div", { class: "lrow todo-row" + (it.movedTo ? " muted" : "") },
        el("span", { class: "num-badge" }, String(i + 1)), box, txt,
        it.carriedFrom && el("span", { class: "badge", title: "Not finished yet, so it came along from an earlier day" }, "↪ from " + shortDate(it.carriedFrom)),
        it.movedTo && el("span", { class: "badge" }, "moved to " + shortDate(it.movedTo)),
        el("button", { class: "ghost xbtn", title: "Remove", onclick: () => { rec.top.splice(rec.top.indexOf(it), 1); changed(); render(); } }, "×")));
    });
    const left = items.filter(x => !x.movedTo).length;
    const newIn = el("input", { type: "text", id: "todo-new", class: "todo", placeholder: left === 0 ? "What's the most important thing today?" : left < 3 ? `Add #${left + 1}…` : "Add another (more than 3 is OK, but keep the top 3 first)" });
    newIn.onkeydown = e => {
      if (e.key === "Enter" && newIn.value.trim()) { e.preventDefault(); const v = newIn.value.trim(); newIn.value = ""; addItem(v); render(); const n = $("todo-new"); if (n) n.focus(); }
    };
    newIn.onblur = () => { const v = newIn.value.trim(); if (v) { newIn.value = ""; addItem(v); setTimeout(render, 0); } };
    top.append(el("div", { class: "lrow todo-row" }, el("span", { class: "num-badge add" }, "＋"), newIn));
    const done = items.filter(x => x.done).length;
    if (items.length) top.append(el("div", { class: "small", style: "margin-top:6px" },
      done === items.length ? "🎉 All done!" : `${done} of ${items.length} done.` + (isToday ? " Anything unfinished comes along to tomorrow." : "")));
    wrap.append(top);

    // This week's goals
    const wk = goalsAt("w", mondayOf(k));
    const gsec = el("div", { class: "msec" }, el("div", { class: "mhead", style: "margin:10px 0 4px" },
      el("h3", { style: "margin:0" }, "📌 This week's goals"), el("span", { class: "grow" }),
      el("span", { class: "linky small", onclick: () => { gLevel = "w"; gPeriod = mondayOf(k); show("goals"); } }, wk.length ? "Open goals →" : "Set this week's goals →")));
    if (wk.length) for (const g of wk) gsec.append(goalRow(g, { compact: true }));
    else gsec.append(el("p", { class: "small" }, "Your top 3 for the day work best when they move a weekly goal forward."));
    wrap.append(gsec);

    // Habits for this day
    const hs = D().habits.filter(h => !h.archived && h.created <= k && scheduled(h, k));
    const hsec = el("div", { class: "msec" }, el("div", { class: "mhead", style: "margin:10px 0 4px" },
      el("h3", { style: "margin:0" }, "✅ Habits"), el("span", { class: "grow" }),
      el("span", { class: "linky small", onclick: () => show("habits") }, D().habits.length ? "Manage habits →" : "Set up habits →")));
    if (!hs.length) hsec.append(el("p", { class: "small" }, D().habits.length ? "No habits scheduled for this day." : "Track things you want to do regularly, like drinking water, a walk, or reading."));
    const chips = el("div", { class: "hchips" });
    for (const h of hs) {
      const s = streaks(h);
      chips.append(el("button", { class: "hchip" + (h.log[k] ? " on" : ""), disabled: future, title: future ? "You can check this off on the day" : h.log[k] ? "Done. Click to undo" : "Click to mark done", onclick: () => toggleHabit(h, k) },
        el("span", { class: "hcheck" }, h.log[k] ? "✓" : ""), (h.emoji ? h.emoji + " " : "") + h.name,
        s.cur > 0 && el("span", { class: "streak" }, "🔥" + s.cur)));
    }
    hsec.append(chips);
    wrap.append(hsec);

    // Ideas
    const ideas = host.getData().items.filter(i => i.section === "notes" && (i.tags || []).some(t => t.toLowerCase() === "idea") && dayKey(i.created) === k)
      .sort((a, b) => b.created - a.created);
    const isec = el("div", { class: "msec" }, el("div", { class: "mhead", style: "margin:10px 0 4px" },
      el("h3", { style: "margin:0" }, "💡 Ideas"), el("span", { class: "grow" }),
      el("span", { class: "linky small", onclick: () => host.filterNotes("idea") }, "All ideas →")));
    const idea = el("input", { type: "text", id: "idea-new", placeholder: "Got an idea? Type it and press Enter. It's saved to Notes, tagged #idea." });
    idea.onkeydown = e => {
      if (e.key !== "Enter" || !idea.value.trim()) return;
      e.preventDefault();
      const text = idea.value.trim(), now = Date.now(); idea.value = "";
      const firstLine = text.split("\n")[0];
      host.getData().items.push({ id: uid(), section: "notes", title: firstLine.length > 60 ? firstLine.slice(0, 57) + "…" : firstLine, body: text, tags: ["idea"], photos: [], created: now, updated: now });
      changed(); render(); const n = $("idea-new"); if (n) n.focus();
    };
    if (isToday) isec.append(idea);
    for (const it of ideas) isec.append(el("div", { class: "lrow idea-row", onclick: () => host.openItem(it.id) },
      el("span", { class: "grow" }, it.title || it.body.slice(0, 80)), el("span", { class: "small" }, new Date(it.created).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))));
    if (!isToday && !ideas.length) isec.append(el("p", { class: "small" }, "No ideas saved this day."));
    wrap.append(isec);

    // Journal for this day
    const js = host.getData().items.filter(i => i.section === "journal" && i.date === k).sort((a, b) => a.created - b.created);
    const jsec = el("div", { class: "msec" }, el("div", { class: "mhead", style: "margin:10px 0 4px" },
      el("h3", { style: "margin:0" }, "📖 Journal"), el("span", { class: "grow" }),
      el("button", { class: "primary", onclick: () => host.newJournal(k) }, isToday ? "＋ Write in journal" : "＋ Write for this day")));
    for (const it of js) jsec.append(el("div", { class: "lrow idea-row", onclick: () => host.openItem(it.id) },
      el("span", {}, it.mood || "📝"), el("span", { class: "grow" }, it.title || "Untitled"),
      el("span", { class: "small" }, (it.body || "").slice(0, 60))));
    if (!js.length) jsec.append(el("p", { class: "small" }, isToday ? "Nothing written yet today." : "No journal entries this day."));
    wrap.append(jsec);
    return wrap;
  }

  /* ---------- Goals: 10 years down to this week (the day lives on the Today page) ---------- */
  const LEVELS = [
    { id: "10y", tab: "10 Years", icon: "🌄", ask: "Where do you want your life to be in 10 years?" },
    { id: "5y", tab: "5 Years", icon: "🗻", ask: "What has to be true in 5 years to get there?" },
    { id: "1y", tab: "1 Year", icon: "📆", ask: "What will you get done this year?" },
    { id: "q", tab: "Quarter", icon: "🧭", ask: "What are the big moves for these 3 months?" },
    { id: "m", tab: "Month", icon: "🗓️", ask: "What matters most this month?" },
    { id: "w", tab: "Week", icon: "📌", ask: "What will you finish this week?" },
  ];
  let gLevel = "w", gPeriod = null;
  const mondayOf = k => addDays(k, -((parse(k).getDay() + 6) % 7));
  function periodOf(level, k) {
    const y = +k.slice(0, 4), mo = +k.slice(5, 7);
    if (level === "10y" || level === "5y") return "vision";
    if (level === "1y") return String(y);
    if (level === "q") return `${y}-Q${Math.ceil(mo / 3)}`;
    if (level === "m") return k.slice(0, 7);
    return mondayOf(k);
  }
  function shiftPeriod(level, p, n) {
    if (level === "1y") return String(+p + n);
    if (level === "q") { let [y, q] = [+p.slice(0, 4), +p.slice(6)]; q += n; while (q > 4) { q -= 4; y++; } while (q < 1) { q += 4; y--; } return `${y}-Q${q}`; }
    if (level === "m") { let [y, m] = p.split("-").map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return `${y}-${String(m).padStart(2, "0")}`; }
    if (level === "w") return addDays(p, 7 * n);
    return p;
  }
  function periodLabel(level, p) {
    if (level === "1y") return p;
    if (level === "q") { const q = +p.slice(6); return `Q${q} ${p.slice(0, 4)} (${["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"][q - 1]})`; }
    if (level === "m") return parse(p + "-01").toLocaleDateString(undefined, { month: "long", year: "numeric" });
    if (level === "w") return "Week of " + parse(p).toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " – " + parse(addDays(p, 6)).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    return "";
  }
  const goalsAt = (level, p) => D().goals.filter(g => g.level === level && (level === "10y" || level === "5y" || g.period === p));
  // The goals one level up that a goal in (level, period) can support
  function parentChoices(level, p) {
    const i = LEVELS.findIndex(l => l.id === level); if (i === 0) return [];
    const up = LEVELS[i - 1].id;
    const k = level === "w" ? p : level === "m" ? p + "-01" : level === "q" ? `${p.slice(0, 4)}-${String((+p.slice(6) - 1) * 3 + 1).padStart(2, "0")}-01` : level === "1y" ? p + "-01-01" : todayKey();
    return goalsAt(up, periodOf(up, k));
  }
  const goalName = id => { const g = D().goals.find(x => x.id === id); return g ? g.text : null; };
  function goalRow(g, opts = {}) {
    const box = el("input", { type: "checkbox", class: "tick" }); box.checked = !!g.done;
    box.onchange = () => { g.done = box.checked; changed(); render(); };
    const row = el("div", { class: "lrow todo-row goal-row" }, box);
    if (opts.compact) {
      row.append(el("span", { class: "grow" + (g.done ? " done-text" : "") }, g.text));
      if (g.parent && goalName(g.parent)) row.append(el("span", { class: "badge", title: "Supports this bigger goal" }, "↑ " + goalName(g.parent)));
      return row;
    }
    const txt = el("input", { type: "text", class: "todo" + (g.done ? " done" : ""), value: g.text, readonly: !!g.locked });
    txt.oninput = () => { g.text = txt.value; changed(); };
    row.append(txt);
    const lockBtn = el("button", { class: "ghost xbtn lockbtn" + (g.locked ? " on" : ""), title: g.locked ? "Locked. Tap to unlock (needs your password)" : "Lock this goal so it can't be changed or deleted", onclick: async () => {
      if (g.locked) { if (!(await host.unlock("this goal"))) return; g.locked = false; } else g.locked = true;
      changed(); render();
    } }, g.locked ? "🔒" : "🔓");
    if (g.level === "10y" || g.level === "5y") {
      const yr = el("input", { type: "number", class: "num yr", value: g.by || "", title: "Target year", min: 2000, max: 2200, readonly: !!g.locked });
      yr.onchange = () => { g.by = +yr.value || null; changed(); };
      row.append(el("span", { class: "small" }, "by"), yr);
    }
    const choices = parentChoices(g.level, g.period);
    if (choices.length) {
      const sel = el("select", { class: "psel", title: "Which bigger goal does this support?", disabled: !!g.locked },
        el("option", { value: "" }, "↑ supports…"), ...choices.map(c => { const o = el("option", { value: c.id }, "↑ " + c.text); if (c.id === g.parent) o.selected = true; return o; }));
      sel.onchange = () => { g.parent = sel.value || null; changed(); };
      row.append(sel);
    } else if (g.parent && goalName(g.parent)) row.append(el("span", { class: "badge" }, "↑ " + goalName(g.parent)));
    row.append(lockBtn);
    if (!g.locked) row.append(el("button", { class: "ghost xbtn", title: "Delete goal", onclick: () => {
      if (!confirm("Delete this goal?")) return;
      const G = D().goals; G.splice(G.indexOf(g), 1); for (const c of G) if (c.parent === g.id) c.parent = null; changed(); render();
    } }, "×"));
    const kids = D().goals.filter(c => c.parent === g.id);
    if (kids.length) row.append(el("span", { class: "small", title: kids.map(k => k.text).join("\n") }, `${kids.filter(k => k.done).length}/${kids.length} smaller goals done`));
    return row;
  }
  function goalsPage() {
    const wrap = el("div", { class: "mbody planner" });
    const L = LEVELS.find(l => l.id === gLevel);
    const vision = gLevel === "10y" || gLevel === "5y";
    const p = vision ? "vision" : (gPeriod || periodOf(gLevel, todayKey()));
    const isNow = vision || p === periodOf(gLevel, todayKey());
    wrap.append(el("div", { class: "mhead" }, el("h2", {}, "🎯 Goals"), el("span", { class: "grow" })));
    wrap.append(el("div", { class: "gtabs" }, ...LEVELS.map(l => el("button", { class: l.id === gLevel ? "on" : "", onclick: () => { gLevel = l.id; gPeriod = null; render(); } }, l.icon + " " + l.tab))));
    // bigger picture: the level above
    const choices = parentChoices(gLevel, p);
    const i = LEVELS.indexOf(L);
    if (i > 0) {
      const up = LEVELS[i - 1];
      const ctx = el("div", { class: "msec bigpic" }, el("h3", {}, "Bigger picture: " + up.icon + " " + up.tab + (up.id === "10y" || up.id === "5y" ? "" : " · " + periodLabel(up.id, periodOf(up.id, gLevel === "w" ? p : gLevel === "m" ? p + "-01" : gLevel === "q" ? `${p.slice(0, 4)}-${String((+p.slice(6) - 1) * 3 + 1).padStart(2, "0")}-01` : p + "-01-01")))));
      if (choices.length) for (const g of choices) ctx.append(goalRow(g, { compact: true }));
      else ctx.append(el("p", { class: "small" }, "No " + up.tab.toLowerCase() + " goals yet. ", el("span", { class: "linky", onclick: () => { gLevel = up.id; gPeriod = null; render(); } }, "Add some →")));
      wrap.append(ctx);
    }
    const sec = el("div", { class: "msec" },
      el("div", { class: "mhead", style: "margin:10px 0 4px" },
        el("h3", { style: "margin:0" }, L.icon + " " + (vision ? L.tab + " goals" : periodLabel(gLevel, p))),
        el("span", { class: "grow" }),
        !vision && el("div", { class: "mpick" },
          el("button", { title: "Previous", onclick: () => { gPeriod = shiftPeriod(gLevel, p, -1); render(); } }, "‹"),
          !isNow && el("button", { onclick: () => { gPeriod = null; render(); } }, "Current"),
          el("button", { title: "Next", onclick: () => { gPeriod = shiftPeriod(gLevel, p, 1); render(); } }, "›"))),
      el("p", { class: "small" }, L.ask));
    const list = goalsAt(gLevel, p);
    for (const g of list) sec.append(goalRow(g));
    const add = el("input", { type: "text", id: "goal-new", class: "todo", placeholder: "Add a goal and press Enter" });
    const doAdd = () => {
      const v = add.value.trim(); if (!v) return; add.value = "";
      const g = { id: uid(), level: gLevel, period: p, text: v, done: false, parent: null, created: Date.now() };
      if (gLevel === "10y") g.by = +todayKey().slice(0, 4) + 10;
      if (gLevel === "5y") g.by = +todayKey().slice(0, 4) + 5;
      D().goals.push(g); changed();
    };
    add.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); doAdd(); render(); const n = $("goal-new"); if (n) n.focus(); } };
    add.onblur = () => { if (add.value.trim()) { doAdd(); setTimeout(render, 0); } };
    sec.append(el("div", { class: "lrow todo-row" }, el("span", { class: "num-badge add" }, "＋"), add));
    if (list.length) sec.append(el("div", { class: "small", style: "margin-top:6px" }, `${list.filter(g => g.done).length} of ${list.length} done.` + (choices.length ? " Use “↑ supports…” to link each goal to a bigger one." : "")));
    wrap.append(sec);
    // unfinished goals from the previous period
    if (!vision) {
      const prev = goalsAt(gLevel, shiftPeriod(gLevel, p, -1)).filter(g => !g.done && !list.some(x => x.from === g.id));
      if (prev.length) {
        const ps = el("div", { class: "msec bigpic" }, el("h3", {}, "Not finished last " + ({ "1y": "year", q: "quarter", m: "month", w: "week" })[gLevel]));
        for (const g of prev) ps.append(el("div", { class: "lrow todo-row" }, el("span", { class: "grow" }, g.text),
          el("button", { onclick: () => { D().goals.push({ id: uid(), level: gLevel, period: p, text: g.text, done: false, parent: g.parent, from: g.id, created: Date.now() }); changed(); render(); } }, "Bring it forward")));
        wrap.append(ps);
      }
    }
    return wrap;
  }

  /* ---------- Habits ---------- */
  function habitsPage() {
    const wrap = el("div", { class: "mbody planner" });
    const t = todayKey();
    wrap.append(el("div", { class: "mhead" }, el("h2", {}, "✅ Habits"), el("span", { class: "grow" }),
      el("button", { class: "primary", onclick: () => { editing = { id: null, name: "", emoji: "✅", days: [0, 1, 2, 3, 4, 5, 6] }; render(); } }, "＋ New habit")));
    if (editing) wrap.append(habitForm());
    const hs = D().habits.filter(h => !h.archived);
    if (!hs.length && !editing) wrap.append(el("div", { class: "msec" }, el("p", {}, "No habits yet. Click ", el("b", {}, "＋ New habit"), " to add one, like “Drink 8 glasses of water”, “Walk 20 minutes”, or “Read 10 pages”."),
      el("p", { class: "small" }, "Check them off each day on the Today page or here. Your streak counts the days in a row you've done it; days a habit isn't scheduled don't break it.")));
    for (const h of hs) {
      const s = streaks(h);
      // last 5 weeks, Sunday-first columns ending this week
      const end = addDays(t, 6 - parse(t).getDay());
      const grid = el("div", { class: "hgrid" });
      for (let i = 34; i >= 0; i--) {
        const k = addDays(end, -i);
        const future = k > t, before = k < h.created, sch = scheduled(h, k);
        const cell = el("button", {
          class: "hcell" + (h.log[k] ? " on" : "") + (!sch ? " off" : "") + (k === t ? " today" : "") + (future || before ? " na" : ""),
          title: shortDate(k) + (h.log[k] ? " · done" : sch ? "" : " · not scheduled"),
          disabled: future || before,
          onclick: () => toggleHabit(h, k)
        });
        grid.append(cell);
      }
      wrap.append(el("div", { class: "msec habit" },
        el("div", { class: "habit-top" },
          el("button", { class: "hchip big" + (h.log[t] ? " on" : ""), disabled: !scheduled(h, t), title: scheduled(h, t) ? "Mark today" : "Not scheduled today", onclick: () => toggleHabit(h, t) },
            el("span", { class: "hcheck" }, h.log[t] ? "✓" : ""), scheduled(h, t) ? (h.log[t] ? "Done today" : "Mark today") : "Rest day"),
          el("div", { class: "grow" }, el("div", { class: "hname" }, (h.emoji ? h.emoji + " " : "") + h.name), el("div", { class: "small" }, schedText(h))),
          el("div", { class: "hstat" }, el("div", { class: "tv" }, "🔥 " + s.cur), el("div", { class: "small" }, "streak")),
          el("div", { class: "hstat" }, el("div", { class: "tv" }, String(s.best)), el("div", { class: "small" }, "best")),
          el("button", { class: "ghost lockbtn" + (h.locked ? " on" : ""), title: h.locked ? "Locked. Tap to unlock (needs your password)" : "Lock this habit so it can't be changed or deleted", onclick: async () => {
            if (h.locked) { if (!(await host.unlock("this habit"))) return; h.locked = false; } else h.locked = true;
            changed(); render();
          } }, h.locked ? "🔒" : "🔓"),
          !h.locked && el("button", { class: "ghost", onclick: () => { editing = { id: h.id, name: h.name, emoji: h.emoji, days: (h.days && h.days.length ? h.days : [0, 1, 2, 3, 4, 5, 6]).slice() }; render(); } }, "Edit")),
        el("div", { class: "hgridwrap" }, el("div", { class: "hdow" }, ...DOW.map(d => el("span", {}, d[0]))), grid),
        el("div", { class: "small" }, "Last 5 weeks. Click a square to fix a past day.")));
    }
    return wrap;
  }
  function habitForm() {
    const f = editing;
    const name = el("input", { type: "text", value: f.name, placeholder: "Habit, e.g. Walk 20 minutes" });
    name.oninput = () => { f.name = name.value; };
    const emo = el("div", { class: "emo" }, ...EMOJI.map(e => el("button", { class: e === f.emoji ? "on" : "", onclick: () => { f.emoji = e; render(); } }, e)));
    const days = el("div", { class: "dows" }, ...DOW.map((d, i) => {
      const c = el("input", { type: "checkbox" }); c.checked = f.days.includes(i);
      c.onchange = () => { f.days = c.checked ? [...f.days, i].sort() : f.days.filter(x => x !== i); };
      return el("label", { class: "chk" }, c, d);
    }));
    const save = () => {
      if (!f.name.trim()) { name.focus(); return; }
      if (!f.days.length) { alert("Pick at least one day."); return; }
      const hs = D().habits;
      const days = f.days.length === 7 ? [] : f.days;
      if (f.id) Object.assign(hs.find(h => h.id === f.id), { name: f.name.trim(), emoji: f.emoji, days });
      else hs.push({ id: uid(), name: f.name.trim(), emoji: f.emoji, days, created: todayKey(), log: {} });
      editing = null; changed(); render();
    };
    name.onkeydown = e => { if (e.key === "Enter") save(); };
    const box = el("div", { class: "msec hform" },
      el("h3", {}, f.id ? "Edit habit" : "New habit"), name,
      el("div", { class: "lbl" }, "Icon"), emo,
      el("div", { class: "lbl" }, "Which days?"), days,
      el("div", { class: "mrow" },
        el("button", { class: "primary", onclick: save }, f.id ? "Save" : "Add habit"),
        el("button", { onclick: () => { editing = null; render(); } }, "Cancel"),
        f.id && el("span", { class: "grow" }),
        f.id && el("button", { class: "danger ghost", onclick: () => {
          if (!confirm("Delete this habit and its history?")) return;
          const hs = D().habits; hs.splice(hs.findIndex(h => h.id === f.id), 1); editing = null; changed(); render();
        } }, "Delete habit")));
    setTimeout(() => name.focus(), 0);
    return box;
  }

  /* ---------- shell ---------- */
  function render() {
    const root = $("planner"); if (!root || !host.getData()) return;
    if (page === "today") rollover();   // also catches the app being left open past midnight
    const sc = root.querySelector(".mbody"), top = sc ? sc.scrollTop : 0;
    root.innerHTML = "";
    const body = page === "today" ? todayPage() : page === "goals" ? goalsPage() : habitsPage();
    root.append(body); body.scrollTop = top;
  }
  const show = p => host.select(p);   // switch via the nav so the sidebar highlight follows
  return {
    init(h) { host = h; },
    show(p) { if (p !== page) { viewDay = null; editing = null; if (p === "goals" && page !== "today") gPeriod = null; } page = p; rollover(); render(); },
    clear() { const r = $("planner"); if (r) r.innerHTML = ""; viewDay = null; editing = null; },
    rollover: () => rollover(),
    _streaks: streaks,
  };
})();
