#!/usr/bin/env node
/* =========================================================
   Fynd — Find Fit step 2: the way to the store, Quick-Test Sample Items
   and the stores Fynd can read, in a browser

     node scripts/test-find-fit-step2-browser.js

   index.html in Chromium against Fynd's REAL sizing handler
   (/api/size-recommendation) on this machine. The garment owned is kept
   for the visit in session storage before the page opens (step 1), so
   step 2 opens with it, as after Use this garment.

   What is asserted:
     * the launcher card sits directly under "Comparing against: …", with
       one primary action, Browse UNIQLO →, to UNIQLO's official US store
       (assets/brand-stores.js's own address for it) in a new tab — and
       the garment kept is still there, unchanged
     * the extension status claims nothing: no "active", "installed" or
       "enable" — this site and the extension share no channel the page
       could ask (the manifest has no externally_connectable, and no
       script of the page talks to an extension)
     * Quick-Test Sample Items: today (approvals.json holds no approval) one
       line and no card, nothing compared; with an approved record (an
       in-memory approval: scripts/fixtures/as-checked.js — approvals.json
       is never written) a card of that record's own name, brand and
       sizes, and Compare Instantly sends exactly one comparison, the size
       shown the engine's own; a list that calls an unapproved record ready
       still compares nothing and recommends no size
     * the directory lists only the retailers the extension can read a
       garment chart at (extension/retailers.js), UNIQLO first
     * the manual URL fallbacks are gone: no search, no Find & grab link,
       no Use … without a link, no product-link field, no Paste copied
       link, no Shop beyond Fynd; a link pasted on the page does nothing
     * an item sent by the extension still arrives, and folds the box
       away behind Change item; Change back to step 1 keeps the garment
     * desktop and 375px: one primary button, no sideways scroll

   FIXTURES and stand-ins: the approved record is an in-memory copy of the
   live UNIQLO record; the extension's chart is an invented product; the
   UNIQLO store a click opens is answered here with a placeholder page.
   Nothing leaves this machine: the browser reaches only this server.
   ========================================================= */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.join(__dirname, '..');
const PORT = 8981;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium';

const store = require('../api/_store');
const cache = require('../api/_cache');
const chart = require('../api/_sizing/chart');
/* the chart reader may never reach a page: a record answers without one */
chart.setTransport(async () => { throw Object.assign(new Error('offline'), { name: 'AbortError' }); });
const RECORDS = require('../api/_sizing/records');
const { asChecked, UQ_PAIR } = require('./fixtures/as-checked');
const BrandStores = require('../assets/brand-stores.js');
const Payload = require('../assets/fynd-payload.js');
const sizingHandler = require('../api/size-recommendation');

/* ---------- the server: the page's files, and the real sizing handler ---------- */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const hits = [];
const quietly = async (fn) => {
  const saved = [console.warn, console.error];
  console.warn = () => {};
  console.error = () => {};
  try { return await fn(); } finally { [console.warn, console.error] = saved; }
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  if (url.pathname === '/api/size-recommendation') {
    hits.push({ method: req.method, search: url.search });
    req.query = Object.fromEntries(url.searchParams);
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      try { req.body = raw ? JSON.parse(raw) : {}; } catch (err) { req.body = {}; }
    }
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
    try { await quietly(() => sizingHandler(req, res)); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    return undefined;
  }
  if (url.pathname.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 503;
    return res.end('{"error":"not here"}');
  }
  const file = path.join(REPO, url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''));
  if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  return res.end(fs.readFileSync(file));
});
/* the engine asked: a comparison (?compare=1) — telemetry and lookups are not */
const comparisons = () => hits.filter((h) => /[?&]compare=1(&|$)/.test(h.search));

let passed = 0;
const failures = [];
const ONLY = process.env.FYND_TEST_ONLY ? new RegExp(process.env.FYND_TEST_ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  store.reset();
  cache.reset();
  hits.length = 0;
  let timer;
  try {
    await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out after 120s')), 120000); })]);
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${err && err.message ? String(err.message).slice(0, 1500) : err}\n        ${err && err.stack ? err.stack.split('\n').find((l) => /test-find-fit-step2/.test(l)) : ''}`);
  } finally {
    clearTimeout(timer);
  }
}
function matched(page, selector) {
  return page.$$eval(selector, (ns) => ns.map((n) => n.tagName.toLowerCase() + (n.id ? `#${n.id}` : '')));
}

/* the garment owned, kept for the visit before the page opens (step 1): a stand-in for having pressed
   Use this garment — its own measurements, so it can be the reference */
const OWN = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: null, size: 'M', measurements: { unit: 'cm', chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 } } } };
const UNIQLO_HOME = BrandStores.byId('uniqlo').home;
const SAMPLE_ID = 'uniqlo-e475378-sweat-pullover-hoodie-us';
const EXT_URL = 'https://shop.example.test/products/harbour-fleece-hoodie';
const extFragment = () => Payload.encode(Payload.build({
  url: `${EXT_URL}?utm_source=x`, canonical: EXT_URL, title: 'Harbour Fleece Hoodie | Illustrative Shop', retailer: 'Illustrative Shop',
  product: { name: 'Harbour Fleece Hoodie', brand: 'Illustrative Brand', code: 'IB-HFH-24', sizes: ['S', 'M', 'L'] },
  tables: [{ rows: [['Size', 'Chest width (flat)', 'Length (from high point of shoulder)', 'Sleeve length (from shoulder seam)'], ['S', '54', '68', '60'], ['M', '57', '70', '61'], ['L', '60', '72', '62']], caption: 'Garment measurements (cm)', before: '', visible: true }]
}, 0));

(async () => {
  let chromium;
  try { chromium = require(process.env.PLAYWRIGHT_PATH || 'playwright').chromium; } catch (err) {
    console.log('Playwright is not available here — skipping the browser tests.');
    return;
  }
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: fs.existsSync(CHROME) ? CHROME : undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  } catch (err) {
    console.log(`Chromium could not launch here — skipping the browser tests. (${err.message})`);
    server.close();
    return;
  }

  /* a page as a shopper reaches step 2: their garment kept, step 2 open */
  async function openPage(opts) {
    const o = opts || {};
    const context = await browser.newContext({ viewport: o.viewport || { width: 1440, height: 900 } });
    context.setDefaultTimeout(8000);
    const outside = [];
    await context.route((u) => !String(u).startsWith(ORIGIN), (route) => { outside.push(route.request().url()); return route.abort(); });
    /* UNIQLO's store, as a click on Browse UNIQLO opens it: a placeholder page answered here */
    await context.route((u) => String(u).startsWith('https://www.uniqlo.com/'), (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>FIXTURE UNIQLO</title><p>FIXTURE — stands in for UNIQLO’s store.</p>' }));
    if (o.before) await o.before(context);
    if (!o.step1) await context.addInitScript((v) => {
      try {
        if (sessionStorage.getItem('fynd:test:seeded')) return;
        sessionStorage.setItem('fynd:test:seeded', '1');
        sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v));
      } catch (err) { /* no storage */ }
    }, OWN);
    const page = await context.newPage();
    page.errors = [];
    page.outside = outside;
    page.on('pageerror', (err) => page.errors.push(err && err.message));
    await page.goto(`${ORIGIN}/${o.at || 'index.html'}`, { waitUntil: 'domcontentloaded' });
    if (o.step1) return page;
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    const state = await (await page.waitForFunction(() => {
      if (!document.getElementById('ff-step-target').hidden) return 'open';
      const next = document.getElementById('ff-next');
      return next && !next.disabled && next.offsetParent !== null ? 'next' : false;
    })).jsonValue();
    if (state === 'next' && await page.isHidden('#ff-step-target')) await page.click('#ff-next').catch(() => {});
    await page.waitForSelector('#ff-step-target:not([hidden])');
    await page.waitForSelector('#ff-against:not([hidden])');
    return page;
  }
  const visibleText = (page, sel) => page.$eval(sel, (n) => n.innerText.replace(/\s+/g, ' ').trim());
  const shelfRead = (page) => page.evaluate(() => window.FindFitQuickPicks.reload());

  try {
    console.log('\nthe launcher: directly under the garment it compares against, one primary action');

    await test('Step 2 shows “Comparing against: …”, and directly under it the launcher: its headline, its line and Browse UNIQLO →, nothing between', async () => {
      const page = await openPage();
      const against = await visibleText(page, '#ff-against-text');
      assert.match(against, /^Comparing against: .+ · Size M/);
      assert.strictEqual(await page.textContent('#ffl-title'), 'Open any UNIQLO product page and click “Check Fit with Fynd”');
      assert.strictEqual(await page.textContent('#ffl-text'), 'No copying links. No switching back and forth. Fynd reads the product and size chart directly from the store page.');
      assert.strictEqual(await visibleText(page, '#ffl-go'), 'Browse UNIQLO →');
      /* in the step: the title, the garment line, then the launcher — the first thing on screen after it */
      const order = await page.evaluate(() => {
        const shown = (n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
        const step = document.getElementById('ff-step-target');
        const top = [...step.children].filter(shown).map((n) => n.id || n.className);
        const box = document.getElementById('ffi-link-box');
        return { top, first: [...box.children].filter(shown).map((n) => n.id)[0], gap: document.getElementById('ffl').getBoundingClientRect().top - document.getElementById('ff-against').getBoundingClientRect().bottom };
      });
      assert.deepStrictEqual(order.top.slice(0, 3), ['ff-step-target-title', 'ff-against', 'ffi-link-box'], JSON.stringify(order.top));
      assert.strictEqual(order.first, 'ffl');
      assert.ok(order.gap >= 0 && order.gap < 40, `the launcher right under the garment line: ${order.gap}px`);
      /* the one primary action in the step */
      assert.deepStrictEqual(await page.$$eval('#ff-step-target .btn-primary', (bs) => bs.filter((b) => b.getClientRects().length).map((b) => b.id)), ['ffl-go']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Browse UNIQLO opens UNIQLO’s official US store (brand-stores.js’s own address) in a new tab — this tab stays on step 2 with the same garment, nothing compared', async () => {
      assert.strictEqual(UNIQLO_HOME, 'https://www.uniqlo.com/us/en/');
      const page = await openPage();
      assert.deepStrictEqual([await page.getAttribute('#ffl-go', 'href'), await page.getAttribute('#ffl-go', 'target'), await page.getAttribute('#ffl-go', 'rel')], [UNIQLO_HOME, '_blank', 'noopener noreferrer']);
      const before = { against: await visibleText(page, '#ff-against-text'), kept: await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')) };
      const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('#ffl-go')]);
      await tab.waitForLoadState('domcontentloaded');
      assert.strictEqual(tab.url(), UNIQLO_HOME, 'the store, in its own tab');
      assert.strictEqual(page.url(), `${ORIGIN}/index.html`, 'this tab never navigates');
      assert.deepStrictEqual({ against: await visibleText(page, '#ff-against-text'), kept: await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')) }, before, 'the garment kept, unchanged');
      assert.strictEqual(await page.isVisible('#ff-step-target'), true);
      assert.strictEqual(comparisons().length, 0);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the extension’s status claims nothing it can’t check: “Use the Fynd Chrome extension”, how to use it — never active, installed, enabled or allowed, and no Enable button; the page has no way to ask (no externally_connectable, no extension call in its scripts)', async () => {
      const page = await openPage();
      assert.strictEqual(await page.textContent('#ffl-ext-title'), 'Use the Fynd Chrome extension');
      assert.strictEqual(await page.textContent('#ffl-ext-text'), 'The extension does the reading, in your own browser. This page can’t see whether it’s installed or allowed on UNIQLO.');
      assert.deepStrictEqual(await page.$$eval('#ffl-steps li', (ls) => ls.map((l) => l.textContent)), [
        'On a UNIQLO product page, click Fynd’s button in Chrome’s toolbar. Fynd’s panel opens beside the page and reads it.',
        'To get the “Check Fit with Fynd” button on UNIQLO’s pages, press “Add the button on UNIQLO” in that panel. Chrome asks you to allow it.',
        'To compare with the garment you chose here, press “Send to Find Fit” in the panel: the product comes back to this tab.'
      ]);
      const step = await visibleText(page, '#ff-step-target');
      assert.ok(!/extension (is )?(active|installed|enabled|connected|on)\b|extension active|enable (the )?fynd|fynd is (active|installed|enabled)|access (is )?granted/i.test(step), step);
      assert.deepStrictEqual(await matched(page, '#ffl-ext button, #ffl-ext a, #ffl-ext input'), [], 'nothing to press in the status');
      /* nothing in the page could know: the manifest offers web pages no channel, and no script the page loads calls one */
      const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'extension', 'manifest.json'), 'utf8'));
      assert.strictEqual(manifest.externally_connectable, undefined);
      const scripts = await page.$$eval('script[src]', (ss) => ss.map((s) => s.getAttribute('src')));
      scripts.filter((s) => s.startsWith('assets/')).forEach((s) => {
        const src = fs.readFileSync(path.join(REPO, s), 'utf8');
        assert.ok(!/chrome\.runtime|browser\.runtime|externally_connectable/.test(src), `${s} asks no extension`);
      });
      assert.ok(!page.outside.some((u) => /^chrome-extension:/.test(u)));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nQuick-Test Sample Items: only records the server calls ready, compared at once');

    await test('today (approvals.json holds no approval): the heading and one line, no card, no Compare Instantly — and nothing compared', async () => {
      assert.deepStrictEqual(require('../api/_sizing/approvals.json').approvals, []);
      assert.strictEqual(RECORDS.all().some((r) => RECORDS.summary(r).comparable), false, 'no record is comparable today');
      const page = await openPage();
      await shelfRead(page);
      assert.strictEqual(await page.textContent('#ffk-title'), 'Quick-Test Sample Items');
      assert.deepStrictEqual([await page.isVisible('#ffk-none'), await page.textContent('#ffk-none')], [true, 'No sample item is ready to compare yet: Fynd’s sizing records are still waiting for review.']);
      assert.deepStrictEqual([await page.isHidden('#ffk-list'), (await matched(page, '.ffk-item, .ffk-go')).length], [true, 0]);
      assert.ok(!/Compare Instantly/.test(await visibleText(page, '#ff-step-target')));
      assert.strictEqual(comparisons().length, 0);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the records list unreadable: one line says so, no card', async () => {
      const page = await openPage({ before: (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })) });
      await shelfRead(page);
      assert.deepStrictEqual([await page.isVisible('#ffk-none'), await page.textContent('#ffk-none'), (await matched(page, '.ffk-item')).length], [true, 'Sample items can’t be loaded right now.', 0]);
      await page.context().close();
    });

    await test('a card only for a record the server calls ready, comparable and garment-verified, all three at once', async () => {
      const page = await openPage();
      const base = { id: 'some-record-us', url: 'https://www.example.com/p/1', brand: 'Brand', name: 'Hoodie', category: 'hoodies' };
      const kinds = await page.evaluate((b) => [
        { browse: 'ready', comparable: true, garment: 'verified' },
        { browse: 'garment-stored', comparable: false, garment: 'unverified' },
        { browse: 'body-guide', comparable: false, garment: 'none' },
        { browse: 'ready', comparable: false, garment: 'verified' },
        { browse: 'ready', comparable: true, garment: 'unverified' },
        { browse: null, comparable: false, garment: 'unverified' },
        { browse: 'ready', comparable: true, garment: 'verified', category: 'tshirts' }
      ].map((x) => window.FindFitQuickPicks.kindOf(Object.assign({}, b, x))), base);
      assert.deepStrictEqual(kinds, ['ready', null, null, null, null, null, null]);
      await page.context().close();
    });

    await test('an approved record (in-memory fixture, approvals.json untouched): its card is the record’s own name, brand and published sizes; Compare Instantly sends exactly one comparison, by the record path, and the size shown is the engine’s own', () => asChecked([SAMPLE_ID], async () => {
      const record = RECORDS.byId(SAMPLE_ID);
      const page = await openPage();
      /* the record as the server lists it: its own page title where it holds one, the brand said once beside it */
      const listed = (await page.evaluate(() => fetch('/api/size-recommendation?records=1').then((r) => r.json()))).records.find((x) => x.id === SAMPLE_ID);
      const said = listed.title || listed.name;
      const expectName = said.toLowerCase().startsWith(`${listed.brand.toLowerCase()} `) ? said.slice(listed.brand.length + 1) : said;
      assert.ok(expectName === record.product.name || record.product.pageTitle.startsWith(`${expectName} |`), `the record's own name or page title: ${expectName}`);
      await page.waitForSelector('#ffk-list:not([hidden]) .ffk-item');
      const cards = await page.$$eval('#ffk-list .ffk-item', (ls) => ls.map((l) => ({ id: l.dataset.recordId, name: l.querySelector('.ffk-name').textContent, brand: l.querySelector('.ffk-brand').textContent, sizes: (l.querySelector('.ffk-sizes') || {}).textContent || null, actions: [...l.querySelectorAll('button')].map((b) => b.textContent) })));
      assert.deepStrictEqual(cards, [{ id: SAMPLE_ID, name: expectName, brand: record.brand, sizes: `Sizes ${record.sizes[0]}–${record.sizes[record.sizes.length - 1]}`, actions: ['Compare Instantly'] }]);
      assert.strictEqual(await page.isHidden('#ffk-none'), true);
      const against = await visibleText(page, '#ff-against-text');
      const answered = page.waitForResponse((res) => /size-recommendation\?product=.*compare=1/.test(res.url()));
      await page.click(`#ffk-list .ffk-go[data-record-id="${SAMPLE_ID}"]`);
      const decision = (await (await answered).json()).decision;
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      await page.waitForTimeout(400);
      /* one press, one comparison — nothing else to press */
      assert.strictEqual(comparisons().length, 1, JSON.stringify(hits));
      assert.match(comparisons()[0].search, new RegExp(`[?&]product=${SAMPLE_ID}&compare=1$`));
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitItem.source()), { mode: 'record', productId: SAMPLE_ID });
      /* the size on screen is the engine's: recommended only when it said OK, a closest size only for NO_MATCH, none otherwise */
      const shown = await page.evaluate(() => {
        const rec = document.querySelector('#fit-compare .fit-compare-recommended strong');
        const closest = document.querySelector('#fit-compare .fit-compare-closest strong');
        return { recommended: rec ? rec.textContent : null, closest: closest ? closest.textContent : null };
      });
      assert.deepStrictEqual(shown, { recommended: decision.outcome === 'OK' ? decision.size : null, closest: decision.outcome === 'NO_MATCH' ? decision.closest : null }, JSON.stringify(decision));
      console.log(`\n        (this run: the engine answered ${decision.outcome}${decision.size ? `, size ${decision.size}` : decision.closest ? `, closest ${decision.closest}` : ''})`);
      /* the garment it was compared against: the one kept in step 1, unchanged */
      assert.strictEqual(await visibleText(page, '#ff-against-text'), against);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));
    await test('end to end, both UNIQLO records approved in memory: the Sweatshirt (E475377) size M kept in step 1 in one click, then Compare Instantly on the Sweat Pullover Hoodie (E475378) — one comparison, and the recommended size on screen is exactly the engine’s', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage({ step1: true });
      await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
      const checked = page.waitForResponse((r) => /[?&]check=1/.test(r.url()));
      await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
      await checked;
      await page.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await page.waitForSelector('#ff-step-target:not([hidden]) #ffl');
      assert.match(await visibleText(page, '#ff-against-text'), /^Comparing against: .*Sweatshirt · Size M/);
      await page.waitForSelector(`#ffk-list .ffk-go[data-record-id="${SAMPLE_ID}"]`);
      if (process.env.FYND_SHOTS) await page.screenshot({ path: path.join(process.env.FYND_SHOTS, 'step2-sample-ready.png'), fullPage: true });
      hits.length = 0;
      const answered = page.waitForResponse((res) => /size-recommendation\?product=.*compare=1/.test(res.url()));
      await page.click(`#ffk-list .ffk-go[data-record-id="${SAMPLE_ID}"]`);
      const decision = (await (await answered).json()).decision;
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      await page.waitForTimeout(400);
      assert.strictEqual(decision.outcome, 'OK', JSON.stringify(decision));
      assert.strictEqual(comparisons().length, 1);
      assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
      assert.strictEqual(await page.textContent('#fit-compare .fit-compare-recommended strong'), decision.size, 'the engine’s own size');
      console.log(`\n        (this run: the engine recommended size ${decision.size})`);
      if (process.env.FYND_SHOTS) { await page.$eval('#fit-result', (n) => n.scrollIntoView({ block: 'center' })); await page.screenshot({ path: path.join(process.env.FYND_SHOTS, 'step2-sample-result.png') }); }
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));
    assert.deepStrictEqual(require('../api/_sizing/approvals.json').approvals, [], 'approvals.json is never written');

    await test('a forged list calling an unapproved record ready: its card is drawn (the page trusts only the server’s list), but Compare Instantly gets the server’s own answer — no comparison request, no recommended or closest size', async () => {
      const Z_ID = 'zara-00761350-basic-relaxed-fit-hoodie-us';
      const page = await openPage({
        before: (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), async (route) => {
          const real = await route.fetch();
          const list = await real.json();
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ records: list.records.map((x) => (x.id === Z_ID ? Object.assign({}, x, { comparable: true, garment: 'verified', browse: 'ready' }) : x)) }) });
        })
      });
      await page.waitForSelector(`#ffk-list .ffk-go[data-record-id="${Z_ID}"]`);
      await page.click(`#ffk-list .ffk-go[data-record-id="${Z_ID}"]`);
      await page.waitForFunction(() => { const s = document.getElementById('ffi-found').dataset.state; return s && s !== 'loading' && s !== 'none'; });
      await page.waitForTimeout(800);
      assert.notStrictEqual(await page.evaluate(() => window.FindFitItem.state()), 'automatic', 'never the record path');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(comparisons().length, 0, 'nothing sent to the engine');
      assert.deepStrictEqual(await matched(page, '#fit-compare .fit-compare-recommended, #fit-compare .fit-compare-closest'), []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nthe stores Fynd can read');

    await test('the directory lists only the retailers whose garment chart the extension can read (extension/retailers.js), UNIQLO first and primary — each with what Fynd reads, how to launch Check Fit and what it needs', async () => {
      const src = fs.readFileSync(path.join(REPO, 'extension', 'retailers.js'), 'utf8');
      const Retailers = new Function(`${src}; return FyndRetailers;`)();
      const readable = Retailers.RETAILERS.filter((r) => !/body measurements only/i.test(r.chartHint)).map((r) => r.id);
      assert.deepStrictEqual(readable, ['uniqlo-us', 'zara-us']);
      const page = await openPage();
      const stores = await page.$$eval('#ffx-list > li', (ls) => ls.map((l) => ({ id: l.dataset.retailer, primary: l.classList.contains('ffx-store--primary'), name: l.querySelector('.ffx-name').textContent, parts: [...l.querySelectorAll('p')].map((p) => p.className) })));
      assert.deepStrictEqual(stores.map((s) => s.id), readable, 'only those, in that order');
      assert.deepStrictEqual(stores.map((s) => [s.name, s.primary]), [['UNIQLO US', true], ['Zara US', false]]);
      stores.forEach((s) => assert.deepStrictEqual(s.parts, ['ffx-name', 'ffx-reads', 'ffx-how', 'ffx-need'], s.id));
      /* the on-page button is UNIQLO's alone (background.js registers it for https://www.uniqlo.com only) */
      const bg = fs.readFileSync(path.join(REPO, 'extension', 'background.js'), 'utf8');
      assert.match(bg, /const PAGE_ORIGIN = 'https:\/\/www\.uniqlo\.com';/);
      assert.match(await page.textContent('#ffx-list li[data-retailer="uniqlo-us"] .ffx-how'), /“Check Fit with Fynd” button on the product page/);
      assert.match(await page.textContent('#ffx-list li[data-retailer="zara-us"] .ffx-how'), /toolbar button\. There is no on-page button at Zara\./);
      assert.strictEqual(await page.textContent('#ffx-note'), 'H&M and Nike publish body-size guides only, so Fynd can’t compare their garments. Other stores aren’t supported yet.');
      assert.ok(!/all (stores|websites|sites)|any (store|website|site)|every (store|website)/i.test(await visibleText(page, '#ffx')));
      await page.context().close();
    });

    console.log('\nthe manual fallbacks, gone');

    await test('no search, no Find & grab link, no “Use … without a link”, no catalog count, no product-link field, no Paste copied link, no Shop beyond Fynd — and a product link pasted on the page looks nothing up', async () => {
      const page = await openPage();
      assert.deepStrictEqual(await matched(page, '#ffq, #ffq-input, #ffq-box, #ffq-anyway, #ffq-live, #ffq-clip, #ffq-url, #ffd, #ffi-paste, #ffi-paste-toggle, #ffi-link, #ffi-link-go, #ffi-ext-tip, #ffi-chart-for, #ff-step-target input[type="url"], #ff-step-target input[type="text"]'), []);
      const step = await visibleText(page, '#ff-step-target');
      assert.ok(!/Find & grab link|without a link|Fynd catalog ·|matches|Paste copied link|Shop beyond|Or paste a product link|Search for the item|Google Shopping/i.test(step), step);
      /* the old way back: a product link pasted onto the page — nothing happens */
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData('text/plain', 'https://www.uniqlo.com/us/en/products/E475378-000/00');
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      });
      await page.waitForTimeout(500);
      assert.deepStrictEqual([await page.evaluate(() => window.FindFitItem.state()), hits.filter((h) => /chart=/.test(h.search)).length], ['none', 0]);
      /* and in the scripts: no step 2 search left behind */
      const searchSrc = fs.readFileSync(path.join(REPO, 'assets', 'find-fit-search.js'), 'utf8');
      const itemSrc = fs.readFileSync(path.join(REPO, 'assets', 'find-fit-item.js'), 'utf8');
      assert.ok(!/ffq-input|ffq-box|\$\('ffd|FindFitQuick\b|ffi-link'/.test(searchSrc + itemSrc));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nwhat stays: an item from the extension, Change item, Change back to step 1');

    await test('an item sent by the extension (Send to Find Fit) still arrives in step 2: the launcher folds away behind it, Change item brings the launcher back with Cancel, Cancel returns to the item', async () => {
      const page = await openPage({ at: `index.html#fynd-chart=${extFragment()}` });
      await page.waitForSelector('#ffi-head[data-state="assisted"]');
      assert.strictEqual(await page.isHidden('#ffi-link-box'), true, 'the launcher folded away');
      await page.click('#ffi-edit');
      assert.deepStrictEqual([await page.isVisible('#ffl'), await page.isVisible('#ffi-change-cancel')], [true, true]);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffl-go', 'focus on the way to the store');
      await page.click('#ffi-change-cancel');
      assert.deepStrictEqual([await page.isHidden('#ffi-link-box'), await page.evaluate(() => window.FindFitItem.state())], [true, 'assisted']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Change on the garment line goes back to step 1 with the garment kept; on again, step 2 opens on the launcher, the garment the same', async () => {
      const page = await openPage();
      const against = await visibleText(page, '#ff-against-text');
      await page.click('#ff-against-change');
      await page.waitForSelector('#ff-step-target', { state: 'hidden' });
      assert.ok(await page.evaluate(() => Boolean(sessionStorage.getItem('fynd:find-fit:reference'))), 'the garment still kept');
      await page.waitForSelector('#ff-next:not([disabled])', { state: 'attached' });
      if (await page.isVisible('#ff-next')) await page.click('#ff-next');
      else await page.evaluate(() => document.getElementById('ff-next').click());
      await page.waitForSelector('#ff-step-target:not([hidden]) #ffl');
      assert.strictEqual(await visibleText(page, '#ff-against-text'), against);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffl-go');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nlayout');

    for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['375px', { width: 375, height: 812 }]]) {
      await test(`${label}: launcher, then Quick-Test Sample Items, then the stores, in that order; one primary button; no sideways scroll`, async () => {
        const page = await openPage({ viewport });
        const tops = await page.evaluate(() => ['ffl', 'ffk', 'ffx'].map((id) => document.getElementById(id).getBoundingClientRect().top));
        assert.ok(tops[0] < tops[1] && tops[1] < tops[2], JSON.stringify(tops));
        assert.deepStrictEqual(await page.$$eval('#ff-step-target .btn-primary', (bs) => bs.filter((b) => b.getClientRects().length).map((b) => b.id)), ['ffl-go']);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
        if (process.env.FYND_SHOTS) {
          await page.$eval('#ff-step-target', (n) => n.scrollIntoView({ block: 'start' }));
          await page.screenshot({ path: path.join(process.env.FYND_SHOTS, `step2-${label}.png`), fullPage: true });
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      });
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
