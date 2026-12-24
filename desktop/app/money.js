"use strict";
/* ==========================================================================
   💰 Money: budget, debts, accounts, card, subscriptions, Freedom Number and
   retirement. Lives inside the encrypted vault (S.data.money), so it's saved
   and protected exactly like journal entries.

   Checking math (same as the spreadsheet):
     Ending = Starting + Income − (counted Expenses + Debt payments from Checking + Transfers out)
   Lines marked "not counted in Checking" (rent paid from Savings, card charges, etc.) are shown
   for visibility only. Goal allocations label money already sitting in the Emergency Fund.
   ========================================================================== */
window.VaultMoney = (() => {
  const $ = id => document.getElementById(id);
  let host = null;            // { getData, changed }
  let tab = "overview", monthKey = null, editLines = false;

  /* ---------- helpers ---------- */
  const money = n => (n == null || isNaN(n)) ? "—" : (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money0 = n => (n == null || isNaN(n)) ? "—" : (n < 0 ? "−" : "") + "$" + Math.round(Math.abs(n)).toLocaleString();
  const pct = n => (n == null || !isFinite(n)) ? "—" : (n * 100).toFixed(1) + "%";
  const num = v => { const x = parseFloat(String(v).replace(/[$,\s]/g, "")); return isFinite(x) ? x : 0; };
  const uid = () => Math.random().toString(36).slice(2, 10);
  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const mLabel = k => { const [y, m] = k.split("-").map(Number); return MONTHS[m - 1] + " " + y; };
  const nextKey = k => { let [y, m] = k.split("-").map(Number); m++; if (m > 12) { m = 1; y++; } return `${y}-${String(m).padStart(2, "0")}`; };
  const nowKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const monthlyEq = s => s.freq === "yearly" ? s.amount / 12 : s.freq === "quarterly" ? s.amount / 3 : s.amount;
  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "html") e.innerHTML = v;
      else if (k === "style") e.style.cssText = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  }
  const M = () => host.getData().money;
  function save(rerender = true) { host.changed(); if (rerender) render(); }
  function numInput(value, onset, attrs = {}) {
    return el("input", { type: "text", inputmode: "decimal", class: "num", value: value === 0 || value ? String(value) : "", placeholder: "0",
      onchange: e => { onset(num(e.target.value)); save(); }, onfocus: e => e.target.select(), ...attrs });
  }
  function textInput(value, onset, attrs = {}) {
    return el("input", { type: "text", value: value || "", onchange: e => { onset(e.target.value.trim()); save(); }, ...attrs });
  }

  /* ---------- the calculation engine ---------- */
  function subsTotal(m, mk) {
    return m.subs.filter(s => s.counted && (!s.from || s.from <= mk) && (!s.until || mk <= s.until)).reduce((a, s) => a + monthlyEq(s), 0);
  }
  function compute(m) {
    const out = []; const goalCum = {}; const debtPaid = {}; const cardEnd = {};
    let sav = m.accounts.hint && m.accounts.hint.savings != null ? num(m.accounts.hint.savings) : null;
    let emer = m.accounts.hint && m.accounts.hint.emergency != null ? num(m.accounts.hint.emergency) : null;
    m.months.forEach((mk, i) => {
      const vals = m.values[mk] || {};
      const subs = subsTotal(m, mk);
      const val = l => l.auto === "subs" ? subs : num(vals[l.id]);
      const sum = (g, pred = () => true) => m.lines.filter(l => l.group === g && pred(l)).reduce((a, l) => a + val(l), 0);
      const r = { mk, subs };
      r.start = i === 0 ? num(m.firstStart) : out[i - 1].end;
      r.income = sum("income");
      r.transfers = sum("transfer");
      r.expensesCounted = sum("expense", l => l.checking !== false);
      r.expensesShown = sum("expense");
      r.debtPay = m.debts.filter(d => d.fromChecking && (!d.startMonth || d.startMonth <= mk)).reduce((a, d) => a + num(d.payments[mk]), 0);
      r.outflows = r.expensesCounted + r.debtPay + r.transfers;
      r.net = r.income - r.outflows;
      r.end = r.start + r.net;
      // debts
      r.debts = {};
      let credit = 0, honor = 0;
      for (const d of m.debts) {
        if (d.startMonth && mk < d.startMonth) { r.debts[d.id] = null; continue; }
        debtPaid[d.id] = (debtPaid[d.id] || 0) + num(d.payments[mk]);
        const bal = num(d.start) - debtPaid[d.id];
        r.debts[d.id] = bal;
        if (d.kind === "honor") honor += Math.max(0, bal); else credit += Math.max(0, bal);
      }
      r.creditDebt = credit; r.honorDebt = honor;
      // goals (cumulative allocations inside the Emergency Fund)
      r.goals = {};
      let alloc = 0;
      for (const l of m.lines.filter(l => l.group === "goal")) { goalCum[l.id] = (goalCum[l.id] ?? num(l.opening)) + num(vals[l.id]); r.goals[l.id] = goalCum[l.id]; alloc += goalCum[l.id]; }
      r.allocated = alloc;
      // accounts: an entered number wins; otherwise last known carries forward (placeholder)
      const sv = m.accounts.savings[mk], ev = m.accounts.emergency[mk];
      r.savingsEntered = sv != null && sv !== ""; r.emergencyEntered = ev != null && ev !== "";
      if (r.savingsEntered) sav = num(sv); if (r.emergencyEntered) emer = num(ev);
      r.savings = sav; r.emergency = emer;
      r.buffer = emer == null ? null : emer - alloc;
      // cards
      r.cards = {};
      for (const c of m.cards) {
        if (c.startMonth && mk < c.startMonth) { r.cards[c.id] = null; continue; }
        const start = cardEnd[c.id] == null ? num(c.start) : cardEnd[c.id];
        const charges = m.lines.filter(l => l.card === c.id).reduce((a, l) => a + val(l), 0);
        const payment = m.lines.filter(l => l.cardPayment === c.id).reduce((a, l) => a + val(l), 0);
        const end = start + charges - payment; cardEnd[c.id] = end;
        r.cards[c.id] = { start, charges, payment, end, util: num(c.limit) ? end / num(c.limit) : null };
      }
      out.push(r);
    });
    return out;
  }

  /* ---------- data setup ---------- */
  function blank() {
    return { v: 1, months: [], firstStart: 0, lines: [], values: {}, debts: [], subs: [], cards: [],
      accounts: { savings: {}, emergency: {} },
      freedom: { title: "Freedom Number", note: "", known: [], unknown: [], cushion: 0.10, income: 0 },
      retire: { age: 40, retireAge: 67, balance: 0, monthly: 200, match: 0, ret: 7, infl: 3, raise: 2, desired: 3000, other: 0, rate: 4 } };
  }
  function freshStart() {
    const m = blank();
    const k = nowKey(); m.months = [k]; m.values[k] = {};
    const L = (group, name, extra = {}) => m.lines.push({ id: uid(), group, name, checking: true, ...extra });
    L("income", "Job Income (net)"); L("income", "Other Income");
    L("transfer", "Transfer to Savings"); L("transfer", "Transfer to Emergency Fund");
    ["Rent", "Car Insurance", "Phone", "Groceries", "Gas", "Utilities", "Misc"].forEach(n => L("expense", n));
    L("expense", "Subscriptions", { auto: "subs" });
    L("goal", "Emergency cushion", { target: 1000 });
    m.freedom.known = [{ id: uid(), name: "Subscriptions", link: "subs", amount: 0 }];
    return m;
  }
  function ensure(d) {
    if (!d.money) return null;
    const m = d.money; const b = blank();
    for (const k of Object.keys(b)) if (m[k] == null) m[k] = b[k];
    m.accounts.savings = m.accounts.savings || {}; m.accounts.emergency = m.accounts.emergency || {};
    for (const k of Object.keys(b.retire)) if (m.retire[k] == null) m.retire[k] = b.retire[k];
    return m;
  }

  /* ---------- spreadsheet import (label-based, so updated copies of the workbook still work) ---------- */
  function importWorkbook(wb) {
    const m = blank();
    const MONTH_RE = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{4})$/i;
    const keyOf = name => { const x = name.trim().match(MONTH_RE); if (!x) return null; const mi = MONTHS.findIndex(s => s.toLowerCase() === x[1].slice(0, 3).toLowerCase()); return `${x[2]}-${String(mi + 1).padStart(2, "0")}`; };
    const cellNum = c => c == null ? null : typeof c.v === "number" ? c.v : (c.v == null && typeof c.r === "number" && !c.f) ? c.r : null;
    const constNum = c => c && typeof c.v === "number" ? c.v : null;     // typed-in numbers only (not formulas)
    const txt = c => c && c.v != null ? String(c.v).trim() : "";
    const rowsOf = sh => { const rows = {}; for (const [a, c] of Object.entries(sh.cells)) { const mm = a.match(/^([A-Z]+)(\d+)$/); (rows[+mm[2]] = rows[+mm[2]] || {})[mm[1]] = c; } return Object.keys(rows).map(Number).sort((a, b) => a - b).map(n => ({ n, c: rows[n] })); };
    const colLetters = "BCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    const headerMonths = rows => { for (const r of rows) { const ks = colLetters.map(L => keyOf(txt(r.c[L]) || "")).filter(Boolean); if (ks.length >= 2) return colLetters.map(L => keyOf(txt(r.c[L]) || "")); } return []; };
    const report = [];

    const monthSheets = wb.sheets.filter(s => keyOf(s.name)).map(s => ({ s, k: keyOf(s.name) })).sort((a, b) => a.k.localeCompare(b.k));
    if (!monthSheets.length) throw new Error("No month tabs (like \"Jul 2026\") were found in that workbook.");
    m.months = monthSheets.map(x => x.k);
    const lineByName = {};
    const debtByName = {};
    const getLine = (group, name, note) => {
      const key = group + "|" + name.toLowerCase();
      if (lineByName[key]) return lineByName[key];
      const n = (note || "").toLowerCase(), nm = name.toLowerCase();
      const l = { id: uid(), group, name, note: note || "", checking: true };
      if (group === "expense") {
        if (/not a checking outflow|visibility only/.test(n)) l.checking = false;
        if (/card tab|on [a-z ]*card\b|\(on .*card\)/.test(n + " " + nm)) { l.card = "card1"; l.checking = false; }
        if (/^subscriptions/.test(nm)) { l.auto = "subs"; }
        if (/\bcc\b|card payment/.test(nm + " " + n)) { l.cardPayment = "card1"; delete l.card; l.checking = true; }
      }
      if (group === "goal") { l.checking = false; const t = (note || "").match(/target\s*\$?\s*([\d,.]+)/i); if (t) l.target = num(t[1]); }
      m.lines.push(l); lineByName[key] = l; return l;
    };

    monthSheets.forEach(({ s, k }, idx) => {
      m.values[k] = {};
      let group = null;
      for (const { c } of rowsOf(s)) {
        const label = txt(c.A); if (!label) continue;
        const up = label.toUpperCase();
        if (/^starting balance/i.test(label)) { if (idx === 0) m.firstStart = cellNum(c.B) ?? 0; continue; }
        if (/^ending balance|^net change|^total/i.test(label)) continue;
        const head = label.split("(")[0].trim();
        if (c.B == null && /[A-Z]/.test(head) && head === head.toUpperCase()) {   // section header (ALL CAPS before any note)
          group = /INCOME/.test(up) ? "income" : /TRANSFER/.test(up) ? "transfer" : /DEBT/.test(up) ? "debt" : /SAVINGS|GOAL/.test(up) ? "goal" : /EXPENSE|BILL/.test(up) ? "expense" : null;
          continue;
        }
        if (!group) continue;
        if (group === "debt") {
          const f = c.C && c.C.f ? String(c.C.f) : "";
          const startM = f.match(/^=?\s*([\d.]+)\s*-/);
          const typed = constNum(c.C);
          let d = debtByName[label.toLowerCase()];
          if (!d) { d = { id: uid(), name: label, kind: "credit", fromChecking: true, start: startM ? +startM[1] : (typed != null ? typed + (cellNum(c.B) || 0) : 0), startMonth: k, payments: {}, note: "" }; m.debts.push(d); debtByName[label.toLowerCase()] = d; }
          d.payments[k] = cellNum(c.B) || 0;
          continue;
        }
        const l = getLine(group, label, txt(c.C));
        if (l.auto === "subs") continue;
        m.values[k][l.id] = cellNum(c.B) || 0;
      }
    });
    report.push(`${m.months.length} months (${mLabel(m.months[0])} – ${mLabel(m.months[m.months.length - 1])})`);

    // Subscriptions tab
    const subSheet = wb.sheets.find(s => /subscri/i.test(s.name));
    if (subSheet) {
      const rows = rowsOf(subSheet); const hm = headerMonths(rows); const notes = [];
      let started = false;
      for (const { c } of rows) {
        const label = txt(c.A);
        if (hm.length && !started && colLetters.some(L => keyOf(txt(c[L]) || ""))) { started = true; continue; }
        if (!label) continue;
        if (/^total/i.test(label)) { started = false; continue; }
        if (!started) { if (/^⚠|flag|cancel/i.test(label)) notes.push(label); continue; }
        const amounts = colLetters.map(L => constNum(c[L])).filter(x => x != null);
        const first = amounts[0] || 0;
        const fq = /yearly|annual/i.test(label) ? "yearly" : /quarter/i.test(label) ? "quarterly" : "monthly";
        const hinted = label.match(/~?\$\s*([\d.]+)/);
        if (!first && !hinted && /^other subscription/i.test(label)) continue;
        const name = label.replace(/\s*\(.*\)\s*$/, "").trim();
        m.subs.push({ id: uid(), name, amount: first || (hinted ? +hinted[1] : 0), freq: first ? "monthly" : fq, counted: !!first, from: "", until: "", note: first ? "" : "Not counted in the budget yet (was $0 in your spreadsheet)" });
      }
      for (const n of notes) { const s = m.subs.find(s => n.toLowerCase().includes(s.name.toLowerCase())); if (s) s.note = n.replace(/^⚠️?\s*/, ""); }
      report.push(`${m.subs.length} subscriptions`);
    }

    // Debts of Honor (separate track, not paid from Checking in the budget math)
    const honor = wb.sheets.find(s => /honor/i.test(s.name));
    if (honor) {
      const rows = rowsOf(honor); const hm = headerMonths(rows);
      const desc = rows.map(r => txt(r.c.A)).find(t => t.length > 60) || "";
      for (const { c } of rows) {
        const label = txt(c.A); const mm = label.match(/^(.*?)\s+[—–-]\s+Payment$/i); if (!mm) continue;
        const name = mm[1].trim();
        const balRow = rows.find(r => new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s+[—–-]\\s+Balance", "i").test(txt(r.c.A)));
        const firstL = colLetters[hm.findIndex(Boolean)] || "B";
        const f = balRow && balRow.c[firstL] && balRow.c[firstL].f ? String(balRow.c[firstL].f) : "";
        const startM = f.match(/^=?\s*([\d.]+)\s*-/);
        const typed = balRow ? constNum(balRow.c[firstL]) : null;
        const firstPay = constNum(c[firstL]) || 0;
        const d = { id: uid(), name, kind: "honor", fromChecking: false, start: startM ? +startM[1] : (typed != null ? typed + firstPay : 0), startMonth: hm.find(Boolean) || m.months[0], payments: {}, note: desc };
        colLetters.forEach((L, i) => { if (hm[i]) d.payments[hm[i]] = constNum(c[L]) || 0; });
        m.debts.push(d);
      }
      report.push(`${m.debts.length} debts`);
    }

    // Accounts tab
    const acct = wb.sheets.find(s => /^accounts?$/i.test(s.name.trim()));
    if (acct) {
      const rows = rowsOf(acct); const hm = headerMonths(rows);
      for (const { c } of rows) {
        const label = txt(c.A).toLowerCase();
        const target = /^savings/.test(label) ? "savings" : /^emergency/.test(label) ? "emergency" : null;
        if (!target) continue;
        colLetters.forEach((L, i) => { const v = constNum(c[L]); if (hm[i] && v != null) m.accounts[target][hm[i]] = v; });
      }
    }

    // Credit card tab
    const card = wb.sheets.find(s => /card/i.test(s.name) && !/subscri/i.test(s.name));
    if (card) {
      const rows = rowsOf(card); const hm = headerMonths(rows);
      const title = txt(rows[0] && rows[0].c.A).replace(/\s+[—–-].*$/, "") || card.name;
      const startRow = rows.find(r => /^starting balance/i.test(txt(r.c.A)));
      const limRow = rows.find(r => /^(credit )?limit/i.test(txt(r.c.A)));
      const firstCol = colLetters[hm.findIndex(Boolean)] || "B";
      m.cards.push({ id: "card1", name: title, start: startRow ? (constNum(startRow.c[firstCol]) || 0) : 0, limit: limRow ? (constNum(limRow.c[firstCol]) || 0) : 0, startMonth: hm.find(Boolean) || m.months[0] });
      report.push("1 credit card");
    } else {
      for (const l of m.lines) { delete l.card; delete l.cardPayment; }
    }

    // Freedom Number tab
    const fr = wb.sheets.find(s => /freedom/i.test(s.name));
    if (fr) {
      const rows = rowsOf(fr); let sec = null;
      m.freedom.title = txt(rows[0] && rows[0].c.A) || "Freedom Number";
      m.freedom.note = rows.map(r => txt(r.c.A)).find(t => t.length > 60) || "";
      for (const { c } of rows) {
        const label = txt(c.A); if (!label) continue;
        if (/^KNOWN/i.test(label)) { sec = "known"; continue; }
        if (/^STILL UNKNOWN|^UNKNOWN/i.test(label)) { sec = "unknown"; continue; }
        if (/^subtotal|^freedom number|^gap/i.test(label)) { sec = null; continue; }
        if (/cushion|buffer %/i.test(label)) { m.freedom.cushion = constNum(c.B) ?? 0.1; continue; }
        if (/current .*income/i.test(label)) { m.freedom.income = constNum(c.B) || 0; continue; }
        if (!sec) continue;
        const isSubs = c.B && c.B.f && /subscri/i.test(String(c.B.f));
        m.freedom[sec].push({ id: uid(), name: label, amount: isSubs ? 0 : (constNum(c.B) || 0), link: isSubs ? "subs" : undefined, note: txt(c.C) });
      }
      report.push("Freedom Number");
    }
    if (!m.lines.some(l => l.auto === "subs") && m.subs.length) m.lines.push({ id: uid(), group: "expense", name: "Subscriptions", auto: "subs", checking: true });
    return { m, report };
  }

  /* ---------- start the budget fresh from a chosen month, keeping the setup ---------- */
  function rebase(m, startKey, keepHistory) {
    const rows = compute(m);
    const before = rows.filter(r => r.mk < startKey).pop();       // last old month before the new start
    const lastOld = m.months[m.months.length - 1];
    if (keepHistory) {
      if (!m.months.includes(startKey)) { let k = lastOld; while (k < startKey) { k = nextKey(k); m.months.push(k); m.values[k] = {}; for (const l of m.lines) if ((l.group === "expense" || l.group === "goal") && !l.auto) m.values[k][l.id] = num((m.values[lastOld] || {})[l.id]); } }
      m.review = { start: startKey, items: ["start", "income", "accounts", "debts", "card", "subs", "freedom"] };
      return m;
    }
    // carry balances forward as the new starting points
    if (before) {
      for (const d of m.debts) if (before.debts[d.id] != null) { d.start = Math.max(0, before.debts[d.id]); d.startMonth = startKey; for (const pk of Object.keys(d.payments)) if (pk < startKey) delete d.payments[pk]; }
      for (const c of m.cards) if (before.cards[c.id]) { c.start = before.cards[c.id].end; c.startMonth = startKey; }
      for (const l of m.lines) if (l.group === "goal") l.opening = before.goals[l.id] || 0;
      m.accounts.hint = { savings: before.savings, emergency: before.emergency };
    } else {
      for (const d of m.debts) { d.startMonth = startKey; for (const pk of Object.keys(d.payments)) if (pk < startKey) delete d.payments[pk]; }
      for (const c of m.cards) c.startMonth = startKey;
    }
    // Months the spreadsheet already has (from the start month on) keep their numbers.
    // Months it doesn't have get the bills and goal amounts from the newest earlier month; income and transfers start empty.
    const had = new Set(m.months.filter(k => k >= startKey));
    const startRow = rows.find(r => r.mk === startKey);
    const tmpl = m.values[before ? before.mk : m.months[0]] || {};
    const months = [startKey]; let k = startKey; while (k < lastOld) { k = nextKey(k); months.push(k); }
    const oldVals = m.values; m.values = {};
    for (const mk of months) {
      if (had.has(mk)) { m.values[mk] = oldVals[mk] || {}; continue; }
      m.values[mk] = {}; for (const l of m.lines) if ((l.group === "expense" || l.group === "goal") && !l.auto) m.values[mk][l.id] = num(tmpl[l.id]);
    }
    m.months = months;
    m.firstStart = (startRow && !before) ? startRow.start : 0;   // only trust it when the spreadsheet itself starts here
    // Account balances typed in earlier columns become the carried-forward starting point.
    m.accounts.hint = m.accounts.hint || {};
    for (const key of ["savings", "emergency"]) {
      const earlier = Object.keys(m.accounts[key]).filter(mk => mk < startKey).sort();
      if (m.accounts.hint[key] == null && earlier.length) m.accounts.hint[key] = num(m.accounts[key][earlier[earlier.length - 1]]);
      for (const mk of earlier) delete m.accounts[key][mk];
    }
    for (const s of m.subs) { if (s.from && s.from < startKey) s.from = ""; if (s.until && s.until < startKey) s.until = startKey; }
    m.review = { start: startKey, items: ["start", "income", "bills", "accounts", "debts", "card", "subs", "freedom"] };
    return m;
  }
  const REVIEW = {
    start: ["Type your real Checking balance as the starting balance", "month"],
    income: ["Enter this month's income", "month"],
    bills: ["Check your bill amounts (rent, phone, insurance…)", "month"],
    accounts: ["Type your real Savings and Emergency Fund balances", "accounts"],
    debts: ["Update what you still owe on each debt", "debts"],
    card: ["Update your card balance and limit", "card"],
    subs: ["Check your subscriptions (cancel any you dropped)", "subs"],
    freedom: ["Check your Freedom Number costs and income", "freedom"],
  };
  function reviewBanner(m) {
    if (!m.review || !m.review.items.length) return null;
    return el("div", { class: "review" },
      el("div", { class: "drow" }, el("b", {}, "📋 Bring your numbers up to date"), el("span", { class: "grow" }), el("button", { class: "ghost", onclick: () => { delete m.review; save(); } }, "Hide")),
      el("p", { class: "small" }, "These came from your old spreadsheet, so they're probably out of date. Tick each one off as you go."),
      ...m.review.items.map(k => el("div", { class: "ritem" },
        el("input", { type: "checkbox", onchange: () => { m.review.items = m.review.items.filter(x => x !== k); save(); } }),
        el("span", { class: "linky", onclick: () => { tab = REVIEW[k][1]; if (REVIEW[k][1] === "month") monthKey = m.review.start; render(); } }, REVIEW[k][0]))));
  }
  function askStartMonth(m) {
    return new Promise(resolve => {
      const now = nowKey(), d = new Date();
      const opts = [now, nextKey(now), nextKey(nextKey(now))];
      let prev = m.months[0]; const cand = []; for (let k = prev; k < now; k = nextKey(k)) cand.push(k);
      const all = [...new Set([...cand.slice(-3), ...opts])];
      const def = d.getDate() >= 20 ? nextKey(now) : now;
      const dlg = el("dialog", { class: "mdlg" },
        el("h3", {}, "Start your budget from which month?"),
        el("p", { class: "small" }, `Your spreadsheet covers ${mLabel(m.months[0])} – ${mLabel(m.months[m.months.length - 1])}. Since those numbers are old, My Vault keeps your setup (categories, subscriptions, debts, card, goals, Freedom Number) and starts fresh from the month you pick. Balances carry over as starting points for you to check.`),
        el("label", {}, "Start from ", el("select", { id: "rb-month" }, all.map(k => el("option", { value: k, selected: k === def }, mLabel(k))))),
        el("label", { class: "chk", style: "display:block;margin-top:10px" }, el("input", { type: "checkbox", id: "rb-keep" }), " Keep the old months too, as history"),
        el("div", { class: "actions" },
          el("button", { onclick: () => { dlg.close(); resolve(null); } }, "Cancel"),
          el("button", { class: "primary", onclick: () => { const r = { start: dlg.querySelector("#rb-month").value, keep: dlg.querySelector("#rb-keep").checked }; dlg.close(); resolve(r); } }, "Continue")));
      dlg.addEventListener("close", () => { dlg.remove(); resolve(null); });
      document.body.append(dlg); dlg.showModal();
    });
  }

  /* ---------- Excel export (same layout as the original spreadsheet, so it can be imported again) ---------- */
  function exportSpec(m) {
    const rows = compute(m);
    const H = (v, extra = {}) => ({ v, b: true, ...extra });
    const T = v => ({ v });
    const $v = (v, extra = {}) => ({ v: Math.round((+v || 0) * 100) / 100, fmt: "money", ...extra });
    const sheets = [];
    const mhead = ["", ...rows.map(r => H(mLabel(r.mk)))];
    const goals = m.lines.filter(l => l.group === "goal");

    // Dashboard
    const dash = [[H("Budget Dashboard — " + mLabel(m.months[0]) + " to " + mLabel(m.months[m.months.length - 1]), { size: 14 })], [T("Exported from My Vault on " + new Date().toLocaleDateString() + ". Edit in My Vault; this file is a copy.")], [], mhead,
      [T("Starting Balance"), ...rows.map(r => $v(r.start))], [H("Ending Balance"), ...rows.map(r => $v(r.end, { b: true }))], [],
      [H("DEBT REMAINING BY MONTH")], ...m.debts.map(d => [T(d.name + (d.kind === "honor" ? " (honor)" : "")), ...rows.map(r => r.debts[d.id] == null ? null : $v(Math.max(0, r.debts[d.id])))]),
      [H("Total — credit report"), ...rows.map(r => $v(r.creditDebt, { b: true }))], [H("Total — Debts of Honor"), ...rows.map(r => $v(r.honorDebt, { b: true }))], [],
      ...goals.map(g => [T(g.name + " saved (cumulative)"), ...rows.map(r => $v(r.goals[g.id]))]),
      [T("True free buffer"), ...rows.map(r => r.buffer == null ? null : $v(r.buffer))]];
    sheets.push({ name: "Dashboard", widths: [40, ...rows.map(() => 13)], rows: dash, freeze: [1, 4] });

    // Subscriptions
    const subRows = [[H("Subscriptions — Itemized", { size: 14 })], [T("This total feeds the 'Subscriptions' line in every monthly budget tab. Cancel one by setting it to 0.")], [], mhead];
    const subStart = subRows.length + 1;
    for (const sb of m.subs) {
      const label = sb.freq === "monthly" ? sb.name : `${sb.name} (${sb.freq}, ~$${num(sb.amount)})`;
      subRows.push([T(label), ...rows.map(r => $v(sb.counted && (!sb.from || sb.from <= r.mk) && (!sb.until || r.mk <= sb.until) ? monthlyEq(sb) : 0, { input: true }))]);
    }
    const subTotalRow = subRows.length + 1;
    const colL = i => String.fromCharCode(66 + i);   // B, C, D…
    subRows.push([H("TOTAL"), ...rows.map((r, i) => ({ ...$v(r.subs, { b: true }), f: m.subs.length ? `SUM(${colL(i)}${subStart}:${colL(i)}${subTotalRow - 1})` : undefined }))]);
    subRows.push([]);
    for (const sb of m.subs.filter(x => x.note)) subRows.push([T("⚠️ " + sb.name + " — " + sb.note)]);
    sheets.push({ name: "Subscriptions", widths: [40, ...rows.map(() => 12)], rows: subRows, freeze: [1, 4] });

    // One tab per month
    rows.forEach((r, i) => {
      const vals = m.values[r.mk] || {};
      const out = [[H(mLabel(r.mk) + " — Budget", { size: 14 })], [], [T("Starting Balance"), $v(r.start, { input: i === 0 })], []];
      const sec = (title, group) => {
        out.push([H(title)]);
        for (const l of m.lines.filter(x => x.group === group)) {
          let note = l.note || "";
          if (group === "expense" && l.card) note = (note ? note + " — " : "") + "on card, see Card tab — not a Checking outflow";
          else if (group === "expense" && l.checking === false && !/not a checking outflow/i.test(note)) note = (note ? note + " — " : "") + "not a Checking outflow";
          if (l.cardPayment && !/card payment/i.test(note)) note = (note ? note + " — " : "") + "card payment";
          if (group === "goal" && num(l.target)) note = (note ? note + " — " : "") + "target $" + num(l.target);
          const name = l.auto === "subs" ? "Subscriptions (see Subscriptions tab)" : l.name;
          out.push([T(name), l.auto === "subs" ? { ...$v(r.subs), f: `Subscriptions!${colL(i)}${subTotalRow}` } : $v(vals[l.id], { input: true, muted: group === "expense" && l.checking === false }), note ? { v: note, muted: true } : null]);
        }
      };
      sec("INCOME", "income"); out.push([H("Total Income"), $v(r.income, { b: true })], []);
      sec("TRANSFERS OUT (your manual moves)", "transfer"); out.push([H("Total Transfers Out"), $v(r.transfers, { b: true })], []);
      sec("FIXED EXPENSES", "expense"); out.push([H("Total Expenses counted in Checking"), $v(r.expensesCounted, { b: true })], []);
      out.push([H("DEBT PAYOFF"), null, H("Balance Remaining")]);
      for (const d of m.debts.filter(x => x.fromChecking && r.debts[x.id] != null)) out.push([T(d.name), $v(d.payments[r.mk], { input: true }), $v(Math.max(0, r.debts[d.id]))]);
      out.push([H("Total Debt Payments"), $v(r.debtPay, { b: true })], []);
      sec("SAVINGS — GOAL TRACKING (informational)", "goal"); out.push([]);
      out.push([H("Total Outflows (Expenses + Debt + Transfers)"), $v(r.outflows, { b: true })], [H("Net Change This Month"), $v(r.net, { b: true })], [H("ENDING BALANCE", { size: 13 }), $v(r.end, { b: true, size: 13 })]);
      sheets.push({ name: mLabel(r.mk), widths: [46, 14, 52], rows: out });
    });

    // Debts of Honor
    const honor = m.debts.filter(d => d.kind === "honor");
    if (honor.length) {
      const hr = [[H("Debts of Honor — No Credit Report Impact", { size: 14 })], [T(honor[0].note || "Real money owed that doesn't affect your credit score. Tracked separately from the monthly budget.")], [], mhead];
      for (const d of honor) {
        hr.push([T(d.name + " — Payment"), ...rows.map(r => r.debts[d.id] == null ? null : $v(d.payments[r.mk], { input: true }))]);
        hr.push([T(d.name + " — Balance Remaining"), ...rows.map(r => r.debts[d.id] == null ? null : $v(Math.max(0, r.debts[d.id])))], []);
      }
      hr.push([H("TOTAL REMAINING"), ...rows.map(r => $v(r.honorDebt, { b: true }))]);
      sheets.push({ name: "Debts of Honor", widths: [40, ...rows.map(() => 12)], rows: hr, freeze: [1, 4] });
    }

    // Accounts
    const ar = [[H("Accounts — Real Balances vs. Tracked Allocations", { size: 14 })], [T("Savings and Emergency Fund show the balance you entered, or the last one carried forward.")], [], mhead,
      [H("REAL ACCOUNT BALANCES")],
      [T("Checking — from budget Ending Balance"), ...rows.map(r => $v(r.end))],
      [T("Savings — actual balance"), ...rows.map(r => r.savings == null ? null : $v(r.savings, { input: r.savingsEntered, i: !r.savingsEntered }))],
      [T("Emergency Fund acct — actual balance"), ...rows.map(r => r.emergency == null ? null : $v(r.emergency, { input: r.emergencyEntered, i: !r.emergencyEntered }))], [],
      [H("ALLOCATED OUT OF EMERGENCY FUND ACCT")], ...goals.map(g => [T(g.name + " — cumulative"), ...rows.map(r => $v(r.goals[g.id]))]),
      [T("Total Allocated"), ...rows.map(r => $v(r.allocated))], [],
      [H("TRUE FREE BUFFER (Emergency Fund minus allocations)"), ...rows.map(r => r.buffer == null ? null : $v(r.buffer, { b: true }))]];
    sheets.push({ name: "Accounts", widths: [46, ...rows.map(() => 12)], rows: ar, freeze: [1, 4] });

    // Cards
    for (const c of m.cards) {
      const rs = rows.filter(r => r.cards[c.id]);
      sheets.push({ name: m.cards.length > 1 ? "Card - " + c.name : "Credit Card", widths: [34, ...rs.map(() => 12)], freeze: [1, 4], rows: [
        [H(c.name + " — Balance & Utilization", { size: 14 })], [T("Charges come from budget lines marked as on this card. Keep utilization under ~30%.")], [], ["", ...rs.map(r => H(mLabel(r.mk)))],
        [T("Starting Balance"), ...rs.map((r, i) => $v(r.cards[c.id].start, { input: i === 0 }))],
        [T("New Charges"), ...rs.map(r => $v(r.cards[c.id].charges))],
        [T("Payment"), ...rs.map(r => $v(r.cards[c.id].payment))],
        [H("Ending Balance"), ...rs.map(r => $v(r.cards[c.id].end, { b: true }))],
        [T("Credit Limit"), ...rs.map(() => $v(c.limit, { input: true }))],
        [T("Utilization %"), ...rs.map(r => ({ v: r.cards[c.id].util == null ? null : Math.round(r.cards[c.id].util * 1000) / 1000, fmt: "pct" }))]] });
    }

    // Freedom Number
    const f = m.freedom, subsNow = rows[0] ? rows[0].subs : 0;
    const famt = x => x.link === "subs" ? subsNow : num(x.amount);
    const known = f.known.reduce((a, x) => a + famt(x), 0), unknown = f.unknown.reduce((a, x) => a + famt(x), 0);
    const fnum = (known + unknown) * (1 + num(f.cushion));
    sheets.push({ name: "Freedom Number", widths: [46, 14, 60], rows: [
      [H(f.title || "Freedom Number", { size: 14 })], [{ v: f.note || "", wrap: false }], [],
      [H("KNOWN RECURRING COSTS")], ...f.known.map(x => [T(x.name), x.link === "subs" ? { ...$v(subsNow), f: `Subscriptions!B${subTotalRow}` } : $v(x.amount, { input: true }), x.note ? { v: x.note, muted: true } : null]),
      [H("Subtotal — Known Costs"), $v(known, { b: true })], [],
      [H("STILL UNKNOWN — FILL IN WHEN CONFIRMED")], ...f.unknown.map(x => [T(x.name), $v(x.amount, { input: true }), x.note ? { v: x.note, muted: true } : null]),
      [H("Subtotal — Unknown Costs"), $v(unknown, { b: true })], [],
      [T("Cushion / Buffer %"), { v: num(f.cushion), fmt: "pct", input: true }], [],
      [H("FREEDOM NUMBER (monthly)", { size: 13 }), $v(fnum, { b: true, size: 13 })], [],
      [T("Current Job Income (net)"), $v(f.income, { input: true })],
      [H("Gap to Close (Freedom Number minus Income)"), $v(fnum - num(f.income), { b: true }), { v: "Positive = extra income needed. Negative = already covered.", muted: true }]] });

    // Retirement (for reference)
    const R = m.retire, sim = simulate(R);
    const rate = num(R.rate) / 100 || 0.04, inc = sim.real * rate / 12;
    sheets.push({ name: "Retirement", widths: [46, 16], rows: [
      [H("Retirement — your assumptions and the estimate", { size: 14 })], [T("Estimates only, based on the assumptions below. Not financial advice.")], [],
      [T("Your age"), { v: num(R.age) }], [T("Retire at age"), { v: num(R.retireAge) }], [T("Saved so far"), $v(R.balance)], [T("You add each month"), $v(R.monthly)], [T("Employer match each month"), $v(R.match)],
      [T("Raise contribution each year"), { v: num(R.raise) / 100, fmt: "pct" }], [T("Average yearly return"), { v: num(R.ret) / 100, fmt: "pct" }], [T("Inflation"), { v: num(R.infl) / 100, fmt: "pct" }], [T("Safe yearly withdrawal"), { v: num(R.rate) / 100, fmt: "pct" }],
      [T("Monthly income wanted (today's $)"), $v(R.desired)], [T("Other monthly income (today's $)"), $v(R.other)], [],
      [H("Saved at retirement (today's $)"), $v(sim.real, { b: true })], [T("Saved at retirement (future $)"), $v(sim.nominal)],
      [H("Monthly income from savings (today's $)"), $v(inc, { b: true })], [H("Total monthly income (today's $)"), $v(inc + num(R.other), { b: true })]] });
    return { name: `My Budget ${mLabel(m.months[0])} - ${mLabel(m.months[m.months.length - 1])}.xlsx`, sheets };
  }
  async function doExport() {
    const r = await window.vaultFS.exportXlsx(exportSpec(M()));
    if (r && r.ok) alert("Saved: " + r.path + "\n\nThis Excel file is NOT encrypted. Anyone who opens it can read it, so delete it when you're done.");
  }

  /* ---------- rendering ---------- */
  const TABS = [["overview", "Overview"], ["month", "Month"], ["debts", "Debts"], ["accounts", "Accounts & Goals"], ["card", "Card"], ["subs", "Subscriptions"], ["freedom", "Freedom #"], ["retire", "Retirement"]];
  function render() {
    const root = $("money"); if (!root) return;
    const st = root.querySelector(".mbody")?.scrollTop || 0;
    root.innerHTML = "";
    const d = host.getData();
    const m = ensure(d);
    if (!m) { root.append(welcome()); return; }
    if (!monthKey || !m.months.includes(monthKey)) monthKey = m.months.find(k => k >= nowKey()) || m.months[m.months.length - 1];
    const tabs = el("div", { class: "mtabs" }, TABS.map(([k, t]) => el("button", { class: tab === k ? "on" : "", onclick: () => { tab = k; editLines = false; render(); } }, t)));
    const body = el("div", { class: "mbody" });
    const rows = compute(m);
    ({ overview, month, debts, accounts, card, subs, freedom, retire })[tab](body, m, rows);
    root.append(tabs, body);
    body.scrollTop = st;
  }
  function welcome() {
    return el("div", { class: "mwelcome" },
      el("h2", {}, "💰 Money"),
      el("p", {}, "Track your monthly budget, debts, accounts and savings goals, your credit card, subscriptions, your Freedom Number, and retirement. It's all encrypted inside your vault like everything else."),
      el("div", { class: "mrow" },
        el("button", { class: "primary", onclick: doImport }, "📥 Import from my Excel budget"),
        el("button", { onclick: () => { host.getData().money = freshStart(); tab = "month"; save(); } }, "Start fresh")),
      el("p", { class: "small" }, "Importing reads your spreadsheet once and copies the numbers into the vault. After that, update everything here. The spreadsheet file itself isn't changed or encrypted, so delete it if you don't need it anymore."));
  }
  async function doImport() {
    const wb = await window.vaultFS.pickXlsx(); if (!wb) return;
    try {
      const { m, report } = importWorkbook(wb);
      const choice = await askStartMonth(m); if (!choice) return;
      if (host.getData().money && !confirm("Replace the Money section with what's in this spreadsheet? Numbers you've typed here will be lost.")) return;
      rebase(m, choice.start, choice.keep);
      host.getData().money = m; tab = "overview"; monthKey = choice.start; save();
      alert("Imported from " + wb.name + ":\n• " + report.join("\n• ") + "\n\nYour budget starts in " + mLabel(choice.start) + ". Use the checklist on the Overview page to bring the numbers up to date.");
    } catch (e) { alert("Couldn't import that spreadsheet: " + e.message); }
  }

  /* ----- Overview ----- */
  function overview(b, m, rows) {
    const cur = rows.find(r => r.mk === monthKey) || rows[rows.length - 1];
    const tiles = [
      ["Checking at end of " + mLabel(cur.mk), money(cur.end), cur.end < 0 ? "bad" : ""],
      ["Debt left (credit report)", money0(cur.creditDebt), ""],
      ["Debts of Honor left", money0(cur.honorDebt), ""],
      ["True free buffer", cur.buffer == null ? "—" : money0(cur.buffer), cur.buffer != null && cur.buffer < 0 ? "bad" : ""],
    ];
    for (const c of m.cards) { const x = cur.cards[c.id]; if (x) tiles.push([c.name + " utilization", pct(x.util), x.util > 0.3 ? "bad" : x.util > 0.1 ? "warn" : "good"]); }
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Overview"), monthPicker(m), el("span", { class: "grow" }), el("button", { onclick: doExport, title: "Save the whole Money section as an Excel file" }, "📤 Export to Excel"), el("button", { onclick: doImport, title: "Re-import from a spreadsheet" }, "📥 Import from Excel")));
    const rb = reviewBanner(m); if (rb) b.append(rb);
    b.append(el("div", { class: "tiles" }, tiles.map(([t, v, cls]) => el("div", { class: "tile " + cls }, el("div", { class: "tl" }, t), el("div", { class: "tv" }, v)))));
    // goals progress
    const goals = m.lines.filter(l => l.group === "goal");
    if (goals.length) b.append(el("h3", {}, "Savings goals"), ...goals.map(g => goalBar(g, cur.goals[g.id] || 0)));
    // chart
    b.append(el("h3", {}, "Checking balance and debt, month by month"),
      lineChart(rows.map(r => mLabel(r.mk).replace(" 20", " '")), [
        { name: "Checking (end of month)", color: "var(--accent)", data: rows.map(r => r.end) },
        { name: "Debt left (all)", color: "var(--danger)", data: rows.map(r => r.creditDebt + r.honorDebt) },
      ]));
    // table like the old Dashboard
    const t = el("table", { class: "grid" });
    t.append(el("tr", {}, el("th", {}, ""), rows.map(r => el("th", { class: r.mk === monthKey ? "cur" : "" }, mLabel(r.mk)))));
    const line = (label, f, cls = "") => t.append(el("tr", { class: cls }, el("td", {}, label), rows.map(r => el("td", { class: "n" + (r.mk === monthKey ? " cur" : "") }, f(r)))));
    line("Starting balance", r => money(r.start));
    line("Ending balance", r => money(r.end), "strong");
    for (const dd of m.debts) line(dd.name + (dd.kind === "honor" ? " (honor)" : ""), r => r.debts[dd.id] == null ? "" : money0(Math.max(0, r.debts[dd.id])));
    for (const g of goals) line(g.name + " (saved)", r => money0(r.goals[g.id]));
    b.append(el("h3", {}, "All months"), el("div", { class: "scrollx" }, t));
  }
  function goalBar(g, saved) {
    const target = num(g.target);
    const p = target ? Math.min(1, saved / target) : 0;
    return el("div", { class: "goal" }, el("div", { class: "gl" }, el("b", {}, g.name), " ", money0(saved), target ? ` of ${money0(target)} (${Math.round(p * 100)}%)` : " saved (no target set)"),
      el("div", { class: "bar" }, el("i", { style: `width:${p * 100}%` })));
  }

  /* ----- Month ----- */
  function monthPicker(m) {
    const i = m.months.indexOf(monthKey);
    return el("div", { class: "mpick" },
      el("button", { disabled: i <= 0, onclick: () => { monthKey = m.months[i - 1]; render(); }, title: "Previous month" }, "‹"),
      el("select", { onchange: e => { monthKey = e.target.value; render(); } }, m.months.map(k => el("option", { value: k, selected: k === monthKey }, mLabel(k)))),
      el("button", { disabled: i >= m.months.length - 1, onclick: () => { monthKey = m.months[i + 1]; render(); }, title: "Next month" }, "›"));
  }
  function addMonth(m) {
    const last = m.months[m.months.length - 1]; const k = nextKey(last);
    m.months.push(k); m.values[k] = {};
    // carry over the bills and goal amounts from last month (income and transfers start empty)
    for (const l of m.lines) if ((l.group === "expense" || l.group === "goal") && !l.auto) m.values[k][l.id] = num((m.values[last] || {})[l.id]);
    for (const d of m.debts) if (d.payments[last] != null && d.fromChecking) d.payments[k] = d.payments[last];
    monthKey = k; save();
  }
  function month(b, m, rows) {
    const r = rows.find(x => x.mk === monthKey); const vals = (m.values[monthKey] = m.values[monthKey] || {});
    const isLast = monthKey === m.months[m.months.length - 1], isFirst = monthKey === m.months[0];
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Budget"), monthPicker(m), el("span", { class: "grow" }),
      el("button", { onclick: () => addMonth(m) }, "＋ Add " + mLabel(nextKey(m.months[m.months.length - 1]))),
      el("button", { class: editLines ? "primary" : "", onclick: () => { editLines = !editLines; render(); } }, editLines ? "✓ Done editing" : "✏️ Edit categories")));
    const rb = reviewBanner(m); if (rb) b.append(rb);
    b.append(el("div", { class: "tiles" },
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Starting balance" + (isFirst ? "" : " (carried from last month)")),
        isFirst ? numInput(m.firstStart, v => m.firstStart = v, { class: "num big" }) : el("div", { class: "tv" }, money(r.start))),
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Income"), el("div", { class: "tv" }, money(r.income))),
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Going out of Checking"), el("div", { class: "tv" }, money(r.outflows))),
      el("div", { class: "tile " + (r.end < 0 ? "bad" : "good") }, el("div", { class: "tl" }, "Ending balance"), el("div", { class: "tv" }, money(r.end)))));

    const section = (title, group, hint) => {
      const ls = m.lines.filter(l => l.group === group);
      const box = el("div", { class: "msec" }, el("h3", {}, title), hint ? el("p", { class: "small" }, hint) : null);
      for (const l of ls) {
        const auto = l.auto === "subs";
        const cell = auto ? el("span", { class: "n linky", onclick: () => { tab = "subs"; render(); } }, money(r.subs))
          : numInput(vals[l.id], v => vals[l.id] = v);
        const badges = [];
        if (group === "expense" && l.checking === false) badges.push(el("span", { class: "badge" }, l.card ? "on card, not counted in Checking" : "not counted in Checking"));
        if (l.cardPayment) badges.push(el("span", { class: "badge" }, "card payment"));
        if (auto) badges.push(el("span", { class: "badge" }, "from Subscriptions"));
        if (group === "goal") badges.push(el("span", { class: "badge" }, "saved so far " + money0(r.goals[l.id])));
        if (editLines) {
          box.append(el("div", { class: "lrow edit" },
            textInput(l.name, v => l.name = v || l.name, { class: "lname" }),
            group === "expense" ? el("label", { class: "chk" }, el("input", { type: "checkbox", checked: l.checking !== false, onchange: e => { l.checking = e.target.checked; save(); } }), "counts in Checking") : null,
            group === "expense" && m.cards.length ? el("select", { onchange: e => { const v = e.target.value; delete l.card; delete l.cardPayment; if (v.startsWith("c:")) { l.card = v.slice(2); l.checking = false; } if (v.startsWith("p:")) l.cardPayment = v.slice(2); save(); } },
              el("option", { value: "" }, "no card link"),
              m.cards.flatMap(c => [el("option", { value: "c:" + c.id, selected: l.card === c.id }, "charged to " + c.name), el("option", { value: "p:" + c.id, selected: l.cardPayment === c.id }, "payment to " + c.name)])) : null,
            group === "goal" ? el("label", { class: "chk" }, "target ", numInput(l.target, v => l.target = v)) : null,
            textInput(l.note, v => l.note = v, { placeholder: "note", class: "lnote" }),
            auto ? null : el("button", { class: "danger ghost", title: "Remove this line from every month", onclick: () => { if (confirm(`Remove "${l.name}" from every month?`)) { m.lines = m.lines.filter(x => x !== l); save(); } } }, "✕")));
        } else {
          box.append(el("div", { class: "lrow" + (group === "expense" && l.checking === false ? " muted" : "") },
            el("span", { class: "lname" }, l.name), el("span", { class: "lmid" }, badges, l.note ? el("span", { class: "small" }, l.note) : null), cell));
        }
      }
      if (editLines) box.append(el("button", { onclick: () => { m.lines.push({ id: uid(), group, name: "New line", checking: group !== "goal" }); save(); } }, "＋ Add line"));
      return box;
    };
    b.append(section("Income", "income"));
    b.append(section("Transfers out (your manual moves)", "transfer", "Money you move from Checking to Savings or the Emergency Fund."));
    b.append(section("Expenses", "expense", "Greyed lines are shown for the record but don't come out of Checking."));
    // debts paid from checking
    const dbox = el("div", { class: "msec" }, el("h3", {}, "Debt payments (from Checking)"));
    const cd = m.debts.filter(dd => dd.fromChecking && (!dd.startMonth || dd.startMonth <= monthKey));
    if (!cd.length) dbox.append(el("p", { class: "small" }, "None. Add debts on the Debts page."));
    for (const dd of cd) dbox.append(el("div", { class: "lrow" }, el("span", { class: "lname" }, dd.name),
      el("span", { class: "lmid" }, el("span", { class: "badge" }, "left after this month " + money0(Math.max(0, r.debts[dd.id])))),
      numInput(dd.payments[monthKey], v => dd.payments[monthKey] = v)));
    b.append(dbox);
    b.append(section("Savings goals (informational)", "goal", "Labels part of your Emergency Fund for a goal. Not a Checking outflow."));
    b.append(el("div", { class: "msec totals" },
      el("div", { class: "lrow" }, el("span", { class: "lname" }, "Total going out of Checking"), el("span", { class: "lmid small" }, "expenses + debt payments + transfers"), el("span", { class: "n" }, money(r.outflows))),
      el("div", { class: "lrow" }, el("span", { class: "lname" }, "Net change this month"), el("span", { class: "lmid" }), el("span", { class: "n" }, money(r.net))),
      el("div", { class: "lrow strong" }, el("span", { class: "lname" }, "ENDING BALANCE"), el("span", { class: "lmid" }), el("span", { class: "n" }, money(r.end)))));
    const tools = el("div", { class: "mrow" });
    if (!isFirst) tools.append(el("button", { onclick: () => { const prev = m.months[m.months.indexOf(monthKey) - 1]; for (const l of m.lines) if (!l.auto) vals[l.id] = num((m.values[prev] || {})[l.id]); save(); } }, "Copy all amounts from " + mLabel(m.months[m.months.indexOf(monthKey) - 1])));
    if (isLast && m.months.length > 1) tools.append(el("button", { class: "danger", onclick: () => { if (confirm(`Delete ${mLabel(monthKey)} and its numbers?`)) { delete m.values[monthKey]; m.months.pop(); monthKey = m.months[m.months.length - 1]; save(); } } }, "Delete " + mLabel(monthKey)));
    b.append(tools);
  }

  /* ----- Debts ----- */
  function debts(b, m, rows) {
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Debts"), el("span", { class: "grow" }),
      el("button", { onclick: () => { m.debts.push({ id: uid(), name: "New debt", kind: "credit", fromChecking: true, start: 0, startMonth: monthKey, payments: {}, note: "" }); save(); } }, "＋ Add debt")));
    b.append(el("p", { class: "small" }, "Debts paid from Checking show up on each month's budget. \"Debts of Honor\" (not on your credit report) are tracked on their own here and don't affect the Checking math."));
    const last = rows[rows.length - 1];
    for (const group of [["credit", "On your credit report"], ["honor", "Debts of Honor (no credit-report impact)"]]) {
      const ds = m.debts.filter(d => (d.kind || "credit") === group[0]);
      if (!ds.length) continue;
      b.append(el("h3", {}, group[1]));
      for (const d of ds) {
        const paid = Object.entries(d.payments).filter(([k]) => m.months.includes(k)).reduce((a, [, v]) => a + num(v), 0);
        const left = Math.max(0, num(d.start) - paid);
        const made = Object.values(d.payments).filter(v => num(v) > 0);
        const avg = made.length ? made.reduce((a, v) => a + num(v), 0) / made.length : 0;
        const p = num(d.start) ? Math.min(1, paid / num(d.start)) : 0;
        const card = el("div", { class: "dcard" },
          el("div", { class: "drow" }, textInput(d.name, v => d.name = v || d.name, { class: "dname" }),
            el("span", { class: "grow" }),
            el("b", {}, left <= 0 && num(d.start) ? "🎉 Paid off" : money0(left) + " left"),
            el("button", { class: "danger ghost", onclick: () => { if (confirm(`Delete the debt "${d.name}" and its payment history?`)) { m.debts = m.debts.filter(x => x !== d); save(); } } }, "✕")),
          el("div", { class: "bar" }, el("i", { style: `width:${p * 100}%` })),
          el("div", { class: "drow small" },
            el("label", {}, "Starting balance ", numInput(d.start, v => d.start = v)),
            el("label", {}, "as of ", el("select", { onchange: e => { d.startMonth = e.target.value; save(); } }, m.months.map(k => el("option", { value: k, selected: k === d.startMonth }, mLabel(k))))),
            el("label", {}, "Type ", el("select", { onchange: e => { d.kind = e.target.value; d.fromChecking = d.kind !== "honor"; save(); } },
              el("option", { value: "credit", selected: d.kind !== "honor" }, "Credit report"), el("option", { value: "honor", selected: d.kind === "honor" }, "Debt of Honor"))),
            el("label", { class: "chk" }, el("input", { type: "checkbox", checked: !!d.fromChecking, onchange: e => { d.fromChecking = e.target.checked; save(); } }), "paid from Checking"),
            el("span", {}, `Paid so far ${money0(paid)}`), avg && left > 0 ? el("span", {}, `≈ ${Math.ceil(left / avg)} more month(s) at ${money0(avg)}/mo`) : null),
          d.note ? el("p", { class: "small" }, d.note) : null);
        const pay = el("div", { class: "payrow" }, m.months.filter(k => !d.startMonth || k >= d.startMonth).map(k =>
          el("label", { class: "pay" + (k === monthKey ? " cur" : "") }, el("span", {}, mLabel(k)), numInput(d.payments[k], v => d.payments[k] = v))));
        card.append(el("details", { open: d.kind === "honor" || null }, el("summary", {}, "Payments by month"), pay));
        b.append(card);
      }
    }
    if (!m.debts.length) b.append(el("p", { class: "empty" }, "No debts. 🎉"));
  }

  /* ----- Accounts & goals ----- */
  function accounts(b, m, rows) {
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Accounts & Goals")));
    b.append(el("p", { class: "small" }, "Checking comes from each month's ending balance. Type your real Savings and Emergency Fund balances when you check them. Until you do, the last number carries forward (shown in green italics). Goals live inside the Emergency Fund: \"true free buffer\" is what's left that isn't set aside."));
    const goals = m.lines.filter(l => l.group === "goal");
    if (goals.length) {
      const cur = rows.find(r => r.mk === monthKey) || rows[rows.length - 1];
      b.append(el("h3", {}, "Goals (as of " + mLabel(cur.mk) + ")"), ...goals.map(g => el("div", { class: "goalwrap" }, goalBar(g, cur.goals[g.id] || 0),
        el("label", { class: "small" }, "Target ", numInput(g.target, v => g.target = v)))));
    }
    b.append(el("button", { onclick: () => { m.lines.push({ id: uid(), group: "goal", name: "New goal", checking: false, target: 0 }); save(); } }, "＋ Add goal"));
    const t = el("table", { class: "grid" });
    t.append(el("tr", {}, el("th", {}, ""), rows.map(r => el("th", { class: r.mk === monthKey ? "cur" : "" }, mLabel(r.mk)))));
    const row = (label, f, cls = "") => t.append(el("tr", { class: cls }, el("td", {}, label), rows.map(r => f(r))));
    row("Checking (ending balance)", r => el("td", { class: "n" }, money(r.end)));
    const acctRow = (label, key, enteredKey) => row(label, r => {
      const td = el("td", { class: "n" });
      const v = m.accounts[key][r.mk];
      td.append(el("input", { type: "text", inputmode: "decimal", class: "num" + (r[enteredKey] ? "" : " placeholder"), value: r[enteredKey] ? String(v) : "", placeholder: r[key.replace("emergency", "emergency")] == null ? "" : money0(r[key]),
        title: r[enteredKey] ? "" : "Carried forward from an earlier month. Type the real balance to replace it.",
        onchange: e => { const s = e.target.value.trim(); if (s === "") delete m.accounts[key][r.mk]; else m.accounts[key][r.mk] = num(s); save(); } }));
      return td;
    });
    acctRow("Savings (actual)", "savings", "savingsEntered");
    acctRow("Emergency Fund (actual)", "emergency", "emergencyEntered");
    for (const g of goals) row("  " + g.name + " (set aside)", r => el("td", { class: "n" }, money0(r.goals[g.id])));
    row("Total set aside", r => el("td", { class: "n" }, money0(r.allocated)));
    row("TRUE FREE BUFFER", r => el("td", { class: "n" + (r.buffer != null && r.buffer < 0 ? " neg" : "") }, r.buffer == null ? "—" : money0(r.buffer)), "strong");
    b.append(el("h3", {}, "Month by month"), el("div", { class: "scrollx" }, t));
  }

  /* ----- Card ----- */
  function card(b, m, rows) {
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Credit cards"), el("span", { class: "grow" }),
      el("button", { onclick: () => { m.cards.push({ id: "c" + uid(), name: "New card", start: 0, limit: 0, startMonth: monthKey }); save(); } }, "＋ Add card")));
    b.append(el("p", { class: "small" }, "Charges come from budget lines marked \"charged to\" this card, and the payment from the line marked \"payment to\" it (set these with ✏️ Edit categories on the Month page). Keeping utilization under 30% helps your credit score; under 10% is even better."));
    if (!m.cards.length) b.append(el("p", { class: "empty" }, "No cards yet."));
    for (const c of m.cards) {
      const box = el("div", { class: "dcard" },
        el("div", { class: "drow" }, textInput(c.name, v => c.name = v || c.name, { class: "dname" }), el("span", { class: "grow" }),
          el("button", { class: "danger ghost", onclick: () => { if (confirm(`Delete the card "${c.name}"?`)) { m.cards = m.cards.filter(x => x !== c); for (const l of m.lines) { if (l.card === c.id) delete l.card; if (l.cardPayment === c.id) delete l.cardPayment; } save(); } } }, "✕")),
        el("div", { class: "drow small" },
          el("label", {}, "Starting balance ", numInput(c.start, v => c.start = v)),
          el("label", {}, "as of ", el("select", { onchange: e => { c.startMonth = e.target.value; save(); } }, m.months.map(k => el("option", { value: k, selected: k === c.startMonth }, mLabel(k))))),
          el("label", {}, "Credit limit ", numInput(c.limit, v => c.limit = v))));
      const t = el("table", { class: "grid" });
      const rs = rows.filter(r => r.cards[c.id]);
      t.append(el("tr", {}, el("th", {}, ""), rs.map(r => el("th", { class: r.mk === monthKey ? "cur" : "" }, mLabel(r.mk)))));
      const line = (label, f, cls = "") => t.append(el("tr", { class: cls }, el("td", {}, label), rs.map(r => f(r.cards[c.id]))));
      line("Starting balance", x => el("td", { class: "n" }, money(x.start)));
      line("New charges", x => el("td", { class: "n" }, money(x.charges)));
      line("Payment", x => el("td", { class: "n" }, money(x.payment)));
      line("Ending balance", x => el("td", { class: "n" }, money(x.end)), "strong");
      line("Utilization", x => el("td", { class: "n " + (x.util > 0.3 ? "neg" : x.util > 0.1 ? "warnc" : "pos") }, pct(x.util)));
      box.append(el("div", { class: "scrollx" }, t));
      b.append(box);
    }
  }

  /* ----- Subscriptions ----- */
  function subs(b, m, rows) {
    const total = subsTotal(m, monthKey);
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Subscriptions"), monthPicker(m), el("span", { class: "grow" }),
      el("button", { onclick: () => { m.subs.push({ id: uid(), name: "New subscription", amount: 0, freq: "monthly", counted: true, from: "", until: "", note: "" }); save(); } }, "＋ Add subscription")));
    b.append(el("div", { class: "tiles" },
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Counted in " + mLabel(monthKey) + "'s budget"), el("div", { class: "tv" }, money(total))),
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Per year (all active)"), el("div", { class: "tv" }, money0(m.subs.filter(s => !s.until || s.until >= monthKey).reduce((a, s) => a + monthlyEq(s) * 12, 0))))));
    b.append(el("p", { class: "small" }, "This total feeds the Subscriptions line in every month. To cancel one, pick the last month you'll pay for it under \"until\", so earlier months stay correct. Quarterly and yearly ones count as their monthly share when \"in budget\" is ticked."));
    const t = el("table", { class: "grid subs" });
    t.append(el("tr", {}, ["Name", "Amount", "How often", "Per month", "In budget", "From", "Until", "Note", ""].map(h => el("th", {}, h))));
    const monthSel = (v, set) => el("select", { onchange: e => { set(e.target.value); save(); } }, el("option", { value: "" }, "—"), m.months.map(k => el("option", { value: k, selected: k === v }, mLabel(k))));
    for (const s of m.subs) {
      const active = (!s.from || s.from <= monthKey) && (!s.until || monthKey <= s.until);
      t.append(el("tr", { class: active ? "" : "muted" },
        el("td", {}, textInput(s.name, v => s.name = v || s.name)),
        el("td", {}, numInput(s.amount, v => s.amount = v)),
        el("td", {}, el("select", { onchange: e => { s.freq = e.target.value; save(); } }, ["monthly", "quarterly", "yearly"].map(f => el("option", { value: f, selected: s.freq === f }, f)))),
        el("td", { class: "n" }, money(monthlyEq(s))),
        el("td", {}, el("input", { type: "checkbox", checked: !!s.counted, onchange: e => { s.counted = e.target.checked; save(); } })),
        el("td", {}, monthSel(s.from, v => s.from = v)),
        el("td", {}, monthSel(s.until, v => s.until = v)),
        el("td", {}, textInput(s.note, v => s.note = v, { placeholder: "note" })),
        el("td", {}, el("button", { class: "danger ghost", title: "Delete (use \"until\" instead to keep history)", onclick: () => { if (confirm(`Delete "${s.name}" completely? (To cancel it but keep past months right, set "Until" instead.)`)) { m.subs = m.subs.filter(x => x !== s); save(); } } }, "✕"))));
    }
    b.append(el("div", { class: "scrollx" }, t));
  }

  /* ----- Freedom Number ----- */
  function freedom(b, m, rows) {
    const f = m.freedom; const subsNow = subsTotal(m, nowKey() <= m.months[m.months.length - 1] && nowKey() >= m.months[0] ? nowKey() : m.months[0]);
    const amt = x => x.link === "subs" ? subsNow : num(x.amount);
    const known = f.known.reduce((a, x) => a + amt(x), 0), unknown = f.unknown.reduce((a, x) => a + amt(x), 0);
    const number = (known + unknown) * (1 + num(f.cushion)); const gap = number - num(f.income);
    b.append(el("div", { class: "mhead" }, el("h2", {}, f.title || "Freedom Number")));
    if (f.note) b.append(el("p", { class: "small" }, f.note));
    b.append(el("div", { class: "tiles" },
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Freedom Number (per month)"), el("div", { class: "tv" }, money(number))),
      el("div", { class: "tile" }, el("div", { class: "tl" }, "Current income (net)"), numInput(f.income, v => f.income = v, { class: "num big" })),
      el("div", { class: "tile " + (gap > 0 ? "bad" : "good") }, el("div", { class: "tl" }, gap > 0 ? "Gap to close (extra income needed)" : "Already covered, with room to spare"), el("div", { class: "tv" }, money(Math.abs(gap))))));
    const list = (title, key, hint) => {
      const box = el("div", { class: "msec" }, el("h3", {}, title), hint ? el("p", { class: "small" }, hint) : null);
      for (const x of f[key]) box.append(el("div", { class: "lrow edit" },
        textInput(x.name, v => x.name = v || x.name, { class: "lname" }),
        x.link === "subs" ? el("span", { class: "n linky", onclick: () => { tab = "subs"; render(); } }, money(subsNow) + " (from Subscriptions)") : numInput(x.amount, v => x.amount = v),
        textInput(x.note, v => x.note = v, { placeholder: "note", class: "lnote" }),
        el("button", { class: "danger ghost", onclick: () => { f[key] = f[key].filter(y => y !== x); save(); } }, "✕")));
      box.append(el("div", { class: "lrow" }, el("span", { class: "lname" }, "Subtotal"), el("span", { class: "lmid" }), el("span", { class: "n" }, money(key === "known" ? known : unknown))));
      box.append(el("button", { onclick: () => { f[key].push({ id: uid(), name: "New cost", amount: 0, note: "" }); save(); } }, "＋ Add cost"));
      return box;
    };
    b.append(list("Known monthly costs", "known"));
    b.append(list("Still unknown (fill in when confirmed)", "unknown", "Leave at 0 until you have a real number."));
    b.append(el("div", { class: "msec" }, el("div", { class: "lrow edit" }, el("span", { class: "lname" }, "Cushion / buffer %"),
      numInput(Math.round(num(f.cushion) * 1000) / 10, v => f.cushion = v / 100), el("span", { class: "small" }, "extra breathing room on top of costs (10% = 10)"))));
  }

  /* ----- Retirement ----- */
  function simulate(R, monthlyOverride) {
    const years = Math.max(0, num(R.retireAge) - num(R.age));
    const r = Math.pow(1 + num(R.ret) / 100, 1 / 12) - 1;
    let bal = num(R.balance), c = (monthlyOverride ?? num(R.monthly)) + num(R.match); const pts = [{ age: num(R.age), real: bal, nominal: bal }];
    for (let mth = 1; mth <= years * 12; mth++) {
      bal = bal * (1 + r) + c;
      if (mth % 12 === 0) { c *= 1 + num(R.raise) / 100; const y = mth / 12; pts.push({ age: num(R.age) + y, nominal: bal, real: bal / Math.pow(1 + num(R.infl) / 100, y) }); }
    }
    const real = bal / Math.pow(1 + num(R.infl) / 100, years);
    return { years, nominal: bal, real, pts };
  }
  function retire(b, m) {
    const R = m.retire;
    const s = simulate(R);
    const rate = num(R.rate) / 100 || 0.04;
    const incomeFromSavings = s.real * rate / 12;
    const totalIncome = incomeFromSavings + num(R.other);
    const need = Math.max(0, num(R.desired) - num(R.other)) * 12 / rate;   // nest egg needed, today's dollars
    let needed = null;
    if (s.real < need && s.years > 0) { let lo = 0, hi = 100000; for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (simulate(R, mid).real >= need) hi = mid; else lo = mid; } needed = hi; }
    const field = (label, key, hint, suffix = "") => el("label", { class: "rfield" }, el("span", {}, label), el("span", { class: "rin" }, numInput(R[key], v => R[key] = v), suffix ? el("i", {}, suffix) : null), hint ? el("small", {}, hint) : null);
    b.append(el("div", { class: "mhead" }, el("h2", {}, "Retirement calculator")));
    b.append(el("div", { class: "rgrid" },
      el("div", { class: "rinputs" },
        el("h3", {}, "You today"),
        field("Your age", "age"), field("Retire at age", "retireAge"),
        field("Saved for retirement so far", "balance", "401(k), IRA/Roth, TSP, etc.", "$"),
        field("You add each month", "monthly", "", "$"), field("Employer match each month", "match", "", "$"),
        field("Raise your contribution each year by", "raise", "", "%"),
        el("h3", {}, "Assumptions"),
        field("Average yearly investment return", "ret", "7% is a common long-run stock-heavy guess; lower is safer", "%"),
        field("Inflation", "infl", "", "%"),
        field("Safe yearly withdrawal", "rate", "the \"4% rule\" is a common starting point", "%"),
        el("h3", {}, "In retirement"),
        field("Monthly income you want (today's dollars)", "desired", "", "$"),
        field("Other monthly income (today's dollars)", "other", "Social Security, VA disability, pension…", "$")),
      el("div", { class: "rresults" },
        el("div", { class: "tiles" },
          el("div", { class: "tile" }, el("div", { class: "tl" }, `Saved by age ${num(R.retireAge)} (today's dollars)`), el("div", { class: "tv" }, money0(s.real)), el("div", { class: "small" }, `${money0(s.nominal)} in future dollars`)),
          el("div", { class: "tile" }, el("div", { class: "tl" }, "Monthly income it could give you"), el("div", { class: "tv" }, money0(incomeFromSavings)), el("div", { class: "small" }, `plus ${money0(num(R.other))} other = ${money0(totalIncome)}/mo`)),
          el("div", { class: "tile " + (totalIncome >= num(R.desired) ? "good" : "bad") }, el("div", { class: "tl" }, totalIncome >= num(R.desired) ? "On track ✓" : "Short of your goal by"),
            el("div", { class: "tv" }, totalIncome >= num(R.desired) ? money0(totalIncome - num(R.desired)) + " extra/mo" : money0(num(R.desired) - totalIncome) + "/mo"),
            needed != null ? el("div", { class: "small" }, `Save about ${money0(needed)}/mo (instead of ${money0(num(R.monthly))}) to reach it`) : null)),
        el("h3", {}, "Growth by age (today's dollars)"),
        lineChart(s.pts.map(p => String(p.age)), [{ name: "Retirement savings", color: "var(--accent)", data: s.pts.map(p => p.real) }, { name: "Goal", color: "var(--muted)", data: s.pts.map(() => need), dashed: true }]),
        el("p", { class: "small" }, `Goal line = ${money0(need)}: what you'd need saved for ${money0(Math.max(0, num(R.desired) - num(R.other)))}/mo at a ${num(R.rate)}% withdrawal rate. These are estimates based on the assumptions you enter. Real returns go up and down; this isn't financial advice.`))));
  }

  /* ---------- tiny SVG line chart ---------- */
  function lineChart(labels, series) {
    const W = 760, H = 240, P = { l: 64, r: 14, t: 14, b: 34 };
    const all = series.flatMap(s => s.data).filter(v => v != null && isFinite(v));
    let lo = Math.min(0, ...all), hi = Math.max(0, ...all); if (hi === lo) hi = lo + 1;
    const pad = (hi - lo) * 0.08; hi += pad; if (lo < 0) lo -= pad;
    const x = i => P.l + (labels.length <= 1 ? (W - P.l - P.r) / 2 : i * (W - P.l - P.r) / (labels.length - 1));
    const y = v => P.t + (hi - v) * (H - P.t - P.b) / (hi - lo);
    const ns = "http://www.w3.org/2000/svg";
    const S = (tag, a) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
    const svg = S("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img" });
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4, yy = y(v);
      svg.append(S("line", { x1: P.l, x2: W - P.r, y1: yy, y2: yy, class: "gridl" }));
      const t = S("text", { x: P.l - 8, y: yy + 4, "text-anchor": "end", class: "axis" }); t.textContent = money0(v); svg.append(t);
    }
    if (lo < 0) svg.append(S("line", { x1: P.l, x2: W - P.r, y1: y(0), y2: y(0), class: "zero" }));
    const step = Math.ceil(labels.length / 12);
    labels.forEach((l, i) => { if (i % step) return; const t = S("text", { x: x(i), y: H - 12, "text-anchor": "middle", class: "axis" }); t.textContent = l; svg.append(t); });
    for (const s of series) {
      const pts = s.data.map((v, i) => v == null ? null : `${x(i)},${y(v)}`).filter(Boolean);
      svg.append(S("polyline", { points: pts.join(" "), fill: "none", stroke: s.color, "stroke-width": 2.5, "stroke-dasharray": s.dashed ? "6 5" : "none", "stroke-linejoin": "round" }));
      if (!s.dashed) s.data.forEach((v, i) => { if (v == null) return; const c = S("circle", { cx: x(i), cy: y(v), r: labels.length > 24 ? 0 : 3.5, fill: s.color }); const tt = S("title", {}); tt.textContent = `${labels[i]}: ${money(v)}`; c.append(tt); svg.append(c); });
    }
    const legend = el("div", { class: "legend" }, series.map(s => el("span", {}, el("i", { style: `background:${s.color}` + (s.dashed ? ";opacity:.6" : "") }), s.name)));
    return el("div", { class: "chartwrap" }, svg, legend);
  }

  return {
    init(h) { host = h; },
    show() { render(); },
    clear() { const r = $("money"); if (r) r.innerHTML = ""; tab = "overview"; monthKey = null; editLines = false; },
    _compute: compute, _import: importWorkbook, _rebase: rebase, _exportSpec: exportSpec,
  };
})();
