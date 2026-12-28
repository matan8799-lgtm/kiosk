/* End-to-end checks for the kiosk budget app, with a fake Apps Script backend.
   Run: python3 -m http.server 8765 (in the repo), then NODE_PATH=$(npm root -g) node tests/e2e.js */
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8765/';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

function fakeServer() {
  const st = { entries: [], sales: [], calls: [], down: false, dropReply: 0 };
  st.data = () => ({ entries: st.entries, sales: st.sales, cfg: { budget: 130000, overrides: {}, caps: {}, supCat: {} }, hasKey: false, sheetUrl: '', packs: {}, zLast: '' });
  st.handle = (a, arg) => {
    st.calls.push(a);
    if (a === 'hello') return { needPin: true, ok: true };
    if (a === 'saveEntry') { const i = st.entries.findIndex(e => e.id === arg.id), e = { ...arg, month: arg.date.slice(0, 7), createdAt: Date.now() }; if (i >= 0) st.entries[i] = e; else st.entries.push(e); }
    if (a === 'deleteEntry') st.entries = st.entries.filter(e => e.id !== arg);
    if (a === 'markPaid') { const e = st.entries.find(e => e.id === arg); if (e) e.paid = true; }
    if (a === 'saveSale') st.sales.push({ ...arg, month: arg.date.slice(0, 7) });
    if (a === 'photo') return { imageId: 'img-' + st.calls.length, ai: null, err: '' };
    if (a === 'pack') return { empty: true, packs: {} };
    return st.data();
  };
  return st;
}

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const st = fakeServer();
  await p.route(/script\.google\.com/, async r => {
    if (st.down) return r.abort('internetdisconnected');
    const { action, arg } = JSON.parse(r.request().postData());
    const res = st.handle(action, arg);
    if (st.dropReply > 0 && action === 'saveEntry') { st.dropReply--; return r.abort('connectionreset'); } // saved, but the reply is lost
    r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: true, r: res }) });
  });
  const rows = () => p.$$eval('#list [data-id]', els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
  const add = async (amount, sup) => {
    await p.click('#b-manual'); await p.fill('#f-amount', String(amount)); await p.fill('#f-supplier', sup);
    if (!(await p.isChecked('#f-paid'))) await p.check('#f-paid');
    await p.click('#f-save'); await p.waitForSelector('#sheet', { state: 'hidden' });
  };
  const idle = () => p.waitForFunction(() => !__kb().OUT.length && !__kb().flushing, null, { timeout: 20000 });

  console.log('1. first open');
  await p.goto(BASE); await p.evaluate(() => { localStorage.setItem('kb_pin', '1'); localStorage.setItem('kb_who', 'אמא'); });
  await p.reload(); await p.waitForSelector('#app:not([hidden])'); await p.waitForFunction(() => __kb().S.loaded && document.querySelector('#loading').hidden);
  ok(true, 'app opens');

  console.log('2. online save shows at once and reaches the server');
  let t = Date.now(); await add(250, 'ספק א');
  ok(Date.now() - t < 1500, 'form closed fast (' + (Date.now() - t) + 'ms)');
  ok((await rows()).some(r => r.includes('ספק א')), 'row is on screen');
  await idle(); ok(st.entries.length === 1 && st.entries[0].supplier === 'ספק א', 'server has it');

  console.log('3. no signal: save, reload, come back');
  st.down = true; await p.evaluate(() => dispatchEvent(new Event('offline')));
  await add(400, 'ספק ב');
  ok((await rows()).some(r => r.includes('ספק ב') && r.includes('עוד לא נשלח')), 'row shows "not sent yet"');
  ok(await p.isVisible('#sync'), 'pending chip is visible');
  await p.reload(); await p.waitForSelector('#app:not([hidden])'); await p.waitForTimeout(800);
  ok((await rows()).some(r => r.includes('ספק ב')), 'still there after closing the app');
  st.down = false; await p.evaluate(() => dispatchEvent(new Event('online'))); await idle(); await p.waitForTimeout(300);
  ok(st.entries.filter(e => e.supplier === 'ספק ב').length === 1, 'sent once when the signal came back');
  ok(!(await rows()).some(r => r.includes('עוד לא נשלח')), 'no pending tags left');
  ok(!(await p.isVisible('#sync')), 'pending chip gone');

  console.log('4. reply lost after the server saved: no duplicate');
  st.dropReply = 1; await add(99, 'ספק ג'); await p.evaluate(() => __kb().flush()); await p.waitForTimeout(500);
  await p.evaluate(() => { __kb().stop(); return __kb().flush(); }); await idle();
  ok(st.entries.filter(e => e.supplier === 'ספק ג').length === 1, 'exactly one row on the server');

  console.log('5. delete');
  await p.click('#list [data-id]:has-text("ספק ג")'); await p.click('#f-del'); await p.click('#f-del'); await idle();
  ok(!st.entries.some(e => e.supplier === 'ספק ג') && !(await rows()).some(r => r.includes('ספק ג')), 'deleted on screen and server');

  console.log('7. photo with no signal is kept and sent later');
  st.down = true; await p.evaluate(() => dispatchEvent(new Event('offline')));
  await p.keyboard.press('Escape');
  await p.setInputFiles('#gal', __dirname + '/fixture-invoice.jpg');
  await p.click('#sc-go', { timeout: 30000 }); await p.click('#sc-ok', { timeout: 30000 });
  await p.waitForSelector('#sheet:not([hidden])', { timeout: 30000 });
  await p.fill('#f-amount', '777'); await p.fill('#f-supplier', 'ספק תמונה');
  if (!(await p.isChecked('#f-paid'))) await p.check('#f-paid');
  await p.waitForTimeout(1500); await p.click('#f-save'); await p.waitForSelector('#sheet', { state: 'hidden' });
  ok((await rows()).some(r => r.includes('ספק תמונה')), 'row is on screen');
  st.down = false; await p.evaluate(() => dispatchEvent(new Event('online'))); await idle();
  const ph = st.entries.find(e => e.supplier === 'ספק תמונה');
  ok(ph && /^img-/.test(ph.imageId || ''), 'photo uploaded and linked (' + (ph && ph.imageId) + ')');
  ok(st.entries.filter(e => e.supplier === 'ספק תמונה').length === 1, 'one row');

  console.log('6. accessibility (axe, WCAG 2.2 AA)');
  await p.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const ax = await p.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map(v => v.id + ' x' + v.nodes.length + ' ' + v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')));
  ok(ax.length === 0, 'home screen: ' + (ax.length ? ax.join('; ') : 'no violations'));
  await p.click('#b-manual'); await p.waitForTimeout(400);
  const ax2 = await p.evaluate(async () => (await axe.run(document.querySelector('#sheet'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map(v => v.id + ' x' + v.nodes.length + ' ' + v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')));
  ok(ax2.length === 0, 'invoice form: ' + (ax2.length ? ax2.join('; ') : 'no violations'));

  ok(errs.length === 0, 'no page errors ' + errs.slice(0, 3).join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`); await b.close(); process.exit(fail ? 1 : 0);
})();
