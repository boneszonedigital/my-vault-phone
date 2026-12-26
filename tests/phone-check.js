// Big-text phone check: run before every publish.
//   cd my-vault-phone && python3 -m http.server 8765 &   then   node tests/phone-check.js
// Opens every screen, menu and popup on small, big-text phone screens and fails if any
// visible button or box is cut off, off the screen, or makes the page scroll sideways.
const { chromium, devices } = require('playwright');
const SIZES = [
  { name: 'big text (≈130%)', viewport: { width: 316, height: 560 } },
  { name: 'short screen', viewport: { width: 412, height: 480 } },
];
(async () => {
  const problems = [];
  const b = await chromium.launch();
  for (const size of SIZES) {
    const ctx = await b.newContext({ ...devices['Pixel 7'], viewport: size.viewport });
    const w = await ctx.newPage(); w.on('dialog', d => d.accept()); w.on('pageerror', e => problems.push(`${size.name}: page error ${e.message}`));
    const check = async (where) => {
      const bad = await w.evaluate(() => {
        const out = [], vw = innerWidth, vh = innerHeight;
        if (document.documentElement.scrollWidth > vw + 2) out.push(`page scrolls sideways (${document.documentElement.scrollWidth}px wide)`);
        const scope = document.querySelector('dialog[open]') || document;
        for (const e of scope.querySelectorAll('button, input, select, textarea, .dquote, h2, h3')) {
          const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
          if (!r.width || !r.height || cs.visibility === 'hidden' || e.closest('.hidden')) continue;
          if (e.closest('#tools') && !e.closest('#tools.open')) continue;
          // is it inside a scrollable box? then it only has to be reachable, not on screen now
          let p = e.parentElement, scroller = null;
          while (p && p !== document.body) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (p.scrollHeight > p.clientHeight || p.scrollWidth > p.clientWidth)) { scroller = p; break; } p = p.parentElement; }
          const label = (e.id ? '#' + e.id : e.tagName.toLowerCase()) + ' "' + (e.textContent || e.placeholder || e.value || '').trim().slice(0, 30) + '"';
          if (r.right > vw + 1 || r.left < -1) out.push(`${label} runs off the side`);
          if (!scroller && (r.bottom < 0 || r.top > vh) && cs.position === 'fixed') out.push(`${label} is off the screen`);
          if (scroller) { const sr = scroller.getBoundingClientRect(); if (sr.top < -1 || sr.bottom > vh + 1) out.push(`scroll box around ${label} runs off the screen`); }
          if (e.scrollWidth > e.clientWidth + 2 && e.tagName === 'BUTTON' && cs.whiteSpace === 'nowrap' && cs.overflow !== 'visible') out.push(`${label} text is cut off`);
        }
        return [...new Set(out)];
      });
      for (const x of bad) problems.push(`${size.name} · ${where}: ${x}`);
    };
    await w.goto('http://localhost:8765/');
    await check('setup screen');
    await w.click('#local-btn'); await w.fill('#new-pw1', 'correct horse'); await w.fill('#new-pw2', 'correct horse'); await w.click('#create-btn'); await w.waitForSelector('#planner h2');
    // some content so every part shows
    await w.click('nav button[data-sec=habits]'); await w.click('text=＋ New habit'); await check('new habit form');
    await w.fill('.hform input[type=text]', 'Walk twenty minutes every morning'); await w.click('text=Add habit');
    // To-dos: add one with a category and a date, then check every view
    await w.click('nav button[data-sec=tasks]'); await w.waitForTimeout(150); await check('To-dos page (empty)');
    await w.fill('#task-new', 'Call the dentist about the cleaning appointment'); await w.click('.taskadd button.primary'); await w.waitForTimeout(150);
    await w.click('text=＋ Add / edit categories'); await check('To-dos categories editor'); await w.click('text=＋ Add / edit categories');
    await w.click('.taskrow .rbtn'); await check('Remind me box'); await w.click('.remindbox button:has-text("Cancel")');
    await check('To-dos page (with items)');
    for (const sec of ['today', 'tasks', 'habits', 'goals', 'journal', 'notes']) { await w.click(`nav button[data-sec=${sec}]`); await w.waitForTimeout(150); await check(sec + ' page'); }
    await w.click('#more-btn'); await w.waitForTimeout(150); await check('⋯ More menu');
    const odTop = await w.evaluate(() => { const r = document.getElementById('od-btn').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
    if (!odTop) problems.push(`${size.name} · ⋯ More menu: Connect OneDrive is not on screen when the menu opens`);
    for (const sec of ['compass', 'quotes', 'learned', 'recordings', 'books']) {
      if (!(await w.isVisible('#tools.open'))) await w.click('#more-btn');
      await w.click(`button.sec2[data-sec=${sec}]`); await w.waitForTimeout(150); await check(sec + ' page');
      if (sec !== 'compass') { await w.click('#new-btn'); await w.waitForTimeout(150); await check(sec + ' entry editor'); await w.click('#back-btn'); }
    }
    await w.click('#bulk-btn').catch(() => {});
    await w.click('nav button[data-sec=notes]'); await w.click('#new-btn'); await w.fill('#f-title', 'A note'); await check('note editor');
    await w.click('#fb-btn'); await check('Get feedback popup'); await w.keyboard.press('Escape');
    await w.click('#back-btn');
    await w.click('#more-btn'); await w.click('button.sec2[data-sec=quotes]'); await w.click('#bulk-btn'); await check('Add many quotes popup'); await w.keyboard.press('Escape');
    await w.click('#more-btn'); await w.click('button.sec2[data-sec=books]'); await w.click('#new-btn'); await w.click('text=📋 Paste cards'); await check('Paste cards popup'); await w.keyboard.press('Escape');
    await ctx.close();
  }
  await b.close();
  if (problems.length) { console.log('❌ PROBLEMS:\n' + problems.map(p => ' - ' + p).join('\n')); process.exit(1); }
  console.log('✅ Every screen, menu and popup fits on big-text phone screens.');
})().catch(e => { console.error('❌ CHECK BROKE:', e.message); process.exit(1); });
