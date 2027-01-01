#!/usr/bin/env node
/* =========================================================
   Fynd — Find Fit step 2: two cards (the launcher, How it works), then
   Quick-Test Sample Items, in a browser

     node scripts/test-find-fit-step2-browser.js

   index.html in Chromium against Fynd's REAL sizing handler
   (/api/size-recommendation) on this machine. The garment owned is kept
   for the visit in session storage before the page opens (step 1), so
   step 2 opens with it, as after Use this garment.

   What is asserted:
     * directly under "Selected reference garment: …" (unchanged), exactly two
       cards: the launcher (#ffl) — its headline, subtitle, six store
       shortcuts (Open UNIQLO →, Open Zara →, Open Abercrombie & Fitch →,
       Open ASOS →, Open Everlane →, Open Ralph Lauren →), each to that
       brand's own home address in assets/brand-stores.js, in a new tab, the
       garment kept unchanged; the line that the links only open each store's
       website; the toolbar line for any other store — then How it works
       (#ffw); the samples are no third card
     * How it works says what the extension's code does: the toolbar icon
       opens the side panel (manifest activeTab + sidePanel, background.js),
       the on-page button is UNIQLO's alone (background.js PAGE_ORIGIN, the
       optional host permission), and the size appears in the panel against
       a garment saved there or on the fit profile — never the garment
       chosen on this page, which the extension can't read (sidepanel.js
       LABEL_ONLY)
     * the store tips are the extension's own (Zara's chartHint, UNIQLO's
       "Add the button on UNIQLO"), and the body-chart line is there
     * the extension status claims nothing: no "active", "installed" or
       "enable" — this site and the extension share no channel the page
       could ask (the manifest has no externally_connectable, and no
       script of the page talks to an extension)
     * no outdated instruction: no "Send to Find Fit", "not supported yet",
       UNIQLO-only wording or copying/pasting a link; no store named but
       the six shortcuts, none of them called supported, compatible or
       verified (UNIQLO alone keeps its on-page-button wording), no claim
       that every store works
     * Quick-Test Sample Items: the whole section hidden — heading, list,
       spacing, no empty-state line — while the list loads, when it holds no
       ready record (today: approvals.json holds no approval), and when it
       fails or can't be read; nothing compared; with an approved record (an
       in-memory approval: scripts/fixtures/as-checked.js — approvals.json
       is never written) a card of that record's own name, brand and
       sizes, and Compare Instantly sends exactly one comparison, the size
       shown the engine's own; a list that calls an unapproved record ready
       still compares nothing and recommends no size
     * the manual URL fallbacks are gone: no search, no Find & grab link,
       no Use … without a link, no product-link field, no Paste copied
       link, no Shop beyond Fynd; a link pasted on the page does nothing
     * an item sent by the extension still arrives, and folds the box
       away behind Change item; Change back to step 1 keeps the garment
     * desktop and 375px: the six shortcuts alike (three across on a
       desktop, one column on a phone), the steps in a row on a desktop and
       stacked on a phone, inks at 4.5:1, a visible keyboard focus, no
       sideways scroll

   FIXTURES and stand-ins: the approved record is an in-memory copy of the
   live UNIQLO record; the extension's chart is an invented product; the
   six stores a click opens are answered here with placeholder pages.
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
/* the six store shortcuts, in their order on the page: brand id (assets/brand-stores.js) and the link's id */
const STORES = [['uniqlo', 'ffl-go'], ['zara', 'ffl-zara'], ['abercrombie', 'ffl-abercrombie'], ['asos', 'ffl-asos'], ['everlane', 'ffl-everlane'], ['ralph-lauren', 'ffl-ralph-lauren']];
const STORE_IDS = STORES.map(([, id]) => id);
const brandOf = (b) => BrandStores.byId(b);
/* the extension's retailer modules (extension/retailers.js), read as the extension reads them */
const loadRetailers = () => new Function(`${fs.readFileSync(path.join(REPO, 'extension', 'retailers.js'), 'utf8')}; return FyndRetailers;`)();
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
    /* the six stores, as a click on a shortcut opens them: placeholder pages answered here */
    for (const [b] of STORES) {
      const origin = new URL(brandOf(b).home).origin;
      await context.route((u) => String(u).startsWith(`${origin}/`), (route) => route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>FIXTURE ${b}</title><p>FIXTURE — stands in for this store’s website.</p>` }));
    }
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
    console.log('\nthe two cards: directly under the garment it compares against');

    await test('Step 2 shows “Selected reference garment: …”, and directly under it exactly two primary cards — the launcher, then How it works — nothing between', async () => {
      const page = await openPage();
      const against = await visibleText(page, '#ff-against-text');
      assert.match(against, /^Selected reference garment: .+ · Size M/);
      /* exactly two primary cards, in this order */
      assert.deepStrictEqual(await page.$$eval('#ff-step-target .ff2-card', (ns) => ns.filter((n) => n.getClientRects().length).map((n) => n.id)), ['ffl', 'ffw']);
      assert.strictEqual(await page.textContent('#ffl-title'), 'Open any clothing product page and click Fynd');
      assert.strictEqual(await page.textContent('#ffl-text'), 'Works with clothing stores that publish readable finished-garment measurements. Compatibility depends on the store and its product charts—no copying product links required.');
      assert.deepStrictEqual(await Promise.all(STORE_IDS.map((id) => visibleText(page, `#${id}`))), ['Open UNIQLO →', 'Open Zara →', 'Open Abercrombie & Fitch →', 'Open ASOS →', 'Open Everlane →', 'Open Ralph Lauren →']);
      assert.strictEqual(await page.textContent('#ffl-links-note'), 'These links open each store’s official website. Fynd can inspect product pages across stores, but a size comparison requires readable, compatible finished-garment measurements.');
      assert.strictEqual(await page.textContent('#ffl-or'), 'Or open any other clothing store in Chrome and click the Fynd icon in your toolbar.');
      assert.deepStrictEqual([await page.isVisible('#ffl-links-note'), await page.isVisible('#ffl-or')], [true, true]);
      /* the extension can't read the garment selected here: said once, beside the launcher */
      assert.strictEqual(await page.textContent('#ffl-garment'), 'The extension uses a garment saved in your Fynd profile or extension.');
      assert.strictEqual(await page.textContent('#ffl-check'), 'Fynd checks product measurements before comparing. Charts that contain only body-size measurements are not treated as garment measurements.');
      assert.strictEqual(await page.textContent('#ffw-title'), 'How it works');
      /* in the step: the title, the garment line, then the cards — the first thing on screen after it */
      const order = await page.evaluate(() => {
        const shown = (n) => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
        const step = document.getElementById('ff-step-target');
        const top = [...step.children].filter(shown).map((n) => n.id || n.className);
        const box = document.getElementById('ffi-link-box');
        return { top, first: [...box.children].filter(shown).map((n) => n.id), gap: document.getElementById('ffl').getBoundingClientRect().top - document.getElementById('ff-against').getBoundingClientRect().bottom };
      });
      assert.deepStrictEqual(order.top.slice(0, 3), ['ff-step-target-title', 'ff-against', 'ffi-link-box'], JSON.stringify(order.top));
      assert.deepStrictEqual(order.first, ['ff2-cards'], 'the two cards — the samples hidden, none being ready');
      assert.ok(order.gap >= 0 && order.gap < 40, `the launcher right under the garment line: ${order.gap}px`);
      /* the samples are no third card */
      assert.strictEqual(await page.$eval('#ffk', (n) => n.classList.contains('ff2-card')), false);
      /* the six shortcuts, all alike (no one store's button set above the others), and in a list named for what they are */
      assert.deepStrictEqual(await page.$$eval('#ffl-stores .ffl-store', (as) => as.map((a) => [a.id, a.className])), STORE_IDS.map((id) => [id, 'btn btn-secondary ffl-store']));
      assert.strictEqual(await page.getAttribute('#ffl-stores', 'aria-label'), 'Store shortcuts');
      assert.deepStrictEqual(await page.$$eval('#ff-step-target .btn-primary', (bs) => bs.filter((b) => b.getClientRects().length).map((b) => b.id)), []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the six brands exist in assets/brand-stores.js, and each shortcut opens that brand’s own home address there in a new tab, with an accessible name that says so — this tab stays on step 2 with the same garment, nothing compared', async () => {
      assert.strictEqual(UNIQLO_HOME, 'https://www.uniqlo.com/us/en/');
      STORES.forEach(([b]) => assert.ok(brandOf(b) && /^https:\/\/[^\s]+$/.test(brandOf(b).home), `${b} is in brand-stores.js with an https home`));
      assert.deepStrictEqual(STORES.map(([b]) => brandOf(b).home), ['https://www.uniqlo.com/us/en/', 'https://www.zara.com/us/', 'https://www.abercrombie.com/shop/us', 'https://www.asos.com/us/', 'https://www.everlane.com/', 'https://www.ralphlauren.com/']);
      /* no brand the project has no official address for */
      assert.deepStrictEqual(await (async () => { const page = await openPage(); const got = await page.$$eval('#ffl-stores [data-brand]', (as) => as.map((a) => a.dataset.brand)); await page.context().close(); return got; })(), STORES.map(([b]) => b));
      for (const [b, id] of STORES) {
        const home = brandOf(b).home;
        const page = await openPage();
        assert.deepStrictEqual([await page.getAttribute(`#${id}`, 'href'), await page.getAttribute(`#${id}`, 'target'), await page.getAttribute(`#${id}`, 'rel'), await page.getAttribute(`#${id}`, 'aria-label')], [home, '_blank', 'noopener noreferrer', `Open ${brandOf(b).name}’s official website in a new tab`], id);
        const before = { against: await visibleText(page, '#ff-against-text'), kept: await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')) };
        const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click(`#${id}`)]);
        await tab.waitForLoadState('domcontentloaded');
        assert.strictEqual(tab.url(), home, 'the store, in its own tab');
        assert.strictEqual(page.url(), `${ORIGIN}/index.html`, 'this tab never navigates');
        assert.deepStrictEqual({ against: await visibleText(page, '#ff-against-text'), kept: await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference')) }, before, 'the garment kept, unchanged');
        assert.strictEqual(await page.isVisible('#ff-step-target'), true);
        assert.strictEqual(comparisons().length, 0);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('How it works: three steps, as the extension does it — open a product, the toolbar icon (and UNIQLO’s on-page button, UNIQLO’s alone), the size in Fynd’s side panel against a garment saved there or on the fit profile, never “the garment chosen here”', async () => {
      const page = await openPage();
      const steps = await page.$$eval('#ffw-steps > li', (ls) => ls.map((l) => ({ num: l.querySelector('.ffw-num').textContent, name: l.querySelector('.ffw-name').textContent, text: l.querySelector('.ffw-text').textContent })));
      assert.deepStrictEqual(steps, [
        { num: '1', name: 'Open a product', text: 'Browse to a clothing product page on a compatible store.' },
        { num: '2', name: 'Click Fynd', text: 'Use the Fynd icon in Chrome’s toolbar. On UNIQLO, the on-page “Check Fit with Fynd” button works too.' },
        { num: '3', name: 'Get your size', text: 'Fynd’s side panel opens beside the page, checks the chart and compares every size with a measured garment saved in the panel or on your Fynd fit profile. Your size appears in that panel.' }
      ]);
      /* each step is what the code does: */
      const ext = (f) => fs.readFileSync(path.join(REPO, 'extension', f), 'utf8');
      const manifest = JSON.parse(ext('manifest.json'));
      /* 2: the toolbar press opens the side panel (activeTab, sidePanel.open in the click) */
      assert.ok(manifest.permissions.includes('activeTab') && manifest.permissions.includes('sidePanel') && manifest.side_panel.default_path === 'sidepanel.html');
      assert.match(ext('background.js'), /chrome\.action\.onClicked\.addListener\(\(tab\) => \{\s*const opening = chrome\.sidePanel\.open\(/);
      /*    the on-page button is UNIQLO's alone, and optional */
      assert.match(ext('background.js'), /const PAGE_ORIGIN = 'https:\/\/www\.uniqlo\.com';/);
      /* UNIQLO's own optional permission, as ever; every https site is optional too (the opt-in universal button), never required */
      assert.deepStrictEqual(manifest.optional_host_permissions, ['https://www.uniqlo.com/*', 'https://*/*']);
      assert.ok(!manifest.host_permissions.includes('https://*/*') && !manifest.host_permissions.includes('https://www.uniqlo.com/*'), 'no shop required');
      /* 3: the panel compares against a garment saved in this browser or on the profile — it can't read a garment picked on this page */
      assert.match(ext('references.js'), /saved in this browser[\s\S]*on the Fynd profile/);
      assert.match(ext('sidepanel.js'), /const LABEL_ONLY = 'A garment chosen on Fynd’s website by its name and size alone isn’t measured, so it can’t be compared here\.';/);
      const card = await visibleText(page, '#ffw');
      assert.ok(!/step 1|chose here|chosen here|picked here|you chose|comparing against|same garment|automatically/i.test(card), card);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the launcher’s store tips are the extension’s own: UNIQLO’s optional on-page button (“Add the button on UNIQLO” in the panel), Zara’s “Product measurements” opened first (retailers.js chartHint)', async () => {
      const page = await openPage();
      const tips = await page.$$eval('#ffl-tips > li', (ls) => ls.map((l) => ({ id: l.dataset.retailer, store: l.querySelector('.ffl-tip-store').textContent, text: l.querySelector('.ffl-tip-text').textContent })));
      assert.deepStrictEqual(tips, [
        { id: 'uniqlo-us', store: 'UNIQLO', text: 'Product pages can also show a “Check Fit with Fynd” button: press “Add the button on UNIQLO” in Fynd’s panel and allow it once.' },
        { id: 'zara-us', store: 'Zara', text: 'Open “Product measurements” under the size selector first, then click Fynd.' }
      ]);
      const Retailers = loadRetailers();
      assert.match(Retailers.RETAILERS.find((r) => r.id === 'zara-us').chartHint, /“Product measurements” under the size selector: open it/);
      assert.match(fs.readFileSync(path.join(REPO, 'extension', 'sidepanel.js'), 'utf8'), /\$\('pagebutton-toggle'\)\.textContent = pageButtonOn \? 'Turn off the button on UNIQLO' : 'Add the button on UNIQLO';/);
      await page.context().close();
    });

    await test('the extension’s status claims nothing it can’t check — never active, installed, enabled or allowed, and no Enable button; the page has no way to ask (no externally_connectable, no extension call in its scripts)', async () => {
      const page = await openPage();
      const step = await visibleText(page, '#ff-step-target');
      assert.ok(!/extension (is )?(active|installed|enabled|connected|on)\b|extension active|enable (the )?fynd|fynd is (active|installed|enabled)|access (is )?granted|installed/i.test(step), step);
      assert.deepStrictEqual((await matched(page, '#ff2-cards button, #ff2-cards input')), [], 'nothing to press but the six store links');
      assert.deepStrictEqual(await page.$$eval('#ff2-cards a', (as) => as.map((a) => a.id)), STORE_IDS);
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

    await test('no outdated instruction: no “Send to Find Fit”, no “not supported yet”, nothing saying Fynd is UNIQLO-only, no copying or pasting a link — and no store named that the extension can’t read a garment chart at, no claim every store works', async () => {
      const page = await openPage();
      const step = await visibleText(page, '#ff-step-target');
      assert.ok(!/Send to Find Fit|supported yet|aren’t supported|not supported|only (on|at|works on|for) UNIQLO|UNIQLO only|any UNIQLO product page|Browse UNIQLO/i.test(step), step);
      /* links are mentioned twice: none is copied, and the shortcuts only open each store's website */
      const said = await page.$$eval('#ff-step-target p, #ff-step-target li, #ff-step-target h3', (ns) => ns.filter((n) => n.getClientRects().length && !n.querySelector('p, li')).map((n) => n.textContent.replace(/\s+/g, ' ').trim()));
      assert.deepStrictEqual(said.filter((t) => /\b(link|links|URL)\b/i.test(t)), [
        'Works with clothing stores that publish readable finished-garment measurements. Compatibility depends on the store and its product charts—no copying product links required.',
        'These links open each store’s official website. Fynd can inspect product pages across stores, but a size comparison requires readable, compatible finished-garment measurements.'
      ], step);
      assert.ok(!/\bpaste\b/i.test(step), step);
      /* stores named: the six shortcuts only; tips only for the two the extension has a module for whose chart is the garment's (extension/retailers.js) */
      const Retailers = loadRetailers();
      const readable = Retailers.RETAILERS.filter((r) => !/body measurements only/i.test(r.chartHint)).map((r) => r.brand);
      assert.deepStrictEqual(readable, ['UNIQLO', 'Zara']);
      for (const name of ['H&M', 'Nike', 'Carhartt', 'COS', 'SSENSE', 'Gap', 'Lululemon', 'Patagonia', 'Nordstrom', 'Amazon']) assert.ok(!new RegExp(`\\b${name.replace('&', '\\&')}\\b`).test(step), `${name} is not named`);
      assert.deepStrictEqual(await page.$$eval('#ff2-cards [data-retailer]', (ns) => ns.map((n) => n.dataset.retailer)), ['uniqlo-us', 'zara-us']);
      /* "compatible" every time, never every store */
      assert.ok(!/all (clothing )?(stores|websites|sites|retailers)|every (clothing )?(store|website|retailer|chart)|works (on|with|at) any|any (store|retailer|website)\b|guaranteed|always works/i.test(step), step);
      /* no store is said to be verified or supported; nothing says the installed-extension journey was verified */
      assert.ok(!/verified|confirmed|fully supported|officially supported|supported (store|retailer)s?|tested on|integration|partner/i.test(step), step);
      assert.ok(!/\bTry on\b|\bTry (UNIQLO|Zara)\b/i.test(step), step);
      /* every place a store is named, the five without live evidence are navigation only: no sentence naming one calls it compatible,
         supported, verified, working or something to try (UNIQLO alone keeps "the on-page button works too", which its code backs) */
      const names = await page.$$eval('#ff-step-target *', (ns, brands) => {
        const out = {};
        brands.forEach((b) => { out[b] = []; });
        ns.forEach((n) => {
          if (!n.getClientRects().length) return;
          const own = [...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(' ');
          brands.forEach((b) => { if (own.includes(b)) out[b].push((n.closest('li, p, a, h3') || n).textContent.replace(/\s+/g, ' ').trim()); });
        });
        return out;
      }, STORES.map(([b]) => brandOf(b).name));
      assert.deepStrictEqual(names, {
        UNIQLO: ['Open UNIQLO →', 'UNIQLO Product pages can also show a “Check Fit with Fynd” button: press “Add the button on UNIQLO” in Fynd’s panel and allow it once.', 'UNIQLO Product pages can also show a “Check Fit with Fynd” button: press “Add the button on UNIQLO” in Fynd’s panel and allow it once.', '2Click FyndUse the Fynd icon in Chrome’s toolbar. On UNIQLO, the on-page “Check Fit with Fynd” button works too.'],
        Zara: ['Open Zara →', 'Zara Open “Product measurements” under the size selector first, then click Fynd.'],
        'Abercrombie & Fitch': ['Open Abercrombie & Fitch →'],
        ASOS: ['Open ASOS →'],
        Everlane: ['Open Everlane →'],
        'Ralph Lauren': ['Open Ralph Lauren →']
      });
      Object.entries(names).filter(([b]) => b !== 'UNIQLO').forEach(([, said]) => said.forEach((t) => assert.ok(!/compatible|support|verified|confirmed|works|try|tested|reads?\b|checked|recommend/i.test(t), `an unsupported claim: “${t}”`)));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nQuick-Test Sample Items: only records the server calls ready, compared at once');

    /* the section gone entirely: hidden, taking no space, nothing of it read out, no empty-state line anywhere */
    const samplesGone = async (page, why) => {
      const box = await page.$eval('#ffk', (n) => ({ hidden: n.hidden, rects: n.getClientRects().length, display: getComputedStyle(n).display }));
      assert.deepStrictEqual(box, { hidden: true, rects: 0, display: 'none' }, why);
      assert.deepStrictEqual([await page.isVisible('#ffk-title'), (await matched(page, '.ffk-item, .ffk-go')).length, await page.$('#ffk-none')], [false, 0, null], why);
      const step = await visibleText(page, '#ff-step-target');
      assert.ok(!/Quick-Test|sample item|Compare Instantly|waiting for review|can’t be loaded/i.test(step), `${why}: ${step}`);
    };

    await test('today (approvals.json holds no approval): the whole section hidden — no heading, no line, no card, no space — and nothing compared', async () => {
      assert.deepStrictEqual(require('../api/_sizing/approvals.json').approvals, []);
      assert.strictEqual(RECORDS.all().some((r) => RECORDS.summary(r).comparable), false, 'no record is comparable today');
      const page = await openPage();
      await shelfRead(page);
      await samplesGone(page, 'none ready');
      /* nothing left under the cards: the box ends with them */
      const gap = await page.evaluate(() => document.getElementById('ffi-link-box').getBoundingClientRect().bottom - document.getElementById('ff2-cards').getBoundingClientRect().bottom);
      assert.ok(gap >= 0 && gap < 1, `no room kept for the samples: ${gap}px`);
      assert.strictEqual(comparisons().length, 0);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('while the list is loading: the section hidden', async () => {
      let release;
      const held = new Promise((r) => { release = r; });
      const page = await openPage({ before: (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), async (route) => { await held; return route.fulfill({ status: 200, contentType: 'application/json', body: '{"records":[]}' }); }) });
      await samplesGone(page, 'loading');
      release();
      await page.waitForTimeout(300);
      await samplesGone(page, 'answered with none');
      await page.context().close();
    });

    for (const [label, answer] of [['a server error (503)', { status: 503, contentType: 'application/json', body: '{}' }], ['a body that isn’t JSON', { status: 200, contentType: 'text/html', body: '<!doctype html><p>not json' }], ['records that aren’t a list', { status: 200, contentType: 'application/json', body: '{"records":"ready"}' }], ['malformed records only', { status: 200, contentType: 'application/json', body: '{"records":[{"id":"Bad Id!","browse":"ready","comparable":true,"garment":"verified"},null,7]}' }]]) {
      await test(`the records list unreadable — ${label}: the section hidden, no card`, async () => {
        const page = await openPage({ before: (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), (route) => route.fulfill(answer)) });
        await shelfRead(page);
        await samplesGone(page, label);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      });
    }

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
      /* shown now, with its heading, because the server listed a ready record */
      assert.deepStrictEqual([await page.isVisible('#ffk'), await page.textContent('#ffk-title'), await page.isVisible('#ffk-title')], [true, 'Quick-Test Sample Items', true]);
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
      assert.match(await visibleText(page, '#ff-against-text'), /^Selected reference garment: .*Sweatshirt · Size M/);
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
      await test(`${label}: the launcher, then How it works, the samples hidden; the six shortcuts alike (three across on a desktop, one column on a phone); the steps in a row on a desktop, stacked on a phone; readable inks, a visible keyboard focus, no sideways scroll`, async () => {
        const page = await openPage({ viewport });
        const box = (id) => page.$eval(`#${id}`, (n) => { const r = n.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }; });
        const [launcher, how] = [await box('ffl'), await box('ffw')];
        assert.ok(launcher.top < how.top, JSON.stringify([launcher, how]));
        assert.strictEqual(await page.isVisible('#ffk'), false, 'no samples ready: none shown');
        /* the six shortcuts: the same size, each a comfortable tap, its name on one line */
        const shortcuts = await Promise.all(STORE_IDS.map(box));
        assert.ok(shortcuts.every((b) => b.width === shortcuts[0].width && b.height === shortcuts[0].height), `all alike: ${JSON.stringify(shortcuts)}`);
        assert.ok(shortcuts[0].height >= 44 && shortcuts[0].height <= 52, `a comfortable tap, one line: ${shortcuts[0].height}px`);
        const rows = [...new Set(shortcuts.map((b) => b.top))];
        const steps = [await box('ffw-open'), await box('ffw-click'), await box('ffw-size')];
        if (label === 'desktop') {
          assert.deepStrictEqual(rows.length, 2, `three across: ${JSON.stringify(shortcuts)}`);
          assert.ok(shortcuts[0].left < shortcuts[1].left && shortcuts[1].left < shortcuts[2].left);
          assert.ok(steps.every((s) => s.top === steps[0].top) && steps[0].left < steps[1].left && steps[1].left < steps[2].left, `the steps in a row: ${JSON.stringify(steps)}`);
        } else {
          assert.ok(rows.length === 6 && shortcuts.every((b) => b.left === shortcuts[0].left), `one column: ${JSON.stringify(shortcuts)}`);
          assert.ok(steps[0].top < steps[1].top && steps[1].top < steps[2].top && steps.every((s) => s.left === steps[0].left), `the steps stacked: ${JSON.stringify(steps)}`);
          assert.ok(shortcuts[0].width >= 240, `full width on a phone: ${shortcuts[0].width}px`);
        }
        /* every ink in the cards meets 4.5:1 on the background it sits on */
        const low = await page.evaluate(() => {
          const rgb = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
          const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
          const bg = (n) => { for (let e = n; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.a > 0) return c; } return { r: 255, g: 255, b: 255 }; };
          const out = [];
          document.querySelectorAll('#ff2-cards *').forEach((n) => {
            if (![...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) return;
            const a = lum(rgb(getComputedStyle(n).color)); const b = lum(bg(n));
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            if (ratio < 4.5) out.push(`${n.className || n.tagName}: ${ratio.toFixed(2)}`);
          });
          return out;
        });
        assert.deepStrictEqual(low, []);
        /* the keyboard: Tab through all six in order, each with its focus ring shown */
        await page.focus('#ffl-go');
        for (const id of STORE_IDS.slice(1)) {
          await page.keyboard.press('Tab');
          assert.strictEqual(await page.evaluate(() => document.activeElement.id), id);
          const ring = await page.$eval(`#${id}`, (b) => { const s = getComputedStyle(b); return { visible: b.matches(':focus-visible'), style: s.outlineStyle, width: parseFloat(s.outlineWidth) }; });
          assert.ok(ring.visible && ring.style !== 'none' && ring.width >= 2, `${id}: ${JSON.stringify(ring)}`);
        }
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
