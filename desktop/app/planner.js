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
  let page = "today", viewDay = null, editing = null, taskFilter = "all", showDone = false, editCats = false, lastCat = null, remindOpen = null;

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
    if (!d.tasks) d.tasks = [];
    if (!d.taskCats) d.taskCats = ["Personal", "Business", "Home", "Errands", "Health", "Money"];
    if (!d.compass) d.compass = { areas: [
      { id: "energy", name: "Energy", icon: "⚡", covers: "Body, sleep, food, movement, state of mind", best: "", virtue: "", next: "" },
      { id: "work", name: "Work", icon: "💼", covers: "Business and job", best: "", virtue: "", next: "" },
      { id: "love", name: "Love", icon: "❤️", covers: "Family, friends, how I treat myself", best: "", virtue: "", next: "" },
      { id: "freedom", name: "Freedom", icon: "🕊️", covers: "My own place, money, independence", best: "", virtue: "", next: "" },
    ] };
    return d;
  }
  const areas = () => D().compass.areas;
  const areaById = id => areas().find(a => a.id === id);
  const areaLabel = id => { const a = areaById(id); return a ? a.icon + " " + a.name : ""; };
  // A goal's area: its own, or the one of the bigger goal it supports.
  function areaOf(g, depth = 0) {
    if (!g || depth > 8) return null;
    if (g.area) return g.area;
    return g.parent ? areaOf(D().goals.find(x => x.id === g.parent), depth + 1) : null;
  }
  const habitArea = h => h.area || (h.goal ? areaOf(D().goals.find(g => g.id === h.goal)) : null);
  const VIRTUES = ["Discipline", "Courage", "Focus", "Patience", "Gratitude", "Connection", "Honesty", "Integrity", "Humility",
    "Kindness", "Compassion", "Resilience", "Consistency", "Generosity", "Self-control", "Wisdom", "Curiosity", "Faith",
    "Responsibility", "Loyalty", "Respect", "Perseverance", "Calm", "Love", "Hope", "Optimism", "Justice", "Temperance", "Presence", "Service"];
  function areaSelect(value, onchange, opts = {}) {
    const sel = el("select", { class: "psel asel", title: "Area", disabled: !!opts.disabled },
      el("option", { value: "" }, opts.inherited ? "⤴ " + areaLabel(opts.inherited) : "🧭 Area…"),
      ...areas().map(a => { const o = el("option", { value: a.id }, a.icon + " " + a.name); if (a.id === value) o.selected = true; return o; }));
    sel.onchange = () => onchange(sel.value || null);
    return sel;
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
    T.days[t] = Object.assign(T.days[t] || {}, { top: [...planned, ...carried], rolled: true });   // keeps a morning line set ahead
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

    const daily = collectionCard(); if (daily) wrap.append(daily);
    const morning = morningCard(k, t); if (morning) wrap.append(morning);
    if (isToday && D().compass.practice) wrap.append(practiceCard(true));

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
    if (isToday) wrap.append(tasksCard(t));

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

    const evening = eveningCard(k, t); if (evening) wrap.append(evening);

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
      host.addNote({ id: uid(), section: "notes", title: firstLine.length > 60 ? firstLine.slice(0, 57) + "…" : firstLine, body: text, tags: ["idea"], photos: [], created: now, updated: now });
      render(); const n = $("idea-new"); if (n) n.focus();
    };
    if (isToday) isec.append(idea);
    for (const it of ideas) isec.append(el("div", { class: "lrow idea-row", onclick: () => host.openItem(it.id) },
      el("span", { class: "grow" }, it.title || it.body.slice(0, 80)), el("span", { class: "small" }, new Date(it.created).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))));
    if (!isToday && !ideas.length) isec.append(el("p", { class: "small" }, "No ideas saved this day."));
    wrap.append(isec);

    // Things I've learned: quick box
    if (isToday) {
      const lsec = el("div", { class: "msec" }, el("div", { class: "mhead", style: "margin:10px 0 4px" },
        el("h3", { style: "margin:0" }, "📚 Learned something?"), el("span", { class: "grow" }),
        el("span", { class: "linky small", onclick: () => show("learned") }, "All lessons →")));
      const lin = el("input", { type: "text", id: "learned-new", placeholder: "Type what you learned and press Enter." });
      lin.onkeydown = e => {
        if (e.key !== "Enter" || !lin.value.trim()) return;
        e.preventDefault();
        const v = lin.value.trim(), now = Date.now(); lin.value = "";
        host.addNote({ id: uid(), section: "learned", title: v.length > 70 ? v.slice(0, 69) + "…" : v, body: v, x: {}, fav: false, tags: [], photos: [], created: now, updated: now });
        host.toast("📚 Saved to Things I've learned.");
        render(); const n = $("learned-new"); if (n) n.focus();
      };
      lsec.append(lin);
      wrap.append(lsec);
    }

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
    wrap.append(el("div", { class: "fbfoot" }, fbButton("day:" + k, (isToday ? "Today" : shortDate(k)) + " in My Vault", () => dayText(k))));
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
      if (areaOf(g)) row.append(el("span", { class: "badge" }, areaLabel(areaOf(g))));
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
    const inherited = !g.area && g.parent ? areaOf(D().goals.find(x => x.id === g.parent)) : null;
    row.append(areaSelect(g.area, v => { g.area = v; changed(); render(); }, { disabled: !!g.locked, inherited }));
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
    wrap.append(el("div", { class: "mhead" }, el("h2", {}, "🎯 Goals"), el("span", { class: "grow" }), fbButton("page:goals", "All my goals", goalsText)));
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

  /* ---------- 🧭 My compass ---------- */
  function compassPage() {
    const wrap = el("div", { class: "mbody planner" });
    wrap.append(el("div", { class: "mhead" }, el("h2", {}, "🧭 Area"), el("span", { class: "grow" }), fbButton("page:compass", "All my areas", () => areas().map(areaText).join("\n\n-----\n\n") + practiceText())),
      el("p", { class: "small" }, "Who you want to be in each part of life. Goals, habits, quotes and lessons link here, so you can see everything for one area in one place."));
    wrap.append(practiceCard(false));
    const items = host.getData().items;
    const LV = { "10y": "10 yr", "5y": "5 yr", "1y": "1 yr", q: "Qtr", m: "Month", w: "Week" };
    for (const a of areas()) {
      const L = !!a.locked;
      const card = el("div", { class: "msec compass" });
      const name = el("input", { type: "text", class: "cname", value: a.name, readonly: L, title: "Rename this area" });
      name.oninput = () => { a.name = name.value || a.name; changed(); };
      const lockBtn = el("button", { class: "ghost lockbtn" + (L ? " on" : ""), title: L ? "Locked. Tap to unlock (needs your password)" : "Lock this area so it can't be changed", onclick: async () => {
        if (L) { if (!(await host.unlock("this area"))) return; a.locked = false; } else a.locked = true;
        changed(); render();
      } }, L ? "🔒" : "🔓");
      card.append(el("div", { class: "chead" }, el("span", { class: "cicon" }, a.icon), name, el("span", { class: "grow" }), fbButton("area:" + a.id, "Area: " + a.name, () => areaText(a), true), lockBtn),
        el("div", { class: "small" }, a.covers || ""));
      const field = (label, key, ph) => {
        const i = el("input", { type: "text", value: a[key] || "", placeholder: ph, readonly: L });
        i.oninput = () => { a[key] = i.value; changed(); };
        return el("div", { class: "cfield" }, el("div", { class: "lbl" }, label), i);
      };
      card.append(field("Who I am at my best", "best", "e.g. Strong, rested and clear-headed"));
      // virtue: preset list or your own
      const custom = a.virtue && !VIRTUES.includes(a.virtue);
      const vsel = el("select", { disabled: L }, el("option", { value: "" }, "Pick a value…"),
        ...VIRTUES.map(v => { const o = el("option", { value: v }, v); if (v === a.virtue) o.selected = true; return o; }),
        (() => { const o = el("option", { value: "__other" }, "✏️ My own…"); if (custom) o.selected = true; return o; })());
      const vin = el("input", { type: "text", class: custom ? "" : "hidden", value: custom ? a.virtue : "", placeholder: "Type your value", readonly: L });
      vsel.onchange = () => {
        if (vsel.value === "__other") { vin.classList.remove("hidden"); vin.focus(); a.virtue = vin.value; }
        else { vin.classList.add("hidden"); a.virtue = vsel.value; }
        changed();
      };
      vin.oninput = () => { a.virtue = vin.value; changed(); };
      card.append(el("div", { class: "cfield" }, el("div", { class: "lbl" }, "My value"), el("div", { class: "mrow tight" }, vsel, vin)));
      card.append(field("My next step", "next", "One thing to do next"));
      const wk = weekTally(todayKey(), a.id);
      if (wk.set) card.append(el("div", { class: "small cweek" }, `🌅 This week: kept ${wk.yes} of ${wk.set} morning actions` + (wk.partly ? `, ${wk.partly} partly` : "") + "."));

      // everything linked to this area
      const gs = D().goals.filter(g => areaOf(g) === a.id);
      const hs = D().habits.filter(h => !h.archived && habitArea(h) === a.id);
      const col = items.filter(i => !i.deleted && i.area === a.id && ["quotes", "learned", "recordings", "notes", "journal"].includes(i.section));
      const linked = el("div", { class: "clinks" });
      if (gs.length) {
        linked.append(el("div", { class: "lbl" }, `🎯 Goals (${gs.filter(g => g.done).length}/${gs.length} done)`));
        for (const lv of ["10y", "5y", "1y", "q", "m", "w"]) for (const g of gs.filter(x => x.level === lv))
          linked.append(el("div", { class: "lrow idea-row", onclick: () => { gLevel = g.level; gPeriod = g.level === "10y" || g.level === "5y" ? null : g.period; show("goals"); } },
            el("span", { class: "badge" }, LV[lv]), el("span", { class: "grow" + (g.done ? " done-text" : "") }, g.text)));
      }
      if (hs.length) {
        linked.append(el("div", { class: "lbl" }, "✅ Habits"));
        for (const h of hs) linked.append(el("div", { class: "lrow idea-row", onclick: () => show("habits") },
          el("span", { class: "grow" }, (h.emoji ? h.emoji + " " : "") + h.name), el("span", { class: "small" }, "🔥 " + streaks(h).cur)));
      }
      if (col.length) {
        linked.append(el("div", { class: "lbl" }, "💬 Collection & notes"));
        for (const it of col.sort((x, y) => y.updated - x.updated).slice(0, 6)) {
          const ic = { quotes: "💬", learned: "📚", recordings: "🎧", notes: "📝", journal: "📖" }[it.section];
          linked.append(el("div", { class: "lrow idea-row", onclick: () => host.openItem(it.id) }, el("span", {}, ic),
            el("span", { class: "grow" }, window.VaultCollection ? window.VaultCollection.title(it) : (it.title || ""))));
        }
        if (col.length > 6) linked.append(el("div", { class: "small" }, `…and ${col.length - 6} more. Search for “${a.name}” to see them all.`));
      }
      const bl = bookLessons(a.id);
      if (bl.length) {
        linked.append(el("div", { class: "lbl" }, "📕 Lessons from books"));
        for (const { l, it } of bl) linked.append(el("div", { class: "lrow idea-row", onclick: () => host.openItem(it.id) },
          el("span", { class: "grow" }, l.text), el("span", { class: "small" }, it.title || "")));
      }
      if (!gs.length && !hs.length && !col.length && !bl.length) linked.append(el("p", { class: "small" }, "Nothing linked yet. Pick this area on a goal, a habit, or a quote, and it shows up here."));
      card.append(linked);
      wrap.append(card);
    }
    return wrap;
  }

  /* ---------- From my collection: one item a day, cycling through everything before repeating ---------- */
  function collectionPick(advance) {
    const T = D().today, t = todayKey();
    const pool = host.getData().items.filter(i => !i.deleted && ["quotes", "learned", "recordings"].includes(i.section) && (i.body || i.title));
    if (!pool.length) return null;
    const ids = new Set(pool.map(i => i.id));
    const C = T.col || (T.col = { order: [], pos: 0, day: "", id: "" });
    C.order = C.order.filter(id => ids.has(id));
    const fresh = pool.map(i => i.id).filter(id => !C.order.includes(id));
    if (fresh.length) C.order.push(...fresh.sort(() => Math.random() - .5));   // new items join the queue
    if (C.day !== t || advance || !ids.has(C.id)) {
      if (C.pos >= C.order.length) { C.order.sort(() => Math.random() - .5); C.pos = 0; }   // seen them all: reshuffle
      C.id = C.order[C.pos++]; C.day = t; changed();
    }
    return pool.find(i => i.id === C.id);
  }
  function collectionCard() {
    const it = collectionPick(false); if (!it) return null;
    const card = el("div", { class: "msec daily" });
    const head = { quotes: "💬 Today's quote", learned: "📚 Something you learned", recordings: "🎧 From your recordings" }[it.section];
    const x = it.x || {};
    card.append(el("div", { class: "mhead", style: "margin:10px 0 4px" }, el("h3", { style: "margin:0" }, head), el("span", { class: "grow" }),
      el("span", { class: "linky small", onclick: () => { collectionPick(true); render(); } }, "Show another ↻")));
    const bodyText = it.section === "recordings" ? (it.title || "") : (it.body || it.title || "");
    card.append(el("div", { class: "dquote", onclick: () => host.openItem(it.id) }, it.section === "quotes" ? "“" + bodyText + "”" : bodyText));
    const by = it.section === "quotes" ? [x.author && "— " + x.author, x.source].filter(Boolean).join(", ")
      : it.section === "recordings" ? [x.speaker, x.kind].filter(Boolean).join(" · ") : x.where || "";
    const extra = [by, it.area && areaLabel(it.area)].filter(Boolean).join("  ·  ");
    if (extra) card.append(el("div", { class: "small" }, extra));
    return card;
  }

  /* ---------- 🌅 Morning line and 🌙 evening check (stored on the day's record) ---------- */
  const editRec = k => { const t = todayKey(), r = dayRec(k, true); if (k > t) r.planned = true; else if (k === t && r.rolled === undefined) r.rolled = true; return r; };
  const lines = rec => rec && rec.morning ? areas().filter(a => rec.morning[a.id] && rec.morning[a.id].action && rec.morning[a.id].action.trim()) : [];
  function morningCard(k, t) {
    const rec = dayRec(k, false);
    const card = el("div", { class: "msec morning" });
    card.append(el("div", { class: "mhead", style: "margin:10px 0 4px" },
      el("h3", { style: "margin:0" }, k > t ? "🌅 Tomorrow I'll…" : "🌅 Morning line"), el("span", { class: "grow" }),
      el("span", { class: "linky small", onclick: () => show("compass") }, "Area page →")));
    card.append(el("p", { class: "small", style: "margin:0 0 6px" }, "One small action per area. Leave any blank."));
    for (const a of areas()) {
      const m = rec && rec.morning && rec.morning[a.id] || {};
      const virtue = m.virtue || a.virtue || "";
      const inp = el("input", { type: "text", class: "mline-in", value: m.action || "", placeholder: "what you'll do" });
      inp.oninput = () => {
        const r = editRec(k); r.morning = r.morning || {};
        r.morning[a.id] = { virtue: a.virtue || virtue, action: inp.value };
        changed();
      };
      inp.dataset.mline = a.id;
      inp.onblur = () => setTimeout(() => {   // show/hide the evening check, without losing your place
        if (!host.getData()) return;            // locked meanwhile
        if (k > todayKey() || !!document.querySelector("#planner .evening") === lines(dayRec(k, false)).length > 0) return;
        const ae = document.activeElement, ml = ae && ae.dataset && ae.dataset.mline, eid = ae && ae.id;
        if (ae && ae !== document.body && !ml && !eid) return;
        render();
        const n = ml ? document.querySelector(`[data-mline="${ml}"]`) : eid ? document.getElementById(eid) : null;
        if (n) n.focus();
      }, 0);
      card.append(el("div", { class: "mline" },
        el("div", { class: "mline-lbl" }, "Today in ", el("b", {}, a.icon + " " + a.name), virtue ? [" I'll show ", el("b", {}, virtue), " by"] : " I'll"),
        inp));
    }
    if (!areas().some(a => a.virtue)) card.append(el("p", { class: "small" }, "Tip: pick a value for each area on the ", el("span", { class: "linky", onclick: () => show("compass") }, "Area page"), " and it shows up here."));
    return card;
  }
  function eveningCard(k, t) {
    if (k > t) return null;
    const rec = dayRec(k, false), ls = lines(rec);
    if (!ls.length) return null;
    const card = el("div", { class: "msec evening" }, el("h3", {}, "🌙 Evening check"), el("p", { class: "small", style: "margin:0 0 6px" }, "Did you do what you set this morning?"));
    rec.evening = rec.evening || {};
    for (const a of ls) {
      const m = rec.morning[a.id], v = rec.evening[a.id];
      const btn = (val, label) => el("button", { class: "ev " + val + (v === val ? " on" : ""), onclick: () => { rec.evening[a.id] = v === val ? undefined : val; changed(); render(); } }, label);
      card.append(el("div", { class: "evrow" },
        el("div", { class: "grow" }, el("span", { class: "small" }, a.icon + " " + a.name + (m.virtue ? " · " + m.virtue : "")), el("div", {}, m.action)),
        el("div", { class: "evbtns" }, btn("yes", "Yes"), btn("partly", "Partly"), btn("no", "No"))));
    }
    const note = el("textarea", { class: "xmulti", placeholder: "What helped, or got in the way?" });
    note.value = rec.eveningNote || "";
    note.oninput = () => { rec.eveningNote = note.value; changed(); };
    card.append(el("div", { class: "lbl" }, "What helped, or got in the way?"), note);
    const wk = weekTally(k);
    if (wk.set) card.append(el("div", { class: "small", style: "margin-top:6px" }, `This week: ${wk.yes} kept, ${wk.partly} partly, ${wk.no} not, out of ${wk.set} set.`));
    return card;
  }
  // Monday–Sunday tally of morning actions, for one area or all.
  function weekTally(k, areaId) {
    const T = D().today, mon = mondayOf(k || todayKey()), r = { set: 0, yes: 0, partly: 0, no: 0 };
    for (let i = 0; i < 7; i++) {
      const rec = T.days[addDays(mon, i)];
      for (const a of lines(rec)) {
        if (areaId && a.id !== areaId) continue;
        r.set++; const v = rec.evening && rec.evening[a.id]; if (v) r[v]++;
      }
    }
    return r;
  }

  /* ---------- 🤖 Feedback on pages and areas ---------- */
  function fbStore(key) { const d = D(); d.feedback = d.feedback || {}; return d.feedback[key] = d.feedback[key] || []; }
  function fbButton(key, title, build, small) {
    const n = ((D().feedback || {})[key] || []).length;
    return el("button", { class: "ghost fbbtn", title: "Copy this out to get feedback from Claude, then paste the answer back", onclick: () => {
      window.VaultCollection.feedback({ title, text: build(), history: fbStore(key), save: () => { changed(); render(); } });
    } }, small ? "🤖" + (n ? " " + n : "") : "🤖 Feedback" + (n ? ` (${n})` : ""));
  }
  const LVN = { "10y": "10-year", "5y": "5-year", "1y": "1-year", q: "Quarter", m: "Month", w: "Week" };
  const gLine = g => `- [${g.done ? "x" : " "}] (${LVN[g.level]}${g.period ? " " + g.period : ""}${g.by ? ", by " + g.by : ""}) ${g.text}` + (areaOf(g) ? ` · ${areaById(areaOf(g)) ? areaById(areaOf(g)).name : ""}` : "") + (g.parent && goalName(g.parent) ? ` · supports: ${goalName(g.parent)}` : "");
  function goalsText() {
    const gs = D().goals; if (!gs.length) return "(No goals yet.)";
    return "My goals, from 10 years down to this week:\n" + ["10y", "5y", "1y", "q", "m", "w"].flatMap(lv => gs.filter(g => g.level === lv).map(gLine)).join("\n");
  }
  function habitLine(h) {
    const st = streaks(h), t = todayKey(); let done = 0, sched = 0;
    for (let i = 0; i < 14; i++) { const k = addDays(t, -i); if (k < h.created) break; if (scheduled(h, k)) { sched++; if (h.log[k]) done++; } }
    return `- ${h.name} (${schedText(h)}): current streak ${st.cur}, best ${st.best}, done ${done} of ${sched} times in the last 2 weeks` + (habitArea(h) && areaById(habitArea(h)) ? ` · ${areaById(habitArea(h)).name}` : "") + (h.goal && goalName(h.goal) ? ` · supports: ${goalName(h.goal)}` : "");
  }
  const habitsText = () => { const hs = D().habits.filter(h => !h.archived); return hs.length ? "My habits:\n" + hs.map(habitLine).join("\n") : "(No habits yet.)"; };
  function areaText(a) {
    const out = [`Area: ${a.name}` + (a.covers ? ` (${a.covers})` : ""), `Who I am at my best: ${a.best || "-"}`, `My value: ${a.virtue || "-"}`, `My next step: ${a.next || "-"}`];
    const gs = D().goals.filter(g => areaOf(g) === a.id); if (gs.length) out.push("Goals:\n" + gs.map(gLine).join("\n"));
    const hs = D().habits.filter(h => !h.archived && habitArea(h) === a.id); if (hs.length) out.push("Habits:\n" + hs.map(habitLine).join("\n"));
    const bl = bookLessons(a.id); if (bl.length) out.push("Lessons from books:\n" + bl.map(({ l, it }) => `- ${l.text} (${it.title || "book"})`).join("\n"));
    const col = host.getData().items.filter(i => !i.deleted && i.area === a.id && ["quotes", "learned"].includes(i.section));
    if (col.length) out.push("Quotes and lessons I linked here:\n" + col.slice(0, 15).map(i => "- " + (i.body || i.title || "").replace(/\s+/g, " ").slice(0, 200) + (i.x && i.x.author ? " — " + i.x.author : "")).join("\n"));
    const wk = weekTally(todayKey(), a.id); if (wk.set) out.push(`This week's morning actions: ${wk.yes} kept, ${wk.partly} partly, ${wk.no} not, of ${wk.set}.`);
    return out.join("\n");
  }
  function dayText(k) {
    const rec = dayRec(k, false) || { top: [] }, out = [`My day: ${longDate(k)}`];
    const top = rec.top.filter(x => x.text.trim()); if (top.length) out.push("Top to-dos:\n" + top.map(x => `- [${x.done ? "x" : " "}] ${x.text}`).join("\n"));
    const ls = lines(rec);
    if (ls.length) out.push("Morning line and how it went:\n" + ls.map(a => { const m = rec.morning[a.id], v = rec.evening && rec.evening[a.id]; return `- ${a.name}: show ${m.virtue || "-"} by ${m.action} → ${v ? { yes: "Yes", partly: "Partly", no: "No" }[v] : "not checked"}`; }).join("\n"));
    if (rec.eveningNote) out.push("What helped or got in the way: " + rec.eveningNote);
    const hs = D().habits.filter(h => !h.archived && h.created <= k && scheduled(h, k));
    if (hs.length) out.push("Habits:\n" + hs.map(h => `- [${h.log[k] ? "x" : " "}] ${h.name}`).join("\n"));
    const P = D().compass.practice; if (P) out.push(`30-day practice: ${P.text} (day ${practiceDay(P)} of 30, ${Object.keys(P.log).length} days done)` + (P.log[k] ? " - done that day" : ""));
    return out.join("\n\n");
  }
  function sectionText(sec) {
    const its = host.getData().items.filter(i => !i.deleted && i.section === sec).sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.created - b.created);
    return its.map(window.VaultCollection.entryText).join("\n\n-----\n\n") || "(Nothing here yet.)";
  }

  /* ---------- 📕 Lessons from books, 🎯 30-day practice ---------- */
  function bookLessons(areaId) {
    const out = [];
    for (const it of host.getData().items) if (!it.deleted && it.section === "books" && it.x && it.x.compass)
      for (const l of it.x.compass) if (l.text && l.text.trim() && l.area === areaId) out.push({ l, it });
    return out;
  }
  const practiceDay = P => Math.floor((parse(todayKey()) - parse(P.start)) / 864e5) + 1;
  const practiceText = () => { const P = D().compass.practice; return P ? `\n\n-----\n\n30-day practice: ${P.text} (day ${practiceDay(P)} of 30, ${Object.keys(P.log).length} days done)` : ""; };
  function startPractice(text, area, from) {
    const C = D().compass;
    if (C.practice) { alert("You already have a 30-day practice going:\n\n" + C.practice.text + "\n\nFinish or end it first (on the Area page)."); return false; }
    C.practice = { id: uid(), text, area: area || null, from: from || null, start: todayKey(), log: {} };
    changed(); render(); return true;
  }
  function endPractice() {
    const C = D().compass, P = C.practice; if (!P) return;
    C.past = C.past || []; C.past.push(Object.assign({}, P, { ended: todayKey(), kept: Object.keys(P.log).length }));
    C.practice = null; changed(); render();
  }
  function practiceCard(compact) {
    const C = D().compass, P = C.practice, t = todayKey();
    const card = el("div", { class: "msec practice" });
    if (!P) {
      if (compact) return card;
      card.append(el("h3", {}, "🎯 30-day practice"), el("p", { class: "small" }, "One thing to practice every day for 30 days. You can also start one from a lesson in a book."));
      const inp = el("input", { type: "text", id: "practice-new", placeholder: "e.g. 10 minutes of quiet first thing in the morning" });
      const asel = areaSelect(null, () => {});
      const go = () => { if (inp.value.trim()) startPractice(inp.value.trim(), asel.value || null, null); };
      inp.onkeydown = e => { if (e.key === "Enter") go(); };
      card.append(el("div", { class: "mrow tight" }, inp, asel), el("div", { class: "mrow" }, el("button", { class: "primary", onclick: go }, "Start 30 days")));
      if ((C.past || []).length) card.append(el("div", { class: "small" }, "Done before: " + C.past.slice(-3).map(p => `${p.text} (${p.kept}/30)`).join(" · ")));
      return card;
    }
    const day = practiceDay(P), kept = Object.keys(P.log).length, doneToday = !!P.log[t], over = day > 30;
    const tick = el("button", { class: doneToday ? "primary" : "", onclick: () => { if (P.log[t]) delete P.log[t]; else P.log[t] = true; changed(); render(); } }, doneToday ? "✓ Done today" : "Did it today?");
    card.append(el("div", { class: "mhead", style: "margin:10px 0 4px" }, el("h3", { style: "margin:0" }, "🎯 30-day practice"), el("span", { class: "grow" }),
      el("span", { class: "small" }, over ? "30 days are up!" : `Day ${day} of 30 · ${kept} done`)),
      el("div", { class: "ptext" }, P.text), (P.from || P.area) && el("div", { class: "small" }, [P.from && "From: " + P.from, P.area && areaLabel(P.area)].filter(Boolean).join(" · ")));
    if (!compact) {
      const grid = el("div", { class: "pgrid" });
      for (let i = 0; i < 30; i++) { const k = addDays(P.start, i); grid.append(el("span", { class: "pcell" + (P.log[k] ? " on" : "") + (k === t ? " today" : "") + (k > t ? " fut" : ""), title: shortDate(k) })); }
      card.append(grid);
    }
    card.append(el("div", { class: "mrow" }, !over && tick, el("span", { class: "grow" }),
      !compact && el("button", { class: over ? "primary" : "ghost", onclick: () => { if (over || confirm("End this practice now? It's kept in your history.")) endPractice(); } }, over ? "Finish ✓" : "End it")));
    return card;
  }

  /* ---------- Habits ---------- */
  function habitsPage() {
    const wrap = el("div", { class: "mbody planner" });
    const t = todayKey();
    wrap.append(el("div", { class: "mhead" }, el("h2", {}, "✅ Habits"), el("span", { class: "grow" }), fbButton("page:habits", "All my habits", habitsText),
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
          el("div", { class: "grow" }, el("div", { class: "hname" }, (h.emoji ? h.emoji + " " : "") + h.name), el("div", { class: "small" }, [schedText(h), habitArea(h) && areaLabel(habitArea(h)), h.goal && goalName(h.goal) && "↑ " + goalName(h.goal)].filter(Boolean).join(" · "))),
          el("div", { class: "hstat" }, el("div", { class: "tv" }, "🔥 " + s.cur), el("div", { class: "small" }, "streak")),
          el("div", { class: "hstat" }, el("div", { class: "tv" }, String(s.best)), el("div", { class: "small" }, "best")),
          el("button", { class: "ghost lockbtn" + (h.locked ? " on" : ""), title: h.locked ? "Locked. Tap to unlock (needs your password)" : "Lock this habit so it can't be changed or deleted", onclick: async () => {
            if (h.locked) { if (!(await host.unlock("this habit"))) return; h.locked = false; } else h.locked = true;
            changed(); render();
          } }, h.locked ? "🔒" : "🔓"),
          !h.locked && el("button", { class: "ghost", onclick: () => { editing = { id: h.id, name: h.name, emoji: h.emoji, area: h.area || null, goal: h.goal || null, days: (h.days && h.days.length ? h.days : [0, 1, 2, 3, 4, 5, 6]).slice() }; render(); } }, "Edit")),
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
    const asel = areaSelect(f.area, v => { f.area = v; });
    const goalChoices = D().goals.filter(g => !g.done || g.id === f.goal);
    const lvlName = { "10y": "10 yr", "5y": "5 yr", "1y": "1 yr", q: "Qtr", m: "Month", w: "Week" };
    const gsel = el("select", { class: "psel" }, el("option", { value: "" }, "🎯 Supports a goal… (optional)"),
      ...goalChoices.map(g => { const o = el("option", { value: g.id }, `[${lvlName[g.level]}] ${g.text}`); if (g.id === f.goal) o.selected = true; return o; }));
    gsel.onchange = () => { f.goal = gsel.value || null; };
    const save = () => {
      if (!f.name.trim()) { name.focus(); return; }
      if (!f.days.length) { alert("Pick at least one day."); return; }
      const hs = D().habits;
      const days = f.days.length === 7 ? [] : f.days;
      if (f.id) Object.assign(hs.find(h => h.id === f.id), { name: f.name.trim(), emoji: f.emoji, days, area: f.area || null, goal: f.goal || null });
      else hs.push({ id: uid(), name: f.name.trim(), emoji: f.emoji, days, area: f.area || null, goal: f.goal || null, created: todayKey(), log: {} });
      editing = null; changed(); render();
    };
    name.onkeydown = e => { if (e.key === "Enter") save(); };
    const box = el("div", { class: "msec hform" },
      el("h3", {}, f.id ? "Edit habit" : "New habit"), name,
      el("div", { class: "lbl" }, "Icon"), emo,
      el("div", { class: "lbl" }, "Which days?"), days,
      el("div", { class: "lbl" }, "Part of an area"), el("div", { class: "mrow tight" }, asel, gsel),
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


  /* ---------- 📋 To-dos: personal task list with categories ----------
     D().tasks = [{ id, text, cat, due: "YYYY-MM-DD" | "", done, doneAt, created }]   D().taskCats = ["Personal", ...] */
  const openTasks = () => D().tasks.filter(x => !x.done);
  const taskSort = (a, b) => (a.due || "9999") < (b.due || "9999") ? -1 : (a.due || "9999") > (b.due || "9999") ? 1 : a.created - b.created;
  function dueBadge(x, t) {
    if (!x.due) return null;
    const cls = x.done ? "badge" : x.due < t ? "badge due-late" : x.due === t ? "badge due-today" : "badge";
    const txt = x.due < t && !x.done ? "Overdue · " + shortDate(x.due) : x.due === t ? "Today" : x.due === addDays(t, 1) ? "Tomorrow" : shortDate(x.due);
    return el("span", { class: cls }, "📅 " + txt);
  }
  function catSelect(value, onchange, cls) {
    const cats = D().taskCats;
    const sel = el("select", { class: "psel " + (cls || ""), title: "Category" },
      ...cats.map(c => { const o = el("option", { value: c }, c); if (c === value) o.selected = true; return o; }),
      el("option", { value: "__new" }, "＋ New category…"));
    if (value && !cats.includes(value)) { const o = el("option", { value }, value); o.selected = true; sel.prepend(o); }
    sel.onchange = () => {
      if (sel.value === "__new") {
        const n = (prompt("Name of the new category:") || "").trim();
        if (n && !cats.includes(n)) cats.push(n);
        if (n) { onchange(n); changed(); render(); } else sel.value = value || cats[0];
        return;
      }
      onchange(sel.value);
    };
    return sel;
  }
  // 🔔 Reminders go into the phone's / computer's calendar (Google Calendar), which does the alerting.
  const pad = n => String(n).padStart(2, "0");
  function calUrl(x, when) {
    const d = new Date(when), e = new Date(d.getTime() + 30 * 60000);
    const f = t => `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}T${pad(t.getHours())}${pad(t.getMinutes())}00`;
    return "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent("🔔 " + x.text) +
      "&dates=" + f(d) + "/" + f(e) + "&details=" + encodeURIComponent("Reminder from My Vault · " + x.cat);
  }
  const remindLabel = r => { const d = new Date(r); return shortDate(r.slice(0, 10)) + " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); };
  function remindBox(x, t) {
    const now = new Date(), later = new Date(now.getTime() + 60 * 60000);
    const date = el("input", { type: "date", class: "psel tdate", value: (x.remind || "").slice(0, 10) || x.due || t });
    const time = el("input", { type: "time", class: "psel ttime", value: (x.remind || "").slice(11, 16) || `${pad(later.getHours())}:00` });
    const go = () => {
      if (!date.value || !time.value) { alert("Pick a day and a time."); return; }
      x.remind = date.value + "T" + time.value; remindOpen = null; changed(); render();
      window.open(calUrl(x, x.remind), "_blank", "noopener");
    };
    return el("div", { class: "remindbox" },
      el("div", { class: "small" }, "🔔 When should your calendar remind you?"),
      el("div", { class: "tmeta" }, date, time),
      el("div", { class: "tmeta" }, el("button", { class: "primary", onclick: go }, "Add to calendar"),
        x.remind && el("button", { class: "ghost", onclick: () => { x.remind = null; remindOpen = null; changed(); render(); } }, "Remove reminder"),
        el("button", { class: "ghost", onclick: () => { remindOpen = null; render(); } }, "Cancel")),
      el("div", { class: "small" }, "Your calendar opens with the reminder filled in. Tap Save there."));
  }
  function addTask(text, cat, due) {
    const x = { id: uid(), text: text.trim(), cat: cat || D().taskCats[0] || "Personal", due: due || "", done: false, doneAt: null, created: Date.now() };
    D().tasks.push(x); lastCat = x.cat; changed(); return x;
  }
  function taskRow(x, t) {
    const box = el("input", { type: "checkbox", class: "tick" }); box.checked = x.done;
    box.onchange = () => { x.done = box.checked; x.doneAt = x.done ? Date.now() : null; changed(); render(); };
    const txt = el("input", { type: "text", class: "todo" + (x.done ? " done" : ""), value: x.text });
    txt.oninput = () => { x.text = txt.value; changed(); };
    const date = el("input", { type: "date", class: "psel tdate", value: x.due || "", title: "Due date (optional)" });
    date.onchange = () => { x.due = date.value || ""; changed(); render(); };
    return el("div", { class: "taskrow" + (x.done ? " muted" : "") },
      el("div", { class: "lrow todo-row" }, box, txt,
        el("button", { class: "ghost xbtn", title: "Delete", onclick: () => { if (!x.done && !confirm("Delete this to-do?")) return; D().tasks.splice(D().tasks.indexOf(x), 1); changed(); render(); } }, "×")),
      el("div", { class: "tmeta" }, catSelect(x.cat, v => { x.cat = v; changed(); render(); }), date, dueBadge(x, t),
        !x.done && el("button", { class: "ghost rbtn" + (x.remind ? " on" : ""), title: "Remind me", onclick: () => { remindOpen = remindOpen === x.id ? null : x.id; render(); } }, x.remind ? "🔔 " + remindLabel(x.remind) : "🔔 Remind me")),
      remindOpen === x.id && !x.done ? remindBox(x, t) : null);
  }
  function addBox(t, opts = {}) {
    const cats = D().taskCats;
    let cat = opts.cat || (lastCat && cats.includes(lastCat) ? lastCat : cats[0]), due = opts.due || "";
    const inp = el("input", { type: "text", id: opts.id || "task-new", class: "todo", placeholder: opts.placeholder || "Add a to-do…" });
    const sel = catSelect(cat, v => { cat = v; lastCat = v; });
    const date = el("input", { type: "date", class: "psel tdate", value: due, title: "Due date (optional)" });
    date.onchange = () => { due = date.value; };
    const go = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } addTask(v, cat, due); inp.value = ""; render(); const n = $(opts.id || "task-new"); if (n) n.focus(); };
    inp.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); go(); } };
    return el("div", { class: "taskadd" },
      el("div", { class: "lrow todo-row" }, el("span", { class: "num-badge add" }, "＋"), inp),
      el("div", { class: "tmeta" }, sel, opts.noDate ? null : date, el("button", { class: "primary", onclick: go }, "Add")));
  }
  function tasksCard(t) {
    const due = openTasks().filter(x => x.due && x.due <= t).sort(taskSort);
    const n = openTasks().length;
    const sec = el("div", { class: "msec" }, el("div", { class: "lrow", style: "margin-bottom:6px" },
      el("h3", { style: "margin:0" }, "📋 To-dos due today"), el("span", { class: "grow" }),
      el("span", { class: "linky small", onclick: () => show("tasks") }, n ? `All to-dos (${n}) →` : "All to-dos →")));
    if (due.length) for (const x of due) sec.append(taskRow(x, t));
    else sec.append(el("p", { class: "small" }, n ? "Nothing due today. 👍" : "Add personal to-dos here, or open All to-dos to sort them by category."));
    sec.append(addBox(t, { id: "task-today", due: t, noDate: true, placeholder: "Add a to-do for today…" }));
    return sec;
  }
  function tasksPage() {
    const t = todayKey(), d = D(), cats = d.taskCats;
    const wrap = el("div", { class: "mbody planner" });
    wrap.append(el("div", { class: "mhead" }, el("h2", {}, "📋 To-dos"), el("span", { class: "grow" }), fbButton("page:tasks", "All my to-dos", tasksText)));
    wrap.append(el("div", { class: "msec" }, addBox(t)));
    if (taskFilter !== "all" && taskFilter !== "due" && !cats.includes(taskFilter)) taskFilter = "all";
    const open = openTasks(), cnt = c => open.filter(x => x.cat === c).length;
    const chip = (key, label) => el("button", { class: taskFilter === key ? "on" : "", onclick: () => { taskFilter = key; render(); } }, label);
    wrap.append(el("div", { class: "fbchips" }, chip("all", `All (${open.length})`), chip("due", `📅 Due (${open.filter(x => x.due && x.due <= t).length})`),
      ...cats.map(c => chip(c, `${c} (${cnt(c)})`)),
      el("button", { class: editCats ? "on" : "", onclick: () => { editCats = !editCats; render(); } }, "＋ Add / edit categories")));
    if (editCats) {
      const box = el("div", { class: "msec" }, el("h3", {}, "Categories"), el("p", { class: "small" }, "Add a new one at the bottom. Rename by typing. ↑ moves one up. You can only delete a category with no to-dos in it."));
      cats.forEach((c, i) => {
        const inp = el("input", { type: "text", class: "todo", value: c });
        inp.onchange = () => { const v = inp.value.trim(); if (!v || cats.includes(v)) { inp.value = c; return; } for (const x of d.tasks) if (x.cat === c) x.cat = v; cats[i] = v; if (taskFilter === c) taskFilter = v; changed(); render(); };
        const used = d.tasks.some(x => x.cat === c);
        box.append(el("div", { class: "lrow todo-row" }, inp,
          i > 0 && el("button", { class: "ghost", title: "Move up", onclick: () => { cats.splice(i - 1, 0, cats.splice(i, 1)[0]); changed(); render(); } }, "↑"),
          el("button", { class: "ghost xbtn", title: used ? "Has to-dos in it" : "Delete", disabled: used || cats.length < 2, onclick: () => { cats.splice(i, 1); changed(); render(); } }, "×")));
      });
      const add = el("input", { type: "text", class: "todo", placeholder: "New category, then Enter" });
      add.onkeydown = e => { if (e.key === "Enter" && add.value.trim()) { const v = add.value.trim(); if (!cats.includes(v)) cats.push(v); changed(); render(); } };
      box.append(el("div", { class: "lrow todo-row" }, el("span", { class: "num-badge add" }, "＋"), add));
      wrap.append(box);
    }
    const shown = (taskFilter === "all" ? open : taskFilter === "due" ? open.filter(x => x.due && x.due <= t) : open.filter(x => x.cat === taskFilter)).sort(taskSort);
    if (!d.tasks.length) wrap.append(el("div", { class: "msec" }, el("p", {}, "No to-dos yet. Type one above, pick a category (Personal, Business, Home…) and, if it has a deadline, a date. Then tap ", el("b", {}, "Add"), "."),
      el("p", { class: "small" }, "To-dos with a date show on the Today page when they're due. Tap a category above to see only that one.")));
    else if (!shown.length) wrap.append(el("div", { class: "msec" }, el("p", { class: "small" }, "Nothing open here. 🎉")));
    else if (taskFilter === "all") {
      for (const c of [...cats, ...new Set(shown.map(x => x.cat).filter(c => !cats.includes(c)))]) {
        const list = shown.filter(x => x.cat === c); if (!list.length) continue;
        const sec = el("div", { class: "msec" }, el("h3", {}, `${c} (${list.length})`));
        for (const x of list) sec.append(taskRow(x, t));
        wrap.append(sec);
      }
    } else { const sec = el("div", { class: "msec" }); for (const x of shown) sec.append(taskRow(x, t)); wrap.append(sec); }
    const done = d.tasks.filter(x => x.done && (taskFilter === "all" || taskFilter === "due" || x.cat === taskFilter)).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    if (done.length) {
      const sec = el("div", { class: "msec" }, el("div", { class: "lrow" },
        el("button", { class: "ghost", onclick: () => { showDone = !showDone; render(); } }, (showDone ? "▾ " : "▸ ") + `Done (${done.length})`), el("span", { class: "grow" }),
        showDone && el("button", { class: "ghost", onclick: () => { if (!confirm(`Clear ${done.length} finished to-do${done.length > 1 ? "s" : ""}?`)) return; d.tasks = d.tasks.filter(x => !done.includes(x)); changed(); render(); } }, "Clear done")));
      if (showDone) for (const x of done) sec.append(taskRow(x, t));
      wrap.append(sec);
    }
    return wrap;
  }
  function tasksText() {
    const t = todayKey(), d = D(), lines = ["MY TO-DOS (today is " + longDate(t) + ")"];
    for (const c of d.taskCats) {
      const l = d.tasks.filter(x => !x.done && x.cat === c).sort(taskSort); if (!l.length) continue;
      lines.push("", c.toUpperCase()); for (const x of l) lines.push("- " + x.text + (x.due ? " (due " + shortDate(x.due) + (x.due < t ? ", overdue" : "") + ")" : ""));
    }
    const dn = d.tasks.filter(x => x.done); if (dn.length) { lines.push("", "DONE RECENTLY"); for (const x of dn.slice(-15)) lines.push("- " + x.text + " [" + x.cat + "]"); }
    return lines.join("\n");
  }

  /* ---------- shell ---------- */
  function render() {
    const root = $("planner"); if (!root || !host.getData()) return;
    if (page === "today") rollover();   // also catches the app being left open past midnight
    const sc = root.querySelector(".mbody"), top = sc ? sc.scrollTop : 0;
    root.innerHTML = "";
    const body = page === "today" ? todayPage() : page === "goals" ? goalsPage() : page === "compass" ? compassPage() : page === "tasks" ? tasksPage() : habitsPage();
    root.append(body); body.scrollTop = top;
  }
  const show = p => host.select(p);   // switch via the nav so the sidebar highlight follows
  return {
    init(h) { host = h; },
    show(p) { if (p !== page) { viewDay = null; editing = null; if (p === "goals" && page !== "today") gPeriod = null; } page = p; rollover(); render(); },
    clear() { const r = $("planner"); if (r) r.innerHTML = ""; viewDay = null; editing = null; },
    rollover: () => rollover(),
    openTasks: () => (host && host.getData() ? openTasks().length : 0),
    areas: () => (host && host.getData() ? areas() : []),
    startPractice: (t, a, f) => startPractice(t, a, f),
    sectionFeedback: sec => { const n = host.getData().items.filter(i => !i.deleted && i.section === sec).length; window.VaultCollection.feedback({ title: `All my ${(window.VaultCollection.SECTIONS[sec] || { label: { journal: "journal entries", notes: "notes" }[sec] }).label.toLowerCase()} (${n})`, text: sectionText(sec), history: fbStore("section:" + sec), save: () => changed() }); },
    _streaks: streaks,
  };
})();
