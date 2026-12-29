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
       order, a code, rows of name and brand · category · line only (no
       chart kind or review status), the arrows,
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
/* what a request to the sizing endpoint is, from its URL (a full address or hits' path + query):
   'telemetry' is FyndMetrics' anonymous aggregate counters (assets/fit-metrics.js →
   Account.sizing.metrics: POST ?metrics=1 and nothing else), sent on its own timer whatever the
   shopper does; 'compare' and 'estimate' ask the engine; any other is a lookup. Not the endpoint: null */
function sizingCall(u) {
  let url;
  try { url = new URL(u, ORIGIN); } catch (err) { return null; }
  if (url.pathname !== '/api/size-recommendation') return null;
  const keys = [...url.searchParams.keys()];
  if (keys.length === 1 && keys[0] === 'metrics' && url.searchParams.get('metrics') === '1') return 'telemetry';
  if (url.searchParams.get('compare') === '1') return 'compare';
  if (url.searchParams.get('estimate') === '1') return 'estimate';
  return 'lookup';
}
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
const TEST_LIMIT_MS = 180000;
/* FYND_TEST_ONLY=<regex> runs the matching tests only (a local aid: the CI runner passes no such variable) */
const ONLY = process.env.FYND_TEST_ONLY ? new RegExp(process.env.FYND_TEST_ONLY) : null;
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  store.reset();
  cache.reset();
  standin.delayMs = 0;
  standin.failNext = 0;
  sourceCalls.length = 0;
  searchBodies.length = 0;
  hits.length = 0;
  /* a hard limit per test: Playwright's action timeout doesn't cover page.evaluate or a page that stops
     answering, so a stuck test fails here rather than holding the run open */
  let timer;
  try {
    await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${TEST_LIMIT_MS / 1000}s`)), TEST_LIMIT_MS); })]);
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${err && err.message ? String(err.message).slice(0, 1500) : err}\n        ${err && err.stack ? err.stack.split("\n").find((l) => /test-find-fit/.test(l)) : ""}`);
  } finally {
    clearTimeout(timer);
  }
}

/* Step 2 folds its search away once an item is identified: Change item opens it again */
async function reopenSearch(page) {
  if (await page.isHidden('#ffi-link-box') && await page.isVisible('#ffi-edit')) await page.click('#ffi-edit');
}
/* Step 1's garment is one line; its Remove, Set as default and closet sit behind Change (the Manage panel) */
async function openManage(page) {
  if (await page.$('#ff-ref-panel[hidden]')) await page.click('#ff-ref-manage');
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
  /* step 1: a garment of the shopper's own with measurements (chest and three more), kept for the
     visit. Find Fit no longer asks for measurements, so this fixture is the garment as the page keeps
     it (sessionStorage 'fynd:find-fit:reference', the fit profile's own shape), restored on load —
     a stand-in for the item-side tests, not a flow a shopper can type */
  const OWN = { type: 'hoodies', size: 'M', unit: 'cm', measurements: { chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 } };
  const visitOf = (g) => ({ type: g.type, garment: { favorite: 'perfect', line: null, anchor: { brand: null, size: g.size, measurements: Object.assign({ unit: g.unit }, g.measurements) } } });
  /* kept before the page first opens (once: a reload keeps what the page itself kept since) */
  async function seedGarment(context, g = OWN) {
    await context.addInitScript((v) => {
      try {
        if (sessionStorage.getItem('fynd:test:seeded')) return;
        sessionStorage.setItem('fynd:test:seeded', '1');
        sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v));
      } catch (err) { /* no storage */ }
    }, visitOf(g));
  }
  /* kept now, on an open page: stored, and the page opened again to restore it */
  async function ownGarment(page, g = OWN) {
    await page.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), visitOf(g));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
  }
  /* step 2: it opens by itself after Use this garment; a garment kept earlier waits behind Next.
     Wait for whichever of the two the page reaches, and press Next only while step 2 is still closed */
  async function toItem(page) {
    const state = await (await page.waitForFunction(() => {
      if (!document.getElementById('ff-step-target').hidden) return 'open';
      const next = document.getElementById('ff-next');
      const bar = next && next.parentElement;
      return next && !next.disabled && bar && bar.offsetParent !== null && next.offsetParent !== null ? 'next' : false;
    })).jsonValue();
    if (state === 'next' && await page.isHidden('#ff-step-target')) {
      /* Playwright presses only a visible button: should step 2 open by itself in the meantime, Next is
         hidden and the press is let go — the wait below still requires step 2 to be open */
      await page.click('#ff-next', { timeout: 3000 }).catch(async (err) => { if (await page.isHidden('#ff-step-target')) throw err; });
    }
    await page.waitForSelector('#ff-step-target:not([hidden])');
  }
  /* a page as a shopper reaches the item: their garment kept (step 1) and Next pressed —
     or, with { step: 1 }, the page as it opens, on step 1 */
  async function openPage(viewport, at, before, opts) {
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
    /* the page's own clock, made controllable: it runs as it always does unless a test holds it (hold, below) */
    await context.clock.install();
    if (!(opts && opts.step === 1)) await seedGarment(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err && err.message));
    page.errors = errors;
    await page.goto(`${ORIGIN}/${at || 'index.html'}`, { waitUntil: 'domcontentloaded' });
    if (opts && opts.step === 1) {
      await page.waitForSelector('#ff-reference .ffr-form', { state: 'attached' });
      return page;
    }
    await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    await toItem(page);
    /* in the page: an item already found (from the extension) folds the search away */
    await page.waitForSelector('#ffq-input', { state: at ? 'attached' : 'visible' });
    return page;
  }
  try {
    console.log('\nthe item: typed casually, picked from Fynd’s own list');

    const { approvals } = require('../api/_sizing/approvals.json');
    /* a list's rows: each one's name, its kind (the type pill) and any Different type note, its
       brand · category · line, and every part it holds (what it reads as, whole). Step 2's rows
       (is-rich) hold a photo or outline, then the name and meta, then a chevron: there the meta is
       its brand · category · line, and its style code is read apart (style) */
    const rowsIn = (page, list) => page.$$eval(`${list} .ff-suggest-option`, (ns) => ns.map((n) => {
      const pill = n.querySelector('.ff-suggest-head .ff-type-pill');
      const differs = n.querySelector('.ff-suggest-head .ff-suggest-differs');
      const rich = n.classList.contains('is-rich');
      const said = n.querySelector('.ff-suggest-meta .ff-suggest-said');
      const style = n.querySelector('.ff-suggest-meta .ff-suggest-code');
      const media = n.querySelector('.ff-suggest-media');
      const img = media && media.querySelector('img');
      return {
        code: n.dataset.code || null, from: n.dataset.from,
        name: n.querySelector('.ff-suggest-name').textContent,
        meta: rich ? (said ? said.textContent : '') : n.querySelector('.ff-suggest-meta').textContent,
        style: style ? style.textContent : null,
        shell: rich ? [...n.children].map((c) => c.className) : null,
        media: media ? media.dataset.media : null, image: img ? img.getAttribute('src') : null,
        type: pill ? pill.textContent : null, typeId: n.dataset.type || null, differs: differs ? differs.textContent : null,
        readiness: n.dataset.readiness, parts: [...(rich ? n.querySelector('.ff-suggest-body') : n).children].map((c) => c.className),
        head: [...n.querySelector('.ff-suggest-head').children].map((c) => c.className), text: n.textContent,
        kind: n.querySelector('.ff-suggest-kind') ? [...n.querySelector('.ff-suggest-kind').children].map((c) => c.className) : null,
        /* nothing inside an option can take focus or be pressed on its own */
        controls: n.querySelectorAll('a, button, input, select, textarea, [tabindex], [role]').length
      };
    }));
    const options = (page) => rowsIn(page, '#ffq-list');
    /* a clean row: the name with its kind beside it when known (and, in step 2, a Different type note),
       then the brand · category · line, nothing else — no chart kind, no review status */
    const ROW_LABELS = /verified|published|measurement|body-size|size chart|chart only|measure your|checked/i;
    const cleanRow = (o) => {
      /* step 2: its photo or outline first and a chevron last, and its own code said as its style, never another */
      if (o.shell) {
        assert.deepStrictEqual(o.shell, ['ff-suggest-media', 'ff-suggest-body', 'ff-suggest-chevron'], JSON.stringify(o));
        assert.ok(['photo', 'outline'].includes(o.media), JSON.stringify(o));
        assert.strictEqual(o.style, o.code ? `Style ${o.code}` : null, JSON.stringify(o));
      }
      assert.deepStrictEqual(o.parts, ['ff-suggest-head', 'ff-suggest-meta'], JSON.stringify(o));
      assert.deepStrictEqual(o.head, ['ff-suggest-name'].concat(o.type ? ['ff-suggest-kind'] : []), JSON.stringify(o));
      if (o.type) assert.deepStrictEqual(o.kind, ['ff-type-pill'].concat(o.differs ? ['ff-suggest-differs'] : []), JSON.stringify(o));
      assert.strictEqual(o.text, o.name + (o.type ? ` ${o.type}` : '') + (o.differs ? ` ${o.differs}` : '') + o.meta + (o.style ? `${o.meta ? ' ' : ''}${o.style}` : ''), JSON.stringify(o));
      assert.strictEqual(o.controls, 0, `no control inside the option: ${o.text}`);
      assert.ok(!ROW_LABELS.test(o.text), `no chart or review label in the row: ${o.text}`);
    };
    const typeQuery = async (page, text) => {
      await reopenSearch(page);
      await page.fill('#ffq-input', '');
      await page.type('#ffq-input', text, { delay: 15 });
      await page.waitForSelector('#ffq-box:not([hidden]):not([data-state="loading"])[data-state]');
    };
    /* Step 2 searches the online stores 400ms after the last keystroke (AUTO_WAIT). A test that acts in the moment before
       that — presses Search shops, picks, tabs, or reads what is shown before any search — holds the page's clock: typed
       then, the words get Fynd's list's own 250ms (typeHeld) and nothing more, so the pause comes only when the test runs
       it (runPause) or lets the clock go again (release). How long Fynd's list takes to answer no longer decides who
       searched first. While held, nothing in the page that waits on a timer or a frame moves on by itself. */
    const hold = async (page) => {
      /* paused a moment ahead of the page's own time; a page whose clock passed that moment on the way is asked again */
      for (let tries = 0; ; tries += 1) {
        try { return await page.clock.pauseAt(await page.evaluate(() => Date.now() + 5)); } catch (err) { if (tries >= 5 || !/fast-forward to the past/.test(String(err && err.message))) throw err; }
      }
    };
    const typeHeld = async (page, text) => {
      await reopenSearch(page);
      await page.fill('#ffq-input', '');
      await page.type('#ffq-input', text, { delay: 15 });
      await page.clock.runFor(300);
      await page.waitForSelector('#ffq-box:not([hidden]):not([data-state="loading"])[data-state]');
    };
    const runPause = (page) => page.clock.runFor(150);
    const release = (page) => page.clock.resume();

    await test('the landing screen is the search and one quiet product-link line, nothing else: no “Compare any item” card, no Paste a size chart or extension row, nothing put in their place', async () => {
      const page = await openPage();
      assert.deepStrictEqual(await matched(page, '#ffh, #ffh-title, #ffh-lead, #ffh-ext, .ffh-actions, .ffh-paste'), [], 'the hero card is gone');
      assert.ok(!/Compare any item|Paste a retailer’s garment size chart or use the Fynd extension/.test(await page.textContent('#ff-step-target')));
      /* no Paste a size chart or extension row, and nothing promoting either in its place */
      assert.deepStrictEqual(await matched(page, '#ffi-tools, #ffi-chart-toggle, #ffi-ext-link'), []);
      assert.ok(!/Paste a size chart|Chrome extension|Fynd extension|install guide/i.test(await page.$eval('#ff-step-target', (s) => s.innerText)), 'no paste or extension prompt on the landing screen');
      /* the search: first, labelled as before */
      assert.strictEqual(await page.getAttribute('#ffq-input', 'placeholder'), 'e.g. Nike Club or Uniqlo hoodie');
      assert.strictEqual(await page.isVisible('#ffq-input'), true);
      assert.strictEqual(await page.textContent('label[for="ffq-input"]'), 'Search for the item');
      assert.strictEqual(await page.textContent('#ff-step-target-title'), 'Step 2 · The item you’re considering');
      assert.strictEqual(await page.isVisible('#ffi-link'), false, 'the link box waits behind its toggle');
      assert.strictEqual((await page.textContent('#ffi-ext-tip')).replace(/\s+/g, ' ').trim(), 'Or paste a product link');
      assert.deepStrictEqual(await page.$$eval('#ffi-link-box > *', (ns) => ns.map((n) => n.id)), ['ffq', 'ffi-ext-tip', 'ffi-paste', 'ffi-chart-paste', 'ffk', 'ffi-change-cancel'], 'the search, a product link, and the Paste Size Chart box');
      /* the Paste Size Chart box waits, closed, until a card or "Use this item anyway" opens it */
      assert.strictEqual(await page.isHidden('#ffi-chart-paste'), true);
      /* no measurement form, preview or unit choice anywhere in step 2 */
      assert.deepStrictEqual(await matched(page, '#ffp, #ff-manual, #ffc-form, #ff-units-strip, input[name="ff-unit"], #ff-step-target input[data-measure]'), []);
      /* no primary action in the item's entry before anything is found: the card that carried one is gone */
      assert.deepStrictEqual(await page.$$eval('#ffi-link-box .btn-primary', (bs) => bs.filter((b) => b.checkVisibility()).map((b) => b.textContent)), []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* a Fynd record no person has approved: held on the item's card — shown on request, never compared */
    const HELD = '#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]';
    await test('"uniqlo hoodie" typed in lowercase, and partial words in any order, find the matches; the arrows and Enter pick one, and it is looked up at once', async () => {
      const page = await openPage();
      hits.length = 0;
      /* the words typed before any pause (the clock held): Fynd's own list answers them, and nothing else is asked */
      await hold(page);
      await typeHeld(page, 'uniqlo hoodie');
      let got = await options(page);
      assert.ok(got.some((o) => o.name === 'Sweat Pullover Hoodie'), JSON.stringify(got));
      assert.ok(got.some((o) => o.name === 'Sweat Oversized Pullover Hoodie'));
      /* partial words, in another order, another case */
      await typeHeld(page, 'HOOD oversiz uniq');
      got = await options(page);
      assert.deepStrictEqual(got.map((o) => o.name), ['Sweat Oversized Pullover Hoodie']);
      /* a product code */
      await typeHeld(page, '471808');
      assert.deepStrictEqual((await options(page)).map((o) => o.name), ['Sweat Oversized Pullover Hoodie']);
      /* a record outside the catalogue: found by brand and kind */
      await typeHeld(page, 'zara hood');
      got = await options(page);
      assert.ok(got.length >= 1 && got.every((o) => /hoodie/i.test(o.name)), JSON.stringify(got));
      /* the server's status rides on the row unseen: unverified while nothing is approved, verified only from
         approvals.json — and every row reads as its name and brand · category · line alone */
      await typeHeld(page, 'uniqlo hoodie');
      got = await options(page);
      const hoodie = got.find((o) => o.name === 'Sweat Pullover Hoodie');
      if (!approvals.length) {
        assert.strictEqual(hoodie.readiness, 'unverified');
        assert.ok(got.every((o) => o.readiness !== 'verified'), 'nothing is verified without an approval');
      }
      got.forEach(cleanRow);
      /* typing, before the pause, spends no live product search and asks no AI, and the list says how far it reaches */
      assert.deepStrictEqual(hits.filter((h) => h === '/api/search' || h === '/api/interpret'), []);
      assert.match(await page.textContent('#ffq-status'), /^Fynd catalog · \d+ match(es)?$/);
      await typeHeld(page, 'patagonia fleece');
      assert.strictEqual(await page.textContent('#ffq-status'), 'No match in Fynd’s catalog');
      assert.deepStrictEqual(hits.filter((h) => h === '/api/search' || h === '/api/interpret'), [], 'nor does a search with no match');
      await typeHeld(page, 'uniqlo hoodie');
      /* keyboard: down, down, up lands on the first; Escape closes; Enter picks */
      await page.press('#ffq-input', 'ArrowDown');
      await page.press('#ffq-input', 'ArrowDown');
      await page.press('#ffq-input', 'ArrowUp');
      assert.strictEqual(await page.getAttribute('#ffq-input', 'aria-activedescendant'), 'ffq-opt-0');
      await page.press('#ffq-input', 'Escape');
      assert.strictEqual(await page.isHidden('#ffq-box'), true);
      assert.strictEqual(await page.getAttribute('#ffq-input', 'aria-expanded'), 'false');
      await page.type('#ffq-input', ' ');
      await page.clock.runFor(300);
      await page.waitForSelector('#ffq-box[data-state="ready"]');
      const order = (await options(page)).map((o) => o.name);
      const target = order.indexOf('Sweat Pullover Hoodie');
      for (let i = 0; i <= target; i += 1) await page.press('#ffq-input', 'ArrowDown');
      await page.press('#ffq-input', 'Enter');
      await release(page);
      /* picked: no confirmation step — the item is looked up straight away (an unapproved record: held, never compared) */
      await page.waitForSelector(HELD);
      assert.strictEqual(await page.isHidden('#ffq-box'), true);
      assert.match(await page.textContent('#ffi-head .ffi-name'), /Sweat Pullover Hoodie/);
      assert.ok(hits.some((h) => /size-recommendation\?chart=https%3A%2F%2Fwww\.uniqlo\.com%2Fus%2Fen%2Fproducts%2FE475378/.test(h)), 'the pick went to the existing link lookup');
      assert.strictEqual(await page.inputValue('#ffi-link'), 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      /* clicking a match picks it too */
      await page.click('#ffi-edit');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffq-input');
      await typeQuery(page, 'oversized hoodie');
      await page.click('#ffq-list .ff-suggest-option >> nth=0');
      await page.waitForFunction(() => /Oversized/.test((document.querySelector('#ffi-head .ffi-name') || {}).textContent || ''));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Or paste a product link opens the existing link box, and Check link still runs the lookup', async () => {
      const page = await openPage();
      await reopenSearch(page);
      await page.click('#ffi-paste-toggle');
      assert.strictEqual(await page.isVisible('#ffi-link'), true);
      assert.strictEqual(await page.isVisible('#ffq-input'), false);
      assert.strictEqual(await page.getAttribute('#ffi-paste-toggle', 'aria-expanded'), 'true');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-link');
      await page.fill('#ffi-link', 'https://www.uniqlo.com/us/en/products/E475377-000/00');
      await page.click('#ffi-link-go');
      await page.waitForSelector(HELD);
      assert.match(await page.textContent('#ffi-head .ffi-name'), /Sweatshirt/);
      /* a link that isn't one: said so, as before */
      await page.click('#ffi-edit');
      await page.fill('#ffi-link', 'not a link');
      await page.click('#ffi-link-go');
      assert.match(await page.textContent('#ffi-link-error'), /full address/);
      /* and back to searching */
      await reopenSearch(page);
      await page.click('#ffi-paste-toggle');
      assert.strictEqual(await page.isVisible('#ffq-input'), true);
      assert.strictEqual(await page.isVisible('#ffi-link'), false);
      /* a link pasted into the search box is offered as Check product link, and pressed goes to the link box's own lookup */
      await page.fill('#ffq-input', 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      assert.strictEqual(await page.textContent('#ffq-url-go'), 'Check product link: uniqlo.com');
      await page.click('#ffq-url-go');
      await page.waitForFunction(() => document.getElementById('ffi-found').dataset.state === 'incomplete' && /Sweat Pullover Hoodie/.test(document.querySelector('#ffi-head .ffi-name').textContent));
      assert.strictEqual(await page.inputValue('#ffi-link'), 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* a page Fynd never fetched: the way on, said without the server's policy words */
    /* a shop Fynd doesn't read: said plainly; pasting its chart leads (every shopper can), the extension the other way */
    const EXT_SAID = 'Fynd doesn’t read this shop’s pages itself, so it has no size chart for this product yet.';
    const PASTE_HINT = 'Copy the size chart from the product page — its headings and every size — and paste it here. Have the Fynd extension? Press its icon on the product page instead.';
    const PASTE_FIRST = [['btn btn-primary ffi-paste-chart', 'Paste its size chart']];
    await test('an item with no garment measurements says a size chart is needed — nothing guessed, nothing compared', async () => {
      const page = await openPage();
      hits.length = 0;
      await typeQuery(page, 'uniqlo merino crew');
      const got = await options(page);
      const i = got.findIndex((o) => o.readiness === 'none');
      assert.ok(i >= 0, JSON.stringify(got));
      cleanRow(got[i]);
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      /* one card, inside the item's card: the page was never fetched (the server's reason kept on the card,
         its policy words not shown), the product's own page to open, and hand entry as one quiet line */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card', (ns) => ns.length), 1);
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-card', 'data-reason'), 'unreviewed');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'We don’t have this product’s size chart yet');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), EXT_SAID);
      assert.ok(!/confirmed|allows|robots|terms|permitted|fetch/i.test(await page.textContent('#ffi-found .ffi-card')), 'no policy words');
      assert.strictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'From Fynd’s list — not verified', 'no stored chart: never “Unverified chart”');
      assert.ok(['unavailable', 'body-only', 'incomplete', 'error'].includes(await page.getAttribute('#ffi-found', 'data-state')));
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true, 'no measurements to compare');
      /* a record holding only a body chart: the same clean row, and never compared with a garment. Its link
         carries no product code, so the pick names its record (?record=<id>): the server answers with that
         record's stored body chart, because the link is exactly the record's own */
      await typeQuery(page, 'nike club hoodie');
      const nike = await options(page);
      assert.deepStrictEqual(nike.map((o) => [o.name, o.readiness]), [[require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us').product.name, 'none']], JSON.stringify(nike));
      nike.forEach(cleanRow);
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
      assert.strictEqual(await page.$('#ffi-head .ffi-brand'), null);
      assert.strictEqual(await page.textContent('#ffi-head .ffi-name'), 'Nike Club Men' + "'" + 's Pullover Fleece Hoodie');
      /* its kind as the record files it (hoodies); the record names its retailer as its brand (Nike), so the shop isn't said again */
      assert.strictEqual(await page.textContent('#ffi-head .ffi-meta'), 'Hoodie · Style FN3859');
      /* the record's own chart, unverified, its sizes as stored: no garment measurements, nothing to compare */
      /* its chart's source as the record establishes it: Nike's size chart page, which its product page links to */
      assert.strictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'From Nike’s body-size guide');
      assert.deepStrictEqual([await page.$('#ffi-card-title'), await page.$$eval('#ffi-found h3, #ffi-found h4, #ffi-found .ffi-sct-name', (hs) => hs.map((h) => h.textContent))], [null, ["Nike Size Guide · Gender Neutral (Men's Based)"]], 'one heading: whose guide it is and its published title');
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-sct-table thead th', (ts) => ts.slice(1).map((t) => t.textContent)), fn3859.bodyGuide.sizes.filter((s) => !/ Tall$/.test(s)), 'the guide’s regular columns first; its Tall ones behind the toggle');
      assert.strictEqual(fn3859.charts.garment, undefined);
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'href'), FN3859_URL);
      assert.strictEqual(await page.$('#ffi-found .ffi-open'), null, 'a stored chart: no product-page button');
      assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-by-hand, #ffi-found .ffi-paste-chart'), [], 'a body-size guide is information only: no action of its own');
      assert.ok(!(await page.$$eval('#ffi-found a', (as) => as.map((a) => a.href))).some((h) => /^https:\/\/www\.nike\.com\/?$/.test(h)), 'never Nike' + "'" + 's home page');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), [], 'nothing compared');
      /* links given by hand afterwards name no record — not even FN3859's own link, the pick's hint notwithstanding */
      const byHand = async (url) => {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await reopenSearch(page); if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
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
      assert.notStrictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'From Nike’s body-size guide', 'no record: never its source');
      assert.deepStrictEqual(await matched(page, '#ffi-found #ffi-sct'), [], 'no stored chart carried over');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* ---------- the item's card: who it is, where it came from, and one status card ---------- */
    console.log('\nthe item’s card: its identity, and one status card when no chart can be compared');
    const BRANDS = require('../api/_sizing/brands');
    const catalogued = (code) => BRANDS.browse(BRANDS.get('uniqlo'), { q: code }).products.find((p) => p.code === code);
    /* an item typed from a record's own chart, as the item's form takes it */
    const byHandFrom = (id, size) => {
      const record = require('../api/_sizing/records').byId(id);
      const g = record.charts.garment;
      return { type: record.category, size, unit: record.units,
        measurements: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.sizes[size][d].value])),
        how: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method])) };
    };
    const UQ_HOODIE_M = byHandFrom('uniqlo-e475378-sweat-pullover-hoodie-us', 'M');
    /* a comparable item, typed by hand in step 2: the hand entry is offered once a link has failed to
       give it (the status card's button). The Compare area appears only once it passes */
    const itemByHand = async (page, it) => {
      await reopenSearch(page);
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
      await page.waitForSelector('.ff-action:not([hidden])');
    };
    const pasteLink = async (page, url) => {
      await reopenSearch(page); if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', url);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
    };
    const idOf = (page) => page.$eval('#ffi-head .ffi-id', (n) => ({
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
      await page.waitForSelector('#ffi-head[data-state="incomplete"] .ffi-media img');
      await page.waitForFunction(() => document.querySelector('#ffi-head .ffi-media img').complete);
      const record = require('../api/_sizing/records').byId('uniqlo-e475378-sweat-pullover-hoodie-us');
      assert.deepStrictEqual(await idOf(page), {
        img: hoodie.imageUrl, loaded: true, fallback: null, brand: 'UNIQLO', name: 'Sweat Pullover Hoodie',
        meta: `Hoodie · Style ${record.product.code}`,
        provenance: ['record', 'From UNIQLO’s product page'],
        store: [record.product.url, '_blank', 'View on store'] });
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'rel'), 'noopener noreferrer');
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
        assert.deepStrictEqual(id.provenance, ['approved-record', 'Measurements checked by Fynd']);
        /* its photo didn't load here: the garment's kind instead, never a broken image */
        await again.waitForSelector('#ffi-head .ffi-media.is-empty');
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
      assert.deepStrictEqual([other.img, other.fallback, other.brand, other.name], [null, [true, null], 'UNIQLO', 'Product from uniqlo.com']);
      assert.deepStrictEqual(other.provenance, ['link', 'From external link · Not verified']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* ---------- a link's product preview, the same in both steps (assets/product-preview.js) ----------
       ILLUSTRATIVE: invented shop addresses and answers, served by stubbed routes — no real retailer */
    const TRUST = 'From external link · Not verified';
    const PV_URL = 'https://shop.example.com/products/the-harbour-zip-hoodie/84568';
    const pvAnswer = (url, over) => Object.assign({ title: 'Harbour Zip Hoodie (read)', brand: 'Example Brand', retailer: 'Example Shop', image: null, url,
      canonicalUrl: null, sourceDomain: 'shop.example.com', previewSource: 'og_jsonld', sku: null, category: null, verified: false }, over || {});
    const unreadChart = (url, preview) => ({ status: 'unavailable', reason: 'unreviewed', product: null, retailer: 'shop.example.com', source: { title: null, url, kind: 'product-page' },
      guides: [], market: null, charts: [], sizes: [], verification: 'not-verified', note: 'Fynd hasn’t confirmed that this retailer allows its pages to be read automatically, so it didn’t fetch this one.', preview });
    const step1Card = (page) => page.$eval('#ffr-product-head', (n) => ({
      preview: n.dataset.preview || null,
      name: n.querySelector('.ffr-product-name').textContent,
      meta: n.querySelector('.ffr-product-meta') ? n.querySelector('.ffr-product-meta').textContent : null,
      where: n.querySelector('.ffr-product-where') ? n.querySelector('.ffr-product-where').textContent : null,
      trust: n.querySelector('.ffr-product-trust .ffi-provenance') ? n.querySelector('.ffr-product-trust .ffi-provenance').textContent : null,
      store: n.querySelector('.ffr-product-store') ? n.querySelector('.ffr-product-store').getAttribute('href') : null,
      outline: Boolean(n.querySelector('.ffr-product-media svg'))
    }));
    const fitsWidth = (page, sel) => page.evaluate((s) => {
      const box = document.querySelector(s).getBoundingClientRect();
      return { page: document.documentElement.scrollWidth <= window.innerWidth, card: box.left >= 0 && box.right <= window.innerWidth + 0.5 };
    }, sel);

    await test('a link pasted in step 2: its card at once from the link, filled from the lookup’s own answer (no second request), and kept with Paste size chart when no chart is found', async () => {
      const page = await openPage();
      const previews = [];
      page.on('request', (r) => { if (/[?&]preview=/.test(r.url())) previews.push(r.url()); });
      let release;
      const held = new Promise((r) => { release = r; });
      await page.route('**/api/size-recommendation?chart=*', async (route) => { await held; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: unreadChart(PV_URL, pvAnswer(PV_URL)) }) }); });
      await reopenSearch(page); if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', PV_URL);
      await page.press('#ffi-link', 'Enter');
      /* before any answer: the card, from the link alone */
      await page.waitForSelector('#ffi-found[data-state="loading"]');
      await page.waitForSelector('#ffi-head .ffi-id[data-preview="link"]');
      const early = await idOf(page);
      assert.deepStrictEqual([early.img, early.brand, early.name, early.meta, early.provenance, early.store],
        [null, null, 'The Harbour Zip Hoodie', 'at shop.example.com', ['link', TRUST], [PV_URL, '_blank', 'View on store']]);
      release();
      await page.waitForSelector('#ffi-found[data-state="unavailable"]');
      const after = await idOf(page);
      assert.deepStrictEqual([after.brand, after.name, after.meta, after.provenance], ['Example Brand', 'Harbour Zip Hoodie (read)', 'at Example Shop · shop.example.com', ['link', TRUST]]);
      /* a preview's name is identity only: no kind is read from it — the shopper says it */
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.type()), null);
      assert.deepStrictEqual(previews, [], 'step 2 reads its preview from the chart answer: no request of its own');
      /* no chart: the card stays, with Paste size chart; opening the paste box keeps it in view */
      await page.waitForSelector('#ffi-found .ffi-paste-chart');
      await page.click('#ffi-found .ffi-paste-chart');
      await page.waitForSelector('#ffi-chart-text', { state: 'visible' });
      assert.strictEqual(await page.isVisible('#ffi-head .ffi-id[data-preview="link"]'), true, 'the preview stays while the chart is pasted');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false, 'a preview is nothing to compare');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a link pasted in step 1: its card at once, filled from one ?preview= answer, kept when that fails; an older link’s answer never lands on a newer card', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
      const OLD = 'https://shop.example.com/products/older-crew-sweatshirt/1111';
      const asked = [];
      let releaseOld;
      const heldOld = new Promise((r) => { releaseOld = r; });
      let releaseNew;
      const heldNew = new Promise((r) => { releaseNew = r; });
      await page.route('**/api/size-recommendation?preview=*', async (route) => {
        const u = new URL(route.request().url()).searchParams.get('preview');
        asked.push(u);
        if (u === OLD) { await heldOld; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, preview: pvAnswer(OLD, { title: 'STALE Older Crew' }) }) }); }
        await heldNew;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, preview: pvAnswer(u) }) });
      });
      /* the older link first, its metadata held */
      await page.fill('#ffr-search', OLD);
      await page.press('#ffr-search', 'Enter');
      await page.waitForSelector('#ffr-product-head[data-preview="url_slug"]');
      assert.strictEqual((await step1Card(page)).name, 'Older Crew Sweatshirt');
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      await page.click('#ffr-change');
      /* then the newer one: its card at once from the link */
      await page.fill('#ffr-search', PV_URL);
      await page.press('#ffr-search', 'Enter');
      await page.waitForFunction(() => /Harbour/.test((document.querySelector('#ffr-product-name, #ffr-product-head .ffr-product-name') || {}).textContent || ''));
      assert.deepStrictEqual(await step1Card(page), { preview: 'url_slug', name: 'The Harbour Zip Hoodie', meta: null, where: 'at shop.example.com', trust: TRUST, store: PV_URL, outline: true });
      releaseNew();
      await page.waitForSelector('#ffr-product-head[data-preview="og_jsonld"]');
      /* the older answer arrives last: nothing on the newer card changes */
      releaseOld();
      await page.waitForTimeout(200);
      const card = await step1Card(page);
      assert.deepStrictEqual(card, { preview: 'og_jsonld', name: 'Harbour Zip Hoodie (read)', meta: 'Example Brand', where: 'at Example Shop · shop.example.com', trust: TRUST, store: PV_URL, outline: true });
      assert.deepStrictEqual(asked, [OLD, PV_URL], 'one request per link');
      /* the same link again: answered from the first request, never asked twice */
      await page.click('#ffr-change');
      await page.fill('#ffr-search', PV_URL);
      await page.press('#ffr-search', 'Enter');
      await page.waitForSelector('#ffr-product-head[data-preview="og_jsonld"]');
      assert.deepStrictEqual(asked, [OLD, PV_URL]);
      /* the brand shown is the page's; the brand kept with the garment is only the server's */
      assert.strictEqual(await page.inputValue('#ffr-brand'), '');
      /* its sizes are still the label's, the existing size step */
      await page.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* metadata refused (an error answer): the card from the link stays */
      const failing = await openPage(null, null, null, { step: 1 });
      await failing.waitForSelector('#ff-reference .ffr-form #ffr-search');
      await failing.route('**/api/size-recommendation?preview=*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":"x"}' }));
      await failing.fill('#ffr-search', PV_URL);
      await failing.press('#ffr-search', 'Enter');
      await failing.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      const kept = await step1Card(failing);
      assert.deepStrictEqual([kept.preview, kept.name, kept.trust], ['url_slug', 'The Harbour Zip Hoodie', TRUST]);
      assert.strictEqual(/error|500|fetch/i.test(await failing.textContent('#ffr-pick')), false, 'nothing about the failure shown');
      assert.deepStrictEqual(failing.errors, []);
      await failing.context().close();
    });

    await test('step 1 and step 2 show the same link the same way: title, brand, where it is sold and its site, and the same trust words — and fit at 320px and 375px', async () => {
      const shown = {};
      for (const width of [320, 375]) {
        /* step 2 */
        const two = await openPage({ width, height: 800 });
        await two.route('**/api/size-recommendation?chart=*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: unreadChart(PV_URL, pvAnswer(PV_URL)) }) }));
        await reopenSearch(two); if (await two.isHidden('#ffi-link')) await two.click('#ffi-paste-toggle');
        await two.fill('#ffi-link', PV_URL);
        await two.press('#ffi-link', 'Enter');
        await two.waitForSelector('#ffi-found[data-state="unavailable"]');
        const id = await idOf(two);
        assert.deepStrictEqual(await fitsWidth(two, '#ffi-head .ffi-id'), { page: true, card: true }, `step 2 at ${width}px`);
        const media2 = await two.$eval('#ffi-head .ffi-media', (n) => [Math.round(n.getBoundingClientRect().width), Math.round(n.getBoundingClientRect().height)]);
        assert.deepStrictEqual(media2, [48, 48], `step 2 photo box at ${width}px`);
        await two.context().close();
        /* step 1 */
        const one = await openPage({ width, height: 800 }, null, null, { step: 1 });
        await one.waitForSelector('#ff-reference .ffr-form #ffr-search');
        await one.route('**/api/size-recommendation?preview=*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, preview: pvAnswer(PV_URL) }) }));
        await one.fill('#ffr-search', PV_URL);
        await one.press('#ffr-search', 'Enter');
        await one.waitForSelector('#ffr-product-head[data-preview="og_jsonld"]');
        const c1 = await step1Card(one);
        assert.deepStrictEqual(await fitsWidth(one, '#ffr-product-head'), { page: true, card: true }, `step 1 at ${width}px`);
        const media1 = await one.$eval('#ffr-product-head .ffr-product-media', (n) => [Math.round(n.getBoundingClientRect().width), Math.round(n.getBoundingClientRect().height)]);
        assert.deepStrictEqual(media1, [48, 48], `step 1 photo box at ${width}px`);
        await one.context().close();
        shown[width] = { one: [c1.name, c1.meta, c1.where, c1.trust, c1.store], two: [id.name, id.brand, id.meta, id.provenance[1], id.store[0]] };
        assert.deepStrictEqual(shown[width].one, shown[width].two, `the same card at ${width}px`);
      }
      assert.deepStrictEqual(shown[320].one, ['Harbour Zip Hoodie (read)', 'Example Brand', 'at Example Shop · shop.example.com', TRUST, PV_URL]);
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
    /* a body-only card has no label of its own: its guide's one heading names it (guideTitle). Why it can't
       be set beside the garment is the result's to say */
    const BODY_SAID = null;
    const cardLabel = (page) => page.evaluate(() => { const n = document.getElementById('ffi-card-title'); return n ? n.textContent : null; });
    const guideTitle = (page) => page.textContent('#ffi-sct-title');
    /* any sentence setting the body against the garment, however worded, where a shopper can read it:
       none on the item's card, one in the whole of step 2 */
    const CAVEAT = /publishes body measurements|describes? (?:the wearer|body measurements|the body)|not (?:the |finished-)?(?:garment|clothing)(?: measurements)?\b|measures the body|measures the garment/gi;
    const caveats = (page, where = '#ffi-found') => page.$eval(where, (n, source) => (n.innerText.match(new RegExp(source, 'gi')) || []).length, CAVEAT.source);
    /* the comparison builder: the garment step and the Compare area, shown or not */
    /* the Compare area in step 2: [hidden, any of it visible] */
    /* an item that can't be compared with the garment kept: one neutral line under it, no size, no
       closest size — and nothing asked of the engine for it (fit-compare.js showEstimate, no answer) */
    const UNAVAILABLE_SAID = 'No automatic size match yet';
    const noSize = async (page) => {
      await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]');
      return page.$eval('#fit-result', (r) => [r.hidden, r.querySelector('.fit-compare-title').textContent,
        r.querySelectorAll('.fit-compare-recommended, .ff-estimate-title, .fit-compare-mismatch, .ff-every').length]);
    };
    const builder = (page) => page.evaluate(() => [document.querySelector('.ff-action').hidden,
      ['ff-progress', 'ff-submit', 'ff-submit-note'].some((id) => document.getElementById(id).checkVisibility())]);
    /* a body-only card's Size Chart, as drawn: its toggle, each chart family's table and notes, its caption */
    const sizeChart = (page) => page.$eval('#ffi-found', (b) => {
      const s = b.querySelector('#ffi-sct');
      if (!s) return null;
      return {
        title: s.querySelector('.ffi-sct-title').textContent,
        units: [...s.querySelectorAll('.ffi-sct-unit')].map((u) => [u.tagName, u.type, u.textContent, u.getAttribute('aria-pressed')]),
        families: [...s.querySelectorAll('.ffi-sct-family')].map((f) => ({
          name: f.querySelector('.ffi-sct-name') ? f.querySelector('.ffi-sct-name').textContent : null,
          head: [...f.querySelectorAll('.ffi-sct-table thead th')].map((x) => x.textContent),
          rows: [...f.querySelectorAll('.ffi-sct-table tbody tr')].map((tr) => [...tr.children].map((x) => x.textContent)),
          hows: [...f.querySelectorAll('.ffi-sct-table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((x) => x.dataset.how)),
          converted: [...f.querySelectorAll('.ffi-sct-table tbody tr')].map((tr) => tr.dataset.converted === 'true'),
          notes: [...f.querySelectorAll('.ffi-sct-unit-note')].map((x) => x.textContent)
        })),
        caption: s.querySelector('.ffi-sct-caption') ? s.querySelector('.ffi-sct-caption').textContent : null
      };
    });
    /* the full table's button: its words, aria-expanded, and whether the region it controls is in view */
    const tableNow = (page, n = 0) => page.$eval(`#ffi-sct .ffi-sct-family[data-chart="${n}"]`, (f) => {
      const b = f.querySelector('button.ffi-sct-toggle');
      const region = document.getElementById(b.getAttribute('aria-controls'));
      return [b.textContent, b.getAttribute('aria-expanded'), region.contains(f.querySelector('.ffi-sct-table')) && f.querySelector('.ffi-sct-table').checkVisibility()];
    });
    const toggleTable = (page, n = 0) => page.click(`#ffi-sct .ffi-sct-family[data-chart="${n}"] .ffi-sct-toggle`);
    /* the guide's sizes in one view, by the published label itself; the Regular | Tall toggle, and a press on it */
    const inCut = (sizes, cut) => (sizes.some((s) => / Tall$/.test(s)) ? sizes.filter((s) => / Tall$/.test(s) === (cut === 'tall')) : sizes);
    const cutsShown = (page) => page.$$eval('#ffi-sct .ffi-sct-cut', (bs) => bs.map((b) => [b.tagName, b.type, b.textContent, b.getAttribute('aria-pressed')]));
    const showCut = (page, cut) => page.click(`#ffi-sct .ffi-sct-cut[data-cut="${cut}"]`);
    /* inches to centimetres and back, as the card rounds them (to 0.1), worked out here on their own */
    const toUnit = (text, to) => String(text).split(/\s*-\s*/).map((n) => String(Math.round((to === 'cm' ? Number(n) * 2.54 : Number(n) / 2.54) * 10) / 10)).join('–');
    const CONVERTED = (to) => `${to} · converted from ${to === 'cm' ? 'inches' : 'centimetres'} (1 in = 2.54 cm, rounded to 0.1) — not published in ${to === 'cm' ? 'centimetres' : 'inches'}`;
    /* the caption under the table is gone: the card's one subtitle says it */
    const BODY_CAPTION = null;
    /* none of the old body-chest lookup, size pills or folded viewer is drawn */
    const OLD_BODY = '#ffi-body-chest, #ffi-body-chest-unit, .ffi-body-chest-go, #ffi-body-lookup, #ffi-body-size, #ffi-body-result, #ffi-body-match, .ffi-size-pill, #ffi-body-chart, #ffi-body-chart-toggle, #ffi-body-read, #ffi-body-how';
    const OLD_WORDS = /Body measurements?\b|Your body chest|Show my size range|Tap a size above/;
    const TITLE = 'Size chart not yet captured';
    const HINT = 'Then tap the Fynd icon in your browser toolbar on that page to try reading its size chart.';
    /* Find Fit is search and pick only: no card offers hand entry, with a product page or without */
    const BY_HAND = null;
    const BY_HAND_OR = null;
    /* a body chart Fynd holds: information only, so no hand-entry button of its own */
    const BY_HAND_BODY = null;
    /* what the body-only card must never show again: its old badge and its two buttons */
    const BODY_GONE = /Reference only|Pending review|Paste garment size chart|Enter measurements manually/;
    const opens = (site) => [`Open on ${site} ↗`, `Open on ${site} (opens in a new tab)`];

    await test('each way a link can fail has one status card with its own reason: retailer not cleared, a page built by script, a body-only chart, an unlabelled chart, a failed lookup', async () => {
      const page = await openPage();
      await serveAnswers(page);
      const cases = [
        /* never fetched: said plainly, the server's policy reason kept only as the card's data-reason */
        ['https://www.uniqlo.com/us/en/products/E429066-000/00', { state: 'unavailable', reason: 'unreviewed', title: 'We don’t have this product’s size chart yet', said: EXT_SAID, why: [], open: 'https://www.uniqlo.com/us/en/products/E429066-000/00', openSays: opens('Uniqlo.com'), hint: PASTE_HINT }],
        [`${SHOP}/script-page`, { state: 'unavailable', reason: 'needs-script', said: 'This page builds its content with JavaScript after it loads, which Fynd doesn’t run, so no size table was in what it received.', why: [], open: `${SHOP}/script-page` }],
        /* a body chart Fynd holds: no product-page button, no extension step; one quiet hand-entry line */
        [`${SHOP}/body-only`, { state: 'body-only', reason: 'body-only', title: null, said: BODY_SAID, why: [], open: null, openSays: null, byHand: BY_HAND_BODY, hint: null }],
        [`${SHOP}/unlabelled`, { state: 'incomplete', reason: 'incomplete', title: 'Size chart found, but it can’t be read reliably', said: 'Fynd found a chart for this product, but can’t read it reliably enough to compare:', why: ['The chart doesn’t say whether it measures the garment or the body.'], open: `${SHOP}/unlabelled` }],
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
        /* nothing here can be compared: no garment step, no Compare area — no dead end to look at */
        assert.deepStrictEqual(await builder(page), [true, false], url);
        assert.ok(!/Your garment: not added yet|Item: can’t be compared yet|The item can’t be compared yet|Compare sizes/.test(await page.$eval('#ff-form', (f) => f.innerText)), url);
        if (want.state === 'body-only') assert.strictEqual(await caveats(page), 0, `${url}: no explanation on the card`);
        /* the hidden note still says why, should the builder be shown again */
        else assert.strictEqual(await page.textContent('#ff-submit-note'), 'The item can’t be compared yet: its card above says why.');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        /* no way to enter measurements by hand; the retailer's own chart may be pasted (the shopper's,
           never verified), but not under a body-size guide, which is information only */
        assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-by-hand, #ff-manual'), [], url);
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => [b.className, b.textContent])), want.state === 'body-only' ? [] : want.reason === 'unreviewed' ? PASTE_FIRST : [['link-btn ffi-paste-chart', 'Or copy its size chart and paste it here']], url);
      }
      /* the body-only chart is the brand's, but never shown as the garment's: nothing compared */
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body-only item shows its record’s whole body-size guide at once (Nike FN3859, FN3886, IH1121; Carhartt K121, K124): every row and size the brand publishes, each value as published; in | cm shows Nike’s own centimetres and Carhartt’s converted, said so; one heading, the full table behind its button; nothing fetched again or compared', async () => {
      const page = await openPage();
      const records = require('../api/_sizing/records');
      const IDS = {
        [`${SHOP}/fn3859`]: 'nike-fn3859-club-pullover-fleece-hoodie-us',
        [`${SHOP}/fn3886`]: 'nike-fn3886-club-fleece-crew-us',
        [`${SHOP}/ih1121`]: 'nike-ih1121-premium-essentials-tshirt-us',
        [`${SHOP}/k121`]: 'carhartt-k121-loose-fit-midweight-hoodie-us',
        [`${SHOP}/k124`]: 'carhartt-k124-loose-fit-midweight-crewneck-us'
      };
      /* the server's own answers for the five records, served for made-up links */
      const answers = Object.fromEntries(Object.entries(IDS).map(([u, id]) => [u, withNote(chart.fromRecord(records.byId(id), null))]));
      const asked = [];
      await page.route('**/api/size-recommendation?chart=*', (route) => {
        const u = new URL(route.request().url()).searchParams.get('chart');
        asked.push(u);
        return answers[u] ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answers[u] }) }) : route.continue();
      });
      hits.length = 0;
      const label = (h) => h.replace(/\s*\((in|cm)\)$/, '');
      for (const [url, id] of Object.entries(IDS)) {
        const record = records.byId(id);
        const g = record.bodyGuide;
        const nike = record.brand === 'Nike';
        if (await page.$('#ffi-edit')) {
          /* "Change item": says what it does, its accessible name starting with the same words, and reopens the item's controls */
          assert.deepStrictEqual([await page.textContent('#ffi-edit'), (await page.getAttribute('#ffi-edit', 'aria-label')).startsWith('Change item')], ['Change item', true]);
          await page.click('#ffi-edit');
          assert.strictEqual(await page.isVisible('#ffi-link-box'), true, 'the item controls are back');
        }
        await pasteLink(page, url);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only', id);
        assert.strictEqual(await page.$('#ffi-found .ffi-card-title'), null, id);
        assert.deepStrictEqual([await cardLabel(page), await guideTitle(page)], [BODY_SAID, `${record.brand} Size Guide · ${g.title.replace(/ Size Chart$/, '')}`], `${id}: one heading`);
        /* the full table behind its button, closed at first */
        assert.deepStrictEqual(await tableNow(page), ['View full size table', 'false', false], id);
        assert.strictEqual(await caveats(page), 0, `${id}: no explanation on the card`);
        assert.deepStrictEqual(await builder(page), [true, false], `${id}: no comparison builder`);
        /* in view at once: no button to open it, none of the old form */
        assert.strictEqual(await page.isVisible('#ffi-sct'), true, id);
        assert.deepStrictEqual(await matched(page, OLD_BODY), [], id);
        assert.ok(!OLD_WORDS.test(await page.textContent('#ffi-found')), id);
        /* the guide's own rows, one per measurement (its inches and centimetres one row), its sizes across, as published */
        const regular = inCut(g.sizes, 'regular');
        const at = (values, cut) => inCut(g.sizes, cut || 'regular').map((s) => values[g.sizes.indexOf(s)]);
        const rowsOf = (cut) => g.rows.filter((r) => !(r.unit === 'cm' && g.rows.some((x) => x.unit === 'in' && label(x.heading) === label(r.heading))))
          .filter((r) => at(r.values, cut).some(Boolean)).map((r) => [label(r.heading)].concat(at(r.values, cut).map((v) => v || '—')));
        const rowsIn = rowsOf('regular');
        /* Regular | Tall only where the guide publishes both, Regular first */
        assert.deepStrictEqual(await cutsShown(page), nike ? [['BUTTON', 'button', 'Regular', 'true'], ['BUTTON', 'button', 'Tall', 'false']] : [], id);
        const inches = await sizeChart(page);
        assert.deepStrictEqual(inches.units.map((u) => [u[2], u[3]]), [['in', 'true'], ['cm', 'false']], id);
        assert.deepStrictEqual(inches.families.length, 1, id);
        const fam = inches.families[0];
        assert.strictEqual(fam.name, null, `${id}: no second title, and no badge`);
        /* no badge, no action: the card is information only; the record itself is still unverified */
        assert.deepStrictEqual(await matched(page, '#ffi-found .size-chart-pending, #ffi-found .ffi-card-actions, #ffi-found .ffi-paste-chart, #ffi-found .ffi-by-hand'), [], id);
        assert.ok(!BODY_GONE.test(await page.textContent('#ffi-found')), `${id}: none of the old badge or buttons`);
        assert.deepStrictEqual(record.verification, { status: 'unverified', checkedBy: null, checkedAt: null }, id);
        assert.strictEqual(answers[url].verification, 'unverified', id);
        /* still said to be body measurements, not the garment's */
        assert.strictEqual(await page.$('#ffi-sct .ffi-sct-caption'), null, `${id}: no second caveat under the table`);
        assert.deepStrictEqual(fam.head, ['Size'].concat(regular), id);
        assert.deepStrictEqual(fam.rows, rowsIn, id);
        assert.deepStrictEqual(fam.notes, ['in · as published'], id);
        assert.strictEqual(inches.caption, BODY_CAPTION);
        /* cm: Nike's own centimetres, as published; Carhartt's inches converted, and said to be */
        const lookups = asked.length;
        await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
        const cm = (await sizeChart(page)).families[0];
        assert.strictEqual(asked.length, lookups, `${id}: no request on switching units`);
        const want = rowsIn.map((r) => {
          const src = g.rows.find((x) => label(x.heading) === r[0] && x.unit === 'cm');
          const inch = g.rows.find((x) => label(x.heading) === r[0] && x.unit === 'in');
          if (src) return [r[0]].concat(at(src.values).map((v) => v || '—'));
          if (inch) return [r[0]].concat(at(inch.values).map((v) => (v ? toUnit(v.replace('½', '.5').replace('¾', '.75').replace('¼', '.25'), 'cm') : '—')));
          return r;
        });
        assert.deepStrictEqual(cm.rows, want, id);
        if (nike) {
          assert.deepStrictEqual(cm.notes, ['cm · as published'], id);
          assert.ok(cm.hows.every((h) => h.every((x) => x === 'published' || x === 'missing')), `${id}: nothing converted`);
          assert.deepStrictEqual(cm.converted, cm.rows.map(() => false), id);
        } else {
          assert.deepStrictEqual(cm.notes, [CONVERTED('cm')], id);
          /* the numeric size is a size, never converted; each measurement converted */
          assert.deepStrictEqual(cm.converted, [false, true, true, true], id);
          assert.deepStrictEqual(cm.rows[0], inches.families[0].rows[0], `${id}: Numeric size unchanged`);
          assert.ok(cm.hows.slice(1).every((h) => h.every((x) => x === 'converted')), id);
        }
        assert.notDeepStrictEqual(cm.rows, fam.rows, `${id}: the numbers really changed`);
        await page.click('#ffi-found .ffi-sct-unit[data-unit="in"]');
        assert.deepStrictEqual((await sizeChart(page)).families, inches.families, `${id}: back to the published inches`);
        /* Tall: only the published Tall sizes, every value as published; together the two views are the whole guide, nothing dropped */
        if (nike) {
          await showCut(page, 'tall');
          const tall = (await sizeChart(page)).families[0];
          assert.deepStrictEqual(tall.head, ['Size'].concat(g.sizes.filter((s) => / Tall$/.test(s))), id);
          assert.deepStrictEqual(tall.rows, rowsOf('tall'), id);
          assert.deepStrictEqual(fam.head.slice(1).concat(tall.head.slice(1)).sort(), g.sizes.slice().sort(), `${id}: every published size in one view or the other`);
          await showCut(page, 'regular');
          assert.deepStrictEqual((await sizeChart(page)).families, inches.families, `${id}: and back`);
          assert.strictEqual(asked.length, lookups, `${id}: no request on switching the fit type`);
        }
        /* still never comparable: no source, not ready; the card's only buttons the two toggles and one set of sizes to choose */
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true], id);
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card button', (bs) => bs.map((b) => b.textContent)), (nike ? ['Regular', 'Tall'] : []).concat(['in', 'cm'], regular, ['View full size table']), id);
        /* the product's own store page, once, in the item's header; the card itself is information only */
        assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-card .btn-primary, #ffi-found .ffi-store'), [], id);
        assert.deepStrictEqual(await page.$$eval('#ffi-head .ffi-store', (bs) => bs.map((b) => [b.textContent, b.tagName, b.getAttribute('href'), b.target, b.rel])), [['View on store', 'A', record.product.url, '_blank', 'noopener noreferrer']], `${id}: one store link, in the header`);
      }
      /* source values that must survive loading and drawing exactly, cell by cell */
      const cell = async (row, size) => page.$eval('#ffi-sct', (s, [r, z]) => {
        const col = [...s.querySelectorAll('thead th')].findIndex((t) => t.textContent === z);
        const tr = [...s.querySelectorAll('tbody tr')].find((x) => x.firstElementChild.textContent === r);
        return tr ? tr.children[col].textContent : null;
      }, [row, size]);
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/k121`);
      assert.deepStrictEqual([await cell('Low hip', 'L'), await cell('Low hip', '2XL'), await cell('Low hip', '4XL'), await cell('Waist', 'XS'), await cell('Chest', 'XL'), await cell('Numeric size', '3XL')],
        ['42¾', '49¼', '55¾', '26½', '48', '50'], 'Carhartt’s single values and fractions, as written');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      assert.deepStrictEqual([await cell('Low hip', 'L'), await cell('Chest', 'XS'), await cell('Waist', 'XS'), await cell('Numeric size', 'L')], ['108.6', '81.3', '67.3', '38'], 'single values converted to single values; the numeric size untouched');
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/fn3859`);
      assert.strictEqual(await cell("Women's Equivalent Size", '4XL'), '5XL');
      await showCut(page, 'tall');
      assert.deepStrictEqual([await cell('Hip', 'XL Tall'), await page.$$eval('#ffi-sct .ffi-sct-table tbody th', (ts) => ts.map((t) => t.textContent))], ['44 - 47', ['Chest/Bust', 'Waist', 'Hip']], 'no Tall size has an equivalent: those rows left out, not drawn as dashes');
      await showCut(page, 'regular');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      assert.deepStrictEqual([await cell('Chest/Bust', 'XL'), await cell('Waist', 'XXS'), await cell("Men's Equivalent Size", 'L')], ['112 - 124', '57 - 65', 'L'], 'Nike’s own centimetres, not 111.8–123.2');
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/ih1121`);
      /* a new item starts in the guide's own first unit, inches */
      assert.deepStrictEqual((await sizeChart(page)).units.map((u) => u[3]), ['true', 'false']);
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      assert.deepStrictEqual([await cell('Height', 'XS'), await cell('Chest', 'XS')], ['170 - 183', '80 - 88'], 'the Men’s Tops chart’s own centimetres');
      await showCut(page, 'tall');
      assert.strictEqual(await cell('Height', 'L Tall'), '183 - 196');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="in"]');
      assert.strictEqual(await cell('Height', 'L Tall'), '6\'0" - 6\'5"', 'switching units keeps the fit type');
      await showCut(page, 'regular');
      assert.deepStrictEqual([await cell('Height', 'XS'), await page.$$eval('#ffi-sct thead th', (t) => t.some((x) => x.textContent === 'XXS'))], ['5\'7" - 6\'0"', false], 'no XXS: the product is sold from XS');
      /* only the links pasted were looked up; switching units fetched nothing (checked per record above) */
      assert.deepStrictEqual([...new Set(asked)].sort(), Object.keys(IDS).sort());
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
      /* no landing row to open it from, and no paste way on a body-size guide: the box stays shut */
      assert.deepStrictEqual(await matched(page, '#ffi-tools, #ffi-chart-toggle, #ffi-ext-link, #ffi-found .ffi-paste-chart'), []);
      assert.strictEqual(await page.isHidden('#ffi-chart-paste'), true, 'a body-size guide opens no paste box');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* ---------- choosing a size on a body-size guide: presentation only ---------- */
    const BODY_IDS = {
      [`${SHOP}/sel-fn3859`]: 'nike-fn3859-club-pullover-fleece-hoodie-us',
      [`${SHOP}/sel-fn3886`]: 'nike-fn3886-club-fleece-crew-us',
      [`${SHOP}/sel-ih1121`]: 'nike-ih1121-premium-essentials-tshirt-us',
      [`${SHOP}/sel-k121`]: 'carhartt-k121-loose-fit-midweight-hoodie-us',
      [`${SHOP}/sel-k124`]: 'carhartt-k124-loose-fit-midweight-crewneck-us'
    };
    const urlOf = (id) => Object.keys(BODY_IDS).find((u) => BODY_IDS[u] === id);
    /* the five records' own answers, served for made-up links (the real handler's path is test-body-guide's) */
    const serveBody = (page, extra) => {
      const records = require('../api/_sizing/records');
      const answers = Object.assign(Object.fromEntries(Object.entries(BODY_IDS).map(([u, id]) => [u, withNote(chart.fromRecord(records.byId(id), null))])), extra || {});
      return page.route('**/api/size-recommendation?chart=*', (route) => {
        const u = new URL(route.request().url()).searchParams.get('chart');
        return answers[u] ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answers[u] }) }) : route.continue();
      });
    };
    /* one family's selection, as drawn: pills, plain column headings, marked cells, the instruction or the summary, and notes */
    const chosen = (page, n = 0) => page.$eval(`#ffi-sct .ffi-sct-family[data-chart="${n}"]`, (f) => ({
      pills: [...f.querySelectorAll('.ffi-sct-pills .ffi-sct-pill')].map((b) => [b.tagName, b.type, b.textContent, b.getAttribute('aria-pressed')]),
      columns: [...f.querySelectorAll('.ffi-sct-table thead th[data-size]')].map((t) => [t.scope, t.textContent, t.getAttribute('aria-current')]),
      controls: f.querySelectorAll('.ffi-sct-table button, .ffi-sct-table a, .ffi-sct-table input, .ffi-sct-table select').length,
      hint: f.querySelector('.ffi-sct-hint') ? f.querySelector('.ffi-sct-hint').textContent : null,
      heads: [...f.querySelectorAll('thead th.is-selected')].map((t) => t.dataset.size),
      cells: [...f.querySelectorAll('tbody td.is-selected')].map((t) => t.dataset.size),
      rows: f.querySelectorAll('.ffi-sct-table tbody tr').length,
      table: [...f.querySelectorAll('.ffi-sct-table tbody tr')].map((tr) => [...tr.children].map((x) => x.textContent)),
      summary: f.querySelector('.ffi-sct-sel') ? {
        title: f.querySelector('.ffi-sct-sel-title').textContent,
        equiv: f.querySelector('.ffi-sct-sel-equiv') ? f.querySelector('.ffi-sct-sel-equiv').textContent : null,
        head: [...f.querySelectorAll('.ffi-sct-sel-table thead th')].map((x) => x.textContent),
        rows: [...f.querySelectorAll('.ffi-sct-sel-table tbody tr')].map((tr) => [...tr.children].map((x) => x.textContent))
      } : null,
      notes: [...f.querySelectorAll('.ffi-sct-fit')].map((x) => x.textContent)
    }));
    const pickPill = (page, size, n = 0) => page.click(`#ffi-sct .ffi-sct-family[data-chart="${n}"] .ffi-sct-pill[data-size="${size}"]`);
    const HINT_SAID = 'Choose a size to inspect its measurements.';
    /* the question over the sizes; the chest finder's fold: [its words, open or folded, its box in view] */
    const askSaid = (page) => page.$eval('#ffi-sct', (s) => [...s.querySelectorAll('.ffi-sct-ask')].map((x) => x.textContent));
    const chestFold = (page, n = 0) => page.$eval(`#ffi-sct .ffi-sct-family[data-chart="${n}"] .ffi-chest`, (d) => [d.querySelector('summary').textContent, d.open, d.querySelector('.ffi-chest-input').checkVisibility()]);
    const openChest = async (page) => { if (!(await chestFold(page))[1]) await page.click('#ffi-sct .ffi-chest > summary'); };
    const RANGE = ['Measurement', 'Published range'];
    const VALUE = ['Measurement', 'Published value'];
    const OLD_SENTENCE = /For a garment comparison, paste a chart with actual garment measurements/;
    /* the chest finder, as drawn: its label, help, value, unit, what it says and the sizes it offers; null when there is none */
    const finder = (page, n = 0) => page.$eval(`#ffi-sct .ffi-sct-family[data-chart="${n}"]`, (f) => {
      const w = f.querySelector('.ffi-chest');
      if (!w) return null;
      const out = w.querySelector('.ffi-chest-result');
      const p = out.querySelector('p');
      return {
        label: w.querySelector('label').textContent,
        help: w.querySelector('.ffi-chest-help').textContent,
        value: w.querySelector('input').value,
        unit: w.querySelector('.ffi-chest-in').textContent,
        state: out.dataset.state,
        said: !out.hidden && p ? p.textContent : null,
        options: [...out.querySelectorAll('.ffi-chest-match')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])
      };
    });
    /* a synthetic shopper, signed up with the real handlers on this machine's in-memory store, their
       fit profile's top-level body measurements saved, the page read again: Find Fit reads it once, as ever */
    let shoppers = 0;
    const withProfile = async (page, measurements) => {
      shoppers += 1;
      await page.evaluate(async ([m, n]) => {
        const password = 'synthetic-shopper-passphrase-1';
        const up = await window.Account.signup({ name: 'Synthetic Shopper', email: `synthetic.shopper.${n}.${Date.now()}@example.com`, password, confirmPassword: password });
        if (!up.ok) throw new Error(`signup: ${JSON.stringify(up.data || up)}`);
        const profile = window.FitProfileSchema.empty();
        Object.assign(profile.measurements, m);
        const saved = await window.Account.fitProfile.save(profile);
        if (!saved.ok) throw new Error(`save: ${JSON.stringify(saved.data || saved)}`);
      }, [measurements, shoppers]);
      await page.reload({ waitUntil: 'domcontentloaded' });
      /* the garment kept for the visit is read again: Next, on to the item */
      await toItem(page);
      await page.waitForSelector('#ffq-input');
      await page.waitForFunction((m) => { const p = window.FindFitReference.savedProfile(); return p && p.measurements && p.measurements.unit === m.unit; }, measurements);
    };

    await test('every body-size guide (the five records) is offered as sizes to choose, from its own columns in its own order, none chosen at first, whatever size the garment owned is; the pills are the only size buttons and the column headings plain labels: a pill marks its column’s heading and every cell, nothing else changed, its published values said in a short summary in the unit shown; nothing compared, no item change, no request', async () => {
      const records = require('../api/_sizing/records');
      const page = await openPage();
      await serveBody(page);
      await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); });
      for (const [url, id] of Object.entries(BODY_IDS)) {
        const g = records.byId(id).bodyGuide;
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, url);
        const changes = await page.evaluate(() => window.itemChanges);
        hits.length = 0;
        /* the outdated sentence is gone, and the label the heading made redundant */
        assert.ok(!OLD_SENTENCE.test(await page.textContent('#ffi-found')), id);
        assert.strictEqual(await page.$('#ffi-found .ffi-card-reason'), null, id);
        /* offered from the guide's own columns, none chosen */
        const before = await chosen(page);
        const sizes = inCut(g.sizes, 'regular');
        assert.deepStrictEqual(before.pills, sizes.map((sz) => ['BUTTON', 'button', sz, 'false']), id);
        assert.deepStrictEqual([before.columns, before.controls], [sizes.map((sz) => ['col', sz, null]), 0], `${id}: headings are labels, nothing in the table to press`);
        assert.deepStrictEqual([before.heads, before.cells, before.summary, before.notes, before.hint], [[], [], null, [], HINT_SAID], `${id}: nothing chosen for the shopper`);
        /* a pill: its column, top to bottom, and nothing else; the values themselves untouched */
        const size = sizes[Math.floor(sizes.length / 2)];
        await pickPill(page, size);
        const byPill = await chosen(page);
        assert.deepStrictEqual(byPill.pills.filter((b) => b[3] === 'true').map((b) => b[2]), [size], id);
        assert.deepStrictEqual([byPill.columns.filter((b) => b[2] === 'true').map((b) => b[1]), byPill.controls, byPill.hint], [[size], 0, null], id);
        assert.deepStrictEqual([byPill.heads, byPill.cells], [[size], Array(byPill.rows).fill(size)], `${id}: the whole column`);
        assert.deepStrictEqual(byPill.table, before.table, `${id}: every value as it was`);
        assert.strictEqual(await page.evaluate(() => document.activeElement.className + ':' + document.activeElement.dataset.size), `ffi-sct-pill:${size}`);
        assert.strictEqual(byPill.summary.title, `Inspecting Size ${size}`);
        assert.ok(!/recommend|estimated|best fit|\bmatch/i.test(await page.textContent('#ffi-found')), `${id}: inspected, never recommended`);
        /* the marked column isn't told by colour alone: bold, and ruled down its sides */
        const look = await page.$eval(`#ffi-sct .ffi-sct-table tbody td[data-size="${size}"]`, (td) => [td, td.parentElement.querySelector('td:not(.is-selected)')].map((x) => [Number(getComputedStyle(x).fontWeight) >= 600, getComputedStyle(x).boxShadow !== 'none']));
        assert.deepStrictEqual(look, [[true, true], [false, false]], id);
        /* the heading is a label: pressing it changes nothing */
        const other = sizes[0];
        await page.$eval(`#ffi-sct .ffi-sct-table thead th[data-size="${other}"]`, (th) => th.click());
        assert.deepStrictEqual(await chosen(page), byPill, `${id}: a heading chooses nothing`);
        /* by keyboard: Enter and Space both choose, Tab goes on to the next pill, focus kept on the pill */
        await page.focus(`#ffi-sct .ffi-sct-pill[data-size="${other}"]`);
        await page.keyboard.press('Enter');
        assert.deepStrictEqual((await chosen(page)).heads, [other]);
        await page.keyboard.press('Tab');
        await page.keyboard.press('Space');
        assert.deepStrictEqual((await chosen(page)).heads, [sizes[1]]);
        assert.strictEqual(await page.evaluate(() => document.activeElement.className + ':' + document.activeElement.dataset.size), `ffi-sct-pill:${sizes[1]}`);
        /* choosing it again keeps it chosen */
        await page.keyboard.press('Enter');
        assert.deepStrictEqual((await chosen(page)).heads, [sizes[1]]);
        /* presentation only */
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.itemChanges]), [false, true, changes], id);
        assert.deepStrictEqual(hits.filter((h) => /chart=|compare=1|candidate=1|decision|fit-profile/.test(h)), [], `${id}: choosing a size asks nothing`);
        assert.deepStrictEqual(await chosen(page).then((c) => c.notes), [], `${id}: signed out, no note`);
      }
      /* the summary: each published value as the table shows it, the unit only after a plain number or range */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, urlOf('nike-ih1121-premium-essentials-tshirt-us'));
      await pickPill(page, 'M');
      assert.deepStrictEqual((await chosen(page)).summary, { title: 'Inspecting Size M', equiv: null, head: RANGE, rows: [['Chest', '37.5–41 in'], ['Waist', '32–35 in'], ['Hip', '37.5–41 in'], ['Height', '5\'7" - 6\'0"']] });
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      const cmM = await chosen(page);
      assert.deepStrictEqual([cmM.heads, cmM.summary], [['M'], { title: 'Inspecting Size M', equiv: null, head: RANGE, rows: [['Chest', '96–104 cm'], ['Waist', '81–89 cm'], ['Hip', '96–104 cm'], ['Height', '170–183 cm']] }], 'the unit switched: the same size, Nike’s own centimetres');
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      await pickPill(page, 'M');
      assert.deepStrictEqual((await chosen(page)).summary, { title: 'Inspecting Size M', equiv: "Men's equivalent: M · Women's equivalent: L", head: RANGE, rows: [['Chest/Bust', '37.5–41 in'], ['Waist', '32–35 in'], ['Hip', '37.5–41 in']] }, 'a size name never gets a unit');
      await showCut(page, 'tall');
      await pickPill(page, 'M Tall');
      assert.deepStrictEqual((await chosen(page)).summary, { title: 'Inspecting Size M Tall', equiv: null, head: RANGE, rows: [['Chest/Bust', '37.5–41 in'], ['Waist', '32–35 in'], ['Hip', '37.5–41 in']] }, 'a blank cell is left out, never filled in');
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, urlOf('carhartt-k121-loose-fit-midweight-hoodie-us'));
      await pickPill(page, 'L');
      assert.deepStrictEqual((await chosen(page)).summary, { title: 'Inspecting Size L', equiv: 'Numeric size: 38', head: VALUE, rows: [['Chest', '44 in'], ['Waist', '38½ in'], ['Low hip', '42¾ in']] }, 'fractions as published');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      assert.deepStrictEqual((await chosen(page)).summary, { title: 'Inspecting Size L', equiv: 'Numeric size: 38', head: VALUE, rows: [['Chest', '111.8 cm (converted)'], ['Waist', '97.8 cm (converted)'], ['Low hip', '108.6 cm (converted)']] }, 'converted as the table converts them');
      /* each guide family keeps its own choice */
      const records2 = require('../api/_sizing/records');
      const two = withNote(chart.fromRecord(records2.byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      two.charts.push({ measures: 'body', unit: 'in', title: 'Second guide', columns: ['Chest (in)'], rows: [{ size: 'A', values: ['30 - 34'] }, { size: 'B', values: ['34 - 38'] }] });
      await page.route('**/api/size-recommendation?chart=*two-families*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: two }) }));
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/two-families`);
      await pickPill(page, 'L');
      await pickPill(page, 'B', 1);
      assert.deepStrictEqual([(await chosen(page, 0)).heads, (await chosen(page, 1)).heads], [['L'], ['B']]);
      await pickPill(page, 'A', 1);
      assert.deepStrictEqual([(await chosen(page, 0)).heads, (await chosen(page, 1)).heads], [['L'], ['A']], 'one family’s choice never moves another’s');
      /* the toggle is the first family's: the second, with one kind of size, stays whole and keeps its choice */
      await showCut(page, 'tall');
      assert.deepStrictEqual([(await chosen(page, 0)).heads, (await chosen(page, 1)).heads, (await chosen(page, 1)).pills.map((b) => b[2])], [['L Tall'], ['A'], ['A', 'B']]);
      /* two guides: the heading names the brand, each family its own published title and its own table button */
      assert.deepStrictEqual([await guideTitle(page), (await sizeChart(page)).families.map((f) => f.name)], ['Nike Size Guide · Body measurements', [two.charts[0].guide.title, 'Second guide']]);
      await toggleTable(page, 1);
      assert.deepStrictEqual([await tableNow(page, 0), await tableNow(page, 1)], [['View full size table', 'false', false], ['Hide full size table', 'true', true]]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Regular | Tall: Regular first; each view only its own published sizes, in pills, table and summary alike; changing it keeps the size inspected as that view’s own column, lets go of one it doesn’t publish, and keeps the unit; changing the unit keeps the size and the view; by keyboard, focus kept; nothing asked, the result untouched', async () => {
      const g = require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us').bodyGuide;
      const page = await openPage();
      await serveBody(page);
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      assert.deepStrictEqual(await noSize(page), [false, UNAVAILABLE_SAID, 0]);
      const result = await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); return document.getElementById('fit-compare').textContent; });
      hits.length = 0;
      const sizes = (c) => [c.pills.map((b) => b[2]), c.columns.map((b) => b[1])];
      const pressed = async () => [(await cutsShown(page)).filter((b) => b[3] === 'true').map((b) => b[2]), (await sizeChart(page)).units.filter((u) => u[3] === 'true').map((u) => u[2])];
      const regular = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'];
      const tall = ['S Tall', 'M Tall', 'L Tall', 'XL Tall', 'XXL Tall', '3XL Tall', '4XL Tall'];
      assert.deepStrictEqual(regular.concat(tall).sort(), g.sizes.slice().sort(), 'the two views are the whole guide');
      assert.deepStrictEqual([sizes(await chosen(page)), await pressed()], [[regular, regular], [['Regular'], ['in']]]);
      assert.deepStrictEqual(await page.$eval('#ffi-sct .ffi-sct-cuts', (s) => [s.getAttribute('role'), s.getAttribute('aria-label'), s.nextElementSibling.className]), ['group', 'Fit type', 'ffi-sct-units'], 'beside in | cm');
      /* the unit changed: the size and the view kept */
      await pickPill(page, 'M');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      const cm = await chosen(page);
      assert.deepStrictEqual([cm.heads, cm.summary.rows[0], await pressed()], [['M'], ['Chest/Bust', '96–104 cm'], [['Regular'], ['cm']]]);
      /* Tall, by keyboard: the same size, as Tall's own column; the unit kept */
      await page.focus('#ffi-sct .ffi-sct-cut[data-cut="tall"]');
      await page.keyboard.press('Enter');
      const t = await chosen(page);
      assert.deepStrictEqual([sizes(t), t.heads, t.summary.title, t.summary.rows[0], await pressed()], [[tall, tall], ['M Tall'], 'Inspecting Size M Tall', ['Chest/Bust', '96–104 cm'], [['Tall'], ['cm']]]);
      assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.cut), 'tall', 'focus kept');
      await pickPill(page, 'L Tall');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="in"]');
      const l = await chosen(page);
      assert.deepStrictEqual([l.heads, l.summary.title, l.summary.rows[0], await pressed()], [['L Tall'], 'Inspecting Size L Tall', ['Chest/Bust', '41–44 in'], [['Tall'], ['in']]]);
      await showCut(page, 'regular');
      const r = await chosen(page);
      assert.deepStrictEqual([sizes(r), r.heads, r.summary.title], [[regular, regular], ['L'], 'Inspecting Size L']);
      /* XXS has no Tall column: nothing stays inspected, and it doesn't come back by itself */
      await pickPill(page, 'XXS');
      await showCut(page, 'tall');
      const none = await chosen(page);
      assert.deepStrictEqual([none.heads, none.cells, none.summary, none.hint], [[], [], null, HINT_SAID]);
      await showCut(page, 'regular');
      assert.deepStrictEqual((await chosen(page)).heads, []);
      /* inspection only: the server's result is as it was, nothing asked, no item change */
      assert.strictEqual(await page.textContent('#fit-compare'), result);
      assert.deepStrictEqual([hits.filter((h) => /chart=|compare=1|candidate=1|estimate=1|decision/.test(h)), await page.evaluate(() => [window.itemChanges, window.FindFitItem.ready()])], [[], [0, false]]);
      /* a new item starts at Regular again */
      await showCut(page, 'tall');
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, urlOf('nike-ih1121-premium-essentials-tshirt-us'));
      assert.deepStrictEqual((await pressed())[0], ['Regular']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('no toggle without both kinds of size, and none guessed (fixture answers): only Regular, only Tall, a label naming another cut, initials alone; a row empty for every size shown left out, one empty for some kept with its —', async () => {
      const chartOf = (sizes) => ({ measures: 'body', unit: 'in', title: 'Guide', columns: ['Chest (in)', 'Waist (in)', 'Hip (in)'], dims: ['chest', 'waist', 'hip'],
        rows: sizes.map((size, i) => ({ size, values: [`${30 + i} - ${32 + i}`, i ? '28 - 30' : '', ''] })) });
      const base = withNote(chart.fromRecord(require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      const cases = { regular: ['S', 'M', 'L'], tall: ['M Tall', 'L Tall'], short: ['M Short', 'M', 'M Tall'], initials: ['M', 'L', 'LT'] };
      const page = await openPage();
      await serveBody(page, Object.fromEntries(Object.entries(cases).map(([k, sizes]) => [`${SHOP}/cut-${k}`, Object.assign({}, base, { charts: [chartOf(sizes)] })])));
      for (const [k, sizes] of Object.entries(cases)) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, `${SHOP}/cut-${k}`);
        assert.deepStrictEqual(await cutsShown(page), [], k);
        const c = await chosen(page);
        assert.deepStrictEqual([c.pills.map((b) => b[2]), c.columns.map((b) => b[1])], [sizes, sizes], `${k}: every size, as published`);
        assert.deepStrictEqual(c.table.map((r) => r.slice(0, 2)), [['Chest', '30 - 32'], ['Waist', '—']], `${k}: no Hip row; Waist keeps its gap`);
        await pickPill(page, sizes[0]);
        assert.deepStrictEqual((await chosen(page)).summary.rows, [['Chest', '30–32 in']], `${k}: no dash in the summary`);
      }
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('no size is chosen because the garment owned has the same label: a size M owned, M on the guide left unpicked until its pill is pressed', async () => {
      const page = await openPage();
      await serveBody(page);
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      await noSize(page);
      const real = await page.evaluate(() => window.FindFitReference.choice().garment);
      assert.ok(real, 'a garment is owned');
      await page.evaluate(() => {
        const R = window.FindFitReference;
        const was = R.choice;
        R.choice = () => { const c = was(); return Object.assign({}, c, { garment: Object.assign({}, c.garment, { anchor: Object.assign({}, c.garment.anchor, { size: 'M' }) }) }); };
        document.dispatchEvent(new CustomEvent('fynd:reference-change'));
      });
      const c = await chosen(page);
      assert.deepStrictEqual([c.pills.filter((b) => b[3] === 'true'), c.heads, c.cells, c.summary, c.hint], [[], [], [], null, HINT_SAID]);
      await page.context().close();
    });

    await test('the tip under "No automatic size match yet": a body chart with chest ranges and a garment chart whose methods are all stated each get their own, under the unchanged reason; single chest values, no chest, an unstated method and an unknown unit get none; the body chart’s reason said once in step 2 (fixture answers)', async () => {
      const BODY_TIP = 'Measure around the fullest part of your chest, then find the Nike size range that includes your measurement.';
      const bodyOf = (unit, columns, dims, value) => {
        const c = withNote(chart.fromRecord(records.byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
        c.charts = [{ measures: 'body', unit, title: 'Body guide', columns, dims, rows: [{ size: 'M', values: [value] }] }];
        return c;
      };
      const GARMENT_TIP = 'Tip: Compare these measurements with a garment you own that fits well. Make sure both garments are measured using the same method.';
      const records = require('../api/_sizing/records');
      const uniqlo = (change) => {
        const c = JSON.parse(JSON.stringify(withNote(chart.fromRecord(records.byId('uniqlo-e475378-sweat-pullover-hoodie-us'), null))));
        if (change) change(c.charts.find((x) => x.measures === 'finished-garment'));
        return c;
      };
      const noChest = withNote(chart.fromRecord(records.byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      noChest.charts = [{ measures: 'body', unit: 'in', title: 'Waist guide', columns: ['Waist (in)'], dims: ['waist'], rows: [{ size: 'M', values: ['32 - 35'] }] }];
      const HELD = 'We haven’t checked UNIQLO’s published size chart for this item yet, so we won’t guess your size. You can inspect the published measurements below.';
      const BODY_WHY = 'This item has only a body-size chart, which describes the wearer rather than the garment, so it can’t be set beside your garment’s measurements.';
      const want = [
        [urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'), BODY_WHY, BODY_TIP],
        [urlOf('carhartt-k121-loose-fit-midweight-hoodie-us'), BODY_WHY, null],
        [`${SHOP}/tip-nochest`, BODY_WHY, null],
        [`${SHOP}/tip-bodyunitless`, BODY_WHY, null],
        [`${SHOP}/tip-garment`, HELD, GARMENT_TIP],
        [`${SHOP}/tip-unstated`, HELD, null],
        [`${SHOP}/tip-unitless`, HELD, null]];
      for (const [url, why, tip] of want) {
        const page = await openPage();
        await serveBody(page, {
          [`${SHOP}/tip-garment`]: uniqlo(),
          [`${SHOP}/tip-unstated`]: uniqlo((g) => { g.methodIds[0] = 'not-stated'; }),
          [`${SHOP}/tip-unitless`]: uniqlo((g) => { g.unit = null; }),
          [`${SHOP}/tip-nochest`]: noChest,
          [`${SHOP}/tip-bodyunitless`]: bodyOf(null, ['Chest'], ['chest'], '37.5 - 41')
        });
        await pasteLink(page, url);
        assert.deepStrictEqual(await noSize(page), [false, UNAVAILABLE_SAID, 0], url);
        const said = await page.$eval('#fit-compare', (c) => [...c.children].map((n) => [n.className, n.textContent]));
        assert.deepStrictEqual(said, [['fit-compare-title', UNAVAILABLE_SAID], ['ff-unavailable-why', why]].concat(tip ? [['ff-unavailable-tip', tip]] : []), url);
        if (why === BODY_WHY) {
          assert.deepStrictEqual([await caveats(page), await caveats(page, '#ff-step-target')], [0, 1], `${url}: the reason once, in the result`);
          assert.strictEqual(await cardLabel(page), BODY_SAID, url);
          assert.strictEqual(await page.isVisible('#ffi-sct .ffi-sct-pills'), true, `${url}: its sizes in view`);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('a saved fit profile’s own body measurements (synthetic shopper, real account handlers): a chosen size says, for each measurement its guide publishes as a readable range, whether it falls within that range — inside and outside, both units, switching units and sizes; never a recommendation, never a request', async () => {
      const page = await openPage();
      await serveBody(page);
      await withProfile(page, { unit: 'in', chest: 39, waist: 40, hip: 38, height: 70 });
      hits.length = 0;
      await pasteLink(page, urlOf('nike-ih1121-premium-essentials-tshirt-us'));
      /* the saved chest is in the finder, and falls in one published range alone: that size is inspected */
      const saved = await finder(page);
      assert.deepStrictEqual([saved.value, saved.unit, saved.state, saved.said], ['39', 'in', 'one', 'Your saved 39 in chest falls within Nike’s published Size M range (37.5–41 in).']);
      assert.strictEqual((await chosen(page)).summary.title, 'Inspecting Size M');
      /* the finder is folded, so the summary says why M is the one inspected */
      assert.deepStrictEqual(await chestFold(page), ['Know your chest measurement?', false, false]);
      /* M: chest 37.5 - 41, waist 32 - 35, hip 37.5 - 41 (in); height from Nike's own 170 - 183 cm (the inch cell is in feet) */
      const IN_M = [
        'Your saved chest measurement (39 in) is within this size’s published body range.',
        'Your saved waist measurement (40 in) is outside this size’s published body range.',
        'Your saved hip measurement (38 in) is within this size’s published body range.',
        'Your saved height measurement (70 in) is within this size’s published body range.'];
      assert.deepStrictEqual((await chosen(page)).notes, IN_M);
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      assert.deepStrictEqual((await chosen(page)).notes, [
        'Your saved chest measurement (99.1 cm) is within this size’s published body range.',
        'Your saved waist measurement (101.6 cm) is outside this size’s published body range.',
        'Your saved hip measurement (96.5 cm) is within this size’s published body range.',
        'Your saved height measurement (177.8 cm) is within this size’s published body range.'], 'the same answers, said in the unit shown');
      assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.unit, f.said]), ['99.1', 'cm', 'Your saved 99.1 cm chest falls within Nike’s published Size M range (96–104 cm).']);
      await page.click('#ffi-found .ffi-sct-unit[data-unit="in"]');
      assert.deepStrictEqual((await chosen(page)).notes, IN_M);
      /* another size: its own ranges (L: 41 - 44, 35 - 38, 41 - 44; 170 - 183 cm) */
      await pickPill(page, 'L');
      assert.deepStrictEqual((await chosen(page)).notes, [
        'Your saved chest measurement (39 in) is outside this size’s published body range.',
        'Your saved waist measurement (40 in) is outside this size’s published body range.',
        'Your saved hip measurement (38 in) is outside this size’s published body range.',
        'Your saved height measurement (70 in) is within this size’s published body range.']);
      /* L is the shopper's own pick: it stays, and the size the chest falls in is offered, not chosen */
      assert.deepStrictEqual(await finder(page).then((f) => [f.state, f.options]), ['one', [['M · 37.5–41 in', 'false']]]);
      assert.strictEqual((await chosen(page)).summary.title, 'Inspecting Size L');
      const text = await page.textContent('#ffi-found');
      assert.ok(!/recommend|best fit|perfect|will fit|your size\b/i.test(text), 'never a recommendation');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision|fit-profile/.test(h)), [], 'nothing compared, the profile read once before and never again');
      /* single values (Carhartt) publish no range: nothing said */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, urlOf('carhartt-k121-loose-fit-midweight-hoodie-us'));
      await pickPill(page, 'L');
      assert.deepStrictEqual((await chosen(page)).notes, [], 'a single published value is no range');
      assert.strictEqual(await finder(page), null, 'and no finder, saved chest or not');
      /* the Gender Neutral guide: chest, waist and hip, and no height (it publishes none) */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      await pickPill(page, 'M');
      assert.deepStrictEqual((await chosen(page)).notes.map((x) => x.replace(/ measurement.*?is /, ': ').replace(/ this size’s published body range\./, '')), ['Your saved chest: within', 'Your saved waist: outside', 'Your saved hip: within']);
      /* another chest typed: for this chart only, and said as the one typed, not the one saved */
      await openChest(page);
      await page.fill('#ffi-chest-in-0', '42');
      assert.deepStrictEqual((await chosen(page)).notes.filter((x) => /chest/.test(x)), [], 'the saved chest no longer said once another is typed');
      assert.deepStrictEqual(await finder(page).then((f) => [f.said, f.options]), ['Your 42 in chest falls within Nike’s published Size L range (41–44 in).', []]);
      assert.strictEqual((await chosen(page)).summary.title, 'Inspecting Size L');
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision|fit-profile/.test(h)), []);
      /* the profile is the shopper's, read, never written */
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.savedProfile().measurements), { unit: 'in', chest: 39, waist: 40, hip: 38, height: 70 });
      if (process.env.FYND_SHOTS) await (await page.$('#ffi-found')).screenshot({ path: path.join(process.env.FYND_SHOTS, 'find-fit-size-select-desktop.png') });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('no false range claims: centimetres saved compare with Nike’s own centimetres; a measurement not saved says nothing; a worded, open-ended, unitless or one-unit-only cell says nothing; a chest exactly at a published end is within', async () => {
      const page = await openPage();
      /* a guide with what can't be read as a range: worded waist, open-ended height, a unitless row */
      const records = require('../api/_sizing/records');
      const odd = withNote(chart.fromRecord(records.byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      delete odd.charts[0].guide;
      odd.charts[0].columns = ['Chest (cm)', 'Waist (in)', 'Height (cm)', 'Hip'];
      odd.charts[0].dims = ['chest', 'waist', 'height', null];
      odd.charts[0].unit = 'cm';
      odd.charts[0].rows = [{ size: 'S', values: ['88 - 96', '29 to 32 roughly', '< 170', '88 - 96'] }, { size: 'M', values: ['96 - 104', 'see guide', '170 - 183', '96 - 104'] }];
      await serveBody(page, { [`${SHOP}/odd`]: odd });
      /* centimetres saved, chest only: Nike's own centimetres, no conversion needed; the chest at 104 cm is at M's top end */
      await withProfile(page, { unit: 'cm', chest: 104 });
      await pasteLink(page, urlOf('nike-ih1121-premium-essentials-tshirt-us'));
      /* 104 cm is both M's end and L's start: both, none chosen. Nike's inches (41) are past 104 cm (40.94 in),
         so it is said in centimetres, as saved */
      const BOTH = ['several', 'Your saved 104 cm chest falls within more than one of Nike’s published Regular size ranges. Choose one to inspect:', [['M · 96–104 cm', 'false'], ['L · 104–112 cm', 'false']]];
      assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.unit, f.state, f.said, f.options]), ['40.9', 'in'].concat(BOTH));
      assert.deepStrictEqual(await chosen(page).then((c) => [c.heads, c.summary, c.hint]), [[], null, HINT_SAID]);
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.unit, f.state, f.said, f.options]), ['104', 'cm'].concat(BOTH));
      await pickPill(page, 'XL');
      assert.deepStrictEqual((await chosen(page)).notes, ['Your saved chest measurement (104 cm) is outside this size’s published body range.'], 'nothing else was saved');
      /* the odd guide: only the chest, a real range, is read; worded waist, open-ended height and the unitless hip never */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      await pasteLink(page, `${SHOP}/odd`);
      assert.deepStrictEqual(await finder(page).then((f) => [f.state, f.said]), ['one', 'Your saved 104 cm chest falls within Nike’s published Size M range (96–104 cm).']);
      await pickPill(page, 'S');
      assert.deepStrictEqual((await chosen(page)).notes, ['Your saved chest measurement (104 cm) is outside this size’s published body range.']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* a profile with no unit, or none at all: nothing said */
      const bare = await openPage();
      await serveBody(bare);
      await withProfile(bare, { unit: 'in' });
      await pasteLink(bare, urlOf('nike-ih1121-premium-essentials-tshirt-us'));
      await pickPill(bare, 'M');
      assert.deepStrictEqual((await chosen(bare)).notes, [], 'no measurement saved, nothing said');
      assert.strictEqual((await chosen(bare)).summary.title, 'Inspecting Size M');
      assert.deepStrictEqual(bare.errors, []);
      await bare.context().close();
    });

    /* every request to Fynd's API but the item's own lookup and the anonymous page counters (names and counts only) */
    const apiCalls = (page) => {
      const calls = [];
      page.on('request', (r) => { if (/\/api\//.test(r.url()) && !/[?&](chart|metrics)=/.test(r.url())) calls.push(r.url()); });
      return calls;
    };
    const type = async (page, text) => { await openChest(page); await page.fill('#ffi-chest-in-0', ''); await page.type('#ffi-chest-in-0', text); };
    const toUnitShown = (page, u) => page.click(`#ffi-found .ffi-sct-unit[data-unit="${u}"]`);
    const inspecting = (page) => chosen(page).then((c) => (c.summary ? [c.summary.title, c.summary.rows.find((r) => /^Chest/.test(r[0]))[1], c.pills.filter((b) => b[3] === 'true').map((b) => b[2])] : null));
    const NEVER = () => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.state()];

    await test('one tap (Nike FN3859, FN3886, IH1121; Carhartt K121, K124): the usual size asked for by brand and garment, its sizes right under it, one tap showing that size’s published body measurements with the table and the chest finder folded; the brand alone where the type isn’t known; nothing compared, saved, stored or made the garment owned', async () => {
      const page = await openPage();
      const plain = withNote(chart.fromRecord(require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      delete plain.category;
      plain.product = Object.assign({}, plain.product, { name: 'Nike Club' });
      await serveBody(page, { [`${SHOP}/no-type`]: plain });
      const calls = apiCalls(page);
      const kept = () => page.evaluate(() => JSON.stringify([window.FindFitReference.choice(), window.FindFitReference.savedProfile(), { ...localStorage }, { ...sessionStorage }]));
      await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); });
      const NIKE_L = [['Chest/Bust', '41–44 in'], ['Waist', '35–38 in'], ['Hip', '41–44 in']];
      const CARHARTT_L = [['Chest', '44 in'], ['Waist', '38½ in'], ['Low hip', '42¾ in']];
      for (const [url, ask, rows] of [
        [urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'), 'What size do you usually wear in Nike hoodies?', NIKE_L],
        [urlOf('nike-fn3886-club-fleece-crew-us'), 'What size do you usually wear in Nike sweatshirts?', NIKE_L],
        [urlOf('nike-ih1121-premium-essentials-tshirt-us'), 'What size do you usually wear in Nike T-shirts?', null],
        [urlOf('carhartt-k121-loose-fit-midweight-hoodie-us'), 'What size do you usually wear in Carhartt hoodies?', CARHARTT_L],
        [urlOf('carhartt-k124-loose-fit-midweight-crewneck-us'), 'What size do you usually wear in Carhartt sweatshirts?', CARHARTT_L],
        [`${SHOP}/no-type`, 'What size do you usually wear in Nike?', NIKE_L]]) {
        const nike = /Nike/.test(ask);
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, url);
        await noSize(page);
        assert.deepStrictEqual(await askSaid(page), [ask], url);
        /* the sizes are the next thing after the question, and the one set of them */
        assert.deepStrictEqual(await page.$eval('#ffi-sct', (s) => [s.querySelector('.ffi-sct-ask').nextElementSibling.firstElementChild.className, s.querySelectorAll('.ffi-sct-pills').length, document.getElementById(s.querySelector('.ffi-sct-pills').getAttribute('aria-describedby')).className]),
          ['ffi-sct-pills', 1, 'ffi-sct-ask'], url);
        assert.deepStrictEqual([await inspecting(page), (await chosen(page)).hint], [null, HINT_SAID], `${url}: no size until one is tapped`);
        if (nike) assert.deepStrictEqual(await chestFold(page), ['Know your chest measurement?', false, false], url);
        else assert.strictEqual(await page.$('#ffi-sct .ffi-chest, #ffi-sct input'), null, `${url}: no finder over single values`);
        const before = [await kept(), calls.length, await page.evaluate(() => window.itemChanges), await page.$eval('#fit-compare', (c) => c.innerHTML)];
        await pickPill(page, 'L');
        const c = await chosen(page);
        assert.deepStrictEqual([c.pills.filter((b) => b[3] === 'true').map((b) => b[2]), c.summary.title], [['L'], 'Inspecting Size L'], url);
        if (rows) assert.deepStrictEqual(c.summary.rows, rows, url);
        assert.strictEqual(await page.textContent('#ffi-sct .ffi-sct-sel-from'), `${nike ? 'Nike' : 'Carhartt'}’s guide lists these body measurements for Size L.`);
        /* right under the sizes, in view, with everything else still folded */
        assert.deepStrictEqual(await page.$eval('#ffi-sct .ffi-sct-pills', (p) => [p.nextElementSibling.className, p.nextElementSibling.checkVisibility()]), ['ffi-sct-sel', true], url);
        assert.deepStrictEqual([await tableNow(page), nike ? (await chestFold(page)).slice(1) : null, await page.$$eval('#ffi-sct .ffi-sct-pills', (ps) => ps.length)], [['View full size table', 'false', false], nike ? [false, false] : null, 1], url);
        assert.doesNotMatch(await page.textContent('#ffi-found'), /recommend|best fit|fits you|will fit|\bmatch|\bbuy\b/i);
        await page.waitForTimeout(100);
        assert.deepStrictEqual([await kept(), calls.length, await page.evaluate(() => window.itemChanges), await page.$eval('#fit-compare', (x) => x.innerHTML)], before, `${url}: a tap asks, saves and changes nothing`);
        assert.deepStrictEqual(await page.evaluate(NEVER), [false, true, 'body-only'], url);
      }
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the chest finder’s fold: opened and closed by keyboard; open, its box, what is typed, the focus and the caret survive the redraws around it; a size tapped, the unit and the fit type keep it as it was', async () => {
      const page = await openPage();
      await serveBody(page);
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      await noSize(page);
      const FOLDED = ['Know your chest measurement?', false, false];
      const OPEN = ['Know your chest measurement?', true, true];
      await page.focus('#ffi-sct .ffi-chest > summary');
      for (const want of [OPEN, FOLDED, OPEN]) { await page.keyboard.press('Enter'); assert.deepStrictEqual(await chestFold(page), want); }
      await page.keyboard.press('Tab');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chest-in-0', 'the box is the next stop');
      await page.evaluate(() => { window.box = document.activeElement; });
      /* a digit put in the middle: 3|9.5 → 38|9.5 is no chest, and back; the caret stays where it was typed */
      await page.keyboard.type('39.5');
      for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowLeft');
      const typing = () => page.evaluate(() => [document.activeElement === window.box, window.box.isConnected, window.box.value, window.box.selectionStart]);
      await page.keyboard.type('8');
      assert.deepStrictEqual([await typing(), await inspecting(page)], [[true, true, '389.5', 2], null]);
      await page.keyboard.press('Backspace');
      assert.deepStrictEqual([await typing(), await inspecting(page)], [[true, true, '39.5', 1], ['Inspecting Size M', '37.5–41 in', ['M']]]);
      /* a redraw from elsewhere (the garment owned read again) */
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('fynd:reference-change')));
      assert.deepStrictEqual([await typing(), await chestFold(page)], [[true, true, '39.5', 1], OPEN]);
      /* a size tapped: the shopper's own, the same box kept open with its chest */
      await pickPill(page, 'L');
      assert.deepStrictEqual([await inspecting(page), await chestFold(page), await page.evaluate(() => [document.getElementById('ffi-chest-in-0') === window.box, window.box.value])], [['Inspecting Size L', '41–44 in', ['L']], OPEN, [true, '39.5']]);
      await toUnitShown(page, 'cm');
      await showCut(page, 'tall');
      assert.deepStrictEqual([await inspecting(page), await chestFold(page), (await finder(page)).value], [['Inspecting Size L Tall', '104–112 cm', ['L Tall']], OPEN, '100.3']);
      /* folded, it stays folded, the chest kept */
      await page.click('#ffi-sct .ffi-chest > summary');
      await pickPill(page, 'S Tall');
      await toUnitShown(page, 'in');
      assert.deepStrictEqual([await chestFold(page), (await finder(page)).value, (await inspecting(page))[0]], [FOLDED, '39.5', 'Inspecting Size S Tall']);
      assert.deepStrictEqual([await page.evaluate(NEVER), page.errors], [[false, true, 'body-only'], []]);
      await page.context().close();
    });

    await test('the chest finder on a body-size guide (Nike FN3859): under the sizes, labelled, nothing chosen until a chest is given; 39 in and 99 cm are Size M, inspected and said as a published range, never a fit; Regular | Tall and in | cm keep the chest and the size, with no drift; typing keeps the focus; nothing asked, stored or comparable', async () => {
      const page = await openPage();
      await serveBody(page);
      const calls = apiCalls(page);
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      await noSize(page);
      const result = await page.$eval('#fit-compare', (c) => c.innerHTML);
      const asked = calls.length;
      hits.length = 0;
      await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); window.stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]); });
      assert.deepStrictEqual(await finder(page), { label: 'Enter your chest measurement', help: 'Measure around the fullest part of your chest.', value: '', unit: 'in', state: 'empty', said: null, options: [] });
      assert.strictEqual(await inspecting(page), null, 'no size without a chest or a pick');
      /* where it is, and how it is named */
      assert.deepStrictEqual(await page.$eval('#ffi-sct .ffi-sct-family', (f) => [...f.children].map((n) => n.className.split(' ').pop())), ['ffi-sct-pills', 'ffi-sct-hint', 'ffi-chest', 'ffi-sct-toggle', 'ffi-sct-full', 'ffi-sct-unit-note']);
      assert.deepStrictEqual(await page.$eval('#ffi-chest-in-0', (i) => [i.labels[0].textContent, i.inputMode, i.getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id).className), document.getElementById('ffi-chest-in-0-result').getAttribute('aria-live')]),
        ['Enter your chest measurement', 'decimal', ['ffi-chest-in', 'ffi-chest-help', 'ffi-chest-result'], 'polite']);
      /* typed key by key: the box keeps its focus and caret through every redraw */
      await page.evaluate(() => { window.box = document.getElementById('ffi-chest-in-0'); });
      await type(page, '39');
      assert.deepStrictEqual(await finder(page).then((f) => [f.state, f.said, f.options]), ['one', 'Your 39 in chest falls within Nike’s published Size M range (37.5–41 in).', []]);
      assert.deepStrictEqual(await inspecting(page), ['Inspecting Size M', '37.5–41 in', ['M']]);
      assert.deepStrictEqual(await page.evaluate(() => [document.activeElement === window.box, window.box.isConnected, window.box.selectionStart]), [true, true, 2]);
      /* decimals, as typed */
      await type(page, '39.25');
      assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.said]), ['39.25', 'Your 39.25 in chest falls within Nike’s published Size M range (37.5–41 in).']);
      /* Enter asks for nothing and submits nothing */
      await page.keyboard.press('Enter');
      /* Tall: the same chest, that view's own column */
      await showCut(page, 'tall');
      assert.deepStrictEqual([await inspecting(page), await finder(page).then((f) => [f.value, f.said])], [['Inspecting Size M Tall', '37.5–41 in', ['M Tall']], ['39.25', 'Your 39.25 in chest falls within Nike’s published Size M Tall range (37.5–41 in).']]);
      await showCut(page, 'regular');
      assert.deepStrictEqual(await inspecting(page), ['Inspecting Size M', '37.5–41 in', ['M']]);
      /* units, back and forth: the same chest every time, never worked out from a rounded one */
      for (let i = 0; i < 5; i += 1) {
        await toUnitShown(page, 'cm');
        assert.deepStrictEqual([await finder(page).then((f) => [f.value, f.unit, f.said]), await inspecting(page)], [['99.7', 'cm', 'Your 99.7 cm chest falls within Nike’s published Size M range (96–104 cm).'], ['Inspecting Size M', '96–104 cm', ['M']]]);
        await toUnitShown(page, 'in');
        assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.unit]), ['39.25', 'in']);
      }
      /* centimetres typed: Nike's own centimetres */
      await toUnitShown(page, 'cm');
      await type(page, '99');
      assert.deepStrictEqual([await finder(page).then((f) => [f.state, f.said]), await inspecting(page)], [['one', 'Your 99 cm chest falls within Nike’s published Size M range (96–104 cm).'], ['Inspecting Size M', '96–104 cm', ['M']]]);
      await toUnitShown(page, 'in');
      assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.state, f.said]), ['39', 'one', 'Your 39 in chest falls within Nike’s published Size M range (37.5–41 in).']);
      /* a pick of the shopper's own stays, the size the chest falls in offered beside it; its button chooses it, focus on the pill */
      await pickPill(page, 'S');
      assert.deepStrictEqual([await inspecting(page), await finder(page).then((f) => f.options)], [['Inspecting Size S', '35–37.5 in', ['S']], [['M · 37.5–41 in', 'false']]]);
      await page.click('#ffi-sct .ffi-chest-match');
      assert.deepStrictEqual([await inspecting(page), await finder(page).then((f) => f.options), await page.evaluate(() => document.activeElement.dataset.size)], [['Inspecting Size M', '37.5–41 in', ['M']], [], 'M']);
      /* the words: a published range, nothing more; the result untouched */
      assert.doesNotMatch(await page.textContent('#ffi-found'), /recommend|verified|best fit|will fit|perfect|\bmatch/i);
      assert.strictEqual(await page.$eval('#fit-compare', (c) => c.innerHTML), result);
      assert.strictEqual(await page.isVisible('#fit-result'), true, 'typing retires no result');
      /* nothing asked, stored, changed or comparable */
      await page.waitForTimeout(200);
      assert.deepStrictEqual([calls.slice(asked), hits.filter((h) => !/metrics=/.test(h)), await page.evaluate(NEVER), await page.evaluate(() => [window.itemChanges, JSON.stringify([{ ...localStorage }, { ...sessionStorage }]) === window.stored])], [[], [], [false, true, 'body-only'], [0, true]]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the chest finder’s other answers: a shared end offers both sizes and chooses neither; between, below and above the published ranges said plainly; empty, worded and implausible entries give no size; a number typed in the wrong unit is read in the one then chosen (the gap: a fixture answer)', async () => {
      const gap = withNote(chart.fromRecord(require('../api/_sizing/records').byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      gap.charts = [{ measures: 'body', unit: 'in', title: 'Gap Size Chart', columns: ['Chest (in)'], dims: ['chest'], rows: [{ size: 'S', values: ['34 - 36'] }, { size: 'M', values: ['38 - 40'] }, { size: 'L', values: ['44'] }] }];
      const page = await openPage();
      await serveBody(page, { [`${SHOP}/chest-gap`]: gap });
      const calls = apiCalls(page);
      await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
      await noSize(page);
      const asked = calls.length;
      const said = () => finder(page).then((f) => [f.state, f.said, f.options]);
      /* 41 in ends M and starts L */
      const SHARED = (a, b) => ['several', `Your 41 in chest falls within more than one of Nike’s published ${/Tall/.test(a[0]) ? 'Tall' : 'Regular'} size ranges. Choose one to inspect:`, [a, b]];
      await type(page, '41');
      assert.deepStrictEqual([await said(), await inspecting(page)], [SHARED(['M · 37.5–41 in', 'false'], ['L · 41–44 in', 'false']), null], 'both, neither chosen');
      assert.ok((await page.$$eval('#ffi-sct .ffi-chest-match', (bs) => bs.map((b) => [b.tagName, b.getBoundingClientRect().height >= 36]))).every((b) => b[0] === 'BUTTON' && b[1]));
      /* Nike's centimetres are rounded (M ends at 104, 41 in is 104.14): still both, said in the inches given */
      await toUnitShown(page, 'cm');
      assert.deepStrictEqual([(await finder(page)).value, await said()], ['104.1', SHARED(['M · 37.5–41 in', 'false'], ['L · 41–44 in', 'false'])]);
      await toUnitShown(page, 'in');
      /* by keyboard */
      await page.focus('#ffi-sct .ffi-chest-match[data-match="L"]');
      await page.keyboard.press('Enter');
      assert.deepStrictEqual([await said(), await inspecting(page)], [SHARED(['M · 37.5–41 in', 'false'], ['L · 41–44 in', 'true']), ['Inspecting Size L', '41–44 in', ['L']]]);
      await showCut(page, 'tall');
      assert.deepStrictEqual([await said(), await inspecting(page)], [SHARED(['M Tall · 37.5–41 in', 'false'], ['L Tall · 41–44 in', 'true']), ['Inspecting Size L Tall', '41–44 in', ['L Tall']]]);
      /* outside every range in view: XXS starts at 28.5 in, 4XL ends at 63; Tall starts at S, 35 */
      await type(page, '30');
      assert.deepStrictEqual((await said()).slice(0, 2), ['below', 'Your 30 in chest is below Nike’s published Tall size ranges, which start at 35 in (Size S Tall).']);
      await showCut(page, 'regular');
      assert.deepStrictEqual((await said()).slice(0, 2), ['one', 'Your 30 in chest falls within Nike’s published Size XXS range (28.5–31.5 in).'], 'the sizes in view');
      await type(page, '26');
      assert.deepStrictEqual(await said(), ['below', 'Your 26 in chest is below Nike’s published Regular size ranges, which start at 28.5 in (Size XXS).', []]);
      await type(page, '65');
      assert.deepStrictEqual(await said(), ['above', 'Your 65 in chest is above Nike’s published Regular size ranges, which end at 63 in (Size 4XL).', []]);
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');

      /* a guide with a real gap, and one size of a single value, which is no range */
      await pasteLink(page, `${SHOP}/chest-gap`);
      await noSize(page);
      const askedGap = calls.length;
      assert.deepStrictEqual([await guideTitle(page), (await finder(page)).value], ['Nike Size Guide · Gap', ''], 'another item: the chest typed for the last one is gone');
      await type(page, '37');
      assert.deepStrictEqual([await said(), await inspecting(page)], [['between', 'Your 37 in chest falls between Nike’s published ranges for Size S (34–36 in) and Size M (38–40 in).', []], null]);
      /* inches only: its ranges as published, the chest said in both */
      await toUnitShown(page, 'cm');
      await type(page, '99');
      assert.deepStrictEqual((await said()).slice(0, 2), ['one', 'Your 99 cm chest (39 in) falls within Nike’s published Size M range (38–40 in).']);
      await toUnitShown(page, 'in');
      await type(page, '44');
      assert.deepStrictEqual((await said()).slice(0, 2), ['above', 'Your 44 in chest is above Nike’s published size ranges, which end at 40 in (Size M).'], 'no range made up for L');

      /* no chest, no size: the one it chose goes with it */
      for (const [text, state, words] of [['', 'empty', null], ['abc', 'invalid', 'Enter your chest measurement as a number, like 39 or 99.'], ['-39', 'invalid', 'Enter your chest measurement as a number, like 39 or 99.'],
        ['0', 'invalid', 'Enter your chest measurement as a number, like 39 or 99.'], ['99', 'invalid', 'Enter a body chest measurement between 24 and 67 in.']]) {
        await type(page, '39');
        assert.strictEqual((await inspecting(page))[0], 'Inspecting Size M');
        await type(page, text);
        assert.deepStrictEqual([await said(), await inspecting(page)], [[state, words, []], null], `"${text}"`);
      }
      /* 99 was never a chest in inches: in centimetres it is the 99 typed, not 251.5 */
      await toUnitShown(page, 'cm');
      assert.deepStrictEqual(await finder(page).then((f) => [f.value, f.state]), ['99', 'one']);
      assert.strictEqual(calls.length, askedGap, 'nothing asked by typing, choosing or switching');
      assert.ok(askedGap >= asked);
      assert.deepStrictEqual([await page.evaluate(NEVER), page.errors], [[false, true, 'body-only'], []]);
      await page.context().close();
    });

    await test('the full table behind its button: closed at first with the finder, the toggles, the sizes and the summary in view; opened and closed in place, by mouse and keyboard, keeping the chest, the size and the focus; at desktop and phone widths, nothing wider than the screen', async () => {
      for (const viewport of [null, { width: 375, height: 812 }, { width: 320, height: 640 }]) {
        const page = await openPage(viewport);
        await serveBody(page);
        await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
        await noSize(page);
        const unseen = () => page.evaluate(() => ['.ffi-chest-input', '.ffi-sct-cuts', '.ffi-sct-units', '.ffi-sct-pills', '.ffi-sct-sel', '.ffi-sct-sel-table'].filter((q) => !document.querySelector(`#ffi-sct ${q}`).checkVisibility()));
        const wide = () => page.evaluate(() => {
          const b = document.getElementById('ffi-found');
          const right = b.getBoundingClientRect().right;
          return [document.documentElement.scrollWidth <= document.documentElement.clientWidth, [...b.querySelectorAll('*')].filter((n) => !n.closest('.ffi-sct-scroll') && n.checkVisibility() && n.getBoundingClientRect().right > right + 1).map((n) => n.className)];
        });
        await type(page, '39');
        assert.deepStrictEqual([await tableNow(page), await unseen(), await wide()], [['View full size table', 'false', false], [], [true, []]]);
        if (process.env.FYND_SHOTS) await (await page.$('#ff-step-target')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-chest-finder-${viewport ? viewport.width : 'desktop'}.png`) });
        await page.evaluate(() => { window.table = document.querySelector('#ffi-sct .ffi-sct-table'); });
        await toggleTable(page);
        assert.deepStrictEqual([await tableNow(page), await unseen(), await wide()], [['Hide full size table', 'true', true], [], [true, []]]);
        assert.deepStrictEqual(await page.evaluate(() => [document.activeElement.className, document.querySelector('#ffi-sct .ffi-sct-table') === window.table]), ['link-btn ffi-sct-toggle', true], 'the same table, shown; focus stays');
        assert.deepStrictEqual([(await finder(page)).value, (await inspecting(page))[0]], ['39', 'Inspecting Size M']);
        /* open, it stays open as the size, the cut and the unit change */
        await pickPill(page, 'L');
        await showCut(page, 'tall');
        await toUnitShown(page, 'cm');
        assert.deepStrictEqual([(await tableNow(page))[2], (await chosen(page)).heads], [true, ['L Tall']]);
        await page.focus('#ffi-sct .ffi-sct-toggle');
        await page.keyboard.press('Space');
        assert.deepStrictEqual([await tableNow(page), await unseen(), (await inspecting(page))[0], (await finder(page)).value], [['View full size table', 'false', false], [], 'Inspecting Size L Tall', '99.1']);
        /* two sizes offered: still inside the screen */
        await type(page, '104');
        assert.deepStrictEqual([(await finder(page)).options.length, await wide()], [2, [true, []]]);
        if (process.env.FYND_SHOTS) await (await page.$('#ff-step-target')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-chest-both-${viewport ? viewport.width : 'desktop'}.png`) });
        /* one heading, and none of the labels it replaced */
        assert.deepStrictEqual(await page.$$eval('#ffi-found h2, #ffi-found h3, #ffi-found h4, #ffi-found .ffi-sct-name, #ffi-found .ffi-card-reason', (hs) => hs.map((h) => h.textContent)), ["Nike Size Guide · Gender Neutral (Men's Based)"]);
        assert.ok(!/Body-size chart|Size Chart/.test(await page.textContent('#ffi-found')));
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('no chest finder where a guide publishes no readable chest range: Carhartt’s single values (K121, K124) keep their sizes, summary and table; no saved chest: the finder is empty beside the notes there are', async () => {
      const page = await openPage();
      await serveBody(page);
      for (const id of ['carhartt-k121-loose-fit-midweight-hoodie-us', 'carhartt-k124-loose-fit-midweight-crewneck-us']) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, urlOf(id));
        assert.deepStrictEqual([await finder(page), (await page.$$('#ffi-sct input')).length, await page.evaluate(() => window.FindFitItem.hasChestFinder())], [null, 0, false], id);
        await pickPill(page, 'L');
        assert.deepStrictEqual(await inspecting(page), ['Inspecting Size L', '44 in', ['L']], id);
        assert.deepStrictEqual(await page.evaluate(NEVER), [false, true, 'body-only'], id);
      }
      await page.context().close();
      const waist = await openPage();
      await serveBody(waist);
      await withProfile(waist, { unit: 'in', waist: 33 });
      await pasteLink(waist, urlOf('nike-ih1121-premium-essentials-tshirt-us'));
      assert.deepStrictEqual(await finder(waist).then((f) => [f.value, f.state]), ['', 'empty']);
      await type(waist, '39');
      assert.deepStrictEqual((await chosen(waist)).notes, ['Your saved waist measurement (33 in) is within this size’s published body range.']);
      assert.deepStrictEqual(await waist.evaluate(() => { const m = window.FindFitReference.savedProfile().measurements; return [m.unit, m.waist, m.chest == null]; }), ['in', 33, true], 'nothing is saved to the profile');
      assert.deepStrictEqual(waist.errors, []);
      await waist.context().close();
    });

    await test('layout, desktop and 375px: the size pills wrap, each a whole and usable target, with no sideways scroll of their own; choosing the last size brings its column into view inside the table’s own scroller — never the page, which keeps its place; no sideways page scroll', async () => {
      for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
        const page = await openPage(viewport);
        await serveBody(page);
        await pasteLink(page, urlOf('nike-fn3859-club-pullover-fleece-hoodie-us'));
        const last = '4XL Tall';
        await showCut(page, 'tall');
        await toggleTable(page);
        /* the test's own positioning, instant and settled: the page's smooth scrolling (styles.css, html)
           turned off for this page only, so the baseline is where the page stays, not a frame of an animation */
        await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
        await page.$eval('#ffi-sct .ffi-sct-pills', (r) => { r.scrollIntoView({ block: 'center', behavior: 'instant' }); });
        await page.evaluate(() => new Promise((done) => {
          let last = -1;
          let still = 0;
          const tick = () => { const y = window.scrollY; still = y === last ? still + 1 : 0; last = y; if (still >= 3) done(); else requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        }));
        /* the pill whole in the viewport, so the click itself never needs to scroll the page */
        const seen = await page.$eval(`#ffi-sct .ffi-sct-pill[data-size="${last}"]`, (b) => { const r = b.getBoundingClientRect(); return [r.top >= 0 && r.bottom <= window.innerHeight, r.left >= 0 && r.right <= window.innerWidth]; });
        assert.deepStrictEqual(seen, [true, true], 'the pill in view before it is clicked');
        /* where the page is just before, just after the click's own handler (its redraw and focus are
           synchronous, so a listener on the document, reached last, sees them done) and once the next frames are drawn */
        await page.evaluate(() => {
          window.scrollAt = { before: window.scrollY };
          document.addEventListener('click', () => { window.scrollAt.handled = window.scrollY; }, { once: true });
        });
        const pageY = await page.evaluate(() => window.scrollAt.before);
        await pickPill(page, last);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { window.scrollAt.drawn = window.scrollY; done(); }))));
        assert.deepStrictEqual(await page.evaluate(() => window.scrollAt), { before: pageY, handled: pageY, drawn: pageY }, 'choosing a size never moves the page: not in its handler, not after its redraw and focus');
        const m = await page.evaluate((size) => {
          const f = document.querySelector('#ffi-sct .ffi-sct-family');
          const sc = f.querySelector('.ffi-sct-scroll').getBoundingClientRect();
          const th = f.querySelector(`thead th[data-size="${size}"]`).getBoundingClientRect();
          const corner = f.querySelector('.ffi-sct-corner').getBoundingClientRect();
          const pills = [...f.querySelectorAll('.ffi-sct-pill')];
          return {
            th: [th.left, th.right], sc: [sc.left, sc.right], corner: corner.right,
            scrolled: f.querySelector('.ffi-sct-scroll').scrollLeft,
            pillsRow: [f.querySelector('.ffi-sct-pills').scrollWidth, f.querySelector('.ffi-sct-pills').clientWidth],
            clipped: pills.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent),
            heights: pills.map((b) => Math.round(b.getBoundingClientRect().height)),
            y: window.scrollY, page: [document.documentElement.scrollWidth, document.documentElement.clientWidth]
          };
        }, last);
        assert.ok(m.th[0] >= m.corner - 1 && m.th[1] <= m.sc[1] + 1, `the chosen column in view, clear of the sticky column: ${JSON.stringify(m)}`);
        if (viewport.width < 500) assert.ok(m.scrolled > 0, `the table scrolls inside its own wrapper: ${JSON.stringify(m)}`);
        assert.ok(m.pillsRow[0] <= m.pillsRow[1], `the pills wrap, never a second sideways scroll: ${JSON.stringify(m)}`);
        assert.strictEqual(m.y, pageY, 'the page itself never jumps');
        assert.deepStrictEqual(m.clipped, [], JSON.stringify(m));
        assert.ok(m.heights.every((h) => h >= 36), JSON.stringify(m.heights));
        assert.ok(m.page[0] <= m.page[1], `no sideways page scroll: ${JSON.stringify(m)}`);
        if (process.env.FYND_SHOTS) await (await page.$('#ffi-found')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-size-select-${viewport.width < 500 ? 'phone' : 'wide'}.png`) });
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('chart families keep their own tables; a guide in both units shows its own values in each; a row in one unit only is converted and named; an empty cell stays —; a cell that isn’t a plain number or range, a height and an equivalent size are shown as published, never converted (fixture answer)', async () => {
      const records = require('../api/_sizing/records');
      const base = withNote(chart.fromRecord(records.byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null));
      const answer = JSON.parse(JSON.stringify(base));
      const regular = answer.charts[0];
      delete regular.guide;
      /* a second family: its own title and sizes, its chest in both units (one centimetre cell left empty),
         a waist in inches only (one cell not a plain range), a height in feet and inches, an equivalent size */
      answer.charts.push({ measures: 'body', unit: 'both', title: 'Tall Size Chart', columns: ['Chest (in)', 'Chest (cm)', 'Waist (in)', 'Height', 'EU size'],
        rows: [{ size: 'LT', values: ['41 - 44', '104 - 112', '34 ½ - 37', '5′11″–6′3″', '52'] }, { size: 'XLT', values: ['44 - 48.5', '', '37–40 / 94–102', '6′1″–6′5″', ''] }] });
      const url = `${SHOP}/families`;
      const page = await openPage();
      await page.route('**/api/size-recommendation?chart=*', (route) => (new URL(route.request().url()).searchParams.get('chart') === url
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: answer }) }) : route.continue()));
      hits.length = 0;
      await pasteLink(page, url);
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
      const regularLabel = regular.columns[0].replace(/\s*\(in\)$/, '');
      const inches = await sizeChart(page);
      assert.deepStrictEqual(inches.families.map((f) => [f.name, f.head]), [
        [regular.title, ['Size'].concat(regular.rows.map((r) => r.size))],
        ['Tall Size Chart', ['Size', 'LT', 'XLT']]], 'each family its own title and sizes');
      assert.deepStrictEqual(inches.families[1].rows, [
        ['Chest', '41 - 44', '44 - 48.5'],
        ['Waist', '34 ½ - 37', '37–40 / 94–102'],
        ['Height', '5′11″–6′3″', '6′1″–6′5″'],
        ['EU size', '52', '—']]);
      assert.deepStrictEqual(inches.families[1].hows, [['published', 'published'], ['published', 'published'], ['published', 'published'], ['published', 'missing']]);
      assert.deepStrictEqual(inches.families.map((f) => f.notes), [['in · as published'], ['in · as published']]);
      assert.ok(!/Waist|Height|EU/.test(inches.families[0].rows.map((r) => r[0]).join()), 'the first family gets nothing of the second’s');
      await page.click('#ffi-found .ffi-sct-unit[data-unit="cm"]');
      const cm = await sizeChart(page);
      assert.deepStrictEqual(cm.families[0].rows, [[regularLabel].concat(regular.rows.map((r) => toUnit(r.values[0], 'cm')))]);
      assert.deepStrictEqual(cm.families[1].rows, [
        /* the guide's own centimetres; its empty one stays empty, never worked out from the inches */
        ['Chest', '104 - 112', '—'],
        /* inches only: converted; the cell that isn't a plain range kept as published, marked */
        ['Waist', '87.6–94', '37–40 / 94–102*'],
        ['Height', '5′11″–6′3″', '6′1″–6′5″'],
        ['EU size', '52', '—']]);
      assert.deepStrictEqual(cm.families[1].hows, [['published', 'missing'], ['converted', 'as-published'], ['published', 'published'], ['published', 'missing']]);
      assert.deepStrictEqual(cm.families[1].converted, [false, true, false, false]);
      assert.deepStrictEqual(cm.families.map((f) => f.notes), [[CONVERTED('cm')], [
        '* Shown as published: this value can’t be converted.',
        'cm · Waist converted from inches (1 in = 2.54 cm, rounded to 0.1) — not published in centimetres; the rest as published']]);
      assert.strictEqual(cm.caption, BODY_CAPTION);
      assert.deepStrictEqual([await page.evaluate(() => window.FindFitItem.ready()), hits.filter((h) => /compare=1|candidate=1|decision/.test(h))], [false, []]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a shop’s home page is never offered as the product: no View on store, no Open product page — and no hand entry offered in its place', async () => {
      const page = await openPage();
      for (const home of ['https://www.nike.com/', 'https://www.uniqlo.com/us/en/']) {
        if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
        await pasteLink(page, home);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'We don’t have this product’s size chart yet', home);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'Fynd doesn’t hold this product’s size chart yet.', home);
        assert.deepStrictEqual([await page.$('#ffi-head .ffi-store'), await page.$('#ffi-found .ffi-open'), await page.$('#ffi-found .ffi-card-hint')], [null, null, null], home);
        assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-by-hand, #ffi-found .btn-primary'), [], home);
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => [b.className, b.textContent])), [['link-btn ffi-paste-chart', 'Or paste a size chart']], home);
        assert.ok(await page.$('#ffi-head .ffi-media.is-empty svg.ffi-silhouette'), home);
      }
      /* while a product page on the same shop, FN3859's exact link (no style code in it), is offered as itself.
         Pasted by hand it names no record (no ?record=): looked up by its link alone, as before — never fetched */
      if (await page.$('#ffi-edit')) await page.click('#ffi-edit');
      hits.length = 0;
      await pasteLink(page, 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD');
      assert.ok(hits.some((h) => /chart=/.test(h)) && !hits.some((h) => /record=/.test(h)), JSON.stringify(hits));
      assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'unavailable');
      assert.strictEqual(await page.getAttribute('#ffi-found .ffi-card', 'data-reason'), 'unreviewed');
      assert.deepStrictEqual([await page.getAttribute('#ffi-head .ffi-store', 'href'), await page.getAttribute('#ffi-found .ffi-open', 'href')],
        ['https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD', 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD']);
      assert.deepStrictEqual(await card(page).then((c) => [c.title, c.said, c.openSays, c.byHand, c.hint]), ['We don’t have this product’s size chart yet', EXT_SAID, opens('Nike.com'), BY_HAND_OR, PASTE_HINT]);
      assert.notStrictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'Unverified chart');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the card’s one action: Open product page opens the product’s own page in a new tab; no hand entry is offered beside it', async () => {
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
      /* no way to type the item's measurements instead: Find Fit is search and pick only */
      assert.deepStrictEqual(await matched(page, '#ff-manual, #ffc-form, #ffi-found .ffi-by-hand'), []);
      /* pasting its chart is the card's one primary action; the product's own page beside it */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => [b.className, b.textContent])), PASTE_FIRST);
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card-actions a, #ffi-found .ffi-card-actions button', (ns) => ns.map((n) => n.className)), ['btn btn-primary ffi-paste-chart', 'btn btn-secondary ffi-open']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body-only card, warmly said and never compared: the shopper’s garment named once, above the card (Comparing against), where its chart came from with its help, each size a pressable pill showing only the brand’s published body values in their own unit, the product page and the extension in one callout, no feedback button — at desktop and phone widths, by keyboard', async () => {
      const records = require('../api/_sizing/records');
      const ih = records.byId('nike-ih1121-premium-essentials-tshirt-us');
      const url = `${SHOP}/ih1121-pills`;
      const answer = withNote(chart.fromRecord(ih, null));
      /* one size's cell left empty: never shown, never filled in */
      const gap = JSON.parse(JSON.stringify(answer));
      gap.charts.find((c) => c.measures === 'body').rows.find((r) => r.size === 'XS').values = gap.charts.find((c) => c.measures === 'body').rows.find((r) => r.size === 'XS').values.map(() => '');
      const gapGuide = gap.charts.find((c) => c.measures === 'body').guide.rows.find((r) => r.size === 'XS');
      gapGuide.values = gapGuide.values.map(() => '');
      const gapUrl = `${SHOP}/ih1121-gap`;
      for (const viewport of [null, { width: 375, height: 812 }]) {
        const page = await openPage(viewport);
        await page.route('**/api/size-recommendation?chart=*', (route) => {
          const u = new URL(route.request().url()).searchParams.get('chart');
          const a = u === url ? answer : u === gapUrl ? gap : null;
          return a ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chart: a }) }) : route.continue();
        });
        hits.length = 0;
        /* the shopper's own garment, by hand: kept in step 1 (openPage), a hoodie in M */
        await page.waitForSelector('.ff-ref--visit');
        await page.evaluate(() => { window.itemChanges = 0; document.addEventListener('fynd:item-change', () => { window.itemChanges += 1; }); });
        await pasteLink(page, url);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
        const changesAfterLookup = await page.evaluate(() => window.itemChanges);

        /* 8: the shopper's garment, named once — by step 2's own line, with its Change — and never
           repeated on the item's card, which starts with the item itself */
        assert.match(await page.textContent('#ff-against-text'), /^Comparing against: .+ · Size M/);
        assert.strictEqual(await page.isVisible('#ff-against-change'), true);
        assert.deepStrictEqual(await page.$eval('#ffi-found', (b) => [b.firstElementChild.className, b.querySelectorAll('.ffi-ref').length, /Your hoodie/.test(b.textContent)]),
          ['ffi-card', 0, false]);
        /* the item's own header comes first, on its own */
        assert.deepStrictEqual(await page.$eval('#ffi-head', (b) => [b.firstElementChild.className, /Your hoodie/.test(b.textContent)]), ['ffi-head', false]);

        /* 1: where its chart came from (Nike's size chart page), what that means behind an info button; the status itself unchanged */
        assert.deepStrictEqual(await idOf(page).then((i) => i.provenance), ['record', 'From Nike’s body-size guide']);
        assert.strictEqual(answer.verification, 'unverified');
        const help = () => page.$eval('#ffi-head', (b) => {
          const btn = b.querySelector('.ffi-id-line .ff-info');
          const p = document.getElementById(btn.getAttribute('aria-controls'));
          return [btn.getAttribute('aria-label'), btn.getAttribute('aria-expanded'), p.hidden, p.textContent, b.querySelector('.ffi-provenance').getAttribute('aria-describedby') === p.id];
        });
        const HELP = 'This is the size information the brand publishes for this product, as Fynd copied it. Fynd hasn’t yet checked it against the brand’s own page, so it shows it as published, and a size worked out from it is preliminary, not verified.';
        assert.deepStrictEqual(await help(), ['About this size information', 'false', true, HELP, true]);
        await page.focus('#ffi-head .ffi-id-line .ff-info');
        await page.keyboard.press('Enter');
        assert.deepStrictEqual(await help(), ['About this size information', 'true', false, HELP, true]);
        await page.keyboard.press('Escape');
        assert.deepStrictEqual((await help()).slice(1, 3), ['false', true]);

        /* 2: brand-aware words */
        assert.deepStrictEqual([await cardLabel(page), await guideTitle(page)], [BODY_SAID, "Nike Size Guide · Men's Tops & Tees"]);
        /* said nowhere on the card: no explanation in the label, the chart or the footer */
        const onceSaid = () => caveats(page);
        assert.strictEqual(await onceSaid(), 0);

        /* 3: the Size Chart in view at once: every size across, its one published row, an empty cell as — */
        const body = answer.charts.find((c) => c.measures === 'body');
        assert.deepStrictEqual(body.dims, ['chest']);
        assert.strictEqual(body.unit, 'in');
        assert.deepStrictEqual((await sizeChart(page)).families[0].rows[0].slice(1), ih.bodyGuide.rows.find((r) => r.heading === 'Chest (in)').values.filter((v, i) => !/ Tall$/.test(ih.bodyGuide.sizes[i])));
        assert.deepStrictEqual(await matched(page, OLD_BODY), []);
        /* 6: no method made up, never called a garment measurement or a fit */
        const chartText = await page.textContent('#ffi-sct');
        assert.ok(!/armpit|pit to pit|flat|all the way around|circumference|recommend|will fit|best fit|your size/i.test(chartText), chartText);
        assert.ok(!/Body-size guide · not garment measurements/.test(chartText), 'no caption repeating the caveat');
        assert.strictEqual(await onceSaid(), 0);
        /* the toggle by keyboard */
        await page.focus('#ffi-found .ffi-sct-unit[data-unit="cm"]');
        await page.keyboard.press('Enter');
        assert.deepStrictEqual([(await sizeChart(page)).units.map((u) => u[3]), await page.evaluate(() => document.activeElement.dataset.unit)], [['false', 'true'], 'cm']);
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Space');
        assert.deepStrictEqual((await sizeChart(page)).units.map((u) => u[3]), ['true', 'false']);
        await toggleTable(page);
        /* the first column stays in view while the sizes scroll across under it */
        const sticky = await page.$eval('#ffi-found .ffi-sct-scroll', (sc) => {
          sc.scrollLeft = sc.scrollWidth;
          const box = sc.getBoundingClientRect();
          const label = sc.querySelector('tbody th[scope="row"]').getBoundingClientRect();
          const corner = sc.querySelector('.ffi-sct-corner').getBoundingClientRect();
          const first = sc.querySelector('tbody td').getBoundingClientRect();
          return { scrolls: sc.scrollWidth > sc.clientWidth, scrolled: sc.scrollLeft, labelAt: Math.round(label.left - box.left - sc.clientLeft), cornerAt: Math.round(corner.left - box.left - sc.clientLeft), firstGone: first.left < label.right - 1, position: getComputedStyle(sc.querySelector('tbody th[scope="row"]')).position };
        });
        assert.strictEqual(sticky.position, 'sticky');
        if (sticky.scrolls) assert.ok(sticky.scrolled > 0 && sticky.labelAt === 0 && sticky.cornerAt === 0 && sticky.firstGone, `label column kept in view: ${JSON.stringify(sticky)}`);
        else assert.ok(!viewport, `the phone's table scrolls: ${JSON.stringify(sticky)}`);
        await page.$eval('#ffi-found .ffi-sct-scroll', (sc) => { sc.scrollLeft = 0; });
        if (process.env.FYND_SHOTS) await (await page.$('#ffi-found')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-body-chart-${viewport ? 'phone' : 'desktop'}.png`) });

        /* 4: information only — no item change, no source, never ready, nothing asked of the engine, no verdict */
        assert.strictEqual(await page.evaluate(() => window.itemChanges), changesAfterLookup, 'switching units fired no item change');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
        assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|decision/.test(h)), [], 'nothing compared');
        assert.deepStrictEqual(await noSize(page), [false, UNAVAILABLE_SAID, 0], 'no size: one neutral line under the card');
        assert.deepStrictEqual(await matched(page, '#ffi-found .ff-verdict, #ffi-found .fit-bar, #ffi-found [data-verdict]'), []);

        /* 9: a body chart Fynd holds: information only — no product-page button, no extension step, no badge
           and no action of its own (the product's store page is in the item's header, once); the card
           ends with the Size Chart, its body-measurement caption last, nothing under it */
        assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-open, #ffi-found .ffi-card-hint, #ffi-found .ffi-card-alt, #ffi-found .ffi-card-paste, #ffi-found .ffi-card-actions, #ffi-found .size-chart-pending'), []);
        assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-card .btn', (bs) => bs.map((b) => [b.className, b.textContent])), []);
        assert.ok(!BODY_GONE.test(await page.textContent('#ffi-found')));
        assert.deepStrictEqual(await page.$$eval('#ffi-head .ffi-store, #ffi-found .ffi-store', (as) => as.map((a) => [a.getAttribute('href'), Boolean(a.closest('.ffi-sct')), Boolean(a.closest('.ffi-id'))])), [[ih.product.url, false, true]], 'one store link, in the item’s header');
        const end = await page.$eval('#ffi-found .ffi-card', (c) => {
          const sct = c.lastElementChild;
          const cap = sct.lastElementChild.lastElementChild;
          const pad = parseFloat(getComputedStyle(c).paddingBottom);
          return { last: sct.id, caption: [cap.className, cap.textContent], below: Math.round(c.getBoundingClientRect().bottom - cap.getBoundingClientRect().bottom - pad - parseFloat(getComputedStyle(c).borderBottomWidth)) };
        });
        assert.deepStrictEqual([end.last, end.caption[0]], ['ffi-sct', 'ffi-sct-unit-note'], 'the card ends with the chart: its unit note last');
        assert.ok(end.below <= 1, `nothing under the chart but the card's own padding: ${JSON.stringify(end)}`);
        /* 10: no feedback or "ask the team" action anywhere on the card */
        assert.deepStrictEqual(await page.$$eval('#ffi-found button, #ffi-found a', (ns) => ns.map((n) => n.textContent).filter((t) => /ask|team|request|feedback|suggest/i.test(t))), []);
        /* 11: nothing wider than the card, every control reachable */
        const fit = await page.$eval('#ffi-found', (b) => {
          const right = b.getBoundingClientRect().left + b.clientLeft + b.clientWidth;
          const over = [...b.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > right + 1).slice(0, 5).map((n) => `${n.tagName.toLowerCase()}.${n.className} (${Math.round(n.getBoundingClientRect().width)}px)`);
          return { scrollWidth: b.scrollWidth, clientWidth: b.clientWidth, over, viewport: `${innerWidth}×${innerHeight}` };
        });
        assert.ok(fit.scrollWidth <= fit.clientWidth + 1, `no sideways scroll: ${JSON.stringify(fit)}`);
        assert.ok(await page.$$eval('#ffi-found .ffi-sct-unit', (bs) => bs.every((b) => b.getBoundingClientRect().height >= 32 && b.tabIndex === 0)));

        /* 5: a size whose cells the chart leaves empty: still a column, its cell —, in either unit; never filled in.
           "Change item" (its accessible name starting with the same words) reopens the item's controls */
        assert.deepStrictEqual([await page.textContent('#ffi-edit'), (await page.getAttribute('#ffi-edit', 'aria-label')).startsWith('Change item')], ['Change item', true]);
        await page.click('#ffi-edit');
        assert.ok(['ffq-input', 'ffi-link'].includes(await page.evaluate(() => document.activeElement.id)) && await page.isVisible('#ffi-link-box'), 'into the item’s own search or link');
        await pasteLink(page, gapUrl);
        assert.strictEqual(await page.getAttribute('#ffi-found', 'data-state'), 'body-only');
        const xs = ih.bodyGuide.sizes.indexOf('XS') + 1;
        for (const unit of ['in', 'cm']) {
          await page.click(`#ffi-found .ffi-sct-unit[data-unit="${unit}"]`);
          const t = await sizeChart(page);
          assert.strictEqual(t.families[0].head[xs], 'XS', unit);
          /* every row's XS cell —, in either unit: never worked out from the other unit or a neighbour */
          assert.deepStrictEqual(t.families[0].rows.map((r) => r[xs]), t.families[0].rows.map(() => '—'), unit);
          assert.deepStrictEqual(t.families[0].hows.map((h) => h[xs - 1]), t.families[0].hows.map(() => 'missing'), unit);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('the measuring methods stay canonical, and Find Fit asks for none: FitCandidate.METHODS in the page is the shared module’s own — chest flat (armpit to armpit) and all the way around kept apart — with no method choice, measurement or unit field on the page', async () => {
      const page = await openPage();
      const got = await page.evaluate(() => ({
        methods: Object.fromEntries(Object.entries(window.FitCandidate.METHODS).map(([d, list]) => [d, list.map((m) => [m.id, m.label])])),
        selects: document.querySelectorAll('#ff-form select[id^="ffc-how-"], #ff-form select[id^="ffr-how-"], #ffr-construction, #ffc-construction').length,
        fields: document.querySelectorAll('#ff-form input[data-measure], #ff-form input[name="ff-unit"], #ffr-unit').length
      }));
      const shared = require('../assets/fit-candidate.js');
      assert.deepStrictEqual(got.methods, Object.fromEntries(Object.entries(shared.METHODS).map(([d, list]) => [d, list.map((m) => [m.id, m.label])])));
      assert.deepStrictEqual(got.methods.chestWidth.slice(0, 2), [['flat-width-armpit-to-armpit', 'Flat, armpit to armpit'], ['garment-circumference', 'All the way around']]);
      assert.deepStrictEqual([got.selects, got.fields], [0, 0], 'no method, measurement or unit field on Find Fit');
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
      await page.waitForSelector('#ffi-head[data-state="assisted"] .ffi-media img');
      await page.waitForFunction(() => document.querySelector('#ffi-head .ffi-media img').complete);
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

    /* ---------- a garment from the Fynd extension (#fynd-garment=…, Use in Find Fit) ---------- */
    const GARMENT_ID = 'AbCdEfGhIjKlMnOpQrStUv';
    const extGarment = (measurements, id) => Payload.encodeGarment('hoodies', { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'M', measurements } }, id || GARMENT_ID);
    const MEASURED = { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 };

    await test('a garment from the Fynd extension: scrubbed from the address, offered with its measurements, never used unasked — chosen, it is this visit’s measured garment and step 1 can go on', async () => {
      const page = await openPage(null, `index.html?keep=1#fynd-garment=${extGarment(MEASURED)}`, null, { step: 1 });
      const at = await page.evaluate(() => ({ hash: location.hash, search: location.search, held: window.FyndGarmentFragment || null }));
      assert.deepStrictEqual(at, { hash: '', search: '?keep=1', held: null });
      await page.waitForSelector('#ffr-incoming .ffr-incoming-use');
      const offer = await page.textContent('#ffr-incoming');
      assert.match(offer, /From the Fynd extension: Owned Brand hoodie · Size M/);
      assert.match(offer, /Measured: /);
      assert.match(offer, /not checked by Fynd/);
      /* nothing kept or chosen until the shopper says so */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.choice(), sessionStorage.getItem('fynd:find-fit:reference')]), [null, null]);
      await page.click('#ffr-incoming .ffr-incoming-use');
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      assert.strictEqual(await page.$('#ffr-incoming'), null, 'the offer is gone once used');
      const chosen = await page.evaluate(() => [window.FindFitReference.choice(), window.FindFitReference.usable(), JSON.parse(sessionStorage.getItem('fynd:find-fit:reference'))]);
      assert.strictEqual(chosen[0].source, 'visit');
      assert.deepStrictEqual(['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength'].map((d) => chosen[0].garment.anchor.measurements[d]), [58, 68, 50, 62]);
      assert.deepStrictEqual(chosen[1], { ok: true, how: 'measured' });
      assert.strictEqual(chosen[2].garment.anchor.measurements.chestWidth, 58, 'kept for this visit, in this tab');
      assert.strictEqual(chosen[2].garment.favorite, undefined, 'no favourite answer: step 1 never sets one');
      assert.match(await page.textContent('.ff-ref--visit'), /Your garment: Owned Brand hoodie/);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a garment Find Fit couldn’t use, or a link the extension didn’t make: said, nothing kept — and each transfer is taken once, also as a later hashchange', async () => {
      const page = await openPage(null, `index.html#fynd-garment=${extGarment({ unit: 'cm', chestWidth: 58, bodyLength: 68 })}`, null, { step: 1 });
      await page.waitForSelector('#ffr-incoming');
      assert.match(await page.textContent('#ffr-incoming'), /needs the garment’s chest and at least two more of its measurements/);
      assert.strictEqual(await page.$('#ffr-incoming .ffr-incoming-use'), null, 'nothing to use');
      await page.click('#ffr-incoming .ffr-incoming-dismiss');
      assert.strictEqual(await page.$('#ffr-incoming'), null);
      /* not the extension's: unreadable */
      await page.evaluate(() => { location.hash = '#fynd-garment=not-a-garment'; });
      await page.waitForSelector('#ffr-incoming');
      assert.match(await page.textContent('#ffr-incoming'), /couldn’t read the garment sent from the Fynd extension/);
      await page.click('#ffr-incoming .ffr-incoming-dismiss');
      /* a measured one, sent while the page is open: offered — and the same transfer again is let go */
      const once = extGarment(MEASURED, 'ZyXwVuTsRqPoNmLkJiHgFe');
      await page.evaluate((t) => { location.hash = `#fynd-garment=${t}`; }, once);
      await page.waitForSelector('#ffr-incoming .ffr-incoming-use');
      assert.strictEqual(await page.evaluate(() => location.hash), '');
      await page.click('#ffr-incoming .ffr-incoming-dismiss');
      await page.evaluate((t) => { location.hash = `#fynd-garment=${t}`; }, once);
      await page.waitForFunction(() => location.hash === '');
      await page.waitForTimeout(200);
      assert.strictEqual(await page.$('#ffr-incoming'), null, 'taken once');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.choice(), sessionStorage.getItem('fynd:find-fit:reference')]), [null, null]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('signed in with a garment saved on the fit profile: the extension’s garment is said, never used in its place', async () => {
      const page = await openPage(null, 'index.html', null, { step: 1 });
      await page.evaluate(async (m) => {
        const password = 'synthetic-shopper-passphrase-1';
        const up = await window.Account.signup({ name: 'Synthetic Shopper', email: `synthetic.garment.${Date.now()}@example.com`, password, confirmPassword: password });
        if (!up.ok) throw new Error(`signup: ${JSON.stringify(up.data || up)}`);
        const profile = window.FitProfileSchema.empty();
        profile.garments.sweatshirts = Object.assign(window.FitProfileSchema.emptyGarment('sweatshirts'), { favorite: 'perfect', line: 'men', anchor: { brand: 'Saved Brand', size: 'L', measurements: m } });
        const saved = await window.Account.fitProfile.save(profile);
        if (!saved.ok) throw new Error(`save: ${JSON.stringify(saved.data || saved)}`);
        await window.FindFitReference.refresh();
      }, MEASURED);
      await page.waitForSelector('#ff-reference[data-state="saved"]');
      await page.evaluate((t) => { location.hash = `#fynd-garment=${t}`; }, extGarment(MEASURED));
      await page.waitForSelector('#ffr-incoming');
      assert.match(await page.textContent('#ffr-incoming'), /Find Fit is comparing with the garments saved on your fit profile, so this one isn’t used here/);
      assert.strictEqual(await page.$('#ffr-incoming .ffr-incoming-use'), null);
      assert.strictEqual(await page.evaluate(() => window.FindFitReference.choice().source), 'saved');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('on arrival the fit profile’s own validator decides: a well-formed garment with only its brand and size, a value it refuses, or no unit, is never offered to use — nothing kept', async () => {
      const page = await openPage(null, 'index.html', null, { step: 1 });
      const cases = [
        [Payload.encodeGarment('hoodies', { anchor: { brand: 'Owned Brand', size: 'M' } }, 'IdentityOnlyTransfer01'), /needs the garment’s chest and at least two more of its measurements/],
        [extGarment(Object.assign({}, MEASURED, { chestWidth: 5 }), 'OutOfRangeTransfer0001'), /couldn’t read the garment sent from the Fynd extension/],
        [extGarment({ chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 }, 'NoUnitTransfer00000001'), /couldn’t read the garment sent from the Fynd extension/]
      ];
      for (const [t, words] of cases) {
        /* each passes the fragment's own shape check: only the validator on arrival can refuse it */
        assert.ok(!Payload.decodeGarment(t).error);
        await page.evaluate((x) => { location.hash = `#fynd-garment=${x}`; }, t);
        await page.waitForSelector('#ffr-incoming');
        assert.match(await page.textContent('#ffr-incoming'), words);
        assert.strictEqual(await page.$('#ffr-incoming .ffr-incoming-use'), null, 'nothing to use');
        await page.click('#ffr-incoming .ffr-incoming-dismiss');
        await page.waitForFunction(() => !document.getElementById('ffr-incoming'));
      }
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.choice(), window.FindFitReference.usable().ok, sessionStorage.getItem('fynd:find-fit:reference')]), [null, false, null]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 1 and step 2 stay apart — a garment is never the item, a chart never the garment — and the server compares the transferred garment as the shopper’s own: its methods, its other way of measuring, no favourite answer', async () => {
      const withSleeve = Payload.encodeGarment('hoodies', { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'M', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: null }, alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }] } }, 'SeparateAndCompare0001');
      const page = await openPage(null, `index.html#fynd-garment=${withSleeve}`, null, { step: 1 });
      await page.waitForSelector('#ffr-incoming .ffr-incoming-use');
      /* a garment fragment never reaches the item step */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.source(), window.FindFitItem.product(), Boolean(document.getElementById('ffi-import-error'))]), ['none', null, null, false]);
      await page.click('#ffr-incoming .ffr-incoming-use');
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      await toItem(page);
      /* a chart from the extension: the item, and never an offer in step 1 */
      const chart = extFragment(extRaw({ tables: [{ rows: [['Size', 'Chest width (flat)', 'Length (from high point of shoulder)', 'Sleeve length (from centre back)'], ['S', '55', '66', '82'], ['M', '58', '68', '84'], ['L', '61', '70', '86']], caption: 'Garment measurements (cm)', before: '', visible: true }] }));
      const posted = [];
      page.on('request', (r) => { if (/size-recommendation\?compare=1/.test(r.url())) posted.push(r.postDataJSON()); });
      await page.evaluate((x) => { location.hash = `#fynd-chart=${x}`; }, chart);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.strictEqual(await page.$('#ffr-incoming'), null, 'a chart is never offered as the garment');
      assert.strictEqual(await page.evaluate(() => window.FindFitReference.choice().garment.anchor.brand), 'Owned Brand', 'the garment is still the one chosen');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.check('#ffi-confirm');
      const got = await (await answer).json();
      assert.strictEqual(posted.length, 1);
      /* the garment as sent with the comparison: as the validator kept it */
      const ref = posted[0].reference;
      assert.strictEqual(ref.type, 'hoodies');
      assert.strictEqual(ref.garment.favorite, undefined, 'no favourite answer');
      const a = ref.garment.anchor;
      assert.deepStrictEqual([a.measurements.unit, a.measurements.chestWidth, a.measurements.bodyLength, a.measurements.shoulderWidth, a.measurements.sleeveLength], ['cm', 58, 68, 50, null]);
      assert.deepStrictEqual(a.alternates, [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }]);
      assert.deepStrictEqual(a.methods, { registry: a.methods.registry, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam' });
      /* the server compared them by those methods: chest, length and the centre-back sleeve, a size given */
      assert.strictEqual(got.decision.outcome, 'OK', JSON.stringify(got.decision.reasons || []));
      assert.strictEqual(got.decision.size, 'M');
      const compared = got.decision.dimensions.filter((d) => d.status === 'compatible').map((d) => d.dim).sort();
      assert.deepStrictEqual(compared, ['bodyLength', 'chestWidth', 'sleeveLength']);
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)), 'never called verified');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('nothing is compared until the shopper ticks; then the existing comparison, as their own numbers, never verified — and nothing of it is stored, nor survives a reload', async () => {
      const page = await openPage(null, `index.html#fynd-chart=${extFragment()}`, spyStores);
      const posted = [];
      page.on('request', (r) => { if (/size-recommendation\?compare=1/.test(r.url())) posted.push(r.postDataJSON()); });
      /* the shopper's own garment, measured the same ways: kept in step 1 (openPage) */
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
      /* the product and its chart kept only for this visit, in this tab (find-fit-item.js remember: sessionStorage
         fynd:find-fit:item) — never on the device (localStorage), never in IndexedDB, never the fragment itself */
      const writes = await page.evaluate(() => window.storeWrites);
      assert.ok(writes.every(([where]) => where !== 'indexedDB'), JSON.stringify(writes));
      assert.ok(!writes.some(([where, k, v]) => /Harbour|IB-HFH|harbour-fleece|fynd-chart|Illustrative Brand/i.test(`${k} ${v}`) && !(where === 'session' && k === 'fynd:find-fit:item')), JSON.stringify(writes));
      assert.ok(!writes.some(([, , v]) => /fynd-chart=/.test(v)), 'never the fragment');
      /* a reload (Back to Find Fit from the fit profile, say) finds the item as it was: never imported or looked up again */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.FindFitItem && window.FindFitItem.state() === 'assisted');
      assert.strictEqual(await page.evaluate(() => location.hash), '', 'no fragment to take again');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a product from the extension with no chart, as the page opens: the address scrubbed, the product as its page named it — labelled read from the page, never Fynd’s list — its link looked up once, the honest no-chart card, nothing compared, nothing stored', async () => {
      const bare = Payload.build(extRaw(), null);
      bare.id = 'LoadTimeTransfer_0001';
      const page = await openPage(null, `index.html?keep=1#fynd-chart=${Payload.encode(bare)}`, spyStores);
      assert.deepStrictEqual(await page.evaluate(() => [location.hash, location.search, typeof window.FyndChartFragment]), ['', '?keep=1', 'undefined']);
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card', { state: 'attached' });
      assert.strictEqual(await page.textContent('#ffi-head .ffi-name'), bare.product.name);
      assert.strictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'Read from the product page in your browser — not verified by Fynd');
      assert.strictEqual(await page.textContent('#ffi-card-title'), 'No size chart came with this product');
      assert.strictEqual(hits.filter((h) => h === `/api/size-recommendation?chart=${encodeURIComponent(bare.page.url)}`).length, 1, 'its link looked up once');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      /* only the item kept for this visit, in this tab (find-fit-item.js remember), and nothing else */
      assert.deepStrictEqual(await page.evaluate(() => window.storeWrites.filter((w) => !/^fynd:test:|^fynd:find-fit:(reference|item|step)$/.test(w[1]))), [], 'nothing of it stored but the visit’s own item');
      /* the same transfer again, after load: let go */
      await page.evaluate((t) => { location.hash = `#fynd-chart=${t}`; }, Payload.encode(bare));
      await page.waitForFunction(() => location.hash === '');
      await page.waitForTimeout(300);
      assert.strictEqual(hits.filter((h) => h === `/api/size-recommendation?chart=${encodeURIComponent(bare.page.url)}`).length, 1, 'taken once');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a product from the extension with no chart says why none came (its chartAbsent, else the general words) and shows the colour its page names; a chart pasted for it keeps its photo, shop and colour — the chart still the shopper’s own, never the page’s', async () => {
      const raw = extRaw({ tables: [], guideButtons: ['Size guide'], product: Object.assign({}, extRaw().product, { color: 'Navy', category: 'Hoodies' }) });
      const bare = Payload.build(raw, null);
      assert.strictEqual(bare.chartAbsent, 'guide-not-open');
      let page = await openPage(null, `index.html#fynd-chart=${Payload.encode(bare)}`);
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card', { state: 'attached' });
      assert.strictEqual(await page.textContent('#ffi-card-title'), 'No size chart came with this product');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'The Fynd extension read this product from its page in your browser. The page has a size guide that wasn’t open when it was read: open the size guide on the product page, then press the Fynd icon again.');
      assert.match(await page.textContent('#ffi-head .ffi-meta'), /^at Illustrative Shop · .*Navy$/);
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-media img', 'src'), EXT_IMG);
      /* a chart pasted for it: the shopper's own numbers, under the product as its page named it */
      await page.click('#ffi-found .ffi-paste-chart');
      await page.waitForSelector('#ffi-chart-text', { state: 'visible' });
      await page.fill('#ffi-chart-text', 'Garment measurements (laid flat, inches)\nSize\tChest width\tBody length (from centre back)\tSleeve length (from centre back)\nS\t22.25\t25.5\t33.75\nM\t23.5\t26.75\t34.75\nL\t25\t28\t35.75');
      await page.click('#ffi-chart-go');
      await page.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
      assert.strictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'Shopper-imported chart — pasted by you, not verified by Fynd');
      assert.strictEqual(await page.textContent('#ffi-head .ffi-name'), 'Harbour Fleece Hoodie');
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-media img', 'src'), EXT_IMG, 'its photo kept');
      assert.match(await page.textContent('#ffi-head .ffi-meta'), /^at Illustrative Shop · .*Navy$/, 'its shop and colour kept');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.basis()), 'paste', 'the chart is the shopper’s paste');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* each reason in its own words; a payload that doesn't say (an older extension) keeps the general words */
      const cases = [
        [Payload.build(extRaw({ tables: [] }), null), 'The Fynd extension read this product from its page in your browser and found no size table on it. If the page has a size guide, open it and press the Fynd icon again.'],
        [Payload.build(extRaw(), null), 'The Fynd extension found a size table on this product’s page, but not one Find Fit can compare with your garment: it measures the body, or doesn’t itself say that it measures the garment, or in which unit.'],
        [Object.assign(Payload.build(extRaw(), null), { chartAbsent: undefined }), 'The Fynd extension read this product from its page in your browser, but found no size chart Find Fit can use. If the page has a size guide, open it and press the Fynd icon again.']
      ];
      for (const [p, said] of cases) {
        page = await openPage(null, `index.html#fynd-chart=${Payload.encode(p)}`);
        await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card', { state: 'attached' });
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), said, p.chartAbsent || 'unsaid');
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('a product from the extension whose page Fynd holds an unreviewed record of: the handoff reaches the record lookup, the record stays held — never verified, nothing compared, no size — and its stored measurements are refused as a chart', async () => {
      const zara = require('../api/_sizing/records').byId('zara-00761810-basic-heavyweight-hoodie-us');
      assert.deepStrictEqual([zara.verification.status, require('../api/_sizing/schema').isVerified(zara)], ['unverified', false], 'the record as it stands: not approved');
      /* what the extension sends from that product's page, with no chart: FyndPayload.build(raw, null) */
      const bare = Payload.build(extRaw({ url: zara.product.url, canonical: zara.product.url, title: `${zara.product.name} | Zara`, retailer: 'Zara',
        product: { name: zara.product.name, brand: 'Zara', code: null, sizes: ['S', 'M', 'L'] }, tables: [] }), null);
      bare.id = 'UnreviewedRecordHandoff01';
      assert.deepStrictEqual([bare.chart, Payload.productOnly(bare).error || null], [null, null], 'a product-only transfer');
      const page = await openPage(null, `index.html?keep=1#fynd-chart=${Payload.encode(bare)}`);
      const posted = [];
      page.on('request', (q) => { if (/compare=1|candidate=1|decision/.test(q.url())) posted.push(q.url()); });
      /* the handoff went through Find Fit's own link lookup, once */
      await page.waitForSelector('#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]', { state: 'attached' });
      assert.strictEqual(hits.filter((h) => h === `/api/size-recommendation?chart=${encodeURIComponent(zara.product.url)}`).length, 1, 'the record lookup, once');
      /* held: never ready, nothing to compare, nothing called verified or checked */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.ready(), window.FindFitItem.source() == null]), ['incomplete', false, true]);
      assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to confirm');
      /* the item itself — its header, its card and the result — never says it is verified or checked */
      const item = (await page.$$eval('#ffi-head, #ffi-found, #fit-compare', (ns) => ns.map((n) => n.textContent))).join(' ');
      { const m = /\bVerified\b/.exec(item); assert.ok(!m, m && item.slice(Math.max(0, m.index - 160), m.index + 80)); }
      assert.ok(/Not yet checked by Fynd/.test(item), 'said to be not yet checked');
      assert.deepStrictEqual(await matched(page, '#fit-compare .fit-compare-recommended, #fit-compare .fit-compare-closest, #ffi-found .ff-diff'), [], 'no size, no closest size, no difference');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, [], 'nothing compared');
      /* its stored measurements, sent back as a chart to compare: refused by the server */
      const g = zara.charts.garment;
      const sizes = zara.sizes.filter((x) => g.sizes[x]).map((x) => ({ size: x,
        measurements: Object.fromEntries(Object.keys(g.dimensions).filter((d) => g.sizes[x][d]).map((d) => [d, g.sizes[x][d].value])),
        provenance: Object.fromEntries(Object.keys(g.dimensions).filter((d) => g.sizes[x][d]).map((d) => [d, { source: 'fynd-record', header: d }])) }));
      const copy = { measures: 'finished-garment', type: 'hoodies', brand: zara.brand, name: zara.product.name, url: zara.product.url, unit: zara.units,
        methods: Object.assign({ registry: 1 }, Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method]))), sizes };
      const reference = { type: 'hoodies', garment: { favorite: 'perfect', anchor: { brand: null, size: null, measurements: { unit: zara.units, chestWidth: String(g.sizes.M.chestWidth.value) } } } };
      const refused = await page.evaluate(({ chart: c, reference: r }) => window.Account.sizing.compareChart(c, { reference: r }), { chart: copy, reference });
      assert.deepStrictEqual([refused.ok, refused.data.reason], [false, 'record-not-reviewed'], JSON.stringify(refused.data));
      assert.ok(!refused.data.decision && !refused.data.sizes, 'no comparison, no decision');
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
        /* no chart, and no name the page gave it: no product to take either */
        [`#fynd-chart=${tampered((p) => { p.chart = null; p.product.name = null; p.page.title = null; })}`, /^The product from the Fynd extension couldn’t be read: it was incomplete, or not in the form Find Fit expects\. Nothing was imported/],
        [`#fynd-chart=${tampered((p) => { p.chart = null; p.page.url = 'http://shop.example.test/products/harbour-fleece-hoodie'; })}`, /^The product from the Fynd extension wasn’t used: its product link isn’t a product page on a secure \(https\) address\. Nothing was imported/],
        [`#fynd-chart=${tampered((p) => { p.id = 'not an id'; })}`, COULD_NOT]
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
        [tampered((p) => { p.chart = body; }), 'body-only', BODY_SAID],
        [tampered((p) => { p.chart = unsaid; }), 'incomplete', 'Size chart found, but it can’t be read reliably'],
        /* a garment chart missing a method: how it is measured is the shopper's to say (methodRows), never compared before */
        [tampered((p) => { p.chart.columns[2] = 'Sleeve length'; p.chart.methods[2] = null; }), 'incomplete', 'How is this chart measured?'],
        /* "garment" and its unit said only by text near the table (no caption of its own): never confirmed as found */
        [tampered((p) => { delete p.chart.caption; }), 'incomplete', 'Size chart found, but it can’t be read reliably', [
          'The chart’s own caption and headings don’t say these are the garment’s measurements; only text near it does.',
          'The chart itself doesn’t give its unit; only text near it does.']]
      ];
      for (const [fragment, state, title, why] of cases) {
        page = await openPage(null, `index.html#fynd-chart=${fragment}`);
        hits.length = 0;
        await page.waitForSelector(`#ffi-found[data-state="${state}"]`);
        assert.strictEqual(await cardLabel(page), title);
        if (state === 'body-only') assert.match(await guideTitle(page), /Size Guide · Body measurements$/, 'an untitled chart still says what it measures');
        if (why) assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)), why);
        assert.strictEqual(await page.textContent('#ffi-head .ffi-provenance'), 'Shopper-imported chart — not verified by Fynd');
        assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to confirm');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.source() == null), true);
        /* a body chart from the extension, headed only "Chest" and "Waist", in cm: its own table, as published —
           never a pit-to-pit, flat or around-the-chest method; inches only as a conversion, said to be one */
        if (state === 'body-only') {
          const t = await sizeChart(page);
          assert.deepStrictEqual([t.units.map((u) => [u[2], u[3]]), t.families.length, t.families[0].name, t.families[0].head, t.families[0].rows, t.families[0].notes, t.caption],
            [[['in', 'false'], ['cm', 'true']], 1, null, ['Size', 'S', 'M'], [['Chest', '88-92', '96-100'], ['Waist', '72-76', '80-84']], ['cm · as published'], BODY_CAPTION]);
          await page.click('#ffi-found .ffi-sct-unit[data-unit="in"]');
          const inches = await sizeChart(page);
          assert.deepStrictEqual(inches.families[0].rows, [['Chest', '34.6–36.2', '37.8–39.4'], ['Waist', '28.3–29.9', '31.5–33.1']]);
          assert.deepStrictEqual(inches.families[0].rows.map((r) => r.slice(1)), body.columns.map((c, i) => body.rows.map((r) => toUnit(r.values[i], 'in'))), 'worked out on its own');
          assert.deepStrictEqual(inches.families[0].notes, [CONVERTED('in')]);
          assert.ok(!/armpit|pit to pit|flat|all the way around|circumference/i.test(await page.textContent('#ffi-sct')), 'no method said for a bare "Chest"');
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
      assert.deepStrictEqual([await cardLabel(page), await guideTitle(page)], [BODY_SAID, 'Size Guide · Body measurements']);
      assert.deepStrictEqual((await sizeChart(page)).families[0].rows, [['Chest', '88-92', '96-100'], ['Waist', '72-76', '80-84']]);
      assert.ok(!/Illustrative Shop/.test(await page.textContent('#ffi-found .ffi-card')), 'the retailer is not named as the brand');
      await page.context().close();
      /* the suite wrote no sizing record and no approval */
      assert.strictEqual(JSON.stringify(sizingFiles()), sizingBefore);
    });

    /* ---------- audit: what a pick carries, and what the server lists ---------- */
    const RECORDS = require('../api/_sizing/records');
    /* Nike's photos, by product code (api/_sizing/brands/nike-photos.json) */
    const NIKE_PHOTOS = require('../api/_sizing/brands/nike-photos.json').photos;
    /* every brand's photo file, and the one image host each may name (api/_sizing/brands/record-photos.js) */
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

    await test('GET ?records=1 lists only what the search needs: no evidence, sources, approvals or garment chart values — only each product’s own sizes and its validated body-size guide, for display', async () => {
      const { records } = await getJson('/api/size-recommendation?records=1');
      assert.strictEqual(records.length, RECORDS.all().length);
      records.forEach((r) => {
        assert.deepStrictEqual(Object.keys(r).sort(), ['bodyGuide', 'brand', 'browse', 'category', 'code', 'comparable', 'garment', 'guide', 'id', 'imageUrl', 'line', 'name', 'region', 'sizes', 'title', 'url'], r.id);
        /* its market, so a suggestion is matched to its catalogue listing by brand, market and link */
        assert.strictEqual(r.region, RECORDS.byId(r.id).region, r.id);
        /* the product's own sizes, and its body-size guide only as body-guide.js validates and shapes it */
        assert.deepStrictEqual(r.sizes, RECORDS.byId(r.id).sizes, r.id);
        assert.deepStrictEqual(r.guide, require('../api/_sizing/body-guide').toChart(RECORDS.byId(r.id)), r.id);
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
        await page.waitForFunction(() => { const img = document.querySelector('#ffi-head .ffi-media img'); return !img || img.complete; });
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
      /* its body-size guide in view at once beside the photo, under its own title and no badge, every size across */
      assert.deepStrictEqual([await page.textContent('#ffi-sct-title'), await page.$('#ffi-sct .size-chart-pending')], [`Nike Size Guide · ${RECORDS.byId(IH1121).bodyGuide.title.replace(/ Size Chart$/, '')}`, null]);
      assert.deepStrictEqual(await page.$$eval('#ffi-sct thead th', (ns) => ns.slice(1).map((n) => n.textContent)), RECORDS.byId(IH1121).bodyGuide.sizes.filter((s) => !/ Tall$/.test(s)));
      assert.strictEqual(await page.$('#ffi-body-chart-toggle'), null);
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
      await offline.waitForSelector('#ffi-head .ffi-media.is-empty svg.ffi-silhouette');
      assert.strictEqual((await idOf(offline)).img, null, 'the failed photo is replaced by the outline');
      /* Carhartt K121's photo, its host unreachable here too: the outline */
      await typeQuery(offline, 'carhartt marquette');
      const k = (await options(offline)).findIndex((o) => o.name === RECORDS.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.name);
      assert.ok(k >= 0);
      await offline.click(`#ffq-list .ff-suggest-option >> nth=${k}`);
      await offline.waitForSelector('#ffi-head:not([data-state="loading"])[data-state] .ffi-media.is-empty svg.ffi-silhouette');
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
      const img = await page.waitForSelector('#ffi-head .ffi-media img', { state: 'attached' });
      const media = await img.evaluateHandle((n) => n.parentElement);
      await img.evaluate((n) => { n.addEventListener('error', () => { window.photoFailed = true; }); });
      await reopenSearch(page);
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
        await page.waitForFunction(() => { const img = document.querySelector('#ffi-head .ffi-media img'); return !img || img.complete; });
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
      /* the body-size guide, in view beside the photo */
      assert.strictEqual(await page.isVisible('#ffi-sct'), true);
      assert.strictEqual(await page.$('#ffi-sct .size-chart-pending'), null, 'no badge');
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
      assert.deepStrictEqual([own.img, own.loaded, own.fallback, own.provenance], [NIKE_PHOTOS.FN3859, true, null, ['link', 'From external link · Not verified']]);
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
      await odd.waitForSelector('#ffi-head .ffi-media.is-empty svg.ffi-silhouette');
      assert.strictEqual((await idOf(odd)).img, null, 'not https: not shown');
      await odd.unroute('**/api/size-recommendation?chart=*');
      /* the real answer, its photo host unreachable (openPage refuses every outside request) */
      await odd.click('#ffi-edit');
      await pasteLink(odd, FN_COLOUR);
      await odd.waitForSelector('#ffi-head .ffi-media.is-empty svg.ffi-silhouette');
      assert.strictEqual((await idOf(odd)).img, null, 'a failed photo is replaced by the outline');
      assert.deepStrictEqual(odd.errors, []);
      await odd.context().close();
    });

    await test('an approved record (in memory, approvals.json untouched) is read as verified, its row no different from the rest, and picked onto the record path: its own measurements, compared server-side', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const page = await openPage();
      hits.length = 0;
      await typeQuery(page, 'uniqlo hoodie');
      const got = await options(page);
      const i = got.findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      assert.strictEqual(got[i].readiness, 'verified');
      got.forEach(cleanRow);
      /* the record not approved stays unverified beside it */
      assert.strictEqual(got.find((o) => o.name === 'Sweat Oversized Pullover Hoodie').readiness, 'unverified');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#ffi-found[data-state="automatic"]');
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitItem.source()), { mode: 'record', productId: 'uniqlo-e475378-sweat-pullover-hoodie-us' });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));
    assert.strictEqual(require('../api/_sizing/approvals.json').approvals.length, approvals.length, 'approvals.json is never written');

    await test('a pick with published, unapproved measurements is held: its published chart open at once, exactly as published and said to be not yet checked by Fynd — never a re-read of the page, never offered to confirm, compared, differenced or given a size; why no size said once, in the result — and the server refuses it as a chart to compare', async () => {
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
      /* the card: named for what it is, in the shopper's words — the why left to the result, said once */
      assert.deepStrictEqual([held.title, held.said, held.why], ['UNIQLO’s published size chart', null, []]);
      assert.deepStrictEqual([held.openSays, held.hint], [null, null], 'no call to go and read a chart Fynd already holds, and no repeat of the ways on under the search');
      assert.strictEqual(held.byHand, BY_HAND);
      assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to tick: never offered for the shopper to confirm');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
      assert.strictEqual(await page.isHidden('#ffp'), true);
      /* the record's own chart, open from the start (no size can come from it), as the lookup gave it */
      assert.deepStrictEqual([await page.textContent('#ffi-stored-chart-toggle'), await page.getAttribute('#ffi-stored-chart-toggle', 'aria-expanded'), await page.isHidden('#ffi-stored-chart')], ['Hide the published measurements', 'true', false]);
      /* each table exactly as published: its sizes, column labels and every value, in its own unit — a
         finished-garment table and a body-size table each named for what it measures */
      const tables = await page.$$eval('#ffi-stored-chart .size-chart-table', (ss) => ss.map((sec) => ({
        name: sec.querySelector('.size-chart-name').textContent,
        measures: sec.dataset.measures,
        mark: sec.querySelector('.size-chart-pending') ? sec.querySelector('.size-chart-pending').textContent : null,
        meta: sec.querySelector('.size-chart-meta').textContent,
        kind: sec.querySelector('.size-chart-kind') ? sec.querySelector('.size-chart-kind').textContent : null,
        caption: sec.querySelector('caption').textContent,
        folded: Boolean(sec.closest('details.size-chart-body-more:not([open])')),
        columns: [...sec.querySelectorAll('thead th')].slice(1).map((th) => th.textContent),
        rows: [...sec.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent))
      })));
      const UNITS = { in: 'Inches', cm: 'Centimetres' };
      assert.strictEqual(tables.length, c.charts.length, 'one table for each chart the record publishes');
      c.charts.forEach((ch) => {
        const t = tables.find((x) => x.measures === ch.measures && JSON.stringify(x.columns) === JSON.stringify(ch.columns));
        assert.ok(t, `its own table: ${ch.measures}`);
        assert.deepStrictEqual(t.rows, ch.rows.map((r) => [r.size, ...r.values.map((v) => v || '—')]), 'its sizes and values, as published');
        /* one compact line beside its heading: who published it, that Fynd hasn't checked it, its own unit */
        assert.strictEqual(t.meta, `Published by UNIQLO · Not yet checked by Fynd · ${UNITS[ch.unit]}`, 'its own unit');
      });
      const garmentTable = tables.find((t) => t.measures === 'finished-garment');
      /* one heading, not repeated under itself; what it measures kept for assistive technology */
      assert.deepStrictEqual([garmentTable.name, garmentTable.mark, garmentTable.kind, garmentTable.folded], ['Finished-garment measurements', 'Not yet checked by Fynd', null, false]);
      assert.match(garmentTable.caption, /^Finished-garment measurements — the clothing itself/);
      c.charts.filter((ch) => ch.measures === 'body').forEach(() => {
        const t = tables.find((x) => x.measures === 'body');
        /* a body chart stays a body chart, behind its own disclosure — never in the garment's table */
        assert.deepStrictEqual([t.name, t.folded], ['Body-size chart', true], `a body chart stays a body chart: ${t.name}`);
        assert.match(t.caption, /^Body measurements/);
      });
      if (c.charts.some((ch) => ch.measures === 'body')) {
        assert.strictEqual(await page.textContent('#ffi-stored-chart .size-chart-body-more > summary'), 'Show body-size chart');
      }
      /* the stated measuring methods, kept word for word, behind their own disclosure */
      assert.strictEqual(await page.textContent('#ffi-stored-chart .size-chart-how > summary'), 'How these measurements are taken');
      assert.strictEqual(await page.$eval('#ffi-stored-chart .size-chart-how', (d) => d.open), false);
      assert.match(await page.textContent('#ffi-stored-chart .size-chart-method'), /^How it’s measured — /);
      /* the shopper's words only: none of the catalogue's own states, anywhere in step 2 or the result */
      const said = await page.textContent('#ff-step-target');
      assert.ok(!/Pending review|Stored measurements|not yet reviewed|saved measurements|Unverified|approvalOf|contentHash|manifest|not-reviewed/.test(said), said.slice(0, 300));
      /* nothing worked out from unchecked values: no size, difference or verdict on the card or in the result */
      assert.deepStrictEqual(await matched(page, '#ffi-found .ff-diff, #ffi-found .ff-scale, #fit-compare .fit-compare-recommended, #fit-compare .ff-estimate-title, #fit-compare .fit-compare-closest, #fit-compare .ff-scale, #fit-compare .ff-diff, #fit-compare .ff-diffs, #fit-compare .ff-breakdown'), []);
      /* the result: the neutral line, and why — said once on the page */
      await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])');
      const why = await page.textContent('#fit-compare .ff-unavailable-why');
      assert.strictEqual(why, 'We haven’t checked UNIQLO’s published size chart for this item yet, so we won’t guess your size. You can inspect the published measurements below.');
      /* the result now sits inside step 2, between the item's header and its chart */
      const whole = await page.textContent('#ff-step-target');
      assert.strictEqual(whole.split('haven’t checked').length - 1, 1, 'said once');
      assert.strictEqual(await page.$$eval('#ff-step-target .size-chart-meta .size-chart-pending', (ns) => ns.length), c.charts.length, 'the status once per table, beside its heading');
      /* in reading order: the item's header, then the result, then its published chart */
      assert.deepStrictEqual(await page.$$eval('#ffi-head, #fit-result, #ffi-found', (ns) => ns.map((n) => n.id)), ['ffi-head', 'fit-result', 'ffi-found']);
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
      assert.deepStrictEqual(held.primary, [], 'no chart to paste and nothing to type: search and pick only');
      /* the stored chart stays, to read: the one action in its row */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-stored-actions > .btn', (bs) => bs.map((b) => [b.className, b.textContent])), [
        ['btn btn-secondary ffi-stored-chart-toggle', 'Hide the published measurements']]);
      assert.strictEqual(held.open, false, 'no primary button to go and read the page');
      assert.ok(!/tap the Fynd icon/.test(held.text), 'never told to read, with the extension, a chart Fynd already stores');
      assert.notStrictEqual(held.said, EXT_SAID);
      /* one way on: the retailer's chart, pasted — no repeat of the extension or the product page (the line under the
         search and the identity's "View on store" carry them), no extra note */
      assert.deepStrictEqual([held.hints, held.live], [[], null]);
      assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-card .ffi-paste-chart, #ffi-found .ffi-card .ffi-by-hand'), []);
      assert.ok(!/Chrome extension|use Fynd|tap the Fynd icon/i.test(await page.textContent('#ffi-found .ffi-card')));
      assert.strictEqual(held.byHand, BY_HAND, 'no hand entry');
      assert.strictEqual(await page.getAttribute('#ffi-stored-chart-toggle', 'aria-controls'), 'ffi-stored-chart');
      assert.strictEqual(await page.getAttribute('#ffi-stored-chart', 'aria-label'), 'Published measurements, not yet checked by Fynd');
      /* open from the start; folded and opened again by its own button */
      await page.click('#ffi-stored-chart-toggle');
      assert.deepStrictEqual([await page.isHidden('#ffi-stored-chart'), await page.textContent('#ffi-stored-chart-toggle')], [true, 'Show the published measurements']);
      await page.click('#ffi-stored-chart-toggle');
      assert.ok((await page.$$eval('#ffi-stored-chart .size-chart-pending', (ns) => ns.map((n) => n.textContent))).includes('Not yet checked by Fynd'), 'labelled not yet checked');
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
      await reopenSearch(page);
      await page.click('#ffi-paste-toggle');
      await typeQuery(page, 'uniqlo merino crew');
      const none = (await options(page)).findIndex((o) => o.readiness === 'none');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${none}`);
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state] .ffi-card');
      const missing = await actions(page);
      assert.deepStrictEqual([missing.said, missing.open, missing.byHand, missing.live], [EXT_SAID, true, BY_HAND_OR, null]);
      assert.deepStrictEqual(missing.primary.map((x) => x[0]), ['BUTTON'], 'pasting its chart is its one primary action (the product page beside it)');
      assert.strictEqual(await page.$('#ffi-stored-chart-toggle'), null);
      /* D. a body-size guide only (Nike FN3886): the guide to view, no extension step, never compared */
      await pasteLink(page, RECORDS.byId('nike-fn3886-club-fleece-crew-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      const body = await actions(page);
      /* its one primary action: the product's own store page, with the guide's sizes (no product-page card button, no hint) */
      assert.deepStrictEqual([body.primary, body.open, body.hints, body.live], [[], false, [], null], 'the guide is in view, nothing else asked of the shopper');
      /* its store page, once, in the item's header */
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'href'), RECORDS.byId('nike-fn3886-club-fleece-crew-us').product.url);
      assert.ok(!/tap the Fynd icon/.test(body.text), 'never told to find a guide Fynd already has');
      assert.strictEqual(await page.isVisible('#ffi-sct'), true);
      assert.strictEqual(await page.$('#ffi-body-chart-toggle'), null);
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
        assert.deepStrictEqual(await matched(approved, '#ffi-found .ffi-card, #ffi-stored-chart-toggle, #ffi-found .ffi-live-read'), []);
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
        assert.match(await page.textContent('#ffi-head .ffi-name'), /\S/, r.id);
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

    await test('a record’s label says where its chart came from only as the record establishes it: the product’s own page, the brand’s body-size guide, else who published it (“Published by UNIQLO”) — never from a brand name alone, never changing a status', async () => {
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
      assert.deepStrictEqual(await label(by('uniqlo-e471808-sweat-oversized-pullover-hoodie-us'), 'incomplete'), ['record', 'Published by UNIQLO']);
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
      assert.deepStrictEqual(await matched(page, '#ffg, #ffg-list, #ffg-title, .ffk--info, .ffk-pick'), []);
      assert.ok(!/browse size guides|for reference only|pending review|body-size guide/i.test(await page.$eval('#ff-step-target', (s) => s.innerText)));
      /* the landing screen keeps no paste or extension row */
      assert.deepStrictEqual(await matched(page, '#ffi-tools, #ffi-chart-toggle, #ffi-ext-link'), []);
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

    await test('the ways on, once each: one product-link toggle, no paste or extension link; the Paste Size Chart box shut until asked for, and opened in step 2 when it is', async () => {
      const page = await openPage();
      await shelfRead(page);
      const controls = await page.$$eval('#ff-step-target a, #ff-step-target button', (ns) => ns.filter((n) => n.checkVisibility()).map((n) => n.textContent.trim()));
      assert.deepStrictEqual(controls.filter((t) => /Chrome extension/i.test(t)), []);
      assert.deepStrictEqual(controls.filter((t) => /paste/i.test(t)), ['Or paste a product link']);
      assert.strictEqual(await page.$('#ffk-empty, #ffk-paste, #ffk-extension'), null, 'no empty-state callout');
      /* the one textarea is the paste box's, shut */
      assert.deepStrictEqual(await page.$$eval('textarea', (ts) => ts.map((t) => [t.id, Boolean(t.closest('#ffi-chart-paste')), t.checkVisibility()])), [['ffi-chart-text', true, false]]);
      /* the item module's own entry point opens it, in step 2, with no product named */
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffi-chart-paste').checkVisibility(), Boolean(document.getElementById('ffi-chart-paste').closest('#ff-step-target')), document.getElementById('ffi-chart-for').hidden]), [true, true, true]);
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

    await test('the records list unreadable: the verified shelf stays hidden — no empty heading — and the search still stands', async () => {
      const page = await openPage(null, null, (context) => context.route((u) => /size-recommendation\?records=1$/.test(String(u)), (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })));
      await page.waitForTimeout(300);
      assert.deepStrictEqual([await page.isHidden('#ffk'), await page.$('#ffg')], [true, null]);
      assert.strictEqual(await page.isVisible('#ffq-input'), true);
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

    await test('a stored chart, opened by its link (no homepage card): held — its honest status and provenance, its saved measurements read-only, no paste box and no hand entry; nothing to tick, never ready, never compared', async () => {
      const Z_ID = 'zara-00761350-basic-relaxed-fit-hoodie-us';
      const z = RECORDS.byId(Z_ID);
      {
        const how = 'link';
        const page = await openPage();
        const posted = [];
        page.on('request', (q) => { if (/compare=1/.test(q.url())) posted.push(q.url()); });
        await pasteLink(page, z.product.url);
        await page.waitForSelector(HELD);
        assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Zara’s published size chart', how);
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null, window.FindFitItem.previewValues()]), [false, true, null]);
        assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to tick: never confirmed as the shopper’s own');
        assert.strictEqual(await page.isHidden('#ffp'), true);
        assert.deepStrictEqual((await idOf(page)).provenance, ['record', 'From Zara’s product page']);
        /* the published measurements: open from the start, read-only, marked not yet checked by Fynd */
        assert.strictEqual(await page.isHidden('#ffi-stored-chart'), false);
        assert.ok((await page.$$eval('#ffi-stored-chart .size-chart-pending', (ns) => ns.map((n) => n.textContent))).includes('Not yet checked by Fynd'));
        assert.strictEqual(await page.$$eval('#ffi-stored-chart input, #ffi-stored-chart textarea, #ffi-stored-chart [contenteditable]', (ns) => ns.length), 0);
        /* the card's one way on is to read what Fynd stores: no paste, no hand entry — nothing that turns the stored numbers into the shopper's */
        const lines = await page.$$eval('#ffi-found .ffi-card > p, #ffi-found .ffi-card-actions', (ns) => ns.filter((n) => !n.hidden).map((n) => n.textContent.trim()));
        assert.deepStrictEqual(lines.slice(-1), ['Hide the published measurements']);
        assert.ok(!/use (these|saved)|confirm|import (these|saved)|Chrome extension/i.test(await page.textContent('#ffi-found .ffi-card')));
        assert.deepStrictEqual(await blanks(page), [], 'no blank pill, tile or line');
        assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-paste-chart'), [], 'no paste way to put Fynd’s stored numbers in');
        assert.strictEqual(await page.isHidden('#ffi-chart-paste'), true, 'and the paste box stays shut');
        await page.waitForSelector(HELD);
        await page.waitForTimeout(200);
        assert.deepStrictEqual(posted, []);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('layout, desktop and 375px: the landing screen with no paste or extension row — the search, then the product-link line; the Paste Size Chart box, opened, fits; no sideways scroll, nothing blank', async () => {
      for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
        const page = await openPage(viewport);
        await shelfRead(page);
        assert.deepStrictEqual(await matched(page, '#ffi-tools, #ffi-chart-toggle, #ffi-ext-link'), []);
        const m = await page.evaluate(() => ({ tip: document.getElementById('ffi-ext-tip').getBoundingClientRect().height, scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        assert.ok(m.tip > 0, JSON.stringify(m));
        assert.ok(m.scroll <= m.client, JSON.stringify(m));
        assert.deepStrictEqual(await blanks(page), [], 'no blank pill, tile or line');
        await page.evaluate(() => window.FindFitItem.openChartPaste(true));
        assert.strictEqual(await page.isVisible('#ffi-chart-text'), true, 'the paste box opens');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'nothing wider than the page');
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

    await test('a verified pick, by keyboard (in-memory fixture, approvals.json untouched): Tab from the search reaches it straight after the product-link toggle, Enter loads that exact record by its id and own link — no link pasted', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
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

    await test('an approved record (in-memory fixture, approvals.json untouched) is “Ready to compare” first; its pick is the record path, compared server-side against the step-1 garment — and no measurement difference preview or measurement box is drawn beside it', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const ID = 'uniqlo-e475378-sweat-pullover-hoodie-us';
      const record = RECORDS.byId(ID);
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
      /* compared on the server, by the record path, once */
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.ok(posted.length === 1 && new RegExp(`[?&]product=${ID}&compare=1$`).test(posted[0]), posted.join(' '));
      /* no preview, no measurement box, no unit choice: nothing for the shopper to type */
      assert.deepStrictEqual(await matched(page, '#ffp, #ffp-chest, #ffp-length, #ffp-unit, #ffp-size, #ff-step-target input[inputmode="decimal"], input[name="ff-unit"]'), []);
      assert.ok(!/Measurement difference preview|Lay a hoodie or sweatshirt you own flat/.test(await page.textContent('#ff-form')));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));
    assert.strictEqual(require('../api/_sizing/approvals.json').approvals.length, approvals.length, 'approvals.json is never written');

    await test('a chart from the extension, ticked, gives no preview either: step 2 holds it until the garment owned is kept, then compares only once ticked — no measurement box at any point', async () => {
      const page = await openPage(null, `index.html#fynd-chart=${extFragment()}`);
      const posted = [];
      page.on('request', (r) => { if (/compare=1/.test(r.url())) posted.push(r.url()); });
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await matched(page, '#ffp, #ff-step-target input[inputmode="decimal"], input[name="ff-unit"]'), [], 'no preview before the tick');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(posted, [], 'nothing compared before the tick');
      await page.check('#ffi-confirm');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.deepStrictEqual(await matched(page, '#ffp, #ff-step-target input[inputmode="decimal"], input[name="ff-unit"]'), [], 'no preview after the tick');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nthe two steps: the garment owned first, then the item — the Compare area only for an item that can be compared');

    /* [Compare area hidden, any of it visible], and the layout flag */
    const builderNow = async (page) => [...await builder(page), await page.getAttribute('#ff-form', 'data-builder')];
    const SHOWN = [false, true, 'shown'];
    const HIDDEN = [true, false, 'hidden'];
    /* step 1's Next: [shown, enabled, what it says] — and whether step 2 is open */
    const nextNow = (page) => page.evaluate(() => {
      const box = document.getElementById('ff-next-step');
      return { next: !box.hidden, enabled: !document.getElementById('ff-next').disabled, says: document.getElementById('ff-next-note').textContent, step2: !document.getElementById('ff-step-target').hidden };
    });
    /* with the Next bar hidden, what a garment kept still needs, said in step 1 itself: its text, or null when hidden */
    const needNow = (page) => page.evaluate(() => { const n = document.getElementById('ff-ref-need'); return n.hidden ? null : n.textContent; });
    const STEP1_NONE = 'Choose a garment you own and the size on its label.';
    const STEP1_READY = 'Your garment can be compared with. Next, choose the item you’re considering.';
    const STEP1_LABEL = 'Search for the exact garment you own, pick the size on its label, then press “Use this garment”.';
    /* a product of Fynd's kept by the size on its label: its own state (labelReference), never usable() */
    const STEP1_LABEL_KEPT = 'Your garment is kept by the size on its label. Next, choose the item you’re considering.';
    /* step 2's line naming the garment it is set against, or null while hidden */
    const againstNow = (page) => page.evaluate(() => { const b = document.getElementById('ff-against'); return b.hidden ? null : document.getElementById('ff-against-text').textContent; });
    const step2Open = (page) => page.waitForFunction(() => !document.getElementById('ff-step-target').hidden);
    const labelNow = (page) => page.evaluate(() => window.FindFitReference.labelReference());
    /* this visit's garment as the page keeps it, with only the measurements given (the fixture of
       ownGarment: Find Fit itself has no field to type them in) */
    const regarment = (page, m) => ownGarment(page, { type: 'hoodies', size: 'M', unit: 'cm', measurements: m });

    await test('on load, at desktop and phone widths, step 1 (the garment owned) is in view and step 2 (the item) and the Compare area are hidden — in the page as served too; Next waits and says what is needed; a link pasted on the page is not taken', async () => {
      const html = require('fs').readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
      assert.match(html, /<section class="ff-step" id="ff-step-reference" aria-labelledby="ff-step-reference-title">/);
      assert.match(html, /<section class="ff-step" id="ff-step-target"[^>]*\shidden>/);
      assert.match(html, /<div class="ff-action" hidden>/);
      assert.match(html, /<button[^>]*id="ff-next"[^>]*disabled>Next: Pick the item you&rsquo;re considering <span aria-hidden="true">&rarr;<\/span><\/button>/);
      /* the Next bar is the step 1 card's own foot: inside it, last */
      assert.match(html, /<div class="ff-next-step" id="ff-next-step" hidden>[\s\S]*?<\/div>\s*<\/section>/);
      /* the whole Next bar hidden as served, before any script runs */
      assert.match(html, /<div class="ff-next-step" id="ff-next-step" hidden>/);
      assert.ok(html.indexOf('id="ff-step-reference"') < html.indexOf('id="ff-next-step"') && html.indexOf('id="ff-next-step"') < html.indexOf('id="ff-step-target"'), 'step 1, Next, then step 2');
      for (const viewport of [null, { width: 375, height: 812 }]) {
        const page = await openPage(viewport, null, null, { step: 1 });
        await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
        assert.deepStrictEqual([await page.textContent('#ff-step-reference-title'), await page.textContent('#ff-step-target-title')], ['Step 1 · A garment you already own', 'Step 2 · The item you’re considering']);
        assert.strictEqual(await page.isVisible('#ffr-search'), true, 'the garment search in view');
        assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_NONE, step2: false }, JSON.stringify(viewport));
        assert.deepStrictEqual(await builderNow(page), HIDDEN);
        assert.strictEqual(await page.isVisible('#ffq-input'), false);
        /* a product link pasted on the page (not into a field): not taken while the item step is closed */
        const asked = hits.length;
        await page.evaluate((u) => { const dt = new DataTransfer(); dt.setData('text/plain', u); document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })); }, `${SHOP}/body-only`);
        await page.waitForTimeout(300);
        assert.deepStrictEqual([await page.inputValue('#ffi-link'), await page.evaluate(() => window.FindFitItem.state()), hits.slice(asked).filter((h) => /chart=/.test(h))], ['', 'none', []]);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('usable() is unchanged — Next opens step 2 for a kept garment only when Fynd can use it: a brand and size with no product, a chest alone or measurements without a chest never; its chest and two more, yes — then the item search, focused; the garment let go, step 2 closes again', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      /* the size on its label and a brand, with no exact product: kept (as a garment from an earlier visit may be), but not a measurement, and no product to estimate from */
      await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
      await page.evaluate(() => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify({ type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'Carhartt', size: 'M' } } })));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.usable().ok, window.FindFitReference.labelReference()]), [false, null], 'neither a reference garment nor an exact product');
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_LABEL, step2: false }, 'a label alone');
      assert.strictEqual(await needNow(page), STEP1_LABEL, 'said in step 1 while Next is hidden');
      /* pressed anyway (a script's click): nothing opens */
      await page.$eval('#ff-next', (b) => b.click());
      assert.strictEqual((await nextNow(page)).step2, false);
      /* never a request to measure: the same plain words whatever is missing */
      await regarment(page, { chestWidth: 57 });
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: false, why: 'too-few', have: 1 });
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_LABEL, step2: false }, 'a chest alone');
      assert.strictEqual(await needNow(page), STEP1_LABEL);
      await regarment(page, { chestWidth: 57, bodyLength: 70 });
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: false, why: 'too-few', have: 2 });
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_LABEL, step2: false }, 'a chest and one more');
      await regarment(page, { shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 });
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: false, why: 'no-chest', have: 3 });
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_LABEL, step2: false }, 'no chest');
      assert.ok(!/measure|chest width/i.test(await needNow(page)), 'nothing asks the shopper to measure');
      await regarment(page, { chestWidth: 57, shoulderWidth: 50, bodyLength: 70 });
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'measured' });
      assert.deepStrictEqual(await nextNow(page), { next: true, enabled: true, says: STEP1_READY, step2: false }, 'its chest and two more');
      assert.strictEqual(await needNow(page), null, 'nothing more needed');
      assert.deepStrictEqual(await builderNow(page), HIDDEN, 'nothing to compare yet');
      await page.click('#ff-next');
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_READY, step2: true });
      assert.strictEqual(await needNow(page), null);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffq-input', 'the item search, focused');
      assert.strictEqual(await page.isVisible('#ffr-search') || await page.isVisible('#ff-reference .ff-ref--visit'), true, 'the garment stays in view above');
      /* the garment let go: back to step 1 */
      await openManage(page);
      await page.click('#ff-reference .ff-ref-remove');
      await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_NONE, step2: false });
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('an exact product Fynd holds checked measurements for, in the size picked, opens step 2 at once as a reference garment; a link Fynd holds no record of (Nike FN3859 by its bare link) opens it too, kept by its label alone — never a reference garment, nothing measured', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
      /* Nike FN3859: Fynd holds only its body-size guide */
      await page.fill('#ffr-search', 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD');
      await page.press('#ffr-search', 'Enter');
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      assert.notStrictEqual(await page.getAttribute('#ffr-held', 'data-status'), 'checked', 'no checked garment measurements for it');
      /* the size on its label, pressed among the label sizes, and kept: the product and its size, no measurement */
      await page.waitForSelector('#ffr-pick[data-status="none"] .ffr-size-pill[data-size="M"]');
      assert.deepStrictEqual(await matched(page, '#ffr-manual-link, #ffr-manual-area, #ffr-manual, #ffr-unit, #ffr-m-chestWidth'), [], 'no hand entry for it');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      if (await page.isVisible('#ffr-type')) await page.selectOption('#ffr-type', 'hoodies');
      await page.click('#ffr-use');
      await step2Open(page);
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true }, 'its label kept: step 2 at once, no promise of a size');
      assert.deepStrictEqual(await labelNow(page).then((l) => [l.record, l.recordId, l.size]), [false, null, 'M'], 'not one of Fynd’s records: kept by its label, no record id');
      assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, 'never a reference garment');
      /* no body range carried into the garment */
      const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
      assert.ok(!kept.measurements || !Object.keys(kept.measurements).some((k) => /chest|waist|hip/i.test(k) && kept.measurements[k] != null), JSON.stringify(kept));
      /* the shopper's own measurements of it: now usable */
      await regarment(page, { chestWidth: 57, shoulderWidth: 50, bodyLength: 70 });
      assert.strictEqual((await nextNow(page)).enabled, true);
      await page.context().close();
      /* UNIQLO's hoodie, approved in memory: its checked measurements, in the size picked */
      const ok = await openPage(null, null, null, { step: 1 });
      await ok.waitForSelector('#ff-reference .ffr-form #ffr-search');
      await ok.fill('#ffr-search', 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      await ok.press('#ffr-search', 'Enter');
      await ok.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      assert.strictEqual(await ok.getAttribute('#ffr-held', 'data-status'), 'checked');
      assert.deepStrictEqual(await nextNow(ok), { next: false, enabled: false, says: 'Pick the size on its label.', step2: false }, 'its size still to pick');
      await ok.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await ok.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      assert.strictEqual(await ok.getAttribute('#ff-reference', 'data-visit'), 'empty', 'the size alone keeps nothing');
      await ok.click('#ffr-use');
      await ok.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      await step2Open(ok);
      assert.deepStrictEqual(await nextNow(ok), { next: false, enabled: true, says: STEP1_READY, step2: true }, 'an exact, checked product: step 2 at once');
      assert.deepStrictEqual(await ok.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'checked-product' });
      assert.match(await againstNow(ok), /^Comparing against: UNIQLO .+ · Size M$/);
      await ok.waitForFunction(() => document.activeElement && document.activeElement.id === 'ffq-input');
      assert.deepStrictEqual(ok.errors, []);
      await ok.context().close();
    }));

    await test('a product Fynd holds no checked garment measurements for: what its check said is kept with it — a bare link Fynd holds no record of (Nike FN3859 by its link, no size list: the label sizes offered, kept by its label, step 2 at once, never usable()), and a product from Fynd’s list while its size list is still loading (nothing kept) or after it came (kept by its label, step 2 at once, never usable()) — said at once, never "Checking", no second check; the shopper’s own measurements make it a reference garment', async () => {
      const NIKE = 'https://www.nike.com/t/club-mens-pullover-fleece-hoodie-00eeWNwD';
      const CASES = ['Nike FN3859 by its link', 'from Fynd’s list, kept while its sizes load', 'from Fynd’s list, kept after its sizes came'];
      for (const how of CASES) {
        let release = () => {};
        const sizesHeld = new Promise((r) => { release = r; });
        const checks = [];
        const page = await openPage(null, null, async (context) => {
          /* the product's size list (GET ?brand=&detail=): held back, the garment is kept while its sizes still load */
          await context.route(/\/api\/size-recommendation\?brand=[^&]+&detail=/, async (route) => { if (how === CASES[1]) await sizesHeld; return route.continue(); });
          await context.route(/\/api\/size-recommendation\?check=1/, (route) => { checks.push(route.request().postData() || ''); return route.continue(); });
        }, { step: 1 });
        await page.waitForSelector('#ff-reference .ffr-form #ffr-search');
        if (how === CASES[0]) {
          await page.fill('#ffr-search', NIKE);
          await page.press('#ffr-search', 'Enter');
        } else {
          await page.fill('#ffr-search', 'uniqlo hoodie');
          await page.waitForSelector('#ffr-suggest-box[data-state="ready"] .ff-suggest-option[data-code="E475378-000"]');
          await page.click('#ffr-suggest .ff-suggest-option[data-code="E475378-000"]');
        }
        /* the check answered: no checked garment measurements for it */
        await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
        assert.notStrictEqual(await page.getAttribute('#ffr-held', 'data-status'), 'checked', how);
        /* no size list for it: the label sizes the fit profile keeps, the shopper's to press */
        if (how === CASES[0]) await page.waitForSelector('#ffr-pick[data-status="none"] .ffr-size-pill[data-size="M"]');
        if (how === CASES[1]) assert.strictEqual(await page.getAttribute('#ffr-pick', 'data-status'), 'loading', 'its sizes still loading');
        if (how === CASES[2]) await page.waitForSelector('#ffr-pick[data-status="ready"]');
        const asked = checks.length;
        if (how !== CASES[0]) {
          /* a product from Fynd's list it holds no checked measurements of: kept by the size on its label
             alone, never a measurement; nothing kept while its sizes still load; the check's answer kept with
             it, never asked again */
          if (how === CASES[1]) {
            await page.click('#ffr-use');
            await page.waitForSelector('#ffr-use-note:not([hidden])');
            assert.match(await page.textContent('#ffr-use-note'), /still finding this product’s sizes/);
            assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', `${how}: nothing kept without its size`);
            assert.strictEqual(await page.evaluate(() => { const n = document.getElementById('ffr-m-chestWidth'); return Boolean(n && n.getClientRects().length && !n.closest('[hidden]')); }), false, `${how}: no measurement field opened`);
            release();
            await page.waitForSelector('#ffr-pick[data-status="ready"]');
          }
          assert.strictEqual(await page.isHidden('#ffr-size'), true, 'the select gives way to the size buttons');
          await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
          assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', `${how}: the size alone keeps nothing`);
          await page.click('#ffr-use');
          await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
          await step2Open(page);
          assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true }, how);
          release();
          await page.waitForTimeout(400);
          assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true }, `${how}: still`);
          assert.strictEqual(checks.length, asked, `${how}: the answer kept, no second check`);
          const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
          assert.deepStrictEqual([kept.size, kept.measurements], ['M', undefined], `${how}: its label, nothing measured`);
          assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, `${how}: never a reference garment`);
          assert.deepStrictEqual(await labelNow(page).then((l) => [l.size, l.recordId]), ['M', 'uniqlo-e475378-sweat-pullover-hoodie-us'], `${how}: the exact record kept`);
          assert.notStrictEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem('fynd:find-fit:reference-pick')).held.status), 'checked', how);
          /* the shopper's own chest and two more, typed by hand: a reference garment, with only those */
          await regarment(page, { chestWidth: 57, shoulderWidth: 50, bodyLength: 70 });
          const measured = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
          assert.deepStrictEqual(Object.fromEntries(Object.entries(measured.measurements).filter(([, v]) => typeof v === 'number')), { chestWidth: 57, shoulderWidth: 50, bodyLength: 70 }, `${how}: only the shopper's own`);
          assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'measured' });
          assert.deepStrictEqual(page.errors, []);
          await page.context().close();
          continue;
        }
        /* a link Fynd holds no record of: the size on its label pressed, its kind asked (the link doesn't say), and kept by its label */
        await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
        if (await page.isVisible('#ffr-type')) await page.selectOption('#ffr-type', 'hoodies');
        assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'the size alone keeps nothing');
        await page.click('#ffr-use');
        await step2Open(page);
        /* at once: step 2 opens by its label, never "Checking" — the exact link kept, no record of Fynd's, nothing measured */
        assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true }, how);
        release();
        await page.waitForTimeout(400);
        assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true }, `${how}: still`);
        assert.strictEqual(checks.length, asked, `${how}: the answer kept, no second check`);
        assert.deepStrictEqual(await labelNow(page).then((l) => [l.url, l.record, l.recordId, l.size]), [NIKE, false, null, 'M'], `${how}: the exact link, not one of Fynd's records`);
        assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, `${how}: never a reference garment`);
        assert.match(await againstNow(page), / · Size M$/);
        await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'ffq-input');
        /* no body range, nor any chart, carried into the garment */
        const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
        assert.ok(!kept.measurements || Object.values(kept.measurements).every((v) => typeof v !== 'number'), JSON.stringify(kept));
        /* a garment with its own chest and two more (kept as the page keeps one): a reference garment, as ever */
        await regarment(page, { chestWidth: 57, shoulderWidth: 50, bodyLength: 70 });
        assert.deepStrictEqual(await nextNow(page), { next: true, enabled: true, says: STEP1_READY, step2: false }, how);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('step 2, a link that gives no chart: no hand entry, no measurement field, no unit choice — the Compare area stays hidden, nothing is sent to the engine, and the result says in one line that no size is available, with the product page to visit', async () => {
      const page = await openPage();
      await reopenSearch(page);
      await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', 'https://shop.example.com/products/plain-hoodie');
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      /* a link that gives no chart: nothing to type in its place */
      assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-by-hand, #ff-manual, #ffc-form, #ffc-next, input[name="ff-unit"], #ff-step-target input[data-measure]'), []);
      /* only the retailer's own chart, pasted by the shopper: the one way every shopper has, so it leads */
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => [b.className, b.textContent])), PASTE_FIRST);
      assert.deepStrictEqual(await builderNow(page), HIDDEN);
      assert.notStrictEqual(await page.evaluate(() => window.FindFitItem.state()), 'manual');
      /* the result: no size, one neutral line, the product page as it is */
      assert.deepStrictEqual(await noSize(page), [false, UNAVAILABLE_SAID, 0]);
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'href'), 'https://shop.example.com/products/plain-hoodie');
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|estimate=1/.test(h)), [], 'nothing asked of the engine');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2: a checked record compares at once against the step-1 garment; a body-only guide hides the Compare area and compares nothing; loading, a failed lookup and an emptied link too; a new garment drops the old result and compares again only after Next', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const page = await openPage();
      const sent = [];
      page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) sent.push(r.postDataJSON()); });
      let release;
      const held = new Promise((r) => { release = r; });
      await page.route(`**/api/size-recommendation?chart=${encodeURIComponent(`${SHOP}/slow`)}*`, async (route) => { await held; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server"}' }); });
      const change = async () => { if (await page.$('#ffi-edit')) await page.click('#ffi-edit'); };
      const pickRecord = async () => {
        await typeQuery(page, 'uniqlo hoodie');
        const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
        await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
        await page.waitForSelector('#ffi-found[data-state="automatic"]');
      };
      const pickGuide = async () => {
        await typeQuery(page, 'nike club hoodie');
        await page.click('#ffq-list .ff-suggest-option >> nth=0');
        await page.waitForSelector('#ffi-found[data-state="body-only"]');
      };
      await pickRecord();
      assert.deepStrictEqual(await builderNow(page), SHOWN, 'automatic');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.strictEqual(sent.length, 1, 'compared once');
      assert.deepStrictEqual(sent[0].reference.garment.anchor.measurements, Object.assign({ unit: OWN.unit }, OWN.measurements), 'against the step-1 garment');
      /* a body-size guide: no Compare area, its result gone, nothing compared */
      await change();
      await pickGuide();
      assert.deepStrictEqual(await builderNow(page), HIDDEN, 'body-only');
      assert.deepStrictEqual(await noSize(page), [false, UNAVAILABLE_SAID, 0], 'the old result gone: a body-size guide gets no size, said in one line');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      /* a size chosen on the body-size guide: information only — the step-1 garment is untouched, no body range carried into it, nothing compared */
      const before = await page.evaluate(() => JSON.stringify(window.FindFitReference.current()));
      await page.click('#ffi-sct .ffi-sct-pill[data-size="M"]');
      assert.strictEqual(await page.evaluate(() => JSON.stringify(window.FindFitReference.current())), before, 'the garment is not the guide');
      assert.deepStrictEqual(await builderNow(page), HIDDEN);
      /* a new lookup: hidden while it loads, and when it fails */
      await change();
      await reopenSearch(page); if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', `${SHOP}/slow`);
      await page.press('#ffi-link', 'Enter');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'loading');
      assert.deepStrictEqual(await builderNow(page), HIDDEN, 'loading');
      release();
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'error');
      assert.deepStrictEqual(await builderNow(page), HIDDEN, 'error');
      await reopenSearch(page);
      await page.fill('#ffi-link', '');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'none');
      assert.deepStrictEqual(await builderNow(page), HIDDEN, 'emptied');
      assert.strictEqual(sent.length, 1, 'nothing more compared');
      /* the record again (by its link, the link box open): compared with the same garment */
      await pasteLink(page, 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      await page.waitForSelector('#ffi-found[data-state="automatic"]');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.strictEqual(sent.length, 2);
      /* the garment let go and another kept (the page opened again with it): the result goes at once, step 2 waits for Next, then compares with the new one */
      await openManage(page);
      await page.click('#ff-reference .ff-ref-remove');
      await page.waitForFunction(() => document.getElementById('fit-result').hidden && document.getElementById('ff-step-target').hidden);
      await ownGarment(page, Object.assign({}, OWN, { measurements: { chestWidth: 60, shoulderWidth: 52, bodyLength: 72, sleeveLength: 63 } }));
      await page.waitForTimeout(300);
      assert.strictEqual(sent.length, 2, 'nothing compared before Next');
      assert.strictEqual(await page.isHidden('#fit-result'), true, 'no stale result shown');
      await toItem(page);
      await pasteLink(page, 'https://www.uniqlo.com/us/en/products/E475378-000/00');
      await page.waitForSelector('#ffi-found[data-state="automatic"]');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.strictEqual(sent.length, 3);
      assert.strictEqual(sent[2].reference.garment.anchor.measurements.chestWidth, 60, 'the new garment');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('step 2, a garment chart the shopper still has to confirm: the Compare area shows, and Compare sizes stays unavailable until it is ticked — then compared with the step-1 garment', async () => {
      const page = await openPage(null, `index.html#fynd-chart=${extFragment()}`);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await builderNow(page), SHOWN, 'assisted');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.strictEqual(await page.getAttribute('#ff-submit', 'aria-disabled'), 'true');
      assert.strictEqual(await page.textContent('#ff-submit-note'), 'Tick the box once the measurements match the size chart on the product page.');
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), [], 'nothing compared before the tick');
      await page.check('#ffi-confirm');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), true);
      assert.deepStrictEqual(await builderNow(page), SHOWN, 'confirmed');
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"])');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nstep 01: the garment you own');

    const heldStatus = async (page) => {
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      return page.getAttribute('#ffr-held', 'data-status');
    };
    /* the item comes first (its form, typed by hand, before the garment step is shown) */
    /* step 1 done: Next, then the item typed by hand, then Compare sizes */
    /* step 1 done: the item picked from Fynd's list (UNIQLO's hoodie), compared by itself — nothing typed */
    const compareWithItem = async (page) => {
      if (await page.isHidden('#ff-step-target')) await toItem(page);
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
    };

    /* step 1's search for some words: typed, and Fynd's list answered */
    const refType = async (page, text) => {
      await page.waitForSelector('#ffr-search');
      await page.fill('#ffr-search', '');
      await page.type('#ffr-search', text, { delay: 10 });
      await page.waitForSelector('#ffr-suggest-box:not([hidden]):not([data-state="loading"])[data-state]');
    };
    /* step 1's box as drawn: Fynd's catalog, Find & grab link's rows and Use … without a link, top to bottom */
    const refBox = (page) => page.evaluate(() => {
      const $ = (id) => document.getElementById(id);
      const seen = (n) => Boolean(n && n.checkVisibility());
      const row = (id) => {
        const a = document.querySelector(`#${id} a`);
        return seen(a) ? { label: a.querySelector('.ff-suggest-name').textContent, href: a.href, target: a.target, rel: a.rel, kind: a.dataset.kind, src: a.querySelector('.ffq-row-src').textContent, aria: a.getAttribute('aria-label') } : null;
      };
      const first = document.querySelector('#ffr-suggest .ff-suggest-option');
      const top = (n) => (seen(n) ? n.getBoundingClientRect().top : null);
      return {
        state: $('ffr-suggest-box').dataset.state || null, status: $('ffr-suggest-status').textContent,
        options: document.querySelectorAll('#ffr-suggest .ff-suggest-option').length,
        store: row('ffr-store'), shop: row('ffr-shop'), grab: seen($('ffr-grab')),
        anyway: seen($('ffr-anyway')) ? $('ffr-anyway').textContent : null,
        order: [top(first), top($('ffr-grab')), top($('ffr-more'))]
      };
    });
    /* no paid product search asked: /api/search never requested, the source never asked */
    const noPaidSearch = () => assert.deepStrictEqual([hits.filter((h) => h === '/api/search'), searchBodies, sourceCalls], [[], [], []], 'no paid search asked');
    /* a launcher's own tab is not opened here: its click still reaches the page */
    const NO_TABS = () => document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[target="_blank"]')) e.preventDefault(); }, true);

    await test('step 1, Find & grab link: “zara puffer” shows Fynd’s catalog first (its matches when it has some, else “No match in Fynd’s catalog.”), then Zara’s own site search and Google Shopping — FyndBrandStores’ own links, in a new tab, noopener — then Use “…” without a link; two brands or none get Google Shopping alone, a home page is a visit; under two characters or a link shows none; no Search shops, and typing and Enter ask no paid search', async () => {
      const page = await openPage(null, null, (context) => context.addInitScript(NO_TABS), { step: 1 });
      await page.waitForSelector('#ffr-search');
      assert.deepStrictEqual(await matched(page, '#ffr-live-go, #ffr-live, #ffr-live-results, #ffr-live-more, #ffr-live-note'), [], 'no Search shops, no live results');
      assert.ok(!/Search shops/.test(await page.textContent('#ff-step-reference')), 'Search shops never said');
      /* Fynd's catalog with matches: first, then Find & grab link, then Use … without a link */
      await refType(page, 'zara hoodie');
      let box = await refBox(page);
      assert.strictEqual(box.state, 'ready', JSON.stringify(box));
      assert.ok(box.options > 0, JSON.stringify(box));
      assert.match(box.status, /^Fynd catalog · \d+ match(es)?\./);
      assert.ok(box.order.every((t) => t !== null) && box.order[0] < box.order[1] && box.order[1] < box.order[2], JSON.stringify(box.order));
      assert.strictEqual(box.store.label, 'Find “zara hoodie” on Zara');
      /* “zara puffer”: the same order, and Zara's own search and Google Shopping for the words as typed */
      await refType(page, 'zara puffer');
      box = await refBox(page);
      if (box.options) assert.ok(box.order[0] < box.order[1], JSON.stringify(box.order));
      else assert.deepStrictEqual([box.state, box.status.startsWith('No match in Fynd’s catalog.')], ['empty', true], JSON.stringify(box));
      assert.ok(box.order[1] < box.order[2], JSON.stringify(box.order));
      const built = await page.evaluate(() => {
        const B = window.FyndBrandStores;
        const seen = B.recognize('zara puffer');
        return { state: seen.state, store: B.shortcut(seen.brand, 'zara puffer').url, shop: B.shoppingSearch('zara puffer').url };
      });
      assert.deepStrictEqual(built, { state: 'one', store: 'https://www.zara.com/us/en/search?searchTerm=zara%20puffer', shop: 'https://www.google.com/search?udm=28&q=zara+puffer' });
      assert.deepStrictEqual(box.store, { label: 'Find “zara puffer” on Zara', href: built.store, target: '_blank', rel: 'noopener noreferrer', kind: 'search', src: 'Official store',
        aria: 'Find “zara puffer” on Zara — zara.com, official store (opens in a new tab)' });
      assert.deepStrictEqual(box.shop, { label: 'Find “zara puffer” across all stores', href: built.shop, target: '_blank', rel: 'noopener noreferrer', kind: 'shopping', src: 'Google Shopping',
        aria: 'Find “zara puffer” across all stores — google.com, google shopping (opens in a new tab)' });
      assert.strictEqual(box.anyway, 'Use “zara puffer” without a link');
      assert.match(await page.textContent('#ffr-grab-note'), /doesn’t use your plan’s live product searches/);
      /* two brands, none, or an everyday word: never an arbitrary brand — Google Shopping alone */
      for (const words of ['nike vs adidas hoodie', 'acme fleece', 'thigh gap jeans']) {
        await refType(page, words);
        box = await refBox(page);
        assert.deepStrictEqual([box.store, box.shop && box.shop.label, box.anyway], [null, `Find “${words}” across all stores`, `Use “${words}” without a link`], words);
      }
      /* a brand whose search couldn't be confirmed: Google limited to its own domain, said via Google */
      await refType(page, 'patagonia fleece');
      box = await refBox(page);
      assert.deepStrictEqual([box.store.kind, box.store.label, box.store.href], ['site', 'Search “patagonia fleece” on Patagonia via Google', 'https://www.google.com/search?q=site%3Apatagonia.com+patagonia+fleece']);
      /* Enter with nothing listed: nothing picked, nothing searched, the ways on still shown */
      await refType(page, 'acme fleece');
      await page.press('#ffr-search', 'Enter');
      await page.waitForTimeout(300);
      assert.deepStrictEqual([await page.isHidden('#ffr-pick'), (await refBox(page)).shop !== null], [true, true]);
      /* under two characters, or a link: none of it */
      await page.fill('#ffr-search', 'z');
      await page.waitForTimeout(300);
      box = await refBox(page);
      assert.deepStrictEqual([box.grab, box.store, box.shop, box.anyway], [false, null, null, null]);
      await page.fill('#ffr-search', 'https://www.zara.com/us/en/puffer-jacket-p01234567.html');
      await page.waitForTimeout(300);
      box = await refBox(page);
      assert.deepStrictEqual([box.grab, box.store, box.shop, box.anyway], [false, null, null, null]);
      noPaidSearch();
      assert.ok(!hits.includes('/api/interpret'), 'no AI asked');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 1, Use “…” without a link: the words, as typed, kept as anchor.product.name and nothing else of a product — no link, no brand read from them, nothing measured; the kind and the size on its label the shopper’s; never a reference garment: kept by its label, step 2 opens, only an estimate is asked and no size is given; still so after a reload; a type that keeps no product never gets one', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const asked = [];
      page.on('request', (r) => { const k = sizingCall(r.url()); if (k === 'compare' || k === 'estimate') asked.push(k); });
      await refType(page, 'zara puffer');
      await page.click('#ffr-anyway');
      await page.waitForSelector('#ffr-pick:not([hidden]) #ffr-product-head');
      assert.deepStrictEqual(await page.evaluate(() => [document.querySelector('#ffr-product-head .ffr-product-name').textContent,
        document.querySelector('#ffr-product-head .ffr-product-named').textContent, document.getElementById('ffr-held').dataset.status,
        document.getElementById('ffr-brand').value, document.getElementById('ffr-product').value, document.getElementById('ffr-suggest-box').hidden]),
      ['zara puffer', 'Named by you — no product link', 'named', '', '', true]);
      assert.match(await page.textContent('#ffr-held'), /^Named by you — Fynd hasn’t identified this product\./);
      /* its kind is asked, and the label sizes offered */
      assert.strictEqual(await page.isVisible('#ffr-type'), true);
      await page.waitForSelector('#ffr-pick[data-status="none"] .ffr-size-pill[data-size="M"]');
      /* Use with no size, then with no kind: asked for, nothing kept */
      await page.click('#ffr-use');
      await page.waitForSelector('#ffr-sizes-error.show');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await page.waitForSelector('#ffr-type[aria-invalid="true"]');
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'nothing kept yet');
      await page.selectOption('#ffr-type', 'sweatshirts');
      await page.click('#ffr-use');
      await step2Open(page);
      /* in the fit profile's own shape: the words as the product's name, its link null, no brand, the size and kind chosen */
      const kept = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fynd:find-fit:reference')));
      assert.strictEqual(kept.type, 'sweatshirts');
      assert.deepStrictEqual(Object.keys(kept.garment.anchor).sort(), ['brand', 'product', 'size'], JSON.stringify(kept));
      assert.deepStrictEqual([kept.garment.anchor.brand, kept.garment.anchor.size, kept.garment.anchor.product], [null, 'M', { name: 'zara puffer', url: null }]);
      assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, 'never a reference garment');
      const label = await labelNow(page);
      assert.deepStrictEqual([label.url, label.record, label.recordId, label.size, label.name, label.named, label.type], [null, false, null, 'M', 'zara puffer', true, 'sweatshirts']);
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true });
      assert.strictEqual(await againstNow(page), 'Comparing against: zara puffer · Size M');
      assert.strictEqual(await page.textContent('.ff-ref--visit .ff-ref-garment'), 'zara puffer');
      /* not added to the closet on this device: that is kept by a product's link */
      assert.strictEqual(await page.evaluate(() => (window.FindFitReference.closet() || { items: [] }).items.length), 0);
      /* an item of Fynd's set beside it: only the server's estimate is asked, and it gives no size */
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"])');
      assert.ok(asked.length > 0 && asked.every((k) => k === 'estimate'), `never compared garment to garment: ${asked.join(' ')}`);
      assert.notStrictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
      assert.strictEqual(await page.$$eval('#fit-result .fit-compare-recommended', (ns) => ns.length), 0);
      /* a reload: still kept by its label, as named */
      await page.reload();
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      assert.deepStrictEqual(await labelNow(page).then((l) => [l.named, l.name, l.url]), [true, 'zara puffer', null]);
      /* every type in the schema: a product only where the type keeps one, a name only where it is a named type */
      const shapes = await page.evaluate(() => window.FitProfileSchema.GARMENTS.map((g) => {
        const said = window.FindFitReference.namedGarment(g.id, 'zara  puffer', null, null);
        const { answers, errors } = window.FitProfileSchema.normaliseGuide({ garments: { [g.id]: said.garment } });
        const entry = answers.garments && answers.garments[g.id];
        return { id: g.id, favorite: Boolean(g.favorite), named: Boolean(g.named), product: said.garment.anchor.product || null, name: said.garment.name || null,
          errors: errors.map((e) => e.message), keptProduct: entry && entry.anchor && entry.anchor.product ? entry.anchor.product : null, measured: Boolean(said.garment.anchor.measurements) };
      }));
      assert.ok(shapes.some((s) => !s.favorite), 'the schema has types that keep no product');
      for (const s of shapes) {
        assert.deepStrictEqual(s.errors, [], JSON.stringify(s));
        assert.strictEqual(s.measured, false, JSON.stringify(s));
        if (s.favorite) assert.deepStrictEqual([s.product, s.keptProduct], [{ name: 'zara puffer' }, { name: 'zara puffer', url: null }], JSON.stringify(s));
        else assert.deepStrictEqual([s.product, s.keptProduct], [null, null], JSON.stringify(s));
        assert.strictEqual(s.name, s.named ? 'zara puffer' : null, JSON.stringify(s));
      }
      noPaidSearch();
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 1, Paste copied link: back from a launcher, the pill under the field — the clipboard read only when it is pressed, once each time; empty, not a link or a home page said; a product link goes to step 1’s own link lookup and preview (“From external link · Not verified”), never step 2’s; dismissed, it stays away; refused, said and never offered again; no clipboard at all, said', async () => {
      const page = await openPage(null, null, (context) => context.addInitScript(() => {
        window.__clip = { text: '', deny: false, reads: 0 };
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => { window.__clip.reads += 1; if (window.__clip.deny) throw new DOMException('Read permission denied.', 'NotAllowedError'); return window.__clip.text; } } });
        document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[target="_blank"]')) e.preventDefault(); }, true);
      }), { step: 1 });
      const reads = () => page.evaluate(() => window.__clip.reads);
      const clipText = (t) => page.evaluate((v) => { window.__clip.text = v; }, t);
      const awayAndBack = () => page.evaluate(() => {
        let state = 'visible';
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        window.dispatchEvent(new Event('blur'));
        state = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        state = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      const pill = () => page.evaluate(() => ({ shown: !document.getElementById('ffr-clip').hidden, go: !document.getElementById('ffr-clip-go').hidden, said: document.getElementById('ffr-clip-status').textContent }));
      const checks = () => hits.filter((h) => h === '/api/size-recommendation?check=1').length;
      const LINK = 'https://shop.example.com/products/plain-hoodie';
      await refType(page, 'acme fleece');
      /* away and back with no launcher pressed: nothing offered, nothing read */
      await awayAndBack();
      assert.deepStrictEqual([(await pill()).shown, await reads()], [false, 0]);
      /* Google Shopping pressed: the box has done its part and closes; then away and back: the pill, the clipboard unread */
      await page.click('#ffr-shop a');
      await page.waitForFunction(() => document.getElementById('ffr-suggest-box').hidden);
      assert.strictEqual((await pill()).shown, false, 'not before the page is left');
      await awayAndBack();
      await page.waitForTimeout(100);
      assert.deepStrictEqual([await pill(), await reads()], [{ shown: true, go: true, said: '' }, 0], 'shown, the clipboard unread');
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
      assert.strictEqual(await reads(), 0, 'never read by a tab coming back');
      assert.deepStrictEqual(await page.$eval('#ffr-clip-go', (b) => [b.tagName, b.type, b.textContent]), ['BUTTON', 'button', 'Paste copied link']);
      assert.strictEqual(await page.getAttribute('#ffr-clip-close', 'aria-label'), 'Dismiss Paste copied link');
      /* pressed with nothing, text, a script, a home page: each read once, said, nothing looked up, the pill kept */
      const before = checks();
      for (const [text, said] of [['', /^Nothing copied yet/], ['a cosy hoodie', /^That isn’t a product link/], ['javascript:alert(1)', /^That isn’t a product link/], ['https://shop.example.com/', /^That’s a shop’s home page/]]) {
        const n = await reads();
        await clipText(text);
        await page.click('#ffr-clip-go');
        await page.waitForFunction(() => document.getElementById('ffr-clip-status').textContent !== '');
        const p = await pill();
        assert.ok(p.shown && said.test(p.said) && (await reads()) === n + 1, JSON.stringify([text, p]));
        await page.evaluate(() => { document.getElementById('ffr-clip-status').textContent = ''; });
      }
      assert.strictEqual(checks(), before, 'nothing looked up for any of it');
      /* a product link copied: read once, into step 1's own link lookup and its preview card — never step 2's item lookup */
      await clipText(`  ${LINK}\n`);
      const n = await reads();
      await page.click('#ffr-clip-go');
      await page.waitForSelector('#ffr-pick:not([hidden]) #ffr-product-head[data-preview]');
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      assert.deepStrictEqual([await reads(), (await pill()).shown, await page.inputValue('#ffr-search') !== ''], [n + 1, false, true]);
      assert.strictEqual(checks(), before + 1, 'step 1’s own check of the link');
      assert.ok(hits.includes(`/api/size-recommendation?preview=${encodeURIComponent(LINK)}`), hits.join(' '));
      assert.strictEqual(await page.textContent('#ffr-product-head .ffi-provenance'), 'From external link · Not verified');
      assert.deepStrictEqual([hits.filter((h) => h.startsWith('/api/size-recommendation?chart=')).length, await page.evaluate(() => window.FindFitItem.product())], [0, null], 'never step 2’s item lookup');
      /* dismissed: gone for that return; another launch and return offers it again */
      await page.click('#ffr-change');
      await refType(page, 'zara puffer');
      await page.click('#ffr-store a');
      await awayAndBack();
      assert.strictEqual((await pill()).shown, true);
      await page.click('#ffr-clip-close');
      await awayAndBack();
      assert.strictEqual((await pill()).shown, false, 'dismissed: not shown again for that return');
      /* refused: said once, the button gone, and never offered again on this page */
      await refType(page, 'zara puffer');
      await page.click('#ffr-shop a');
      await awayAndBack();
      await page.evaluate(() => { window.__clip.deny = true; });
      const m = await reads();
      await page.click('#ffr-clip-go');
      await page.waitForFunction(() => document.getElementById('ffr-clip-status').textContent !== '');
      assert.deepStrictEqual([await pill(), await reads()], [{ shown: true, go: false, said: 'Clipboard unavailable — paste the product link into the field instead.' }, m + 1]);
      await page.click('#ffr-clip-close');
      await refType(page, 'zara puffer');
      await page.click('#ffr-shop a');
      await awayAndBack();
      assert.deepStrictEqual([(await pill()).shown, await reads()], [false, m + 1], 'refused: not asked again');
      noPaidSearch();
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* a browser that gives no clipboard: said, nothing else happens */
      const bare = await openPage(null, null, (context) => context.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
        document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[target="_blank"]')) e.preventDefault(); }, true);
      }), { step: 1 });
      await refType(bare, 'zara puffer');
      await bare.click('#ffr-shop a');
      await bare.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
      await bare.click('#ffr-clip-go');
      assert.strictEqual(await bare.textContent('#ffr-clip-status'), 'Clipboard unavailable — paste the product link into the field instead.');
      assert.strictEqual(await bare.isHidden('#ffr-pick'), true);
      assert.deepStrictEqual(bare.errors, []);
      await bare.context().close();
    });

    await test('step 1’s box laid out at 1280, 375 and 320px: Fynd’s catalog, both launchers and Use “…” without a link whole and inside the screen, never cut short, 40px targets; the pill and its line fit; nothing scrolls sideways', async () => {
      for (const viewport of [{ width: 1280, height: 900 }, { width: 375, height: 812 }, { width: 320, height: 640 }]) {
        const page = await openPage(viewport, null, (context) => context.addInitScript(NO_TABS), { step: 1 });
        await refType(page, 'zara puffer hoodie');
        const geo = await page.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const box = (n) => { const b = n.getBoundingClientRect(); return { left: b.left, right: b.right, height: b.height, width: b.width }; };
          const targets = [...document.querySelectorAll('#ffr-store a, #ffr-shop a, #ffr-anyway')].map((n) => {
            n.scrollIntoView({ block: 'nearest' });
            const label = n.querySelector('.ff-suggest-name, .ffq-say');
            return Object.assign(box(n), { cut: label.scrollHeight > label.clientHeight + 1 || label.scrollWidth > label.clientWidth + 1, text: label.textContent });
          });
          return { sideways: document.documentElement.scrollWidth - window.innerWidth, vw, targets };
        });
        const where = `${viewport.width}px`;
        assert.strictEqual(geo.sideways, 0, `nothing sideways — ${where}`);
        assert.deepStrictEqual(geo.targets.map((t) => t.text), ['Find “zara puffer hoodie” on Zara', 'Find “zara puffer hoodie” across all stores', 'Use “zara puffer hoodie” without a link'], where);
        assert.ok(geo.targets.every((t) => !t.cut && t.height >= 40 && t.left >= 0 && t.right <= geo.vw + 0.5), `${where}: ${JSON.stringify(geo.targets)}`);
        await page.click('#ffr-shop a');
        await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
        await page.waitForSelector('#ffr-clip:not([hidden])');
        const clip = await page.evaluate(() => {
          const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { left: b.left, right: b.right, height: b.height, width: b.width }; };
          return { go: r('ffr-clip-go'), close: r('ffr-clip-close'), field: r('ffr-search'), sideways: document.documentElement.scrollWidth - window.innerWidth };
        });
        assert.ok(clip.sideways === 0 && clip.go.height >= 40 && clip.close.height >= 40 && clip.close.width >= 40 && clip.go.left >= clip.field.left - 0.5 && clip.close.right <= clip.field.right + 0.5, `${where}: ${JSON.stringify(clip)}`);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    console.log('\nstep 1: a garment named without a link — never a sizing reference (regression)');

    /* Step 1's real Use “…” without a link flow: the words typed, the button, the size on its label and its kind
       pressed, Use this garment — and step 2 open */
    const nameOnly = async (page, words, type, size) => {
      await refType(page, words);
      await page.click('#ffr-anyway');
      await page.waitForSelector(`#ffr-pick[data-status="none"] .ffr-size-pill[data-size="${size}"]`);
      await page.click(`#ffr-pick .ffr-size-pill[data-size="${size}"]`);
      await page.selectOption('#ffr-type', type);
      await page.click('#ffr-use');
      await step2Open(page);
    };
    /* every engine request the page makes, with its body and the server's answer */
    const engineTraffic = (page) => {
      const seen = [];
      page.on('request', (r) => {
        const k = /[?&]candidate=1/.test(r.url()) ? 'candidate' : sizingCall(r.url());
        if (k === 'compare' || k === 'estimate' || k === 'candidate') seen.push({ k, url: r.url(), body: r.postDataJSON(), answer: null });
      });
      page.on('response', async (res) => {
        const one = seen.find((s) => s.url === res.url() && s.answer === null);
        if (one) { try { one.answer = await res.json(); } catch (err) { one.answer = {}; } }
      });
      return seen;
    };
    const visitKept = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('fynd:find-fit:reference')));
    const UQ_HOODIE_LINK = 'https://www.uniqlo.com/us/en/products/E475378-000/00';

    await test('regression 1 — no garment-to-garment comparison: named exactly as a verified record (UNIQLO Sweat Pullover Hoodie, approved in memory) and set beside an approved item, a garment named without a link is never usable(); no compare or candidate request is made, only the estimate, which the server refuses with no-product-link — the name never matched', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await nameOnly(page, 'UNIQLO Sweat Pullover Hoodie', 'hoodies', 'M');
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: false, why: 'label-only' });
      const label = await labelNow(page);
      assert.deepStrictEqual([label.url, label.record, label.recordId], [null, false, null], 'never one of Fynd’s records');
      /* the approved UNIQLO Sweatshirt (E475377) as the item: a reference garment would be compared garment to garment here */
      await typeQuery(page, 'uniqlo sweatshirt');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweatshirt');
      assert.ok(i >= 0);
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"])');
      await page.waitForTimeout(200);
      assert.ok(traffic.length > 0, 'the engine was asked');
      assert.deepStrictEqual([...new Set(traffic.map((t) => t.k))], ['estimate'], `only an estimate: ${traffic.map((t) => t.url).join(' ')}`);
      for (const t of traffic) {
        assert.deepStrictEqual(t.body.reference.garment.anchor, { brand: null, size: 'M', product: { name: 'UNIQLO Sweat Pullover Hoodie', url: null } }, JSON.stringify(t.body));
        assert.ok(!('ownedRecordId' in t.body), 'no owned record named');
        assert.strictEqual(t.answer.estimate.eligible, false, JSON.stringify(t.answer));
        assert.deepStrictEqual(t.answer.estimate.reasons.map((r) => r.code), ['no-product-link'], JSON.stringify(t.answer.estimate));
        assert.strictEqual(t.answer.estimate.owned, null, 'the name matched no record');
        assert.ok(!t.answer.decision && !t.answer.recommendation, JSON.stringify(t.answer));
      }
      assert.notStrictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('regression 2 — no unsupported size: a garment named without a link opens step 2, which stays usable; an item Fynd holds verified measurements for (approved in memory), set beside it, gets the neutral “no size” line with the server’s own reason (the link to the exact product is needed), no size, no closest size, no chart match', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await nameOnly(page, 'zara puffer', 'sweatshirts', 'M');
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_LABEL_KEPT, step2: true });
      assert.deepStrictEqual([await page.isVisible('#ffq-input'), await page.isEnabled('#ffq-input')], [true, true], 'step 2 is there to use');
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      assert.deepStrictEqual(await noSize(page), [false, UNAVAILABLE_SAID, 0]);
      assert.strictEqual(await page.textContent('#fit-compare .ff-unavailable-why'), 'Fynd needs the link to the exact product you own to read its size chart.');
      const result = await page.textContent('#fit-result');
      assert.ok(!/Best Chart Match|Estimated size|Recommended|Size [SMLX]+ fits|closest/i.test(result), result);
      assert.ok(traffic.every((t) => t.k === 'estimate' && t.answer && !t.answer.decision && !t.answer.recommendation && !t.answer.preliminary), JSON.stringify(traffic.map((t) => t.answer)));
      /* step 2 still there: the item's card, and the search to choose another */
      assert.strictEqual(await page.isVisible('#ffi-found'), true);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('regression 3 — no reference after a reload or on a later visit: reloaded, the named garment is still kept by its label only, never usable(); without this visit’s own record of it the exception never applies (removed, or another name: no label, no step 2); a new tab holds nothing of it; it is never offered for saving to the fit profile (a measured garment still is); and a name-only garment restored from a saved fit profile is never a reference and opens nothing', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await nameOnly(page, 'zara puffer', 'sweatshirts', 'M');
      /* reloaded in the same tab: kept by its label, as named — never more */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.usable(), window.FindFitReference.namedOnly()]), [{ ok: false, why: 'label-only' }, true]);
      assert.deepStrictEqual(await labelNow(page).then((l) => [l.named, l.url, l.record, l.recordId]), [true, null, false, null]);
      /* never saved to the fit profile: the offer stays shut for it */
      await page.evaluate(() => window.FindFitSave.offer());
      assert.strictEqual(await page.isHidden('#ff-save'), true, 'a name-only garment is never offered for saving');
      /* the exception needs this visit's own record of the named garment: without it, or for another name, nothing opens */
      for (const tamper of [() => sessionStorage.removeItem('fynd:find-fit:reference-pick'),
        () => sessionStorage.setItem('fynd:find-fit:reference-pick', JSON.stringify({ url: null, name: 'another name', named: true, held: null }))]) {
        await page.evaluate(tamper);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.usable(), window.FindFitReference.labelReference(), window.FindFitReference.namedOnly()]),
          [{ ok: false, why: 'label-only' }, null, false], String(tamper));
        assert.deepStrictEqual(await nextNow(page).then((n) => [n.enabled, n.step2]), [false, false]);
        /* not the named garment any more, but still a name only: never offered for saving either way */
      }
      /* a later visit (a new tab: this tab's sessionStorage is its own): nothing of it */
      const later = await page.context().newPage();
      await later.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
      await later.waitForSelector('#ff-reference .ffr-form', { state: 'attached' });
      assert.deepStrictEqual(await later.evaluate(() => [window.FindFitReference.current(), window.FindFitReference.choice(), (window.FindFitReference.closet() || { items: [] }).items.length, window.FindFitReference.namedOnly()]), [null, null, 0, false]);
      await later.close();
      /* the offer itself still works for a garment that can be saved: a measured one */
      await ownGarment(page);
      await page.evaluate(() => window.FindFitSave.offer());
      assert.deepStrictEqual([await page.isVisible('#ff-save'), await page.getAttribute('#ff-save', 'data-state')], [true, 'offer']);
      assert.ok(traffic.every((t) => t.k === 'estimate'), traffic.map((t) => t.k).join(' '));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* a name-only hoodie saved to the fit profile (as the fit profile page can keep one), restored on Find Fit: never a
         reference — not usable, no label, Next shut, step 2 closed, nothing asked of the engine */
      const saved = await openPage(null, null, null, { step: 1 });
      const asked = engineTraffic(saved);
      await saved.evaluate(async () => {
        const password = 'synthetic-shopper-passphrase-1';
        const up = await window.Account.signup({ name: 'Synthetic Shopper', email: `synthetic.named.${Date.now()}@example.com`, password, confirmPassword: password });
        if (!up.ok) throw new Error(`signup: ${JSON.stringify(up.data || up)}`);
        const kept = await window.Account.fitProfile.answerGuide({ garments: { hoodies: { line: null, anchor: { brand: null, size: 'M', product: { name: 'UNIQLO Sweat Pullover Hoodie' } } } } });
        if (!kept.ok) throw new Error(`save: ${JSON.stringify(kept.data || kept)}`);
      });
      await saved.reload({ waitUntil: 'domcontentloaded' });
      await saved.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
      const c = await saved.evaluate(() => window.FindFitReference.choice());
      assert.deepStrictEqual([c.source, c.type, c.garment.anchor.product], ['saved', 'hoodies', { name: 'UNIQLO Sweat Pullover Hoodie', url: null }]);
      assert.deepStrictEqual(await saved.evaluate(() => [window.FindFitReference.usable(), window.FindFitReference.labelReference(), window.FindFitReference.namedOnly()]), [{ ok: false, why: 'label-only' }, null, false]);
      assert.deepStrictEqual(await nextNow(saved).then((n) => [n.enabled, n.step2]), [false, false]);
      assert.deepStrictEqual(asked, [], 'nothing asked of the engine');
      assert.deepStrictEqual(saved.errors, []);
      await saved.context().close();
    });

    await test('regression 4 — no closet entry without a real link: a garment kept from its product link goes into the closet on this device as before; changing it to one named without a link leaves the closet exactly as it was — no item added or replaced, no empty, placeholder or invented address, the default unchanged', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      /* a product-linked garment: kept, and into the closet */
      await page.fill('#ffr-search', UQ_HOODIE_LINK);
      await page.press('#ffr-search', 'Enter');
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      await page.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await step2Open(page);
      const before = await page.evaluate(() => localStorage.getItem('fynd_closet_v2'));
      const items = JSON.parse(before).items;
      assert.deepStrictEqual(items.map((x) => [x.url, x.type, x.size]), [[UQ_HOODIE_LINK, 'hoodies', 'M']], 'a linked garment saves as before');
      /* the closet garment changed (step 2's Change opens its Change garment or size: the closet's replace flow) to one named without a link */
      await page.click('#ff-against-change');
      await page.waitForSelector('#ff-step-target', { state: 'hidden' });
      await page.waitForSelector('#ffr-change');
      await page.click('#ffr-change');
      await nameOnly(page, 'zara puffer', 'sweatshirts', 'L');
      assert.deepStrictEqual(await visitKept(page).then((v) => [v.type, v.garment.anchor.size, v.garment.anchor.product]), ['sweatshirts', 'L', { name: 'zara puffer', url: null }]);
      const after = await page.evaluate(() => localStorage.getItem('fynd_closet_v2'));
      assert.strictEqual(after, before, 'the closet exactly as it was');
      const now = JSON.parse(after);
      assert.ok(now.items.every((x) => /^https:\/\/\S+$/.test(x.url) && x.url !== '' && x.name !== 'zara puffer'), JSON.stringify(now));
      assert.strictEqual(now.activeId, JSON.parse(before).activeId);
      assert.ok(!/zara puffer/.test(after), 'nothing of the name in the closet');
      /* the page's own closet, read field by field, the same */
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.closet().items.map((x) => x.url)), [UQ_HOODIE_LINK]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('regression 5 — no fabricated favorite: named without a link, with its kind and label size pressed, the garment’s favorite is never set — not by a Step 1 default, not by the builder, not after the schema normalises it, not in what the server is sent — and nothing on the page claims a fit answer; a garment kept from its link gets none either', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await refType(page, 'zara puffer');
      await page.click('#ffr-anyway');
      await page.waitForSelector('#ffr-pick[data-status="none"] .ffr-size-pill[data-size="M"]');
      /* Step 1 has no favorite field of its own to default from */
      assert.strictEqual(await page.$('#ffr-favorite'), null);
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.selectOption('#ffr-type', 'sweatshirts');
      await page.click('#ffr-use');
      await step2Open(page);
      const kept = await visitKept(page);
      assert.strictEqual(kept.garment.favorite === undefined ? null : kept.garment.favorite, null, JSON.stringify(kept));
      assert.strictEqual(await page.evaluate(() => window.FindFitReference.current().garment.favorite || null), null);
      /* the builder and the schema, for every type that asks the question */
      const shaped = await page.evaluate(() => window.FitProfileSchema.GARMENTS.filter((g) => g.favorite).map((g) => {
        const said = window.FindFitReference.namedGarment(g.id, 'zara puffer', 'M', null);
        const { answers, errors } = window.FitProfileSchema.normaliseGuide({ garments: { [g.id]: said.garment } });
        return [g.id, 'favorite' in said.garment, errors.length, answers.garments[g.id].favorite === undefined ? null : answers.garments[g.id].favorite];
      }));
      assert.deepStrictEqual(shaped, [['tshirts', false, 0, null], ['hoodies', false, 0, null], ['sweatshirts', false, 0, null]]);
      /* nothing on the page says the shopper answered how it fits */
      assert.ok(!/perfect fit|Exactly how I like it|close to the fit|which you said fits/i.test(await page.textContent('#ff-reference')), await page.textContent('#ff-reference'));
      /* what the server is sent: no favorite answer */
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await noSize(page);
      assert.ok(traffic.length > 0 && traffic.every((t) => (t.body.reference.garment.favorite || null) === null), JSON.stringify(traffic.map((t) => t.body)));
      await page.context().close();
      /* Step 1's other garments: one kept from its link is not given an answer either */
      const linked = await openPage(null, null, null, { step: 1 });
      await linked.waitForSelector('#ffr-search');
      await linked.fill('#ffr-search', UQ_HOODIE_LINK);
      await linked.press('#ffr-search', 'Enter');
      await linked.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      await linked.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      await linked.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await linked.click('#ffr-use');
      await step2Open(linked);
      const own = await visitKept(linked);
      assert.deepStrictEqual(['favorite' in own.garment, own.garment.anchor.product.url, await linked.evaluate(() => window.FindFitReference.namedOnly())], [false, UQ_HOODIE_LINK, false]);
      assert.deepStrictEqual(linked.errors, []);
      await linked.context().close();
    });

    console.log('\nstep 2: words Fynd’s list doesn’t hold — Use this item anyway');

    /* /api/search, as the page asked it: step 2 never does */
    const searched = () => hits.filter((h) => h === '/api/search');
    /* words with nothing on Fynd's list, typed with the clock held (so nothing runs between the keys and
       the check), then the clock let go */
    const noMatchFor = async (page, text) => {
      await hold(page);
      await typeHeld(page, text);
      assert.strictEqual(await page.getAttribute('#ffq-box', 'data-state'), 'empty', `nothing on Fynd’s list for “${text}”`);
      await release(page);
    };
    /* charts as a shopper copies them from a product page (tab-separated, as the clipboard holds a table) */
    const PASTED_GARMENT = 'Garment measurements (laid flat, cm)\nSize\tChest width\tLength (from high point of shoulder)\tShoulder width (seam to seam)\nS\t54\t68\t48\nM\t57\t70\t50\nL\t60\t72\t52';
    const PASTED_BODY = 'Body measurements (cm)\nSize\tChest\tWaist\nS\t88-96\t76-84\nM\t96-104\t84-92\nL\t104-112\t92-100';
    const PASTED_UNLABELLED = 'Size\tChest\tLength\nS\t50\t68\nM\t53\t70\nL\t56\t72';
    const pasteChart = async (page, text) => {
      await page.waitForSelector('#ffi-chart-text', { state: 'visible' });
      await page.fill('#ffi-chart-text', text);
      await page.click('#ffi-chart-go');
      await page.waitForFunction(() => window.FindFitItem.product() && window.FindFitItem.product().provenance === 'paste');
    };
    const pastedNow = (page) => page.evaluate(() => {
      const I = window.FindFitItem;
      const named = document.querySelector('#ffi-head .ffi-named');
      return { state: I.state(), ready: I.ready(), basis: I.basis(), recordId: I.recordId(), identity: I.identity(), type: I.type(),
        name: document.querySelector('#ffi-head .ffi-name').textContent,
        /* the brand the item holds (the header leaves it out over a name that starts with it) */
        brand: I.product().brandSaid || null,
        provenance: document.querySelector('#ffi-head .ffi-provenance').dataset.provenance,
        named: named ? named.textContent : null, url: I.product().url || null };
    });
    const NAMED_BY_YOU = 'Named by you — Fynd hasn’t identified this product.';

    await test('Use this item anyway: the item as named opens Paste Size Chart; a garment chart pasted keeps the shopper’s words as its name, a brand only as they named it exactly, provenance paste and “Named by you” — no record, nothing stored or sent with the name; a body-only or unlabelled paste stays ineligible; a link looked up lets the name go', async () => {
      const page = await openPage();
      /* a brand Fynd knows, named exactly: kept */
      await noMatchFor(page, 'nike wool hoodie');
      await page.click('#ffq-anyway');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chart-text', 'the paste box opens, its field focused');
      assert.deepStrictEqual([await page.isVisible('#ffi-chart-for'), await page.textContent('#ffi-chart-for')],
        [true, 'For “nike wool hoodie”, as you named it — Fynd hasn’t identified this product. Copy the size chart from its product page and paste it here.']);
      assert.deepStrictEqual(await page.evaluate(() => { const c = window.FindFitItem.custom(); return [c.name, c.brand, c.url]; }), ['nike wool hoodie', 'Nike', null]);
      /* nothing is looked up for words alone: the one call is the comparison itself */
      const lookups = () => hits.filter((h) => sizingCall(h) === 'lookup' || sizingCall(h) === 'estimate').length;
      const before = lookups();
      await pasteChart(page, PASTED_GARMENT);
      let got = await pastedNow(page);
      assert.deepStrictEqual([got.name, got.brand, got.provenance, got.named, got.basis, got.recordId, got.url], ['nike wool hoodie', 'Nike', 'paste', NAMED_BY_YOU, 'paste', null, null], JSON.stringify(got));
      assert.ok(/^paste:\d+$/.test(got.identity), got.identity);
      /* the kind the shopper said, where the pasted chart gives none; their own garment chart can be compared */
      assert.deepStrictEqual([got.type, got.ready], ['hoodies', true], JSON.stringify(got));
      assert.strictEqual(lookups(), before, 'no lookup for the name, only the comparison');
      assert.ok(!hits.some((h) => /nike(%20|\+| )wool/i.test(h)), 'the name is never sent');
      /* the named item is kept only for this visit, in this tab (the same as a garment named in step 1), never on the device */
      const kept = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage).filter(([k]) => k !== 'fynd:find-fit:item' && k !== 'fynd:find-fit:query')]));
      assert.ok(!/wool hoodie/i.test(kept), 'nothing stored with the name but the visit’s own item');
      /* the same item, a body-only paste: kept as named, never comparable */
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      await pasteChart(page, PASTED_BODY);
      got = await pastedNow(page);
      assert.deepStrictEqual([got.name, got.state, got.ready, got.basis], ['nike wool hoodie', 'body-only', false, null], JSON.stringify(got));
      /* an unlabelled one: not said to measure the garment, so not compared */
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      await pasteChart(page, PASTED_UNLABELLED);
      got = await pastedNow(page);
      assert.deepStrictEqual([got.name, got.state, got.ready], ['nike wool hoodie', 'incomplete', false], JSON.stringify(got));
      /* a brand only nearly named: not one Fynd will put on the item */
      await noMatchFor(page, 'nikee wool hoodie');
      await page.click('#ffq-anyway');
      assert.deepStrictEqual(await page.evaluate(() => { const c = window.FindFitItem.custom(); return [c.name, c.brand]; }), ['nikee wool hoodie', null]);
      await pasteChart(page, PASTED_GARMENT);
      got = await pastedNow(page);
      assert.deepStrictEqual([got.name, got.brand, got.named], ['nikee wool hoodie', null, NAMED_BY_YOU]);
      /* a link looked up: the named item is let go */
      await pasteLink(page, 'https://shop.example.com/products/plain-hoodie');
      assert.deepStrictEqual([await page.evaluate(() => window.FindFitItem.custom()), await page.isHidden('#ffi-chart-for')], [null, true]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the paste box is for the item it was opened for: a new item looked up shuts and empties it, and it never opens over a held record or a body-size guide — Fynd’s own unreviewed numbers never come back as the shopper’s', async () => {
      const R = require('../api/_sizing/records');
      const page = await openPage();
      await noMatchFor(page, 'nike wool hoodie');
      await page.click('#ffq-anyway');
      await page.fill('#ffi-chart-text', PASTED_GARMENT);
      /* a held record, by its link, before the paste is taken: the box shuts and empties, the name is let go */
      await pasteLink(page, R.byId('zara-00761810-basic-heavyweight-hoodie-us').product.url);
      await page.waitForSelector(HELD);
      const shut = () => page.evaluate(() => [document.getElementById('ffi-chart-paste').hidden, document.getElementById('ffi-chart-text').value, window.FindFitItem.custom()]);
      assert.deepStrictEqual(await shut(), [true, '', null]);
      /* Change item over it: still shut, and asked to open, it doesn't */
      await page.click('#ffi-edit');
      assert.deepStrictEqual(await shut(), [true, '', null]);
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      assert.deepStrictEqual(await shut(), [true, '', null], 'never opened over a held record');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      /* a body-size guide Fynd holds: the same */
      await pasteLink(page, R.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      assert.deepStrictEqual(await shut(), [true, '', null], 'never opened over a body-size guide');
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1/.test(h)), [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nstep 2: an open search — Fynd’s list, then the brand’s own site and Use … anyway; a link checked only when asked; Clear; never a paid search');

    /* the search's popup as a shopper meets it: what is shown, said and focused */
    const popupNow = (page) => page.evaluate(() => {
      const $ = (id) => document.getElementById(id);
      const seen = (n) => Boolean(n && n.checkVisibility());
      const input = $('ffq-input');
      return {
        open: seen($('ffq-box')), state: $('ffq-box').dataset.state || null, status: $('ffq-status').textContent,
        options: [...document.querySelectorAll('#ffq-list [role="option"]')].filter(seen).length, listShown: seen($('ffq-list')),
        /* Search shops (step 2 asks no paid search): never in the page at all */
        shops: $('ffq-live-go') ? $('ffq-live-go').textContent : null,
        anyway: seen($('ffq-anyway')) ? $('ffq-anyway').textContent : null,
        brand: seen($('ffq-brand')) && $('ffq-brand').querySelector('a') ? $('ffq-brand').querySelector('a').href : null,
        shop: seen($('ffq-shop')) && $('ffq-shop').querySelector('a') ? $('ffq-shop').querySelector('a').href : null,
        beyond: seen($('ffq-beyond')) ? $('ffq-beyond').textContent : null,
        url: seen($('ffq-url')) ? { go: seen($('ffq-url-go')) ? $('ffq-url-go').textContent : null, note: $('ffq-url-note').textContent } : null,
        clear: seen($('ffq-clear')), value: input.value,
        /* Online stores in the popup, and whether its heading is within the popup's scrolling surface as scrolled */
        live: seen($('ffq-live')),
        liveInView: seen($('ffq-live')) ? (() => { const l = $('ffq-live').getBoundingClientRect(); const sc = $('ffq-scroll').getBoundingClientRect(); return l.top >= sc.top - 1 && l.top + 20 <= sc.bottom + 1; })() : null,
        expanded: input.getAttribute('aria-expanded'), active: input.getAttribute('aria-activedescendant'),
        focus: document.activeElement ? document.activeElement.id : null
      };
    });
    const popupOpen = (page) => page.waitForSelector('#ffq-box:not([hidden]):not([data-state="loading"])[data-state]');
    const chartLookups = (u) => hits.filter((h) => h === `/api/size-recommendation?chart=${encodeURIComponent(u)}`).length;
    /* the page's own smooth scrolling (styles.css: html { scroll-behavior: smooth }) turned off for a test
       that scrolls by script and then measures where things are: a scroll lands at once, so nothing is
       measured mid-way (on a slower machine, the smooth scroll was still under way when measured) */
    const instantScroll = (page) => page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
    /* the search shown again after a link was checked (the link box takes the search's place) */
    const backToSearch = async (page) => {
      await reopenSearch(page);
      if (await page.isHidden('#ffq-input')) await page.click('#ffi-paste-toggle');
      await page.waitForSelector('#ffq-input', { state: 'visible' });
    };

    const WAYS_ON = 'Not in Fynd’s catalog? With the Fynd extension, open the product’s page, press Fynd and choose Send to Find Fit. Or paste the product’s link, or use these words as its name and paste its size chart.';
    await test('step 2, open search: words with matches show Fynd’s matches and, apart from them, the brand’s own site when the words name one and Use “…” anyway; words with none say “No match in Fynd’s catalog”, the ways on said under it; no Search shops, and neither the pause nor focus away and back asks any search', async () => {
      const page = await openPage();
      await hold(page);
      await typeHeld(page, 'uniqlo hoodie');
      let got = await popupNow(page);
      assert.ok(got.open && got.state === 'ready' && got.options >= 2 && got.listShown, JSON.stringify(got));
      assert.deepStrictEqual([got.shops, got.anyway, got.expanded, got.beyond], [null, 'Use “uniqlo hoodie” without a link', 'true', null], JSON.stringify(got));
      assert.strictEqual(got.brand, 'https://www.uniqlo.com/us/en/search?q=uniqlo%20hoodie', 'UNIQLO named: its own site search for the words');
      assert.match(got.status, /^Fynd catalog · \d+ match(es)?$/);
      (await options(page)).forEach(cleanRow);
      await typeHeld(page, '471808');
      got = await popupNow(page);
      /* one match, no brand named: Google Shopping alone under Find & grab link */
      assert.deepStrictEqual([got.options, got.shops, got.anyway, got.brand, got.live, got.shop], [1, null, 'Use “471808” without a link', null, true, 'https://www.google.com/search?udm=28&q=471808'], JSON.stringify(got));
      /* none: the empty line, the list hidden (nothing to choose from), the brand's link, then the ways on and Use … anyway */
      await typeHeld(page, 'patagonia fleece');
      got = await popupNow(page);
      assert.deepStrictEqual([got.open, got.state, got.status, got.options, got.listShown, got.expanded], [true, 'empty', 'No match in Fynd’s catalog', 0, false, 'false'], JSON.stringify(got));
      assert.deepStrictEqual([got.shops, got.anyway, got.beyond], [null, 'Use “patagonia fleece” without a link', WAYS_ON]);
      /* the words name Patagonia: its own site's link (and what it costs: nothing) is all that sits between */
      assert.deepStrictEqual(await page.$eval('#ffq-brand a', (a) => [a.href, a.dataset.kind]), ['https://www.google.com/search?q=site%3Apatagonia.com+patagonia+fleece', 'site']);
      assert.strictEqual(await page.$eval('#ffq-brand a', (a) => a.textContent), 'Search “patagonia fleece” on Patagonia via Googlepatagonia.com Via Google↗', 'Google’s search of its site, said so');
      assert.strictEqual(await page.textContent('#ffq-brand-note'), 'Opens in a new tab and doesn’t use your plan’s live product searches. On the product’s page, press Fynd in Chrome’s toolbar and choose Send to Find Fit — or copy its link there, then come back to paste it.');
      const order = await page.evaluate(() => { const s = document.getElementById('ffq-live').getBoundingClientRect(); const e = document.getElementById('ffq-status').getBoundingClientRect(); const m = document.getElementById('ffq-more').getBoundingClientRect(); return [s.top >= e.bottom - 0.5, m.top >= s.bottom - 0.5, m.top - s.bottom < 24]; });
      assert.deepStrictEqual(order, [true, true, true], 'the ways on directly under the empty line and the brand’s link');
      /* no claim of every shop, and nothing called verified or ready in the popup */
      assert.ok(!/every (retailer|shop|store|product)|whole web|all shops|verified|ready to compare|search(es|ed)? (the )?shops|online stores are searched/i.test(await page.$eval('#ffq-box', (b) => b.innerText)));
      /* the pause, well past PR #174's 400ms: nothing searched */
      await page.clock.runFor(1500);
      await release(page);
      await page.waitForTimeout(600);
      assert.deepStrictEqual(searched(), [], 'the pause asks no search');
      assert.strictEqual((await popupNow(page)).status, 'No match in Fynd’s catalog', 'the catalog line as it was');
      /* away and back, and a pause: nothing */
      await page.evaluate(() => document.activeElement.blur());
      await page.focus('#ffq-input');
      await page.waitForTimeout(700);
      assert.deepStrictEqual(searched(), [], 'focus away and back, and a pause, ask nothing');
      /* one letter: no popup, no actions */
      await page.fill('#ffq-input', 'u');
      await page.waitForTimeout(350);
      got = await popupNow(page);
      assert.deepStrictEqual([got.open, got.shops, got.anyway], [false, null, null]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, open search: Use “…” anyway with Fynd’s matches showing keeps the exact words as the item’s name and opens Paste Size Chart; a chart pasted stays the shopper’s own; nothing looked up for the name; past a reload kept only for the visit, in this tab', async () => {
      const page = await openPage();
      /* pressed before the pause (the clock held) */
      await hold(page);
      await typeHeld(page, 'uniqlo hoodie m');
      assert.ok((await popupNow(page)).options >= 1, 'Fynd’s list has matches for the words');
      assert.strictEqual((await popupNow(page)).anyway, 'Use “uniqlo hoodie m” without a link');
      const before = hits.filter((h) => sizingCall(h) === 'lookup' || sizingCall(h) === 'estimate').length;
      await page.click('#ffq-anyway');
      await release(page);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chart-text', 'the paste box opens, its field focused');
      assert.strictEqual((await popupNow(page)).open, false);
      assert.deepStrictEqual(await page.evaluate(() => { const c = window.FindFitItem.custom(); return [c.query, c.name, c.size, c.url]; }), ['uniqlo hoodie m', 'uniqlo hoodie m', 'M', null]);
      assert.strictEqual(await page.textContent('#ffi-chart-for'), 'For “uniqlo hoodie m”, as you named it — Fynd hasn’t identified this product. Copy the size chart from its product page and paste it here.');
      assert.deepStrictEqual(searched(), [], 'Use … anyway is no search');
      await pasteChart(page, PASTED_GARMENT);
      const got = await pastedNow(page);
      assert.deepStrictEqual([got.name, got.provenance, got.named, got.basis, got.recordId, got.url], ['uniqlo hoodie m', 'paste', NAMED_BY_YOU, 'paste', null, null], JSON.stringify(got));
      assert.ok(/^paste:\d+$/.test(got.identity), got.identity);
      assert.strictEqual(hits.filter((h) => sizingCall(h) === 'lookup' || sizingCall(h) === 'estimate').length, before, 'no lookup or estimate for the name');
      assert.ok(!hits.some((h) => /uniqlo(%20|\+| )hoodie(%20|\+| )m/i.test(h)), 'the name is never sent');
      /* a reload (Back to Find Fit from the fit profile, say): the named item and its chart kept for the visit, in this tab
         only — never on the device; the words it was named by are not searched or looked up again */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await toItem(page);
      await page.waitForFunction(() => window.FindFitItem && window.FindFitItem.state() === 'assisted');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.custom(), window.FindFitItem.product().name, window.FindFitItem.product().provenance, window.FindFitItem.basis(), document.getElementById('ffi-chart-paste').hidden]), [null, 'uniqlo hoodie m', 'paste', 'paste', true]);
      const kept = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage).filter(([k]) => k !== 'fynd:find-fit:item' && k !== 'fynd:find-fit:query')]));
      assert.ok(!/uniqlo hoodie m/i.test(kept), 'nothing stored with the name but the visit’s own item');
      assert.ok(!hits.some((h) => /uniqlo(%20|\+| )hoodie(%20|\+| )m/i.test(h)), 'the name is never sent, after the reload either');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, open search: a product link typed or pasted in the search offers “Check product link: <shop>” and asks nothing while it is edited; pressed, or Enter, it runs the existing link lookup once; a shop’s home page is not taken for a product; Escape keeps the link', async () => {
      const page = await openPage();
      const LINK = 'https://shop.example.com/products/plain-hoodie';
      await page.click('#ffq-input');
      await page.type('#ffq-input', LINK, { delay: 4 });
      await page.waitForTimeout(800);
      let got = await popupNow(page);
      assert.deepStrictEqual([got.open, got.expanded, got.url && got.url.go], [false, 'false', 'Check product link: shop.example.com'], JSON.stringify(got));
      /* edited: still nothing asked */
      await page.press('#ffq-input', 'Backspace');
      await page.type('#ffq-input', 'e');
      await page.waitForTimeout(800);
      assert.deepStrictEqual([chartLookups(LINK), searched().length], [0, 0], 'nothing looked up or searched while typing a link');
      /* Escape closes its popup and keeps the link; back in the field, it is offered again */
      await page.press('#ffq-input', 'Escape');
      got = await popupNow(page);
      assert.deepStrictEqual([got.url, got.value], [null, LINK]);
      await page.click('#ffq-input');
      assert.strictEqual((await popupNow(page)).url.go, 'Check product link: shop.example.com');
      await page.click('#ffq-url-go');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      await page.waitForTimeout(700);
      assert.deepStrictEqual([chartLookups(LINK), searched().length], [1, 0], 'one lookup, through the link box');
      assert.strictEqual(await page.inputValue('#ffi-link'), LINK);
      /* a shop's home page: said, with nothing to press, and Enter asks nothing */
      await backToSearch(page);
      const HOME = 'https://www.shop.example.com/us/en/';
      await page.fill('#ffq-input', HOME);
      got = await popupNow(page);
      assert.deepStrictEqual(got.url, { go: null, note: 'That’s a shop’s home page. Paste the link of the product’s own page.' }, JSON.stringify(got));
      await page.press('#ffq-input', 'Enter');
      await page.waitForTimeout(400);
      assert.strictEqual(chartLookups(HOME), 0);
      /* pasted, then Enter: the same lookup, once */
      const OTHER = 'https://shop.example.com/products/plain-crewneck';
      await page.fill('#ffq-input', OTHER);
      assert.strictEqual((await popupNow(page)).url.go, 'Check product link: shop.example.com');
      assert.strictEqual(chartLookups(OTHER), 0);
      await page.press('#ffq-input', 'Enter');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      await page.waitForTimeout(700);
      assert.deepStrictEqual([chartLookups(OTHER), searched().length], [1, 0]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, open search: Clear (×, “Clear search”) shows only with text; by click or by keyboard it empties the words and closes the popups, focus staying in the field — the garment kept in step 1 and an item already chosen stay as they were', async () => {
      const page = await openPage();
      const step1 = () => page.evaluate(() => [sessionStorage.getItem('fynd:find-fit:reference'), document.getElementById('ff-against-text').textContent, JSON.stringify(window.FindFitReference.choice()), document.getElementById('ff-step-target').hidden]);
      const kept = await step1();
      assert.strictEqual((await popupNow(page)).clear, false, 'no Clear with nothing typed');
      assert.deepStrictEqual(await page.$eval('#ffq-clear', (b) => [b.tagName, b.type, b.getAttribute('aria-label'), Boolean(b.closest('[role="listbox"]')), b.textContent.trim()]), ['BUTTON', 'button', 'Clear search', false, '×']);
      /* the clock held throughout: Clear is pressed before any pause */
      await hold(page);
      await typeHeld(page, 'uniqlo hoodie');
      assert.strictEqual((await popupNow(page)).clear, true);
      await page.click('#ffq-clear');
      let got = await popupNow(page);
      assert.deepStrictEqual([got.value, got.open, got.clear, got.focus, got.expanded], ['', false, false, 'ffq-input', 'false'], JSON.stringify(got));
      assert.deepStrictEqual(await step1(), kept, 'step 1 unchanged');
      /* by keyboard: Tab to Clear (the popup stays open), Enter */
      await typeHeld(page, 'patagonia fleece');
      await page.keyboard.press('Tab');
      got = await popupNow(page);
      assert.deepStrictEqual([got.focus, got.open], ['ffq-clear', true]);
      await page.keyboard.press('Enter');
      got = await popupNow(page);
      assert.deepStrictEqual([got.value, got.open, got.focus], ['', false, 'ffq-input'], JSON.stringify(got));
      /* a link's popup goes too */
      await page.fill('#ffq-input', 'https://shop.example.com/products/plain-hoodie');
      assert.ok((await popupNow(page)).url);
      await page.click('#ffq-clear');
      assert.deepStrictEqual([(await popupNow(page)).url, (await popupNow(page)).value], [null, '']);
      /* an item chosen (picked before the pause, then the clock let go for its lookup and comparison): Change item, then Clear, leaves the item as it was */
      await typeHeld(page, 'uniqlo hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${(await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie')}`);
      await release(page);
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      const item = await page.evaluate(() => [window.FindFitItem.identity(), window.FindFitItem.state()]);
      await page.click('#ffi-edit');
      await page.fill('#ffq-input', 'something else');
      await page.click('#ffq-clear');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.identity(), window.FindFitItem.state()]), item, 'the item chosen is untouched');
      assert.deepStrictEqual(await step1(), kept);
      assert.deepStrictEqual(searched(), []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, open search: a combobox over a listbox of options only — the arrows move aria-activedescendant and aria-selected with focus in the field; Tab reaches Clear, the brand’s own site and Use … anyway with the popup open; Space presses Use … anyway; Escape closes and keeps the words; a click away closes it', async () => {
      const page = await openPage();
      await typeQuery(page, 'uniqlo');
      const aria = await page.evaluate(() => {
        const input = document.getElementById('ffq-input');
        const list = document.getElementById('ffq-list');
        const opts = [...list.children];
        return {
          input: [input.getAttribute('role'), input.getAttribute('aria-controls'), input.getAttribute('aria-autocomplete'), input.getAttribute('aria-expanded')],
          list: [list.getAttribute('role'), list.id],
          opts: opts.map((o, i) => [o.getAttribute('role'), o.id === `ffq-opt-${i}`, o.getAttribute('aria-selected')]),
          inside: list.querySelectorAll('button, a, input, [tabindex]').length,
          actions: ['ffq-anyway'].map((id) => { const b = document.getElementById(id); return [b.tagName, b.type, Boolean(b.closest('[role="listbox"]')), Boolean(b.closest('#ffq-box'))]; }),
          shops: document.getElementById('ffq-live-go')
        };
      });
      assert.deepStrictEqual(aria.input, ['combobox', 'ffq-list', 'list', 'true']);
      assert.deepStrictEqual(aria.list, ['listbox', 'ffq-list']);
      const n = aria.opts.length;
      assert.ok(n >= 3 && aria.opts.every((o) => o[0] === 'option' && o[1] && o[2] === 'false'), JSON.stringify(aria.opts));
      assert.strictEqual(aria.inside, 0, 'nothing focusable inside the listbox');
      assert.deepStrictEqual(aria.actions, [['BUTTON', 'button', false, true]], 'a real button, in the popup, outside the listbox');
      assert.strictEqual(aria.shops, null, 'no Search shops: step 2 asks no paid search');
      const selected = () => page.$$eval('#ffq-list [role="option"]', (os) => os.map((o) => o.getAttribute('aria-selected')).indexOf('true'));
      await page.press('#ffq-input', 'ArrowDown');
      assert.deepStrictEqual([(await popupNow(page)).active, await selected(), (await popupNow(page)).focus], ['ffq-opt-0', 0, 'ffq-input']);
      await page.press('#ffq-input', 'ArrowDown');
      assert.deepStrictEqual([(await popupNow(page)).active, await selected()], ['ffq-opt-1', 1]);
      await page.press('#ffq-input', 'ArrowUp');
      await page.press('#ffq-input', 'ArrowUp');
      assert.deepStrictEqual([(await popupNow(page)).active, await selected()], [`ffq-opt-${n - 1}`, n - 1], 'up from the first wraps to the last');
      /* Escape: closed, the words kept, focus in the field */
      await page.press('#ffq-input', 'Escape');
      let got = await popupNow(page);
      assert.deepStrictEqual([got.open, got.value, got.focus, got.expanded, got.active], [false, 'uniqlo', 'ffq-input', 'false', null]);
      /* back in the field, and a pause well past PR #174's: nothing searched */
      await page.click('#ffq-input');
      await popupOpen(page);
      await page.waitForTimeout(700);
      assert.deepStrictEqual(searched(), [], 'the pause asks no search');
      /* Tab, with the popup open: Clear, UNIQLO's own site search (the words name UNIQLO), Google Shopping, then Use …
         without a link — the popup
         stays open throughout, and nothing tabbed to is inside the listbox */
      assert.strictEqual(await page.isVisible('#ffq-brand a'), true);
      const order = [];
      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press('Tab');
        const at = await page.evaluate(() => { const a = document.activeElement; return [a.id || (a.classList.contains('ffq-shopping') ? 'shopping' : a.classList.contains('ffq-store') ? 'brand' : a.tagName), Boolean(a.closest('[role="listbox"]'))]; });
        order.push(at[0]);
        assert.strictEqual(at[1], false, 'never inside the listbox');
        assert.strictEqual((await popupNow(page)).open, true, `the popup stays open on ${at[0]}`);
      }
      assert.deepStrictEqual(order, ['ffq-clear', 'brand', 'shopping', 'ffq-anyway']);
      await page.keyboard.press('Shift+Tab');
      assert.strictEqual(await page.evaluate(() => document.activeElement.classList.contains('ffq-store')), true);
      /* Escape on the brand's link: closed, the words kept, focus back in the field */
      await page.keyboard.press('Escape');
      got = await popupNow(page);
      assert.deepStrictEqual([got.open, got.value, got.focus], [false, 'uniqlo', 'ffq-input']);
      /* Space on Use … anyway: the paste box, for the words as named */
      await page.click('#ffq-input');
      await popupOpen(page);
      await page.$eval('#ffq-anyway', (b) => b.focus());
      await page.keyboard.press('Space');
      assert.deepStrictEqual([await page.evaluate(() => document.activeElement.id), await page.evaluate(() => window.FindFitItem.custom().name)], ['ffi-chart-text', 'uniqlo']);
      assert.deepStrictEqual(searched(), [], 'still no search');
      /* Tab past the last action leaves the popup: it closes */
      await typeQuery(page, 'uniqlo');
      for (let i = 0; i < 5; i += 1) await page.keyboard.press('Tab');
      await page.waitForTimeout(50);
      assert.strictEqual((await popupNow(page)).open, false, 'focus left the search: closed');
      /* a click away closes it, the words kept */
      await typeQuery(page, 'uniqlo');
      await page.click('#ff-step-target-title');
      await page.waitForTimeout(50);
      got = await popupNow(page);
      assert.deepStrictEqual([got.open, got.value], [false, 'uniqlo']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, open search, the edges: Use “…” anyway over a held record or a body-size guide opens the paste box for the item named (that item gives way, nothing of it pasted); words cleared and typed again ask nothing; Escape on Clear closes the popup', async () => {
      const R = require('../api/_sizing/records');
      const page = await openPage();
      /* a held record shown, Change item, new words, Use … anyway */
      await pasteLink(page, R.byId('zara-00761810-basic-heavyweight-hoodie-us').product.url);
      await page.waitForSelector(HELD);
      await backToSearch(page);
      await typeQuery(page, 'my old hoodie');
      await page.click('#ffq-anyway');
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffi-chart-paste').hidden, document.activeElement.id, document.getElementById('ffi-chart-text').value, window.FindFitItem.custom().name, window.FindFitItem.state()]),
        [false, 'ffi-chart-text', '', 'my old hoodie', 'none'], 'the paste box opens, empty, for the item named');
      /* a body-size guide shown: the same */
      await pasteLink(page, R.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      await backToSearch(page);
      await typeQuery(page, 'another hoodie');
      await page.click('#ffq-anyway');
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffi-chart-paste').hidden, document.getElementById('ffi-chart-text').value, window.FindFitItem.custom().name]), [false, '', 'another hoodie']);
      assert.deepStrictEqual(hits.filter((h) => /compare=1|candidate=1|estimate=1/.test(h)), [], 'nothing compared');
      /* words typed, cleared and typed again, past the pause: no search, and the words as typed now */
      await typeQuery(page, 'patagonia hoodie');
      await page.click('#ffq-clear');
      await typeQuery(page, 'Patagonia Hoodie');
      await page.waitForTimeout(700);
      assert.deepStrictEqual(searched(), [], 'no search, however the words come');
      assert.strictEqual(await page.textContent('#ffq-anyway'), 'Use “Patagonia Hoodie” without a link', 'the words as typed now');
      assert.strictEqual(await page.$eval('#ffq-brand a', (a) => a.href), 'https://www.google.com/search?q=site%3Apatagonia.com+Patagonia+Hoodie');
      /* Escape with focus on Clear */
      await page.click('#ffq-input');
      await page.waitForSelector('#ffq-box:not([hidden]):not([data-state="loading"])[data-state]');
      await page.keyboard.press('Tab');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffq-clear');
      await page.keyboard.press('Escape');
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffq-box').hidden, document.activeElement.id, document.getElementById('ffq-input').value]), [true, 'ffq-input', 'Patagonia Hoodie']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, open search, always under the field: never above it, never over the field or step 1, its edges the field’s; opened with too little room below, the page scrolls just enough to show it whole (the field never under the sticky header); still short, its list is held and scrolls with its actions in view; held again on scroll and on resize without moving the page; a link’s popup the same; on a phone (320, 375 and 560px) it stays in the page’s flow and, drawn past the screen, the page scrolls just enough to show it — never under the header, never back and forth, not at all when it is already in view', async () => {
      const page = await openPage({ width: 1280, height: 800 });
      await instantScroll(page);
      /* where everything is, in view: the popup, the field, step 1's card and header, the actions */
      const geometry = () => page.evaluate(() => {
        const r = (n) => { const b = n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
        const pop = document.getElementById('ffq-box');
        const list = document.getElementById('ffq-list');
        return {
          pop: r(pop), field: r(document.querySelector('#ffq .ffq-control')), input: r(document.getElementById('ffq-input')), header: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom),
          step1: r(document.getElementById('ff-step-reference')), step2Title: r(document.getElementById('ff-step-target-title')),
          shops: document.getElementById('ffq-live-go'), anyway: r(document.getElementById('ffq-anyway')), vh: window.innerHeight, scrollY: Math.round(window.scrollY),
          /* the popup's one scrolling surface (Fynd's catalog, then Online stores) */
          scrolls: list.hidden ? null : (() => { const sc = document.getElementById('ffq-scroll'); return sc.scrollHeight > sc.clientHeight + 1; })(), options: list.querySelectorAll('[role="option"]').length,
          held: pop.style.maxHeight, place: pop.dataset.place || null
        };
      });
      /* under the field, clear of it, of step 1 and of step 2's own title, lined up with the field — and with its actions in view */
      const under = (g, label) => {
        const where = `${label}: ${JSON.stringify(g)}`;
        assert.ok(g.pop.top >= g.field.bottom - 1, `below the field — ${where}`);
        assert.ok(g.pop.top >= g.input.bottom - 1, `never over the search input — ${where}`);
        assert.ok(g.pop.top >= g.step1.bottom && g.pop.top >= g.step2Title.bottom, `never over step 1 or step 2’s title — ${where}`);
        assert.ok(Math.abs(g.pop.left - g.field.left) <= 1 && Math.abs(g.pop.right - g.field.right) <= 1, `its edges the field’s — ${where}`);
        assert.strictEqual(g.place, null, `no side chosen — ${where}`);
        assert.ok(g.field.top >= g.header, `the field clear of the sticky header — ${where}`);
        /* step 2's one action: Use … anyway (no Search shops: step 2 asks no paid search) */
        assert.strictEqual(g.shops, null, `no Search shops — ${where}`);
        assert.ok(g.anyway.top >= g.pop.top && g.anyway.bottom <= g.pop.bottom && g.anyway.bottom <= g.vh && g.anyway.bottom > g.anyway.top, `its action in view, inside the popup — ${where}`);
      };
      /* the page as it is, nothing added: step 2's field sits low, with little page under it — the popup
         used to open above, over step 1. Now under the field, the page scrolled to show it */
      await page.evaluate(() => document.querySelector('#ffq .ffq-control').scrollIntoView({ block: 'end' }));
      const low = await geometry();
      assert.ok(low.vh - low.field.bottom < 440, `the field starts low in view: ${JSON.stringify(low)}`);
      await typeQuery(page, 'hoodie');
      let g = await geometry();
      if (process.env.FYND_SHOTS) await page.screenshot({ path: path.join(process.env.FYND_SHOTS, 'find-fit-step2-popup-low-1280.png') });
      under(g, 'the page as it is');
      assert.ok(g.scrollY > low.scrollY, `the page scrolled to show it — ${JSON.stringify(g)}`);
      assert.ok(g.pop.bottom <= g.vh, `shown whole — ${JSON.stringify(g)}`);

      /* room to put the field anywhere in view: space above the step and below the page (a stand-in for a longer page) */
      await page.keyboard.press('Escape');
      await page.evaluate(() => { document.getElementById('ff-step-target').style.marginTop = '700px'; document.body.style.paddingBottom = '1400px'; });
      /* the field's bottom edge put `fromBottom` px above the viewport's foot — and checked to be there before anything is measured */
      const fieldAt = async (fromBottom) => {
        const off = await page.evaluate((gap) => {
          const bottom = () => document.querySelector('#ffq .ffq-control').getBoundingClientRect().bottom;
          window.scrollBy(0, bottom() - (window.innerHeight - gap));
          return Math.round(bottom() - (window.innerHeight - gap));
        }, fromBottom);
        assert.ok(Math.abs(off) <= 1, `the field reached ${fromBottom}px above the viewport's foot (off by ${off}px)`);
      };
      /* room below: below, the page left where it was, nothing held */
      await fieldAt(600);
      let still = (await geometry()).scrollY;
      await page.click('#ffq-input');
      await popupOpen(page);
      g = await geometry();
      under(g, 'room below');
      assert.deepStrictEqual([g.scrollY, g.held], [still, ''], JSON.stringify(g));
      /* little room below: still below — the page scrolled by just what was missing */
      await page.keyboard.press('Escape');
      await fieldAt(120);
      still = (await geometry()).scrollY;
      await page.click('#ffq-input');
      await popupOpen(page);
      g = await geometry();
      if (process.env.FYND_SHOTS) await page.screenshot({ path: path.join(process.env.FYND_SHOTS, 'find-fit-step2-popup-near-foot-1280.png') });
      under(g, 'little room below');
      assert.ok(g.scrollY > still && g.pop.bottom <= g.vh && g.vh - g.pop.bottom <= 12, `scrolled just enough to show it whole — ${JSON.stringify(g)}`);
      assert.strictEqual(g.held, '', 'shown whole, nothing held');
      /* the shopper scrolls the page up (the wheel over the page, not the popup's own list), the field low again:
         the page stays where they put it; the popup stays under the field, its list held and scrolling */
      await page.mouse.move(40, 120);
      const before = g.scrollY;
      await page.mouse.wheel(0, -200);
      await page.waitForFunction((y) => Math.round(window.scrollY) <= y - 190 && document.getElementById('ffq-box').style.maxHeight !== '', before);
      g = await geometry();
      under(g, 'scrolled up');
      assert.ok(g.scrollY <= before - 190 && g.scrolls && g.options > 0, `the page where the shopper put it, the list held and scrolling — ${JSON.stringify(g)}`);
      /* a short window, the field in the middle: opened, the page scrolls only until the field meets the header,
         and what's still short is held */
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width: 1280, height: 420 });
      await fieldAt(150);
      await page.click('#ffq-input');
      await popupOpen(page);
      g = await geometry();
      under(g, 'short window');
      assert.ok(g.field.top - g.header <= 10, `scrolled until the field met the header, no further — ${JSON.stringify(g)}`);
      assert.ok(g.held !== '' && g.pop.bottom - g.pop.top < 440 && g.scrolls && g.options > 0, `held to the room below, the list scrolling — ${JSON.stringify(g)}`);
      /* resized taller: held again with no reopening, and nothing held once it fits */
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.waitForFunction(() => document.getElementById('ffq-box').style.maxHeight === '');
      under(await geometry(), 'resized');
      /* a link's popup: under the field the same way, shown whole */
      await page.keyboard.press('Escape');
      await fieldAt(30);
      const beforeLink = searched().length;
      assert.strictEqual(beforeLink, 0, 'no words before it were searched either');
      await page.fill('#ffq-input', 'https://shop.example.com/products/plain-hoodie');
      const url = await page.evaluate(() => {
        const b = document.getElementById('ffq-url').getBoundingClientRect();
        const f = document.querySelector('#ffq .ffq-control').getBoundingClientRect();
        return [b.top >= f.bottom - 1, b.top >= 0, b.bottom <= window.innerHeight];
      });
      assert.deepStrictEqual(url, [true, true, true]);
      await page.waitForTimeout(600);
      assert.strictEqual(searched().length, beforeLink, 'a link is never searched in the shops');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* a phone (375, 560 — the widest still laid out as one — and 320px): the popup in the page's flow under the
         field, never held. Drawn with its foot past the screen, the page scrolls by just what's missing, the
         field never under the sticky header and focus kept in it; already in view, nothing moves; and the
         page only ever moves down while the shopper types — never back and forth */
      let stayed = 0;
      let grew = 0;
      for (const vp of [{ width: 375, height: 812 }, { width: 560, height: 800 }, { width: 320, height: 568 }]) {
        const phone = await openPage(vp);
        await instantScroll(phone);
        /* every position the page takes, as it happens */
        await phone.evaluate(() => { window.__ys = []; window.addEventListener('scroll', () => window.__ys.push(Math.round(window.scrollY)), { passive: true }); });
        const look = () => phone.evaluate(() => {
          const r = (n) => { const b = n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
          const pop = document.getElementById('ffq-box');
          const list = document.getElementById('ffq-list');
          const head = document.querySelector('.site-header');
          return {
            pop: r(pop), field: r(document.querySelector('#ffq .ffq-control')), header: Math.round(head.getBoundingClientRect().bottom), sticky: getComputedStyle(head).position,
            step1: r(document.getElementById('ff-step-reference')), shops: document.getElementById('ffq-live-go'), anyway: r(document.getElementById('ffq-anyway')),
            vh: window.innerHeight, scrollY: Math.round(window.scrollY), ys: window.__ys.slice(), position: getComputedStyle(pop).position, held: pop.style.maxHeight,
            focus: document.activeElement && document.activeElement.id, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth,
            options: list.querySelectorAll('[role="option"]').length,
            /* the popup's one scrolling surface (Fynd's catalog, then Online stores) */
            list: list.hidden ? null : (() => { const sc = document.getElementById('ffq-scroll'); return [getComputedStyle(sc).overflowY, sc.scrollHeight > sc.clientHeight + 1]; })()
          };
        });
        /* under the field, clear of step 1 and of the header, whole in view with both actions, focus in the field, no sideways scroll, no jitter */
        const shown = (g, label, whole = true) => {
          const where = `${vp.width}x${vp.height} ${label}: ${JSON.stringify(g)}`;
          assert.deepStrictEqual([g.position, g.held, g.sticky], ['static', '', 'sticky'], `in the page's flow, never held, under a sticky header — ${where}`);
          assert.ok(g.pop.top >= g.field.bottom - 1, `below the field — ${where}`);
          assert.ok(g.pop.top >= g.step1.bottom, `never over step 1 — ${where}`);
          assert.ok(g.field.top >= g.header, `the field clear of the sticky header — ${where}`);
          if (whole) {
            assert.ok(g.pop.top >= g.header && g.pop.bottom <= g.vh, `the popup whole in view — ${where}`);
            /* step 2's one action, Use … anyway, whole in view inside the popup; Search shops is never in the page */
            assert.strictEqual(g.shops, null, `no Search shops — ${where}`);
            assert.ok(g.anyway.top >= g.pop.top && g.anyway.bottom <= g.pop.bottom && g.anyway.bottom <= g.vh && g.anyway.bottom > g.anyway.top, `its action in view, inside the popup — ${where}`);
          }
          assert.strictEqual(g.focus, 'ffq-input', `focus kept in the field — ${where}`);
          assert.ok(g.sw <= g.vw && g.pop.left >= 0 && g.pop.right <= g.vw, `no sideways scroll, the popup fits across — ${where}`);
          g.ys.forEach((y, i) => assert.ok(i === 0 || y >= g.ys[i - 1], `no jitter: the page only ever moved down — ${where}`));
        };
        /* the field's foot put 60px above the screen's foot, the scroll log emptied. Not one move trusted to land:
           the page is scrolled down by whole pixels (never past the spot) and a gap added above step 2 for the
           rest, and the offset left is measured again a frame later and put right, until it reads 0 for three
           frames running — whatever the page's layout does after a move (a reflow, a snapped scroll), the field
           ends where the test means it to be. The page's own scroll anchoring is off meanwhile, as it would undo
           a gap added above what's on the screen */
        const fieldLow = async () => {
          const fix = await phone.evaluate(async () => {
            const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
            const field = () => document.querySelector('#ffq .ffq-control').getBoundingClientRect().bottom;
            const step = document.getElementById('ff-step-target');
            const root = document.documentElement;
            const anchoring = root.style.overflowAnchor;
            root.style.overflowAnchor = 'none';
            step.style.marginTop = '';
            const base = parseFloat(getComputedStyle(step).marginTop) || 0;
            let added = 0;
            window.scrollTo(0, 0);
            const offs = [];
            const until = performance.now() + 3000;
            for (let still = 0; still < 3 && performance.now() < until;) {
              await frame();
              /* > 0: the field above the spot; < 0: below it */
              const off = window.innerHeight - 60 - field();
              offs.push(Math.round(off * 100) / 100);
              if (Math.abs(off) <= 0.1) { still += 1; continue; }
              still = 0;
              if (off > 0) added += off;
              else {
                const less = Math.min(added, -off);
                added -= less;
                if (-off - less > 0.1) window.scrollBy(0, Math.ceil(-off - less));
              }
              step.style.marginTop = added ? `${base + added}px` : '';
            }
            root.style.overflowAnchor = anchoring;
            return { off: window.innerHeight - 60 - field(), offs, added, y: window.scrollY };
          });
          /* the scroll's own event lands a frame later: the log emptied after it */
          await phone.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { window.__ys = []; done(); }))));
          const g = await look();
          assert.ok(Math.abs(fix.off) <= 0.1 && Math.abs(g.vh - 60 - g.field.bottom) <= 1, `the field near the screen's foot: ${JSON.stringify({ fix, g })}`);
          return g.scrollY;
        };
        /* opened low with its first answer: scrolled by just what's missing, the list still scrolling inside it */
        let from = await fieldLow();
        await typeQuery(phone, 'hoodie');
        let g = await look();
        if (process.env.FYND_SHOTS) await phone.screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-step2-popup-phone-low-${vp.width}.png`) });
        shown(g, 'opened low');
        assert.ok(g.scrollY > from && g.vh - g.pop.bottom <= 12, `scrolled by just what was missing — ${JSON.stringify(g)}`);
        assert.ok(g.options > 0 && g.list && g.list[0] === 'auto' && g.list[1], `the list scrolls inside the popup — ${JSON.stringify(g)}`);
        /* typing on with the same answer: nothing moves */
        let at = g.scrollY;
        await phone.evaluate(() => { window.__ys = []; });
        await phone.type('#ffq-input', ' ', { delay: 15 });
        await popupOpen(phone);
        g = await look();
        shown(g, 'typing on');
        assert.deepStrictEqual([g.scrollY, g.ys.filter((y) => y !== at)], [at, []], `nothing moved — ${JSON.stringify(g)}`);
        /* an answer that grows as the shopper types: one row ("nike club hoodie"), then two ("nike club"): scrolled again, by the new row only */
        await phone.keyboard.press('Escape');
        from = await fieldLow();
        await typeQuery(phone, 'nike club hoodie');
        g = await look();
        shown(g, 'one row');
        const one = { y: g.scrollY, h: g.pop.bottom - g.pop.top, options: g.options };
        for (let n = 0; n < ' hoodie'.length; n += 1) await phone.press('#ffq-input', 'Backspace', { delay: 15 });
        await popupOpen(phone);
        await phone.waitForFunction((n) => document.querySelectorAll('#ffq-list [role="option"]').length > n, one.options);
        g = await look();
        shown(g, 'grown');
        /* grown (one more of Fynd's matches): taller, and scrolled again by just enough. The one way it may not grow is
           when its scrolling surface reaches its own cap ("nike club" names Nike, whose own site's row is in the popup
           too) — then the new row scrolls inside it, the popup the same height and the page not moved. At least one of
           these screens must grow (checked after the loop) */
        if (g.pop.bottom - g.pop.top > one.h) {
          assert.ok(g.scrollY > one.y && g.vh - g.pop.bottom <= 12, `scrolled again as it grew, just enough — ${JSON.stringify({ one, g })}`);
          grew += 1;
        } else {
          /* (no taller — shorter, even, when Use “…” without a link wraps onto fewer lines for the shorter words) */
          assert.ok(g.pop.bottom - g.pop.top <= one.h && g.list && g.list[1] && g.scrollY === one.y && g.pop.bottom <= g.vh, `not taller only when at its cap, the new row scrolling inside — ${JSON.stringify({ one, g })}`);
        }
        /* already whole in view (the field high on the screen): opened, the page never moves */
        await phone.keyboard.press('Escape');
        await phone.evaluate(() => {
          const top = document.querySelector('#ffq .ffq-control').getBoundingClientRect().top;
          window.scrollBy(0, top - (document.querySelector('.site-header').getBoundingClientRect().bottom + 24));
        });
        await phone.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { window.__ys = []; done(); }))));
        at = (await look()).scrollY;
        await phone.click('#ffq-input');
        await popupOpen(phone);
        g = await look();
        shown(g, 'already in view');
        /* "nike club" names Nike, so its own site's row is in the popup too: where that makes it taller than the room under the
           field, the page scrolls just enough, as for any popup drawn past the screen; where it fits, nothing moves (and on at
           least one of these screens it fits: checked after the loop) */
        if (g.pop.bottom + (g.scrollY - at) <= g.vh - 8) {
          /* the page where it was, and no position it took anywhere else: a scroll event that lands with the page still
             at the same spot is not a move (as for typing on, above) */
          assert.deepStrictEqual([g.scrollY, g.ys.filter((y) => y !== at)], [at, []], `nothing moved — ${JSON.stringify({ at, g })}`);
          stayed += 1;
        } else {
          /* just enough: by the overflow alone, so the popup's foot ends on the page's 8px edge (find-fit-search.js EDGE) */
          assert.ok(g.scrollY > at && Math.abs(g.vh - 8 - g.pop.bottom) <= 1.5 && g.ys.every((y) => y > at && y <= g.scrollY), `taller than the room: scrolled by its overflow alone — ${JSON.stringify({ at, g })}`);
        }
        assert.deepStrictEqual(phone.errors, []);
        await phone.context().close();
      }
      assert.ok(stayed >= 1, 'on at least one phone screen the popup fitted, and nothing moved');
      assert.ok(grew >= 1, 'on at least one phone screen the popup grew as the shopper typed, and the page followed by just enough');
      /* a phone screen too short for the field and the popup together: scrolled until the field meets the header, no further */
      /* (360px tall: the popup is capped at 72% of the screen, so only a screen this short holds less than it and the field;
         at 460px, without step 2's old Search shops button, it now fits) */
      const short = await openPage({ width: 375, height: 360 });
      await instantScroll(short);
      await short.evaluate(() => { const f = document.querySelector('#ffq .ffq-control').getBoundingClientRect(); window.scrollBy(0, f.bottom - (window.innerHeight - 30)); });
      /* Fynd's matches and Nike's own site: taller than the screen under the header and the field together */
      await typeQuery(short, 'nike hoodie');
      const s = await short.evaluate(() => {
        const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
        const f = document.querySelector('#ffq .ffq-control').getBoundingClientRect();
        const p = document.getElementById('ffq-box').getBoundingClientRect();
        return { header: Math.round(head), field: [Math.round(f.top), Math.round(f.bottom)], pop: Math.round(p.top), popHeight: Math.round(p.height), focus: document.activeElement.id, vh: window.innerHeight };
      });
      /* (6px between the field and the popup, 8px kept clear of the screen's foot: find-fit-search.js GAP and EDGE) */
      assert.ok(s.popHeight > s.vh - s.header - (s.field[1] - s.field[0]) - 6 - 8, `the premise: too tall for the screen under the header with the field — ${JSON.stringify(s)}`);
      assert.ok(s.field[0] >= s.header && s.field[0] - s.header <= 10 && s.pop >= s.field[1] - 1 && s.focus === 'ffq-input', `the field just under the header, the popup under it — ${JSON.stringify(s)}`);
      assert.deepStrictEqual(short.errors, []);
      await short.context().close();
    });

    await test('step 2’s rows tell alike names apart: “nike club” lists FN3859 (a hoodie) and FN3886 (a sweatshirt), each its record’s own photo or the outline when that photo fails, its kind and its own style code — never a record id; a long name shortens and its style code stays whole; at 1280px and 375px, nothing wider than the popup', async () => {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
        /* Nike's own photos (nike-photos.json): the hoodie's answers, the crew's fails to load */
        const page = await openPage(viewport, null, (c) => c.route(/^https:\/\/static\.nike\.com\//, (route) => (/CREW/.test(route.request().url())
          ? route.abort() : route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }))));
        await instantScroll(page);
        await typeQuery(page, 'nike club');
        await page.waitForFunction(() => [...document.querySelectorAll('#ffq-list .ff-suggest-media')].every((m) => m.dataset.media === 'outline' || (m.querySelector('img') && m.querySelector('img').complete)));
        const rows = (await options(page)).filter((o) => o.name === 'Nike Club');
        rows.forEach(cleanRow);
        const by = Object.fromEntries(rows.map((o) => [o.code, o]));
        assert.deepStrictEqual(Object.keys(by).sort(), ['FN3859', 'FN3886'], JSON.stringify(rows));
        assert.deepStrictEqual([by.FN3859.type, by.FN3859.meta, by.FN3859.style, by.FN3859.media], ['Hoodie', 'Men', 'Style FN3859', 'photo'], JSON.stringify(by.FN3859));
        assert.match(by.FN3859.image, /^https:\/\/static\.nike\.com\/.+HOODIE\.png$/);
        assert.deepStrictEqual([by.FN3886.type, by.FN3886.meta, by.FN3886.style, by.FN3886.media, by.FN3886.image], ['Sweatshirt', 'Men', 'Style FN3886', 'outline', null], JSON.stringify(by.FN3886));
        rows.forEach((o) => assert.ok(!/nike-fn|-us\b/i.test(o.text), `never a record id: ${o.text}`));
        /* each row laid out: a 40px tile, the code whole, a chevron, nothing past the popup — then with a name far too long for it */
        const laid = () => page.evaluate(() => {
          const pop = document.getElementById('ffq-box').getBoundingClientRect();
          return [...document.querySelectorAll('#ffq-list .ff-suggest-option')].map((li) => {
            const r = (s) => { const n = li.querySelector(s); const b = n.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), left: b.left, right: b.right, sw: n.scrollWidth, cw: n.clientWidth }; };
            const row = li.getBoundingClientRect();
            return { media: r('.ff-suggest-media'), name: r('.ff-suggest-name'), code: li.querySelector('.ff-suggest-code') ? r('.ff-suggest-code') : null, chevron: r('.ff-suggest-chevron'),
              row: { h: Math.round(row.height), left: row.left, right: row.right }, pop: { left: pop.left, right: pop.right }, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth };
          });
        });
        const check = (all, label) => all.forEach((x) => {
          const where = `${viewport.width}px ${label}: ${JSON.stringify(x)}`;
          assert.deepStrictEqual([x.media.w, x.media.h], [40, 40], `a 40px tile — ${where}`);
          assert.ok(x.row.left >= x.pop.left && x.row.right <= x.pop.right + 0.5 && x.chevron.right <= x.row.right, `inside the popup — ${where}`);
          if (x.code) assert.ok(x.code.sw <= x.code.cw + 1 && x.code.right <= x.chevron.left, `the style code whole, before the chevron — ${where}`);
          assert.ok(x.sw <= x.vw, `no sideways scroll — ${where}`);
        });
        const before = await laid();
        check(before, 'as listed');
        await page.evaluate(() => { document.querySelector('#ffq-list .ff-suggest-option .ff-suggest-name').textContent = 'Club Fleece Oversized Heavyweight Brushed-Back Pullover Hoodie in Washed Charcoal Grey Heather '.repeat(3).trim(); });
        const after = await laid();
        check(after, 'a long name');
        assert.ok(after[0].name.sw > after[0].name.cw, `the long name shortens — ${JSON.stringify(after[0])}`);
        assert.strictEqual(after[0].row.h, before[0].row.h, 'the row keeps its height');
        if (process.env.FYND_SHOTS) await page.screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-step2-rows-nike-${viewport.width}.png`) });
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('step 2, open search, laid out at 1280px and 375px: the popup is opaque and on top of everything under it (the page’s footer included), its list bounded and scrolling, its one action (Use … anyway) pinned at its foot in view, at least 40px tall, no Search shops, and nothing scrolls sideways', async () => {
      for (const [w, h] of [[1280, 800], [375, 812]]) {
        const page = await openPage({ width: w, height: h });
        await instantScroll(page);
        for (const q of ['hoodie', 'patagonia fleece', 'oversized heavyweight brushed fleece pullover hoodie in washed charcoal grey']) {
          await typeQuery(page, q);
          await page.evaluate(() => document.getElementById('ffq-box').scrollIntoView({ block: 'nearest' }));
          const at = await page.evaluate(() => {
            const r = (n) => { const b = n.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height }; };
            const pop = document.getElementById('ffq-box');
            const more = document.getElementById('ffq-more');
            const list = document.getElementById('ffq-list');
            const p = r(pop);
            /* a grid of points over the popup, in view: each is the popup's own */
            const covered = [];
            for (let i = 1; i < 6; i += 1) for (let j = 1; j < 6; j += 1) {
              const x = p.left + ((p.right - p.left) * i) / 6;
              const y = p.top + ((p.bottom - p.top) * j) / 6;
              if (y < 0 || y > window.innerHeight) continue;
              const n = document.elementFromPoint(x, y);
              if (!n || !pop.contains(n)) covered.push([Math.round(x), Math.round(y), n ? `${n.tagName}.${n.className}` : null]);
            }
            /* the popup's one scrolling surface: Fynd's catalog, then Online stores */
            const sc = document.getElementById('ffq-scroll');
            return {
              p, m: r(more), l: list.hidden ? null : r(sc), scroll: list.hidden ? null : [sc.scrollHeight > sc.clientHeight, getComputedStyle(sc).overflowY],
              /* a row squeezed by the list it scrolls in: its own content taller than the row */
              clipped: [...list.querySelectorAll('.ff-suggest-option')].filter((o) => [o, ...o.querySelectorAll('*')].some((c) => c.scrollHeight > c.clientHeight + 1)).map((o) => o.textContent),
              covered, bg: getComputedStyle(pop).backgroundColor, vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth,
              buttons: ['ffq-anyway'].map((id) => r(document.getElementById(id))), shops: document.getElementById('ffq-live-go'), vh: window.innerHeight
            };
          });
          if (process.env.FYND_SHOTS) await page.screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-step2-popup-${q.replace(/\W+/g, '-')}-${w}.png`) });
          const where = `${w}px “${q}”: ${JSON.stringify(at)}`;
          assert.ok(at.sw <= at.vw, `no sideways scroll — ${where}`);
          assert.ok(at.p.left >= 0 && at.p.right <= at.vw + 0.5, `the popup fits across — ${where}`);
          assert.ok(at.p.height <= at.vh, `the popup fits in view — ${where}`);
          assert.ok(at.m.top >= at.p.top && at.m.bottom <= at.p.bottom + 0.5 && at.m.left >= at.p.left - 0.5 && at.m.right <= at.p.right + 0.5, `the actions inside the popup — ${where}`);
          assert.ok(at.m.bottom <= at.vh + 0.5 && at.m.top >= 0, `the actions in view — ${where}`);
          assert.deepStrictEqual(at.covered, [], `nothing over the popup — ${where}`);
          assert.match(at.bg, /^rgb\(/, `an opaque surface — ${where}`);
          assert.strictEqual(at.shops, null, `no Search shops — ${where}`);
          at.buttons.forEach((b) => assert.ok(b.height >= 40 && b.left >= at.p.left - 0.5 && b.right <= at.p.right + 0.5, `40px targets, inside — ${where}`));
          if (at.l) {
            assert.ok(at.l.bottom <= at.m.top + 0.5, `the list ends above the actions — ${where}`);
            assert.deepStrictEqual(at.clipped, [], `no row cut short by the scrolling list — ${where}`);
            assert.strictEqual(at.scroll[1], 'auto', where);
          }
        }
        /* the page's footer never shows through: the popup is drawn over the footnote and footer below it */
        await typeQuery(page, 'hoodie');
        const footer = await page.evaluate(() => {
          const pop = document.getElementById('ffq-box').getBoundingClientRect();
          return ['.ff-footnote', '.site-footer'].map((s) => { const f = document.querySelector(s).getBoundingClientRect(); return f.top < pop.bottom && f.bottom > pop.top ? s : null; }).filter(Boolean);
        });
        if (footer.length) {
          const over = await page.evaluate(() => { const p = document.getElementById('ffq-box').getBoundingClientRect(); const n = document.elementFromPoint(p.left + 20, p.bottom - 8); return Boolean(n && document.getElementById('ffq-box').contains(n)); });
          assert.strictEqual(over, true, `the popup is over ${footer.join(', ')} at ${w}px`);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    console.log('\nstep 2: one popup — Fynd’s catalog, then the brand’s own site — laid out, and the room it is given');

    await test('step 2, both sections laid out at 1280, 1024, 768, 560, 375 and 320px: the popup lined up with the field, under it and clear of step 1, no sideways scroll, its actions in view; laid over the page, step 2’s card goes round it (the footer below it, nothing showing beside its edges) and lets that room go once it closes; on a phone, in the page’s flow', async () => {
      for (const [w, h] of [[1280, 800], [1024, 768], [768, 1024], [560, 800], [375, 812], [320, 640]]) {
        const page = await openPage({ width: w, height: h });
        await instantScroll(page);
        /* "nike hoodie": Fynd's matches, and Nike's own site under them */
        await typeQuery(page, 'nike hoodie');
        /* the pointer off the popup: no row hovered while it is measured */
        await page.mouse.move(0, 0);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const g = await page.evaluate(() => {
          const r = (n) => { const b = n.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
          const pop = document.getElementById('ffq-box');
          const p = r(pop);
          const covered = [];
          for (let i = 1; i < 6; i += 1) for (let j = 1; j < 6; j += 1) {
            const x = p.left + ((p.right - p.left) * i) / 6;
            const y = p.top + ((p.bottom - p.top) * j) / 6;
            if (y < 0 || y > window.innerHeight) continue;
            const n = document.elementFromPoint(x, y);
            if (!n || !pop.contains(n)) covered.push([Math.round(x), Math.round(y)]);
          }
          return { pop: p, field: r(document.querySelector('#ffq .ffq-control')), step1: r(document.getElementById('ff-step-reference')), card: r(document.getElementById('ff-step-target')),
            footer: r(document.querySelector('.site-footer')), more: r(document.getElementById('ffq-more')), live: r(document.getElementById('ffq-live')), header: document.querySelector('.site-header').getBoundingClientRect().bottom,
            position: getComputedStyle(pop).position, vh: window.innerHeight, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, covered,
            options: [...document.querySelectorAll('#ffq-list [role="option"]')].length, rows: document.querySelectorAll('#ffq-brand .ffq-row').length, shops: document.getElementById('ffq-live-go'),
            chevrons: [...pop.querySelectorAll('.ff-suggest-chevron')].map((c) => [c.getBoundingClientRect().width > 0, getComputedStyle(c).borderRightColor]) };
        });
        if (process.env.FYND_SHOTS) await page.screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-step2-unified-${w}.png`) });
        const where = `${w}x${h}: ${JSON.stringify(g)}`;
        assert.ok(Math.abs(g.pop.left - g.field.left) <= 1 && Math.abs(g.pop.right - g.field.right) <= 1, `lined up with the field — ${where}`);
        assert.ok(g.pop.top >= g.field.bottom - 1 && g.pop.top >= g.step1.bottom, `under the field, clear of step 1 — ${where}`);
        assert.ok(g.field.top >= g.header, `the field clear of the sticky header — ${where}`);
        assert.ok(g.sw <= g.vw, `no sideways scroll — ${where}`);
        assert.ok(g.options >= 1 && g.rows === 1 && g.live.left >= g.pop.left && g.live.right <= g.pop.right + 0.5, `both sections, inside the popup — ${where}`);
        assert.strictEqual(g.shops, null, `no Search shops — ${where}`);
        assert.ok(g.more.top >= g.pop.top && g.more.bottom <= g.pop.bottom + 0.5 && g.more.bottom <= g.vh + 0.5 && g.more.top >= g.header, `the actions pinned in it, in view — ${where}`);
        assert.deepStrictEqual(g.covered, [], `nothing over the popup — ${where}`);
        /* a chevron on each of Fynd's matches (the brand's link has its ↗ instead), every one drawn in the muted ink */
        assert.ok(g.chevrons.length === g.options && g.chevrons.every(([seen, ink]) => seen && ink === 'rgb(107, 107, 107)'), `every chevron drawn, in the muted ink — ${where}`);
        if (g.position === 'absolute') {
          assert.ok(g.card.bottom >= g.pop.bottom + 1 && g.footer.top >= g.pop.bottom, `step 2’s card goes round the popup, the footer below it — ${where}`);
          await page.keyboard.press('Escape');
          assert.strictEqual(await page.evaluate(() => document.getElementById('ff-step-target').style.paddingBottom), '', `the card’s room goes once the popup closes — ${w}px`);
        } else {
          assert.ok(w <= 560, `on a phone only — ${where}`);
          assert.strictEqual(await page.evaluate(() => document.getElementById('ff-step-target').style.paddingBottom), '', `in the page’s flow: no room held — ${w}px`);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('step 2, the card’s room for the popup follows its drawn height: a short popup gets just the room it needs; Fynd’s matches and the brand’s own site grow it; fewer matches, or no brand, give room back; closing restores the layout; recalculated on resize; none on a phone — the page never moved, nothing scrolls sideways; near the page’s foot, room is given back only as the shopper scrolls, never pulling the page under them', async () => {
      const page = await openPage({ width: 1280, height: 800 });
      await instantScroll(page);
      /* a longer page (a stand-in), the field high in view: every popup fits under it, so nothing is held or scrolled to */
      await page.evaluate(() => { document.body.style.paddingBottom = '1400px'; });
      /* the popup's own room is measured here: Shop beyond Fynd, under the field for any words, makes the card
         tall enough for a short popup by itself (no room needed, which exact() accepts), so it is left out of this one */
      await page.addStyleTag({ content: '#ffd { display: none !important; }' });
      await page.evaluate(() => { const f = document.querySelector('#ffq .ffq-control').getBoundingClientRect(); window.scrollBy(0, f.top - 110); });
      const before = await page.evaluate(() => {
        const card = document.getElementById('ff-step-target');
        return { base: parseFloat(getComputedStyle(card).paddingBottom), cardBottom: card.getBoundingClientRect().bottom + window.scrollY,
          footerTop: document.querySelector('.site-footer').getBoundingClientRect().top + window.scrollY, scrollY: window.scrollY };
      });
      /* the room now, from the card's and the popup's own boxes */
      const roomNow = () => page.evaluate((base) => {
        const card = document.getElementById('ff-step-target');
        const pop = document.getElementById('ffq-box');
        const cs = getComputedStyle(card);
        const c = card.getBoundingClientRect();
        const p = pop.getBoundingClientRect();
        return { extra: Math.round((parseFloat(cs.paddingBottom) - base) * 10) / 10, inline: card.style.paddingBottom, held: pop.style.maxHeight, open: !pop.hidden,
          height: Math.round(p.height), popBottom: p.bottom, cardInner: c.bottom - parseFloat(cs.borderBottomWidth), scrollY: window.scrollY,
          sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth };
      }, before.base);
      /* exactly the room needed: with room, the popup's foot its padding above the card's edge; with none, the card already reaching past it */
      const exact = (g, label) => {
        const where = `${label}: ${JSON.stringify(g)}`;
        assert.ok(g.open && g.held === '', `open, nothing held — ${where}`);
        if (g.extra > 0) assert.ok(Math.abs(g.cardInner - before.base - g.popBottom) <= 1.5, `room exactly to the popup’s foot — ${where}`);
        else assert.ok(g.cardInner - before.base >= g.popBottom - 1, `no room needed — ${where}`);
        assert.ok(Math.abs(g.scrollY - before.scrollY) <= 1, `the page never moved — ${where}`);
        assert.ok(g.sw <= g.vw, `no sideways scroll — ${where}`);
      };
      /* a short popup: nothing on Fynd's catalog (the clock held: each popup is measured as the test drew it, no pause between) */
      await hold(page);
      await typeHeld(page, 'patagonia fleece');
      const short = await roomNow();
      exact(short, 'short');
      assert.ok(short.extra > 0, `the short popup already reaches past what is under the field: ${JSON.stringify(short)}`);
      /* Fynd's matches: taller, more room */
      await typeHeld(page, 'nike club');
      const local = await roomNow();
      exact(local, 'catalog matches');
      assert.ok(local.height > short.height && local.extra > short.extra, `grew with the matches: ${JSON.stringify([short, local])}`);
      /* fewer: no match, no brand, room given back */
      await typeHeld(page, 'loopback');
      const fewer = await roomNow();
      exact(fewer, 'fewer');
      assert.ok(fewer.extra < local.extra, `room given back: ${JSON.stringify([local, fewer])}`);
      /* a brand named: its own site's row, more room; and gone again with the brand */
      await typeHeld(page, 'zara loopback');
      const branded = await roomNow();
      exact(branded, 'the brand’s row');
      assert.ok(branded.extra > fewer.extra && branded.height > fewer.height, JSON.stringify([fewer, branded]));
      await typeHeld(page, 'loopback');
      const unbranded = await roomNow();
      exact(unbranded, 'the brand’s row gone');
      assert.ok(unbranded.extra < branded.extra, JSON.stringify([branded, unbranded]));
      await release(page);
      /* closed: the layout as it was before any popup */
      await page.keyboard.press('Escape');
      const after = await page.evaluate(() => ({ inline: document.getElementById('ff-step-target').style.paddingBottom, cardBottom: document.getElementById('ff-step-target').getBoundingClientRect().bottom + window.scrollY,
        footerTop: document.querySelector('.site-footer').getBoundingClientRect().top + window.scrollY, scrollY: window.scrollY }));
      assert.deepStrictEqual([after.inline, Math.round(after.cardBottom), Math.round(after.footerTop), Math.round(after.scrollY)], ['', Math.round(before.cardBottom), Math.round(before.footerTop), Math.round(before.scrollY)], JSON.stringify([before, after]));
      /* resized: reopened, narrower and back, the room recalculated each time without reopening */
      const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await page.click('#ffq-input');
      await popupOpen(page);
      for (const width of [1024, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await frames();
        const g = await roomNow();
        const where = `${width}px: ${JSON.stringify(g)}`;
        assert.ok(g.open && g.held === '' && g.sw <= g.vw, where);
        if (g.extra > 0) assert.ok(Math.abs(g.cardInner - before.base - g.popBottom) <= 1.5, `room exactly to the popup’s foot — ${where}`);
        else assert.ok(g.cardInner - before.base >= g.popBottom - 1, `no room needed — ${where}`);
      }
      /* a phone: the popup in the page's flow, no room held */
      await page.setViewportSize({ width: 375, height: 812 });
      await frames();
      assert.deepStrictEqual(await page.evaluate(() => [getComputedStyle(document.getElementById('ffq-box')).position, document.getElementById('ff-step-target').style.paddingBottom, document.documentElement.scrollWidth <= document.documentElement.clientWidth]), ['static', '', true]);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();

      /* near the page's foot (the page as it is, no stand-in length): a tall popup, the page scrolled to its very end, then fewer
         results — the page stays where it is (room given back only as far as the page reaches below the screen); scrolled up,
         the rest goes, and the room is exact again */
      /* tall enough that, at the page's end, the field is still on screen where the shopper types (an input typed in off
         screen is scrolled into view by the browser itself) */
      const foot = await openPage({ width: 1280, height: 900 });
      await instantScroll(foot);
      /* as above: the popup's own room, without Shop beyond Fynd's height under the field */
      await foot.addStyleTag({ content: '#ffd { display: none !important; }' });
      await hold(foot);
      /* Fynd's matches, Nike's own site and Google Shopping: a letter more (below, "nikeq") matches nothing on Fynd's
         catalog and names no brand, and the popup is much shorter */
      await typeHeld(foot, 'hoodie nike');
      await release(foot);
      await popupOpen(foot);
      await foot.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await foot.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const end = await foot.evaluate(() => ({ y: window.scrollY, h: document.documentElement.scrollHeight, pad: document.getElementById('ff-step-target').style.paddingBottom }));
      assert.ok(end.pad !== '', `room held for the tall popup: ${JSON.stringify(end)}`);
      assert.ok(await foot.evaluate(() => document.querySelector('#ffq .ffq-control').getBoundingClientRect().top >= document.querySelector('.site-header').getBoundingClientRect().bottom), 'the field on screen at the page’s end');
      /* other words (a letter more, typed where focus already is: nothing scrolled to the field): the matches and the brand's row go */
      assert.strictEqual(await foot.evaluate(() => document.activeElement.id), 'ffq-input');
      /* the clock held from here: the new words' popup measured as drawn (its frames run by the clock) */
      await hold(foot);
      await foot.keyboard.press('q');
      await foot.clock.runFor(300);
      await popupOpen(foot);
      await foot.clock.runFor(34);
      const kept = await foot.evaluate(() => ({ y: window.scrollY, live: !document.getElementById('ffq-brand').hidden, pad: parseFloat(document.getElementById('ff-step-target').style.paddingBottom) || 0 }));
      assert.deepStrictEqual([Math.round(kept.y), kept.live], [Math.round(end.y), false], `the page not pulled under the shopper: ${JSON.stringify([end, kept])}`);
      /* the shopper scrolls up: the rest given back, the room exact (the scroll's event comes with the browser's next frame;
         the page's own handler then waits on a frame of the held clock, run here) */
      /* (200px: far enough to give room back, near enough that the field — moving down the screen as the page scrolls up —
         still has the no-match popup's height under it: Fynd's line, Google Shopping, the ways on and Use … without a
         link, so it is not held) */
      await foot.evaluate(() => new Promise((done) => { window.addEventListener('scroll', () => done(), { once: true }); window.scrollBy(0, -200); }));
      await foot.clock.runFor(34);
      const up = await foot.evaluate((base) => {
        const card = document.getElementById('ff-step-target');
        const cs = getComputedStyle(card);
        const pop = document.getElementById('ffq-box').getBoundingClientRect();
        return { extra: parseFloat(cs.paddingBottom) - base, gap: card.getBoundingClientRect().bottom - parseFloat(cs.borderBottomWidth) - base - pop.bottom, held: document.getElementById('ffq-box').style.maxHeight };
      }, before.base);
      assert.ok(up.extra + before.base < kept.pad - 1, `room given back as the shopper scrolled: ${JSON.stringify([kept, up])}`);
      assert.ok(up.held === '' && (up.extra > 0 ? Math.abs(up.gap) <= 1.5 : up.gap >= -1), `the room exact once scrolled up: ${JSON.stringify(up)}`);
      await release(foot);
      assert.deepStrictEqual(foot.errors, []);
      await foot.context().close();
    });

    await test('step 2, ordinary clothing words: read by the page’s own reader (no AI), and never asked of any search; a kind is read only where the words say one, never forced from “jacket”, “jeans”, “trousers” or “sweat pullover”; a brand only as named', async () => {
      const page = await openPage();
      const read = await page.evaluate(() => ['vintage washed hoodie', 'linen relaxed trousers', 'oversized boxy tee', 'carhartt detroit jacket', 'uniqlo sweat pullover', 'nike club sweatshirt', 'black straight-leg jeans', 'women’s oversized zip hoodie']
        .map((q) => { const d = window.FyndSuggest.parseDiscovery(q, [{ id: 'nike', name: 'Nike' }, { id: 'uniqlo', name: 'UNIQLO' }, { id: 'carhartt', name: 'Carhartt' }]); return [q, d.type || null, d.brand ? d.brand.name : null]; }));
      assert.deepStrictEqual(read, [['vintage washed hoodie', 'hoodies', null], ['linen relaxed trousers', null, null], ['oversized boxy tee', 'tshirts', null], ['carhartt detroit jacket', null, 'Carhartt'],
        ['uniqlo sweat pullover', null, 'UNIQLO'], ['nike club sweatshirt', 'sweatshirts', 'Nike'], ['black straight-leg jeans', null, null], ['women’s oversized zip hoodie', 'hoodies', null]], JSON.stringify(read));
      /* typed, and past the pause: nothing searched, whatever the words */
      for (const q of ['black straight-leg jeans', 'carhartt detroit jacket', 'women\'s oversized zip hoodie']) {
        await typeQuery(page, q);
        await page.waitForTimeout(600);
      }
      assert.deepStrictEqual([searched(), searchBodies, sourceCalls], [[], [], []], 'no search asked');
      assert.ok(!hits.includes('/api/interpret'), 'the AI interpreter is never asked');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nstep 2: a brand’s own store');

    /* the brand's own-site link in the popup, or null */
    const brandRow = (page) => page.evaluate(() => {
      const l = document.getElementById('ffq-brand');
      const a = l && !l.hidden ? l.querySelector('a') : null;
      if (!a) return null;
      return { href: a.href, target: a.target, rel: a.rel, kind: a.dataset.kind, name: a.querySelector('.ff-suggest-name').textContent, site: a.querySelector('.ffq-row-site').textContent,
        src: a.querySelector('.ffq-row-src').textContent, label: a.getAttribute('aria-label'), note: document.getElementById('ffq-brand-note').textContent, live: !document.getElementById('ffq-live').hidden,
        inList: Boolean(a.closest('[role="listbox"]')) };
    });

    await test('step 2, a brand’s own store: words naming one brand show its own site’s search for the words as typed (or its home page, said as a visit), in a new tab, under Online stores; two brands, or none, show no store; free, and said so', async () => {
      const page = await openPage();
      await hold(page);
      await typeHeld(page, 'super puff');
      let b = await brandRow(page);
      assert.deepStrictEqual([b.href, b.target, b.rel, b.kind, b.name, b.site, b.src, b.live, b.inList],
        ['https://www.aritzia.com/us/en/search?q=super%20puff', '_blank', 'noopener noreferrer', 'search', 'Search “super puff” on Aritzia', 'aritzia.com', 'Official store', true, false], JSON.stringify(b));
      assert.strictEqual(b.label, 'Search “super puff” on Aritzia — aritzia.com, official store (opens in a new tab)');
      assert.strictEqual(b.note, 'Opens in a new tab and doesn’t use your plan’s live product searches. On the product’s page, press Fynd in Chrome’s toolbar and choose Send to Find Fit — or copy its link there, then come back to paste it.');
      for (const [q, href] of [['lululemon align', 'https://shop.lululemon.com/search?Ntt=lululemon%20align'], ['zara blazer', 'https://www.zara.com/us/en/search?searchTerm=zara%20blazer'],
        ['nike tech fleece', 'https://www.nike.com/w?q=nike%20tech%20fleece'], ['quince cashmere', 'https://www.quince.com/search?q=quince%20cashmere'], ['gymshark hoodie', 'https://www.gymshark.com/search?q=gymshark%20hoodie']]) {
        await typeHeld(page, q);
        b = await brandRow(page);
        assert.deepStrictEqual([b && b.href, b && b.kind], [href, 'search'], q);
      }
      await typeHeld(page, 'patagonia fleece');
      b = await brandRow(page);
      assert.deepStrictEqual([b.href, b.kind, b.name, b.src], ['https://www.google.com/search?q=site%3Apatagonia.com+patagonia+fleece', 'site', 'Search “patagonia fleece” on Patagonia via Google', 'Via Google']);
      /* two brands, or none: no store chosen — Google Shopping alone */
      for (const q of ['nike vs adidas', 'zara or h&m blazer', 'black leggings', 'velvet ballgown']) {
        await typeHeld(page, q);
        assert.strictEqual(await brandRow(page), null, q);
        /* no store chosen: Find & grab link holds Google Shopping alone */
        assert.deepStrictEqual(await page.$$eval('#ffq-live a', (as) => as.map((a) => a.href)), [`https://www.google.com/search?${new URLSearchParams([['udm', '28'], ['q', q]])}`], q);
        assert.deepStrictEqual([await page.isVisible('#ffq-anyway'), await page.textContent('#ffq-anyway')], [true, `Use “${q}” without a link`], q);
      }
      /* a pick from Fynd's list puts its own name in the field: no store link for it */
      assert.deepStrictEqual(searched(), [], 'no link asked anything: the clock held, nothing searched');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* Find & grab link's rows as drawn: each link's kind, address, tab and label */
    const launchers = (page) => page.$$eval('#ffq-live a', (as) => as.map((a) => ({ from: a.closest('li').dataset.from, href: a.href, target: a.target, rel: a.rel,
      name: a.querySelector('.ff-suggest-name').textContent, src: a.querySelector('.ffq-row-src').textContent, label: a.getAttribute('aria-label') })));
    const shoppingFor = (q) => `https://www.google.com/search?${new URLSearchParams([['udm', '28'], ['q', q]])}`;

    await test('step 2, Find & grab link: the brand’s own site search (one brand named) and Google Shopping’s search for any words, the words as typed and encoded, each in a new tab; two brands or none get Google Shopping alone, a home page is said as a visit, cleared words take them away — and nothing is searched', async () => {
      const page = await openPage();
      await hold(page);
      await typeHeld(page, 'nike tech fleece');
      let l = await launchers(page);
      assert.deepStrictEqual(l.map((x) => [x.from, x.href, x.target, x.rel, x.name, x.src]), [
        ['brand', 'https://www.nike.com/w?q=nike%20tech%20fleece', '_blank', 'noopener noreferrer', 'Search “nike tech fleece” on Nike', 'Official store'],
        ['shopping', 'https://www.google.com/search?udm=28&q=nike+tech+fleece', '_blank', 'noopener noreferrer', 'Find “nike tech fleece” across stores', 'Google Shopping']
      ], JSON.stringify(l));
      assert.strictEqual(l[1].label, 'Find “nike tech fleece” across stores — google.com, google shopping (opens in a new tab)');
      assert.strictEqual(await page.textContent('#ffq-live-title'), 'Find & grab link');
      /* Fynd's catalog stays first: the catalog's section above Find & grab link, and Use … without a link pinned under both */
      assert.deepStrictEqual(await page.evaluate(() => { const c = document.getElementById('ffq-status').getBoundingClientRect(); const l2 = document.getElementById('ffq-live').getBoundingClientRect(); const m = document.getElementById('ffq-more').getBoundingClientRect(); return [c.bottom <= l2.top + 0.5, l2.bottom <= m.top + 0.5]; }), [true, true]);
      for (const [q, brand] of [['super puff', 'https://www.aritzia.com/us/en/search?q=super%20puff'], ['aritzia super puff', 'https://www.aritzia.com/us/en/search?q=aritzia%20super%20puff'],
        ['lululemon align', 'https://shop.lululemon.com/search?Ntt=lululemon%20align'], ['zara blazer', 'https://www.zara.com/us/en/search?searchTerm=zara%20blazer']]) {
        await typeHeld(page, q);
        l = await launchers(page);
        assert.deepStrictEqual(l.map((x) => [x.from, x.href]), [['brand', brand], ['shopping', shoppingFor(q)]], q);
      }
      /* no confirmed site search: Google limited to the brand's own domain, said via Google; Google Shopping still searches the words */
      await typeHeld(page, 'patagonia fleece');
      l = await launchers(page);
      assert.deepStrictEqual(l.map((x) => [x.from, x.href, x.name]), [['brand', 'https://www.google.com/search?q=site%3Apatagonia.com+patagonia+fleece', 'Search “patagonia fleece” on Patagonia via Google'], ['shopping', shoppingFor('patagonia fleece'), 'Find “patagonia fleece” across stores']]);
      /* two brands, none, everyday words, a brand Fynd doesn't list: Google Shopping alone */
      for (const q of ['nike vs adidas', 'black leggings', 'thigh gap jeans', 'supreme comfort hoodie', 'revolve slip dress']) {
        await typeHeld(page, q);
        l = await launchers(page);
        assert.deepStrictEqual(l.map((x) => [x.from, x.href]), [['shopping', shoppingFor(q)]], q);
      }
      /* special characters and a long query: the whole of it, encoded; the address stays Google Shopping's */
      const odd = 'Levi’s 501 & co #1 / 100% "cotton" ?q=x ' + 'washed '.repeat(20).trim();
      await typeHeld(page, odd);
      l = await launchers(page);
      const u = new URL(l[0].href);
      assert.deepStrictEqual([u.origin, u.pathname, u.searchParams.get('udm'), u.searchParams.get('q'), [...u.searchParams.keys()], u.hash], ['https://www.google.com', '/search', '28', odd, ['udm', 'q'], '']);
      /* a link typed, one letter, or cleared: no launchers */
      await page.fill('#ffq-input', 'https://shop.example.com/products/plain-hoodie');
      await page.waitForSelector('#ffq-url:not([hidden])');
      assert.strictEqual(await page.isHidden('#ffq-live'), true, 'a link: none');
      await typeHeld(page, 'nike tech fleece');
      await page.click('#ffq-clear');
      assert.deepStrictEqual([await page.$$eval('#ffq-live a', (as) => as.length), await page.isHidden('#ffq-live')], [0, true], 'cleared: none');
      await release(page);
      await page.waitForTimeout(500);
      assert.deepStrictEqual([searched(), sourceCalls], [[], []], 'no search asked');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    /* ---------- Shop beyond Fynd: discovery outside Fynd's catalog, and the way back ---------- */
    const Brands = require('../assets/brand-stores.js');
    const discoverNow = (page) => page.evaluate(() => {
      const d = document.getElementById('ffd');
      const a = document.getElementById('ffd-shopping');
      const row = (x) => ({ href: x.href, target: x.target, rel: x.rel, kind: x.dataset.kind, store: x.dataset.store, via: Boolean(x.querySelector('.ffd-via')), label: x.getAttribute('aria-label') });
      return { shown: !d.hidden && d.checkVisibility(), shopping: { href: a.href, target: a.target, rel: a.rel, text: a.textContent.replace(/\s+/g, ' ').trim() },
        stores: [...d.querySelectorAll('#ffd-stores a')].map(row), more: [...d.querySelectorAll('#ffd-more-list a')].map(row),
        moreOpen: document.getElementById('ffd-more').open, moreSum: document.getElementById('ffd-more-sum').textContent,
        /* nothing in it is a product: no photo, price or catalog row */
        products: d.querySelectorAll('img, .ff-suggest-option, [role="option"], .ffi-card, .price').length };
    });
    const QUERY_KEY = 'fynd:find-fit:query';

    await test('Shop beyond Fynd: any words get Google Shopping\u2019s search for exactly them, a few of Fynd\u2019s listed stores that sell that kind of clothing (their confirmed searches, or Google limited to their own domain, said via Google) and the rest folded; every link a safe new tab; no product listed, nothing searched; a link or a pick takes it away', async () => {
      const page = await openPage();
      assert.strictEqual((await discoverNow(page)).shown, false, 'no words: nothing');
      for (const q of ['Men\u2019s oversized black hoodie', 'Women\'s straight-leg jeans', 'Carhartt work jacket', 'White heavyweight T-shirt', 'Relaxed-fit sweatpants',
        'caf\u00e9 cr\u00e8me hoodie \u6771\u4eac', 'Levi\u2019s 501 & co #1 / 100% "cotton" ?q=x&udm=2']) {
        await page.fill('#ffq-input', q);
        const d = await discoverNow(page);
        const want = Brands.discover(q);
        assert.strictEqual(d.shown, true, q);
        /* Google Shopping: its own product search (udm=28) for the whole of the words, encoded; nothing added */
        const u = new URL(d.shopping.href);
        assert.deepStrictEqual([u.origin, u.pathname, [...u.searchParams.keys()], u.searchParams.get('udm'), u.searchParams.get('q'), u.hash, d.shopping.target, d.shopping.rel, d.shopping.text],
          ['https://www.google.com', '/search', ['udm', 'q'], '28', q, '', '_blank', 'noopener noreferrer', `Search Google Shopping for \u201c${q}\u201d \u2197`], q);
        assert.strictEqual(d.shopping.href, shoppingFor(q), q);
        /* the stores: exactly the list's own picks, each its confirmed search or Google limited to its domain */
        assert.deepStrictEqual(d.stores.map((s) => [s.store, s.href, s.kind, s.via]), want.stores.map((s) => [s.id, new URL(s.url).href, s.kind, s.kind === 'site']), q);
        assert.ok(d.stores.length > 0 && d.stores.length <= 6, q);
        assert.deepStrictEqual(d.more.map((s) => s.store), want.more.map((s) => s.id), q);
        assert.deepStrictEqual([d.moreOpen, d.moreSum], [false, `More stores (${want.more.length})`], 'the rest folded');
        for (const s of d.stores.concat(d.more)) {
          assert.deepStrictEqual([s.target, s.rel], ['_blank', 'noopener noreferrer'], s.store);
          const su = new URL(s.href);
          if (s.kind === 'site') assert.deepStrictEqual([su.origin, su.searchParams.get('q')], ['https://www.google.com', `site:${Brands.discover(q).stores.concat(Brands.discover(q).more).find((x) => x.id === s.store).site} ${q.replace(/\s+/g, ' ')}`], s.store);
          else assert.strictEqual(su.origin, new URL(Brands.byId(s.store).search.replace('{q}', 'x')).origin, s.store);
          assert.ok(/\(opens in a new tab\)$/.test(s.label), s.label);
        }
        assert.strictEqual(d.products, 0, 'no product is listed for anything outside Fynd');
      }
      /* a verified store search receives the words; a store without one gets Google's site search */
      await page.fill('#ffq-input', 'Men\u2019s oversized black hoodie');
      const d = await discoverNow(page);
      assert.strictEqual(d.stores.find((s) => s.store === 'nordstrom').href, 'https://www.nordstrom.com/sr?keyword=Men%E2%80%99s%20oversized%20black%20hoodie');
      assert.strictEqual(d.stores.find((s) => s.store === 'amazon').href, 'https://www.google.com/search?q=site%3Aamazon.com+Men%E2%80%99s+oversized+black+hoodie');
      /* a link, one letter, cleared: none */
      await page.fill('#ffq-input', 'https://shop.example.com/products/plain-hoodie');
      assert.strictEqual((await discoverNow(page)).shown, false, 'a link: none');
      await page.fill('#ffq-input', 'h');
      assert.strictEqual((await discoverNow(page)).shown, false, 'one letter: none');
      await page.fill('#ffq-input', 'oversized hoodie');
      await page.click('#ffq-clear');
      assert.strictEqual((await discoverNow(page)).shown, false, 'cleared: none');
      assert.strictEqual(await page.evaluate((k) => sessionStorage.getItem(k), QUERY_KEY), null, 'cleared: the words are let go');
      await page.waitForTimeout(400);
      assert.deepStrictEqual(searched(), [], 'no live product search');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the whole journey: step 1 kept, words typed, Google Shopping opened in a real new tab (no opener) and a store\u2019s product page found there; back in this tab nothing lost; a reload puts the words back; the product link pasted keeps the garment and the words; its chart pasted is compared only with three shared garment measurements \u2014 too few gives no size', async () => {
      const LINK = 'https://shop.example.com/products/oversized-black-hoodie';
      /* the garment owned, with how each measurement was taken (the engine compares only like with like) */
      const MEASURED = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: null, size: 'M', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 },
        methods: { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', shoulderWidth: 'seam-to-seam', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'shoulder-seam-to-cuff' },
        /* its sleeve measured another way too: from the centre back, as many shops' charts measure it */
        alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }] } } };
      /* the item's chart, as copied from its page: chest, length and sleeve each measured as the garment's were */
      const ITEM_CHART = 'Garment measurements (laid flat, cm)\nSize\tChest width\tLength (from high point of shoulder)\tSleeve length (center back to cuff)\nS\t54\t68\t82\nM\t57\t70\t84\nL\t60\t72\t86';
      const page = await openPage(null, null, async (context) => { await context.addInitScript((v) => { try { if (sessionStorage.getItem('fynd:test:seeded')) return; sessionStorage.setItem('fynd:test:seeded', '1'); sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)); } catch (err) { /* none */ } }, MEASURED); await context.route((u) => /^https:\/\/(www\.google\.com|shop\.example\.com)\//.test(String(u)), (route) => {
        const url = route.request().url();
        /* stand-ins for Google Shopping's page and the store's product page: a real navigation, nothing of either fetched */
        if (url.startsWith('https://www.google.com/')) return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>Google Shopping stand-in</title><a id="hit" href="${LINK}">Oversized Black Hoodie</a>` });
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Oversized Black Hoodie</title><h1>Oversized Black Hoodie</h1>' });
      }); });
      const Q = 'Men\u2019s oversized black hoodie';
      const garment = () => page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference'));
      const kept = await garment();
      assert.ok(kept && JSON.parse(kept).type === 'hoodies', 'step 1 kept');
      await page.fill('#ffq-input', Q);
      await page.press('#ffq-input', 'Escape');
      await page.waitForSelector('#ffd:not([hidden])');
      /* opened: a real new tab at Google Shopping's search, with no way back into this one */
      const [tab] = await Promise.all([page.context().waitForEvent('page'), page.click('#ffd-shopping')]);
      await tab.waitForLoadState('domcontentloaded');
      assert.strictEqual(tab.url(), shoppingFor(Q));
      assert.strictEqual(await tab.evaluate(() => window.opener), null, 'noopener: the store tab has no hold on Fynd');
      assert.strictEqual(await tab.evaluate(() => document.referrer), '', 'noreferrer');
      /* the shopper finds the product there */
      await Promise.all([tab.waitForURL(LINK), tab.click('#hit')]);
      assert.strictEqual(new URL(page.url()).pathname, '/index.html', 'this tab never left Fynd');
      /* back to the Fynd tab: everything where it was, and the words kept for the tab before it was left */
      await tab.close();
      await page.bringToFront();
      assert.deepStrictEqual(await page.evaluate((k) => [document.getElementById('ffq-input').value, sessionStorage.getItem(k), !document.getElementById('ff-step-target').hidden], QUERY_KEY), [Q, Q, true]);
      assert.strictEqual(await garment(), kept, 'the garment as it was');
      /* a reload (or the fit profile and back): the words and Shop beyond Fynd put back, nothing searched, the popup shut */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      await toItem(page);
      await page.waitForSelector('#ffd:not([hidden])');
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffq-input').value, document.getElementById('ffq-box').hidden, document.getElementById('ffd-shopping').href]), [Q, true, shoppingFor(Q)]);
      assert.strictEqual(await garment(), kept, 'the garment kept through the reload');
      /* Paste product link: the link box, the existing lookup, once; the garment and the words stay */
      await page.click('#ffd-link');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-link');
      await page.fill('#ffi-link', LINK);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      assert.strictEqual(chartLookups(LINK), 1, 'looked up once');
      assert.deepStrictEqual(await page.evaluate((k) => [document.getElementById('ffq-input').value, sessionStorage.getItem(k)], QUERY_KEY), [Q, Q], 'the words kept');
      assert.strictEqual(await garment(), kept, 'the garment kept');
      /* the product as its link alone says: never Fynd's catalog, never checked */
      const head = await page.textContent('#ffi-head');
      assert.ok(!/Fynd catalog|Fynd Verified|Checked by Fynd/i.test(head), head);
      /* its chart: two garment measurements shared with the garment kept is too few — no size */
      await page.click('#ffi-found .ffi-paste-chart');
      await page.fill('#ffi-chart-text', 'Garment measurements (laid flat, cm)\nSize\tChest width\tLength (from high point of shoulder)\nS\t54\t68\nM\t57\t70\nL\t60\t72');
      await page.click('#ffi-chart-go');
      await page.waitForFunction(() => window.FindFitItem.product() && window.FindFitItem.product().provenance === 'paste');
      /* a link alone names no kind: the shopper says it */
      await page.selectOption('#ffi-type', 'hoodies');
      await page.waitForFunction(() => { const c = document.getElementById('fit-compare'); return !c || c.dataset.verdict !== 'loading'; });
      await page.waitForTimeout(300);
      const few = await page.evaluate(() => { const c = document.getElementById('fit-compare'); return { verdict: c ? c.dataset.verdict : null, pills: document.querySelectorAll('#fit-compare .ff-size-pill, #fit-compare .fit-compare-recommended').length }; });
      assert.ok(few.verdict !== 'recommended' && few.pills === 0, JSON.stringify(few));
      /* three shared, chest among them: compared, a size given — the pasted chart, the shopper's own, never verified */
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      await pasteChart(page, ITEM_CHART);
      /* the kind the link can't say: the shopper's to answer */
      if (await page.isVisible('#ffi-type')) await page.selectOption('#ffi-type', 'hoodies');
      await page.waitForSelector('#fit-result:not([hidden]) #fit-compare[data-verdict]:not([data-verdict="loading"])');
      const shown = await page.evaluate(() => ({ verdict: document.getElementById('fit-compare').dataset.verdict, url: window.FindFitItem.product().url, basis: window.FindFitItem.basis(), text: document.getElementById('fit-result').textContent }));
      assert.deepStrictEqual([shown.verdict, shown.url, shown.basis], ['recommended', LINK, 'paste'], JSON.stringify(shown));
      assert.ok(!/verified by Fynd/i.test(shown.text.replace(/not (yet )?verified by Fynd/ig, '')), 'never said to be verified');
      /* the item, its link and its chart kept for the tab: a reload finds them, not looked up again */
      await page.reload({ waitUntil: 'domcontentloaded' });
      await toItem(page);
      await page.waitForFunction(() => window.FindFitItem && window.FindFitItem.basis() === 'paste');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.product().url, document.getElementById('ffq-input').value]), [LINK, Q]);
      assert.strictEqual(chartLookups(LINK), 1, 'not looked up again');
      assert.deepStrictEqual(searched(), [], 'no live product search anywhere in the journey');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Shop beyond Fynd: Paste size chart takes the words as the item\u2019s name and opens Paste Size Chart (the existing Use \u2026 without a link); a body-only chart is never compared', async () => {
      const page = await openPage();
      await page.fill('#ffq-input', 'heavyweight boxy hoodie');
      await page.press('#ffq-input', 'Escape');
      await page.click('#ffd-chart');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chart-text');
      assert.deepStrictEqual(await page.evaluate(() => { const c = window.FindFitItem.custom(); return [c.name, c.url]; }), ['heavyweight boxy hoodie', null]);
      await pasteChart(page, PASTED_BODY);
      const got = await pastedNow(page);
      assert.deepStrictEqual([got.state, got.ready], ['body-only', false], JSON.stringify(got));
      assert.strictEqual(await page.$$eval('#fit-compare .ff-size-pill, #fit-compare .fit-compare-recommended', (ns) => ns.length), 0, 'no size from a body chart');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('back in the Fynd tab from another tab: the saved fit profile is read again, so a change saved meanwhile is the one this tab uses', async () => {
      const page = await openPage(null, null, null, { step: 1 });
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
      await page.goto(`${ORIGIN}/index.html`);
      await page.waitForFunction(() => window.FindFitReference && window.FindFitReference.savedProfile && window.FindFitReference.savedProfile());
      assert.strictEqual(await page.evaluate(() => window.FindFitReference.savedProfile().measurements.chest), null);
      /* another tab of the shopper's saves a change to the profile */
      const other = await page.context().newPage();
      await other.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
      await other.waitForFunction(() => window.Account && window.Account.fitProfile);
      const saved = await other.evaluate(async () => { const p = window.FitProfileSchema ? window.FitProfileSchema.empty() : null; if (!p) return 'no schema'; p.measurements.unit = 'in'; p.measurements.chest = 40; const r = await window.Account.fitProfile.save(p); return r && r.ok; });
      assert.strictEqual(saved, true, String(saved));
      await other.close();
      /* this tab comes back (hidden, then shown): the profile is read again */
      const reads = () => hits.filter((h) => h === '/api/fit-profile').length;
      const n = reads();
      await page.evaluate(() => {
        let state = 'hidden';
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange'));
        state = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
      });
      /* the profile is null while it is being read again: waited for until the new one is in */
      await page.waitForFunction(() => { const p = window.FindFitReference.savedProfile(); return Boolean(p && p.measurements && p.measurements.chest === 40); });
      assert.ok(reads() > n, 'read again on the way back');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a link being looked up, or Fynd\u2019s checked record, is kept by its link only and looked up again once after a reload; anything but an https product page is never looked up', async () => {
      const LINK = 'https://shop.example.com/products/kept-by-link';
      const page = await openPage();
      for (const bad of ['javascript:alert(1)', 'http://shop.example.com/products/x', 'https://shop.example.com/', 42]) {
        await page.evaluate((u) => sessionStorage.setItem('fynd:find-fit:item', JSON.stringify({ v: 1, state: 'lookup', askedUrl: u, hint: null })), bad);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await toItem(page);
        await page.waitForTimeout(200);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.state()), 'none', String(bad));
        assert.ok(!hits.some((h) => /[?&]chart=/.test(h) && h.includes(encodeURIComponent(String(bad)))), String(bad));
      }
      await page.evaluate((u) => sessionStorage.setItem('fynd:find-fit:item', JSON.stringify({ v: 1, state: 'lookup', askedUrl: u, hint: null })), LINK);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await toItem(page);
      await page.waitForSelector('#ffi-found[data-state="unavailable"]');
      assert.deepStrictEqual([await page.evaluate(() => window.FindFitItem.product().url), chartLookups(LINK)], [LINK, 1], 'looked up again, once');
      /* its answer is kept as any looked-up item: a second reload asks nothing */
      assert.strictEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:item'))).state, 'unavailable');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await toItem(page);
      await page.waitForSelector('#ffi-found[data-state="unavailable"]');
      assert.strictEqual(chartLookups(LINK), 1, 'not looked up a second time');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a reload with words searched in step 2 and no item yet (found in a real browser): step 2 opens again by itself, the garment, the words and Shop beyond Fynd back, no Next pressed, no popup, nothing searched or looked up; with a product imported, the same, the product kept and not looked up again', async () => {
      const page = await openPage();
      const Q = 'men\u2019s oversized black hoodie';
      await page.fill('#ffq-input', Q);
      await page.press('#ffq-input', 'Escape');
      await page.waitForSelector('#ffd:not([hidden])');
      const garment = await page.evaluate(() => sessionStorage.getItem('fynd:find-fit:reference'));
      const asked = () => hits.filter((h) => h === '/api/search' || /[?&](chart|compare)=/.test(h)).length;
      const before = asked();
      /* with an item in hand, the search is folded behind Change item, so Shop beyond Fynd isn't in view */
      const back = async (withItem) => {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
        /* never Next: step 2 is open by itself */
        await page.waitForSelector('#ff-step-target:not([hidden])');
        if (!withItem) await page.waitForSelector('#ffd:not([hidden])');
        return page.evaluate(() => ({ value: document.getElementById('ffq-input').value, popup: !document.getElementById('ffq-box').hidden, next: document.getElementById('ff-next-step').hidden,
          garment: sessionStorage.getItem('fynd:find-fit:reference'), shopping: document.getElementById('ffd-shopping').href, against: document.getElementById('ff-against-text').textContent }));
      };
      let got = await back();
      assert.deepStrictEqual([got.value, got.popup, got.next, got.garment, got.shopping], [Q, false, true, garment, shoppingFor(Q)], JSON.stringify(got));
      assert.ok(/Size M/.test(got.against), got.against);
      await page.waitForTimeout(400);
      assert.strictEqual(await page.isHidden('#ffq-box'), true, 'the popup stays shut after the step opens');
      assert.strictEqual(asked(), before, 'nothing searched, looked up or compared by the reload');
      /* with a product imported from outside: the same, and the product kept */
      const LINK = 'https://shop.example.com/products/plain-hoodie';
      await page.click('#ffd-link');
      await page.fill('#ffi-link', LINK);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      assert.strictEqual(chartLookups(LINK), 1);
      got = await back(true);
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      assert.deepStrictEqual([got.value, got.garment, await page.evaluate(() => window.FindFitItem.product().url)], [Q, garment, LINK]);
      assert.strictEqual(chartLookups(LINK), 1, 'the product not looked up again');
      assert.deepStrictEqual(searched(), [], 'no live product search');
      /* the words emptied, then a reload: nothing to bring step 2 back for, so step 1 and Next, as before */
      await page.evaluate(() => { sessionStorage.removeItem('fynd:find-fit:query'); sessionStorage.removeItem('fynd:find-fit:item'); });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      await page.waitForSelector('#ff-next:not([disabled])');
      await page.waitForTimeout(300);
      assert.strictEqual(await page.isHidden('#ff-step-target'), true, 'no words, no item: step 1, with Next');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a real Gap product link (browse/product.do?pid=…) is never named “Product Do” (found in a real browser): “Product from gap.com”, Gap as the shop, the link itself kept as the store page', async () => {
      const page = await openPage();
      for (const LINK of ['https://www.gap.com/browse/product.do?pid=821270242&vid=REGULAR', 'https://www.gap.com/browse/product.do?pid=821270242&vid=REGULAR&searchText=men%27s%20oversized%20black%20hoodie']) {
        await pasteLink(page, LINK);
        await page.waitForSelector('#ffi-head .ffi-name');
        const head = await idOf(page);
        assert.strictEqual(head.name, 'Product from gap.com', JSON.stringify(head));
        assert.ok(!/Product Do|Browse/.test(await page.textContent('#ffi-head')), await page.textContent('#ffi-head'));
        assert.ok(/Gap/.test(head.meta || ''), JSON.stringify(head));
        /* the link itself, as the server cleaned it (spaces in its query written as +) */
        const same = (u) => decodeURIComponent(String(u).replace(/\+/g, ' '));
        assert.deepStrictEqual(head.store && [same(head.store[0]), head.store[1]], [same(LINK), '_blank']);
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.product().url), LINK);
      }
      /* a readable slug still names the product, its tracking parameters left out of the name */
      const SLUG = 'https://shop.example.com/products/heavyweight-oversized-hoodie-black?utm_source=google&gclid=abc123';
      await pasteLink(page, SLUG);
      await page.waitForSelector('#ffi-head .ffi-name');
      assert.strictEqual((await idOf(page)).name, 'Heavyweight Oversized Hoodie Black');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, Paste copied link: a launcher pressed and the page left and come back shows the pill — never the clipboard read by a tab coming back; pressed, the clipboard read once and a product link taken through the existing lookup once; empty, not a link, a home page or refused each said, the page kept; dismissed it stays away for that return; the popup not reopened, focus not taken', async () => {
      /* the page's clipboard, stood in for (nothing on this machine's is read): its text, and every read */
      const page = await openPage(null, null, (context) => context.addInitScript(() => {
        window.__clip = { text: '', deny: false, reads: 0 };
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => { window.__clip.reads += 1; if (window.__clip.deny) throw new DOMException('Read permission denied.', 'NotAllowedError'); return window.__clip.text; } } });
        /* a launcher's own tab is not opened here: its click still reaches the page */
        document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[target="_blank"]')) e.preventDefault(); }, true);
      }));
      const reads = () => page.evaluate(() => window.__clip.reads);
      const clipText = (t) => page.evaluate((v) => { window.__clip.text = v; }, t);
      /* the shopper leaves for the tab opened, then comes back: the window's blur and focus, and the page hidden then shown */
      const awayAndBack = () => page.evaluate(() => {
        let state = 'visible';
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        window.dispatchEvent(new Event('blur'));
        state = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        state = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      const pill = () => page.evaluate(() => ({ shown: !document.getElementById('ffq-clip').hidden, go: !document.getElementById('ffq-clip-go').hidden, said: document.getElementById('ffq-clip-status').textContent }));
      const LINK = 'https://shop.example.com/products/plain-hoodie';
      await typeQuery(page, 'nike tech fleece');
      /* away and back with no launcher pressed: nothing offered, nothing read */
      await awayAndBack();
      assert.deepStrictEqual([(await pill()).shown, await reads()], [false, 0]);
      /* Google Shopping pressed: the popup has done its part and closes, focus kept in the field; then away and back: the
         pill, the clipboard still unread, the popup not reopened, focus where it was */
      await page.click('#ffq-shop a');
      await page.waitForFunction(() => document.getElementById('ffq-box').hidden);
      assert.strictEqual((await pill()).shown, false, 'not before the page is left');
      const before = await page.evaluate(() => [document.activeElement.id, document.getElementById('ffq-box').hidden]);
      assert.deepStrictEqual(before, ['ffq-input', true]);
      await awayAndBack();
      await page.waitForTimeout(100);
      assert.deepStrictEqual([await pill(), await reads()], [{ shown: true, go: true, said: '' }, 0], 'shown, the clipboard unread');
      assert.deepStrictEqual(await page.evaluate(() => [document.activeElement.id, document.getElementById('ffq-box').hidden]), before, 'focus and the popup as they were: not reopened');
      /* more comings and goings: still unread */
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
      assert.strictEqual(await reads(), 0, 'never read by a tab coming back');
      assert.deepStrictEqual(await page.$eval('#ffq-clip-go', (b) => [b.tagName, b.type, b.textContent]), ['BUTTON', 'button', 'Paste copied link']);
      assert.strictEqual(await page.getAttribute('#ffq-clip-close', 'aria-label'), 'Dismiss Paste copied link');
      assert.strictEqual(await page.getAttribute('#ffq-clip-status', 'role'), 'status');
      /* pressed with nothing, text, a script, a file, a home page: each read once, said, nothing looked up, the pill kept */
      for (const [text, said] of [['', /^Nothing copied yet/], ['a cosy hoodie', /^That isn’t a product link/], ['javascript:alert(1)', /^That isn’t a product link/], ['data:text/html,hi', /^That isn’t a product link/],
        ['file:///etc/passwd', /^That isn’t a product link/], ['https://', /^That isn’t a product link/], ['https://shop.example.com/', /^That’s a shop’s home page/]]) {
        const n = await reads();
        await clipText(text);
        await page.click('#ffq-clip-go');
        await page.waitForFunction(() => document.getElementById('ffq-clip-status').textContent !== '');
        const p = await pill();
        assert.ok(p.shown && said.test(p.said) && (await reads()) === n + 1, JSON.stringify([text, p]));
        await page.evaluate(() => { document.getElementById('ffq-clip-status').textContent = ''; });
      }
      assert.deepStrictEqual(hits.filter((h) => /[?&]chart=/.test(h)), [], 'no link looked up for any of it');
      /* a product link copied, with spaces around it: read once, taken once by the existing lookup, the pill gone */
      await clipText(`  ${LINK}\n`);
      const n = await reads();
      await page.click('#ffq-clip-go');
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      assert.deepStrictEqual([await reads(), chartLookups(LINK), (await pill()).shown], [n + 1, 1, false]);
      /* the existing lookup's own answer and fallback: the shop's page, and Paste Size Chart first */
      assert.strictEqual(await page.getAttribute('#ffi-head .ffi-store', 'href'), LINK);
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => b.textContent)), ['Paste its size chart']);
      /* the words searched stay, and the search with them: the link is never kept as the words, and no link box is opened for it */
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffq-input').value, document.getElementById('ffi-paste').hidden, document.getElementById('ffq').hidden, document.getElementById('ffi-link').value]),
        ['nike tech fleece', true, false, LINK], 'the words kept, the search not swapped for the link box');
      /* Change item: back in the search, its words and their store links whole, nothing looked up again */
      await page.click('#ffi-edit');
      await popupOpen(page);
      const back = await page.evaluate(() => ({ focus: document.activeElement.id, value: document.getElementById('ffq-input').value, brand: (document.querySelector('#ffq-brand a') || {}).href || null, shop: (document.querySelector('#ffq-shop a') || {}).href || null }));
      assert.deepStrictEqual(back, { focus: 'ffq-input', value: 'nike tech fleece', brand: 'https://www.nike.com/w?q=nike%20tech%20fleece', shop: 'https://www.google.com/search?udm=28&q=nike+tech+fleece' });
      assert.strictEqual(chartLookups(LINK), 1, 'Change item looks nothing up');
      /* another product, without retyping the words: a launcher again, back, Paste copied link — one lookup for it, none again for the first */
      const NEXT = 'https://shop.example.com/products/zip-hoodie';
      await page.click('#ffq-shop a');
      await page.waitForFunction(() => document.getElementById('ffq-box').hidden);
      await awayAndBack();
      assert.strictEqual((await pill()).shown, true, 'offered again after the next launch');
      await clipText(NEXT);
      await page.click('#ffq-clip-go');
      await page.waitForFunction((u) => {
        const a = document.querySelector('#ffi-head .ffi-store');
        return a && a.href === u && document.querySelector('#ffi-found[data-state="unavailable"] .ffi-card');
      }, NEXT);
      assert.deepStrictEqual([chartLookups(NEXT), chartLookups(LINK), (await pill()).shown, await page.inputValue('#ffq-input')], [1, 1, false, 'nike tech fleece']);
      /* dismissed: gone for that return, however often the page comes back; another launcher press and return offers it again */
      await reopenSearch(page);
      await backToSearch(page);
      await typeQuery(page, 'zara blazer');
      await page.click('#ffq-brand a');
      await awayAndBack();
      assert.strictEqual((await pill()).shown, true);
      await page.click('#ffq-clip-close');
      assert.strictEqual((await pill()).shown, false);
      await awayAndBack();
      await awayAndBack();
      assert.strictEqual((await pill()).shown, false, 'dismissed: not shown again for that return');
      await page.click('#ffq-input');
      await popupOpen(page);
      await page.click('#ffq-shop a');
      await awayAndBack();
      assert.strictEqual((await pill()).shown, true, 'a new launch: offered again');
      /* Clear: the item's words gone, and the pill with them */
      await page.click('#ffq-clear');
      assert.strictEqual((await pill()).shown, false, 'cleared');
      /* refused: said once, the pill's button gone, and never offered again on this page */
      await typeQuery(page, 'zara blazer');
      await page.click('#ffq-shop a');
      await awayAndBack();
      await page.evaluate(() => { window.__clip.deny = true; });
      const m = await reads();
      await page.click('#ffq-clip-go');
      await page.waitForFunction(() => document.getElementById('ffq-clip-status').textContent !== '');
      assert.deepStrictEqual([await pill(), await reads()], [{ shown: true, go: false, said: 'Clipboard unavailable — paste the product link into the field instead.' }, m + 1]);
      await page.click('#ffq-clip-close');
      await page.click('#ffq-input');
      await popupOpen(page);
      await page.click('#ffq-shop a');
      await awayAndBack();
      assert.deepStrictEqual([(await pill()).shown, await reads()], [false, m + 1], 'refused: not asked again');
      /* the field itself still takes a link pasted or typed: Check product link, the same lookup */
      const OTHER = 'https://shop.example.com/products/other-hoodie';
      await page.fill('#ffq-input', OTHER);
      await page.press('#ffq-input', 'Enter');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      assert.strictEqual(chartLookups(OTHER), 1);
      /* a link that was the field's own text, as before: the field emptied, the link in the link box */
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ffq-input').value, document.getElementById('ffi-paste').hidden, document.getElementById('ffi-link').value]), ['', false, OTHER], 'the field’s own link goes to the link box');
      assert.deepStrictEqual([searched(), sourceCalls], [[], []], 'no search asked');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2, Paste copied link where the browser gives no clipboard: said, nothing else happens, and the field still takes the link; at 320px the launchers and Use … without a link are never cut short, and the pill and its line fit, 40px targets, nothing sideways', async () => {
      const page = await openPage({ width: 320, height: 640 }, null, (context) => context.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
        document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[target="_blank"]')) e.preventDefault(); }, true);
      }));
      await typeQuery(page, 'black leggings');
      /* at 320px, each launcher's label and Use … without a link wrap rather than lose the words that say what they do */
      await typeQuery(page, 'nike tech fleece');
      const cut = await page.$$eval('#ffq-live .ff-suggest-name, #ffq-anyway .ffq-say', (ns) => ns.map((n) => [n.textContent, n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1]));
      assert.deepStrictEqual(cut, [['Search “nike tech fleece” on Nike', false], ['Find “nike tech fleece” across stores', false], ['Use “nike tech fleece” without a link', false]], JSON.stringify(cut));
      await page.click('#ffq-shop a');
      await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
      await page.click('#ffq-clip-go');
      assert.strictEqual(await page.textContent('#ffq-clip-status'), 'Clipboard unavailable — paste the product link into the field instead.');
      assert.deepStrictEqual(hits.filter((h) => /[?&]chart=/.test(h)), [], 'no link looked up');
      const box = await page.evaluate(() => {
        const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { left: b.left, right: b.right, height: b.height, width: b.width }; };
        return { go: r('ffq-clip-go'), close: r('ffq-clip-close'), said: r('ffq-clip-status'), field: r('ffq-field'), sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth };
      });
      assert.ok(box.sw <= box.vw && box.go.height >= 40 && box.close.height >= 40 && box.close.width >= 40 && box.said.right <= box.field.right + 0.5 && box.go.left >= box.field.left - 0.5, JSON.stringify(box));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 2 never asks a paid product search — with a paid source connected, for branded, unbranded, two-brand and unknown words, by the pause, Enter, Escape and reopening, focus away and back, Clear and typing again, or a pick from Fynd’s list: /api/search is never requested, the source never asked, the plan’s meter never read or charged', async () => {
      const usage = require('../api/_usage');
      const { SEARCHES } = require('../api/_plans');
      const metered = [];
      const realCheck = usage.check;
      const realRecord = usage.record;
      usage.check = async (...a) => { if (a[2] === SEARCHES) metered.push(['check', a[2]]); return realCheck(...a); };
      usage.record = async (...a) => { if (a[2] === SEARCHES) metered.push(['record', a[2]]); return realRecord(...a); };
      try {
        assert.strictEqual(standin.configured(), true, 'a paid source is connected here');
        const page = await openPage();
        /* the page's own requests to /api/search, whatever answers them */
        const asked = [];
        page.on('request', (r) => { if (/\/api\/search(\?|$)/.test(new URL(r.url()).pathname)) asked.push(r.postData()); });
        for (const q of ['patagonia fleece', 'zara blazer', 'black leggings', 'nike vs adidas', 'velvet ballgown', 'supreme comfort hoodie']) {
          await typeQuery(page, q);
          /* the pause, well past PR #174's 400ms */
          await page.waitForTimeout(700);
          await page.press('#ffq-input', 'Enter');
          await page.waitForTimeout(150);
          await page.press('#ffq-input', 'Escape');
          await page.click('#ffq-input');
          await popupOpen(page);
          await page.waitForTimeout(500);
          await page.evaluate(() => document.activeElement.blur());
          await page.focus('#ffq-input');
          await page.waitForTimeout(500);
          assert.strictEqual(await page.$('#ffq-live-go'), null, q);
        }
        /* Clear, the same words again in another case */
        await page.click('#ffq-clear');
        await typeQuery(page, 'Patagonia FLEECE');
        await page.waitForTimeout(700);
        /* a pick from Fynd's list by Enter: the existing link lookup, not a search */
        await typeQuery(page, 'uniqlo hoodie');
        await page.press('#ffq-input', 'ArrowDown');
        await page.press('#ffq-input', 'Enter');
        await page.waitForFunction(() => document.getElementById('ffq-box').hidden);
        await page.waitForTimeout(500);
        assert.ok(hits.some((h) => sizingCall(h) === 'lookup'), 'the pick ran the existing lookup');
        assert.deepStrictEqual([asked, searched(), searchBodies, sourceCalls, metered], [[], [], [], [], []], 'no paid search, asked, answered or metered');
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      } finally {
        usage.check = realCheck;
        usage.record = realRecord;
      }
    });

    await test('step 2’s search left the paid search to other pages: /api/search still answers and meters a search asked of it directly, as the Search page and step 01 ask it', async () => {
      hits.length = 0;
      const res = await fetch(`${ORIGIN}/api/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intent: { keywords: ['patagonia', 'hoodie'] }, limit: 4 }) });
      const body = await res.json();
      assert.strictEqual(res.status, 200, JSON.stringify(body));
      assert.ok(Array.isArray(body.products) && body.products.length >= 1, JSON.stringify(body));
      assert.ok(body.usage && typeof body.usage.remaining === 'number', 'metered as before');
      assert.ok(sourceCalls.length >= 1, 'the source was asked');
    });

    console.log('\nstep 1: every product Fynd holds a record of, and a body-size guide shown, never used as the garment');

    const records = require('../api/_sizing/records');
    const bodyGuide = require('../api/_sizing/body-guide');
    const recordOf = (code) => records.all().find((r) => r.product.code === code);
    const ownOptions = (page) => rowsIn(page, '#ffr-suggest');
    const ownSearch = async (page, text) => {
      await page.fill('#ffr-search', '');
      await page.type('#ffr-search', text, { delay: 10 });
      await page.waitForSelector('#ffr-suggest-box:not([hidden]):not([data-state="loading"])[data-state]');
      return ownOptions(page);
    };
    /* the body-size guide in step 1, shown under the sizes: whether it is folded (a toggle) and its
       table in view, its title, what it measures, its unit filter, its source and date, its sizes
       across and its rows down (every row, and which are shown), and the column marked as chosen */
    const guideShown = (page) => page.evaluate(() => {
      const g = document.getElementById('ffr-guide');
      if (!g) return null;
      const q = (s) => (g.querySelector(s) ? g.querySelector(s).textContent : null);
      const table = g.querySelector('table');
      return {
        folded: g.tagName === 'DETAILS' || Boolean(g.querySelector('summary')),
        visible: Boolean(table && table.getClientRects().length && getComputedStyle(table).visibility === 'visible'),
        measures: g.dataset.measures,
        sourceLine: q('.ffr-guide-source'),
        marked: [...new Set([...g.querySelectorAll('.is-chosen')].map((n) => n.dataset.size))],
        markedCells: g.querySelectorAll('.is-chosen').length,
        headPressed: [...g.querySelectorAll('thead .ffr-guide-size[aria-pressed="true"]')].map((b) => b.dataset.size),
        title: q('.ffr-guide-title'),
        kind: q('.ffr-guide-kind'),
        unitText: q('.ffr-guide-unit'),
        units: [...g.querySelectorAll('.ffr-guide-unit-btn')].map((b) => [b.dataset.unit, b.getAttribute('aria-pressed')]),
        source: (g.querySelector('.ffr-guide-source a') || {}).href || null,
        head: [...g.querySelectorAll('thead th')].map((t) => t.textContent),
        rows: [...g.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent)),
        shown: [...g.querySelectorAll('tbody tr')].filter((tr) => !tr.hidden).map((tr) => tr.firstChild.textContent)
      };
    });
    /* the product's header: its name, brand and code, and its photo or its kind's outline */
    const headerShown = (page) => page.evaluate(() => {
      const h = document.getElementById('ffr-product-head');
      if (!h) return null;
      const img = h.querySelector('.ffr-product-media img');
      const outline = h.querySelector('.ffr-product-outline');
      return { name: h.querySelector('.ffr-product-name').textContent, meta: (h.querySelector('.ffr-product-meta') || {}).textContent || null,
        media: h.querySelector('.ffr-product-media').dataset.media, image: img ? img.getAttribute('src') : null, outline: outline ? outline.dataset.kind : null,
        change: Boolean(document.getElementById('ffr-change')) };
    });
    /* the guide's own unit of each heading ("(in)", "(cm)"), as body-guide.js requires every measurement heading to say */
    const unitOfHeading = (h) => ((/\((in|cm)\)$/.exec(h) || [])[1] || null);
    const pillsShown = (page) => page.$$eval('#ffr-pick .ffr-size-pill', (bs) => bs.map((b) => [b.dataset.size, b.disabled, b.getAttribute('aria-pressed')]));
    const measuresNow = (page) => page.$$eval('#ffr-manual input[data-measure]', (ns) => ns.map((n) => n.value));
    /* what of the garment's own measurement fields is in view: the hand-entry area, the unit choice, the cue,
       the chest box, the sleeve construction and the brand details — and Use, and the link to enter by hand */
    const fieldsShown = (page) => page.evaluate(() => {
      const seen = (sel) => { const n = document.querySelector(sel); return Boolean(n && n.getClientRects().length && !n.closest('[hidden]')); };
      return { area: seen('#ffr-manual-area'), units: seen('#ff-units-strip'), cue: seen('#ffr-manual .ffr-cue'), chest: seen('#ffr-m-chestWidth'),
        construction: seen('#ffr-construction'), details: seen('#ffr-details'), use: seen('#ffr-use'), link: seen('#ffr-manual-link') };
    });
    const FIELDS_FOLDED = { area: false, units: false, cue: false, chest: false, construction: false, details: false, use: true, link: false };
    const FIELDS_OPEN = { area: true, units: true, cue: true, chest: true, construction: true, details: true, use: true, link: false };

    await test('step 1’s search finds every product Fynd holds a record of — Nike and Carhartt as well as UNIQLO — by brand, name or code, every word matched, nothing approximate; each row its name and brand · category · line, what Fynd holds of it carried unseen', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      const searched = searchBodies.length;
      const codes = async (q) => (await ownSearch(page, q)).map((o) => o.code).sort();
      assert.deepStrictEqual(await codes('nike'), ['FN3859', 'FN3886', 'IH1121']);
      assert.deepStrictEqual(await codes('Nike Club'), ['FN3859', 'FN3886']);
      assert.deepStrictEqual(await codes('FN3859'), ['FN3859']);
      assert.deepStrictEqual(await codes('carhartt'), ['K121', 'K124']);
      assert.deepStrictEqual(await codes('Carhartt Marquette'), ['K121', 'K124']);
      assert.deepStrictEqual(await codes('K121'), ['K121']);
      assert.deepStrictEqual(await codes('Nike Club hoodie'), ['FN3859'], 'every word matched');
      /* body-size guide only: known apart from measurements Fynd holds, though not said in the row */
      const nike = await ownSearch(page, 'FN3859');
      assert.deepStrictEqual(nike.map((o) => [o.name, o.readiness]), [['Nike Club', 'body-only']]);
      assert.match(nike[0].meta, /^Nike/);
      nike.forEach(cleanRow);
      const carhartt = await ownSearch(page, 'K121');
      assert.deepStrictEqual(carhartt.map((o) => o.readiness), ['body-only']);
      carhartt.forEach(cleanRow);
      /* UNIQLO still found as before: published, unapproved garment measurements, known as such */
      const uq = await ownSearch(page, 'uniqlo hoodie');
      assert.ok(uq.some((o) => o.code === 'E475378-000' && o.readiness === 'unverified'), JSON.stringify(uq));
      uq.forEach(cleanRow);
      assert.ok(uq.every((o) => o.readiness !== 'verified' && o.readiness !== 'body-only'), JSON.stringify(uq));
      /* nothing close offered for words no record holds */
      assert.deepStrictEqual(await ownSearch(page, 'nike zzzz'), []);
      assert.match(await page.textContent('#ffr-suggest-status'), /^No match in Fynd’s catalog\./);
      /* the list is Fynd's own: no live search spent */
      assert.strictEqual(searchBodies.length, searched, 'no live search');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nthe search lists, in both steps: each row the product’s name, then its brand · category · line — no chart kind, no review status');

    /* how each row looks, as drawn: the row and its two parts (their box, type and colour), and its height */
    const looks = (page, list) => page.$$eval(`${list} .ff-suggest-option`, (ns) => ns.map((n) => {
      const of = (e) => { const c = getComputedStyle(e); return [c.display, c.backgroundColor, c.borderTopWidth, c.paddingTop, c.paddingLeft, c.marginTop, c.fontSize, c.fontWeight, c.color].join('|'); };
      return { row: of(n), name: of(n.children[0]), meta: of(n.children[1]), height: Math.round(n.getBoundingClientRect().height) };
    }));
    /* every row drawn alike, and compact: a name and one line under it, nothing left where a badge was */
    const allAlike = (rows, got, viewport) => {
      const { height, ...first } = got[0];
      got.forEach((g, n) => {
        const { height: h, ...rest } = g;
        assert.deepStrictEqual(rest, first, `row ${n} (${rows[n].name}) is drawn like the first`);
        assert.ok(h <= (viewport ? 80 : 64), `row ${n} (${rows[n].name}) is compact: ${h}px`);
      });
    };
    /* the list as the arrows move: its roles, which option is active, and which is selected */
    const aria = (page, input, list) => page.evaluate(([i, l]) => ({
      combobox: [document.getElementById(i).getAttribute('role'), document.getElementById(i).getAttribute('aria-controls'), document.getElementById(i).getAttribute('aria-expanded')],
      active: document.getElementById(i).getAttribute('aria-activedescendant'),
      listbox: document.getElementById(l).getAttribute('role'),
      options: [...document.querySelectorAll(`#${l} .ff-suggest-option`)].map((n) => [n.id, n.getAttribute('role'), n.getAttribute('aria-selected')])
    }), [input, list]);
    const PHONE = { width: 390, height: 844 };
    const strip = ({ height, ...rest }) => rest;
    const shoot = async (page, box, name, viewport) => { if (process.env.FYND_SHOTS) await (await page.$(box)).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-suggest-${name}-${viewport ? 'phone' : 'desktop'}.png`) }); };
    /* the UNIQLO hoodies Fynd's list offers for "uniqlo hoodie", one as well matched as the other:
       with E475378's record approved, the one Fynd's server says holds verified measurements comes
       first (assets/catalog-suggest.js rank), whichever source listed it */
    const UQ_HOODIES = ['E475378-000', 'E471808-000'];
    /* a catalogue row's second line, from the catalogue's own fields: brand · category · line — the
       category left out where the row's type pill already says the kind (an exact hoodie, sweatshirt or T-shirt) */
    const LINES = { men: 'Men', women: 'Women', unisex: 'Unisex', kids: 'Kids', baby: 'Baby' };
    const metaOf = (code) => { const p = catalogued(code); return ['UNIQLO', ['hoodies', 'sweatshirts', 'tshirts'].includes(p.category) ? null : p.categoryLabel, LINES[p.line]].filter(Boolean).join(' · '); };

    for (const viewport of [null, PHONE]) {
      await test(`step 2’s list (${viewport ? 'phone' : 'desktop'}): an approved record, an unapproved one and a body-chart-only one are drawn alike — name, then brand · category · line; order, arrows, Enter and roles as before; what each holds said only once picked, and each as restricted as before`, () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
        const page = await openPage(viewport);
        await typeQuery(page, 'uniqlo hoodie');
        await page.mouse.move(0, 0);
        const rows = await options(page);
        rows.forEach(cleanRow);
        assert.deepStrictEqual(rows.map((o) => o.code).filter((c) => UQ_HOODIES.includes(c)), UQ_HOODIES, 'equally matched: the approved record first');
        const approved = rows.findIndex((o) => o.code === 'E475378-000');
        const unapproved = rows.findIndex((o) => o.code === 'E471808-000');
        assert.deepStrictEqual([rows[approved].readiness, rows[unapproved].readiness], ['verified', 'unverified'], 'what Fynd holds still rides on each row, unseen');
        assert.deepStrictEqual([rows[approved].name, rows[approved].meta], ['Sweat Pullover Hoodie', metaOf('E475378-000')]);
        assert.deepStrictEqual([rows[unapproved].name, rows[unapproved].meta], ['Sweat Oversized Pullover Hoodie', metaOf('E471808-000')]);
        /* the kind in its pill, so the broad "Sweatshirts & Hoodies" isn't said again */
        assert.match(rows[unapproved].meta, /^UNIQLO · (Men|Women|Unisex)$/);
        assert.deepStrictEqual([rows[approved].type, rows[unapproved].type], ['Hoodie', 'Hoodie']);
        const uqLooks = await looks(page, '#ffq-list');
        allAlike(rows, uqLooks, viewport);
        await shoot(page, '#ffq-box', 'step2-uniqlo', viewport);
        /* roles and the arrows: down, down, up — one option active and selected at a time; Escape closes */
        await page.press('#ffq-input', 'ArrowDown');
        await page.press('#ffq-input', 'ArrowDown');
        await page.press('#ffq-input', 'ArrowUp');
        const a = await aria(page, 'ffq-input', 'ffq-list');
        assert.deepStrictEqual([a.combobox, a.active, a.listbox], [['combobox', 'ffq-list', 'true'], 'ffq-opt-0', 'listbox']);
        assert.deepStrictEqual(a.options, rows.map((o, n) => [`ffq-opt-${n}`, 'option', String(n === 0)]));
        await page.press('#ffq-input', 'Escape');
        assert.deepStrictEqual([await page.isHidden('#ffq-box'), await page.getAttribute('#ffq-input', 'aria-expanded')], [true, 'false']);
        /* Enter on the approved row: that record, compared server-side, said to be checked by Fynd */
        await page.type('#ffq-input', ' ');
        await page.waitForSelector('#ffq-box[data-state="ready"]');
        assert.deepStrictEqual((await options(page)).map((o) => o.code), rows.map((o) => o.code), 'the same order again');
        for (let n = 0; n <= approved; n += 1) await page.press('#ffq-input', 'ArrowDown');
        await page.press('#ffq-input', 'Enter');
        await page.waitForSelector('#ffi-found[data-state="automatic"]');
        assert.deepStrictEqual(await page.evaluate(() => window.FindFitItem.source()), { mode: 'record', productId: 'uniqlo-e475378-sweat-pullover-hoodie-us' });
        assert.deepStrictEqual((await idOf(page)).provenance, ['approved-record', 'Measurements checked by Fynd']);
        /* a click on the unapproved row: that record, held as before — its provenance and review status on its card */
        await page.click('#ffi-edit');
        await typeQuery(page, 'uniqlo hoodie');
        await page.click(`#ffq-list .ff-suggest-option >> nth=${unapproved}`);
        await page.waitForSelector(HELD);
        assert.match(await page.textContent('#ffi-head .ffi-name'), /Sweat Oversized Pullover Hoodie/);
        /* who published it, as the record establishes it (as in the label test above), and not yet checked by Fynd */
        assert.deepStrictEqual((await idOf(page)).provenance, ['record', 'Published by UNIQLO']);
        assert.match(await page.textContent('#ffi-found'), /not yet checked by Fynd/i);
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true], 'never compared');
        /* a record holding only a body chart: its row like the others, and never compared with a garment */
        await page.click('#ffi-edit');
        await typeQuery(page, 'nike club hoodie');
        await page.mouse.move(0, 0);
        const nike = await options(page);
        nike.forEach(cleanRow);
        /* the brand once: not beside a name that starts with it; its own style code after its line */
        assert.deepStrictEqual(nike.map((o) => [o.name, o.meta, o.style]), [['Nike Club', 'Men', 'Style FN3859']]);
        const nikeLooks = await looks(page, '#ffq-list');
        allAlike(nike, nikeLooks, viewport);
        assert.deepStrictEqual(strip(nikeLooks[0]), strip(uqLooks[0]), 'a body-chart row is drawn like a garment-chart row');
        await shoot(page, '#ffq-box', 'step2-nike', viewport);
        await page.click('#ffq-list .ff-suggest-option >> nth=0');
        await page.waitForSelector('#ffi-found[data-state="body-only"]');
        assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }));

      await test(`step 1’s list (${viewport ? 'phone' : 'desktop'}): approved, unapproved and body-chart-only garments drawn alike — name, then brand · category · line; order, arrows, Enter and roles as before; what Fynd holds said once picked, as before`, () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
        const page = await openPage(viewport, null, null, { step: 1 });
        await page.waitForSelector('#ffr-search');
        const rows = await ownSearch(page, 'uniqlo hoodie');
        await page.mouse.move(0, 0);
        rows.forEach(cleanRow);
        assert.deepStrictEqual(rows.map((o) => o.code).filter((c) => UQ_HOODIES.includes(c)), UQ_HOODIES, 'equally matched: the approved record first');
        const approved = rows.findIndex((o) => o.code === 'E475378-000');
        const unapproved = rows.findIndex((o) => o.code === 'E471808-000');
        assert.deepStrictEqual([rows[approved].readiness, rows[unapproved].readiness], ['verified', 'unverified']);
        assert.deepStrictEqual([rows[approved].name, rows[approved].meta], ['Sweat Pullover Hoodie', metaOf('E475378-000')]);
        assert.deepStrictEqual([rows[unapproved].name, rows[unapproved].meta], ['Sweat Oversized Pullover Hoodie', metaOf('E471808-000')]);
        const uqLooks = await looks(page, '#ffr-suggest');
        allAlike(rows, uqLooks, viewport);
        await shoot(page, '#ffr-suggest-box', 'step1-uniqlo', viewport);
        await page.press('#ffr-search', 'ArrowDown');
        await page.press('#ffr-search', 'ArrowDown');
        await page.press('#ffr-search', 'ArrowUp');
        const a = await aria(page, 'ffr-search', 'ffr-suggest');
        assert.deepStrictEqual([a.combobox, a.active, a.listbox], [['combobox', 'ffr-suggest', 'true'], 'ffr-suggest-0', 'listbox']);
        assert.deepStrictEqual(a.options, rows.map((o, n) => [`ffr-suggest-${n}`, 'option', String(n === 0)]));
        await page.press('#ffr-search', 'Escape');
        assert.deepStrictEqual([await page.isHidden('#ffr-suggest-box'), await page.getAttribute('#ffr-search', 'aria-expanded')], [true, 'false']);
        /* a click on the unapproved garment: said to be not yet reviewed, as before */
        assert.deepStrictEqual((await ownSearch(page, 'uniqlo hoodie')).map((o) => o.code), rows.map((o) => o.code), 'the same order again');
        await page.click('#ffr-suggest .ff-suggest-option[data-code="E471808-000"]');
        assert.strictEqual(await heldStatus(page), 'unchecked');
        assert.match(await page.textContent('#ffr-held'), /hasn’t been reviewed yet/);
        /* Enter on the approved garment: checked, as before */
        await page.click('#ffr-change');
        await ownSearch(page, 'uniqlo hoodie');
        for (let n = 0; n <= approved; n += 1) await page.press('#ffr-search', 'ArrowDown');
        await page.press('#ffr-search', 'Enter');
        assert.strictEqual(await heldStatus(page), 'checked');
        /* body-size charts only: rows like the rest, said apart once picked */
        await page.click('#ffr-change');
        const nike = await ownSearch(page, 'nike');
        await page.mouse.move(0, 0);
        nike.forEach(cleanRow);
        assert.ok(nike.every((o) => o.readiness === 'body-only' && o.meta === 'Nike · Men'), JSON.stringify(nike));
        const nikeLooks = await looks(page, '#ffr-suggest');
        allAlike(nike, nikeLooks, viewport);
        assert.deepStrictEqual(strip(nikeLooks[0]), strip(uqLooks[0]), 'a body-chart row is drawn like a garment-chart row');
        await shoot(page, '#ffr-suggest-box', 'step1-nike', viewport);
        /* never checked garment measurements: its published record not yet reviewed, as before */
        await page.click('#ffr-suggest .ff-suggest-option[data-code="FN3859"]');
        assert.strictEqual(await heldStatus(page), 'unchecked');
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }));
    }

    console.log('\ngarment types: a pill beside each name in both lists, the garment kept named with its kind, and a note on step 2’s rows of another family');

    /* what each row says of its kind: [pill, note] by product code */
    const typesIn = (rows) => Object.fromEntries(rows.map((o) => [o.code, [o.type, o.differs]]));
    /* the kinds as the records and catalogue hold them — the record's category over its name (K121 is
       called "Marquette Sweatshirt" and is a hoodie; Nike's two are both "Nike Club"); no kind for knitwear */
    const UQ_TYPES = { 'E471808-000': 'Hoodie', 'E475378-000': 'Hoodie', 'E475377-000': 'Sweatshirt', 'E455365-000': 'T-shirt', 'E429066-000': null };
    const RECORD_TYPES = { K121: 'Hoodie', K124: 'Sweatshirt', FN3859: 'Hoodie', FN3886: 'Sweatshirt', IH1121: 'T-shirt' };
    /* the compatibility families, as the spec sets them: a hoodie and a sweatshirt are one, a T-shirt another */
    const FAMILY_OF = { Hoodie: 'fleece', Sweatshirt: 'fleece', 'T-shirt': 'tees' };
    const SWEAT = Object.assign({}, OWN, { type: 'sweatshirts' });
    const TEE = { type: 'tshirts', size: 'M', unit: 'cm', measurements: { chestWidth: 52, shoulderWidth: 45, bodyLength: 70, sleeveLength: 21 } };
    const REFS = [['Hoodie', OWN], ['Sweatshirt', SWEAT], ['T-shirt', TEE]];
    const LEAD = { fleece: 'Compare a new hoodie or sweatshirt with one you already own.', tees: 'Compare a new T-shirt with one you already own.' };
    const TYPE_HINT = { fleece: 'Best match: another hoodie or sweatshirt. Search by brand, product name, or style code — or paste a product link.', tees: 'Best match: another T-shirt. Search by brand, product name, or style code — or paste a product link.' };
    const NEUTRAL = ['Compare an item with one you already own.', 'Search by brand, product name, or style code — or paste a product link.'];
    const copyNow = (page) => page.evaluate(() => [document.getElementById('ff-lead').textContent, document.getElementById('ffq-hint').textContent]);
    const againstType = (page) => page.evaluate(() => { const n = document.getElementById('ff-against-type'); return [n.hidden ? null : n.textContent, n.dataset.type || null]; });
    /* every expected row there with its kind, and the note exactly where the families differ */
    const expectKinds = (rows, expected, refLabel) => {
      const got = typesIn(rows);
      Object.entries(expected).forEach(([code, label]) => {
        assert.ok(code in got, `${code} is offered: ${JSON.stringify(Object.keys(got))}`);
        const differs = Boolean(refLabel && label && FAMILY_OF[refLabel] !== FAMILY_OF[label]);
        assert.deepStrictEqual(got[code], [label, differs ? 'Different type' : null], `${code} beside a ${refLabel || 'garment of no known kind'}`);
      });
    };

    await test('step 2 for each kind of garment kept: its kind beside it in “Comparing against” and in step 1, the lead and the search hint for its family; each row of the list its kind, “Different type” only where the families differ (a hoodie beside a sweatshirt never) — same rows, same order, the same as with no note', async () => {
      let order = null;
      for (const [label, ref] of REFS) {
        const page = await openPage(null, null, (c) => seedGarment(c, ref));
        const family = FAMILY_OF[label];
        /* the garment kept: its kind beside its name in step 1 and in step 2's bar, the bar's own words as before */
        assert.deepStrictEqual(await page.$$eval('.ff-ref--visit .ff-ref-name .ff-type-pill', (ns) => ns.map((n) => n.textContent)), [label]);
        assert.deepStrictEqual(await againstType(page), [label, ref.type]);
        assert.match(await page.textContent('#ff-against-text'), /^Comparing against: Your [a-zA-Z-]+ · Size M · your measurements$/);
        assert.deepStrictEqual(await copyNow(page), [LEAD[family], TYPE_HINT[family]]);
        assert.strictEqual(await page.getAttribute('#ffq-input', 'aria-describedby'), 'ffq-hint', 'the hint is read with the search');
        assert.strictEqual(await page.textContent('label[for="ffq-input"]'), 'Search for the item');
        /* Fynd's list: each row its kind, and the note only across families */
        await typeQuery(page, 'uniqlo');
        const rows = await options(page);
        rows.forEach(cleanRow);
        expectKinds(rows, UQ_TYPES, label);
        assert.match(rows.find((o) => o.code === 'E429066-000').meta, /Sweaters & Cardigans/, 'no kind known: its category still said');
        assert.ok(rows.filter((o) => o.type).every((o) => !/Sweatshirts & Hoodies|T-shirts/.test(o.meta)), 'the category not said again beside the pill');
        if (order) assert.deepStrictEqual(rows.map((o) => o.code), order, 'the same rows in the same order whatever the garment kept');
        order = rows.map((o) => o.code);
        for (const q of ['carhartt', 'nike']) {
          await typeQuery(page, q);
          const recs = await options(page);
          recs.forEach(cleanRow);
          expectKinds(recs, Object.fromEntries(Object.entries(RECORD_TYPES).filter(([code]) => recs.some((o) => o.code === code))), label);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('a “Different type” row stays a row like any other: picked by the arrows and Enter or by a click, the same lookup runs; the note is read with the row, nothing inside it can be pressed; the list keeps its roles', async () => {
      const page = await openPage(null, null, (c) => seedGarment(c, TEE));
      await typeQuery(page, 'uniqlo hoodie');
      const rows = await options(page);
      rows.forEach(cleanRow);
      const at = rows.findIndex((o) => o.code === 'E471808-000');
      assert.ok(at >= 0 && rows[at].differs === 'Different type', JSON.stringify(rows));
      /* its accessible name: the product's name, its kind and the note, then brand and line, then its style code */
      assert.strictEqual(rows[at].text, 'Sweat Oversized Pullover Hoodie Hoodie Different typeUNIQLO · Men Style E471808-000');
      for (let n = 0; n <= at; n += 1) await page.press('#ffq-input', 'ArrowDown');
      const a = await aria(page, 'ffq-input', 'ffq-list');
      assert.deepStrictEqual([a.combobox, a.active, a.listbox], [['combobox', 'ffq-list', 'true'], `ffq-opt-${at}`, 'listbox']);
      await page.press('#ffq-input', 'Enter');
      await page.waitForSelector('#ffi-found[data-state]:not([data-state="loading"])');
      assert.match(await page.textContent('#ffi-head .ffi-name'), /Sweat Oversized Pullover Hoodie/);
      /* by a click, the same */
      await page.click('#ffi-edit');
      await typeQuery(page, 'uniqlo t-shirt');
      const tee = await options(page);
      assert.deepStrictEqual(typesIn(tee)['E455365-000'], ['T-shirt', null], 'a T-shirt beside a T-shirt: no note');
      await page.click('#ffq-list .ff-suggest-option[data-code="E455365-000"]');
      await page.waitForSelector('#ffi-found[data-state]:not([data-state="loading"])');
      assert.match(await page.textContent('#ffi-head .ffi-name'), /SUPIMA/);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the garment kept changed without a reload: step 2’s list reads its kind as it is drawn (no stale note), the bar drops a kind no longer known, and the lead and hint go back to neutral; Change still goes back to step 1, whose own list never says “Different type”', async () => {
      const page = await openPage();
      await typeQuery(page, 'uniqlo');
      expectKinds(await options(page), UQ_TYPES, 'Hoodie');
      /* the bar for a garment whose kind isn't known: no pill left behind */
      const unknown = await page.evaluate(() => {
        const R = window.FindFitReference;
        const was = R.describe;
        R.describe = () => Object.assign({}, was(), { type: null });
        window.FindFitManual.progress();
        const n = document.getElementById('ff-against-type');
        const out = [n.hidden, n.textContent, n.dataset.type || null, document.getElementById('ff-against-text').textContent];
        R.describe = was;
        window.FindFitManual.progress();
        return out;
      });
      assert.deepStrictEqual(unknown.slice(0, 3), [true, '', null]);
      assert.match(unknown[3], /^Comparing against: Your garment · Size M/);
      assert.deepStrictEqual(await againstType(page), ['Hoodie', 'hoodies'], 'and back again');
      /* Change: back to step 1 as before — the list closed first, as a shopper would (with the field low
         in the window the popup opens above it, over the bar's Change) */
      await page.keyboard.press('Escape');
      assert.strictEqual(await page.isHidden('#ffq-box'), true);
      await page.click('#ff-against-change');
      await page.waitForSelector('#ff-step-target', { state: 'hidden' });
      /* the garment let go: nothing kept, so no kind anywhere — and the list, drawn again, notes nothing */
      await page.evaluate(() => window.FindFitReference.forget());
      await page.waitForFunction(() => document.getElementById('ff-lead').textContent === 'Compare an item with one you already own.');
      assert.deepStrictEqual(await copyNow(page), NEUTRAL);
      /* no kind known: the search's label as always, still naming its field, the hint still read with it */
      assert.strictEqual(await page.textContent('label[for="ffq-input"]'), 'Search for the item');
      assert.deepStrictEqual(await page.$eval('#ffq-input', (i) => [i.labels.length, i.labels[0].textContent, i.getAttribute('aria-describedby')]), [1, 'Search for the item', 'ffq-hint']);
      assert.deepStrictEqual(await matched(page, '#ff-reference .ff-type-pill'), []);
      await page.waitForSelector('#ffr-search');
      const own = await ownSearch(page, 'uniqlo');
      own.forEach(cleanRow);
      expectKinds(own, UQ_TYPES, null);
      assert.ok(own.every((o) => o.differs === null), 'step 1 never notes a different type');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('step 1’s list with a T-shirt kept (through Change): each row its kind, never “Different type” — the shopper is choosing the garment they own', async () => {
      const page = await openPage(null, null, (c) => seedGarment(c, TEE));
      await page.click('#ff-against-change');
      await page.waitForSelector('#ff-step-target', { state: 'hidden' });
      await page.waitForSelector('#ffr-search');
      const own = await ownSearch(page, 'uniqlo');
      own.forEach(cleanRow);
      expectKinds(own, UQ_TYPES, null);
      assert.ok(own.every((o) => o.differs === null), JSON.stringify(own));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('on a 390px phone: the bar with its pill, the hint, and step 2’s rows with “Different type” wrap within the screen — rows compact, nothing wider than the screen', async () => {
      const page = await openPage(PHONE, null, (c) => seedGarment(c, TEE));
      assert.deepStrictEqual(await againstType(page), ['T-shirt', 'tshirts']);
      await typeQuery(page, 'uniqlo');
      await page.mouse.move(0, 0);
      const rows = await options(page);
      rows.forEach(cleanRow);
      assert.ok(rows.some((o) => o.differs), 'a different-type row is on screen');
      const heights = await page.$$eval('#ffq-list .ff-suggest-option', (ns) => ns.map((n) => Math.round(n.getBoundingClientRect().height)));
      heights.forEach((h, n) => assert.ok(h <= 80, `row ${n} (${rows[n].name}) is compact: ${h}px`));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
      assert.ok(await page.evaluate(() => { const b = document.getElementById('ff-against').getBoundingClientRect(); return b.right <= window.innerWidth; }), 'the bar within the screen');
      await shoot(page, '#ffq-box', 'step2-tee-types', PHONE);
      if (process.env.FYND_SHOTS) await (await page.$('#ff-step-target')).screenshot({ path: path.join(process.env.FYND_SHOTS, 'find-fit-step2-tee-phone.png') });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('GET ?records=1 carries each exact product’s own sizes and its validated body-size guide (body-guide.js toChart) — Nike FN3859 and Carhartt K121 in full; no guide where none is published', async () => {
      const res = await fetch(`${ORIGIN}/api/size-recommendation?records=1`);
      const { records: list } = await res.json();
      for (const code of ['FN3859', 'K121']) {
        const r = recordOf(code);
        const got = list.find((x) => x.id === r.id);
        assert.deepStrictEqual(got.sizes, r.sizes, code);
        assert.deepStrictEqual(got.guide, bodyGuide.toChart(r), code);
        assert.ok(got.guide && got.guide.rows.length && got.guide.columns.length, code);
        assert.strictEqual(got.garment, 'none', `${code}: no garment measurements`);
        assert.strictEqual(got.comparable, false, code);
      }
      for (const r of records.all()) {
        const got = list.find((x) => x.id === r.id);
        assert.deepStrictEqual(got.guide, bodyGuide.toChart(r), r.id);
      }
    });

    await test('Nike FN3859 and Carhartt K121 picked in step 1: a product header (their own stored photos, name, brand, style code, Change); "Which size is on its label?" with only their own sizes; the brand’s whole stored guide in view at once, no accordion — every value as published, measurements down and sizes across, its source and date, an in | cm filter of its own rows only where it publishes both; a size chosen by its button or its column heading marks its whole column, across a unit switch, with no summary line and nothing kept; no measurement field, unit choice or measuring words at any point — Use keeps the exact product by its label, nothing from the guide copied in, and opens step 2', async () => {
      const { records: listed } = await (await fetch(`${ORIGIN}/api/size-recommendation?records=1`)).json();
      for (const [code, query] of [['FN3859', 'Nike Club'], ['K121', 'Carhartt']]) {
        const r = recordOf(code);
        const chart = bodyGuide.toChart(r);
        const photo = listed.find((x) => x.id === r.id).imageUrl;
        assert.ok(photo, `${code}: Fynd's records hold its photo`);
        const checks = [];
        const photos = [];
        const page = await openPage(null, null, async (context) => {
          await context.route(/\/api\/size-recommendation\?check=1/, (route) => { checks.push(JSON.parse(route.request().postData() || '{}')); return route.continue(); });
          /* the brands' own image hosts, standing in: the photo the record names, and only that, is asked for */
          await context.route(/^https:\/\/(static\.nike\.com|imgcdn\.carhartt\.com)\//, (route) => { photos.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }); });
        }, { step: 1 });
        await page.waitForSelector('#ffr-search');
        await ownSearch(page, query);
        await page.click(`#ffr-suggest .ff-suggest-option[data-code="${code}"]`);
        await page.waitForSelector('#ffr-pick[data-status="ready"] #ffr-guide');
        /* the header: exactly the stored photo, its name, brand and code — and the search folded away behind it */
        await page.waitForFunction(() => { const i = document.querySelector('#ffr-product-head img'); return i && i.complete; });
        assert.deepStrictEqual(await headerShown(page), { name: r.product.name, meta: `${r.brand} · Style ${code}`, media: 'photo', image: photo, outline: null, change: true }, code);
        assert.ok(photos.includes(photo), `${code}: its stored photo asked for: ${photos.join(' ')}`);
        assert.strictEqual(await page.isHidden('#ffr-search'), true, 'the search folds away behind the header');
        assert.strictEqual(await page.textContent('#ffr-size-title'), 'Which size is on its label?');
        /* only its own sizes, in its order, and only those the fit profile can keep (no struck-through pill, no warning); none chosen */
        const pills = await pillsShown(page);
        const LETTERS = require('../assets/fit-profile-schema.js').LETTER_SIZES;
        const keeps = (x) => LETTERS.includes(({ '2XL': 'XXL', XXXL: '3XL' })[String(x).toUpperCase()] || String(x).toUpperCase());
        assert.deepStrictEqual(pills.map((p) => p[0]), r.sizes.filter(keeps), code);
        assert.ok(pills.every((p) => p[1] === false), 'every pill can be pressed');
        assert.ok(!/can’t be compared yet|struck through/i.test(await page.textContent('#ffr-pick')), 'no warning about sizes');
        assert.ok(pills.every((p) => p[2] === null || p[2] === 'false'), JSON.stringify(pills));
        assert.strictEqual(await page.$('#ffr-size-summary'), null, 'no summary line');
        /* the guide: in view at once, under the sizes — no accordion to open */
        const shown = await guideShown(page);
        assert.deepStrictEqual([shown.folded, shown.visible, shown.measures, shown.marked, shown.markedCells], [false, true, 'body', [], 0], code);
        assert.ok(await page.evaluate(() => document.querySelector('#ffr-pick .ffr-sizes').compareDocumentPosition(document.getElementById('ffr-guide')) & Node.DOCUMENT_POSITION_FOLLOWING), 'the guide under the sizes');
        assert.strictEqual(shown.title, chart.title, code);
        assert.strictEqual(shown.kind, 'Body measurements — the body each size fits, not the garment’s own measurements.');
        assert.strictEqual(shown.source, new URL(chart.source.url).href, code);
        if (chart.retrievedAt) assert.ok(shown.sourceLine.includes(`copied ${chart.retrievedAt}`), shown.sourceLine);
        /* sizes across, each row one of the guide's own rows, every value as stored ('' as —) */
        assert.deepStrictEqual(shown.head, ['Size'].concat(chart.rows.map((row) => row.size)), code);
        assert.deepStrictEqual(shown.rows, chart.columns.map((h, j) => [h].concat(chart.rows.map((row) => row.values[j] || '—'))), `${code}: every row, every value as stored`);
        const units = [...new Set(chart.columns.map(unitOfHeading).filter(Boolean))];
        const rowsIn = (u) => chart.columns.filter((h, j) => chart.kinds[j] !== 'measurement' || unitOfHeading(h) === u);
        if (units.length > 1) {
          /* both units published: one at a time, each only its own rows — the size equivalents always */
          assert.deepStrictEqual(shown.units, [['in', 'true'], ['cm', 'false']], code);
          assert.deepStrictEqual(shown.shown, rowsIn('in'), code);
          await page.click('#ffr-guide .ffr-guide-unit-btn[data-unit="cm"]');
          assert.deepStrictEqual((await guideShown(page)).shown, rowsIn('cm'), `${code}: cm`);
          assert.deepStrictEqual((await guideShown(page)).rows, shown.rows, 'the same values, only filtered — nothing converted');
          await page.click('#ffr-guide .ffr-guide-unit-btn[data-unit="in"]');
        } else {
          /* one unit: no filter offered, every row shown */
          assert.deepStrictEqual(shown.units, [], code);
          assert.match(shown.unitText, /^Inches, as Carhartt publishes them$/);
          assert.deepStrictEqual(shown.shown, chart.columns, code);
        }
        /* its own measurement fields: folded away, Use in view at the card's foot */
        assert.strictEqual(await page.inputValue('#ffr-product'), r.product.url);
        assert.notStrictEqual(await heldStatus(page), 'checked', code);
        assert.ok(checks.some((c) => c.target && c.target.url === r.product.url && c.target.recordId === r.id), JSON.stringify(checks));
        assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED, code);
        assert.ok(await page.evaluate(() => document.getElementById('ffr-use').getBoundingClientRect().top >= document.getElementById('ffr-guide').getBoundingClientRect().bottom), 'Use under the guide');
        /* a size chosen by its button: pressed, its whole column marked (heading and every row), nothing said, nothing kept */
        await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
        assert.deepStrictEqual((await pillsShown(page)).filter((p) => p[2] === 'true').map((p) => p[0]), ['M']);
        assert.strictEqual(await page.inputValue('#ffr-size'), 'M');
        let g = await guideShown(page);
        assert.deepStrictEqual([g.marked, g.markedCells, g.headPressed], [['M'], 1 + chart.columns.length, ['M']], code);
        assert.doesNotMatch(await page.textContent('#ff-step-reference'), /Selected:|body chest:/, 'no summary line');
        assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'choosing a size keeps nothing');
        /* a size chosen by its column's heading: the same choice — its button pressed, its column marked */
        await page.click('#ffr-guide thead .ffr-guide-size[data-size="L"]');
        assert.deepStrictEqual((await pillsShown(page)).filter((p) => p[2] === 'true').map((p) => p[0]), ['L']);
        assert.strictEqual(await page.inputValue('#ffr-size'), 'L');
        g = await guideShown(page);
        assert.deepStrictEqual([g.marked, g.markedCells, g.headPressed], [['L'], 1 + chart.columns.length, ['L']], code);
        /* by keyboard too: the heading's button takes Enter */
        await page.focus('#ffr-guide thead .ffr-guide-size[data-size="M"]');
        await page.keyboard.press('Enter');
        assert.deepStrictEqual((await guideShown(page)).marked, ['M'], `${code}: Enter on a heading`);
        await page.click('#ffr-guide thead .ffr-guide-size[data-size="L"]');
        if (units.length > 1) {
          /* the unit switched: the same size and column still marked, the guide's own rows of that unit */
          await page.click('#ffr-guide .ffr-guide-unit-btn[data-unit="cm"]');
          g = await guideShown(page);
          assert.deepStrictEqual([g.marked, g.shown, g.rows], [['L'], rowsIn('cm'), shown.rows], `${code}: cm, L kept, nothing converted`);
          assert.deepStrictEqual((await pillsShown(page)).filter((p) => p[2] === 'true').map((p) => p[0]), ['L']);
          await page.click('#ffr-guide .ffr-guide-unit-btn[data-unit="in"]');
          assert.deepStrictEqual((await guideShown(page)).marked, ['L']);
        }
        assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED, `${code}: a size chosen opens nothing`);
        assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'a size alone is not kept as a reference');
        /* nothing on the card asks the shopper to measure */
        assert.doesNotMatch(await page.$eval('#ff-step-reference', (n) => n.innerText), /Enter 3 quick measurements|Lay your garment flat|enter that garment’s measurements|measurements taken from yours|Add any measurements/, `${code}: no measuring words`);
        assert.deepStrictEqual(await measuresNow(page), [], `${code}: no measurement field for the guide to be copied into`);
        /* Use: kept by its label alone — the exact product, its record and size, no measurement — and step 2 opens */
        await page.click('#ffr-use');
        await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
        await step2Open(page);
        const seen = await fieldsShown(page);
        assert.deepStrictEqual([seen.area, seen.units, seen.cue, seen.chest, seen.construction], [false, false, false, false, false], `${code}: no measurement field opened`);
        const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
        assert.deepStrictEqual([kept.brand, kept.size, kept.product.url, kept.measurements], [r.brand, 'L', r.product.url, undefined], `${code}: nothing from the guide copied in`);
        assert.deepStrictEqual(await labelNow(page).then((l) => [l.recordId, l.size, l.line]), [r.id, 'L', 'men'], code);
        assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, `${code}: never a reference garment`);
        const next = await nextNow(page);
        assert.deepStrictEqual([next.next, next.enabled, next.says, next.step2], [false, true, STEP1_LABEL_KEPT, true], code);
        assert.match(await againstNow(page), new RegExp(`^Comparing against: .*${r.product.name} · Size L$`), code);
        await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'ffq-input');
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('a product with no stored photo gets its own kind’s outline (UNIQLO’s hoodie and sweatshirt, by their links), and a photo that fails to load falls back to the outline — the header never breaks', async () => {
      for (const [url, kind, name] of [['https://www.uniqlo.com/us/en/products/E475378-000/00', 'hoodies', 'Sweat Pullover Hoodie'], ['https://www.uniqlo.com/us/en/products/E475377-000/00', 'sweatshirts', 'Sweatshirt']]) {
        const page = await openPage(null, null, null, { step: 1 });
        await page.waitForSelector('#ffr-search');
        await page.fill('#ffr-search', url);
        await page.press('#ffr-search', 'Enter');
        await page.waitForSelector('#ffr-product-head');
        const head = await headerShown(page);
        assert.deepStrictEqual([head.media, head.image, head.outline], ['outline', null, kind], url);
        assert.strictEqual(head.name, name);
        assert.match(head.meta, /^UNIQLO/);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
      /* Nike's stored photo unreachable: the outline of its kind, in its place */
      const page = await openPage(null, null, async (context) => { await context.route(/static\.nike\.com/, (route) => route.abort()); }, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownSearch(page, 'FN3859');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="FN3859"]');
      await page.waitForFunction(() => { const m = document.querySelector('#ffr-product-head .ffr-product-media'); return m && m.dataset.media === 'outline'; });
      assert.deepStrictEqual(await headerShown(page).then((h) => [h.media, h.outline, h.name]), ['outline', 'hoodies', 'Nike Club']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body-size-guide product is never made a reference garment: no measurement field to open, the size alone keeps nothing, and Use keeps the exact product and its size by its label — no body value, no measurement, nothing saved to an account; let go, step 2 closes again', async () => {
      const r = recordOf('FN3859');
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      const saved = [];
      page.on('request', (q) => { if (/fit-profile|account/.test(q.url()) && q.method() !== 'GET') saved.push(q.url()); });
      await ownSearch(page, 'FN3859');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="FN3859"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="L"]');
      await heldStatus(page);
      /* no hand entry of any kind: no link to it, no fields, no unit, no flat-lay cue, no measuring words */
      assert.deepStrictEqual(await matched(page, '#ffr-manual-link, #ffr-manual-area, #ffr-manual, #ffr-unit, #ffr-details, #ffr-construction, .ffr-cue, input[data-measure], input[name="ff-unit"]'), []);
      assert.ok(!/Enter 3 quick measurements|Lay your garment flat|Enter measurements manually|laid flat|measure across/i.test(await page.textContent('#ff-step-reference')));
      await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
      assert.strictEqual((await nextNow(page)).next, false, 'the size alone');
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'choosing a size keeps nothing');
      await page.click('#ffr-use');
      await step2Open(page);
      const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
      assert.deepStrictEqual([kept.brand, kept.size, kept.product.url, kept.measurements], ['Nike', 'L', r.product.url, undefined], 'the exact product and its label size, nothing measured');
      assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false, 'never a reference garment');
      assert.deepStrictEqual(await labelNow(page).then((l) => [l.record, l.size, l.url]), [true, 'L', r.product.url]);
      assert.deepStrictEqual(saved, [], 'nothing written to an account or a fit profile');
      /* let go: step 2 closes again */
      await openManage(page);
      await page.click('#ff-reference .ff-ref-remove');
      await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: false, says: STEP1_NONE, step2: false });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('Change lets the product go: Nike FN3859 with M chosen, then Change and Carhartt K121 — Carhartt’s own header, photo, chart, no size chosen or marked, no summary, its own check, no measurement field; then UNIQLO — no body chart beside its garment chart', async () => {
      const { records: listed } = await (await fetch(`${ORIGIN}/api/size-recommendation?records=1`)).json();
      const photoOf = (code) => listed.find((x) => x.code === code).imageUrl;
      const page = await openPage(null, null, async (context) => {
        await context.route(/^https:\/\/(static\.nike\.com|imgcdn\.carhartt\.com)\//, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }));
      }, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownSearch(page, 'FN3859');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="FN3859"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await heldStatus(page);
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      assert.strictEqual(await page.inputValue('#ffr-size'), 'M');
      assert.deepStrictEqual((await guideShown(page)).marked, ['M']);
      assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED, 'no measurement field for a product picked');
      const nikeHead = await headerShown(page);
      assert.strictEqual(nikeHead.image, photoOf('FN3859'));
      /* Change: everything of Nike's goes, and the search comes back, empty and focused */
      await page.click('#ffr-change');
      assert.deepStrictEqual([await page.isVisible('#ffr-search'), await page.inputValue('#ffr-search'), await page.evaluate(() => document.activeElement.id)], [true, '', 'ffr-search']);
      assert.deepStrictEqual([await headerShown(page), await guideShown(page), await page.isHidden('#ffr-pick'), await page.isHidden('#ffr-held')], [null, null, true, true]);
      assert.deepStrictEqual([await page.inputValue('#ffr-size'), await page.inputValue('#ffr-product')], ['', '']);
      /* nothing picked: the search only — no hand-entry link, no field */
      assert.deepStrictEqual(await fieldsShown(page), Object.assign({}, FIELDS_FOLDED, { use: false, link: false }));
      assert.strictEqual(await page.isHidden('#ffr-use-note'), true);
      await ownSearch(page, 'K121');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="K121"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"] #ffr-guide');
      const k = recordOf('K121');
      const head = await headerShown(page);
      assert.strictEqual(head.name, k.product.name);
      assert.deepStrictEqual([head.media, head.image], ['photo', photoOf('K121')], 'Carhartt’s own photo, not Nike’s');
      assert.notStrictEqual(head.image, nikeHead.image);
      const g = await guideShown(page);
      assert.deepStrictEqual([g.folded, g.visible, g.title, g.marked], [false, true, bodyGuide.toChart(k).title, []], 'Carhartt’s own guide, in view, nothing marked');
      assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED, 'no measurement field for it');
      assert.strictEqual(await page.inputValue('#ffr-size'), '', 'Nike’s size not carried');
      assert.deepStrictEqual((await pillsShown(page)).filter((p) => p[2] === 'true'), []);
      assert.deepStrictEqual((await pillsShown(page)).map((p) => p[0]), k.sizes.filter((x) => require('../assets/fit-profile-schema.js').LETTER_SIZES.includes(({ '2XL': 'XXL', XXXL: '3XL' })[String(x).toUpperCase()] || String(x).toUpperCase())), 'its own sizes the fit profile can keep');
      assert.strictEqual(await page.$('#ffr-size-summary'), null);
      assert.strictEqual(await page.inputValue('#ffr-product'), k.product.url);
      assert.notStrictEqual(await heldStatus(page), 'checked');
      /* a product with published garment measurements: no body chart shown for it */
      await page.click('#ffr-change');
      await ownSearch(page, 'uniqlo hoodie');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="E475378-000"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"]');
      assert.strictEqual(await guideShown(page), null);
      assert.strictEqual(await page.inputValue('#ffr-size'), '');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a verified exact garment (approved in memory, approvals.json untouched), picked from step 1’s list: read as verified (its row like any other), no body chart, its size picked — nothing kept by the size alone; Use keeps it at once through the existing checked path, with no measurements asked for, and opens step 2 against it', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      const found = await ownSearch(page, 'uniqlo hoodie');
      const uq = found.find((o) => o.code === 'E475378-000');
      assert.strictEqual(uq.readiness, 'verified');
      found.forEach(cleanRow);
      await page.click('#ffr-suggest .ff-suggest-option[data-code="E475378-000"]');
      assert.strictEqual(await heldStatus(page), 'checked');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      assert.strictEqual(await guideShown(page), null);
      assert.strictEqual((await nextNow(page)).next, false, 'its size still to pick');
      assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED);
      /* Use before a size: the size asked for beside its buttons, nothing kept */
      await page.click('#ffr-use');
      await page.waitForSelector('#ffr-sizes-error.show');
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.waitForTimeout(300);
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'choosing the size saves nothing');
      assert.strictEqual((await nextNow(page)).next, false, 'Next waits for Use');
      await page.click('#ffr-use');
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      const kept = await page.evaluate(() => window.FindFitReference.current().garment.anchor);
      assert.deepStrictEqual([kept.size, kept.measurements], ['M', undefined], 'the product and its size, no measurements asked for');
      await step2Open(page);
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_READY, step2: true }, 'step 2 at once; Next hidden beside it');
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'checked-product' });
      assert.match(await againstNow(page), /^Comparing against: UNIQLO .+ · Size M$/);
      /* Change, from step 2: back to step 1 — the garment kept, its sizes to change; step 2 closed */
      await page.click('#ff-against-change');
      await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[aria-pressed="true"][data-size="M"]');
      /* the garment still kept, unchanged; while its sizes are open, Use this garment is the step's one primary action (Next waits behind it) */
      assert.deepStrictEqual(await nextNow(page), { next: false, enabled: true, says: STEP1_READY, step2: false }, 'the garment still kept');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.usable(), window.FindFitReference.current().garment.anchor.size]), [{ ok: true, how: 'checked-product' }, 'M'], 'Change corrupts nothing');
      assert.strictEqual(await page.isVisible('#ffr-use'), true);
      assert.strictEqual(await againstNow(page), null);
      /* Use again: straight back to step 2, the same garment */
      await page.click('#ffr-use');
      await step2Open(page);
      assert.match(await againstNow(page), /^Comparing against: UNIQLO .+ · Size M$/);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('a check still pending never keeps a product, even one read as verified: Use says so and keeps nothing; a check that fails is never taken as verified — Use says so, keeps nothing and asks again, with no measurement field opened', () => asChecked(['uniqlo-e475378-sweat-pullover-hoodie-us'], async () => {
      let release = null;
      const answered = new Promise((resolve) => { release = resolve; });
      const page = await openPage(null, null, async (context) => {
        await context.route(/\/api\/size-recommendation\?check=1/, async (route) => { await answered; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server"}' }); });
      }, { step: 1 });
      await page.waitForSelector('#ffr-search');
      const found = await ownSearch(page, 'uniqlo hoodie');
      assert.strictEqual(found.find((o) => o.code === 'E475378-000').readiness, 'verified');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="E475378-000"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      assert.strictEqual(await page.getAttribute('#ffr-held', 'data-status'), 'checking');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await page.waitForSelector('#ffr-use-note:not([hidden])');
      assert.match(await page.textContent('#ffr-use-note'), /still checking/);
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'nothing kept while the check is pending');
      assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED);
      assert.strictEqual((await nextNow(page)).next, false);
      /* the check fails: not verified, whatever the list's badge said — its own measurements are the way on */
      release();
      assert.strictEqual(await heldStatus(page), 'unknown');
      await page.click('#ffr-use');
      await page.waitForFunction(() => /couldn’t check this product/.test(document.getElementById('ffr-use-note').textContent));
      assert.deepStrictEqual(await fieldsShown(page), FIELDS_FOLDED, 'no measurement field opened');
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'never kept as verified');
      assert.strictEqual(await labelNow(page), null, 'nor as a label');
      assert.strictEqual((await page.evaluate(() => window.FindFitReference.usable())).ok, false);
      assert.strictEqual((await nextNow(page)).next, false);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    console.log('\nthe two steps end to end: a garment kept by its label, then the item — the server’s estimate or none');

    const NIKE_ID = 'nike-fn3859-club-pullover-fleece-hoodie-us';
    const CARHARTT_ID = 'carhartt-k121-loose-fit-midweight-hoodie-us';
    /* a product of Fynd's picked in step 1, its size chosen and Use pressed: step 2 opens */
    const ownByLabel = async (page, code, size) => {
      await ownSearch(page, code);
      await page.click(`#ffr-suggest .ff-suggest-option[data-code="${code}"]`);
      await page.waitForSelector(`#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="${size}"]`);
      await heldStatus(page);
      await page.click(`#ffr-pick .ffr-size-pill[data-size="${size}"]`);
      await page.click('#ffr-use');
      await step2Open(page);
    };
    /* the item picked from Fynd's list in step 2, and the answer drawn */
    const pickItem = async (page, query, code) => {
      await typeQuery(page, query);
      await page.click(`#ffq-list .ff-suggest-option[data-code="${code}"]`);
      await page.waitForSelector('#fit-compare:not([hidden])[data-verdict]:not([data-verdict="loading"])');
    };
    const answerShown = (page) => page.evaluate(() => {
      const c = document.getElementById('fit-compare');
      const q = (s) => (c.querySelector(s) ? c.querySelector(s).textContent : null);
      return { verdict: c.dataset.verdict, title: q('.fit-compare-title'), basis: q('.ff-basis'), basisId: (c.querySelector('.ff-basis') || {}).dataset ? (c.querySelector('.ff-basis') || { dataset: {} }).dataset.basis || null : null,
        confidence: q('.ff-confidence'), range: q('.ff-estimate-range'), why: q('.ff-estimate-why'), store: (document.querySelector('#ffi-head .ffi-store') || {}).href || null, text: c.textContent };
    });
    const asks = (page) => {
      const seen = { estimate: [], compare: [] };
      page.on('request', (r) => {
        const u = r.url();
        if (/[?&]estimate=1/.test(u)) seen.estimate.push({ url: u, body: JSON.parse(r.postData() || '{}') });
        if (/[?&]compare=1/.test(u)) seen.compare.push(u);
      });
      return seen;
    };

    /* the preliminary answer the server makes for the same two, and what the card shows of one size */
    /* the one trust badge, anywhere in step 2; nothing repeats it */
    const OFFICIAL = 'Official Brand Size Guides';
    /* the result's one heading: the label, then the size */
    const HERO = (size) => `Best Chart Match Size ${size}`;
    /* a chart's published text as the card sets it: its own numbers, spacing and dash alone changed */
    const setText = (v) => v.replace(/(\d)\s+(?=[¼-¾⅐-⅞])/g, '$1').replace(/\s*-\s*/, '–');
    /* what the card says without opening anything */
    const frontText = (page) => page.$eval('#fit-compare', (c) => { const n = c.cloneNode(true); n.querySelectorAll('details').forEach((d) => d.remove()); return n.textContent; });
    /* the badges on one size's rows: [where a body range falls or the garment's class, its words, in view] */
    const chips = (page) => page.$$eval('#fit-compare .ff-size-table .ff-fit-badge', (bs) => bs.map((b) => [b.dataset.position || b.dataset.fit, b.textContent, b.checkVisibility()]));
    const badges = (page) => page.$$eval('#ff-step-target .ff-prelim-label', (ns) => ns.filter((n) => n.checkVisibility()).map((n) => n.textContent));
    const UQ_OVERSIZED = 'uniqlo-e471808-sweat-oversized-pullover-hoodie-us';
    const UQ_HOODIE = 'uniqlo-e475378-sweat-pullover-hoodie-us';
    const NIKE_CREW = 'nike-fn3886-club-fleece-crew-us';
    /* publishes the finished garment alone: no body chart to read its size in */
    const ZARA_HEAVY = 'zara-00761810-basic-heavyweight-hoodie-us';
    const earlyAnswer = (ownedId, size, targetId, targetSize) => {
      const sizing = require('../api/_sizing/records');
      const o = sizing.byId(ownedId);
      const t = sizing.byId(targetId);
      const garment = { favorite: 'perfect', line: null, fitGoal: null, anchor: { brand: o.brand, size, product: { url: o.product.url } } };
      return require('../api/_sizing/preliminary').preliminaryFor(garment, o.category, t, require('../api/_sizing/estimate').estimateFor(garment, o.category, t, ownedId), { recordId: ownedId, targetSize: { size: targetSize || null } });
    };
    const breakdownNow = (page) => page.$eval('#fit-compare .ff-size-out', (o) => ({
      title: o.querySelector('.ff-size-title') ? o.querySelector('.ff-size-title').textContent : null,
      rows: [...o.querySelectorAll('tbody tr')].map((tr) => [tr.dataset.dim, ...[...tr.querySelectorAll('td')].map((td) => td.textContent)])
    }));
    /* the server's own signed difference, this size minus the garment owned, and its own words for the fit */
    const signedWords = (r) => (r.difference === 0 ? 'Exact match' : `${r.difference > 0 ? '+' : '−'}${Math.abs(r.difference)} ${r.unit}`);
    const wantRows = (c) => c.rows.map((r) => [r.dim, `${r.reference} ${r.unit}`, `${r.target} ${r.unit}`, signedWords(r), r.fitWords || '—']);
    /* the item's whole chart, behind its one control: [its words, aria-expanded, is the chart in view] */
    const fullChart = (page, id) => page.evaluate((i) => {
      const t = document.getElementById(`${i}-toggle`);
      return [t && t.textContent, t && t.getAttribute('aria-expanded'), document.getElementById(i).checkVisibility()];
    }, id);
    /* the card's one disclosure: its state, what it holds, and that none of it is said outside it */
    const detailsNow = (page) => page.evaluate(() => {
      const card = document.getElementById('fit-compare');
      const all = [...card.querySelectorAll(':scope > details')];
      const d = card.querySelector('.ff-prelim-details');
      /* the item's chart answer has a disclosure of its own in it ("Source details"), drawn by size-chart.js */
      const its = (s) => [...d.querySelectorAll(s)].filter((n) => !n.closest('.size-chart-details'));
      const said = (s) => its(s).map((n) => n.textContent);
      const rest = card.cloneNode(true);
      rest.querySelectorAll('details').forEach((n) => n.remove());
      const held = [...said('li'), ...said('.ff-prelim-source')];
      return { summaries: all.map((n) => n.querySelector('summary').textContent), open: d.open,
        heads: [...d.querySelectorAll('.ff-limits-title')].filter((n) => !n.parentElement.hidden).map((n) => n.textContent),
        kind: said('.ff-prelim-kind li'), methods: said('.ff-size-how li'), limits: said('.ff-prelim-limits li'), review: said('.ff-prelim-review li'), source: said('.ff-prelim-source')[0] || null,
        links: its('a').map((a) => [a.getAttribute('href'), a.target, a.rel]),
        shown: its('li, .ff-prelim-source, a').map((n) => n.checkVisibility()),
        outside: held.filter((t) => rest.textContent.includes(t)).concat(/Calculated from|What is compared|How these measurements are taken|Limits of this comparison|Sources and review|reviewed/.test(rest.textContent) ? ['outside'] : [], [...rest.querySelectorAll('a')].map((a) => a.href)),
        twice: held.filter((t, i) => held.indexOf(t) !== i) };
    });
    const DETAILS = 'Details & limitations';
    const PARTS = ['What is compared', 'How these measurements are taken', 'Limits of this comparison', 'Sources and review'];
    const NO_METHODS = PARTS.filter((t) => t !== PARTS[1]);
    const UNREVIEWED = 'Fynd hasn’t reviewed either of these size charts yet, so this is a preliminary comparison, not a verified result.';
    const linksOf = (p) => [p.reference, p.target].map((s) => [s.chart.source, '_blank', 'noopener noreferrer']);
    /* closed on a fresh result, with nothing in it shown or said elsewhere; opened with the keyboard, everything is in view */
    const openDetails = async (page, p, before) => {
      const closed = await detailsNow(page);
      assert.deepStrictEqual([closed.summaries, closed.open, closed.heads, closed.outside, closed.twice], [[...(before || []), DETAILS], false, PARTS, [], []]);
      assert.ok(closed.shown.length && closed.shown.every((v) => !v), 'all of it folded');
      await page.focus('#fit-compare .ff-prelim-details > summary');
      await page.keyboard.press('Enter');
      const open = await detailsNow(page);
      assert.ok(open.open && open.shown.every((v) => v), 'all of it in view');
      assert.deepStrictEqual(open.links, linksOf(p));
      [p.reference, p.target].forEach((s) => assert.ok(open.review.includes(`${s.words}: size chart ${s.chart.provenance}.`), JSON.stringify(open.review)));
      assert.strictEqual(open.review[open.review.length - 1], UNREVIEWED, 'said plainly, once');
      return open;
    };
    /* the item's garment chart under a body-chart result: its heading, line, columns and rows; the rows marked
       (tinted) and labelled; where it stands on the card; how many such tables the page holds */
    const BODY = 'Show body-size chart';
    const garmentNow = (page) => page.evaluate(() => {
      const s = document.querySelector('#fit-compare > .ff-garment');
      if (!s) return null;
      const label = (tr) => tr.firstElementChild.firstChild.textContent;
      const trs = [...s.querySelectorAll('tbody tr')];
      const tag = (tr) => { const t = tr.querySelector('.ff-row-tag'); return t && t.checkVisibility() ? t.textContent : ''; };
      const note = document.querySelector('#fit-compare .ff-garment-note');
      return { title: s.querySelector('h3').textContent, meta: s.querySelector('.size-chart-meta').textContent, columns: [...s.querySelectorAll('thead th')].map((t) => t.textContent),
        rows: trs.map((tr) => [label(tr), ...[...tr.querySelectorAll('td')].map((td) => td.textContent)]),
        marked: trs.filter((tr) => tr.classList.contains('is-estimated')).map(label), tags: trs.filter(tag).map((tr) => [label(tr), tag(tr)]),
        after: s.previousElementSibling.className, inView: s.checkVisibility(), note: [note.textContent, note.classList.contains('sr-only')],
        tables: document.querySelectorAll('.size-chart-table[data-measures="finished-garment"]').length, card: document.getElementById('ffi-found').checkVisibility() };
    });
    /* a record's own garment chart as its page must show it */
    const garmentOf = (code) => {
      const g = recordOf(code).charts.garment;
      const dims = Object.keys(g.dimensions);
      return { columns: ['Size', ...dims.map((d) => g.dimensions[d].label)], rows: recordOf(code).sizes.map((s) => [s, ...dims.map((d) => g.sizes[s][d].text)]) };
    };
    const sizePressed = (page) => page.$$eval('#fit-compare .ff-size-pill[aria-pressed="true"]', (bs) => bs.map((b) => b.dataset.size));
    const sizeShown = (page, size) => page.waitForFunction((s) => { const t = document.querySelector('#fit-compare .ff-size-title'); return t && t.textContent === `How Size ${s} Compares`; }, size);

    await test('production (approvals.json empty): UNIQLO’s oversized hoodie M → its pullover hoodie — the closest chart match from the two garment charts under one trust badge, never recommended or verified; any size checked by the server, its signed differences and fit words as sent, the methods and the whole chart folded away; a size that can’t be fetched says so and can be retried', async () => {
      assert.deepStrictEqual(approvals, [], 'nothing approved');
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'E471808-000', 'M');
      await pickItem(page, 'uniqlo hoodie', 'E475378-000');
      const want = earlyAnswer(UQ_OVERSIZED, 'M', UQ_HOODIE);
      const a = await answerShown(page);
      assert.deepStrictEqual([a.verdict, a.title], ['preliminary', HERO(want.estimatedSize)]);
      assert.deepStrictEqual(await badges(page), [OFFICIAL]);
      assert.strictEqual(await page.getAttribute('#fit-compare .ff-prelim-label', 'data-verification-status'), 'UNVERIFIED_PRELIMINARY');
      assert.strictEqual(await page.textContent('#fit-compare .ff-explain'), 'UNIQLO Size L is the closest chart match to your saved UNIQLO Size M across chest, length, and sleeve measurements.');
      assert.deepStrictEqual(want.dimensionsCompared, ['chestWidth', 'bodyLength', 'sleeveLength'], 'the three the server compared, and no other');
      /* neither product is introduced again on the card: each is named above it, by its own line and header */
      const front = await frontText(page);
      assert.ok(!front.includes(want.reference.words) && !front.includes(want.target.words), front);
      assert.deepStrictEqual(await matched(page, '#fit-compare dl'), []);
      assert.strictEqual(await againstNow(page), 'Comparing against: UNIQLO Sweat Oversized Pullover Hoodie · Size M');
      assert.strictEqual(await page.textContent('#ffi-head .ffi-name'), 'Sweat Pullover Hoodie');
      /* the long disclaimer is gone; that the charts are unreviewed waits in the details (openDetails) */
      assert.ok(!a.text.includes(want.disclaimer));
      assert.doesNotMatch(a.text, /isn’t a verified match|Nobody has checked|unchecked|checked yet/);
      assert.doesNotMatch(front, /Recommended|Best Fit|Go with|Verified|Estimated size|confidence|Reliability|guarantee|will fit|reviewed/i);
      assert.strictEqual(want.comparisonType, 'garment-to-garment');
      /* the item's whole chart waits behind one control: opened, it is the same chart, every size; folded again */
      assert.deepStrictEqual(await fullChart(page, 'ffi-stored-chart'), ['View full UNIQLO size chart', 'false', false]);
      await page.focus('#ffi-stored-chart-toggle');
      await page.keyboard.press('Enter');
      assert.deepStrictEqual(await fullChart(page, 'ffi-stored-chart'), ['Hide full UNIQLO size chart', 'true', true]);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-stored-chart-toggle', 'focus stays on the control');
      assert.deepStrictEqual(await page.$$eval('#ffi-stored-chart .size-chart-table[data-measures="finished-garment"] tbody th', (ts) => ts.map((t) => t.textContent)), recordOf('E475378-000').sizes);
      assert.deepStrictEqual(await page.$$eval('#ffi-stored-chart summary', (ss) => ss.map((s) => s.textContent)), ['How these measurements are taken', 'Show body-size chart', 'How these measurements are taken', 'Source details'], 'the garment’s methods, the body chart and its own, the source');
      await page.click('#ffi-stored-chart-toggle');
      assert.deepStrictEqual(await fullChart(page, 'ffi-stored-chart'), ['View full UNIQLO size chart', 'false', false]);
      assert.deepStrictEqual(await matched(page, '#ffi-found .is-estimated'), []);
      /* the estimate's own size is the one broken down, from the same answer: no second request */
      assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-pill', (bs) => bs.map((b) => b.textContent)), recordOf('E475378-000').sizes);
      assert.deepStrictEqual([await sizePressed(page), await breakdownNow(page), seen.estimate.length], [['L'], { title: 'How Size L Compares', rows: wantRows(want.sizeCheck) }, 1]);
      assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-table thead th', (ts) => ts.map((t) => [t.scope, t.textContent])), ['Measurement', 'Your garment', 'This size', 'Difference', 'Fit'].map((t) => ['col', t]));
      assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-fit-badge', (bs) => bs.map((b) => b.dataset.fit)), want.sizeCheck.rows.map((r) => r.fitClass), 'the server’s own class for each');
      /* one disclosure: the methods, the limits (how each chart reached Fynd, then the server's own), both
         charts linked. The measurement not compared is named in view; why, once, among the limits */
      const details = await openDetails(page, want);
      assert.deepStrictEqual(details.kind, ['This compares finished-garment charts: the measurements of the clothes themselves, not of the body.']);
      assert.deepStrictEqual(details.methods, want.sizeCheck.rows.map((r) => `${r.label}: ${r.methodWords}.`));
      assert.strictEqual(details.source, 'Calculated from UNIQLO’s published size charts: Sweat Oversized Pullover Hoodie and Sweat Pullover Hoodie.');
      assert.deepStrictEqual(want.sizeCheck.notCompared.map((x) => x.label), ['Shoulders']);
      assert.strictEqual(details.limits.filter((t) => /^Compared on chest, length, sleeves only/.test(t) && t.includes(`shoulders: ${want.sizeCheck.notCompared[0].why}`)).length, 1);
      assert.ok(details.limits.some((t) => /don't guarantee the same fit/.test(t)) && details.limits.some((t) => /isn’t a recommendation/.test(t)));
      want.limitations.filter((t) => !/Nobody has checked|haven't been checked yet/.test(t)).forEach((t) => assert.ok(details.limits.includes(t), t));
      assert.deepStrictEqual(await matched(page, '#fit-compare .ff-breakdown-method'), []);
      assert.ok(await page.isVisible('#fit-compare .ff-size-skipped'));
      assert.strictEqual(await page.textContent('#fit-compare .ff-size-skipped'), 'Not compared: shoulders.');
      /* another size: asked of the server by that exact label, its figures drawn as sent */
      await page.click('#fit-compare .ff-size-pill[data-size="XL"]');
      await sizeShown(page, 'XL');
      assert.deepStrictEqual([seen.estimate.length, seen.estimate[1].body.targetSize, seen.estimate[1].body.ownedRecordId], [2, 'XL', UQ_OVERSIZED]);
      assert.deepStrictEqual([await sizePressed(page), await breakdownNow(page)], [['XL'], { title: 'How Size XL Compares', rows: wantRows(earlyAnswer(UQ_OVERSIZED, 'M', UQ_HOODIE, 'XL').sizeCheck) }]);
      assert.deepStrictEqual([await badges(page), await page.getAttribute('#fit-compare .ff-size-out', 'aria-live')], [[OFFICIAL], 'polite'], 'the one badge stays; the new size is announced');
      assert.deepStrictEqual(await detailsNow(page), details, 'still the one disclosure, open, nothing lost or said twice');
      assert.strictEqual((await answerShown(page)).title, a.title, 'checking a size never changes the estimate');
      /* one already checked is not asked for again */
      await page.click('#fit-compare .ff-size-pill[data-size="L"]');
      await sizeShown(page, 'L');
      assert.strictEqual(seen.estimate.length, 2);
      /* the service fails for one size: said so, no figure left from another size; then it answers */
      await page.route(/estimate=1/, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
      await page.click('#fit-compare .ff-size-pill[data-size="S"]');
      await page.waitForFunction(() => /Size S couldn’t be checked just now/.test(document.querySelector('#fit-compare .ff-size-out').textContent));
      assert.deepStrictEqual([await breakdownNow(page), await badges(page)], [{ title: null, rows: [] }, [OFFICIAL]]);
      const failed = await detailsNow(page);
      assert.deepStrictEqual([failed.open, failed.heads, failed.methods, failed.limits], [true, NO_METHODS, [], details.limits], 'no method left from another size; the limits stay');
      await page.unroute(/estimate=1/);
      await page.click('#fit-compare .ff-size-pill[data-size="S"]');
      await sizeShown(page, 'S');
      assert.deepStrictEqual((await detailsNow(page)).methods, details.methods);
      /* closed by the shopper, it stays closed with another size */
      await page.click('#fit-compare details > summary');
      await page.click('#fit-compare .ff-size-pill[data-size="L"]');
      await sizeShown(page, 'L');
      assert.strictEqual((await detailsNow(page)).open, false);
      assert.deepStrictEqual(seen.compare, [], 'the verified comparison is never asked');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a size chosen while another is still being checked: the last one chosen is what’s shown, whatever order the answers come in', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'E471808-000', 'M');
      await pickItem(page, 'uniqlo hoodie', 'E475378-000');
      let letGo;
      const held = new Promise((r) => { letGo = r; });
      await page.route(/estimate=1/, async (route) => { if (JSON.parse(route.request().postData()).targetSize === 'XS') await held; return route.continue(); });
      const slow = page.waitForResponse((r) => /estimate=1/.test(r.url()) && JSON.parse(r.request().postData()).targetSize === 'XS');
      await page.click('#fit-compare .ff-size-pill[data-size="XS"]');
      await page.waitForFunction(() => /Checking size XS/.test(document.querySelector('#fit-compare .ff-size-out').textContent));
      assert.deepStrictEqual(await badges(page), [OFFICIAL], 'the card’s one badge, while it waits too');
      await page.click('#fit-compare .ff-size-pill[data-size="XXL"]');
      await sizeShown(page, 'XXL');
      letGo();
      await (await slow).finished();
      await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
      assert.deepStrictEqual([await sizePressed(page), (await breakdownNow(page)).title], [['XXL'], 'How Size XXL Compares']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('no size inside the limits: "no size fits like yours" under the badge, no size named in the title, each size still checkable', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      /* Carhartt's 3XL chest range lies above everything UNIQLO's chart covers */
      await ownByLabel(page, 'K121', '3XL');
      await pickItem(page, 'uniqlo hoodie', 'E475378-000');
      const a = await answerShown(page);
      assert.deepStrictEqual([a.verdict, a.title], ['preliminary-no-match', 'Preliminary check: no size fits like yours']);
      assert.deepStrictEqual(await badges(page), [OFFICIAL]);
      assert.doesNotMatch(await frontText(page), /Size Estimate|Chart Match|Recommended|Verified/i);
      assert.deepStrictEqual(await matched(page, '#fit-compare .ff-hero-size, #fit-compare .ff-hero-label'), [], 'no size is announced');
      assert.match(await page.textContent('#fit-compare .ff-explain'), /^The chest range Carhartt’s chart gives size 3XL is above everything UNIQLO’s chart covers/);
      assert.deepStrictEqual([await sizePressed(page), (await breakdownNow(page)).rows[0][3]], [['3XL'], 'Above range']);
      assert.strictEqual(await page.textContent('#fit-compare .ff-size-out .ff-size-note'), 'Carhartt’s chart puts your Size 3XL at a larger chest than UNIQLO’s puts Size 3XL.');
      /* what the clothes measure is shown all the same, with no size called a match: only the one looked at is marked */
      let shown = await garmentNow(page);
      assert.deepStrictEqual([shown.rows, shown.marked, shown.tags, shown.tables, shown.card], [garmentOf('E475378-000').rows, ['3XL'], [['3XL', 'Selected']], 1, false]);
      await page.click('#fit-compare .ff-size-pill[data-size="XL"]');
      await sizeShown(page, 'XL');
      shown = await garmentNow(page);
      assert.deepStrictEqual([shown.marked, shown.tags], [['XL'], [['XL', 'Selected']]]);
      assert.strictEqual((await answerShown(page)).verdict, 'preliminary-no-match', 'still no size');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('an item with Regular and Tall sizes (Nike Club): only the compared chart’s own sizes can be checked, and switching the body-size guide’s Regular | Tall or in | cm changes neither the estimate nor the size checked, and asks nothing', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'E475378-000', 'M');
      await pickItem(page, 'nike club hoodie', 'FN3859');
      assert.strictEqual((await answerShown(page)).verdict, 'preliminary');
      assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-pill', (bs) => bs.map((b) => b.textContent)), recordOf('FN3859').sizes, 'no Tall size offered');
      await page.click('#fit-compare .ff-size-pill[data-size="L"]');
      await sizeShown(page, 'L');
      const before = [await sizePressed(page), await breakdownNow(page), (await answerShown(page)).title];
      /* a body chart beside a body chart is a comparison: the guide folds behind its control, and opens whole */
      assert.deepStrictEqual(await fullChart(page, 'ffi-body-chart'), ['View full Nike size chart', 'false', false]);
      await page.click('#ffi-body-chart-toggle');
      assert.deepStrictEqual(await fullChart(page, 'ffi-body-chart'), ['Hide full Nike size chart', 'true', true]);
      await page.click('#ffi-sct .ffi-sct-cut[data-cut="tall"]');
      await page.click('#ffi-sct .ffi-sct-pill[data-size="L Tall"]');
      await page.click('#ffi-sct .ffi-sct-unit[data-unit="cm"]');
      assert.match(await page.textContent('#ffi-sct .ffi-sct-sel-title'), /L Tall/, 'the guide’s own view still works');
      assert.strictEqual(await page.getAttribute('#ffi-sct .ffi-sct-unit[data-unit="cm"]', 'aria-pressed'), 'true');
      assert.deepStrictEqual([await sizePressed(page), await breakdownNow(page), (await answerShown(page)).title], before);
      assert.deepStrictEqual(seen.estimate.map((e) => e.body.targetSize), [undefined, 'L']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('on a phone (375px): the preliminary card, its badge, the size buttons and the breakdown fit the screen', async () => {
      const page = await openPage({ width: 375, height: 812 }, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'E471808-000', 'M');
      await pickItem(page, 'uniqlo hoodie', 'E475378-000');
      const geo = await page.evaluate(() => {
        const w = window.innerWidth;
        const inside = (n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.left >= -0.5 && b.right <= w + 0.5; };
        return { page: document.documentElement.scrollWidth - w, all: ['#fit-compare', '#fit-compare > .ff-prelim-label', '#fit-compare .fit-compare-title', '#fit-compare .ff-size-out .size-chart-scroll', '#ffi-stored-chart-toggle'].every((s) => inside(document.querySelector(s))), fits: [...document.querySelectorAll('#fit-compare .ff-fit-badge')].every((b) => b.getBoundingClientRect().right <= document.querySelector('#fit-compare .size-chart-scroll').getBoundingClientRect().right + 0.5), pills: [...document.querySelectorAll('#fit-compare .ff-size-pill')].every((b) => inside(b) && b.getBoundingClientRect().height >= 44 && b.getBoundingClientRect().width >= 44) };
      });
      assert.deepStrictEqual(geo, { page: 0, all: true, fits: true, pills: true });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the very product owned picked as the item: in the size owned, "You already own this exact product" and no verdict or zero differences; in another size, the server’s own comparison against the size owned — by record id, garment charts and body charts alike', async () => {
      for (const [code, id, query, kind] of [['E471808-000', UQ_OVERSIZED, 'uniqlo oversized', 'garment'], ['FN3859', NIKE_ID, 'nike club hoodie', 'body']]) {
        const page = await openPage(null, null, null, { step: 1 });
        const seen = asks(page);
        await page.waitForSelector('#ffr-search');
        await ownByLabel(page, code, 'M');
        await pickItem(page, query, code);
        const want = earlyAnswer(id, 'M', id);
        assert.deepStrictEqual([want.reference.id, want.target.id, want.sizeCheck.size], [id, id, 'M']);
        const brand = want.target.brand;
        const own = async () => {
          const a = await answerShown(page);
          assert.deepStrictEqual([a.verdict, a.title], ['preliminary-same-product', 'You already own this exact product in Size M.']);
          assert.doesNotMatch(a.text, /Best Chart Match|closest chart|closest eligible|Exact match|How Size|isn’t a verified match/);
          assert.deepStrictEqual([await sizePressed(page), await breakdownNow(page)], [['M'], { title: null, rows: [] }]);
          assert.deepStrictEqual(await badges(page), ['Official Brand Size Guide'], 'one record, one chart');
        };
        await own();
        const details = await detailsNow(page);
        assert.deepStrictEqual([details.summaries, details.open, details.heads, details.source], [[DETAILS], false, NO_METHODS, `Calculated from ${brand}’s published size chart.`], 'no size compared: no methods');
        assert.strictEqual(details.review[1], 'Fynd hasn’t reviewed this size chart yet, so this is a preliminary comparison, not a verified result.');
        assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-pill', (bs) => bs.map((b) => b.textContent)), want.sizes, 'every size still offered');
        await page.focus('#fit-compare .ff-size-pill[data-size="L"]');
        await page.keyboard.press('Enter');
        await sizeShown(page, 'L');
        const check = earlyAnswer(id, 'M', id, 'L').sizeCheck;
        assert.deepStrictEqual([(await answerShown(page)).title, await sizePressed(page)], ['Same product as your saved garment (Size M). You’re checking Size L.', ['L']]);
        assert.deepStrictEqual(await breakdownNow(page), { title: 'How Size L Compares', rows: kind === 'garment' ? wantRows(check)
          : check.rows.map((r) => [r.dim, `${setText(r.reference)} ${r.referenceUnit}`, `${setText(r.target)} ${r.targetUnit}`, 'Below range']) });
        assert.strictEqual(await page.getAttribute('#fit-compare .fit-compare-title', 'aria-live'), 'polite', 'the new line is announced');
        assert.deepStrictEqual(seen.estimate.map((e) => e.body.targetSize), [undefined, 'L'], 'that size asked of the server');
        /* back to the size owned: nothing more asked, nothing left of the other size */
        await page.click('#fit-compare .ff-size-pill[data-size="M"]');
        await own();
        assert.strictEqual(seen.estimate.length, 2);
        assert.deepStrictEqual(seen.compare, []);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('the whole chart folds only under a comparison: one that stands, then a garment that can’t be compared, then a service error — open again each time nothing is compared', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'E471808-000', 'M');
      await pickItem(page, 'uniqlo hoodie', 'E475378-000');
      assert.deepStrictEqual(await fullChart(page, 'ffi-stored-chart'), ['View full UNIQLO size chart', 'false', false]);
      /* the item kept, the garment let go and another picked */
      const regarment = async (code) => {
        await page.click('#ff-against-change');
        await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
        await page.click('#ffr-change');
        await ownByLabel(page, code, 'M');
        await page.waitForSelector('#fit-result:not([hidden]) #fit-compare[data-verdict]:not([data-verdict="loading"])');
      };
      /* Zara's chart shares too few measurements with it */
      await regarment('00761810');
      assert.strictEqual((await answerShown(page)).verdict, 'estimate-unavailable');
      assert.deepStrictEqual(await fullChart(page, 'ffi-stored-chart'), ['Hide the published measurements', 'true', true]);
      assert.deepStrictEqual(await matched(page, '#fit-compare .ff-prelim-label, #fit-compare .ff-size-pill'), []);
      await regarment('E475377-000');
      assert.strictEqual((await answerShown(page)).verdict, 'preliminary');
      assert.deepStrictEqual(await fullChart(page, 'ffi-stored-chart'), ['View full UNIQLO size chart', 'false', false]);
      await page.route(/estimate=1/, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
      await regarment('E471808-000');
      assert.strictEqual((await answerShown(page)).verdict, 'error');
      assert.strictEqual((await fullChart(page, 'ffi-stored-chart'))[2], true, 'an error compares nothing');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('production (approvals.json empty): Nike FN3859 M kept by its label, Carhartt K121 picked in step 2 — the server asked for an estimate with the exact owned product and nothing measured; no verified size, only the closest chart match from the two body charts, under one badge; nothing compared garment to garment; Change goes back to step 1, the item kept', async () => {
      assert.deepStrictEqual(approvals, [], 'nothing approved');
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'FN3859', 'M');
      assert.strictEqual(await againstNow(page), 'Comparing against: Nike Club · Size M');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffq-input', 'the item search, focused');
      await pickItem(page, 'carhartt hoodie', 'K121');
      const a = await answerShown(page);
      const want = earlyAnswer(NIKE_ID, 'M', CARHARTT_ID);
      assert.strictEqual(want.comparisonType, 'body-to-body-chart');
      assert.deepStrictEqual([a.verdict, a.title], ['preliminary', HERO(want.estimatedSize)]);
      assert.deepStrictEqual(await badges(page), [OFFICIAL]);
      const details = await openDetails(page, want);
      assert.strictEqual(details.source, 'Calculated from Nike’s published size chart and Carhartt’s published size chart.');
      /* a body chart beside a body chart: both published ranges, no difference and no tighter or roomier */
      assert.deepStrictEqual(await breakdownNow(page), { title: `How Size ${want.estimatedSize} Compares`, rows: [['chest', '37.5–41 in', `${want.sizeCheck.rows[0].target} in`, 'Range match']] });
      assert.ok(!/checked by Fynd yet/.test(await page.textContent('#ffi-found')), 'not said again on the item’s card');
      assert.deepStrictEqual(await chips(page), [['inside', 'Range match', true]], 'where the range falls, never a fit class');
      /* Carhartt gives one chest per size: that its range is Fynd's estimate stays with the methods */
      assert.ok(details.methods.includes(`Body chest: ${want.sizeCheck.rows[0].estimated}.`));
      /* the item's own published body-size guide, whole, behind its control — no size picked out on it */
      assert.deepStrictEqual(await fullChart(page, 'ffi-body-chart'), ['View full Carhartt size chart', 'false', false]);
      await page.click('#ffi-body-chart-toggle');
      assert.strictEqual(await page.isVisible('#ffi-found #ffi-sct'), true);
      assert.deepStrictEqual(await matched(page, '#ffi-found .is-estimated'), [], 'no size marked without an OK estimate');
      assert.doesNotMatch(a.text, /Estimated size|Recommended size|Closest size|verified garment|Verified Fit Match|confidence/i, 'no recommendation, no confidence, nothing called verified');
      assert.strictEqual(a.store, recordOf('K121').product.url);
      assert.strictEqual(seen.estimate.length, 1);
      const sent = seen.estimate[0];
      assert.match(sent.url, new RegExp(`product=${CARHARTT_ID}&estimate=1`));
      assert.deepStrictEqual([sent.body.ownedRecordId, sent.body.reference.type, sent.body.reference.garment.anchor.size, sent.body.reference.garment.anchor.product.url, sent.body.reference.garment.anchor.measurements],
        [NIKE_ID, 'hoodies', 'M', recordOf('FN3859').product.url, undefined], 'the exact product owned, its label, nothing measured');
      assert.deepStrictEqual(seen.compare, [], 'never compared garment to garment');
      /* Change: back to step 1 — the garment's sizes to change, the item still chosen */
      await page.click('#ff-against-change');
      await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[aria-pressed="true"][data-size="M"]');
      assert.strictEqual(await page.isHidden('#fit-result'), true, 'its result goes with it');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.recordId()), CARHARTT_ID, 'the item kept');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('production (approvals.json empty): Zara’s heavyweight hoodie M → UNIQLO Sweat Oversized Pullover Hoodie (E471808-000), which share too few measurements taken the same way — the garment named once, the item’s header (photo, brand, name, kind, style code, View on store, Change item) with no catalogue words, its published finished-garment and body-size tables open at once exactly as published and kept apart, no size, difference or verdict anywhere, why said once in the result; Change and another size ask again for that size', async () => {
      assert.deepStrictEqual(approvals, [], 'nothing approved');
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, '00761810', 'M');
      const looked = page.waitForResponse((q) => /size-recommendation\?chart=/.test(q.url()));
      await pickItem(page, 'uniqlo oversized', 'E471808-000');
      const c = (await (await looked).json()).chart;
      const record = recordOf('E471808-000');
      /* 1: the garment owned, named once — step 2's own line, with its Change — and nowhere on the item's card */
      assert.strictEqual(await againstNow(page), 'Comparing against: Zara BASIC HEAVYWEIGHT HOODIE · Size M');
      assert.strictEqual(await page.isVisible('#ff-against-change'), true);
      assert.strictEqual((await page.textContent('#ff-step-target')).split(/zara/i).length - 1, 1, 'the garment owned said once in step 2');
      assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-ref'), []);
      /* 2: the item's header — what it is, in the shopper's words */
      const head = await page.$eval('#ffi-head .ffi-head', (h) => ({
        brand: h.querySelector('.ffi-brand') ? h.querySelector('.ffi-brand').textContent : null,
        name: h.querySelector('.ffi-name').textContent,
        meta: h.querySelector('.ffi-meta').textContent,
        media: Boolean(h.querySelector('.ffi-media img, .ffi-media .ffi-silhouette')),
        store: h.querySelector('.ffi-store') ? h.querySelector('.ffi-store').getAttribute('href') : null,
        change: h.querySelector('#ffi-edit') ? h.querySelector('#ffi-edit').textContent : null,
        label: h.querySelector('.ffi-provenance').textContent
      }));
      assert.deepStrictEqual(head, { brand: 'UNIQLO', name: 'Sweat Oversized Pullover Hoodie', meta: 'Hoodie · Style E471808-000', media: true, store: record.product.url, change: 'Change item', label: 'Published by UNIQLO' });
      /* 3: its published charts, open at once, every value as the server's own answer gives it */
      assert.strictEqual(await page.isHidden('#ffi-stored-chart'), false);
      const tables = await page.$$eval('#ffi-stored-chart .size-chart-table', (ss) => ss.map((sec) => ({
        name: sec.querySelector('.size-chart-name').textContent,
        measures: sec.dataset.measures,
        mark: sec.querySelector('.size-chart-pending') ? sec.querySelector('.size-chart-pending').textContent : null,
        kind: sec.querySelector('.size-chart-kind') ? sec.querySelector('.size-chart-kind').textContent : null,
        caption: sec.querySelector('caption').textContent,
        folded: Boolean(sec.closest('details.size-chart-body-more:not([open])')),
        columns: [...sec.querySelectorAll('thead th')].slice(1).map((th) => th.textContent),
        rows: [...sec.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent))
      })));
      assert.strictEqual(tables.length, c.charts.length);
      c.charts.forEach((ch) => {
        const t = tables.find((x) => x.measures === ch.measures && JSON.stringify(x.columns) === JSON.stringify(ch.columns));
        assert.ok(t, ch.measures);
        assert.deepStrictEqual(t.rows, ch.rows.map((r) => [r.size, ...r.values.map((v) => v || '—')]));
      });
      /* the garment's chart in view under one heading; the body-size chart kept apart, behind its own disclosure */
      const garment = tables.find((t) => t.measures === 'finished-garment');
      assert.deepStrictEqual([garment.name, garment.mark, garment.kind, garment.folded], ['Finished-garment measurements', 'Not yet checked by Fynd', null, false]);
      const body = tables.find((t) => t.measures === 'body');
      assert.ok(body && /body-size chart/i.test(body.name) && body.folded && /^Body measurements/.test(body.caption), JSON.stringify(body));
      /* nothing of the owned garment's chart set beside the item's */
      assert.ok(!/zara/i.test(await page.textContent('#ffi-found')), 'nothing of the garment owned on the item’s card');
      /* 4: no size, no difference, no verdict — the neutral line and why, once */
      const a = await answerShown(page);
      assert.deepStrictEqual([a.verdict, a.title], ['estimate-unavailable', 'No automatic size match yet']);
      assert.doesNotMatch(a.text, /Estimated size|Recommended size|Closest size|Low confidence|verified garment/i);
      assert.deepStrictEqual(await matched(page, '#ffi-found .ff-diff, #ffi-found .ff-scale, #ffi-found .is-estimated, #fit-compare .ff-scale, #fit-compare .ff-diff, #fit-compare .ff-breakdown'), []);
      const WHY = 'We haven’t checked the published size charts for both garments yet, so we won’t guess your size. You can inspect the published measurements below.';
      assert.strictEqual(await page.textContent('#fit-compare .ff-unavailable-why'), WHY);
      const all = await page.textContent('#ff-step-target');
      assert.strictEqual(all.split('we won’t guess your size').length - 1, 1, 'said once');
      assert.ok(!/Pending review|Stored measurements|not yet reviewed|saved measurements|Unverified|approvalOf|contentHash|manifest|not-reviewed/.test(all), 'only the shopper’s words');
      assert.strictEqual(a.store, record.product.url);
      /* asked: one estimate, the exact product owned by its label; never a garment comparison */
      assert.strictEqual(seen.estimate.length, 1);
      assert.deepStrictEqual([seen.estimate[0].body.ownedRecordId, seen.estimate[0].body.reference.garment.anchor.size, seen.estimate[0].body.reference.garment.anchor.measurements], [ZARA_HEAVY, 'M', undefined]);
      assert.deepStrictEqual(seen.compare, []);
      /* 5: Change — back to step 1, another size, Use: step 2 names it, and the estimate is asked for that size */
      await page.click('#ff-against-change');
      await page.waitForFunction(() => document.getElementById('ff-step-target').hidden);
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="L"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="L"]');
      await page.click('#ffr-use');
      await step2Open(page);
      assert.strictEqual(await againstNow(page), 'Comparing against: Zara BASIC HEAVYWEIGHT HOODIE · Size L');
      await page.waitForFunction(() => document.getElementById('fit-compare').dataset.verdict === 'estimate-unavailable' && !document.getElementById('fit-result').hidden);
      assert.strictEqual(seen.estimate.length, 2, 'asked again, for the new size');
      assert.strictEqual(seen.estimate[1].body.reference.garment.anchor.size, 'L');
      assert.deepStrictEqual(seen.compare, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('production (approvals.json empty): UNIQLO Sweat Oversized Pullover Hoodie (E471808) M → Nike Club crew (FN3886) — “Best Chart Match · Size M” from each brand’s own body-size chart, that they measure bodies and predict no fit said in the details, its figures headed as body charts; never recommended, verified or a fit; a phone fits it', async () => {
      assert.deepStrictEqual(approvals, [], 'nothing approved');
      for (const viewport of [null, { width: 375, height: 812 }]) {
        const page = await openPage(viewport, null, null, { step: 1 });
        const seen = asks(page);
        await page.waitForSelector('#ffr-search');
        await ownByLabel(page, 'E471808-000', 'M');
        await pickItem(page, 'nike club', 'FN3886');
        const want = earlyAnswer(UQ_OVERSIZED, 'M', NIKE_CREW);
        assert.deepStrictEqual([want.status, want.comparisonType, want.estimatedSize], ['estimate', 'body-to-body-chart', 'M']);
        const a = await answerShown(page);
        assert.deepStrictEqual([a.verdict, a.title], ['preliminary', HERO('M')]);
        assert.deepStrictEqual(await badges(page), [OFFICIAL]);
        /* the two published ranges behind it, as the server sent them, said once and in view */
        const WHY = 'The published body-chest ranges overlap: UNIQLO Size M is 37¾–41 in, and Nike Size M is 37.5–41 in.';
        const why = () => page.$$eval('#fit-compare > .ff-explain', (ps) => ps.map((p) => [p.textContent, p.offsetParent !== null]));
        assert.deepStrictEqual(await why(), [[WHY, true]]);
        assert.deepStrictEqual(await page.$$eval('#fit-compare > p', (ps) => ps.filter((p) => /37|41/.test(p.textContent)).length), 1, 'the ranges in one paragraph only');
        /* both published ranges, headed as body charts; no difference, no class */
        assert.deepStrictEqual(await breakdownNow(page), { title: 'How Size M Compares', rows: [['chest', '37¾–41 in', '37.5–41 in', 'Range match']] });
        assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-table thead th', (ts) => ts.map((t) => t.textContent)), ['Measurement', 'Your size’s body chart', 'This size’s body chart', 'Fit match']);
        assert.deepStrictEqual(await matched(page, '#fit-compare [data-fit], #fit-compare .ff-diff, #fit-compare .fit-compare-recommended'), []);
        assert.ok(!/24\.75|24 3\/4|49\.5/.test(a.text), 'the flat garment chest is nowhere in it');
        assert.doesNotMatch(await frontText(page), /recommended|verified|reviewed|will fit|fits a|buy size|standard fit|oversized fit|guarantee|exact|garment/i);
        /* its sizes, sources and limits kept */
        assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-pill', (bs) => bs.map((b) => b.textContent)), want.sizes);
        const details = await openDetails(page, want);
        assert.deepStrictEqual(details.methods, ['Body chest: around the body.']);
        assert.match(details.kind[0], /body-size charts: the body each size is made for, not the measurements of either garment\.$/);
        assert.match(details.kind[1], /“Range match” means the middle of your size’s chest range falls inside/);
        assert.match(details.kind[2], /doesn’t predict how it will fit\.$/);
        assert.deepStrictEqual([await why(), await badges(page)], [[[WHY, true]], [OFFICIAL]], 'what is essential stays in view');
        /* the guide folds under the comparison; the item is still never a garment to compare */
        assert.deepStrictEqual(await fullChart(page, 'ffi-body-chart'), ['View full Nike size chart', 'false', false]);
        assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
        assert.deepStrictEqual([seen.estimate.length, seen.compare.length], [1, 0]);
        if (viewport) {
          const geo = await page.evaluate(() => [document.documentElement.scrollWidth - window.innerWidth, [...document.querySelectorAll('#fit-compare > *, #fit-compare .size-chart-scroll')].every((n) => n.getBoundingClientRect().right <= window.innerWidth + 0.5)]);
          assert.deepStrictEqual(geo, [0, true]);
        }
        if (process.env.FYND_SHOTS) await (await page.$('#ff-step-target')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-uniqlo-nike-${viewport ? 'phone' : 'desktop'}.png`) });
        /* another size: the server's figures for it, the match unchanged */
        await page.click('#fit-compare .ff-size-pill[data-size="L"]');
        await sizeShown(page, 'L');
        assert.strictEqual((await answerShown(page)).title, HERO('M'));
        assert.deepStrictEqual((await breakdownNow(page)).rows[0].slice(1), ['37¾–41 in', '41–44 in', 'Below range']);
        assert.strictEqual(await page.textContent('#fit-compare .ff-size-out .ff-size-note'), 'UNIQLO’s chart puts your Size M at a smaller chest than Nike’s puts Size L.', 'whose range is the smaller, in words');
        assert.deepStrictEqual(await why(), [[WHY, true]], 'the match’s own ranges, whatever size is looked at');
        assert.deepStrictEqual(await detailsNow(page), details, 'the one disclosure, still open, as it was');
        /* other brands' real answers, drawn by the same renderer: each chart's own values and units, one
           value never called a range; with a value missing, the server's summary and no half sentence */
        if (!viewport) {
          const said = (p) => page.evaluate((x) => {
            const box = document.createElement('div');
            window.FitCompare.showPreliminary(x, box, {});
            return [...box.querySelectorAll(':scope > .ff-explain')].map((n) => n.textContent);
          }, p);
          const sentence = (p, lead, mine, its) => [`The published body-chest ${lead}: ${p.reference.brand} Size ${p.reference.size} is ${mine}, and ${p.target.brand} Size ${p.estimatedSize} is ${its}.`];
          const CARHARTT_HOODIE = recordOf('K121').id;
          const toPoint = earlyAnswer(NIKE_ID, 'M', CARHARTT_HOODIE);
          const fromPoint = earlyAnswer(CARHARTT_HOODIE, 'M', NIKE_CREW);
          const tees = earlyAnswer('hm-0685816-regular-fit-tshirt-us', 'M', 'nike-ih1121-premium-essentials-tshirt-us');
          [toPoint, fromPoint, tees].forEach((p) => assert.deepStrictEqual([p.status, p.comparisonType], ['estimate', 'body-to-body-chart']));
          const row = (p) => p.sizeCheck.rows[0];
          assert.match(row(toPoint).target, /^\d+$/);
          assert.deepStrictEqual(await said(toPoint), sentence(toPoint, 'sizes are close', '37.5–41 in', `${row(toPoint).target} in`));
          assert.match(row(fromPoint).reference, /^\d+$/);
          assert.deepStrictEqual(await said(fromPoint), sentence(fromPoint, 'sizes are close', `${row(fromPoint).reference} in`, `${row(fromPoint).target.replace(' - ', '–')} in`));
          assert.deepStrictEqual(await said(tees), sentence(tees, 'ranges overlap', `${row(tees).reference.replace('-', '–')} in`, `${row(tees).target.replace(' - ', '–')} in`));
          const part = JSON.parse(JSON.stringify(want));
          part.sizeCheck.rows[0].referenceUnit = null;
          assert.deepStrictEqual(await said(part), [want.summary]);
          /* an overlap is claimed only on the server's "inside": a match whose own range falls off the
             size's (the ends of the charts), or with no position at all, gets the server's summary */
          const off = earlyAnswer(NIKE_CREW, '3XL', UQ_HOODIE);
          assert.deepStrictEqual([off.status, row(off).position], ['estimate', 'above']);
          assert.deepStrictEqual(await said(off), [off.summary]);
          const unplaced = JSON.parse(JSON.stringify(want));
          unplaced.sizeCheck.rows[0].position = null;
          assert.deepStrictEqual(await said(unplaced), [want.summary]);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('production: Nike Club crew (FN3886) M → UNIQLO Sweat Pullover Hoodie (E475378), which publishes both charts — body against body, said in view; its finished-garment chart whole right under the result, M marked “Best match”; any other size marked “Selected” there at once, the match kept; the body figures behind “Show body-size chart”, which stays as left; a phone fits it', async () => {
      for (const viewport of [null, { width: 375, height: 812 }]) {
        const page = await openPage(viewport, null, null, { step: 1 });
        await page.waitForSelector('#ffr-search');
        await ownByLabel(page, 'FN3886', 'M');
        await pickItem(page, 'uniqlo hoodie', 'E475378-000');
        const want = earlyAnswer(NIKE_CREW, 'M', UQ_HOODIE);
        assert.deepStrictEqual([want.status, want.comparisonType, want.estimatedSize, want.verificationStatus], ['estimate', 'body-to-body-chart', 'M', 'UNVERIFIED_PRELIMINARY']);
        const a = await answerShown(page);
        assert.deepStrictEqual([a.verdict, a.title], ['preliminary', HERO('M')]);
        assert.deepStrictEqual(await badges(page), [OFFICIAL]);
        const inView = () => page.$$eval('#fit-compare > p', (ps) => ps.filter((p) => p.checkVisibility()).map((p) => p.textContent));
        const said = ['The published body-chest ranges overlap: Nike Size M is 37.5–41 in, and UNIQLO Size M is 37¾–41 in.', OFFICIAL];
        assert.deepStrictEqual(await inView(), said);
        /* the body chest alone: no garment figure, difference or fit word */
        assert.deepStrictEqual(await breakdownNow(page), { title: 'How Size M Compares', rows: [['chest', '37.5–41 in', '37¾–41 in', 'Range match']] });
        assert.deepStrictEqual([await chips(page), await page.$$('#fit-compare [data-fit]')], [[['inside', 'Range match', false]], []], 'behind its disclosure');
        /* the item's own clothes, whole and as published, right under the result: once on the page */
        const garment = garmentOf('E475378-000');
        const first = await garmentNow(page);
        assert.deepStrictEqual(first, { title: 'Finished-garment measurements', meta: 'Published by UNIQLO · Inches', columns: garment.columns, rows: garment.rows, marked: ['M'], tags: [['M', 'Best match']],
          after: 'ff-prelim-label', inView: true, note: ['Size M is marked in the finished-garment measurements.', true], tables: 1, card: false });
        assert.deepStrictEqual([garment.columns.length, garment.rows.length, garment.rows.find((r) => r[0] === 'M')], [5, 8, ['M', '26 ¾', '20', '23 ½', '34 ¾']]);
        const shoot = async (name) => { if (process.env.FYND_SHOTS) await (await page.$('#fit-compare')).screenshot({ path: path.join(process.env.FYND_SHOTS, `garment-${name}-${viewport ? 'phone' : 'desktop'}.png`) }); };
        const fits = () => page.evaluate(() => [document.documentElement.scrollWidth - window.innerWidth, (() => { const w = document.querySelector('.ff-garment .size-chart-scroll'); return w.scrollWidth - w.clientWidth; })(),
          [...document.querySelectorAll('#fit-compare *')].filter((n) => n.checkVisibility() && !n.classList.contains('sr-only') && n.getBoundingClientRect().right > window.innerWidth + 0.5).length]);
        assert.deepStrictEqual(await fits(), [0, 0, 0], 'nothing wider than the screen, the table included');
        await shoot('M');
        /* another size: marked at once, before the server answers for its body figures; the match stays the match */
        const pending = [];
        await page.route('**/api/size-recommendation?*estimate=1*', (r) => { pending.push(r); });
        const asked = [];
        /* every API request but FyndMetrics' counters: only the two body checks may be among them */
        page.on('request', (r) => { if (/\/api\//.test(r.url()) && sizingCall(r.url()) !== 'telemetry') asked.push(r.url()); });
        for (const size of ['L', 'XXL']) {
          await page.click(`#fit-compare .ff-size-pill[data-size="${size}"]`);
          const now = await garmentNow(page);
          assert.deepStrictEqual([now.marked, now.tags.slice().sort(), now.rows, now.tables, (await answerShown(page)).title], [[size], [['M', 'Best match'], [size, 'Selected']].sort(), garment.rows, 1, HERO('M')]);
          assert.deepStrictEqual(now.note, [`Size ${size} is marked in the finished-garment measurements.`, true]);
          if (size === 'L') assert.deepStrictEqual(await fits(), [0, 0, 0]);
          await shoot(size);
        }
        assert.ok(asked.length === 2 && asked.every((u) => sizingCall(u) === 'estimate'), `one body check for each new size, and nothing for the chart: ${asked}`);
        /* L's answer comes last: XXL, the size chosen last, is what stands */
        assert.deepStrictEqual(await breakdownNow(page), { title: null, rows: [] }, 'nothing of M left while XXL is checked');
        await pending[1].continue();
        await sizeShown(page, 'XXL');
        await pending[0].continue();
        await page.unroute('**/api/size-recommendation?*estimate=1*');
        await page.waitForTimeout(150);
        assert.deepStrictEqual([(await breakdownNow(page)).title, (await garmentNow(page)).marked], ['How Size XXL Compares', ['XXL']]);
        /* a size whose body figures can't be fetched: its row still marked, and why said in view, the disclosure closed */
        await page.route('**/api/size-recommendation?*estimate=1*', (r) => r.abort());
        await page.click('#fit-compare .ff-size-pill[data-size="S"]');
        await page.waitForFunction(() => /couldn’t be checked/.test(document.querySelector('#fit-compare .ff-garment-note').textContent));
        const failed = await garmentNow(page);
        assert.deepStrictEqual([failed.marked, failed.note, await page.isVisible('#fit-compare .ff-garment-note')], [['S'], ['Body-size comparison: Size S couldn’t be checked just now. Choose it again to retry.', false], true]);
        await page.unroute('**/api/size-recommendation?*estimate=1*');
        await page.click('#fit-compare .ff-size-pill[data-size="M"]');
        await sizeShown(page, 'M');
        assert.deepStrictEqual(await garmentNow(page), first, 'back to the size matched: as it began');
        assert.strictEqual(await page.textContent('#fit-compare .ff-garment tr.is-estimated th'), 'M Best match');
        /* the body figures: closed until opened by keyboard, then the comparison and UNIQLO's whole body chart */
        const bodyNow = () => page.$eval('#fit-compare > .ff-body-chart', (d) => ({ summary: d.querySelector('summary').textContent, open: d.open,
          heads: [...d.querySelectorAll('h3, h5')].map((h) => h.textContent), meta: d.querySelector('.size-chart-meta').textContent, garment: d.querySelectorAll('[data-measures="finished-garment"]').length,
          rows: [...d.querySelectorAll('.size-chart-table tbody tr')].map((tr) => [tr.firstElementChild.firstChild.textContent, tr.querySelector('td').textContent]),
          shown: d.querySelector('.ff-size-table').checkVisibility() && d.querySelector('.size-chart-table').checkVisibility() }));
        const folded = await bodyNow();
        assert.deepStrictEqual([folded.summary, folded.open, folded.shown], [BODY, false, false]);
        await page.focus('#fit-compare > .ff-body-chart > summary');
        await page.keyboard.press('Enter');
        const body = await bodyNow();
        assert.deepStrictEqual(body, { summary: BODY, open: true, heads: ['How Size M Compares', 'Body-size chart'], meta: 'Published by UNIQLO · Inches', garment: 0,
          rows: recordOf('E475378-000').sizes.map((s) => [s, recordOf('E475378-000').charts.body.sizes[s].chest.text]), shown: true });
        assert.deepStrictEqual(await fits(), [0, 0, 0]);
        await shoot('body-open');
        /* the size leads: the largest type on the card, on a line of its own under its label */
        const hero = await page.evaluate(() => {
          const card = document.getElementById('fit-compare');
          const big = card.querySelector('h3.fit-compare-title > .ff-hero-size');
          const px = (n) => parseFloat(getComputedStyle(n).fontSize);
          return { size: big.textContent, px: px(big), next: Math.max(...[...card.querySelectorAll('*')].filter((n) => n !== big).map(px)),
            under: card.querySelector('.ff-hero-label').getBoundingClientRect().bottom <= big.getBoundingClientRect().top + 1, in: big.getBoundingClientRect().right <= window.innerWidth };
        });
        assert.deepStrictEqual([hero.size, hero.under, hero.in], ['Size M', true, true]);
        assert.ok(hero.px >= 44 && hero.px >= 2 * hero.next, JSON.stringify(hero));
        if (process.env.FYND_SHOTS) await (await page.$('#fit-compare')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-details-closed-${viewport ? 'phone' : 'desktop'}.png`) });
        const details = await openDetails(page, want, [BODY]);
        assert.deepStrictEqual([details.methods, details.source], [['Body chest: around the body.'], 'Calculated from Nike’s published size chart and UNIQLO’s published size chart.']);
        assert.strictEqual(details.kind[details.kind.length - 1], 'The finished-garment measurements are shown as extra information about this item. They weren’t used in this comparison.');
        assert.ok(details.review.includes('The finished-garment measurements are shown as published. Fynd hasn’t checked them yet.'), JSON.stringify(details.review));
        /* the item's card is out of view, so what its chart said of its source is here, once */
        await page.click('#fit-compare .ff-prelim-details .size-chart-details > summary');
        const source = await page.$eval('.size-chart-details', (d) => [d.innerText, [...d.querySelectorAll('a')].map((a) => a.href), document.querySelectorAll('.size-chart-details').length]);
        assert.match(source[0], /US · unisex sizing[\s\S]*Not yet checked by Fynd/);
        assert.ok(source[1].some((h) => /How-to-Measure/.test(h)) && source[2] === 1, JSON.stringify(source));
        await page.click('#fit-compare .ff-prelim-details .size-chart-details > summary');
        if (process.env.FYND_SHOTS) await (await page.$('#fit-compare')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-details-open-${viewport ? 'phone' : 'desktop'}.png`) });
        if (viewport) {
          const geo = await page.evaluate(() => [document.documentElement.scrollWidth - window.innerWidth, [...document.querySelectorAll('#fit-compare details, #fit-compare details *')].every((n) => n.getBoundingClientRect().right <= window.innerWidth + 0.5), [...document.querySelectorAll('#fit-compare summary')].filter((n) => n.checkVisibility()).every((n) => n.getBoundingClientRect().height >= 24)]);
          assert.deepStrictEqual(geo, [0, true, true]);
        }
        /* each size's label against its real figures, either side of the match, by keyboard; nothing left of the size before */
        for (const [size, its, chip, note] of [['S', '34¾–37¾ in', ['above', 'Above range', true], 'Nike’s chart puts your Size M at a larger chest than UNIQLO’s puts Size S.'], ['L', '41–44 in', ['below', 'Below range', true], 'Nike’s chart puts your Size M at a smaller chest than UNIQLO’s puts Size L.'], ['M', '37¾–41 in', ['inside', 'Range match', true], null]]) {
          await page.focus(`#fit-compare .ff-size-pill[data-size="${size}"]`);
          await page.keyboard.press('Enter');
          await sizeShown(page, size);
          assert.deepStrictEqual([await sizePressed(page), (await breakdownNow(page)).rows, await chips(page)], [[size], [['chest', '37.5–41 in', its, chip[1]]], [chip]]);
          assert.deepStrictEqual(await page.$$eval('#fit-compare .ff-size-out .ff-size-note', (ns) => ns.map((n) => n.textContent)), note ? [note] : []);
          assert.deepStrictEqual([(await answerShown(page)).title, await inView(), await detailsNow(page)], [HERO('M'), said, details]);
          assert.deepStrictEqual([(await bodyNow()).open, (await garmentNow(page)).marked], [true, [size]], 'open as left, both in step');
        }
        /* the chosen size: solid and dark with white type; a keyboard's focus ring shows on it and on the others */
        const look = (size) => page.evaluate((s) => { const c = getComputedStyle(document.querySelector(`#fit-compare .ff-size-pill[data-size="${s}"]`)); return [c.backgroundColor, c.color, c.outlineStyle, parseFloat(c.outlineWidth) >= 2]; }, size);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('#fit-compare .ff-size-pill[data-size="M"]')).backgroundColor === 'rgb(17, 17, 17)');
        assert.deepStrictEqual(await look('M'), ['rgb(17, 17, 17)', 'rgb(255, 255, 255)', 'solid', true]);
        await page.keyboard.press('Tab');
        assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.size), 'L');
        assert.deepStrictEqual((await look('L')).slice(1), ['rgb(0, 0, 0)', 'solid', true]);
        /* no garment figure in the body comparison, and the chart's caption says what it measures */
        assert.match(await page.textContent('#fit-compare .ff-garment caption'), /finished[- ]garment/i);
        assert.strictEqual(await page.$('#fit-compare .ff-size-out [data-measures]'), null);
        /* another item, with no garment chart: its result has none, and nothing of UNIQLO's is left */
        await page.click('#ffi-edit');
        await pickItem(page, 'carhartt hoodie', 'K121');
        await page.waitForFunction(() => /Carhartt Size/.test((document.querySelector('#fit-compare .ff-explain') || {}).textContent || ''));
        assert.deepStrictEqual([await garmentNow(page), await page.$$('#fit-compare .ff-body-chart, #fit-compare .ff-row-tag, .size-chart-table[data-measures="finished-garment"]'), (await detailsNow(page)).summaries], [null, [], [DETAILS]]);
        assert.deepStrictEqual([(await chips(page)).every((c) => c[2]), await page.isVisible('#ffi-body-chart-toggle')], [true, true], 'its body figures in view and its own chart under them, as before');
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    /* E471808 as each place keeps it, and what a closet item holds */
    const UQ_LINK = recordOf('E471808-000').product.url;
    const CLOSET_KEY = 'fynd_closet_v2';
    const closetItems = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)).items, CLOSET_KEY);
    const checkedAgain = (page) => page.waitForSelector('#ff-reference[data-restore]:not([data-restore="checking"])', { state: 'attached' });
    const attention = (page) => page.$eval('#ff-reference', (r) => (r.querySelector('.ff-ref-attention') || {}).textContent || null);
    const closetEntry = (id, code, size, extra) => {
      const r = recordOf(code);
      return Object.assign({ id, url: r.product.url, brandId: null, code: null, recordId: null, name: r.product.name, brand: r.brand, type: r.category, line: r.line, size, savedAt: '2026-11-01T10:00:00.000Z', validatedAt: null, status: 'ok', problem: null }, extra || {});
    };

    await test('the fit profile’s own saved garment, production data: UNIQLO E471808 · Size M, men’s or with no line said → Nike FN3886 asks by its kind and shows “Best Chart Match · Size M”; women’s gets no size', async () => {
      for (const line of ['men', null, 'women']) {
        const page = await openPage(null, null, null, { step: 1 });
        const seen = asks(page);
        shoppers += 1;
        await page.evaluate(async ([url, l, n]) => {
          const password = 'synthetic-shopper-passphrase-1';
          const up = await window.Account.signup({ name: 'Synthetic Shopper', email: `synthetic.saved.${n}.${Date.now()}@example.com`, password, confirmPassword: password });
          if (!up.ok) throw new Error(`signup: ${JSON.stringify(up.data || up)}`);
          const saved = await window.Account.fitProfile.answerGuide({ garments: { hoodies: { favorite: 'perfect', line: l, anchor: { brand: 'UNIQLO', size: 'M', product: { url } } } } });
          if (!saved.ok) throw new Error(`save: ${JSON.stringify(saved.data || saved)}`);
        }, [UQ_LINK, line, shoppers]);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
        const c = await page.evaluate(() => window.FindFitReference.choice());
        assert.deepStrictEqual([c.source, c.type, c.garment.line, c.garment.anchor.size, c.garment.anchor.product.url], ['saved', 'hoodies', line, 'M', UQ_LINK], 'the line’s id, not the words shown for it');
        /* the saved garment, then its kind beside it */
        assert.strictEqual(await page.textContent('#ff-reference .ff-ref-summary .ff-ref-name'), `Your garment: UNIQLO · Size M${line ? ` · ${line}’s` : ''} Hoodie`);
        assert.deepStrictEqual(await page.$$eval('#ff-reference .ff-ref-summary .ff-type-pill', (ns) => ns.map((n) => [n.textContent, n.dataset.type])), [['Hoodie', 'hoodies']]);
        await toItem(page);
        const answered = page.waitForResponse((r) => /[?&]estimate=1/.test(r.url()));
        await pickItem(page, 'nike club', 'FN3886');
        const got = await (await answered).json();
        assert.deepStrictEqual([seen.estimate.length, seen.estimate[0].body, seen.compare.length], [1, { referenceType: 'hoodies' }, 0]);
        assert.match(seen.estimate[0].url, new RegExp(`product=${NIKE_CREW}&`));
        const a = await answerShown(page);
        if (line === 'women') {
          assert.deepStrictEqual([got.preliminary.estimatedSize, got.preliminary.reasons.map((r) => r.code), a.verdict], [null, ['line-mismatch'], 'estimate-unavailable']);
        } else {
          assert.deepStrictEqual([got.estimate.owned.id, got.preliminary.comparisonType, got.preliminary.estimatedSize, got.preliminary.verificationStatus], [UQ_OVERSIZED, 'body-to-body-chart', 'M', 'UNVERIFIED_PRELIMINARY']);
          assert.deepStrictEqual([a.verdict, a.title], ['preliminary', HERO('M')]);
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('the closet on the next visit, production data (no record approved, so no wardrobe anchor listed): Nike, Zara and UNIQLO garments kept by this page are each checked again and used, none marked as needing an update — then UNIQLO M → Nike FN3886 is Size M', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      for (const code of ['FN3859', '00761810', 'E471808-000']) {
        if (await page.$('#ff-closet .ff-closet-add')) { await page.click('#ff-ref-manage'); await page.click('#ff-closet .ff-closet-add'); }
        await page.waitForSelector('#ffr-search');
        await ownByLabel(page, code, 'M');
      }
      const saved = await closetItems(page);
      assert.deepStrictEqual(saved.map((i) => [i.recordId, i.size, i.status]), [[NIKE_ID, 'M', 'ok'], [ZARA_HEAVY, 'M', 'ok'], [UQ_OVERSIZED, 'M', 'ok']]);
      const next = await page.context().newPage();
      await next.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
      assert.deepStrictEqual(await next.evaluate(async () => (await (await fetch('/api/size-recommendation?anchors=1')).json()).anchors), [], 'nothing approved to list');
      await checkedAgain(next);
      for (const item of saved) {
        await next.evaluate((id) => document.querySelector(`.ff-closet-item[data-id="${id}"] .ff-closet-use`).click(), item.id);
        await next.waitForSelector(`.ff-closet-item[data-id="${item.id}"] .ff-closet-use[aria-pressed="true"]`, { state: 'attached' });
      }
      const kept = await closetItems(next);
      assert.deepStrictEqual(kept.map((i) => [i.id, i.url, i.recordId, i.size, i.savedAt, i.status, i.problem]), saved.map((i) => [i.id, i.url, i.recordId, i.size, i.savedAt, 'ok', null]));
      assert.strictEqual(await attention(next), null);
      const seen = asks(next);
      await toItem(next);
      await pickItem(next, 'nike club', 'FN3886');
      assert.deepStrictEqual([(await answerShown(next)).title, seen.estimate[0].body.ownedRecordId, seen.estimate[0].body.reference.garment.line], [HERO('M'), UQ_OVERSIZED, 'men']);
      await page.context().close();
    });

    await test('garments already marked “isn’t listed … any more”: the mark goes by itself only once the server confirms the exact product and that size; a size it doesn’t list, an id that isn’t the link’s, a mark made for another reason, or a list that can’t be asked keeps it — nothing removed, reordered or otherwise changed', async () => {
      const said = (size) => ({ status: 'needs-update', problem: `Size ${size} isn’t listed for this garment any more. Update it with the size you own, or remove it.` });
      const inUse = closetEntry('g_aaaa0001', 'E471808-000', 'M', { brandId: 'uniqlo', code: 'E471808-000' });
      const open1 = async (items, setup) => {
        /* kept on the device by an earlier visit, then this one */
        const earlier = await openPage(null, null, setup, { step: 1 });
        await earlier.evaluate(([k, v]) => localStorage.setItem(k, v), [CLOSET_KEY, JSON.stringify({ v: 2, activeId: items[0].id, migratedFrom: null, items })]);
        const page = await earlier.context().newPage();
        page.errors = [];
        page.on('pageerror', (err) => page.errors.push(err && err.message));
        await page.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
        await checkedAgain(page);
        return page;
      };
      const same = (after, before) => assert.deepStrictEqual(after.map(({ status, problem, validatedAt, ...i }) => i), before.map(({ status, problem, validatedAt, ...i }) => i), 'only the mark may change');
      /* Nike's link with no record id, and E471808's own link alone: both confirmed */
      const two = [inUse, closetEntry('g_bbbb0002', 'FN3859', 'M', said('M')), closetEntry('g_cccc0003', 'E471808-000', 'L', said('L'))];
      let page = await open1(two);
      await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).items.every((i) => i.status === 'ok'), CLOSET_KEY);
      same(await closetItems(page), two);
      await page.waitForFunction(() => !document.querySelector('.ff-ref-attention'));
      assert.deepStrictEqual(await matched(page, '#ff-closet .ff-closet-flag--warn'), []);
      assert.strictEqual(await page.evaluate(() => window.FindFitReference.current().garment.anchor.product.url), UQ_LINK, 'the garment in use stays');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* Zara's hoodie isn't sold in 3XL; a Nike link with the crew's id is no product of Fynd's: both stay marked */
      const stay = [inUse, closetEntry('g_dddd0004', '00761810', '3XL', said('3XL')), closetEntry('g_eeee0005', 'FN3859', 'M', Object.assign({ recordId: NIKE_CREW }, said('M')))];
      page = await open1(stay);
      await page.waitForFunction(() => document.querySelector('.ff-ref-attention'));
      await page.waitForTimeout(700);
      assert.strictEqual(await attention(page), '2 saved garments need an update');
      assert.deepStrictEqual((await closetItems(page)).slice(1), stay.slice(1), 'exactly as saved');
      await page.context().close();
      /* a product Fynd holds no record of: no size list to check, said as that — never as a size gone missing */
      const unknown = Object.assign(closetEntry('g_hhhh0008', 'FN3859', 'M'), { url: 'https://shop.example.com/products/unrecorded-hoodie', brand: 'Example', name: 'Unrecorded Hoodie' });
      page = await open1([unknown]);
      const marked = (await closetItems(page))[0];
      assert.deepStrictEqual([marked.id, marked.url, marked.size, marked.status, marked.problem], [unknown.id, unknown.url, 'M', 'needs-update', 'Fynd holds no size list for this exact garment, so the size you saved can’t be checked. Update it or remove it.']);
      await page.context().close();
      /* marked for another reason, or the records' list not answered: not touched */
      const other = [inUse, closetEntry('g_ffff0006', 'FN3859', 'M', { status: 'needs-update', problem: 'Fynd doesn’t compare this kind of garment any more. Replace it or remove it.' })];
      const down = [inUse, closetEntry('g_gggg0007', 'FN3859', 'M', said('M'))];
      for (const [items, setup] of [[other, null], [down, (context) => context.route(/size-recommendation\?records=1/, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }))]]) {
        page = await open1(items, setup);
        await page.waitForFunction(() => document.querySelector('.ff-ref-attention'));
        await page.waitForTimeout(700);
        assert.deepStrictEqual([await attention(page), (await closetItems(page))[1]], ['1 saved garment needs an update', items[1]]);
        await page.context().close();
      }
    });

    await test('a saved finished-garment chart beside a body-size chart (Zara 00761810, which publishes no body chart → Nike FN3859, Carhartt K121): “Find Your [Brand] Size”, the difference explained once, pointed to the folded chest finder by its name only where the chart publishes chest ranges; one heading on the guide, its table behind its button, its Regular | Tall, in | cm and size inspection working', async () => {
      for (const [code, query, id, brand, tip] of [
        ['FN3859', 'nike club hoodie', NIKE_ID, 'Nike', 'Open “Know your chest measurement?” below to check where your measurement falls in Nike’s published body-size ranges.'],
        ['K121', 'carhartt hoodie', CARHARTT_ID, 'Carhartt', null]]) {
        const page = await openPage(null, null, null, { step: 1 });
        const seen = asks(page);
        await page.waitForSelector('#ffr-search');
        await ownByLabel(page, '00761810', 'M');
        await pickItem(page, query, code);
        /* the server's answer is what it was: no size, for this reason, in its own words */
        const early = earlyAnswer(ZARA_HEAVY, 'M', id);
        assert.deepStrictEqual([early.status, early.reasons.map((r) => r.code), early.estimatedSize], ['unavailable', ['body-vs-garment'], null]);
        const said = await page.$eval('#fit-compare', (c) => [c.dataset.verdict, ...[...c.children].map((n) => [n.className, n.textContent])]);
        const why = `${brand} publishes body measurements, while your saved Zara chart describes the finished garment. They cannot be compared directly.`;
        assert.deepStrictEqual(said, ['estimate-unavailable', ['fit-compare-title', `Find Your ${brand} Size`], ['ff-unavailable-why', why]].concat(tip ? [['ff-unavailable-tip', tip]] : []));
        /* once in the whole step: not in the tip, the chart's label or anything under it */
        assert.deepStrictEqual([await caveats(page), await caveats(page, '#ff-step-target'), await cardLabel(page)], [0, 1, BODY_SAID]);
        assert.doesNotMatch(said.flat().join(' '), /recommend|verified|best fit|\bmatch/i);
        assert.strictEqual(await guideTitle(page), `${brand} Size Guide · ${recordOf(code).bodyGuide.title.replace(/ Size Chart$/, '')}`);
        assert.strictEqual(Boolean(await finder(page)), Boolean(tip), 'the finder where the result points to it, and nowhere else');
        assert.ok(!/Enter your chest measurement below/.test(await page.textContent('#ff-step-target')), 'no box to type in is promised while it is folded');
        if (tip) {
          const [name, open, boxInView] = await chestFold(page);
          assert.ok(tip.includes(`“${name}”`), 'the disclosure by its own words');
          assert.deepStrictEqual([open, boxInView], [false, false], 'folded until the shopper opens it');
        }
        /* the sizes in view, the whole table behind its own button */
        assert.deepStrictEqual([await page.isVisible('#ffi-sct .ffi-sct-pills'), await tableNow(page), await page.$('#ffi-body-chart-toggle')], [true, ['View full size table', 'false', false], null]);
        if (process.env.FYND_SHOTS) await (await page.$('#ff-step-target')).screenshot({ path: path.join(process.env.FYND_SHOTS, `find-fit-body-fallback-${code}.png`) });
        await toggleTable(page);
        assert.deepStrictEqual(await tableNow(page), ['Hide full size table', 'true', true]);
        const guide = recordOf(code).bodyGuide.sizes;
        const columns = () => page.$$eval('#ffi-sct .ffi-sct-table thead th[data-size]', (ts) => ts.map((t) => t.textContent));
        assert.deepStrictEqual(await columns(), guide.filter((s) => !/ Tall$/.test(s)));
        let size = 'L';
        if (code === 'FN3859') {
          await page.focus('#ffi-sct .ffi-sct-cut[data-cut="tall"]');
          await page.keyboard.press('Enter');
          assert.deepStrictEqual(await columns(), guide.filter((s) => / Tall$/.test(s)));
          size = 'L Tall';
        }
        await page.click('#ffi-sct .ffi-sct-unit[data-unit="cm"]');
        assert.strictEqual(await page.getAttribute('#ffi-sct .ffi-sct-unit[data-unit="cm"]', 'aria-pressed'), 'true');
        await page.focus(`#ffi-sct .ffi-sct-pill[data-size="${size}"]`);
        await page.keyboard.press('Enter');
        assert.strictEqual(await page.textContent('#ffi-sct .ffi-sct-sel-title'), `Inspecting Size ${size}`);
        if (tip) {
          await openChest(page);
          assert.deepStrictEqual((await chestFold(page)).slice(1), [true, true], 'opened: its box in view');
          /* the finder, typed into and Enter pressed beside a finished comparison: the result stays, nothing is asked */
          await page.fill('#ffi-chest-in-0', '99');
          await page.press('#ffi-chest-in-0', 'Enter');
          assert.deepStrictEqual(await finder(page).then((f) => [f.state, f.said]), ['one', 'Your 99 cm chest falls within Nike’s published Size M Tall range (96–104 cm).']);
          assert.strictEqual(await page.textContent('#ffi-sct .ffi-sct-sel-title'), 'Inspecting Size M Tall');
          /* leaving the box (its change event) changes nothing either */
          await page.focus('#ffi-sct .ffi-sct-pill[data-size="M Tall"]');
          await page.waitForTimeout(200);
          assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
        }
        /* reading the chart asks nothing and changes nothing in the result */
        assert.deepStrictEqual(await page.$eval('#fit-compare', (c) => [c.dataset.verdict, ...[...c.children].map((n) => [n.className, n.textContent])]), said);
        assert.deepStrictEqual([seen.estimate.length, seen.compare.length, await caveats(page, '#ff-step-target')], [1, 0, 1]);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('approved in memory (approvals.json untouched): Nike FN3859 M → Carhartt K121 — "Estimated size", labelled from Nike’s Size M body-size chart, low confidence, the chest range the chart gives M, the engine’s own reason and limits, View on store; never a garment comparison or "verified"; the size is the server’s decision', () => asChecked([NIKE_ID, CARHARTT_ID], async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'FN3859', 'M');
      await pickItem(page, 'carhartt hoodie', 'K121');
      const a = await answerShown(page);
      /* the server's own answer, for the same two */
      const sizing = require('../api/_sizing/records');
      const expected = require('../api/_sizing/estimate').estimateFor({ favorite: 'perfect', line: 'men', fitGoal: null, troubleZones: null, anchor: { brand: 'Nike', size: 'M', product: { url: recordOf('FN3859').product.url } } }, 'hoodies', sizing.byId(CARHARTT_ID), NIKE_ID);
      assert.strictEqual(expected.decision.outcome, 'OK');
      assert.deepStrictEqual([a.verdict, a.title, a.basis, a.basisId, a.confidence], ['estimate', `Estimated size: ${expected.decision.size}`, 'Estimated from Nike Size M body-size chart', 'body-estimate', 'Low confidence']);
      assert.strictEqual(a.range, 'Chest range used: 37.5–41 in, the body chest Nike’s chart gives size M.');
      /* labelled an estimate before its size, never a garment comparison */
      assert.strictEqual(await page.textContent('#fit-compare .ff-estimate-tag'), 'Estimate');
      assert.strictEqual(await page.$('#fit-compare .ff-diffs, #fit-compare .fit-compare-recommended'), null);
      /* the item's published body-size guide in view, with the server's estimated size — and only it — picked out */
      assert.strictEqual(await page.isVisible('#ffi-found #ffi-sct'), true);
      const marked = await page.$$eval('#ffi-found .is-estimated', (ns) => ns.map((n) => n.textContent.trim()));
      assert.ok(marked.length >= 1 && marked.every((t) => t === expected.decision.size), JSON.stringify(marked));
      assert.strictEqual(await page.$('#fit-compare .ff-unavailable-why'), null, 'an estimate gives no "why not"');
      assert.ok(a.text.includes(expected.recommendation.reasons[0]), 'the engine’s own reason');
      assert.ok(await page.$('#fit-compare .ff-estimate-limits li'), 'its limits');
      assert.doesNotMatch(a.text, /Recommended size|verified garment|Fynd-reviewed/i, 'never a garment comparison');
      assert.strictEqual(a.store, recordOf('K121').product.url);
      assert.deepStrictEqual(seen.compare, [], 'never compared garment to garment');
      assert.strictEqual(seen.estimate.length, 1);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('the owned record approved but the item not: no verified size — the decision refuses an unverified item before anything else — and the preliminary estimate says whose chart is unchecked', () => asChecked([NIKE_ID], async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'FN3859', 'L');
      await pickItem(page, 'carhartt hoodie', 'K121');
      const a = await answerShown(page);
      assert.deepStrictEqual([a.verdict, a.title, a.confidence], ['preliminary', HERO(earlyAnswer(NIKE_ID, 'L', CARHARTT_ID).estimatedSize), null]);
      assert.doesNotMatch(a.text, /Estimated size|Recommended size|Verified Fit Match/i);
      /* only the item's chart is unchecked: said of it in the details, and not of the garment owned */
      assert.deepStrictEqual(await badges(page), [OFFICIAL]);
      assert.strictEqual((await detailsNow(page)).review.pop(), 'Fynd hasn’t reviewed Carhartt’s size chart yet, so this is a preliminary comparison, not a verified result.');
      assert.deepStrictEqual(await matched(page, '#ffi-found .is-estimated'), []);
      assert.strictEqual(seen.estimate.length, 1);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('a verified exact garment owned (UNIQLO’s hoodie, approved in memory) and an approved item (UNIQLO’s sweatshirt): the existing garment comparison, never the estimate — "Based on verified garment measurements"; a recommended size only with the decision OK', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const seen = asks(page);
      await page.waitForSelector('#ffr-search');
      await ownSearch(page, 'uniqlo hoodie');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="E475378-000"]');
      assert.strictEqual(await heldStatus(page), 'checked');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await step2Open(page);
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'checked-product' });
      await pickItem(page, 'uniqlo sweatshirt', 'E475377-000');
      const a = await answerShown(page);
      assert.deepStrictEqual([a.basis, a.basisId], ['Based on verified garment measurements', 'verified-garments']);
      assert.ok(['recommended', 'closest-mismatch', 'no-recommendation'].includes(a.verdict), a.verdict);
      if (a.verdict === 'recommended') {
        assert.match(a.text, /Verified Recommended Size: /);
        assert.strictEqual(await page.textContent('#fit-compare .ff-verified-tag'), 'Verified Fit Match');
      } else assert.doesNotMatch(a.text, /Recommended size: /i);
      assert.doesNotMatch(a.text, /Preliminary|unchecked|Chart Match|Official Brand|reviewed (either|this|one)/i, 'a verified answer is never mixed with a preliminary one');
      assert.doesNotMatch(a.text, /Estimated size|body-size chart/);
      assert.deepStrictEqual(seen.estimate, [], 'never the estimate');
      assert.strictEqual(seen.compare.length, 1);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('on a phone (375px): step 2’s line naming the garment, the item search and the estimate card all fit the screen', () => asChecked([NIKE_ID, CARHARTT_ID], async () => {
      const page = await openPage({ width: 375, height: 812 }, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownByLabel(page, 'FN3859', 'M');
      await pickItem(page, 'carhartt hoodie', 'K121');
      assert.strictEqual((await answerShown(page)).verdict, 'estimate');
      const geo = await page.evaluate(() => {
        const w = window.innerWidth;
        const inside = (n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.left >= -0.5 && b.right <= w + 0.5; };
        return { page: document.documentElement.scrollWidth - w, against: inside(document.getElementById('ff-against')), card: inside(document.getElementById('fit-compare')), title: inside(document.querySelector('#fit-compare .fit-compare-title')) };
      });
      assert.deepStrictEqual(geo, { page: 0, against: true, card: true, title: true });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('step 1 is search and pick only, as served and as drawn: one search labelled “Search a garment you own”, no “Enter 3 quick measurements”, no flat-lay cue, no measurement, unit, sleeve-construction, brand, product or fit field, no manual link or area, and no measuring instruction or warning — at desktop and phone widths', async () => {
      const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
      assert.ok(!/ff-units-strip|name="ff-unit"|id="ff-manual"|id="ffp"|ff-measure-more|find-fit-preview\.js|find-fit-measure-more\.js/.test(html), 'none of it as served');
      /* the Paste Size Chart box is step 2's (the item), never step 1's */
      assert.ok(html.indexOf('id="ff-step-target"') > 0 && html.indexOf('id="ffi-chart-paste"') > html.indexOf('id="ff-step-target"'), 'the paste box sits in step 2');
      const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'find-fit-reference.js'), 'utf8');
      assert.ok(!/Enter 3 quick measurements|Lay your garment flat|Enter measurements manually|ffr-manual-area|function measureCue/.test(source), 'none of it in the step 1 module');
      for (const viewport of [null, { width: 375, height: 812 }]) {
        const page = await openPage(viewport, null, null, { step: 1 });
        await page.waitForSelector('#ffr-search');
        assert.strictEqual(await page.textContent('label[for="ffr-search"]'), 'Search a garment you own');
        assert.strictEqual(await page.isVisible('label[for="ffr-search"]'), true, 'the search is named on screen');
        assert.deepStrictEqual(await matched(page, '#ffr-manual-link, #ffr-manual-area, #ffr-manual, #ffr-unit, #ffr-details, #ffr-construction, #ffr-favorite-field, .ffr-cue, #ff-units-strip, input[name="ff-unit"], input[data-measure], #ffr-m-chestWidth, #ffr-m-bodyLength, #ffr-m-sleeveLength, #ffr-m-shoulderWidth'), []);
        /* the hidden values a product picked carries are never fields the shopper sees */
        assert.deepStrictEqual(await page.$$eval('#ffr-size, #ffr-brand, #ffr-product, #ffr-line', (ns) => ns.map((n) => n.type)), ['hidden', 'hidden', 'hidden', 'hidden']);
        assert.ok(!/measure|laid flat|tape|armpit|cm \| in|centimetres|inches/i.test(await page.$eval('#ff-step-reference', (n) => n.innerText)), 'no measuring words in step 1');
        /* nothing to use until a product is picked: no Use button and no Next */
        assert.deepStrictEqual([await page.isVisible('#ffr-use'), await page.isVisible('#ff-next')], [false, false]);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    });

    await test('the redesigned card on a phone (375px): header, size buttons, the guide in view — a size chosen far to the right scrolls its column into view inside the guide’s own box, never the page; the table scrolls sideways with the measurement names held in view; after Use, step 2 and its line naming the garment fit the screen; the three measurement cards, when the shopper enters a garment by hand, one under another; nothing wider than the screen', async () => {
      const page = await openPage({ width: 375, height: 812 }, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await ownSearch(page, 'FN3859');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="FN3859"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"] #ffr-guide');
      await heldStatus(page);
      /* the last size the guide and the product share: its column scrolled into the guide's own view */
      const last = await page.$$eval('#ffr-guide thead .ffr-guide-size', (bs) => bs[bs.length - 1].dataset.size);
      const before = await page.evaluate(() => ({ x: window.scrollX, left: document.querySelector('#ffr-guide .ffr-guide-scroll').scrollLeft }));
      assert.deepStrictEqual(before, { x: 0, left: 0 });
      await page.click(`#ffr-pick .ffr-size-pill[data-size="${last}"]`);
      await page.waitForFunction(() => {
        const s = document.querySelector('#ffr-guide .ffr-guide-scroll');
        const th = document.querySelector('#ffr-guide thead th.is-chosen');
        const corner = document.querySelector('#ffr-guide .ffr-guide-corner').getBoundingClientRect();
        const b = th.getBoundingClientRect();
        return b.left >= corner.right - 0.5 && b.right <= s.getBoundingClientRect().right + 0.5;
      });
      assert.deepStrictEqual(await page.evaluate(() => ({ x: window.scrollX, page: document.documentElement.scrollWidth - window.innerWidth, scrolled: document.querySelector('#ffr-guide .ffr-guide-scroll').scrollLeft > 0 })), { x: 0, page: 0, scrolled: true });
      assert.deepStrictEqual((await guideShown(page)).marked, [last]);
      const geo = await page.evaluate(() => {
        const card = document.getElementById('ff-step-reference').getBoundingClientRect();
        const s = document.querySelector('#ffr-guide .ffr-guide-scroll');
        const inside = (n) => { const b = n.getBoundingClientRect(); return b.left >= card.left - 0.5 && b.right <= card.right + 0.5; };
        s.scrollLeft = s.scrollWidth;
        const label = document.querySelector('#ffr-guide tbody th').getBoundingClientRect();
        return { page: document.documentElement.scrollWidth - window.innerWidth, overflow: getComputedStyle(s).overflowX, scrolls: s.scrollWidth > s.clientWidth,
          labelHeld: label.left >= s.getBoundingClientRect().left - 0.5, header: inside(document.getElementById('ffr-product-head')), guide: inside(document.getElementById('ffr-guide')),
          pills: [...document.querySelectorAll('.ffr-size-pill')].every(inside), use: inside(document.getElementById('ffr-use')) };
      });
      assert.deepStrictEqual(geo, { page: 0, overflow: 'auto', scrolls: true, labelHeld: true, header: true, guide: true, pills: true, use: true });
      /* Use: step 2 opens, its line naming the garment and the item search inside the screen */
      await page.click('#ffr-use');
      await step2Open(page);
      const two = await page.evaluate(() => {
        const step = document.getElementById('ff-step-target').getBoundingClientRect();
        const inside = (n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.left >= step.left - 0.5 && b.right <= step.right + 0.5; };
        return { page: document.documentElement.scrollWidth - window.innerWidth, against: inside(document.getElementById('ff-against')), change: inside(document.getElementById('ff-against-change')), search: inside(document.getElementById('ffq-input')) };
      });
      assert.deepStrictEqual(two, { page: 0, against: true, change: true, search: true });
      /* the garment let go: the search back, inside the card, and nothing to type a measurement into */
      await openManage(page);
      await page.click('#ff-reference .ff-ref-remove');
      await page.waitForSelector('#ffr-search');
      const back = await page.evaluate(() => {
        const card = document.getElementById('ff-step-reference').getBoundingClientRect();
        const b = document.getElementById('ffr-search').getBoundingClientRect();
        return { page: document.documentElement.scrollWidth - window.innerWidth, search: b.width > 0 && b.left >= card.left && b.right <= card.right, fields: document.querySelectorAll('#ff-step-reference input[data-measure], #ffr-manual-link').length };
      });
      assert.deepStrictEqual(back, { page: 0, search: true, fields: 0 });
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a link pasted in step 1 for a product Fynd holds a checked record of: its verified measurements are used, compared, saved — and the saved garment stays', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage(null, null, null, { step: 1 });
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
      await page.goto(`${ORIGIN}/index.html`);
      /* the product's own page, pasted into step 1's search: its own link lookup */
      await page.waitForSelector('#ffr-search');
      await page.fill('#ffr-search', 'https://www.uniqlo.com/us/en/products/E475377-000/00');
      await page.press('#ffr-search', 'Enter');
      assert.strictEqual(await heldStatus(page), 'checked');
      assert.match(await page.textContent('#ffr-held'), /Fynd holds checked garment measurements for this product/);
      assert.strictEqual(await page.inputValue('#ffr-brand'), 'UNIQLO');
      /* its sizes, from the record; M picked, and Use keeps it */
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      assert.strictEqual(await page.getAttribute('#ff-reference', 'data-visit'), 'empty', 'the size alone keeps nothing');
      await page.click('#ffr-use');
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      const sent = [];
      page.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) sent.push(r.postDataJSON()); });
      await compareWithItem(page);
      /* no measurements of the shopper's: the engine used the record's */
      assert.deepStrictEqual(sent[0].reference.garment.anchor, { brand: 'UNIQLO', size: 'M', product: { name: null, url: 'https://www.uniqlo.com/us/en/products/E475377-000/00' } });
      assert.strictEqual(await page.getAttribute('#fit-compare', 'data-verdict'), 'recommended');
      /* saved with the existing save */
      await page.waitForSelector('#ff-save .ff-save-confirm');
      await page.click('#ff-save .ff-save-confirm');
      await page.waitForSelector('#ff-save[data-state="saved"], #ff-save .ff-save-title:text("Saved")');
      /* and there next time, as a saved garment, through a new search */
      await page.reload();
      /* in step 1 at once; the item's words were searched in step 2, so step 2 is open again by itself, with no Next (find-fit-manual.js resumeTwo) */
      await page.waitForSelector('#ff-reference[data-state="saved"]');
      await page.waitForSelector('#ff-step-target:not([hidden])');
      assert.strictEqual(await page.isHidden('#ff-next-step'), true, 'no Next beside step 2');
      assert.match(await page.textContent('#ff-reference .ff-ref'), /UNIQLO · size M/);
      await page.context().close();
    }));

    console.log('\nfavorite: Step 1 never answers the fit question for the shopper (regression)');

    /* a garment as Step 1 keeps it, and as the schema reads it: whether a favorite key is there at all, and its value */
    const favoriteOf = (page) => page.evaluate(() => {
      const kept = JSON.parse(sessionStorage.getItem('fynd:find-fit:reference'));
      const { answers, errors } = window.FitProfileSchema.normaliseGuide({ garments: { [kept.type]: kept.garment } });
      return { type: kept.type, has: 'favorite' in kept.garment, value: kept.garment.favorite === undefined ? null : kept.garment.favorite,
        normalised: 'favorite' in answers.garments[kept.type] ? answers.garments[kept.type].favorite : 'absent', errors: errors.length,
        field: Boolean(document.getElementById('ffr-favorite')) };
    });
    const UQ_CREW_LINK = 'https://www.uniqlo.com/us/en/products/E475377-000/00';
    const NO_ANSWER = { has: false, value: null, normalised: 'absent', errors: 0, field: false };
    /* a fresh shopper with an account, signed in on this page */
    const signUp = (page, tag) => page.evaluate(async (t) => {
      const password = 'synthetic-shopper-passphrase-1';
      const up = await window.Account.signup({ name: 'Synthetic Shopper', email: `synthetic.${t}.${Date.now()}@example.com`, password, confirmPassword: password });
      if (!up.ok) throw new Error(`signup: ${JSON.stringify(up.data || up)}`);
    }, tag);
    const saveGuide = (page, garments) => page.evaluate(async (g) => {
      const got = await window.Account.fitProfile.answerGuide({ garments: g });
      if (!got.ok) throw new Error(`save: ${JSON.stringify(got.data || got)}`);
      return got.data.profile.garments;
    }, garments);

    await test('favorite 1 — a link-based Step 1 garment gets no favorite: checked (approved in memory) and kept through Use, or unchecked and kept by its label — no key in the garment, none after the schema reads it, no hidden field; the checked one is still a reference garment and compared garment to garment, with a verified size; what the server is sent carries no answer', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await page.waitForSelector('#ffr-search');
      assert.strictEqual(await page.$('#ffr-favorite'), null, 'no favorite field in Step 1');
      await page.fill('#ffr-search', UQ_CREW_LINK);
      await page.press('#ffr-search', 'Enter');
      assert.strictEqual(await heldStatus(page), 'checked');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await step2Open(page);
      assert.deepStrictEqual(await favoriteOf(page), Object.assign({ type: 'sweatshirts' }, NO_ANSWER));
      /* still a reference garment, compared garment to garment with a verified size */
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'checked-product' });
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#fit-compare[data-verdict="recommended"]:not([hidden])');
      const compare = traffic.find((t) => t.k === 'compare');
      assert.ok(compare, traffic.map((t) => t.k).join(' '));
      assert.ok(!('favorite' in compare.body.reference.garment), JSON.stringify(compare.body));
      assert.deepStrictEqual([compare.answer.decision.outcome, compare.answer.resultType], ['OK', 'garment-comparison']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* production, the same link unchecked: kept by its label (keepLabel), still no answer */
      const label = await openPage(null, null, null, { step: 1 });
      await label.waitForSelector('#ffr-search');
      await label.fill('#ffr-search', UQ_CREW_LINK);
      await label.press('#ffr-search', 'Enter');
      await label.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      await label.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      await label.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await label.click('#ffr-use');
      await step2Open(label);
      assert.deepStrictEqual(await favoriteOf(label), Object.assign({ type: 'sweatshirts' }, NO_ANSWER));
      assert.deepStrictEqual(await label.evaluate(() => [window.FindFitReference.labelReference().url, window.FindFitReference.labelReference().size]), [UQ_CREW_LINK, 'M']);
      await label.context().close();
    }));

    await test('favorite 2 — a closet garment gets no favorite: kept from its link it goes into the closet (which never stores an answer); restored as the default on a later visit and chosen again, the garment Step 1 builds from it has no favorite; saved to a new fit profile, the stored answer is unanswered (null), never “perfect”', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      await page.waitForSelector('#ffr-search');
      await page.fill('#ffr-search', UQ_CREW_LINK);
      await page.press('#ffr-search', 'Enter');
      await page.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      await page.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await step2Open(page);
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fynd_closet_v2')).items);
      assert.deepStrictEqual(stored.map((x) => [x.url, x.size, 'favorite' in x]), [[UQ_CREW_LINK, 'M', false]]);
      /* a later visit: the closet's default is checked again and used (useItem) */
      const later = await page.context().newPage();
      later.errors = [];
      later.on('pageerror', (err) => later.errors.push(err && err.message));
      await later.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
      await later.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      assert.deepStrictEqual(await favoriteOf(later), Object.assign({ type: 'sweatshirts' }, NO_ANSWER));
      assert.strictEqual((await later.evaluate(() => window.FindFitReference.current().garment.anchor.product.url)), UQ_CREW_LINK);
      /* saved to a fit profile as Find Fit's save sends it (that type only, the garment as kept): stored unanswered */
      await signUp(later, 'closet');
      const garments = await later.evaluate(() => window.FindFitReference.current().garment).then((g) => saveGuide(later, { sweatshirts: g }));
      assert.deepStrictEqual([garments.sweatshirts.favorite, garments.sweatshirts.anchor.product.url, garments.sweatshirts.anchor.size], [null, UQ_CREW_LINK, 'M']);
      assert.deepStrictEqual(later.errors, []);
      await page.context().close();
    });

    await test('favorite 3 — a wardrobe anchor gets no favorite: picked in one click (approved in memory), its size pressed and kept, the garment has no favorite key and passes the schema; it is a reference garment as before, compared garment to garment to a verified size', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await page.waitForSelector('#ff-anchors:not([hidden]) .ff-anchor');
      /* the one-click pick asks Fynd's check of the exact product (askPick): Use waits for it */
      const checkedNow = page.waitForResponse((r) => /[?&]check=1/.test(r.url()));
      await page.click('#ff-anchors .ff-anchor[data-id="uniqlo-e475377-sweatshirt-us"]');
      await checkedNow;
      await page.waitForSelector('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-use');
      await step2Open(page);
      assert.deepStrictEqual(await favoriteOf(page), Object.assign({ type: 'sweatshirts' }, NO_ANSWER));
      assert.deepStrictEqual(await page.evaluate(() => window.FindFitReference.usable()), { ok: true, how: 'checked-product' });
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#fit-compare[data-verdict="recommended"]:not([hidden])');
      const compare = traffic.find((t) => t.k === 'compare');
      assert.ok(compare && !('favorite' in compare.body.reference.garment), JSON.stringify(compare && compare.body));
      assert.strictEqual(compare.answer.decision.outcome, 'OK');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('favorite 4 — the name-only protections hold: no favorite, display and label only, never usable(), never offered for saving, no size from the estimate, not in the closet', async () => {
      const page = await openPage(null, null, null, { step: 1 });
      const traffic = engineTraffic(page);
      await nameOnly(page, 'zara puffer', 'sweatshirts', 'M');
      assert.deepStrictEqual(await favoriteOf(page), Object.assign({ type: 'sweatshirts' }, NO_ANSWER));
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.usable(), window.FindFitReference.namedOnly(), window.FindFitReference.closet()]), [{ ok: false, why: 'label-only' }, true, null]);
      await page.evaluate(() => window.FindFitSave.offer());
      assert.strictEqual(await page.isHidden('#ff-save'), true);
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await noSize(page);
      assert.ok(traffic.length > 0 && traffic.every((t) => t.k === 'estimate' && t.answer && !t.answer.decision && !t.answer.recommendation), JSON.stringify(traffic.map((t) => t.answer)));
      assert.strictEqual(await page.evaluate(() => localStorage.getItem('fynd_closet_v2')), null, 'no closet written');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('favorite 5 — the shopper’s own answers stay theirs: “perfect”, “close” and “none”, saved on the fit profile, are stored and read back exactly; Find Fit uses “perfect” and “close” as saved (the engine’s “close” caveat only for “close”) and never offers “none” as a garment; saving a Step 1 garment of the same kind over a genuine “close” keeps “close” — never overwritten by Step 1’s unanswered one', () => asChecked(UQ_PAIR, async () => {
      for (const answer of ['perfect', 'close', 'none']) {
        const page = await openPage(null, null, null, { step: 1 });
        const traffic = engineTraffic(page);
        await signUp(page, `answer-${answer}`);
        const garments = await saveGuide(page, { sweatshirts: { favorite: answer, line: null, anchor: { brand: 'UNIQLO', size: 'M', product: { url: UQ_CREW_LINK } } } });
        assert.strictEqual(garments.sweatshirts.favorite, answer, 'stored as answered');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#ff-reference[data-state]', { state: 'attached' });
        const read = await page.evaluate(() => window.FindFitReference.savedProfile().garments.sweatshirts);
        assert.strictEqual(read.favorite, answer, 'read back as answered');
        if (answer === 'none') {
          /* "Not really": no piece to describe — never chosen as the garment */
          assert.strictEqual(read.anchor, null);
          assert.strictEqual(await page.evaluate(() => window.FindFitReference.choice()), null);
          await page.context().close();
          continue;
        }
        await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
        assert.deepStrictEqual(await page.evaluate(() => { const c = window.FindFitReference.choice(); return [c.source, c.garment.favorite]; }), ['saved', answer]);
        await toItem(page);
        await typeQuery(page, 'uniqlo hoodie');
        const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
        await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
        await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"])');
        const compare = traffic.find((t) => t.k === 'compare');
        assert.ok(compare && compare.answer && compare.answer.decision, traffic.map((t) => t.k).join(' '));
        const said = JSON.stringify(compare.answer);
        assert.strictEqual(/You said your reference is close to the fit you like/.test(said), answer === 'close', `${answer}: the engine read the saved answer`);
        if (answer === 'close') {
          /* a Step 1 garment of the same kind saved over it, as Find Fit's save sends one: no favorite key, so the answer stays */
          const kept = await saveGuide(page, { sweatshirts: { line: null, anchor: { brand: 'UNIQLO', size: 'M', product: { url: UQ_CREW_LINK } } } });
          assert.strictEqual(kept.sweatshirts.favorite, 'close', 'never overwritten by an unanswered Step 1 garment');
        }
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
    }));

    await test('favorite 6 — unanswered is not “none”: with no favorite, a product-linked garment keeps its anchor through the schema, is ready to compare, and the engine (approved in memory) gives the same verified size as with “perfect”; only “none” clears the garment and gives no reference — and “close” alone lowers the reliability', () => asChecked(UQ_PAIR, async () => {
      const engine = require('../api/_sizing/engine');
      const recordsNow = require('../api/_sizing/records');
      const Schema = require('../assets/fit-profile-schema');
      const item = recordsNow.byId('uniqlo-e475378-sweat-pullover-hoodie-us');
      const anchor = { brand: 'UNIQLO', size: 'M', product: { url: UQ_CREW_LINK } };
      const run = (favorite) => {
        const sent = Object.assign({ line: null, anchor }, favorite === undefined ? {} : { favorite });
        const { answers, errors } = Schema.normaliseGuide({ garments: { sweatshirts: sent } });
        assert.deepStrictEqual(errors, []);
        const entry = answers.garments.sweatshirts;
        const profile = Object.assign(Schema.empty(), { garments: { sweatshirts: Object.assign(Schema.emptyGarment('sweatshirts'), entry) } });
        const result = engine.compare(profile, item);
        return { anchor: entry.anchor, readiness: Schema.readiness(profile, 'sweatshirts').level, status: result.status, size: result.recommended || null,
          close: /close to the fit you like/.test(JSON.stringify(result)) };
      };
      const unanswered = run(undefined);
      const nulled = run(null);
      const perfect = run('perfect');
      const close = run('close');
      const none = run('none');
      assert.ok(unanswered.anchor && unanswered.anchor.product.url === UQ_CREW_LINK, 'the anchor kept');
      assert.deepStrictEqual([unanswered.readiness, unanswered.status, unanswered.close], ['compare', 'ok', false], JSON.stringify(unanswered));
      assert.ok(unanswered.size, 'a verified size');
      assert.deepStrictEqual(nulled, unanswered, 'null is the same as no answer');
      assert.deepStrictEqual([perfect.status, perfect.size, perfect.readiness], [unanswered.status, unanswered.size, unanswered.readiness], 'the same as “perfect”');
      assert.deepStrictEqual([close.status, close.size, close.close], ['ok', unanswered.size, true], '“close” keeps its own caveat');
      assert.strictEqual(none.anchor, null, '“none” clears the piece');
      assert.notStrictEqual(none.status, 'ok', '“none” gives no reference to compare with');
      assert.notStrictEqual(none.readiness, 'compare');
    }));

    await test('favorite wording — what a shopper is shown never claims an answer they didn’t give: with the fit question unanswered, Find Fit’s result, the compare page and the search page’s sizes carry no “you said … fits” and no “Exactly how I like it”, and give the same verified size as “perfect”; “perfect” is shown as “Exactly how I like it” where the profile is listed; “close” as “Close to how I like it” and the engine’s own “You said your reference is close…” caveat; “none” offers no garment and compares nothing', () => asChecked(UQ_PAIR, async () => {
      const CLAIM = /you said[^.]*\bfits?\b|which you said|the one you said|exactly how i like it|perfect fit/i;
      const CLOSE_CAVEAT = 'You said your reference is close to the fit you like, not exactly it.';
      const HOODIE = 'uniqlo-e475378-sweat-pullover-hoodie-us';
      const sizes = {};
      for (const answer of [undefined, 'perfect', 'close', 'none']) {
        const tag = answer || 'unanswered';
        const page = await openPage(null, null, null, { step: 1 });
        await signUp(page, `words-${tag}`);
        const sent = Object.assign({ line: null, anchor: { brand: 'UNIQLO', size: 'M', product: { url: UQ_CREW_LINK } } }, answer ? { favorite: answer } : {});
        const stored = await saveGuide(page, { sweatshirts: sent });
        assert.strictEqual(stored.sweatshirts.favorite, answer || null, tag);
        /* Find Fit: the result as drawn (textContent: folded limits included) */
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#ff-reference[data-state]', { state: 'attached' });
        if (answer === 'none') {
          assert.strictEqual(await page.evaluate(() => window.FindFitReference.choice()), null, 'none: no garment offered');
          assert.deepStrictEqual(await nextNow(page).then((n) => [n.enabled, n.step2]), [false, false]);
        } else {
          await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
          await toItem(page);
          await typeQuery(page, 'uniqlo hoodie');
          const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
          await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
          await page.waitForSelector('#fit-compare[data-verdict="recommended"]:not([hidden])');
          const shown = await page.$eval('#fit-result', (n) => n.textContent);
          const step1 = await page.$eval('#ff-step-reference', (n) => n.textContent);
          sizes[tag] = (await page.textContent('#fit-compare .fit-compare-recommended')).trim();
          assert.ok(!CLAIM.test(step1), `${tag}: step 1 claims an answer — ${step1}`);
          if (answer === 'close') assert.ok(shown.includes(CLOSE_CAVEAT), `close: the engine’s own caveat shown — ${shown}`);
          else assert.ok(!CLAIM.test(shown) && !shown.includes(CLOSE_CAVEAT), `${tag}: Find Fit claims an answer — ${shown}`);
        }
        /* the search page's sizes (?fit=, assets/fit-for-you.js: its tag and its summary as the tag's title) */
        const fit = await page.evaluate(() => window.Account.sizing.fit('hoodies', [{ brand: 'UNIQLO', name: 'Sweat Pullover Hoodie', url: 'https://www.uniqlo.com/us/en/products/E475378-000/00' }]));
        assert.ok(fit.ok && fit.data && fit.data.fit, JSON.stringify(fit));
        const item = (fit.data.fit.items || [])[0] || {};
        const listed = [item.summary, ...(item.missing || [])].filter(Boolean).join(' ');
        assert.ok(!CLAIM.test(listed), `${tag}: the search page claims an answer — ${listed}`);
        if (answer === 'none') assert.notStrictEqual(item.resultType, 'garment-comparison', 'none: nothing compared');
        else assert.deepStrictEqual([item.status, item.resultType], ['ok', 'garment-comparison'], JSON.stringify(item));
        /* the compare page: the saved reference as listed, then a comparison, its caveats and notes as drawn */
        await page.goto(`${ORIGIN}/compare.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#compare-app:not([hidden])');
        const listedRef = await page.$eval('#reference-section', (n) => n.textContent);
        if (answer === 'perfect') assert.match(listedRef, /Exactly how I like it/, 'perfect: said as answered');
        else if (answer === 'close') assert.match(listedRef, /Close to how I like it/, 'close: said as answered');
        else assert.ok(!/Exactly how I like it|Close to how I like it/.test(listedRef), `${tag}: an answer listed — ${listedRef}`);
        /* the item: UNIQLO's hoodie, under Hoodies (the page opens on the type that has a reference) */
        await page.check('input[name="refType"][value="hoodies"]');
        await page.waitForSelector(`.compare-product[data-product="${HOODIE}"]`);
        await page.click(`.compare-product[data-product="${HOODIE}"]`);
        await page.waitForSelector('#result-section:not([hidden])');
        await page.waitForFunction(() => document.getElementById('result-summary').textContent.trim() !== '');
        const drawn = await page.$eval('#result-section', (n) => n.textContent);
        if (answer === 'close') assert.ok(drawn.includes(CLOSE_CAVEAT), `close: the caveat on the compare page — ${drawn}`);
        else assert.ok(!CLAIM.test(drawn) && !drawn.includes(CLOSE_CAVEAT), `${tag}: the compare page claims an answer — ${drawn}`);
        assert.deepStrictEqual(page.errors, []);
        await page.context().close();
      }
      /* the sizing itself unchanged: no answer gives the same verified size as "perfect" */
      assert.ok(sizes.unanswered && sizes.unanswered === sizes.perfect, JSON.stringify(sizes));
      /* the case where the engine's recommend() itself would say "You said UNIQLO M fits, and this is that product"
         (engine.js reasonsFor, protected): an unanswered hoodie reference and that very hoodie as the item. The engine
         has the sentence; nothing a shopper is shown carries it */
      const engineSays = require('../api/_sizing/engine').recommend(Object.assign(require('../assets/fit-profile-schema').empty(), { garments: { hoodies: Object.assign(require('../assets/fit-profile-schema').emptyGarment('hoodies'), { anchor: { brand: 'UNIQLO', size: 'M', product: { url: UQ_HOODIE_LINK } } }) } }), records.byId(HOODIE));
      assert.ok(CLAIM.test(JSON.stringify(engineSays)), 'the engine’s recommend() has the wording (so this case would show it)');
      const page = await openPage(null, null, null, { step: 1 });
      await signUp(page, 'words-same');
      await saveGuide(page, { hoodies: { line: null, anchor: { brand: 'UNIQLO', size: 'M', product: { url: UQ_HOODIE_LINK } } } });
      const fit = await page.evaluate((u) => window.Account.sizing.fit('hoodies', [{ brand: 'UNIQLO', name: 'Sweat Pullover Hoodie', url: u }]), UQ_HOODIE_LINK);
      const item = fit.data.fit.items[0];
      assert.ok(!CLAIM.test(JSON.stringify(item)), `the search page’s answer — ${JSON.stringify(item)}`);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#ff-reference[data-state="saved"]', { state: 'attached' });
      await toItem(page);
      await typeQuery(page, 'uniqlo hoodie');
      const i = (await options(page)).findIndex((o) => o.name === 'Sweat Pullover Hoodie');
      await page.click(`#ffq-list .ff-suggest-option >> nth=${i}`);
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"])');
      const shown = await page.$eval('#fit-result', (n) => n.textContent);
      assert.ok(!CLAIM.test(shown), `Find Fit, the very product owned — ${shown}`);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();

/* what a selector matches, described as tag#id.class: a failed assertion on this prints a short list,
   where one on Playwright's element handles inspects the whole browser connection and can exhaust the heap */
function matched(page, selector) {
  return page.$$eval(selector, (ns) => ns.map((n) => n.tagName.toLowerCase() + (n.id ? `#${n.id}` : '')
    + (typeof n.className === 'string' && n.className.trim() ? `.${n.className.trim().split(/\s+/).join('.')}` : '')));
}
