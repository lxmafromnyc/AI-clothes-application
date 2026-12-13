#!/usr/bin/env node
/* =========================================================
   Fynd — Find Fit's product search, in a browser

   index.html in Chromium against Fynd's REAL handlers: /api/search
   (api/search.js) on a stand-in product source registered like any
   adapter, and /api/size-recommendation for Fynd's own list and the
   chosen product's chart. The page's /api/search is not stubbed: every
   result on screen came through the real gate, cursor and meter.

   The item is typed casually and picked from Fynd's own list and records
   (free: no live search spent), or its link pasted; the live search is
   the garment owned's, in step 01. What is asserted:
     * the item's casual search: lowercase and partial words in any
       order, a code, the readiness badge from the server, the arrows,
       Enter and Escape, a pick looked up at once; the link box behind
       its toggle still runs Check link; an item with no garment
       measurements says a size chart is needed, nothing compared
     * step 01's search: live listings, Fynd's own list labelled, Load
       more from the server with no repeats and no new search on the
       meter, a listing with no checked record refused until measured,
       a checked record compared and saved
     * a phone-width screen: no sideways scroll, Load more still works

   Nothing leaves this machine: the browser can reach only this server,
   and the chart reader's transport refuses.

   Usage: node scripts/test-find-fit-search-browser.js
   ========================================================= */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.join(__dirname, '..');
const PORT = 8973;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium';

delete process.env.OPENWEBNINJA_API_KEY;
delete process.env.SERPER_API_KEY;
delete process.env.SERPAPI_API_KEY;
process.env.PRODUCT_SOURCE = 'standin';
/* the real account handlers, for saving a garment found in step 01 */
process.env.AUTH_SECRET = 'find-fit-search-secret-of-sufficient-length';
process.env.ALLOWED_ORIGIN = 'http://127.0.0.1:8973';

const source = require('../api/_providers/product-source');
const store = require('../api/_store');
const cache = require('../api/_cache');
const chart = require('../api/_sizing/chart');
/* every page fetch the chart reader tries is counted: a record answers without one */
const transportCalls = [];
chart.setTransport(async (...args) => { transportCalls.push(String(args[0] && (args[0].url || args[0]))); throw Object.assign(new Error('offline'), { name: 'AbortError' }); });

/* ---------- a stand-in source: a generated inventory, with real pages ---------- */
const BRANDS = ['Nike', "Levi's", 'Zara', 'Carhartt', 'Patagonia', 'Champion', 'Everlane', 'Adidas', 'H&M'];
const GARMENTS = ['hoodie', 'jeans', 'wool coat', 't-shirt', 'trousers', 'sweatshirt', 'jacket'];
const COLOURS = ['black', 'white', 'navy', 'grey', 'olive', 'cream', 'red', 'tan'];
const INVENTORY = [];
BRANDS.forEach((brand, b) => GARMENTS.forEach((garment, g) => COLOURS.forEach((colour, c) => {
  const id = `${b}-${g}-${c}`;
  INVENTORY.push({ product_id: id, title: `${brand} ${colour} ${garment}`, brand, price: 30 + ((b * 13 + g * 7 + c) % 120), image: `https://img.shop.example/${id}.jpg`, link: `https://www.shop.example/p/${id}`, store: 'shop.example' });
})));
/* UNIQLO's own page for its Sweatshirt, as a source can list it: the one
   listing here that Fynd holds a record of (E475377) */
const UQ_SWEATSHIRT_URL = 'https://www.uniqlo.com/us/en/products/E475377-000/00';
INVENTORY.push({ product_id: 'uq-e475377', title: 'UNIQLO Sweatshirt', brand: 'UNIQLO', price: 39.9, image: 'https://img.shop.example/uq-e475377.jpg', link: UQ_SWEATSHIRT_URL, store: 'uniqlo.com' });
const sourceCalls = [];
const standin = {
  name: 'standin',
  paginates: true,
  configured: () => true,
  delayMs: 0,
  failNext: 0,
  async search(intent, options) {
    const page = (options && options.page) || 1;
    const size = (options && options.limit) || 12;
    const words = [].concat(intent.keywords || []).map((w) => String(w).toLowerCase().replace(/'/g, ''));
    sourceCalls.push({ page, words: words.join(' ') });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failNext > 0) { this.failNext -= 1; throw Object.assign(new Error('Standin responded 500 on search'), { status: 500 }); }
    const matching = INVENTORY.filter((p) => words.every((w) => p.title.toLowerCase().replace(/'/g, '').includes(w)));
    const start = Math.max(0, (page - 1) * size - 2);
    return matching.slice(start, start + size);
  }
};
source.registerProvider(standin);

const searchHandler = require('../api/search');
const sizingHandler = require('../api/size-recommendation');
const ACCOUNT_HANDLERS = { '/api/auth': require('../api/auth'), '/api/account': require('../api/account'), '/api/fit-profile': require('../api/fit-profile') };
const { asChecked, UQ_PAIR } = require('./fixtures/as-checked');

/* ---------- the server ---------- */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const hits = [];
const searchBodies = [];
const quietly = async (fn) => {
  const saved = [console.warn, console.error];
  console.warn = () => {};
  console.error = () => {};
  try { return await fn(); } finally { [console.warn, console.error] = saved; }
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  hits.push(url.pathname + (url.pathname === '/api/size-recommendation' ? url.search : ''));
  const asJson = () => {
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
  };
  if (url.pathname === '/api/size-recommendation') {
    req.query = Object.fromEntries(url.searchParams);
    asJson();
    try { await quietly(() => sizingHandler(req, res)); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    return undefined;
  }
  if (url.pathname === '/api/search') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch (err) { req.body = {}; }
    searchBodies.push(req.body);
    asJson();
    try { await quietly(() => searchHandler(req, res)); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    return undefined;
  }
  if (ACCOUNT_HANDLERS[url.pathname]) {
    req.query = Object.fromEntries(url.searchParams);
    asJson();
    try { await quietly(() => ACCOUNT_HANDLERS[url.pathname](req, res)); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    if (!res.writableEnded) res.end();
    return undefined;
  }
  if (url.pathname.startsWith('/api/')) {
    /* no AI interpreter and no other API is wanted here */
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = 503;
    return res.end('{"error":"not here"}');
  }
  const file = path.join(REPO, url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''));
  if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  return res.end(fs.readFileSync(file));
});

let passed = 0;
const failures = [];
async function test(name, fn) {
  store.reset();
  cache.reset();
  standin.delayMs = 0;
  standin.failNext = 0;
  sourceCalls.length = 0;
  searchBodies.length = 0;
  hits.length = 0;
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${err && err.message ? String(err.message).slice(0, 1500) : err}\n        ${err && err.stack ? err.stack.split("\n").find((l) => /test-find-fit/.test(l)) : ""}`);
  }
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const FYND_FIVE = ['Sweat Oversized Pullover Hoodie', 'Sweat Pullover Hoodie', 'Sweatshirt', 'SUPIMA® Cotton T-Shirt', "Men's Extra Fine Merino Crew Neck Long-Sleeve Sweater"];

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
    console.log('Chromium could not launch here — skipping the browser tests.');
    server.close();
    return;
  }

  /* at: the address under the site (a fragment from the extension, say); before(context): run before it opens */
  async function openPage(viewport, at, before) {
    const context = await browser.newContext({ viewport: viewport || { width: 1440, height: 900 } });
    context.setDefaultTimeout(8000);
    await context.addInitScript((origin) => {
      window.FINDWEAR_API = `${origin}/api/interpret`;
      window.FINDWEAR_SEARCH_API = `${origin}/api/search`;
    }, ORIGIN);
    /* the listings' photos, from their own host: a small image, here */
    await context.route((u) => !String(u).startsWith(ORIGIN), (route) => (/^https:\/\/img\.shop\.example\//.test(route.request().url())
      ? route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
      : route.abort()));
    if (before) await before(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err && err.message));
    page.errors = errors;
    await page.goto(`${ORIGIN}/${at || 'index.html'}`, { waitUntil: 'domcontentloaded' });
    /* in the page: an item already found (from the extension) folds the search away */
    await page.waitForSelector('#ffq-input', { state: at ? 'attached' : 'visible' });
    return page;
  }
  try {
    console.log('\nthe item: typed casually, picked from Fynd’s own list');

    const { approvals } = require('../api/_sizing/approvals.json');
    const options = (page) => page.$$eval('#ffq-list .ff-suggest-option', (ns) => ns.map((n) => ({
      name: n.querySelector('.ff-suggest-name').textContent,
      readiness: n.dataset.readiness,
      badge: n.querySelector('.ff-suggest-badge').textContent
    })));
    const typeQuery = async (page, text) => {
      await page.fill('#ffq-input', '');
      await page.type('#ffq-input', text, { delay: 15 });
      await page.waitForSelector('#ffq-box:not([hidden]):not([data-state="loading"])[data-state]');
    };

    await test('the item step leads with “Compare any item”: Paste a size chart the one primary action, the extension’s real install guide beside it, then the search and one quiet product-link line — in that order, nothing repeated', async () => {
      const page = await openPage();
      assert.strictEqual(await page.textContent('#ffh-title'), 'Compare any item');
      assert.strictEqual(await page.textContent('#ffh-lead'), 'Paste a retailer’s garment size chart or use the Fynd extension. Compare it with a garment you already own.');
      assert.deepStrictEqual(await page.$eval('#ffi-chart-toggle', (b) => [b.tagName, b.type, b.className, b.textContent, b.getAttribute('aria-controls'), b.getAttribute('aria-expanded')]),
        ['BUTTON', 'button', 'btn btn-primary ffh-paste', 'Paste a size chart', 'ffi-chart-paste', 'false']);
      /* the extension: a link to its real install guide (extension/README.md "Install it locally"), never a button pretending to launch it */
      assert.deepStrictEqual(await page.$eval('#ffh-ext', (a) => [a.tagName, a.getAttribute('href'), a.target, a.rel, a.textContent]),
        ['A', 'https://github.com/lxmafromnyc/AI-clothes-application/tree/main/extension#install-it-locally', '_blank', 'noopener noreferrer', 'Use the Fynd Chrome extension (install guide, opens in a new tab)']);
      assert.ok(/^## Install it locally$/m.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'extension', 'README.md'), 'utf8')), 'the anchor the link names exists');
      /* the search: still there, quieter, labelled as the other way */
      assert.strictEqual(await page.getAttribute('#ffq-input', 'placeholder'), 'Type an item casually, e.g. uniqlo hoodie');
      assert.strictEqual(await page.isVisible('#ffq-input'), true);
      assert.strictEqual(await page.textContent('label[for="ffq-input"]'), 'Or search for the item');
      assert.strictEqual(await page.isVisible('#ffi-link'), false, 'the link box waits behind its toggle');
      assert.strictEqual((await page.textContent('#ffi-ext-tip')).replace(/\s+/g, ' ').trim(), 'Or paste a product link');
      assert.deepStrictEqual(await page.$$eval('#ffi-link-box > *', (ns) => ns.map((n) => n.id)), ['ffh', 'ffi-chart-paste', 'ffq', 'ffi-ext-tip', 'ffi-paste', 'ffk']);
      /* one primary action in the item's entry, before anything is found */
      assert.deepStrictEqual(await page.$$eval('#ffi-link-box .btn-primary', (bs) => bs.filter((b) => b.checkVisibility()).map((b) => b.textContent)), ['Paste a size chart']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* a Fynd record no person has approved: held on the item's card — shown on request, never compared */
    const HELD = '#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]';
    await test('"uniqlo hoodie" typed in lowercase, and partial words in any order, find the matches; the arrows and Enter pick one, and it is looked up at once', async () => {
      const page = await openPage();
      hits.length = 0;
      await typeQuery(page, 'uniqlo hoodie');
      let got = await options(page);
      assert.ok(got.some((o) => o.name === 'Sweat Pullover Hoodie'), JSON.stringify(got));
      assert.ok(got.some((o) => o.name === 'Sweat Oversized Pullover Hoodie'));
      /* partial words, in another order, another case */
      await typeQuery(page, 'HOOD oversiz uniq');
      got = await options(page);
      assert.deepStrictEqual(got.map((o) => o.name), ['Sweat Oversized Pullover Hoodie']);
      /* a product code */
      await typeQuery(page, '471808');
      assert.deepStrictEqual((await options(page)).map((o) => o.name), ['Sweat Oversized Pullover Hoodie']);
      /* a record outside the catalogue: found by brand and kind */
      await typeQuery(page, 'zara hood');
      got = await options(page);
      assert.ok(got.length >= 1 && got.every((o) => /hoodie/i.test(o.name)), JSON.stringify(got));
      /* the badge is the server's: unverified while nothing is approved, verified only from approvals.json */
      await typeQuery(page, 'uniqlo hoodie');
      got = await options(page);
      const hoodie = got.find((o) => o.name === 'Sweat Pullover Hoodie');
      if (!approvals.length) {
        assert.strictEqual(hoodie.readiness, 'unverified');
        assert.strictEqual(hoodie.badge, 'Published garment measurements — unverified');
        assert.ok(got.every((o) => o.readiness !== 'verified'), 'nothing is verified without an approval');
      }
      /* typing never spends a live product search, and the list says how far it reaches */
      assert.deepStrictEqual(hits.filter((h) => h === '/api/search' || h === '/api/interpret'), []);
      assert.match(await page.textContent('#ffq-status'), /^\d+ match(es)? from Fynd’s list — not every store yet$/);
      await typeQuery(page, 'patagonia fleece');
      assert.strictEqual(await page.textContent('#ffq-status'), 'Not in Fynd’s list yet. Paste its link, or use the Fynd extension on its page.');
      assert.deepStrictEqual(hits.filter((h) => h === '/api/search' || h === '/api/interpret'), [], 'nor does a search with no match');
      await typeQuery(page, 'uniqlo hoodie');
      /* keyboard: down, down, up lands on the first; Escape closes; Enter picks */
      await page.press('#ffq-input', 'ArrowDown');
      await page.press('#ffq-input', 'ArrowDown');
      await page.press('#ffq-input', 'ArrowUp');
      assert.strictEqual(await page.getAttribute('#ffq-input', 'aria-activedescendant'), 'ffq-opt-0');
      await page.press('#ffq-input', 'Escape');
      assert.strictEqual(await page.isHidden('#ffq-box'), true);
      assert.strictEqual(await page.getAttribute('#ffq-input', 'aria-expanded'), 'false');
      await page.type('#ffq-input', ' ');
      await page.waitForSelector('#ffq-box[data-state="ready"]');
      const order = (await options(page)).map((o) => o.name);
      const target = order.indexOf('Sweat Pullover Hoodie');
      for (let i = 0; i <= target; i += 1) await page.press('#ffq-input', 'ArrowDown');
      await page.press('#ffq-input', 'Enter');
      /* picked: no confirmation step — the item is looked up straight away (an unapproved record: held, never compared) */
      await page.waitForSelector(HELD);
      assert.strictEqual(await page.isHidden('#ffq-box'), true);
      assert.match(await page.textContent('#ffi-found .ffi-name'), /Sweat Pullover Hoodie/);
      assert.ok(hits.some((h) => /size-recommendation\?chart=https%3A%2F%2Fwww\.uniqlo\.com%2Fus%2Fen%2Fproducts%2FE475378/.test(h)), 'the pick went to the existing link lookup');
      assert.strictEqual(await page.inputValue('#ffi-link'), 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      /* clicking a match picks it too */
      await page.click('#ffi-edit');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffq-input');
      await typeQuery(page, 'oversized hoodie');
      await page.click('#ffq-list .ff-suggest-option >> nth=0');
      await page.waitForFunction(() => /Oversized/.test((document.querySelector('#ffi-found .ffi-name') || {}).textContent || ''));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Or paste a product link opens the existing link box, and Check link still runs the lookup', async () => {
      const page = await openPage();
      await page.click('#ffi-paste-toggle');
      assert.strictEqual(await page.isVisible('#ffi-link'), true);
      assert.strictEqual(await page.isVisible('#ffq-input'), false);
      assert.strictEqual(await page.getAttribute('#ffi-paste-toggle', 'aria-expanded'), 'true');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-link');
      await page.fill('#ffi-link', 'https://www.uniqlo.com/us/en/products/E475377-000/00');
      await page.click('#ffi-link-go');
      await page.waitForSelector(HELD);
      assert.match(await page.textContent('#ffi-found .ffi-name'), /Sweatshirt/);
      /* a link that isn't one: said so, as before */
      await page.click('#ffi-edit');
      await page.fill('#ffi-link', 'not a link');
      await page.click('#ffi-link-go');
      assert.match(await page.textContent('#ffi-link-error'), /full address/);
      /* and back to searching */
      await page.click('#ffi-paste-toggle');
      assert.strictEqual(await page.isVisible('#ffq-input'), true);
      assert.strictEqual(await page.isVisible('#ffi-link'), false);
      /* a link pasted into the search box goes to the link box's own lookup */
      await page.fill('#ffq-input', 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      await page.waitForFunction(() => document.getElementById('ffi-found').dataset.state === 'incomplete' && /Sweat Pullover Hoodie/.test(document.querySelector('#ffi-found .ffi-name').textContent));
      assert.strictEqual(await page.inputValue('#ffi-link'), 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* a page Fynd never fetched: the way on, said without the server's policy words */
    const EXT_SAID = 'Open the product page and tap the Fynd icon in your browser toolbar to try reading its size chart.';
    /* a body-only card's prompt before any size is picked */
    const BODY_PROMPT = 'Tap a size above to see its body measurements.';
    const POINT_REASON = (brand) => `${brand || 'This retailer'} publishes individual body measurements, not chest ranges, so Fynd cannot match your chest to a size automatically.`;
    await test('an item with no garment measurements says a size chart is needed — nothing guessed, nothing compared', async () => {
      const page = await openPage();
      hits.length = 0;
      await typeQuery(page, 'uniqlo merino crew');
      const got = await options(page);
      const i = got.findIndex((o) => o.readiness === 'none');
      assert.ok(i >= 0, JSON.stringify(got));
      assert.strictEqual(got[i].badge, 'Size chart needed — open on store with Fynd extension');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      /* one card, inside the item's card: the page was never fetched (the server's reason kept on the card,
         its policy words not shown), the product's own page to open, and hand entry as one quiet line */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card', (ns) => ns.length), 1);
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-card', 'data-reason'), 'unreviewed');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'We don’t have this product’s size chart yet');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), EXT_SAID);
      assert.ok(!/confirmed|allows|robots|terms|permitted|fetch/i.test(await page.textContent('#ffi-found .ffi-card')), 'no policy words');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-provenance'), 'From Fynd’s list — not verified', 'no stored chart: never “Unverified chart”');
      assert.ok(['unavailable', 'body-only', 'incomplete', 'error'].includes(await page.getAttribute('#ffi-found', 'data-state')));
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true, 'no measurements to compare');
      /* a record holding only a body chart: the same badge, and never compared with a garment. Its link
         carries no product code, so the pick names its record (?record=<id>): the server answers with that
         record's stored body chart, because the link is exactly the record's own */
      await typeQuery(page, 'nike club hoodie');
      const nike = await options(page);
      assert.deepStrictEqual(nike.map((o) => [o.name, o.readiness]), [[require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us').product.name, 'none']], JSON.stringify(nike));
      hits.length = 0;
      await page.click('#ffq-list .ff-suggest-option >> nth=0');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      assert.deepStrictEqual(hits.filter((h) => /chart=/.test(h)), [`/api/size-recommendation?chart=${encodeURIComponent('https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD')}&record=nike-fn3859-club-pullover-fleece-hoodie-us`]);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
      /* FN3859: the full title its record holds (the product page's own, without ". Nike.com"), the
         brand once (never "Nike Nike Club"), the garment outline for its missing photo, and its exact
         stored link: a product page (/t/…), though it carries no style code — that code matters only for
         tying a link to the record (schema.codeIn), never for offering the store page */
      const fn3859 = require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us');
      const FN3859_URL = 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD';
      assert.deepStrictEqual([fn3859.product.name, fn3859.product.code, fn3859.product.pageTitle, fn3859.product.url], ['Nike Club', 'FN3859', 'Nike Club Men' + "'" + 's Pullover Fleece Hoodie. Nike.com', FN3859_URL]);
      assert.strictEqual(require('../api/_sizing/schema').codeIn(new URL(FN3859_URL).pathname, 'Nike', 'FN3859'), false, 'not tied to the record by its link');
      assert.strictEqual(await page.inputValue('#ffq-input'), 'Nike Club');
      assert.strictEqual(await page.$('#ffi-found .ffi-brand'), null);
      assert.strictEqual(await page.textContent('#ffi-found .ffi-name'), 'Nike Club Men' + "'" + 's Pullover Fleece Hoodie');
      /* its kind as the record files it (hoodies); the record names its retailer as its brand (Nike), so the shop isn't said again */
      assert.strictEqual(await page.textContent('#ffi-found .ffi-meta'), 'Hoodie · Style FN3859');
      /* the record's own chart, unverified, its sizes as stored: no garment measurements, nothing to compare */
      /* its chart's source as the record establishes it: Nike's size chart page, which its product page links to */
      assert.strictEqual(await page.textContent('#ffi-found .ffi-provenance'), 'From Nike’s body-size guide');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Nike body-size chart');
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-size-pill', (bs) => bs.map((b) => b.textContent)), Object.keys(fn3859.charts.body.sizes));
      assert.strictEqual(fn3859.charts.garment, undefined);
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-store', 'href'), FN3859_URL);
      assert.strictEqual(await page.$('#ffi-found .ffi-open'), null, 'a stored chart: no product-page button');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-by-hand'), 'Enter measurements manually');
      assert.ok(!(await page.$$eval('#ffi-found a', (as) => as.map((a) => a.href))).some((h) => /^https:\/\/www\.nike\.com\/?$/.test(h)), 'never Nike' + "'" + 's home page');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), [], 'nothing compared');
      /* links given by hand afterwards name no record — not even FN3859's own link, the pick's hint notwithstanding */
      const byHand = async (url) => {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
        await page.fill('#ffi-link', url);
        hits.length = 0;
        await page.press('#ffi-link', 'Enter');
        await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
        return hits.filter((h) => /chart=/.test(h));
      };
      const OTHER = 'https://www.nike.com/t/some-other-hoodie-abc123';
      assert.deepStrictEqual(await byHand(OTHER), [`/api/size-recommendation?chart=${encodeURIComponent(OTHER)}`]);
      assert.deepStrictEqual(await byHand(FN3859_URL), [`/api/size-recommendation?chart=${encodeURIComponent(FN3859_URL)}`]);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'unavailable');
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-card', 'data-reason'), 'unreviewed');
      assert.notStrictEqual(await page.textContent('#ffi-found .ffi-provenance'), 'From Nike’s body-size guide', 'no record: never its source');
      assert.deepStrictEqual(await page.$$('#ffi-found .ffi-size-pill'), [], 'no stored chart carried over');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* ---------- the item's card: who it is, where it came from, and one status card ---------- */
    console.log('\nthe item’s card: its identity, and one status card when no chart can be compared');
    const BRANDS = require('../api/_sizing/brands');
    const catalogued = (code) => BRANDS.browse(BRANDS.get('uniqlo'), { q: code }).products.find((p) => p.code === code);
    const pasteLink = async (page, url) => {
      if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', url);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
    };
    const idOf = (page) => page.$eval('#ffi-found .ffi-id', (n) => ({
      img: n.querySelector('.ffi-media img') ? n.querySelector('.ffi-media img').getAttribute('src') : null,
      loaded: Boolean(n.querySelector('.ffi-media img') && n.querySelector('.ffi-media img').naturalWidth > 0),
      /* no photo: the garment outline, with its kind when known */
      fallback: n.querySelector('.ffi-media.is-empty') ? [Boolean(n.querySelector('.ffi-media svg.ffi-silhouette path')), n.querySelector('.ffi-media-type') ? n.querySelector('.ffi-media-type').textContent : null] : null,
      brand: n.querySelector('.ffi-brand') ? n.querySelector('.ffi-brand').textContent : null,
      name: n.querySelector('.ffi-name').textContent,
      meta: n.querySelector('.ffi-meta') ? n.querySelector('.ffi-meta').textContent : null,
      provenance: [n.querySelector('.ffi-provenance').dataset.provenance, n.querySelector('.ffi-provenance').textContent],
      store: n.querySelector('.ffi-store') ? [n.querySelector('.ffi-store').getAttribute('href'), n.querySelector('.ffi-store').target, n.querySelector('.ffi-store').textContent] : null
    }));

    await test('a pick from Fynd’s list: its catalogue photo, full name, brand, kind, style code, provenance and store link — unapproved and approved records said apart', async () => {
      const page = await openPage();
      /* the catalogue's own photo address, served here (offline) */
      await page.context().route('https://image.uniqlo.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }));
      const hoodie = catalogued('E475378-000');
      assert.ok(/^https:\/\/image\.uniqlo\.com\//.test(hoodie.imageUrl), 'the catalogue holds a photo for it');
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#ffi-found[data-state="incomplete"] .ffi-media img');
      await page.waitForFunction(() => document.querySelector('#ffi-found .ffi-media img').complete);
      const record = require('../api/_sizing/records').byId('uniqlo-e475378-sweat-pullover-hoodie-us');
      assert.deepStrictEqual(await idOf(page), {
        img: hoodie.imageUrl, loaded: true, fallback: null, brand: 'UNIQLO', name: 'Sweat Pullover Hoodie',
        meta: `Hoodie · Style ${record.product.code}`,
        provenance: ['record', 'From UNIQLO’s product page'],
        store: [record.product.url, '_blank', 'View on store'] });
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-store', 'rel'), 'noopener noreferrer');
      /* nothing about the pick is shown under the search box any more: the card says it */
      assert.strictEqual(await page.$('#ffq-picked'), null);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* the same product, approved (in memory only): said to be an approved record */
      await asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
        const again = await openPage();
        await typeQuery(again, 'uniqlo hoodie');
        const j = (await options(again)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
        await again.click(`#ffq-list .ff-suggest-option >> nth=${j}`);
        await again.waitForSelector('#ffi-found[data-state="automatic"]');
        const id = await idOf(again);
        assert.deepStrictEqual(id.provenance, ['approved-record', 'Fynd record — approved']);
        /* its photo didn't load here: the garment's kind instead, never a broken image */
        await again.waitForSelector('#ffi-found .ffi-media.is-empty');
        assert.deepStrictEqual([(await idOf(again)).img, (await idOf(again)).fallback], [null, [true, 'Hoodie']]);
        await again.context().close();
      });
    });

    await test('a pasted link: no list photo (its kind instead) and only the details the answer gives; a link with no record is said to be from the link', async () => {
      const page = await openPage();
      await pasteLink(page, 'https://www.uniqlo.com/us/en/products/E475377-000/00');
      await page.waitForSelector(HELD);
      const id = await idOf(page);
      assert.deepStrictEqual([id.img, id.fallback, id.brand, id.name, id.meta], [null, [true, 'Sweatshirt'], 'UNIQLO', 'Sweatshirt', 'Sweatshirt · Style E475377-000']);
      /* a link pasted: Fynd's record answers it, so the record (not yet approved) is its source */
      assert.deepStrictEqual(id.provenance, ['record', 'From UNIQLO’s product page']);
      assert.deepStrictEqual(id.store, ['https://www.uniqlo.com/us/en/products/E475377-000/00', '_blank', 'View on store']);
      /* a list pick's photo never carries over to another link */
      await page.click('#ffi-edit');
      await pasteLink(page, 'https://www.uniqlo.com/us/en/products/E429066-000/00');
      const other = await idOf(page);
      assert.deepStrictEqual([other.img, other.fallback, other.brand, other.name], [null, [true, null], 'UNIQLO', 'Product name not found']);
      assert.deepStrictEqual(other.provenance, ['link', 'From the link you gave — not verified']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* the lookup's answers for each way a link can fail, in the server's own shape and words */
    const SHOP = 'https://shop.example.com/products';
    /* a Nike record holding only a body chart, its link naming the product (FN3886-010) */
    const nike = require('../api/_sizing/records').byId('nike-fn3886-club-fleece-crew-us');
    const withNote = (r) => Object.assign(r, { note: chart.noteFor(r) });
    const ANSWERS = {
      [`${SHOP}/body-only`]: withNote(chart.fromRecord(nike, null)),
      [`${SHOP}/script-page`]: withNote({ status: 'unavailable', reason: 'needs-script', product: { brand: null, name: 'Plain Hoodie' }, retailer: 'shop.example.com', source: { title: null, url: `${SHOP}/script-page`, kind: 'product-page' }, guides: [], charts: [], sizes: [], verification: 'not-verified' }),
      [`${SHOP}/unlabelled`]: { status: 'ok', product: { brand: 'Example Goods', name: 'Plain Hoodie' }, retailer: 'shop.example.com', source: { title: null, url: `${SHOP}/unlabelled`, kind: 'product-page' }, charts: [{ measures: 'not-stated', unit: 'cm', columns: ['Chest', 'Length'], rows: [{ size: 'S', values: ['50', '68'] }, { size: 'M', values: ['53', '70'] }] }], sizes: ['S', 'M'], verification: 'not-verified' }
    };
    const serveAnswers = (page) => page.route('**/api/size-recommendation?chart=*', (route) => {
      const asked = new URL(route.request().url()).searchParams.get('chart');
      if (asked === `${SHOP}/lookup-fails`) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server"}' });
      return ANSWERS[asked] ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: ANSWERS[asked] }) }) : route.continue();
    });
    const card = (page) => page.$eval('#ffi-found', (box) => ({
      state: box.dataset.state,
      cards: box.querySelectorAll('.ffi-card').length,
      title: box.querySelector('.ffi-card-title') ? box.querySelector('.ffi-card-title').textContent : null,
      reason: box.querySelector('.ffi-card') ? box.querySelector('.ffi-card').dataset.reason : null,
      said: box.querySelector('.ffi-card-reason') ? box.querySelector('.ffi-card-reason').textContent : null,
      why: [...box.querySelectorAll('.ffi-why li')].map((li) => li.textContent),
      open: box.querySelector('.ffi-open') ? box.querySelector('.ffi-open').getAttribute('href') : null,
      openSays: box.querySelector('.ffi-open') ? [box.querySelector('.ffi-open').textContent, box.querySelector('.ffi-open').getAttribute('aria-label')] : null,
      byHand: box.querySelector('.ffi-by-hand') ? box.querySelector('.ffi-by-hand').textContent : null,
      hint: box.querySelector('.ffi-card-hint') ? box.querySelector('.ffi-card-hint').textContent : null
    }));
    /* a body-only card's one line: the brand as the record names it, or "This chart" with none */
    /* in plain words: what the chart is, what it can tell the shopper (a chest lookup, where it publishes ranges), and the way to a comparison */
    const KIND = { hoodies: 'hoodie', sweatshirts: 'sweatshirt', tshirts: 't-shirt' };
    const bodySaid = (brand, garment = 'garment', ranges = true) => `${brand ? `${brand} publishes` : 'This chart gives'} body-size ${ranges ? 'ranges' : 'measurements'}, not exact ${garment} measurements.${ranges ? ' Enter your body-chest measurement to see which size range its chart lists.' : ''} For a garment comparison, paste a chart with actual garment measurements.`;
    const TITLE = 'Size chart not yet captured';
    const HINT = 'Then tap the Fynd icon in your browser toolbar on that page to try reading its size chart.';
    const BY_HAND = 'Enter measurements manually';
    /* with a product page: hand entry as one quiet line under the page's one button */
    const BY_HAND_OR = 'Or enter the garment measurements manually';
    /* a held record's one primary way on: the retailer's own chart, pasted by the shopper */
    const PASTE_RETAILER = 'Paste the retailer’s size chart';
    /* a body chart Fynd holds: hand entry in the card's footer row, beside View full size table */
    const BY_HAND_BODY = 'Enter measurements manually';
    const opens = (site) => [`Open on ${site} ↗`, `Open on ${site} (opens in a new tab)`];

    await test('each way a link can fail has one status card with its own reason: retailer not cleared, a page built by script, a body-only chart, an unlabelled chart, a failed lookup', async () => {
      const page = await openPage();
      await serveAnswers(page);
      const cases = [
        /* never fetched: said plainly, the server's policy reason kept only as the card's data-reason */
        ['https://www.uniqlo.com/us/en/products/E429066-000/00', { state: 'unavailable', reason: 'unreviewed', title: 'We don’t have this product’s size chart yet', said: EXT_SAID, why: [], open: 'https://www.uniqlo.com/us/en/products/E429066-000/00', openSays: opens('Uniqlo.com'), hint: null }],
        [`${SHOP}/script-page`, { state: 'unavailable', reason: 'needs-script', said: 'This page builds its content with JavaScript after it loads, which Fynd doesn’t run, so no size table was in what it received.', why: [], open: `${SHOP}/script-page` }],
        /* a body chart Fynd holds: no product-page button, no extension step; one quiet hand-entry line */
        [`${SHOP}/body-only`, { state: 'body-only', reason: 'body-only', title: `${nike.brand} body-size chart`, said: bodySaid(nike.brand, KIND[nike.category]), why: [], open: null, openSays: null, byHand: BY_HAND_BODY, hint: null }],
        [`${SHOP}/unlabelled`, { state: 'incomplete', reason: 'incomplete', title: 'Size chart found, but it can’t be read reliably', said: 'Fynd found a chart for this product, but can’t read it reliably enough to compare:', why: ['The page’s chart doesn’t say whether it measures the garment or the body.'], open: `${SHOP}/unlabelled` }],
        [`${SHOP}/lookup-fails`, { state: 'error', reason: 'lookup-failed', said: 'Fynd couldn’t look up this link just now. Try again in a moment.', why: [], open: `${SHOP}/lookup-fails` }]
      ];
      for (const [url, want] of cases) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, url);
        assert.deepStrictEqual(await card(page), Object.assign({ cards: 1, title: TITLE, openSays: opens('Shop.example.com'), byHand: BY_HAND_OR, hint: HINT }, want), url);
        /* one primary action at most: the product's own page */
        assert.ok((await page.$$eval('#ffi-found .ffi-card .btn-primary', (ns) => ns.length)) <= 1, url);
        /* said once: no second helper in the card, and only a pointer to it above Compare */
        const text = await page.textContent('#ff-form');
        assert.ok(!/Use the Fynd extension on the product page|enter one size by hand|Fynd won’t guess/.test(text), url);
        assert.strictEqual(await page.textContent('#ff-submit-note'), 'The item can’t be compared yet: its card above says why.');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        /* one way to enter the measurements by hand: the card's button, not the form's own toggle as well */
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-by-hand, #ff-manual > summary', (ns) => ns.filter((n) => n.offsetParent !== null).map((n) => n.textContent.trim())), [want.byHand || BY_HAND_OR], url);
      }
      /* the body-only chart is the brand's, but never shown as the garment's: nothing compared */
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body-only item shows its own stored body chart on request (Nike IH1121, FN3859): View full size table opens the very table the lookup returned, labelled body measurements, Hide full size table closes it, a redraw keeps it, nothing is fetched again or compared', async () => {
      const page = await openPage();
      const records = require('../api/_sizing/records');
      /* the server's own answers for two records holding only a body chart, served for made-up links */
      const BODY = {
        [`${SHOP}/ih1121`]: records.byId('nike-ih1121-premium-essentials-tshirt-us'),
        [`${SHOP}/fn3859`]: records.byId('nike-fn3859-club-pullover-fleece-hoodie-us')
      };
      const answers = Object.fromEntries(Object.entries(BODY).map(([u, r]) => [u, withNote(chart.fromRecord(r, null))]));
      const asked = [];
      await page.route('**/api/size-recommendation?chart=*', (route) => {
        const u = new URL(route.request().url()).searchParams.get('chart');
        asked.push(u);
        return answers[u] ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answers[u] }) }) : route.continue();
      });
      hits.length = 0;
      const viewer = () => page.evaluate(() => {
        const b = document.getElementById('ffi-body-chart-toggle');
        const r = document.getElementById('ffi-body-chart');
        const t = r && r.querySelector('table');
        return {
          button: b ? [b.tagName, b.type, b.textContent, b.getAttribute('aria-expanded'), b.getAttribute('aria-controls')] : null,
          hidden: r ? r.hidden : null,
          label: r ? r.getAttribute('aria-label') : null,
          name: r && r.querySelector('.size-chart-name') ? r.querySelector('.size-chart-name').textContent : null,
          kind: r && r.querySelector('.size-chart-kind') ? r.querySelector('.size-chart-kind').textContent : null,
          unit: r && r.querySelector('.size-chart-unit') ? r.querySelector('.size-chart-unit').textContent : null,
          note: r && r.querySelector('.ffi-body-chart-note') ? r.querySelector('.ffi-body-chart-note').textContent : null,
          head: t ? [...t.querySelectorAll('thead th')].map((x) => x.textContent) : null,
          rows: t ? [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((x) => x.textContent)) : null
        };
      });
      for (const [url, record] of Object.entries(BODY)) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, url);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only', url);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Nike body-size chart', url);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), bodySaid('Nike', KIND[record.category]), url);
        /* the chart the lookup returned is the record's body chart, as published: its heading, unit and rows */
        const body = answers[url].charts;
        assert.deepStrictEqual(body.map((c) => [c.measures, c.unit]), [['body', 'in']], url);
        const published = record.charts.body;
        assert.deepStrictEqual(body[0].rows.map((r) => r.size), Object.keys(published.sizes), url);
        /* closed at first: a real button, saying what it does */
        assert.deepStrictEqual(await viewer(), { button: ['BUTTON', 'button', 'View full size table', 'false', 'ffi-body-chart'], hidden: true, label: 'Body measurements', name: null, kind: null, unit: null, note: null, head: null, rows: null }, url);
        await page.click('#ffi-body-chart-toggle');
        const open = await viewer();
        assert.deepStrictEqual(open.button, ['BUTTON', 'button', 'Hide full size table', 'true', 'ffi-body-chart'], url);
        assert.strictEqual(open.hidden, false);
        assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-body-chart-toggle', 'focus stays on the button');
        /* the stored table itself: its own column heading, every size row, each value as published */
        assert.deepStrictEqual(open.head, ['Size'].concat(body[0].columns), url);
        assert.deepStrictEqual(open.rows, body[0].rows.map((r) => [r.size].concat(r.values.map((v) => v || '—'))), url);
        assert.deepStrictEqual(open.head.slice(1), [published.dimensions.chest.label], 'the record’s own heading');
        /* named body measurements, in its own unit, never the garment's — and, the record not yet checked, pending review */
        assert.strictEqual(open.name, 'Body measurementsPending review');
        assert.strictEqual(await page.textContent('#ffi-body-chart .size-chart-name .size-chart-pending'), 'Pending review');
        assert.match(open.kind, /^Body measurements — the body each size fits, not the garment/);
        assert.strictEqual(open.unit, 'Units: inches, as published');
        /* the card's one sentence says why it can't be compared: no second, longer note inside the chart */
        assert.strictEqual(open.note, null);
        /* an ordinary redraw keeps it open: Edit redraws the card (shown for the first item; it leaves
           the link box open, so the second item is drawn without it) */
        if (url === `${SHOP}/ih1121`) {
          await page.click('#ffi-edit');
          assert.deepStrictEqual((await viewer()).button.slice(2, 4), ['Hide full size table', 'true'], 'kept across a redraw');
          assert.deepStrictEqual((await viewer()).rows, open.rows);
        }
        await page.click('#ffi-body-chart-toggle');
        assert.deepStrictEqual(await viewer(), { button: ['BUTTON', 'button', 'View full size table', 'false', 'ffi-body-chart'], hidden: true, label: 'Body measurements', name: null, kind: null, unit: null, note: null, head: null, rows: null }, `${url}: closed again`);
        /* still never comparable: no source, not ready, no Compare on the card; hand entry still offered */
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card button', (bs) => bs.map((b) => b.textContent)), ['Show my size range', 'Paste garment size chart', 'View full size table', BY_HAND_BODY]);
      }
      /* one lookup per link: opening the chart fetched nothing */
      assert.deepStrictEqual(asked, Object.keys(BODY));
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      /* the hand entry still opens, and the viewer does not get in its way */
      await page.click('#ffi-found .ffi-by-hand');
      assert.strictEqual(await page.evaluate(() => document.getElementById('ff-manual').open), true);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a shop’s home page is never offered as the product: no View on store, no Open product page — hand entry is the way on', async () => {
      const page = await openPage();
      for (const home of ['https://www.nike.com/', 'https://www.uniqlo.com/us/en/']) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, home);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'We don’t have this product’s size chart yet', home);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'Enter the garment’s measurements manually to compare it.', home);
        assert.deepStrictEqual([await page.$('#ffi-found .ffi-store'), await page.$('#ffi-found .ffi-open'), await page.$('#ffi-found .ffi-card-hint')], [null, null, null], home);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-by-hand.btn-primary'), BY_HAND, home);
        assert.ok(await page.$('#ffi-found .ffi-media.is-empty svg.ffi-silhouette'), home);
      }
      /* while a product page on the same shop, FN3859's exact link (no style code in it), is offered as itself.
         Pasted by hand it names no record (no ?record=): looked up by its link alone, as before — never fetched */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      hits.length = 0;
      await pasteLink(page, 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD');
      assert.ok(hits.some((h) => /chart=/.test(h)) && !hits.some((h) => /record=/.test(h)), JSON.stringify(hits));
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'unavailable');
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-card', 'data-reason'), 'unreviewed');
      assert.deepStrictEqual([await page.getAttribute('#ffi-found .ffi-store', 'href'), await page.getAttribute('#ffi-found .ffi-open', 'href')],
        ['https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD', 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD']);
      assert.deepStrictEqual(await card(page).then((c) => [c.title, c.said, c.openSays, c.byHand, c.hint]), ['We don’t have this product’s size chart yet', EXT_SAID, opens('Nike.com'), BY_HAND_OR, null]);
      assert.notStrictEqual(await page.textContent('#ffi-found .ffi-provenance'), 'Unverified chart');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the card’s two actions: Open product page opens the product’s own page in a new tab; Enter measurements manually opens the existing hand entry', async () => {
      const page = await openPage();
      await page.context().route('https://www.uniqlo.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Store page</title>' }));
      await typeQuery(page, 'uniqlo merino crew');
      const i = (await options(page)).findIndex((o) => o.readiness === 'none');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-open', 'target'), '_blank');
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-open', 'rel'), 'noopener noreferrer');
      const [store] = await Promise.all([page.context().waitForEvent('page'), page.click('#ffi-found .ffi-open')]);
      await store.waitForLoadState('domcontentloaded');
      assert.strictEqual(store.url(), 'https://www.uniqlo.com/us/en/products/E429066-000/00');
      await store.close();
      /* the shopper's own numbers instead: the existing hand entry, opened and ready to type in */
      assert.strictEqual(await page.evaluate(() => document.getElementById('ff-manual').open), false);
      await page.click('#ffi-found .ffi-by-hand');
      assert.strictEqual(await page.evaluate(() => document.getElementById('ff-manual').open), true);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffc-size');
      /* open: the form's own heading is the one hand-entry control left, the card's button gone */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-by-hand, #ff-manual > summary', (ns) => ns.filter((n) => n.offsetParent !== null).map((n) => n.textContent.trim())), ['Enter its measurements yourself']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body-only card, warmly said and never compared: the shopper’s garment named at the top, where its chart came from with its help, each size a pressable pill showing only the brand’s published body values in their own unit, the product page and the extension in one callout, no feedback button — at desktop and phone widths, by keyboard', async () => {
      const records = require('../api/_sizing/records');
      const ih = records.byId('nike-ih1121-premium-essentials-tshirt-us');
      const url = `${SHOP}/ih1121-pills`;
      const answer = withNote(chart.fromRecord(ih, null));
      /* one size's cell left empty: never shown, never filled in */
      const gap = JSON.parse(JSON.stringify(answer));
      gap.charts.find((c) => c.measures === 'body').rows.find((r) => r.size === 'XS').values = gap.charts.find((c) => c.measures === 'body').rows.find((r) => r.size === 'XS').values.map(() => '');
      const gapUrl = `${SHOP}/ih1121-gap`;
      for (const viewport of [null, { width: 375, height: 812 }]) {
        const page = await openPage(viewport);
        await page.route('**/api/size-recommendation?chart=*', (route) => {
          const u = new URL(route.request().url()).searchParams.get('chart');
          const a = u === url ? answer : u === gapUrl ? gap : null;
          return a ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: a }) }) : route.continue();
        });
        hits.length = 0;
        /* the shopper's own garment first, by hand */
        await page.waitForSelector('#ff-reference .ffr-form #ffr-manual-link');
        await page.click('#ffr-manual-link');
        await page.selectOption('#ffr-type', 'hoodies');
        await page.selectOption('#ffr-size', 'M');
        await page.check('input[name="ff-unit"][value="cm"]');
        for (const [k, v] of Object.entries({ chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 })) await page.fill(`#ffr-m-${k}`, String(v));
        await page.click('#ffr-use');
        await page.waitForSelector('.ff-ref--visit');
        await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); });
        await pasteLink(page, url);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
        const changesAfterLookup = await page.evaluate(() => window.itemChanges);

        /* 8: the shopper's garment, named at the very top of the item's card */
        assert.deepStrictEqual(await page.$eval('#ffi-found', (b) => [b.firstElementChild.className, b.firstElementChild.querySelector('.ffi-ref-label').textContent, b.firstElementChild.textContent]),
          ['ffi-ref', 'Your hoodie', 'Your hoodiesize M']);

        /* 1: where its chart came from (Nike's size chart page), what that means behind an info button; the status itself unchanged */
        assert.deepStrictEqual(await idOf(page).then((i) => i.provenance), ['record', 'From Nike’s body-size guide']);
        assert.strictEqual(answer.verification, 'unverified');
        const help = () => page.$eval('#ffi-found', (b) => {
          const btn = b.querySelector('.ffi-id-line .ff-info');
          const p = document.getElementById(btn.getAttribute('aria-controls'));
          return [btn.getAttribute('aria-label'), btn.getAttribute('aria-expanded'), p.hidden, p.textContent, b.querySelector('.ffi-provenance').getAttribute('aria-describedby') === p.id];
        });
        const HELP = 'Stored by Fynd, but not independently checked against the brand’s source. This does not mean the chart is approved for comparison.';
        assert.deepStrictEqual(await help(), ['About these stored measurements', 'false', true, HELP, true]);
        await page.focus('#ffi-found .ffi-id-line .ff-info');
        await page.keyboard.press('Enter');
        assert.deepStrictEqual(await help(), ['About these stored measurements', 'true', false, HELP, true]);
        await page.keyboard.press('Escape');
        assert.deepStrictEqual((await help()).slice(1, 3), ['false', true]);

        /* 2: brand-aware words */
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Nike body-size chart');
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), bodySaid('Nike', 't-shirt'));
        /* said exactly once on the card: no second explanation in the panel, the chart or the footer */
        const onceSaid = async () => (await page.textContent('#ffi-found')).split('not exact t-shirt measurements').length - 1;
        assert.strictEqual(await onceSaid(), 1);

        /* 3: every size a pill; each shows exactly its own published row, in the chart's unit */
        const body = answer.charts.find((c) => c.measures === 'body');
        const pills = () => page.$$eval('#ffi-found .ffi-size-pill', (bs) => bs.map((b) => [b.tagName, b.type, b.textContent, b.getAttribute('aria-pressed')]));
        assert.deepStrictEqual(await pills(), body.rows.map((r) => ['BUTTON', 'button', r.size, 'false']));
        assert.strictEqual(await page.textContent('#ffi-body-size'), BODY_PROMPT);
        const shown = () => page.$eval('#ffi-body-size', (p) => ({
          label: p.querySelector('.ffi-body-size-label') ? p.querySelector('.ffi-body-size-label').textContent : null,
          readout: p.querySelector('.ffi-body-size-readout') ? p.querySelector('.ffi-body-size-readout').textContent : null,
          bold: p.querySelector('.ffi-body-size-readout') ? Number(getComputedStyle(p.querySelector('.ffi-body-size-readout')).fontWeight) : null,
          caps: p.querySelector('.ffi-body-size-label') ? getComputedStyle(p.querySelector('.ffi-body-size-label')).textTransform : null,
          text: p.textContent
        }));
        assert.deepStrictEqual(body.dims, ['chest']);
        assert.strictEqual(body.unit, 'in');
        for (const row of body.rows) {
          await page.click(`#ffi-found .ffi-size-pill[data-size="${row.size}"]`);
          const s = await shown();
          /* the chart's own range and unit, in one plain, prominent sentence: "Size L — Nike’s chart lists this size for a body chest of 41–44 in." */
          assert.strictEqual(s.readout, `Size ${row.size} — Nike’s chart lists this size for a body chest of ${row.values[0].trim().replace(/\s*-\s*/, '–')} in.`, row.size);
          assert.deepStrictEqual([s.label, s.caps], ['Body measurement', 'uppercase']);
          assert.ok(s.bold >= 700, `bold readout: ${s.bold}`);
          assert.strictEqual(s.text, `Body measurement${s.readout}`, 'nothing else in the panel');
          /* 6: no method made up, never called a garment measurement or a fit */
          assert.ok(!/armpit|pit to pit|flat|all the way around|circumference|garment/i.test(s.text), s.text);
          assert.strictEqual(await onceSaid(), 1, row.size);
          assert.ok(!/recommend|will fit|best fit|your size/i.test(s.text), s.text);
          assert.deepStrictEqual((await pills()).filter((p) => p[3] === 'true').map((p) => p[2]), [row.size], 'one size pressed');
          assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.size), row.size, 'focus stays on the pill');
        }
        /* by keyboard: Tab back to a pill, Space presses it */
        await page.keyboard.press('Shift+Tab');
        const before = await page.evaluate(() => document.activeElement.dataset.size);
        await page.keyboard.press('Space');
        assert.ok((await shown()).readout.startsWith(`Size ${before} — Nike’s chart lists this size for a body chest of `));
        /* the pill pressed again lets it go */
        await page.keyboard.press('Space');
        assert.deepStrictEqual((await pills()).filter((p) => p[3] === 'true'), []);
        assert.strictEqual(await page.textContent('#ffi-body-size'), BODY_PROMPT);

        /* 4: information only — no item change, no source, never ready, nothing asked of the engine, no verdict */
        assert.strictEqual(await page.evaluate(() => window.itemChanges), changesAfterLookup, 'picking sizes fired no item change');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
        assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
        assert.strictEqual(await page.isHidden('#fit-result'), true);
        assert.deepStrictEqual(await page.$$('#ffi-found .ff-verdict, #ffi-found .fit-bar, #ffi-found [data-verdict]'), []);

        /* 9: a body chart Fynd holds: no product-page button or extension step — one footer row, last in the card:
           Paste garment size chart the one primary action, then View full size table and hand entry; the store link stays on the identity */
        assert.deepStrictEqual(await page.$$('#ffi-found .ffi-open, #ffi-found .ffi-card-hint, #ffi-found .ffi-card-alt, #ffi-found .ffi-card-paste'), []);
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card .btn-primary', (bs) => bs.map((b) => b.textContent)), ['Paste garment size chart']);
        assert.strictEqual(await page.getAttribute('#ffi-found .ffi-store', 'href'), ih.product.url);
        assert.deepStrictEqual(await page.$eval('#ffi-found .ffi-card', (c) => {
          const row = c.lastElementChild;
          return [row.className, [...row.children].map((n) => [n.tagName, n.id || null, n.className, n.textContent])];
        }), ['ffi-card-actions ffi-body-actions', [
          ['BUTTON', null, 'btn btn-primary ffi-paste-chart', 'Paste garment size chart'],
          ['BUTTON', 'ffi-body-chart-toggle', 'btn btn-secondary ffi-body-chart-toggle', 'View full size table'],
          ['BUTTON', null, 'btn btn-secondary ffi-by-hand', 'Enter measurements manually']]]);
        /* the primary on its own row, the two secondary side by side beneath it where there is room; all stacked on a phone */
        const tops = await page.$$eval('#ffi-found .ffi-body-actions > .btn', (bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top)));
        assert.ok(tops[0] < tops[1] && (viewport ? tops[1] < tops[2] : tops[1] === tops[2]), `footer layout: ${tops}`);
        /* 10: no feedback or "ask the team" action anywhere on the card */
        assert.deepStrictEqual(await page.$$eval('#ffi-found button, #ffi-found a', (ns) => ns.map((n) => n.textContent).filter((t) => /ask|team|request|feedback|suggest/i.test(t))), []);
        /* 11: nothing wider than the card, every control reachable */
        const fit = await page.$eval('#ffi-found', (b) => {
          const right = b.getBoundingClientRect().left + b.clientLeft + b.clientWidth;
          const over = [...b.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > right + 1).slice(0, 5).map((n) => `${n.tagName.toLowerCase()}.${n.className} (${Math.round(n.getBoundingClientRect().width)}px)`);
          return { scrollWidth: b.scrollWidth, clientWidth: b.clientWidth, over, viewport: `${innerWidth}×${innerHeight}` };
        });
        assert.ok(fit.scrollWidth <= fit.clientWidth + 1, `no sideways scroll: ${JSON.stringify(fit)}`);
        assert.ok(await page.$$eval('#ffi-found .ffi-size-pill', (bs) => bs.every((b) => b.getBoundingClientRect().height >= 36 && b.tabIndex === 0)));

        /* 5: a size whose cells the chart leaves empty: not a pill, nothing shown for it */
        await page.click('#ffi-edit');
        await pasteLink(page, gapUrl);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
        assert.strictEqual(await page.$('#ffi-found .ffi-size-pill[data-size="XS"]'), null);
        assert.ok((await page.$$eval('#ffi-found .ffi-body-sizes li', (ls) => ls.map((l) => l.textContent))).includes('XS'), 'still listed, as a size, not a button');
        assert.ok(!(await page.textContent('#ffi-body-size')).includes('XS'));
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('a body-only card’s chest lookup: the inline input when no body chest is saved; only the chart’s published ranges, in inches or centimetres; one size marked only when unambiguous; overlaps, out-of-range and single-value charts never pick one; Paste garment size chart is the primary action and opens the existing paste box — information only, never compared', async () => {
      const records = require('../api/_sizing/records');
      const fn = records.byId('nike-fn3859-club-pullover-fleece-hoodie-us');
      const ck = records.byId('carhartt-k121-loose-fit-midweight-hoodie-us');
      const answer = withNote(chart.fromRecord(fn, null));
      const broken = JSON.parse(JSON.stringify(answer));
      broken.charts.find((c) => c.measures === 'body').rows.find((r) => r.size === 'M').values = ['see size guide'];
      const SERVED = { [`${SHOP}/chest-fn3859`]: answer, [`${SHOP}/chest-carhartt`]: withNote(chart.fromRecord(ck, null)), [`${SHOP}/chest-broken`]: broken };
      const page = await openPage();
      await page.route('**/api/size-recommendation?chart=*', (route) => {
        const a = SERVED[new URL(route.request().url()).searchParams.get('chart')];
        return a ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: a }) }) : route.continue();
      });
      hits.length = 0;
      await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); });
      await pasteLink(page, `${SHOP}/chest-fn3859`);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
      const changes = await page.evaluate(() => window.itemChanges);
      /* plain words, said once: body-size ranges, not the hoodie's own measurements, and the way to a comparison */
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'Nike publishes body-size ranges, not exact hoodie measurements. Enter your body-chest measurement to see which size range its chart lists. For a garment comparison, paste a chart with actual garment measurements.');
      /* no body chest saved: the inline input, its unit chosen explicitly (never defaulted), no result yet */
      assert.strictEqual(await page.isVisible('#ffi-body-chest'), true);
      assert.strictEqual(await page.textContent('label[for="ffi-body-chest"]'), 'Your body chest');
      assert.deepStrictEqual(await page.$$eval('#ffi-body-chest-unit option', (os) => os.map((o) => [o.value, o.selected])), [['', true], ['in', false], ['cm', false]]);
      assert.strictEqual(await page.$('#ffi-body-match'), null);
      /* the paste box stays collapsed until asked for */
      assert.strictEqual(await page.isHidden('#ffi-chart-paste'), true);
      /* the CTA row: one primary, styled as the page's primary button; two secondary; no second paste or extension line */
      const cta = await page.$$eval('#ffi-found .ffi-body-actions > .btn', (bs) => bs.map((b) => [b.className, b.textContent, getComputedStyle(b).backgroundColor, b.getBoundingClientRect().height >= 44]));
      assert.deepStrictEqual(cta.map((x) => [x[0], x[1], x[3]]), [['btn btn-primary ffi-paste-chart', 'Paste garment size chart', true], ['btn btn-secondary ffi-body-chart-toggle', 'View full size table', true], ['btn btn-secondary ffi-by-hand', 'Enter measurements manually', true]]);
      assert.notStrictEqual(cta[0][2], cta[1][2], 'the primary looks primary');
      const cardText = await page.textContent('#ffi-found .ffi-card');
      assert.strictEqual(cardText.split(/paste/i).length - 1, 2, 'paste said in the reason and on its one button only');
      assert.ok(!/extension|tap the Fynd icon/i.test(cardText));

      const ask = async (value, unit) => {
        if (await page.$('#ffi-body-chest-change')) await page.click('#ffi-body-chest-change');
        await page.fill('#ffi-body-chest', value);
        await page.selectOption('#ffi-body-chest-unit', unit);
        await page.click('.ffi-body-chest-go');
      };
      const result = () => page.evaluate(() => {
        const r = document.getElementById('ffi-body-match');
        return r ? { match: r.dataset.match, text: r.textContent, note: document.querySelector('.ffi-body-match-note').textContent,
          marked: [...document.querySelectorAll('#ffi-found .ffi-size-pill.is-match')].map((b) => b.dataset.size),
          pressed: [...document.querySelectorAll('#ffi-found .ffi-size-pill[aria-pressed="true"]')].map((b) => b.dataset.size) } : null;
      });
      /* no unit: refused, nothing guessed */
      await page.fill('#ffi-body-chest', '42');
      await page.click('.ffi-body-chest-go');
      assert.strictEqual(await page.textContent('#ffi-body-chest-error'), 'Choose inches or centimetres.');
      assert.strictEqual(await result(), null);
      /* 42 in: Nike's L range, the one size marked (not pressed), its source named, never called a garment comparison */
      await ask('42', 'in');
      const SOURCE_NOTE = 'Body-chart size indication from Nike’s body-size chart (“Gender Neutral (Men\'s Based) Size Chart, Chest/Bust (in)”) — not a garment comparison, and not a promise of how this hoodie will fit.';
      assert.deepStrictEqual(await result(), { match: 'one', text: 'Your chest (42 in) matches Nike’s published L body-size range: 41–44 in.', note: SOURCE_NOTE, marked: ['L'], pressed: [] });
      assert.strictEqual(await page.textContent('.ffi-body-chest-line'), 'Your body chest: 42 in · entered here, not saved Change');
      assert.strictEqual(fn.charts.body.sizes.L.chest.text, '41 - 44', 'the published range itself');
      /* the indication leads, labelled as such; its working is folded beneath one disclosure */
      assert.strictEqual(await page.textContent('#ffi-body-result'), 'Body-chart size indication: L');
      const lookupOrder = await page.$$eval('#ffi-body-lookup > *', (ns) => ns.map((n) => n.id || n.className));
      assert.deepStrictEqual(lookupOrder, ['ffi-body-result', 'ffi-body-match', 'ffi-body-match-note', 'ffi-body-chest-line', 'ffi-body-how']);
      assert.strictEqual(await page.$eval('#ffi-body-how', (d) => d.open), false, 'collapsed on load');
      assert.strictEqual(await page.textContent('#ffi-body-how > summary'), 'How Fynd calculated this');
      assert.strictEqual(await page.isVisible('#ffi-body-how .ffi-how-ranges'), false);
      await page.focus('#ffi-body-how > summary');
      await page.keyboard.press('Enter');
      assert.strictEqual(await page.$eval('#ffi-body-how', (d) => d.open), true, 'opens from the keyboard');
      const how = await page.textContent('#ffi-body-how');
      assert.ok(how.includes('Your body chest: 42 in (entered here).'));
      assert.ok(how.includes('L: 41–44 in — includes your chest'));
      assert.ok(how.includes('inside exactly one published range'));
      assert.ok(!/[−+]\d|difference of|ease|Recommended/.test(how), 'no garment deltas, ease or recommendation');
      assert.deepStrictEqual(await page.$$eval('#ffi-body-how .ffi-how-ranges li.is-match', (ls) => ls.map((l) => l.dataset.size)), ['L']);
      await page.keyboard.press('Space');
      assert.strictEqual(await page.$eval('#ffi-body-how', (d) => d.open), false, 'closes again');
      /* centimetres: 106 cm is 41.7 in, read as such — L */
      await ask('106', 'cm');
      assert.deepStrictEqual((await result()).text, 'Your chest (106 cm, about 41.7 in) matches Nike’s published L body-size range: 41–44 in.');
      /* 44 in sits on L's and XL's shared boundary: both said, neither marked */
      await ask('44', 'in');
      const both = await result();
      assert.deepStrictEqual([both.match, both.text, both.marked], ['several', 'Your chest (44 in) is within Nike’s published ranges for L (41–44 in) and XL (44–48.5 in). The chart doesn’t point to one size.', []]);
      assert.strictEqual(await page.textContent('#ffi-body-result'), 'Body-chart size indication: L or XL', 'every matching size, none picked');
      assert.ok((await page.textContent('#ffi-body-how')).includes('more than one published range'));
      /* beyond the chart: no size, nothing extrapolated */
      await ask('65', 'in');
      const out = await result();
      assert.deepStrictEqual([out.match, out.text, out.marked], ['none', 'Your chest (65 in) isn’t within any of Nike’s published body-size ranges, which run from XXS (28.5–31.5 in) to 4XL (58–63 in). Fynd doesn’t extend the chart.', []]);
      assert.strictEqual(await page.textContent('#ffi-body-result'), 'No size on this chart lists your chest');
      assert.strictEqual(await page.$('#ffi-body-result strong'), null, 'no size named');
      /* an implausible number for its unit: refused, the last result not shown as this one's */
      await page.click('#ffi-body-chest-change');
      await page.fill('#ffi-body-chest', '106');
      await page.selectOption('#ffi-body-chest-unit', 'in');
      await page.click('.ffi-body-chest-go');
      assert.ok(/isn’t a body chest Fynd can use in inches/.test(await page.textContent('#ffi-body-chest-error')));
      await page.click('.ffi-body-chest-cancel');
      /* a pill: its actual published range, in plain words */
      await page.click('#ffi-found .ffi-size-pill[data-size="L"]');
      assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-readout'), 'Size L — Nike’s chart lists this size for a body chest of 41–44 in.');
      assert.ok(!/error|invalid|INSUFFICIENT|NO_MATCH|engine/i.test(await page.textContent('#ffi-found')), 'no engine words for a size table');
      /* Paste garment size chart: the existing paste box, opened empty and focused */
      await page.click('#ffi-found .ffi-paste-chart');
      assert.deepStrictEqual([await page.isVisible('#ffi-chart-paste'), await page.evaluate(() => document.activeElement.id), await page.inputValue('#ffi-chart-text')], [true, 'ffi-chart-text', '']);
      assert.strictEqual(await page.$$eval('#ffi-chart-paste', (ns) => ns.length), 1, 'one paste box');
      /* information only: no item change, no source, never ready, nothing compared, no verdict */
      assert.strictEqual(await page.evaluate(() => window.itemChanges), changes);
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
      await page.waitForTimeout(150);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      assert.strictEqual(await page.isHidden('#fit-result'), true);

      /* a saved body chest (the fit profile's own measurements.chest), used as saved — and a garment's flat chest never mistaken for it */
      await page.reload();
      await page.route('**/api/size-recommendation?chart=*', (route) => {
        const a = SERVED[new URL(route.request().url()).searchParams.get('chart')];
        return a ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: a }) }) : route.continue();
      });
      await page.waitForFunction(() => window.FindFitReference && window.FindFitItem);
      const profile = (p) => page.evaluate((p) => { window.FindFitReference.savedProfile = () => p; document.dispatchEvent(new CustomEvent('fynd:reference-change', { detail: { by: 'page' } })); }, p);
      await profile({ measurements: { unit: null, chest: null }, garments: { hoodies: { anchor: { measurements: { unit: 'in', chestWidth: 22 } } } } });
      await pasteLink(page, `${SHOP}/chest-fn3859`);
      assert.strictEqual(await page.isVisible('#ffi-body-chest'), true, 'a garment’s flat chest is not a body chest');
      assert.strictEqual(await page.inputValue('#ffi-body-chest'), '');
      await profile({ measurements: { unit: 'in', chest: 42, height: null }, garments: {} });
      assert.strictEqual(await page.$('#ffi-body-chest'), null);
      assert.strictEqual(await page.textContent('.ffi-body-chest-line'), 'Your body chest: 42 in · from your fit profile Change');
      assert.deepStrictEqual([(await result()).match, (await result()).marked], ['one', ['L']]);
      /* Change: the saved value shown to edit; what is typed is used here only, the profile untouched */
      await page.click('#ffi-body-chest-change');
      assert.deepStrictEqual([await page.inputValue('#ffi-body-chest'), await page.inputValue('#ffi-body-chest-unit')], ['42', 'in']);
      assert.ok(/not saved to your fit profile/.test(await page.textContent('.ffi-body-chest-hint')));

      /* single chest values (Carhartt): shown on a pill, never matched — no input */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/chest-carhartt`);
      assert.strictEqual(await page.$('#ffi-body-chest'), null);
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), POINT_REASON('Carhartt'));
      assert.deepStrictEqual(await page.$$('#ffi-found .ffi-size-pill.is-match, #ffi-body-match, #ffi-body-result, #ffi-body-how'), []);
      await page.click('#ffi-found .ffi-size-pill[data-size="M"]');
      assert.deepStrictEqual(await page.$$eval('#ffi-body-size .ffi-body-point', (ps) => ps.map((p) => p.textContent)), ['Selected chart size: M', 'Published body chest: 40 in']);
      /* a malformed range: no lookup, no recommendation */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/chest-broken`);
      assert.deepStrictEqual(await page.$$('#ffi-body-lookup, #ffi-body-chest, #ffi-body-match, #ffi-found .ffi-size-pill.is-match'), []);
      assert.ok(!/Enter your body-chest/.test(await page.textContent('#ffi-found .ffi-card-reason')));
      await page.waitForTimeout(150);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a point-only body chart (Carhartt K124): the selected size and its own published body chest, one sentence, one collapsed "How Fynd reads this chart" holding the whole table — never a recommendation, never a chest match, even with a body chest saved', async () => {
      const records = require('../api/_sizing/records');
      const k124 = records.byId('carhartt-k124-loose-fit-midweight-crewneck-us');
      const answer = withNote(chart.fromRecord(k124, null));
      const body = answer.charts.find((c) => c.measures === 'body');
      assert.deepStrictEqual([body.unit, body.columns, body.dims], ['in', ['Chest'], ['chest']], 'K124 publishes one chest column in inches');
      const page = await openPage();
      await page.route('**/api/size-recommendation?chart=*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answer }) }));
      await page.waitForFunction(() => window.FindFitReference && window.FindFitItem);
      /* a body chest saved in the fit profile: a point chart still never matches it */
      await page.evaluate(() => {
        window.FindFitReference.savedProfile = () => ({ measurements: { unit: 'in', chest: 44, height: null }, garments: {} });
        window.itemChanges = 0;
        document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; });
      });
      hits.length = 0;
      await pasteLink(page, `${SHOP}/k124`);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
      const changes = await page.evaluate(() => window.itemChanges);

      /* the one explanatory sentence, and nothing else on the default card says the limitation again */
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), POINT_REASON('Carhartt'));
      const said = () => page.$$eval('#ffi-found p, #ffi-found li', (ns) => ns.filter((n) => n.checkVisibility() && /\b(ranges?|match|comparison|recommend\w*|not of the finished)\b/i.test(n.textContent)).map((n) => n.textContent));
      assert.deepStrictEqual(await said(), [POINT_REASON('Carhartt')]);
      /* no chest input, no result, no match marked, no "calculated" */
      assert.deepStrictEqual(await page.$$('#ffi-body-chest, #ffi-body-result, #ffi-body-match, #ffi-body-how, #ffi-found .ffi-size-pill.is-match'), []);
      assert.ok(!(await page.textContent('#ffi-found')).includes('How Fynd calculated this'));

      /* one disclosure, collapsed */
      assert.strictEqual(await page.$$eval('#ffi-found details.ffi-how', (ds) => ds.length), 1);
      assert.strictEqual(await page.textContent('#ffi-body-read > summary'), 'How Fynd reads this chart');
      assert.strictEqual(await page.$eval('#ffi-body-read', (d) => d.open), false, 'collapsed on load');
      assert.strictEqual(await page.isVisible('#ffi-body-read .ffi-read-table'), false);

      /* every size: the shopper's pick and the chart's own published value for it, nothing else */
      for (const row of body.rows) {
        await page.click(`#ffi-found .ffi-size-pill[data-size="${row.size}"]`);
        const lines = await page.$$eval('#ffi-body-size .ffi-body-point', (ps) => ps.map((p) => p.textContent));
        assert.deepStrictEqual(lines, [`Selected chart size: ${row.size}`, `Published body chest: ${k124.charts.body.sizes[row.size].chest.text} in`], row.size);
        assert.strictEqual(await page.textContent('#ffi-body-size'), lines.join(''), 'nothing else in the panel');
        const visible = await page.$eval('#ffi-found', (b) => b.innerText);
        assert.ok(!/recommend|matches your|includes your chest|size indication|your size|best fit|will fit/i.test(visible), `${row.size}: ${visible}`);
        assert.deepStrictEqual(await said(), [POINT_REASON('Carhartt')], row.size);
      }
      assert.deepStrictEqual(await page.$$('#ffi-found .ffi-size-pill.is-match'), [], 'no size marked as the shopper’s');

      /* the disclosure opens by keyboard: source, body-not-garment, the whole table, why no match, not a garment comparison */
      await page.focus('#ffi-body-read > summary');
      await page.keyboard.press('Enter');
      assert.strictEqual(await page.$eval('#ffi-body-read', (d) => d.open), true);
      const lines = await page.$$eval('#ffi-body-read .ffi-how-line', (ps) => ps.map((p) => p.textContent));
      assert.strictEqual(lines[0], `Source: Carhartt’s body-size chart (“${body.title}”), from ${new URL(body.source.url).hostname.replace(/^www\./, '')}.`);
      assert.match(lines[1], /^These are measurements of the wearer’s body, not of the finished (sweatshirt|garment)\.$/);
      assert.match(lines[2], /single body-chest value, not a range.*doesn’t guess/);
      assert.match(lines[3], /isn’t a garment comparison: no garment measurement is compared .* no size is recommended/);
      assert.strictEqual(await page.isVisible('#ffi-body-read .ffi-read-table'), true);
      const table = await page.$eval('#ffi-body-read .ffi-read-table', (t) => ({
        caption: t.caption.textContent,
        head: [...t.tHead.rows[0].cells].map((c) => c.textContent),
        rows: [...t.tBodies[0].rows].map((r) => [...r.cells].map((c) => c.textContent))
      }));
      assert.deepStrictEqual(table, { caption: `${body.title}, in inches`, head: ['Size', 'Chest'], rows: body.rows.map((r) => [r.size, ...r.values]) }, 'the complete published table, as published');
      await page.keyboard.press('Space');
      assert.strictEqual(await page.$eval('#ffi-body-read', (d) => d.open), false, 'closes again');

      /* the actions: Paste garment size chart primary, on its own row; the table and hand entry lighter, beneath */
      const cta = await page.$$eval('#ffi-found .ffi-body-actions > .btn', (bs) => bs.map((b) => {
        const r = b.getBoundingClientRect();
        const s = getComputedStyle(b);
        return { cls: b.className, text: b.textContent, bg: s.backgroundColor, weight: Number(s.fontWeight), top: r.top, width: r.width, tall: r.height >= 44 };
      }));
      assert.deepStrictEqual(cta.map((c) => [c.cls, c.text, c.tall]), [['btn btn-primary ffi-paste-chart', 'Paste garment size chart', true], ['btn btn-secondary ffi-body-chart-toggle', 'View full size table', true], ['btn btn-secondary ffi-by-hand', 'Enter measurements manually', true]]);
      assert.notStrictEqual(cta[0].bg, cta[1].bg, 'the primary looks primary');
      assert.ok(cta[0].width > cta[1].width && cta[0].top < cta[1].top && cta[1].top === cta[2].top, 'primary on its own row, the two secondary beneath it');
      assert.ok(cta[0].weight > cta[1].weight && cta[1].weight === cta[2].weight, 'secondary lighter than primary');
      /* View full size table: the published chart, toggled */
      await page.click('#ffi-body-chart-toggle');
      assert.deepStrictEqual([await page.isVisible('#ffi-body-chart'), await page.getAttribute('#ffi-body-chart-toggle', 'aria-expanded'), await page.textContent('#ffi-body-chart-toggle')], [true, 'true', 'Hide full size table']);
      await page.click('#ffi-body-chart-toggle');
      assert.strictEqual(await page.isHidden('#ffi-body-chart'), true);
      /* Paste garment size chart: the existing paste box, empty and focused */
      await page.click('#ffi-found .ffi-paste-chart');
      assert.deepStrictEqual([await page.isVisible('#ffi-chart-paste'), await page.evaluate(() => document.activeElement.id), await page.inputValue('#ffi-chart-text')], [true, 'ffi-chart-text', '']);
      /* information only: no item change, no source, never ready, nothing compared, no verdict */
      assert.strictEqual(await page.evaluate(() => window.itemChanges), changes);
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      await page.waitForTimeout(150);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      assert.strictEqual(await page.isHidden('#fit-result'), true);
      /* Enter measurements manually: the existing hand entry, opened and focused */
      await page.click('#ffi-found .ffi-by-hand');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffc-size');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();

      /* a saved Carhartt L: that size pre-selected and said to be so — its published value, still not a recommendation or a match */
      const saved = await openPage();
      await saved.route('**/api/size-recommendation?chart=*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answer }) }));
      await saved.waitForFunction(() => window.FindFitReference && window.FindFitItem);
      await saved.evaluate(() => { window.FindFitReference.choice = () => ({ type: 'sweatshirts', garment: { anchor: { brand: 'Carhartt', size: 'L' } } }); });
      await pasteLink(saved, `${SHOP}/k124`);
      assert.deepStrictEqual(await saved.$$eval('#ffi-body-size p', (ps) => ps.map((p) => p.textContent)),
        ['Selected chart size: L', `Published body chest: ${k124.charts.body.sizes.L.chest.text} in`, 'Pre-selected from your saved Carhartt size (not a fit recommendation).']);
      assert.deepStrictEqual(await saved.$$('#ffi-found .ffi-size-pill.is-match, #ffi-body-result, #ffi-body-match, #ffi-body-chest'), [], 'pre-selected, never marked as matched');
      assert.ok(!/matches your|includes your chest|size indication|Recommended size/i.test(await saved.$eval('#ffi-found', (b) => b.innerText)));
      assert.deepStrictEqual(saved.errors, []);
      await saved.context().close();
    });

    await test('a saved garment’s size is picked on a body chart only when its brand is the chart’s and that exact size is in it: Nike M on FN3859’s stored chart says Nike’s own words; another brand, no brand, or a size the chart lacks picks nothing — never compared', async () => {
      const records = require('../api/_sizing/records');
      const fn = records.byId('nike-fn3859-club-pullover-fleece-hoodie-us');
      const answer = withNote(chart.fromRecord(fn, null));
      /* the same chart without size M at all: a saved M has nothing to show */
      const noM = JSON.parse(JSON.stringify(answer));
      noM.sizes = noM.sizes.filter((x) => x !== 'M');
      noM.charts.forEach((c) => { c.rows = c.rows.filter((r) => r.size !== 'M'); });
      const SERVED = { [`${SHOP}/fn3859-saved`]: answer, [`${SHOP}/fn3859-no-m`]: noM };
      const pressed = (page) => page.$$eval('#ffi-found .ffi-size-pill[aria-pressed="true"]', (bs) => bs.map((b) => b.dataset.size));
      const cases = [
        /* [saved brand, saved size, link, size picked] */
        ['Nike', 'M', `${SHOP}/fn3859-saved`, 'M'],
        ['nike', 'L', `${SHOP}/fn3859-saved`, 'L'],
        ['Uniqlo', 'M', `${SHOP}/fn3859-saved`, null],
        ['', 'M', `${SHOP}/fn3859-saved`, null],
        ['Nike', 'M', `${SHOP}/fn3859-no-m`, null]
      ];
      for (const [brand, size, url, want] of cases) {
        const page = await openPage();
        await page.route('**/api/size-recommendation?chart=*', (route) => {
          const a = SERVED[new URL(route.request().url()).searchParams.get('chart')];
          return a ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: a }) }) : route.continue();
        });
        hits.length = 0;
        await page.waitForSelector('#ff-reference .ffr-form #ffr-manual-link');
        await page.click('#ffr-manual-link');
        await page.selectOption('#ffr-type', 'hoodies');
        if (brand) { await page.evaluate(() => { document.getElementById('ffr-details').open = true; }); await page.fill('#ffr-brand', brand); }
        await page.selectOption('#ffr-size', size);
        await page.check('input[name="ff-unit"][value="cm"]');
        for (const [k, v] of Object.entries({ chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 })) await page.fill(`#ffr-m-${k}`, String(v));
        await page.click('#ffr-use');
        await page.waitForSelector('.ff-ref--visit');
        await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); });
        await pasteLink(page, url);
        const label = `${brand || '(no brand)'} ${size} on ${url}`;
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only', label);
        const changes = await page.evaluate(() => window.itemChanges);
        assert.deepStrictEqual(await pressed(page), want ? [want] : [], label);
        if (want === 'M') {
          /* Nike's own words for M, from its stored chart: the value as published, its unit, no conversion */
          assert.strictEqual(fn.charts.body.sizes.M.chest.text, '37.5 - 41');
          assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-label'), 'Body measurement');
          assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-readout'), 'Size M — Nike’s chart lists this size for a body chest of 37.5–41 in.');
          assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-saved'), 'Pre-selected from your saved Nike size (not a fit recommendation).');
          /* the shopper may let it go, or pick another: their choice then stands */
          await page.click('#ffi-found .ffi-size-pill[data-size="M"]');
          assert.deepStrictEqual(await pressed(page), []);
          assert.strictEqual(await page.$('#ffi-body-size .ffi-body-size-saved'), null);
        } else if (!want) {
          assert.strictEqual(await page.textContent('#ffi-body-size'), BODY_PROMPT, label);
        }
        /* information only: no item change, no source, never ready, nothing compared, no verdict */
        assert.strictEqual(await page.evaluate(() => window.itemChanges), changes, label);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false, label);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true, label);
        await page.waitForTimeout(150);
        assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], label);
        assert.strictEqual(await page.isHidden('#fit-result'), true, label);
        assert.deepStrictEqual(page.errors, [], label);
        await page.context().close();
      }
    });

    await test('hand entry’s methods are the canonical ones: each method list is exactly FitCandidate.METHODS, values and words — chest flat (armpit to armpit) and all the way around kept apart', async () => {
      const page = await openPage();
      const got = await page.evaluate(() => {
        const out = {};
        Object.keys(window.FitCandidate.METHODS).forEach((dim) => { out[dim] = [...document.querySelectorAll(`#ffc-how-${dim} option`)].filter((o) => o.value).map((o) => [o.value, o.textContent]); });
        return { got: out, want: Object.fromEntries(Object.entries(window.FitCandidate.METHODS).map(([d, list]) => [d, list.map((m) => [m.id, m.label])])) };
      });
      assert.deepStrictEqual(got.got, got.want);
      assert.deepStrictEqual(got.got.chestWidth.slice(0, 2), [['flat-width-armpit-to-armpit', 'Flat, armpit to armpit'], ['garment-circumference', 'All the way around']]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* ---------- a chart from the Fynd extension (#fynd-chart=…) ---------- */
    console.log('\na chart from the Fynd extension: read once, scrubbed from the address, kept in memory only, compared only once confirmed');
    const Payload = require('../assets/fynd-payload.js');
    const EXT_URL = 'https://shop.example.test/products/harbour-fleece-hoodie';
    const EXT_IMG = 'https://img.shop.example/harbour-fleece-hoodie/front.jpg';
    /* what the extension builds from a page (FyndPayload.build), as an invented product */
    const extRaw = (over) => Object.assign({
      url: `${EXT_URL}?utm_source=x`, canonical: EXT_URL, title: 'Harbour Fleece Hoodie | Illustrative Shop', retailer: 'Illustrative Shop',
      product: { name: 'Harbour Fleece Hoodie', brand: 'Illustrative Brand', code: 'IB-HFH-24', sku: 'IB-HFH-24-NVY-M', imageUrl: EXT_IMG, sizes: ['S', 'M', 'L'] },
      tables: [{ rows: [['Size', 'Chest width (flat)', 'Length (from high point of shoulder)', 'Sleeve length (from shoulder seam)'], ['S', '54', '68', '60'], ['M', '57', '70', '61'], ['L', '60', '72', '62']],
        caption: 'Garment measurements (cm)', before: '', visible: true }]
    }, over || {});
    const extFragment = (raw) => Payload.encode(Payload.build(raw || extRaw(), 0));
    /* any payload, tampered with after the extension built it */
    const tampered = (change) => { const p = Payload.build(extRaw(), 0); change(p); return Payload.encode(p); };
    /* every write to the browser's stores, recorded */
    const spyStores = (context) => context.addInitScript(() => {
      window.storeWrites = [];
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { window.storeWrites.push([this === window.localStorage ? 'local' : 'session', k, String(v)]); return set.call(this, k, v); };
      if (window.indexedDB) { const open = window.indexedDB.open.bind(window.indexedDB); window.indexedDB.open = (...a) => { window.storeWrites.push(['indexedDB', a[0], '']); return open(...a); }; }
    });
    const sizingFiles = () => require('fs').readdirSync(require('path').join(__dirname, '..', 'api', '_sizing', 'records')).concat(require('fs').readFileSync(require('path').join(__dirname, '..', 'api', '_sizing', 'approvals.json'), 'utf8'));
    const sizingBefore = JSON.stringify(sizingFiles());

    await test('a chart from the extension: the address scrubbed at once (path, query and history kept), the product as the page named it, and the extension’s own provenance', async () => {
      /* how many history entries a plain visit leaves: the scrub replaces, never adds */
      const plain = await openPage(null, 'index.html?keep=1');
      const entries = await plain.evaluate(() => history.length);
      await plain.context().close();
      const page = await openPage(null, `index.html?keep=1#fynd-chart=${extFragment()}`, spyStores);
      /* gone from the address before anything else ran — and the rest of the address as it was */
      const at = await page.evaluate(() => ({ hash: location.hash, search: location.search, path: location.pathname, entries: history.length, state: history.state, held: typeof window.FyndChartFragment }));
      assert.deepStrictEqual(at, { hash: '', search: '?keep=1', path: '/index.html', entries, state: null, held: 'undefined' });
      await page.waitForSelector('#ffi-found[data-state="assisted"] .ffi-media img');
      await page.waitForFunction(() => document.querySelector('#ffi-found .ffi-media img').complete);
      assert.deepStrictEqual(await idOf(page), {
        img: EXT_IMG, loaded: true, fallback: null, brand: 'Illustrative Brand', name: 'Harbour Fleece Hoodie',
        meta: 'at Illustrative Shop · Hoodie · Style IB-HFH-24',
        provenance: ['extension', 'Shopper-imported chart — not verified by Fynd'],
        store: [EXT_URL, '_blank', 'View on store'] });
      /* the shopper confirms what the extension read, against the page; nothing claims Fynd checked it */
      assert.strictEqual(await page.textContent('#ffi-found .ffi-status'), 'Fynd cannot confirm that these measurements came from the product page. Confirm they match the published size chart before comparing.');
      assert.strictEqual((await page.textContent('#ffi-found .ffi-confirm')).trim(), 'These match the size chart on the product page');
      assert.ok(!/verified by Fynd(?! )|checked by Fynd/.test((await page.textContent('#ffi-found')).replace('not verified by Fynd', '')));
      /* its values and how each is measured, one click away */
      await page.click('#ffi-details > summary');
      assert.deepStrictEqual(await page.$$eval('#ffi-details thead th', (ths) => ths.map((t) => t.textContent)),
        ['Size', 'Chest widthFlat, armpit to armpit', 'Body lengthTop of the shoulder to hem', 'Sleeve lengthShoulder seam to cuff']);
      assert.deepStrictEqual(await page.$$eval('#ffi-details tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), [['S', '54', '68', '60'], ['M', '57', '70', '61'], ['L', '60', '72', '62']]);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false, 'not until the shopper confirms it');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('nothing is compared until the shopper ticks; then the existing comparison, as their own numbers, never verified — and nothing of it is stored, nor survives a reload', async () => {
      const page = await openPage(null, `index.html#fynd-chart=${extFragment()}`, spyStores);
      const posted = [];
      page.on('request', (r) => { if (/size-recommendation\?compare=1/.test(r.url())) posted.push(r.postDataJSON()); });
      /* the shopper's own garment, measured the same ways */
      await page.waitForSelector('#ff-reference .ffr-form #ffr-manual-link');
      await page.click('#ffr-manual-link');
      await page.selectOption('#ffr-type', 'hoodies');
      await page.selectOption('#ffr-size', 'M');
      await page.check('input[name="ff-unit"][value="cm"]');
      for (const [k, v] of Object.entries({ chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 })) await page.fill(`#ffr-m-${k}`, String(v));
      await page.click('#ffr-use');
      await page.waitForSelector('.ff-ref--visit');
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      await page.waitForTimeout(300);
      assert.deepStrictEqual(posted, [], 'nothing compared before the tick');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.check('#ffi-confirm');
      const got = await (await answer).json();
      assert.strictEqual(posted.length, 1);
      const sent = posted[0].chart;
      assert.deepStrictEqual([sent.measures, sent.unit, sent.url, sent.brand, sent.name], ['finished-garment', 'cm', EXT_URL, 'Illustrative Brand', 'Harbour Fleece Hoodie']);
      assert.deepStrictEqual(sent.methods, { registry: sent.methods.registry, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'shoulder-seam-to-cuff' });
      assert.deepStrictEqual(sent.sizes.map((s) => [s.size, s.measurements]), [['S', { chestWidth: 54, bodyLength: 68, sleeveLength: 60 }], ['M', { chestWidth: 57, bodyLength: 70, sleeveLength: 61 }], ['L', { chestWidth: 60, bodyLength: 72, sleeveLength: 62 }]]);
      assert.ok(sent.sizes.every((s) => Object.values(s.provenance).every((x) => x.source === 'page-table')));
      /* the server took it as the shopper's candidate (never a record of Fynd's), each of its
         measurements the shopper's own — here too few in common with this garment, said so */
      assert.strictEqual(got.comparison.productId, 'your-candidate');
      assert.ok(['OK', 'NO_MATCH', 'INSUFFICIENT_DATA'].includes(got.decision.outcome));
      const targets = got.decision.dimensions.filter((d) => d.target).map((d) => d.target.status);
      assert.ok(targets.length && targets.every((s) => s === 'shopper-entered'), JSON.stringify(targets));
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)));
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      /* nothing of the product or its chart was written to any of the browser's stores */
      const writes = await page.evaluate(() => window.storeWrites);
      assert.ok(writes.every(([where]) => where !== 'indexedDB'), JSON.stringify(writes));
      assert.ok(!writes.some(([, k, v]) => /Harbour|IB-HFH|harbour-fleece|fynd-chart|Illustrative Brand/i.test(`${k} ${v}`)), JSON.stringify(writes));
      /* a reload has nothing to read: no item, no fragment */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ffq-input');
      assert.strictEqual(await page.isHidden('#ffi-found'), true);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'none');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a malformed, truncated or tampered fragment is scrubbed too, said once, and Find Fit works as ever: http image or product page, a shop’s home page, a bad chart', async () => {
      const COULD_NOT = /^The chart from the Fynd extension couldn’t be read: it was incomplete, or not in the form Find Fit expects\. Nothing was imported/;
      const NOT_PAGE = /^The chart from the Fynd extension wasn’t used: its product link isn’t a product page on a secure \(https\) address\. Nothing was imported/;
      const cases = [
        ['#fynd-chart', COULD_NOT],
        ['#fynd-chart=', COULD_NOT],
        ['#fynd-chart=%%%not-base64', COULD_NOT],
        [`#fynd-chart=${extFragment().slice(0, 120)}`, COULD_NOT],
        [`#fynd-chart=${tampered((p) => { p.product.imageUrl = 'http://img.shop.example/x.jpg'; })}`, COULD_NOT],
        [`#fynd-chart=${tampered((p) => { p.chart.rows[0].values.pop(); })}`, COULD_NOT],
        [`#fynd-chart=${tampered((p) => { p.v = 2; })}`, COULD_NOT],
        [`#fynd-chart=${tampered((p) => { p.page.url = 'javascript:alert(1)'; })}`, COULD_NOT],
        [`#fynd-chart=${tampered((p) => { p.page.url = 'http://shop.example.test/products/harbour-fleece-hoodie'; })}`, NOT_PAGE],
        [`#fynd-chart=${tampered((p) => { p.page.url = 'https://shop.example.test/'; })}`, NOT_PAGE],
        [`#fynd-chart=${tampered((p) => { p.page.url = 'https://shop.example.test/us/en/'; })}`, NOT_PAGE],
        [`#fynd-chart=${tampered((p) => { p.chart = null; })}`, COULD_NOT]
      ];
      for (const [hash, said] of cases) {
        const page = await openPage(null, `index.html?q=1${hash}`);
        assert.deepStrictEqual(await page.evaluate(() => [location.hash, location.search]), ['', '?q=1'], hash.slice(0, 40));
        assert.match(await page.textContent('#ffi-import-error'), said, hash.slice(0, 40));
        assert.strictEqual(await page.$$eval('[role="alert"]#ffi-import-error', (ns) => ns.length), 1);
        assert.strictEqual(await page.isHidden('#ffi-found'), true, 'nothing imported');
        assert.deepStrictEqual(page.errors, [], hash.slice(0, 40));
        await page.context().close();
      }
      /* and the ordinary search still works, the message going once another item is found */
      const page = await openPage(null, 'index.html#fynd-chart=junk');
      await typeQuery(page, 'uniqlo hoodie');
      await page.click('#ffq-list .ff-suggest-option >> nth=0');
      await page.waitForSelector(HELD);
      assert.strictEqual(await page.$('#ffi-import-error'), null);
      await page.context().close();
    });

    await test('no image: the garment outline; and a body chart, a chart that doesn’t say what it measures, or one missing a method, is set apart exactly as for any link — never compared', async () => {
      let page = await openPage(null, `index.html#fynd-chart=${tampered((p) => { delete p.product.imageUrl; })}`);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual((await idOf(page)).fallback, [true, 'Hoodie']);
      await page.context().close();
      const body = { where: 'product-page', measures: 'body', unit: 'cm', title: null, columns: ['Chest', 'Waist'], rows: [{ size: 'S', values: ['88-92', '72-76'] }, { size: 'M', values: ['96-100', '80-84'] }] };
      const unsaid = { where: 'product-page', measures: 'not-stated', unit: 'cm', title: null, columns: ['Chest', 'Length'], rows: [{ size: 'S', values: ['54', '68'] }, { size: 'M', values: ['57', '70'] }] };
      const cases = [
        [tampered((p) => { p.chart = body; }), 'body-only', 'Illustrative Brand body-size chart'],
        [tampered((p) => { p.chart = unsaid; }), 'incomplete', 'Size chart found, but it can’t be read reliably'],
        [tampered((p) => { p.chart.columns[2] = 'Sleeve length'; p.chart.methods[2] = null; }), 'incomplete', 'Size chart found, but it can’t be read reliably'],
        /* "garment" and its unit said only by text near the table (no caption of its own): never confirmed as found */
        [tampered((p) => { delete p.chart.caption; }), 'incomplete', 'Size chart found, but it can’t be read reliably', [
          'The chart’s own caption and headings don’t say these are the garment’s measurements; only text near it does.',
          'The chart itself doesn’t give its unit; only text near it does.']]
      ];
      for (const [fragment, state, title, why] of cases) {
        page = await openPage(null, `index.html#fynd-chart=${fragment}`);
        hits.length = 0;
        await page.waitForSelector(`#ffi-found[data-state="${state}"]`);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), title);
        if (why) assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)), why);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-provenance'), 'Shopper-imported chart — not verified by Fynd');
        assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to confirm');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
        /* a body chart headed only "Chest": its pills show "Chest" as published, in cm — never a pit-to-pit, flat or around-the-chest method */
        if (state === 'body-only') {
          assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-size-pill', (bs) => bs.map((b) => b.textContent)), body.rows.map((r) => r.size));
          await page.click('#ffi-found .ffi-size-pill[data-size="M"]');
          /* no dimension named by a record: the chart's own headings, values and unit */
          assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-label'), 'Body measurements');
          assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-readout'), 'Size M — Illustrative Brand’s chart lists this size for a body chest of 96–100 cm.');
          assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-more'), 'Also listed: Waist: 80–84 cm');
          assert.ok(!/armpit|pit to pit|flat|all the way around|circumference/i.test(await page.textContent('#ffi-body-size')), 'no method said for a bare "Chest"');
          assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), bodySaid('Illustrative Brand', 'hoodie'));
          assert.ok(!/armpit|pit to pit|all the way around|circumference/i.test(await page.textContent('#ffi-found')), 'nor anywhere on the card');
          assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        }
        await page.waitForTimeout(200);
        assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), [], state);
        await page.context().close();
      }
      /* a body chart from a page naming no brand: the shop's name is never said as the brand's */
      page = await openPage(null, `index.html#fynd-chart=${tampered((p) => { p.chart = body; p.product.brand = null; })}`);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Body-size chart');
      await page.click('#ffi-found .ffi-size-pill[data-size="M"]');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), bodySaid(null, 'hoodie'));
      assert.strictEqual(await page.textContent('#ffi-body-size .ffi-body-size-readout'), 'Size M — The chart lists this size for a body chest of 96–100 cm.');
      assert.ok(!/Illustrative Shop/.test(await page.textContent('#ffi-found .ffi-card')), 'the retailer is not named as the brand');
      await page.context().close();
      /* the suite wrote no sizing record and no approval */
      assert.strictEqual(JSON.stringify(sizingFiles()), sizingBefore);
    });

    /* ---------- audit: what a pick carries, and what the server lists ---------- */
    const RECORDS = require('../api/_sizing/records');
    /* Nike's photos, by product code (api/_sizing/brands/nike-photos.json) */
    const NIKE_PHOTOS = require('../api/_sizing/brands/nike-photos.json').photos;
    /* every brand's photo file, and the one image host each may name (api/size-recommendation.js RECORD_PHOTOS) */
    const BRAND_PHOTOS = {
      Nike: ['static.nike.com', NIKE_PHOTOS],
      Carhartt: ['imgcdn.carhartt.com', require('../api/_sizing/brands/carhartt-photos.json').photos],
      'H&M': ['image.hm.com', require('../api/_sizing/brands/hm-photos.json').photos],
      Zara: ['static.zara.net', require('../api/_sizing/brands/zara-photos.json').photos]
    };
    const getJson = (p) => new Promise((resolve, reject) => {
      http.get(`${ORIGIN}${p}`, (res) => { let raw = ''; res.on('data', (c) => { raw += c; }); res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } }); }).on('error', reject);
    });

    await test('a record named by id answers only for its own stored link: FN3859’s id with its link gives its unverified body chart; another record’s id, or FN3859’s id with another link, gives nothing of either; no id, the link alone, as before', async () => {
      const FN = 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD';
      const FN_ID = 'nike-fn3859-club-pullover-fleece-hoodie-us';
      const IH_ID = 'nike-ih1121-premium-essentials-tshirt-us';
      const ask = (url, id) => getJson(`/api/size-recommendation?chart=${encodeURIComponent(url)}${id ? `&record=${encodeURIComponent(id)}` : ''}`).then((r) => r.chart);
      /* Fynd's list carries each record's own id */
      assert.ok((await getJson('/api/size-recommendation?records=1')).records.some((r) => r.id === FN_ID && r.url === FN));
      const got = await ask(FN, FN_ID);
      assert.deepStrictEqual([got.status, got.from, got.productId, got.verification, got.comparable, got.charts.map((c) => c.measures)], ['ok', 'fynd-record', FN_ID, 'unverified', false, ['body']]);
      assert.deepStrictEqual(got.sizes, Object.keys(require('../api/_sizing/records').byId(FN_ID).charts.body.sizes));
      assert.strictEqual(typeof got.imageUrl, 'string');
      /* the same link with tracking words is the same link, as the server cleans it */
      assert.strictEqual((await ask(`${FN}?utm_source=x`, FN_ID)).productId, FN_ID);
      /* mismatches: never another product's chart */
      for (const [url, id] of [[FN, IH_ID], ['https://www.nike.com/t/some-other-hoodie-abc123', FN_ID], [require('../api/_sizing/records').byId(IH_ID).product.url, FN_ID], [FN, 'no-such-record'], [FN, '../approvals']]) {
        const c = await ask(url, id);
        assert.notStrictEqual(c.productId, FN_ID, `${url} ${id}`);
        if (url === FN) assert.deepStrictEqual([c.status, c.charts.length, c.productId], ['unavailable', 0, undefined], `${url} ${id}`);
      }
      /* no id: the link alone, exactly as before */
      const plain = await ask(FN);
      assert.deepStrictEqual([plain.status, plain.reason, plain.charts.length], ['unavailable', 'unreviewed', 0]);
      /* nothing became verified, and no record or approval was written */
      assert.strictEqual(require('../api/_sizing/records').byId(FN_ID).status === 'verified', false);
      assert.strictEqual(JSON.stringify(sizingFiles()), sizingBefore);
    });

    await test('GET ?records=1 lists only what the search needs: no evidence, sources, approvals or chart values', async () => {
      const { records } = await getJson('/api/size-recommendation?records=1');
      assert.strictEqual(records.length, RECORDS.all().length);
      records.forEach((r) => {
        assert.deepStrictEqual(Object.keys(r).sort(), ['bodyGuide', 'brand', 'browse', 'category', 'code', 'comparable', 'garment', 'id', 'imageUrl', 'line', 'name', 'title', 'url'], r.id);
        /* its Browse group, worked out on the server from the record alone */
        assert.strictEqual(r.browse, chart.browseEvidence(RECORDS.byId(r.id)), r.id);
        /* a photo only where its brand's photo file holds one for its code, on that brand's own image host; UNIQLO none (its photos stay with its list) */
        const own = BRAND_PHOTOS[RECORDS.byId(r.id).brand];
        const mapped = own ? own[1][RECORDS.byId(r.id).product.code] || null : null;
        assert.strictEqual(r.imageUrl, mapped, r.id);
        if (r.imageUrl) assert.strictEqual(new URL(r.imageUrl).hostname, own[0], r.id);
        if (r.imageUrl) assert.strictEqual(new URL(r.imageUrl).protocol, 'https:', r.id);
        /* the record's own page title, with only the shop's name after it taken off — or null when it holds none */
        const page = RECORDS.byId(r.id).product.pageTitle;
        if (typeof page === 'string') assert.ok(r.title && page.startsWith(r.title) && /^(\s*\|\s*[^|]*|\.\s+[\w-]+\.com)$/i.test(page.slice(r.title.length)), `${r.id}: ${r.title}`);
        else assert.strictEqual(r.title, null, r.id);
        assert.ok(['verified', 'unverified', 'none'].includes(r.garment));
        const s = RECORDS.summary(RECORDS.byId(r.id));
        assert.strictEqual(r.garment, s.garmentDimensions.length ? (s.verified ? 'verified' : 'unverified') : 'none', r.id);
        /* Quick Picks' two answers: records.summary's own, and whether the record holds the brand's body-size chart */
        assert.strictEqual(r.comparable, s.comparable === true, r.id);
        assert.strictEqual(r.bodyGuide, Boolean(RECORDS.byId(r.id).charts.body), r.id);
      });
      assert.ok(!/archive|sha256|approv|evidence|sources|"charts"|"value"|capture|reviewer/i.test(JSON.stringify(records)));
      /* the server's own check: a photo on any other host, or not https, is never sent (this process shares the
         server's loaded photo file; the entry is put back however the check ends) */
      const kept = NIKE_PHOTOS.FN3859;
      try {
        for (const bad of ['https://evil.example/fn3859.png', 'http://static.nike.com/fn3859.png', 'https://static.nike.com.evil.example/x.png', 'not a url']) {
          NIKE_PHOTOS.FN3859 = bad;
          const again = (await getJson('/api/size-recommendation?records=1')).records.find((r) => r.id === 'nike-fn3859-club-pullover-fleece-hoodie-us');
          assert.strictEqual(again.imageUrl, null, bad);
        }
      } finally { NIKE_PHOTOS.FN3859 = kept; }
    });

    await test('Nike records show their official photo (nike-photos.json): picked from Fynd’s list, FN3859 and IH1121 carry it into the item card; a photo that fails to load, or a record with none, keeps the garment outline; still unverified, pending review, never compared', async () => {
      const IH1121 = 'nike-ih1121-premium-essentials-tshirt-us';
      const FN3859 = 'nike-fn3859-club-pullover-fleece-hoodie-us';
      assert.deepStrictEqual(Object.keys(NIKE_PHOTOS).sort(), ['FN3859', 'FN3886', 'IH1121']);
      /* the records themselves are untouched: unverified, with no photo of their own */
      [IH1121, FN3859].forEach((id) => {
        const r = RECORDS.byId(id);
        assert.deepStrictEqual(r.verification, { status: 'unverified', checkedBy: null, checkedAt: null }, id);
        assert.ok(!/image|photo/i.test(JSON.stringify(Object.keys(r).concat(Object.keys(r.product)))), `${id}: no image field on the record`);
      });
      const page = await openPage();
      /* Nike's image host, served here (offline): a small image */
      const photoHits = [];
      await page.context().route('https://static.nike.com/**', (route) => { photoHits.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }); });
      hits.length = 0;
      const pick = async (words, id) => {
        await typeQuery(page, words);
        const got = await options(page);
        const i = got.findIndex((o) => o.name === RECORDS.byId(id).product.name);
        assert.ok(i >= 0, `${words}: ${JSON.stringify(got)}`);
        await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
        await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
        await page.waitForFunction(() => { const img = document.querySelector('#ffi-found .ffi-media img'); return !img || img.complete; });
      };
      /* FN3859: its link names no style code, so the lookup can't tie it to the record — the photo still identifies it */
      await pick('nike club hoodie', FN3859);
      const fn = await idOf(page);
      assert.deepStrictEqual([fn.img, fn.loaded, fn.fallback], [NIKE_PHOTOS.FN3859, true, null]);
      assert.ok(['body-only', 'unavailable'].includes(await page.getAttribute('#ffi-found', 'data-state')));
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
      /* IH1121: its link carries the style code, so it is the record's body-only chart — with its photo, and the viewer as before */
      await pick('nike premium essentials', IH1121);
      const ih = await idOf(page);
      assert.deepStrictEqual([ih.img, ih.loaded, ih.fallback], [NIKE_PHOTOS.IH1121, true, null]);
      assert.deepStrictEqual(ih.provenance, ['record', 'From Nike’s body-size guide']);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
      assert.strictEqual(await page.textContent('#ffi-body-chart-toggle'), 'View full size table');
      await page.click('#ffi-body-chart-toggle');
      assert.deepStrictEqual([await page.textContent('#ffi-body-chart-toggle'), await page.getAttribute('#ffi-body-chart-toggle', 'aria-expanded')], ['Hide full size table', 'true']);
      assert.strictEqual(await page.textContent('#ffi-body-chart .size-chart-name .size-chart-pending'), 'Pending review');
      assert.deepStrictEqual(await page.$$eval('#ffi-body-chart tbody th', (ns) => ns.map((n) => n.textContent)), Object.keys(RECORDS.byId(IH1121).charts.body.sizes));
      await page.click('#ffi-body-chart-toggle');
      assert.deepStrictEqual([await page.textContent('#ffi-body-chart-toggle'), await page.getAttribute('#ffi-body-chart-toggle', 'aria-expanded'), await page.isHidden('#ffi-body-chart')], ['View full size table', 'false', true]);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
      /* only the two mapped photos were asked for, and nothing was compared */
      assert.deepStrictEqual([...new Set(photoHits)].sort(), [NIKE_PHOTOS.FN3859, NIKE_PHOTOS.IH1121].sort());
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();

      /* the photo host unreachable (every outside request refused, as openPage does): the garment outline, nothing broken */
      const offline = await openPage();
      await typeQuery(offline, 'nike premium essentials');
      const j = (await options(offline)).findIndex((o) => o.name === RECORDS.byId(IH1121).product.name);
      await offline.click(`#ffq-list .ff-suggest-option >> nth=${j}`);
      await offline.waitForSelector('#ffi-found .ffi-media.is-empty svg.ffi-silhouette');
      assert.strictEqual((await idOf(offline)).img, null, 'the failed photo is replaced by the outline');
      /* Carhartt K121's photo, its host unreachable here too: the outline */
      await typeQuery(offline, 'carhartt marquette');
      const k = (await options(offline)).findIndex((o) => o.name === RECORDS.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.name);
      assert.ok(k >= 0);
      await offline.click(`#ffq-list .ff-suggest-option >> nth=${k}`);
      await offline.waitForSelector('#ffi-found:not([data-state="loading"])[data-state] .ffi-media.is-empty svg.ffi-silhouette');
      assert.deepStrictEqual(offline.errors, []);
      await offline.context().close();
    });

    await test('a card’s photo that fails only after the shopper has moved on (the item cleared, the next link not yet found) raises no error: that card keeps its own kind', async () => {
      const page = await openPage();
      /* the photo's request held until the item is gone, as a slow host does */
      let release;
      const held = new Promise((r) => { release = r; });
      await page.route('https://imgcdn.carhartt.com/**', async (route) => { await held; await route.abort(); });
      await pasteLink(page, RECORDS.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.url);
      const img = await page.waitForSelector('#ffi-found .ffi-media img', { state: 'attached' });
      const media = await img.evaluateHandle((n) => n.parentElement);
      await img.evaluate((n) => { n.addEventListener('error', () => { window.photoFailed = true; }); });
      await page.fill('#ffi-link', '');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'none', 'the item is cleared');
      release();
      await page.waitForFunction(() => window.photoFailed === true);
      /* that card, now off the page: the outline, with the kind of the item it was drawn for */
      assert.deepStrictEqual(await media.evaluate((n) => [n.isConnected, Boolean(n.querySelector('svg.ffi-silhouette')), n.querySelector('.ffi-media-type') && n.querySelector('.ffi-media-type').textContent]), [false, true, 'Hoodie']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a chart lookup that matches a record, or a record’s exact stored link, carries that record’s photo (chart.imageUrl), with no hint: pasted links and a listing’s link show it; a near-miss link, an unmapped record, a non-https or failed photo keep the outline; Nike stays body-only, unverified, never compared', async () => {
      const IH1121 = 'nike-ih1121-premium-essentials-tshirt-us';
      const FN3859 = 'nike-fn3859-club-pullover-fleece-hoodie-us';
      const IH_URL = RECORDS.byId(IH1121).product.url;
      /* FN3859's official page for one colourway: its style code in the link, so the lookup ties it to the record */
      const FN_COLOUR = 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD/FN3859-503';
      /* the link FN3859's record holds names no style code: the lookup matches no record, but the link is
         exactly the record's own, so it carries the record's photo — and nothing else of the record */
      const FN_BARE = RECORDS.byId(FN3859).product.url;
      const K121_URL = RECORDS.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.url;
      const lookup = async (u) => (await getJson(`/api/size-recommendation?chart=${encodeURIComponent(u)}`)).chart;
      /* the server: a photo only on the record the lookup itself matched, by that record's own code */
      const ih = await lookup(IH_URL);
      assert.deepStrictEqual([ih.from, ih.productId, ih.imageUrl], ['fynd-record', IH1121, NIKE_PHOTOS.IH1121]);
      const fn = await lookup(FN_COLOUR);
      assert.deepStrictEqual([ih.status, fn.from, fn.productId, fn.imageUrl], ['ok', 'fynd-record', FN3859, NIKE_PHOTOS.FN3859]);
      const bare = await lookup(FN_BARE);
      assert.deepStrictEqual([bare.from === 'fynd-record', bare.productId, bare.imageUrl], [false, undefined, NIKE_PHOTOS.FN3859], 'the record’s exact stored link: its photo, and no record match');
      /* the same link with a tracking parameter is the same link as the server cleans it (chart.checkUrl) */
      assert.strictEqual((await lookup(`${FN_BARE}?utm_source=x`)).imageUrl, NIKE_PHOTOS.FN3859);
      /* near misses carry no photo, not even a similar product’s */
      for (const near of [`${FN_BARE}/`, FN_BARE.replace('00eeWNwD', '00eeWNwX'), 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie']) {
        const n = await lookup(near);
        assert.deepStrictEqual([n.productId, 'imageUrl' in n], [undefined, false], near);
      }
      const k121 = await lookup(K121_URL);
      assert.deepStrictEqual([k121.productId, k121.imageUrl], ['carhartt-k121-loose-fit-midweight-hoodie-us', BRAND_PHOTOS.Carhartt[1].K121], 'a matched Carhartt record: its own photo, on Carhartt’s image host');
      const uq = await lookup('https://www.uniqlo.com/us/en/products/E475377-000/00');
      assert.deepStrictEqual([uq.productId, uq.imageUrl], ['uniqlo-e475377-sweatshirt-us', null], 'UNIQLO’s photos stay with its list');
      const other = await lookup('https://www.shop.example/p/0-0-0');
      assert.strictEqual('imageUrl' in other, false);
      /* the photos never touch the records */
      [IH1121, FN3859].forEach((id) => assert.deepStrictEqual(RECORDS.byId(id).verification, { status: 'unverified', checkedBy: null, checkedAt: null }, id));

      /* the page: no list pick, so no hint — the photo comes from the lookup's own answer */
      const page = await openPage();
      await page.context().route('https://static.nike.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }));
      hits.length = 0;
      const settled = async () => {
        await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
        await page.waitForFunction(() => { const img = document.querySelector('#ffi-found .ffi-media img'); return !img || img.complete; });
      };
      const shows = async (want, how) => {
        const id = await idOf(page);
        assert.deepStrictEqual([id.img, id.loaded, id.fallback, id.provenance], [want, true, null, ['record', 'From Nike’s body-size guide']], how);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only', how);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false, how);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true, how);
      };
      await pasteLink(page, IH_URL);
      await settled();
      await shows(NIKE_PHOTOS.IH1121, 'IH1121 pasted');
      /* the body-chart viewer, unchanged beside the photo */
      await page.click('#ffi-body-chart-toggle');
      assert.deepStrictEqual([await page.textContent('#ffi-body-chart-toggle'), await page.getAttribute('#ffi-body-chart-toggle', 'aria-expanded')], ['Hide full size table', 'true']);
      assert.strictEqual(await page.textContent('#ffi-body-chart .size-chart-name .size-chart-pending'), 'Pending review');
      await page.click('#ffi-body-chart-toggle');
      assert.strictEqual(await page.isHidden('#ffi-body-chart'), true);
      await page.click('#ffi-edit');
      await pasteLink(page, FN_COLOUR);
      await settled();
      await shows(NIKE_PHOTOS.FN3859, 'FN3859 colourway pasted');
      /* a listing's link, picked as a listing is (find-fit-search.js choose: the link box set, lookUp(true)) — no hint */
      await page.evaluate((u) => { document.getElementById('ffi-link').value = u; window.FindFitItem.lookUp(true); }, IH_URL);
      await settled();
      await shows(NIKE_PHOTOS.IH1121, 'IH1121 picked as a listing');
      /* FN3859's own stored link: no record match (the lookup can't read Nike's page, so it is said to be
         unavailable, from the link) — but its photo shows, and nothing else changes */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, FN_BARE);
      await settled();
      const own = await idOf(page);
      assert.deepStrictEqual([own.img, own.loaded, own.fallback, own.provenance], [NIKE_PHOTOS.FN3859, true, null, ['link', 'From the link you gave — not verified']]);
      assert.ok(['unavailable', 'body-only'].includes(await page.getAttribute('#ffi-found', 'data-state')));
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
      /* a near miss and a matched record without a photo: the outline */
      for (const [u, how] of [[FN_BARE.replace('00eeWNwD', '00eeWNwX'), 'a near-miss Nike link'], [K121_URL, 'Carhartt K121, its photo host unreachable here']]) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, u);
        await settled();
        assert.strictEqual((await idOf(page)).img, null, how);
        assert.ok((await idOf(page)).fallback, how);
      }
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();

      /* a photo that isn't https is never used; one that fails to load falls back */
      const odd = await openPage();
      await odd.route('**/api/size-recommendation?chart=*', (route) => {
        const answer = withNote(chart.fromRecord(RECORDS.byId(IH1121), null));
        answer.imageUrl = 'http://static.nike.com/not-https.png';
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answer }) });
      });
      await pasteLink(odd, IH_URL);
      await odd.waitForSelector('#ffi-found .ffi-media.is-empty svg.ffi-silhouette');
      assert.strictEqual((await idOf(odd)).img, null, 'not https: not shown');
      await odd.unroute('**/api/size-recommendation?chart=*');
      /* the real answer, its photo host unreachable (openPage refuses every outside request) */
      await odd.click('#ffi-edit');
      await pasteLink(odd, FN_COLOUR);
      await odd.waitForSelector('#ffi-found .ffi-media.is-empty svg.ffi-silhouette');
      assert.strictEqual((await idOf(odd)).img, null, 'a failed photo is replaced by the outline');
      assert.deepStrictEqual(odd.errors, []);
      await odd.context().close();
    });

    await test('an approved record (in memory, approvals.json untouched) is badged verified and picked onto the record path: its own measurements, compared server-side', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const page = await openPage();
      hits.length = 0;
      await typeQuery(page, 'uniqlo hoodie');
      const got = await options(page);
      const i = got.findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      assert.deepStrictEqual([got[i].readiness, got[i].badge], ['verified', 'Verified garment measurements']);
      /* the record not approved stays unverified beside it */
      assert.strictEqual(got.find((o) => o.name === 'Sweat Oversized Pullover Hoodie').readiness, 'unverified');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#ffi-found[data-state="automatic"]');
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitItem.source()), { mode: 'record', productId: 'uniqlo-e475378-sweat-pullover-hoodie-us' });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));
    assert.strictEqual(require('../api/_sizing/approvals.json').approvals.length, approvals.length, 'approvals.json is never written');

    await test('a pick with published, unapproved measurements is held: its stored chart shown on request, never a re-read of the page, never offered to confirm or compared — and the server refuses it as a chart to compare', async () => {
      const page = await openPage();
      transportCalls.length = 0;
      const record = RECORDS.byId('uniqlo-e475378-sweat-pullover-hoodie-us');
      const g = record.charts.garment;
      const posted = [];
      page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
      await typeQuery(page, 'uniqlo hoodie');
      const answer = page.waitForResponse((q) => /size-recommendation\?chart=/.test(q.url()));
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      const c = (await (await answer).json()).chart;
      assert.deepStrictEqual([c.from, c.productId, c.verification, c.comparable, c.chartSource], ['fynd-record', record.id, 'unverified', false, 'product-page']);
      assert.deepStrictEqual(transportCalls, [], 'the product page was never fetched');
      await page.waitForSelector(HELD);
      const held = await card(page);
      assert.deepStrictEqual([held.title, held.said, held.why], ['Garment measurements stored · not yet reviewed',
        'Fynd stores UNIQLO’s garment measurements for this product, but they haven’t been reviewed against the brand’s source yet, so Fynd doesn’t compare them.', []]);
      assert.deepStrictEqual([held.openSays, held.hint], [null, null], 'no call to go and read a chart Fynd already holds, and no repeat of the ways on under the search');
      assert.strictEqual(held.byHand, BY_HAND);
      assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to tick: never offered for the shopper to confirm');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
      assert.strictEqual(await page.isHidden('#ffp'), true);
      /* View saved measurements: the record's own chart, as the lookup gave it, marked pending review */
      assert.deepStrictEqual([await page.textContent('#ffi-stored-chart-toggle'), await page.isHidden('#ffi-stored-chart')], ['View saved measurements', true]);
      await page.click('#ffi-stored-chart-toggle');
      assert.deepStrictEqual([await page.textContent('#ffi-stored-chart-toggle'), await page.getAttribute('#ffi-stored-chart-toggle', 'aria-expanded')], ['Hide saved measurements', 'true']);
      assert.ok((await page.$$eval('#ffi-stored-chart .size-chart-pending', (ns) => ns.map((n) => n.textContent))).includes('Pending review'));
      assert.ok((await page.$$eval('#ffi-stored-chart table', (ts) => ts.length)) >= 1);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, [], 'nothing compared');
      /* the server's own refusal: that stored copy, sent back as a chart to compare, is never compared */
      const sizes = record.sizes.filter((s) => g.sizes[s]).map((s) => ({ size: s,
        measurements: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.sizes[s][d].value])),
        provenance: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, { source: 'fynd-record', header: d }])) }));
      const copy = { measures: 'finished-garment', type: 'hoodies', brand: record.brand, name: record.product.name, url: record.product.url, unit: record.units,
        methods: Object.assign({ registry: 1 }, Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method]))), sizes };
      const m = Object.fromEntries(['chestWidth', 'bodyLength'].map((d) => [d, String(g.sizes.M[d].value)]));
      const reference = { type: 'hoodies', garment: { favorite: 'perfect', anchor: { brand: null, size: null, measurements: Object.assign({ unit: record.units }, m) } } };
      const refused = await page.evaluate(({ chart, reference }) => window.Account.sizing.compareChart(chart, { reference }), { chart: copy, reference });
      assert.deepStrictEqual([refused.ok, refused.data.reason], [false, 'record-not-reviewed'], JSON.stringify(refused.data));
      assert.ok(!refused.data.decision && !refused.data.sizes, 'no comparison in a refusal');
      /* the same numbers as the shopper's own (another source) are their own entry, compared as any typed chart */
      const own = JSON.parse(JSON.stringify(copy));
      own.sizes.forEach((x) => Object.values(x.provenance).forEach((v) => { v.source = 'shopper'; }));
      const typed = await page.evaluate(({ chart, reference }) => window.Account.sizing.compareChart(chart, { reference }), { chart: own, reference });
      assert.ok(typed.ok && ['OK', 'NO_MATCH', 'INSUFFICIENT_DATA'].includes(typed.data.decision.outcome), JSON.stringify(typed.data));
      assert.ok(!/"verification":"verified"/.test(JSON.stringify(typed.data)), 'never called verified');
      assert.deepStrictEqual(transportCalls, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('each card’s actions match what Fynd holds: a stored chart not yet reviewed is viewed first, never sent to be read again; no chart keeps the product page and the extension; a body-size guide stays a guide; an approved record keeps Compare sizes', async () => {

      const actions = (page) => page.$eval('#ffi-found', (box) => {
        const c = box.querySelector('.ffi-card');
        const live = box.querySelector('.ffi-live-read');
        return {
          primary: c ? [...c.querySelectorAll('.btn-primary')].map((b) => [b.tagName, b.id || null, b.textContent]) : [],
          open: Boolean(box.querySelector('.ffi-open')),
          said: box.querySelector('.ffi-card-reason') ? box.querySelector('.ffi-card-reason').textContent : null,
          hints: [...box.querySelectorAll('.ffi-card-hint')].map((n) => n.textContent),
          live: live ? [live.textContent, live.querySelector('a').tagName, live.querySelector('a').getAttribute('href'), live.querySelector('a').target, Boolean(live.closest('.ffi-stored-actions')), Boolean(live.querySelector('button'))] : null,
          byHand: box.querySelector('.ffi-by-hand') ? box.querySelector('.ffi-by-hand').textContent : null,
          text: box.textContent
        };
      });
      const page = await openPage();
      const posted = [];
      page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
      /* A. Zara 00761810: a garment chart Fynd stores, not yet reviewed */
      const zara = RECORDS.byId('zara-00761810-basic-heavyweight-hoodie-us');
      assert.deepStrictEqual([chart.browseEvidence(zara), zara.verification.status], ['garment-stored', 'unverified']);
      await pasteLink(page, zara.product.url);
      await page.waitForSelector(HELD);
      const held = await actions(page);
      assert.deepStrictEqual(held.primary, [['BUTTON', null, PASTE_RETAILER]], 'the retailer’s own chart, pasted, is the one primary action');
      /* the stored chart and hand entry stay, as secondary actions in the same row */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-stored-actions > .btn', (bs) => bs.map((b) => [b.className, b.textContent])), [
        ['btn btn-primary ffi-paste-chart', PASTE_RETAILER],
        ['btn btn-secondary ffi-stored-chart-toggle', 'View saved measurements'],
        ['btn btn-secondary ffi-by-hand', BY_HAND]]);
      assert.strictEqual(held.open, false, 'no primary button to go and read the page');
      assert.ok(!/tap the Fynd icon/.test(held.text), 'never told to read, with the extension, a chart Fynd already stores');
      assert.notStrictEqual(held.said, EXT_SAID);
      /* one way on: the retailer's chart, pasted — no repeat of the extension or the product page (the line under the
         search and the identity's "View on store" carry them), no extra note */
      assert.deepStrictEqual([held.hints, held.live], [[], null]);
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card .ffi-paste-chart', (bs) => bs.map((b) => b.textContent)), [PASTE_RETAILER]);
      assert.ok(!/Chrome extension|use Fynd|tap the Fynd icon/i.test(await page.textContent('#ffi-found .ffi-card')));
      assert.strictEqual(held.byHand, BY_HAND, 'hand entry stays, as a secondary action');
      assert.strictEqual(await page.getAttribute('#ffi-stored-chart-toggle', 'aria-controls'), 'ffi-stored-chart');
      assert.strictEqual(await page.getAttribute('#ffi-stored-chart', 'aria-label'), 'Saved garment measurements, not yet reviewed');
      await page.click('#ffi-stored-chart-toggle');
      assert.ok((await page.$$eval('#ffi-stored-chart .size-chart-pending', (ns) => ns.map((n) => n.textContent))).includes('Pending review'), 'labelled not yet reviewed');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.ready(), window.FindFitItem.source() == null]), ['incomplete', false, true], 'never ready, nothing to compare');
      assert.strictEqual(await page.$('#ffi-confirm'), null);
      /* the server still refuses that stored copy as a chart to compare (409 record-not-reviewed) */
      const g = zara.charts.garment;
      const sizes = zara.sizes.filter((x) => g.sizes[x]).map((x) => ({ size: x,
        measurements: Object.fromEntries(Object.keys(g.dimensions).filter((d) => g.sizes[x][d]).map((d) => [d, g.sizes[x][d].value])),
        provenance: Object.fromEntries(Object.keys(g.dimensions).filter((d) => g.sizes[x][d]).map((d) => [d, { source: 'fynd-record', header: d }])) }));
      const copy = { measures: 'finished-garment', type: 'hoodies', brand: zara.brand, name: zara.product.name, url: zara.product.url, unit: zara.units,
        methods: Object.assign({ registry: 1 }, Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method]))), sizes };
      const m = { chestWidth: String(g.sizes.M.chestWidth.value) };
      const reference = { type: 'hoodies', garment: { favorite: 'perfect', anchor: { brand: null, size: null, measurements: Object.assign({ unit: zara.units }, m) } } };
      const refused = await page.evaluate(({ chart, reference }) => window.Account.sizing.compareChart(chart, { reference }), { chart: copy, reference });
      assert.deepStrictEqual([refused.ok, refused.data.reason], [false, 'record-not-reviewed'], JSON.stringify(refused.data));
      assert.strictEqual(posted.length, 1, 'that refusal was the test’s own request: the card sent none');
      posted.length = 0;
      /* C. no chart: the product page, the extension, and hand entry, as before */
      await page.click('#ffi-edit');
      await page.click('#ffi-paste-toggle');
      await typeQuery(page, 'uniqlo merino crew');
      const none = (await options(page)).findIndex((o) => o.readiness === 'none');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${none}`);
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state] .ffi-card');
      const missing = await actions(page);
      assert.deepStrictEqual([missing.said, missing.open, missing.byHand, missing.live], [EXT_SAID, true, BY_HAND_OR, null]);
      assert.deepStrictEqual(missing.primary.map((x) => x[0]), ['A'], 'the product page is its one primary action');
      assert.strictEqual(await page.$('#ffi-stored-chart-toggle'), null);
      /* D. a body-size guide only (Nike FN3886): the guide to view, no extension step, never compared */
      await pasteLink(page, RECORDS.byId('nike-fn3886-club-fleece-crew-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      const body = await actions(page);
      assert.deepStrictEqual([body.primary, body.open, body.hints, body.live], [[['BUTTON', null, 'Paste garment size chart']], false, [], null], 'the garment chart, pasted, is its one primary action');
      assert.ok(!/tap the Fynd icon/.test(body.text), 'never told to find a guide Fynd already has');
      assert.strictEqual(await page.textContent('#ffi-body-chart-toggle'), 'View full size table');
      await page.click('#ffi-body-chart-toggle');
      assert.strictEqual(await page.isVisible('#ffi-body-chart'), true);
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* B. an approved record (in memory, approvals.json untouched): no status card, Compare sizes as ever */
      await asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
        const approved = await openPage();
        await pasteLink(approved, RECORDS.byId('uniqlo-e475378-sweat-pullover-hoodie-us').product.url);
        await approved.waitForSelector('#ffi-found[data-state="automatic"]');
        assert.deepStrictEqual(await approved.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source()]), [true, { mode: 'record', productId: 'uniqlo-e475378-sweat-pullover-hoodie-us' }]);
        assert.deepStrictEqual(await approved.$$('#ffi-found .ffi-card, #ffi-stored-chart-toggle, #ffi-found .ffi-live-read'), []);
        assert.strictEqual((await approved.textContent('#ff-submit')).trim(), 'Compare sizes');
        assert.deepStrictEqual(approved.errors, []);
        await approved.context().close();
      });
      assert.strictEqual(require('../api/_sizing/approvals.json').approvals.length, approvals.length, 'approvals.json is never written');
    });

    await test('every unapproved garment record is held on the card — the conflicting and ambiguous UNIQLO and Zara records included — never ready, never previewed, never compared', async () => {
      const page = await openPage();
      const posted = [];
      page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
      const garmentRecords = RECORDS.all().filter((r) => r.charts.garment);
      assert.strictEqual(garmentRecords.length, 9);
      for (const r of garmentRecords) {
        assert.strictEqual(RECORDS.summary(r).comparable, false, r.id);
        await pasteLink(page, r.product.url);
        await page.waitForSelector(HELD);
        assert.match(await page.textContent('#ffi-found .ffi-name'), /\S/, r.id);
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null], r.id);
        assert.strictEqual(await page.$('#ffi-confirm'), null, r.id);
        assert.strictEqual(await page.isHidden('#ffp'), true, r.id);
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      }
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a record’s label says where its chart came from only as the record establishes it: the product’s own page, the brand’s body-size guide, else “Stored measurements” — never from a brand name alone, never changing a status', async () => {
      /* the server's reading of each record (chart.chartSourceOf): its chart's source, on the brand's own site, listed among its sources, read by Fynd */
      const expected = {
        'uniqlo-e475378-sweat-pullover-hoodie-us': 'product-page', 'uniqlo-e475377-sweatshirt-us': 'product-page', 'uniqlo-e455365-supima-cotton-tshirt-us': 'product-page',
        'uniqlo-e471808-sweat-oversized-pullover-hoodie-us': null,
        'nike-fn3859-club-pullover-fleece-hoodie-us': 'size-guide', 'nike-fn3886-club-fleece-crew-us': 'size-guide', 'nike-ih1121-premium-essentials-tshirt-us': 'size-guide',
        'carhartt-k121-loose-fit-midweight-hoodie-us': 'product-page', 'carhartt-k124-loose-fit-midweight-crewneck-us': 'product-page', 'hm-0685816-regular-fit-tshirt-us': 'product-page',
        'zara-01887411-basic-medium-weight-tshirt-us': 'product-page', 'zara-00761350-basic-relaxed-fit-hoodie-us': 'product-page', 'zara-00761810-basic-heavyweight-hoodie-us': 'product-page',
        'zara-08054370-compact-boxy-fit-hoodie-us': 'product-page', 'zara-08054350-relaxed-fit-hoodie-sweatshirt-us': 'product-page'
      };
      assert.deepStrictEqual(Object.fromEntries(RECORDS.all().map((x) => [x.id, chart.chartSourceOf(x)])), expected);
      /* unsupported sources: another host, a source the record doesn't list, a transcription someone supplied, a garment chart off the product page */
      const copy = (id, change) => { const x = JSON.parse(JSON.stringify(RECORDS.byId(id))); change(x); return x; };
      const K121 = 'carhartt-k121-loose-fit-midweight-hoodie-us';
      assert.strictEqual(chart.chartSourceOf(copy(K121, (x) => { x.charts.body.source = 'https://carhartt.example.com/product/K121'; })), null, 'another host, though the brand is named');
      assert.strictEqual(chart.chartSourceOf(copy(K121, (x) => { x.sources = []; })), null, 'a source the record doesn’t list');
      assert.strictEqual(chart.chartSourceOf(copy(K121, (x) => { x.capture = { how: 'supplied-transcription', by: 'someone', at: '2026-10-20' }; })), null, 'a transcription Fynd hasn’t read');
      assert.strictEqual(chart.chartSourceOf(copy('zara-00761350-basic-relaxed-fit-hoodie-us', (x) => { x.charts.garment.source = 'https://www.zara.com/us/en/help'; x.sources.push({ url: x.charts.garment.source, what: 'help' }); })), null, 'a garment chart elsewhere on the site is never called a size guide');
      /* the card: each label from the server's answer, with the record's own brand */
      const before = JSON.stringify(sizingFiles());
      const hashes = RECORDS.all().map((x) => [x.id, require('../api/_sizing/schema').contentHash(x), x.verification.status]);
      const page = await openPage();
      const posted = [];
      page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
      const label = async (url, state) => {
        await pasteLink(page, url);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), state, url);
        const id = await idOf(page);
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        return id.provenance;
      };
      const by = (id) => RECORDS.byId(id).product.url;
      assert.deepStrictEqual(await label(by('hm-0685816-regular-fit-tshirt-us'), 'body-only'), ['record', 'From H&M’s product page']);
      assert.deepStrictEqual(await label(by(K121), 'body-only'), ['record', 'From Carhartt’s product page']);
      assert.deepStrictEqual(await label(by('nike-fn3886-club-fleece-crew-us'), 'body-only'), ['record', 'From Nike’s body-size guide']);
      assert.deepStrictEqual(await label(by('zara-00761350-basic-relaxed-fit-hoodie-us'), 'incomplete'), ['record', 'From Zara’s product page']);
      assert.deepStrictEqual(await label(by('uniqlo-e471808-sweat-oversized-pullover-hoodie-us'), 'incomplete'), ['record', 'Stored measurements']);
      /* a forged answer can't borrow a record's words: chartSource only counts on a Fynd record's own answer */
      const SHOP_URL = 'https://shop.example.com/products/forged-source';
      await page.route('**/api/size-recommendation?chart=*', (route) => (new URL(route.request().url()).searchParams.get('chart') === SHOP_URL
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: Object.assign(chart.fromRecord(RECORDS.byId('nike-fn3886-club-fleece-crew-us'), null), { from: 'page', chartSource: 'size-guide' }) }) })
        : route.continue()));
      assert.notDeepStrictEqual((await label(SHOP_URL, 'body-only'))[1], 'From Nike’s body-size guide');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, [], 'nothing compared');
      /* no label touched a record, a status or the approvals */
      assert.strictEqual(JSON.stringify(sizingFiles()), before);
      assert.deepStrictEqual(RECORDS.all().map((x) => [x.id, require('../api/_sizing/schema').contentHash(x), x.verification.status]), hashes);
      assert.ok(RECORDS.all().every((x) => x.verification.status === 'unverified'));
      assert.strictEqual(require('../api/_sizing/approvals.json').approvals.length, approvals.length);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('E455365, approved in memory only: its chest, length and centre-back sleeve may be compared; its shoulder, measured seam to seam with no stated sleeve construction, never is — and unapproved it is held like every other garment record', async () => {
      const E_ID = 'uniqlo-e455365-supima-cotton-tshirt-us';
      const schema = require('../api/_sizing/schema');
      const live = RECORDS.byId(E_ID);
      /* production: not approved, so no dimension at all; a stored garment chart, but a T-shirt, so never in Quick Picks */
      assert.deepStrictEqual(Object.keys(live.charts.garment.dimensions).map((d) => [d, schema.measurementStatus(live, d)]),
        [['bodyLength', 'unverified'], ['shoulderWidth', 'unverified'], ['chestWidth', 'unverified'], ['sleeveLength', 'unverified']]);
      assert.deepStrictEqual([chart.browseEvidence(live), live.category, live.construction], ['garment-stored', 'tshirts', undefined]);
      await asChecked([E_ID], async () => {
        const approved = RECORDS.byId(E_ID);
        const status = Object.fromEntries(Object.keys(approved.charts.garment.dimensions).map((d) => [d, schema.measurementStatus(approved, d)]));
        assert.deepStrictEqual(status, { bodyLength: 'verified', shoulderWidth: 'unverified', chestWidth: 'verified', sleeveLength: 'verified' });
        assert.deepStrictEqual(schema.garmentEligibility(approved, 'shoulderWidth').reasons.map((x) => x.code), ['construction']);
        /* the lookup's answer says the same, column by column, and the card's record path keeps only those */
        const answer = chart.fromRecord(approved, null);
        const g = answer.charts.find((c) => c.measures === 'finished-garment');
        assert.deepStrictEqual(Object.fromEntries(g.dims.map((d, i) => [d, g.statuses[i]])), status);
        const page = await openPage();
        await pasteLink(page, approved.product.url);
        await page.waitForSelector('#ffi-found[data-state="automatic"]');
        const values = await page.evaluate(() => window.FindFitItem.previewValues());
        assert.deepStrictEqual(Object.keys(values.methods).sort(), ['bodyLength', 'chestWidth']);
        assert.deepStrictEqual(await page.evaluate(() => window.FindFitItem.source()), { mode: 'record', productId: E_ID });
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      });
      assert.strictEqual(RECORDS.byId(E_ID).verification.status, 'unverified', 'the approval was in memory only');
    });

    /* ---------- step 01: the garment the shopper already owns ---------- */
    console.log('\nQuick Picks and the two-measurement preview');

    /* the one shelf, Fynd Verified Picks, from the records themselves (chart.browseEvidence): only a record the server calls
       Ready to compare. A stored chart pending review or a body-size guide is never a homepage card.
       Hoodies and sweatshirts only, at most six */
    const QUICK_KINDS = ['hoodies', 'sweatshirts'];
    const QUICK_WORDS = { ready: ['Ready to compare', 'Compare'] };
    const shelfOf = (b) => RECORDS.all().filter((r) => QUICK_KINDS.includes(r.category) && chart.browseEvidence(r) === b).map((r) => r.id);
    const quickExpected = () => shelfOf('ready').map((id) => [id, 'ready']).slice(0, 6);
    /* the shelf, once the server's list has been read: load() resolves after the shelf is drawn */
    const shelfRead = (page) => page.evaluate(() => window.FindFitQuickPicks.reload());
    /* every record card anywhere on the page */
    const allCards = (page) => page.$$eval('[data-record-id]', (ns) => ns.map((n) => n.dataset.recordId));
    const shelf = (page, list) => page.$$eval(`${list} .ffk-pick`, (bs) => bs.map((b) => ({
      id: b.dataset.recordId, kind: b.dataset.kind, brand: b.querySelector('.ffk-brand').textContent, name: b.querySelector('.ffk-name').textContent,
      badge: b.querySelector('.ffk-badge').textContent, action: b.querySelector('.ffk-action').textContent,
      img: b.querySelector('.ffk-photo img') ? b.querySelector('.ffk-photo img').getAttribute('src') : null })));
    const quickPicks = (page) => shelf(page, '#ffk-list');
    const bars = (page) => page.$$eval('#ffp-result .ffp-bar', (bs) => bs.map((b) => ({
      dim: b.dataset.dim, diff: b.querySelector('.ffp-bar-diff').textContent, values: b.querySelector('.ffp-bar-values').textContent,
      at: parseFloat(b.querySelector('.ffp-marker').style.left), label: b.getAttribute('aria-label') })));
    const notes = (page) => page.$$eval('#ffp-result .ffp-note', (ps) => ps.map((p) => p.textContent));
    const VERDICT = /too tight|too loose|just right|boxy|perfect fit|fits you|best size|we recommend|recommended size/i;
    /* what production holds today: records stored or guide-only, never homepage cards */
    const STORED_IDS = ['zara-00761350-basic-relaxed-fit-hoodie-us', 'zara-00761810-basic-heavyweight-hoodie-us'];
    const GUIDE_IDS = ['nike-fn3859-club-pullover-fleece-hoodie-us', 'nike-fn3886-club-fleece-crew-us', 'carhartt-k121-loose-fit-midweight-hoodie-us', 'carhartt-k124-loose-fit-midweight-crewneck-us'];
    /* the item's section: visible things that show nothing — an empty pill, tile, line or button */
    const blanks = (page) => page.$$eval('#ff-step-target .ffk-badge, #ff-step-target .ffk-photo, #ff-step-target .ffk-action, #ff-step-target p, #ff-step-target li, #ff-step-target button', (ns) => ns
      .filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden'; })
      .filter((n) => !n.textContent.trim() && !n.querySelector('img, svg, input, select, textarea'))
      .map((n) => n.outerHTML.slice(0, 120)));

    await test('today (nothing approved): no Fynd Verified Picks, no heading, no placeholder — and no card for the stored Zara charts or the Nike and Carhartt body-size guides; no Browse Size Guides shelf at all', async () => {
      const { records } = await getJson('/api/size-recommendation?records=1');
      const page = await openPage();
      await shelfRead(page);
      /* production: nothing is approved, so the verified shelf has nothing and stays hidden — heading included */
      assert.strictEqual(RECORDS.all().some((r) => RECORDS.summary(r).comparable), false);
      assert.deepStrictEqual(quickExpected(), []);
      assert.deepStrictEqual([await page.isHidden('#ffk'), await page.isHidden('#ffk-title'), (await quickPicks(page)).length], [true, true, 0]);
      /* the records the old informational shelf showed are still on the server's list — just never drawn as cards */
      [...STORED_IDS, ...GUIDE_IDS].forEach((id) => assert.ok(records.some((x) => x.id === id && x.comparable === false), id));
      assert.deepStrictEqual(await allCards(page), [], 'no record card anywhere');
      assert.deepStrictEqual(await page.$$('#ffg, #ffg-list, #ffg-title, .ffk--info, .ffk-pick'), []);
      assert.ok(!/browse size guides|for reference only|pending review|body-size guide/i.test(await page.$eval('#ff-step-target', (s) => s.innerText)));
      /* the hero stays the item step's way in */
      assert.strictEqual(await page.isVisible('#ffh'), true);
      assert.deepStrictEqual(await blanks(page), [], 'no blank pill, tile or line');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('UNIQLO: no hoodie or sweatshirt is on the homepage — each has a review still open or a transcription Fynd hasn’t read (the server’s browse null) — and its stored T-shirt chart is outside the hoodie and sweatshirt focus; none is labelled a usable chart', async () => {
      const { records } = await getJson('/api/size-recommendation?records=1');
      const uq = RECORDS.all().filter((r) => r.brand === 'UNIQLO');
      assert.ok(uq.length >= 3);
      uq.filter((r) => QUICK_KINDS.includes(r.category)).forEach((r) => {
        assert.strictEqual(records.find((x) => x.id === r.id).browse, null, r.id);
        assert.ok((r.review && r.review.status === 'pending') || (r.capture && r.capture.how === 'supplied-transcription'), `${r.id}: excluded for a reason the record states`);
      });
      const shirt = uq.find((r) => r.id === 'uniqlo-e455365-supima-cotton-tshirt-us');
      assert.deepStrictEqual([chart.browseEvidence(shirt), shirt.category], ['garment-stored', 'tshirts']);
      const page = await openPage();
      await shelfRead(page);
      const shown = await allCards(page);
      uq.forEach((r) => assert.ok(!shown.includes(r.id), r.id));
      /* nor any other record the server leaves out */
      records.filter((x) => x.browse == null).forEach((x) => assert.ok(!shown.includes(x.id), x.id));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the shelf’s eligibility is the server’s own words, all of them at once: a card only with browse "ready", comparable and garment "verified"; a stored chart, a body guide or anything less is never a card', async () => {
      const page = await openPage();
      const base = { id: 'some-record-us', url: 'https://www.example.com/p/1', brand: 'Brand', name: 'Hoodie', category: 'hoodies' };
      const kinds = await page.evaluate((b) => [
        { browse: 'ready', comparable: true, garment: 'verified' },
        { browse: 'garment-stored', comparable: false, garment: 'unverified' },
        { browse: 'body-guide', comparable: false, garment: 'none', bodyGuide: true },
        { browse: 'garment-stored', comparable: true, garment: 'verified' },
        { browse: 'garment-stored', comparable: false, garment: 'none' },
        { browse: 'body-guide', comparable: true, garment: 'none', bodyGuide: true },
        { browse: 'body-guide', comparable: false, garment: 'none', bodyGuide: false },
        { browse: 'ready', comparable: false, garment: 'verified' },
        { browse: 'ready', comparable: true, garment: 'unverified' },
        { browse: null, comparable: false, garment: 'unverified' },
        { browse: 'pending-review', comparable: false, garment: 'unverified' },
        { browse: 'ready', comparable: true, garment: 'verified', category: 'tshirts' }
      ].map((x) => window.FindFitQuickPicks.kindOf(Object.assign({}, b, x))), base);
      assert.deepStrictEqual(kinds, ['ready', null, null, null, null, null, null, null, null, null, null, null]);
      await page.context().close();
    });

    await test('the ways on, once each: one Paste a size chart, one extension link, one product-link toggle; the chart box (the only one) is hidden at load, opens focused right under the hero, and closes again', async () => {
      const page = await openPage();
      await shelfRead(page);
      const controls = await page.$$eval('#ff-step-target a, #ff-step-target button', (ns) => ns.filter((n) => n.checkVisibility()).map((n) => n.textContent.trim()));
      assert.deepStrictEqual(controls.filter((t) => /Chrome extension/i.test(t)), ['Use the Fynd Chrome extension (install guide, opens in a new tab)']);
      assert.deepStrictEqual(controls.filter((t) => /paste/i.test(t)), ['Paste a size chart', 'Or paste a product link']);
      assert.strictEqual(await page.$('#ffk-empty, #ffk-paste, #ffk-extension'), null, 'no empty-state callout');
      assert.strictEqual(await page.$$eval('textarea', (ts) => ts.length), 1, 'one chart textarea on the page');
      /* the chart box: closed at load, by the attribute and by the layout */
      assert.deepStrictEqual(await page.evaluate(() => { const b = document.getElementById('ffi-chart-paste'); return [b.hidden, getComputedStyle(b).display, document.getElementById('ffi-chart-text').getBoundingClientRect().height]; }), [true, 'none', 0]);
      await page.click('#ffi-chart-toggle');
      assert.deepStrictEqual([await page.isVisible('#ffi-chart-text'), await page.evaluate(() => document.activeElement.id), await page.inputValue('#ffi-chart-text'), await page.getAttribute('#ffi-chart-toggle', 'aria-expanded')], [true, 'ffi-chart-text', '', 'true']);
      assert.strictEqual(await page.evaluate(() => document.getElementById('ffh').nextElementSibling.id), 'ffi-chart-paste', 'opens right under the hero');
      await page.click('#ffi-chart-toggle');
      assert.deepStrictEqual([await page.isHidden('#ffi-chart-paste'), await page.getAttribute('#ffi-chart-toggle', 'aria-expanded')], [true, 'false']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a list from the server with Ready records and others: only the Ready one is a card, under “Fynd Verified Picks”, the others nowhere on the homepage; a forged list calling a body-only record Ready still gets only its body chart from the lookup — never ready, never previewed, nothing compared', async () => {
      const plain = await getJson('/api/size-recommendation?records=1');
      const forged = await getJson('/api/size-recommendation?records=1&comparable=1&garment=verified&bodyGuide=0&verified=1&browse=ready&id=nike-fn3859-club-pullover-fleece-hoodie-us');
      assert.deepStrictEqual(forged, plain, '?records=1 ignores anything the caller adds');
      const FN_ID = 'nike-fn3859-club-pullover-fleece-hoodie-us';
      const page = await openPage(null, null, (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), (route) => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ records: plain.records.map((x) => (x.id === FN_ID ? Object.assign({}, x, { comparable: true, garment: 'verified', browse: 'ready' }) : x)) }) })));
      const posted = [];
      page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
      await page.waitForSelector(`#ffk-list .ffk-pick[data-record-id="${FN_ID}"]`);
      assert.deepStrictEqual((await quickPicks(page)).map((p) => [p.id, p.kind, p.badge, p.action]), [[FN_ID, 'ready', ...QUICK_WORDS.ready]]);
      assert.deepStrictEqual([await page.isVisible('#ffk-title'), await page.textContent('#ffk-title')], [true, 'Fynd Verified Picks']);
      assert.deepStrictEqual(await allCards(page), [FN_ID], 'the others are never cards');
      await page.click(`#ffk-list .ffk-pick[data-record-id="${FN_ID}"]`);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
      assert.strictEqual(await page.isHidden('#ffp'), true);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the records list unreadable: the verified shelf stays hidden — no empty heading — and the hero still stands', async () => {
      const page = await openPage(null, null, (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })));
      await page.waitForTimeout(300);
      assert.deepStrictEqual([await page.isHidden('#ffk'), await page.$('#ffg')], [true, null]);
      assert.strictEqual(await page.isVisible('#ffi-chart-toggle'), true);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body-size guide is no homepage card: Tab from the search goes to the product-link toggle; the same record picked from the search is still its body chart — informational: never ready, no source, no preview, nothing compared', async () => {
      const page = await openPage();
      await shelfRead(page);
      const FN_ID = 'nike-fn3859-club-pullover-fleece-hoodie-us';
      const fn = RECORDS.byId(FN_ID);
      const posted = [];
      page.on('request', (r) => { if (/compare=1/.test(r.url())) posted.push(r.url()); });
      await page.focus('#ffq-input');
      await page.keyboard.press('Tab');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-paste-toggle', 'no card in between');
      /* its link names no record (no product code), so the search's pick is the way to it: the record by its id and own link */
      await typeQuery(page, 'nike club hoodie');
      const asked = page.waitForRequest((r) => /size-recommendation\?chart=/.test(r.url()));
      await page.click('#ffq-list .ff-suggest-option >> nth=0');
      const u = new URL((await asked).url());
      assert.deepStrictEqual([u.searchParams.get('chart'), u.searchParams.get('record')], [fn.product.url, FN_ID]);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
      assert.strictEqual(await page.isHidden('#ffp'), true, 'body measurements are never previewed as garment measurements');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a stored chart, opened by its link (no homepage card): held — its honest status and provenance, its saved measurements read-only, one paste action for the retailer’s chart (the box empty) and hand entry; nothing to tick, never ready, never compared', async () => {
      const Z_ID = 'zara-00761350-basic-relaxed-fit-hoodie-us';
      const z = RECORDS.byId(Z_ID);
      {
        const how = 'link';
        const page = await openPage();
        const posted = [];
        page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
        await pasteLink(page, z.product.url);
        await page.waitForSelector(HELD);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Garment measurements stored · not yet reviewed', how);
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
        assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to tick: never confirmed as the shopper’s own');
        assert.strictEqual(await page.isHidden('#ffp'), true);
        assert.deepStrictEqual((await idOf(page)).provenance, ['record', 'From Zara’s product page']);
        /* the saved measurements: read-only, marked pending review */
        await page.click('#ffi-stored-chart-toggle');
        assert.ok((await page.$$eval('#ffi-stored-chart .size-chart-pending', (ns) => ns.map((n) => n.textContent))).includes('Pending review'));
        assert.strictEqual(await page.$$eval('#ffi-stored-chart input, #ffi-stored-chart textarea, #ffi-stored-chart [contenteditable]', (ns) => ns.length), 0);
        /* the card's ways on: one paste, hand entry — nothing that turns the stored numbers into the shopper's */
        const lines = await page.$$eval('#ffi-found .ffi-card > p, #ffi-found .ffi-card-actions', (ns) => ns.filter((n) => !n.hidden).map((n) => n.textContent.trim()));
        assert.deepStrictEqual(lines.slice(-1), [`${PASTE_RETAILER}Hide saved measurements${BY_HAND}`]);
        assert.ok(!/use (these|saved)|confirm|import (these|saved)|Chrome extension/i.test(await page.textContent('#ffi-found .ffi-card')));
        assert.deepStrictEqual(await blanks(page), [], 'no blank pill, tile or line');
        await page.click('#ffi-found .ffi-paste-chart');
        assert.deepStrictEqual([await page.evaluate(() => document.activeElement.id), await page.inputValue('#ffi-chart-text')], ['ffi-chart-text', ''], 'never prefilled with Fynd’s stored numbers');
        /* Compare pasted chart with the box left empty: asked for a chart, still held, nothing compared */
        await page.click('#ffi-chart-go');
        await page.waitForSelector('#ffi-chart-error.show');
        await page.waitForSelector(HELD);
        await page.waitForTimeout(200);
        assert.deepStrictEqual(posted, []);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('layout, desktop and 375px: the hero’s two actions side by side on desktop and stacked full-width on a phone, each at least 44px tall, the primary first; the paste box opened fits; no sideways scroll, nothing blank', async () => {
      for (const [viewport, phone] of [[{ width: 1440, height: 900 }, false], [{ width: 375, height: 812 }, true]]) {
        const page = await openPage(viewport);
        await shelfRead(page);
        const m = await page.evaluate(() => {
          const box = (id) => document.getElementById(id).getBoundingClientRect();
          const hero = box('ffh');
          const row = document.querySelector('#ffh .ffh-actions').getBoundingClientRect();
          const [a, b] = [box('ffi-chart-toggle'), box('ffh-ext')];
          /* a button's own content wider than its box would be clipped or spill */
          const clipped = ['ffi-chart-toggle', 'ffh-ext'].filter((id) => { const n = document.getElementById(id); return n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1; });
          return { a: [a.top, a.left, a.width, a.height], b: [b.top, b.left, b.width, b.height], aRight: a.right, bRight: b.right, aBottom: a.bottom,
            heroW: hero.width, heroL: hero.left, heroR: hero.right, rowL: row.left, rowR: row.right, rowW: row.width, clipped,
            primaryBg: getComputedStyle(document.getElementById('ffi-chart-toggle')).backgroundColor, secondaryBg: getComputedStyle(document.getElementById('ffh-ext')).backgroundColor,
            scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
        });
        assert.ok(m.a[3] >= 44 && m.b[3] >= 44, JSON.stringify(m));
        assert.notStrictEqual(m.primaryBg, m.secondaryBg, 'the primary looks primary');
        assert.deepStrictEqual(m.clipped, [], `nothing clipped: ${JSON.stringify(m)}`);
        /* both inside the actions row, and so inside the hero */
        assert.ok(m.a[1] >= m.rowL - 0.5 && m.bRight <= m.rowR + 0.5 && m.aRight <= m.rowR + 0.5 && m.b[1] >= m.rowL - 0.5, `inside the row: ${JSON.stringify(m)}`);
        assert.ok(m.rowL >= m.heroL && m.rowR <= m.heroR, `inside the hero: ${JSON.stringify(m)}`);
        if (phone) {
          assert.ok(m.a[1] === m.b[1] && m.b[0] > m.a[0] && m.a[2] === m.b[2], `stacked: ${JSON.stringify(m)}`);
          assert.ok(Math.abs(m.a[2] - m.rowW) < 1 && Math.abs(m.b[2] - m.rowW) < 1, `full width: ${JSON.stringify(m)}`);
          assert.ok(m.b[0] >= m.aBottom, `no overlap: ${JSON.stringify(m)}`);
        } else {
          assert.ok(Math.abs(m.a[0] - m.b[0]) < 1 && m.b[1] > m.a[1], `side by side: ${JSON.stringify(m)}`);
          assert.ok(m.b[1] >= m.aRight, `the extension link starts after the primary’s right edge, no overlap: ${JSON.stringify(m)}`);
        }
        assert.ok(m.scroll <= m.client, JSON.stringify(m));
        assert.deepStrictEqual(await blanks(page), [], 'no blank pill, tile or line');
        await page.click('#ffi-chart-toggle');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'the open paste box fits');
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
      /* a verified pick (in-memory fixture, approvals.json untouched): half the shelf's width on desktop (two to a row), the whole of it at 375px */
      await asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
        for (const [viewport, cols] of [[{ width: 1440, height: 900 }, 2], [{ width: 375, height: 812 }, 1]]) {
          const page = await openPage(viewport);
          await page.waitForSelector('#ffk:not([hidden]) .ffk-pick');
          const m = await page.evaluate(() => {
            const list = document.getElementById('ffk-list').getBoundingClientRect();
            const picks = [...document.querySelectorAll('#ffk-list .ffk-pick')].map((b) => b.getBoundingClientRect());
            return { listW: list.width, widths: picks.map((p) => p.width), heights: picks.map((p) => p.height), scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
          });
          assert.ok(m.widths.length && m.widths.every((w) => Math.abs(w - (m.listW - (cols - 1) * 8) / cols) < 1.5), JSON.stringify(m));
          assert.ok(m.heights.every((h) => h >= 44), JSON.stringify(m.heights));
          assert.ok(m.scroll <= m.client, JSON.stringify(m));
          assert.deepStrictEqual(await blanks(page), [], 'no blank pill, tile or line');
          assert.deepStrictEqual(page.errors, []);
          await page.context().close();
        }
      });
    });

    await test('a verified pick, by keyboard (in-memory fixture, approvals.json untouched): Tab from the search reaches it after the product-link toggle, Enter loads that exact record by its id and own link — no link pasted', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const ID = 'uniqlo-e475378-sweat-pullover-hoodie-us';
      const record = RECORDS.byId(ID);
      const page = await openPage();
      await page.waitForSelector('#ffk:not([hidden]) .ffk-pick');
      await page.focus('#ffq-input');
      await page.keyboard.press('Tab');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-paste-toggle');
      await page.keyboard.press('Tab');
      assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.recordId), ID, 'the verified pick is next in tab order');
      const asked = page.waitForRequest((r) => /size-recommendation\?chart=/.test(r.url()));
      await page.keyboard.press('Enter');
      const u = new URL((await asked).url());
      assert.deepStrictEqual([u.searchParams.get('chart'), u.searchParams.get('record')], [record.product.url, ID]);
      await page.waitForSelector('#ffi-found[data-state="automatic"]');
      assert.strictEqual(await page.isHidden('#ffi-paste'), true, 'no link box opened, nothing pasted');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('an approved record (in-memory fixture, approvals.json untouched) is “Ready to compare” first; its pick is the record path, and the preview sets two numbers beside its size — chest flat, length measured as its chart says — with values, unit and difference, no verdict, nothing sent', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const ID = 'uniqlo-e475378-sweat-pullover-hoodie-us';
      const record = RECORDS.byId(ID);
      const g = record.charts.garment;
      const u = record.units;
      const page = await openPage();
      await page.waitForSelector('#ffk:not([hidden]) .ffk-pick');
      const got = await quickPicks(page);
      assert.deepStrictEqual(got.map((p) => [p.id, p.kind]), quickExpected());
      assert.deepStrictEqual([got[0].id, got[0].badge, got[0].action], [ID, 'Ready to compare', 'Compare']);
      assert.deepStrictEqual([await page.isVisible('#ffk-title'), await page.textContent('#ffk-title')], [true, 'Fynd Verified Picks']);
      /* the Ready record is the only card on the page: its stored-unreviewed and body-only neighbours are never cards */
      assert.deepStrictEqual(got.map((p) => p.id), [ID]);
      assert.deepStrictEqual(await allCards(page), [ID]);
      /* only the record the server calls comparable says so */
      assert.deepStrictEqual(got.filter((p) => p.badge === 'Ready to compare').map((p) => p.id), [ID]);
      assert.ok(!got.some((p) => p.id === 'uniqlo-e475377-sweatshirt-us'), 'its unapproved sibling is not offered');
      const posted = [];
      page.on('request', (r) => { if (/compare=1/.test(r.url())) posted.push(r.url()); });
      const asked = page.waitForResponse((res) => /size-recommendation\?chart=/.test(res.url()));
      await page.click(`#ffk-list .ffk-pick[data-record-id="${ID}"]`);
      /* the exact record: its id, its own stored link, and that link's market the record's own */
      const res = await asked;
      const q = new URL(res.url()).searchParams;
      assert.deepStrictEqual([q.get('chart'), q.get('record')], [record.product.url, ID]);
      assert.strictEqual(chart.checkUrl(record.product.url).market, record.region);
      const answered = (await res.json()).chart;
      assert.deepStrictEqual([answered.from, answered.productId, answered.comparable], ['fynd-record', ID, true]);
      await page.waitForSelector('#ffi-found[data-state="automatic"]');
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitItem.source()), { mode: 'record', productId: ID });
      /* the preview: its own labelled boxes, the chart's unit, the record's own length method, no size chosen for the shopper */
      await page.waitForSelector('#ffp:not([hidden])');
      assert.strictEqual(await page.textContent('#ffp-title'), 'Measurement difference preview');
      assert.match(await page.textContent('#ffp-lead'), /isn’t a fit verdict or a size recommendation\.$/);
      assert.deepStrictEqual(await page.$$eval('#ffp label', (ls) => ls.map((l) => [l.getAttribute('for'), l.textContent])),
        [['ffp-chest', 'Chest width'], ['ffp-length', 'Garment length'], ['ffp-unit', 'Unit'], ['ffp-size', 'Item size']]);
      assert.strictEqual(await page.textContent('#ffp-chest-hint'), 'Measured flat, armpit to armpit.');
      assert.strictEqual(g.dimensions.bodyLength.method, 'center-back-to-hem');
      assert.strictEqual(await page.textContent('#ffp-length-hint'), 'Measured centre back of the neck to hem, the way this item’s chart measures it.');
      assert.deepStrictEqual(await page.$$eval('#ffp-diagram .ffp-arrow-length', (gs) => gs.map((x) => [x.dataset.method, x.getAttribute('display')])),
        [['center-back-to-hem', null], ['high-point-shoulder-to-hem', 'none']]);
      assert.strictEqual(await page.inputValue('#ffp-unit'), u);
      assert.strictEqual(await page.inputValue('#ffp-size'), '');
      assert.deepStrictEqual(await page.$$eval('#ffp-size option', (os) => os.slice(1).map((o) => o.value)), record.sizes.filter((s) => g.sizes[s]));
      assert.deepStrictEqual(await notes(page), ['Choose a size of the item to preview.']);
      /* the shopper's two numbers, one a unit narrower and longer than the record's size M */
      const mChest = g.sizes.M.chestWidth.value;
      const mLength = g.sizes.M.bodyLength.value;
      await page.fill('#ffp-chest', String(mChest - 1));
      await page.fill('#ffp-length', String(mLength + 1));
      await page.selectOption('#ffp-size', 'M');
      const b = await bars(page);
      assert.deepStrictEqual(b.map((x) => [x.dim, x.diff, x.values]), [
        ['chestWidth', `1.0 ${u} wider than yours`, `Size M: ${mChest.toFixed(1)} ${u} · Yours: ${(mChest - 1).toFixed(1)} ${u}`],
        ['bodyLength', `1.0 ${u} shorter than yours`, `Size M: ${mLength.toFixed(1)} ${u} · Yours: ${(mLength + 1).toFixed(1)} ${u}`]]);
      assert.ok(b[0].at > 50 && b[1].at < 50, JSON.stringify(b));
      assert.match(b[0].label, /^Chest: size M is /);
      assert.deepStrictEqual(await page.$$eval('#ffp-result .ffp-ends', (es) => es.map((e) => e.textContent)), ['NarrowerSameWider', 'ShorterSameLonger']);
      assert.strictEqual(await page.textContent('#ffp-result .ffp-disclaimer'), 'Measurement differences only: not a fit verdict or a size recommendation. Compare sizes uses every measurement both garments share.');
      assert.ok(!VERDICT.test(await page.$$eval('#ffp-result .ffp-bar', (bs) => bs.map((x) => x.textContent + x.getAttribute('aria-label')).join(' '))));
      /* the same number: the same, said plainly */
      await page.fill('#ffp-chest', String(mChest));
      assert.strictEqual((await bars(page))[0].diff, 'Same as yours');
      assert.strictEqual((await bars(page))[0].at, 50);
      /* not a number, or out of range: said, and that bar gone */
      await page.fill('#ffp-chest', 'abc');
      assert.match(await page.textContent('#ffp-chest-error'), /^Enter a number between \d+ and \d+ (cm|in)\.$/);
      assert.strictEqual(await page.getAttribute('#ffp-chest', 'aria-invalid'), 'true');
      assert.deepStrictEqual((await bars(page)).map((x) => x.dim), ['bodyLength']);
      /* Enter in a preview box never submits Find Fit's form */
      await page.press('#ffp-length', 'Enter');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, [], 'the preview never asks for a comparison');
      assert.strictEqual(await page.isHidden('#fit-result'), true);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));
    assert.strictEqual(require('../api/_sizing/approvals.json').approvals.length, approvals.length, 'approvals.json is never written');

    await test('a chart the shopper hasn’t ticked gives the preview nothing; once ticked, its own numbers (length from the top of the shoulder, as it says), and switching unit converts both sides — still nothing compared', async () => {
      const page = await openPage(null, `index.html#fynd-chart=${extFragment()}`);
      const posted = [];
      page.on('request', (r) => { if (/compare=1/.test(r.url())) posted.push(r.url()); });
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      await page.waitForSelector('#ffp:not([hidden])');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.previewValues()), null);
      assert.deepStrictEqual(await notes(page), ['Tick “These match the size chart on the product page” above to preview this item’s numbers.']);
      assert.strictEqual(await page.isDisabled('#ffp-size'), true);
      await page.check('#ffi-confirm');
      assert.strictEqual(await page.textContent('#ffp-length-hint'), 'Measured top of the shoulder to hem, the way this item’s chart measures it.');
      assert.deepStrictEqual(await page.$$eval('#ffp-diagram .ffp-arrow-length', (gs) => gs.map((x) => [x.dataset.method, x.getAttribute('display')])),
        [['center-back-to-hem', 'none'], ['high-point-shoulder-to-hem', null]]);
      assert.strictEqual(await page.inputValue('#ffp-unit'), 'cm');
      await page.fill('#ffp-chest', '56');
      await page.fill('#ffp-length', '71');
      await page.selectOption('#ffp-size', 'M');
      assert.deepStrictEqual((await bars(page)).map((x) => [x.dim, x.diff, x.values]), [
        ['chestWidth', '1.0 cm wider than yours', 'Size M: 57.0 cm · Yours: 56.0 cm'],
        ['bodyLength', '1.0 cm shorter than yours', 'Size M: 70.0 cm · Yours: 71.0 cm']]);
      await page.selectOption('#ffp-unit', 'in');
      assert.deepStrictEqual([await page.inputValue('#ffp-chest'), await page.inputValue('#ffp-length')], ['22.0', '28.0']);
      assert.deepStrictEqual((await bars(page)).map((x) => [x.dim, x.diff, x.values]), [
        ['chestWidth', '0.4 in wider than yours', 'Size M: 22.4 in · Yours: 22.0 in'],
        ['bodyLength', '0.4 in shorter than yours', 'Size M: 27.6 in · Yours: 28.0 in']]);
      assert.deepStrictEqual(await page.$$eval('#ffp [data-ffp-unit]', (ns) => ns.map((n) => n.textContent)), ['in', 'in']);
      /* unticked: the numbers are no longer the shopper's confirmed ones, so nothing is set beside them */
      await page.uncheck('#ffi-confirm');
      assert.strictEqual(await page.$$eval('#ffp-result .ffp-bar', (bs) => bs.length), 0);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('another method is never set beside the shopper’s: a chest measured all the way around, or no length on the chart, is said in words, never drawn — and a length entered for one method asks again when the chart measures another', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const raw = extRaw({ tables: [{ rows: [['Size', 'Chest circumference', 'Sleeve length (from shoulder seam)'], ['S', '108', '60'], ['M', '114', '61']], caption: 'Garment measurements (cm)', before: '', visible: true }] });
      const page = await openPage(null, `index.html#fynd-chart=${extFragment(raw)}`);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      await page.check('#ffi-confirm');
      await page.fill('#ffp-chest', '56');
      await page.fill('#ffp-length', '70');
      await page.selectOption('#ffp-size', 'M');
      assert.strictEqual(await page.$$eval('#ffp-result .ffp-bar', (bs) => bs.length), 0);
      assert.deepStrictEqual(await notes(page), [
        'This chart measures chest all the way around, not flat armpit to armpit, so chest isn’t previewed.',
        'This chart doesn’t say how it measures length, so length isn’t previewed.']);
      await page.context().close();

      /* a length typed for "top of the shoulder" (the extension's chart), then an item measured from the centre back */
      const two = await openPage(null, `index.html#fynd-chart=${extFragment()}`);
      await two.waitForSelector('#ffi-found[data-state="assisted"]');
      await two.check('#ffi-confirm');
      const record = RECORDS.byId('uniqlo-e475378-sweat-pullover-hoodie-us');
      const mLength = record.charts.garment.sizes.M.bodyLength.value;
      await two.selectOption('#ffp-unit', record.units);
      await two.fill('#ffp-length', String(mLength));
      await two.click('#ffi-edit');
      await two.waitForSelector('#ffk:not([hidden]) .ffk-pick');
      await two.click('#ffk-list .ffk-pick[data-record-id="uniqlo-e475378-sweat-pullover-hoodie-us"]');
      await two.waitForSelector('#ffi-found[data-state="automatic"]');
      await two.selectOption('#ffp-size', 'M');
      assert.deepStrictEqual((await bars(two)).map((x) => x.dim), [], 'no length bar for a length measured another way');
      assert.ok((await notes(two)).includes('This chart measures length centre back of the neck to hem. Measure yours that way and enter it again to preview it.'), JSON.stringify(await notes(two)));
      await two.fill('#ffp-length', String(mLength));
      assert.deepStrictEqual((await bars(two)).map((x) => [x.dim, x.diff]), [['bodyLength', 'Same as yours']]);
      assert.deepStrictEqual(two.errors, []);
      await two.context().close();
    }));

    await test('the preview at 375px: the diagram above the boxes, nothing wider than the screen', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const page = await openPage({ width: 375, height: 812 });
      await page.waitForSelector('#ffk:not([hidden]) .ffk-pick');
      await page.click('#ffk-list .ffk-pick[data-record-id="uniqlo-e475378-sweat-pullover-hoodie-us"]');
      await page.waitForSelector('#ffp:not([hidden])');
      await page.fill('#ffp-chest', '20');
      await page.fill('#ffp-length', '27');
      await page.selectOption('#ffp-size', 'M');
      await page.waitForSelector('#ffp-result .ffp-bar');
      const m = await page.evaluate(() => {
        const d = document.getElementById('ffp-diagram').getBoundingClientRect();
        const f = document.querySelector('#ffp .ffp-fields').getBoundingClientRect();
        return { diagramBottom: d.bottom, fieldsTop: f.top, scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth };
      });
      assert.ok(m.diagramBottom <= m.fieldsTop + 1, JSON.stringify(m));
      assert.ok(m.scroll <= m.client, JSON.stringify(m));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    console.log('\nstep 01: the garment you own');

    const refLive = (page) => page.$$eval('#ffr-live-results .ffs-card[data-from="live"] .ffs-name', (ns) => ns.map((n) => n.textContent));
    const refSearch = async (page, text, how) => {
      /* the garment's one search, at the top of its card */
      await page.waitForSelector('#ffr-search');
      await page.fill('#ffr-search', text);
      if (how === 'enter') {
        /* Fynd's list answers first; Enter with nothing of it offered searches the shops */
        await page.waitForSelector('#ffr-suggest-box:is([data-state="empty"], [data-state="error"])');
        page.listSaid = await page.textContent('#ffr-suggest-status');
        await page.press('#ffr-search', 'Enter');
      } else await page.click('#ffr-live-go');
      await page.waitForSelector('#ffr-live:not([data-state="loading"])[data-state]');
    };
    const heldStatus = async (page) => {
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])');
      return page.getAttribute('#ffr-held', 'data-status');
    };
    /* an item typed from a record's own chart, as the item's form takes it */
    const byHandFrom = (id, size) => {
      const record = require('../api/_sizing/records').byId(id);
      const g = record.charts.garment;
      return { type: record.category, size, unit: record.units,
        measurements: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.sizes[size][d].value])),
        how: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method])) };
    };
    const compareWithItem = async (page, it) => {
      /* the item's hand entry is offered once a link has failed to give it: the status card's button */
      await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', 'https://shop.example.com/products/plain-hoodie');
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found .ffi-by-hand');
      await page.click('#ffi-found .ffi-by-hand');
      await page.waitForSelector('#ffc-form');
      await page.check(`input[name="ff-type"][value="${it.type}"]`);
      await page.fill('#ffc-size', it.size);
      await page.check(`input[name="ff-unit"][value="${it.unit}"]`);
      for (const [k, v] of Object.entries(it.measurements)) {
        await page.fill(`#ffc-m-${k}`, String(v));
        await page.selectOption(`#ffc-how-${k}`, it.how[k]);
      }
      await page.click('#ff-submit');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
    };
    const UQ_HOODIE_M = byHandFrom('uniqlo-e475378-sweat-pullover-hoodie-us', 'M');

    await test('“nike” finds nothing on Fynd’s list, and Enter searches the shops: live Nike listings, labelled, 20 to a page', async () => {
      const page = await openPage();
      await refSearch(page, 'nike', 'enter');
      /* Fynd's list says it has none, and still names what it is */
      assert.match(page.listSaid, /Nothing on Fynd’s list matches “nike”\. Press Search shops/);
      assert.match(page.listSaid, /Fynd’s list: 5 UNIQLO US products/);
      /* the list's box closes once the shops are searched */
      assert.strictEqual(await page.isHidden('#ffr-suggest-box'), true);
      const shown = await refLive(page);
      assert.strictEqual(shown.length, 20);
      assert.ok(shown.every((n) => /^Nike /.test(n)), shown.join(', '));
      assert.strictEqual(await page.isVisible('#ffr-live-more'), true);
      assert.match(await page.textContent('#ffr-live-note'), /not every retailer/);
      assert.match(await page.textContent('#ffr-live-note'), /only when it holds verified ones for that exact product, or you enter your own/);
      const card = await page.$eval('#ffr-live-results .ffs-card[data-from="live"]', (c) => ({ brand: c.querySelector('.ffs-brand').textContent, pick: c.querySelector('.ffs-pick').textContent, href: c.querySelector('.ffs-open').href }));
      assert.deepStrictEqual([card.brand, card.pick], ['Nike', 'This is mine']);
      assert.match(card.href, /^https:\/\/www\.shop\.example\/p\//);
      /* the shopper's own words, as a paginated search */
      assert.strictEqual(searchBodies[0].paginate, true);
      assert.strictEqual(searchBodies[0].limit, 20);
      assert.deepStrictEqual(searchBodies[0].intent.keywords, ['nike']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('different brands and requests find different garments; Fynd’s own list stays, labelled', async () => {
      const page = await openPage();
      const seen = {};
      /* three new searches, and Fynd's list below: inside a Free day's allowance */
      for (const q of ['adidas sweatshirt', 'zara t-shirt', "levi's jeans"]) {
        await refSearch(page, q);
        seen[q] = await refLive(page);
        assert.ok(seen[q].length > 0, `${q}: ${await page.textContent('#ffr-live-status')} / ${JSON.stringify(searchBodies[searchBodies.length - 1])}`);
      }
      assert.ok(seen['adidas sweatshirt'].every((n) => /^Adidas .*sweatshirt$/.test(n)), seen['adidas sweatshirt'].join(', '));
      assert.ok(seen['zara t-shirt'].every((n) => /^Zara .*t-shirt$/.test(n)));
      assert.ok(seen["levi's jeans"].every((n) => /^Levi's .*jeans$/.test(n)));
      /* UNIQLO: Fynd's own products, labelled as its list */
      await refSearch(page, 'uniqlo sweatshirt');
      const fynd = await page.$$eval('#ffr-live-results .ffs-card[data-from="catalogue"] .ffs-meta', (ns) => ns.map((n) => n.textContent));
      assert.ok(fynd.length >= 1 && fynd.every((m) => /Fynd’s list/.test(m)));
      await page.context().close();
    });

    await test('Load more fetches the provider’s next page for step 01 too, with no repeats, and isn’t a new search', async () => {
      const page = await openPage();
      await refSearch(page, 'hoodie');
      const left = Number((/\((\d+) live (?:search|searches) left today\)/.exec(await page.textContent('#ffr-live-note')) || [])[1]);
      const first = await page.$$eval('#ffr-live-results .ffs-open', (as) => as.map((a) => a.href));
      await page.click('#ffr-live-more');
      await page.waitForSelector('#ffr-live:not([data-state="loading-more"])');
      const all = await page.$$eval('#ffr-live-results .ffs-open', (as) => as.map((a) => a.href));
      assert.deepStrictEqual(all.slice(0, first.length), first);
      assert.ok(all.length > first.length);
      assert.strictEqual(new Set(all).size, all.length);
      assert.deepStrictEqual(sourceCalls.map((c) => c.page), [1, 2]);
      assert.deepStrictEqual(Object.keys(searchBodies[1]), ['cursor']);
      assert.ok(Number.isFinite(left));
      assert.ok(!hits.includes('/api/interpret'), 'the AI interpreter was asked');
      await page.context().close();
    });

    await test('a listing Fynd holds no verified measurements for can be picked, but can’t become your garment without your own measurements — no brand chart, nothing compared', async () => {
      const page = await openPage();
      const compares = [];
      page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push(r.url()); });
      await refSearch(page, 'nike hoodie');
      const href = await page.$eval('#ffr-live-results .ffs-card[data-from="live"] .ffs-open', (a) => a.href);
      await page.click('#ffr-live-results .ffs-card[data-from="live"] .ffs-pick');
      assert.strictEqual(await heldStatus(page), 'listing');
      const said = await page.textContent('#ffr-held');
      assert.match(said, /doesn’t have verified measurements for this exact garment/);
      assert.match(said, /won’t use a general Nike size chart or another model’s measurements/);
      /* Fynd asked its own records about that exact product, by its link */
      assert.ok(hits.some((h) => h === '/api/size-recommendation?check=1'), hits.join(' '));
      /* the listing is kept as the product, the brand from the listing, the kind from its name */
      assert.strictEqual(await page.inputValue('#ffr-product'), href);
      assert.strictEqual(await page.inputValue('#ffr-brand'), 'Nike');
      assert.strictEqual(await page.inputValue('#ffr-type'), 'hoodies');
      assert.strictEqual(await page.$eval('#ffr-manual', (d) => d.open), true);
      if (process.env.FYND_SHOTS) await (await page.$('#ff-step-reference')).screenshot({ path: path.join(process.env.FYND_SHOTS, 'find-fit-step01-listing.png') });
      /* a size alone is not enough: no silent reference */
      await page.selectOption('#ffr-size', 'L');
      await page.click('#ffr-use');
      await page.waitForSelector('#ffr-m-chestWidth-error.show');
      assert.match(await page.textContent('#ffr-m-chestWidth-error'), /no verified measurements for this exact garment/);
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
      assert.deepStrictEqual(compares, []);
      /* the existing fallback: its own measurements, laid flat */
      await page.check('input[name="ff-unit"][value="cm"]');
      for (const [k, v] of Object.entries({ chestWidth: 60, bodyLength: 70, shoulderWidth: 54, sleeveLength: 61 })) await page.fill(`#ffr-m-${k}`, String(v));
      await page.click('#ffr-use');
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      const kept = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fynd:find-fit:reference')));
      /* in the fit profile's own shape: the listing's identity, the label's size, the shopper's measurements */
      assert.deepStrictEqual([kept.garment.anchor.brand, kept.garment.anchor.size, kept.garment.anchor.product.url], ['Nike', 'L', href]);
      assert.deepStrictEqual(kept.garment.anchor.measurements, { unit: 'cm', chestWidth: 60, bodyLength: 70, shoulderWidth: 54, sleeveLength: 61 });
      assert.match(await page.textContent('.ff-ref--visit'), /Measured:/);
      /* and the comparison runs on those measurements, through the existing engine */
      const sent = [];
      page.on('request', (r) => { if (/[?&]candidate=1/.test(r.url())) sent.push(r.postDataJSON()); });
      await compareWithItem(page, UQ_HOODIE_M);
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual(sent[0].reference.garment.anchor.measurements, kept.garment.anchor.measurements);
      assert.ok(await page.getAttribute('#fit-compare', 'data-verdict'));
      await page.context().close();
    });

    await test('a listing Fynd holds a checked record of: its verified measurements are used, compared, saved — and the saved garment stays', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage();
      /* signed in, nothing saved yet */
      await page.goto(`${ORIGIN}/account.html`);
      await page.waitForSelector('#panel-choose:not([hidden])');
      await page.click('#email-button');
      await page.click('#auth-switch');
      await page.waitForSelector('#field-name:not([hidden])');
      await page.fill('#auth-name', 'Ada');
      await page.fill('#auth-email', `ada${Date.now()}@example.com`);
      await page.fill('#auth-password', 'find-fit-search-password');
      await page.fill('#auth-confirm', 'find-fit-search-password');
      await page.click('#auth-submit');
      await page.waitForSelector('#panel-account:not([hidden])');
      /* only the live listing, so the pick is the listing's own path */
      await page.route('**/api/size-recommendation?brands=1', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brands: [], planned: [] }) }));
      await page.goto(`${ORIGIN}/index.html`);
      await refSearch(page, 'uniqlo sweatshirt M');
      const listing = await page.$$eval('#ffr-live-results .ffs-card[data-from="live"] .ffs-open', (as) => as.map((a) => a.href));
      assert.deepStrictEqual(listing, ['https://www.uniqlo.com/us/en/products/E475377-000/00']);
      await page.click('#ffr-live-results .ffs-card[data-from="live"] .ffs-pick');
      assert.strictEqual(await heldStatus(page), 'checked');
      assert.match(await page.textContent('#ffr-held'), /Fynd holds checked garment measurements for this product/);
      /* the size read apart from the words, the product the record's own page */
      assert.strictEqual(await page.inputValue('#ffr-size'), 'M');
      assert.strictEqual(await page.inputValue('#ffr-brand'), 'UNIQLO');
      /* its sizes, from the record; M picked keeps it */
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      const sent = [];
      page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) sent.push(r.postDataJSON()); });
      await compareWithItem(page, UQ_HOODIE_M);
      /* no measurements of the shopper's: the engine used the record's */
      assert.deepStrictEqual(sent[0].reference.garment.anchor, { brand: 'UNIQLO', size: 'M', product: { name: null, url: 'https://www.uniqlo.com/us/en/products/E475377-000/00' } });
      assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
      /* saved with the existing save */
      await page.waitForSelector('#ff-save .ff-save-confirm');
      await page.click('#ff-save .ff-save-confirm');
      await page.waitForSelector('#ff-save[data-state="saved"], #ff-save .ff-save-title:text("Saved")');
      /* and there next time, as a saved garment, through a new search */
      await page.reload();
      await page.waitForSelector('#ff-reference[data-state="saved"]');
      assert.match(await page.textContent('#ff-reference .ff-ref'), /UNIQLO · size M/);
      await page.context().close();
    }));

    await test('a phone-width screen: step 01’s listings in two columns, no sideways scroll, Load more works', async () => {
      const page = await openPage({ width: 390, height: 844 });
      await refSearch(page, 'hoodie');
      const first = (await refLive(page)).length;
      await page.click('#ffr-live-more');
      await page.waitForSelector('#ffr-live:not([data-state="loading-more"])');
      assert.ok((await refLive(page)).length > first);
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(scroll <= 0, `sideways scroll of ${scroll}px`);
      const cols = await page.$eval('#ffr-live-results', (l) => getComputedStyle(l).gridTemplateColumns.split(' ').length);
      assert.strictEqual(cols, 2);
      await page.context().close();
    });

  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
