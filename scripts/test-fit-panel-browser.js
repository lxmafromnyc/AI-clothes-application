#!/usr/bin/env node
/* =========================================================
   Fynd — the Fit panel, in Chromium, against Fynd's own API

     node scripts/test-fit-panel-browser.js
     FYND_TEST_ONLY=<regex> node scripts/test-fit-panel-browser.js

   The extension's Fit panel (extension/sidepanel.html) in Playwright's
   headless Chromium, on invented FIXTURE pages
   (scripts/fixtures/extension-panel/ and scripts/fixtures/fit-panel/),
   talking to Fynd's real handlers run on this machine —
   /api/auth, /api/fit-profile and /api/size-recommendation, as
   Vercel runs them — with a shopper signed in through /api/auth the way
   the site signs them in, so the panel's requests carry the browser's
   own Fynd session cookie, and the extension's own origin passes
   api/_cors.js as it will in production (the manifest's key pins the
   ID, so this copy has the same one).

   Covered: reading the product (structured data, and the page alone),
   choosing a chart (garment, body, unlabelled, none), reviewing and
   correcting values, choosing a saved garment, the one comparison
   request and the server's answer drawn as it is (OK, NO_MATCH,
   INSUFFICIENT_DATA), and each failure: not a product, signed out, no
   garment saved, 401, 400, 429, 5xx and a timeout — and that the panel
   asks nothing of any host but Fynd's API.

   As in test-extension-browser.js: Chrome grants activeTab only on a
   real toolbar press, so the suite loads a copy whose manifest also
   allows this machine's pages and opens the panel in a tab with
   ?tab=<id>. Shops are served as 127.0.0.1 and Fynd's API as
   localhost, two sites. A last launch loads the extension as shipped
   and shows the panel reads nothing without a press.
   scripts/test-fit-panel-real-chrome.js is the visible-Chrome check.

   Fixture success is not live compatibility: no real retailer's page
   is loaded here.
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AUTH_SECRET = 'fit-panel-browser-secret-of-sufficient-length';
delete process.env.ALLOWED_ORIGIN;
delete process.env.RESEND_API_KEY;
delete process.env.POSTMARK_SERVER_TOKEN;
const quiet = !process.env.SHOW_LOGS;
['log', 'warn', 'error'].forEach((level) => { const o = console[level]; console[level] = (...a) => { if (!quiet || (level === 'log' && /^(\s{2}(ok|FAIL)|\n|\d+ passed|Chromium)/.test(String(a[0])))) o(...a); }; });

const REPO = path.join(__dirname, '..');
const FIXTURES = [path.join(__dirname, 'fixtures/extension-panel'), path.join(__dirname, 'fixtures/fit-panel')];
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); } catch (err) { chromium = null; }

const Schema = require('../assets/fit-profile-schema.js');
const users = require('../api/_users');
const fitProfiles = require('../api/_fit-profile');
const fitFeedback = require('../api/_fit-feedback');
/* Gemini, scripted: the real /api/size-recommendation?parse=1 runs here, and its one call to
   Google is answered by the test (a fixture's model answer, a hang or a
   failure) — no model is reached. The key is a fake. */
process.env.GEMINI_API_KEY = 'browser-test-key-not-real';
const gemini = { mode: 'answer', model: null, calls: 0 };
const realFetch = global.fetch;
global.fetch = async (url, init) => {
  if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return realFetch(url, init);
  gemini.calls += 1;
  if (gemini.mode === 'hang') return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }));
  if (gemini.mode === 'fail') return { ok: false, status: 500, headers: { get: () => null }, text: async () => '{}', json: async () => ({}) };
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(gemini.model) }] } }], usageMetadata: { totalTokenCount: 800 } }) };
};
const { CASES: AI_CASES, byId: aiCase } = require('./fixtures/chart-ai/cases.js');
const parseChart = require('../api/_sizing/parse-chart');
/* each chart-AI fixture as a shop page: a product, and its table as the page shows it (merged cells merged) */
function aiPage(c) {
  const esc = (t) => String(t).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  const spans = c.table.spans || {};
  const rows = c.table.grid.map((r, ri) => {
    const cells = [];
    for (let ci = 0; ci < r.length; ci++) {
      const span = spans[`${ri},${ci}`] || 1;
      const tag = ri === 0 || (ri === 1 && !r[0]) ? 'th' : 'td';
      cells.push(`<${tag}${span > 1 ? ` colspan="${span}"` : ''}>${esc(r[ci])}</${tag}>`);
      ci += span - 1;
    }
    return `<tr>${cells.join('')}</tr>`;
  }).join('\n');
  const name = { hoodies: 'Illustrative Zip Hoodie', sweatshirts: 'Illustrative Sweatshirt', tshirts: 'Illustrative Crew T-Shirt' }[c.type];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${name}</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"${name}","brand":{"name":"Illustrative Brand"},"offers":[{"size":"S"},{"size":"M"},{"size":"L"}]}</script></head>
<body><p>FIXTURE — invented for Fynd’s tests (${esc(c.id)}). Not a real retailer’s page.</p><h1>${name}</h1>
${c.table.before ? `<p>${esc(c.table.before)}</p>` : ''}<table>${c.table.caption ? `<caption>${esc(c.table.caption)}</caption>` : ''}${rows}</table></body></html>`;
}

const HANDLERS = {
  '/api/auth': require('../api/auth'),
  '/api/account': require('../api/account'),
  '/api/fit-profile': require('../api/fit-profile'),
  '/api/size-recommendation': require('../api/size-recommendation')
};

const ONLY = process.env.FYND_TEST_ONLY ? new RegExp(process.env.FYND_TEST_ONLY, 'i') : null;
let passed = 0;
const failures = [];
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}`); }
}
const section = (s) => console.log(`\n${s}`);

/* ---------- this machine's Fynd: the shops' pages, and the API ---------- */
const hits = [];        /* every API request: what the server saw */
const counted = [];     /* the anonymous counters (?metrics=1), kept apart so they never stand in for a comparison */
const faults = [];      /* one-shot answers in place of the handler: { path, status, body, headers, delayMs } */
function adapt(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
  return res;
}
function readBody(req) {
  return new Promise((resolve) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => resolve(d)); req.on('error', () => resolve('')); });
}
function serve() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const handler = HANDLERS[u.pathname];
    if (handler) {
      adapt(res);
      /* Vercel parses a JSON body before the handler; so does this host */
      const raw = req.method === 'POST' ? await readBody(req) : '';
      let body;
      try { body = raw ? JSON.parse(raw) : undefined; } catch (err) { body = raw; }
      if (body !== undefined) req.body = body;
      req.query = Object.fromEntries(u.searchParams);
      const hit = { method: req.method, path: u.pathname, search: u.search, host: req.headers.host, origin: req.headers.origin || null, cookie: /fynd_session=/.test(req.headers.cookie || ''), body: body === undefined ? null : body, status: null };
      const isCounter = u.search === '?metrics=1';
      (isCounter ? counted : hits).push(hit);
      const fault = isCounter ? -1 : faults.findIndex((f) => f.path === u.pathname && (!f.method || f.method === req.method));
      if (fault >= 0 && req.method !== 'OPTIONS') {
        const f = faults.splice(fault, 1)[0];
        if (f.delayMs) await new Promise((r) => setTimeout(r, f.delayMs));
        const { applyCors } = require('../api/_cors');
        applyCors(req, res);
        Object.entries(f.headers || {}).forEach(([k, v]) => res.setHeader(k, v));
        hit.status = f.status;
        return res.status(f.status).json(f.body || {});
      }
      try { await handler(req, res); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
      if (!res.writableEnded) res.end();
      hit.status = res.statusCode;
      return;
    }
    const ai = /^\/shop\/ai\/([\w-]+)\.html$/.exec(u.pathname);
    if (ai && aiCase(ai[1])) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(aiPage(aiCase(ai[1]))); }
    /* the real-Chrome suite's own shop pages (scripts/fixtures/fit-panel/shop/), for the same flows headless */
    const real = /^\/shop\/real\/([\w-]+\.html)$/.exec(u.pathname);
    if (real && fs.existsSync(path.join(__dirname, 'fixtures/fit-panel/shop', real[1]))) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return fs.createReadStream(path.join(__dirname, 'fixtures/fit-panel/shop', real[1])).pipe(res); }
    const m = /^\/shop\/([\w-]+\.html)$/.exec(u.pathname);
    const file = m ? FIXTURES.map((d) => path.join(d, m[1])).find((f) => fs.existsSync(f)) : null;
    if (!file) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* ---------- the extension: a test copy, and as shipped ---------- */
function copy(api, testHosts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-fit-'));
  fs.cpSync(path.join(REPO, 'extension'), dir, { recursive: true });
  if (testHosts) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    /* the test copy only: this machine's shops (?tab= reads them without a press) and its Fynd */
    manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*', 'https://www.zara.com/*', 'https://www.nike.com/*'];
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    /* a shop page served under the API's host (localhost) is taken for UNIQLO's (retailers.js extraHosts), for its own
       instruction; every other page is served as 127.0.0.1, a shop Fynd doesn't know */
    fs.writeFileSync(path.join(dir, 'config.js'), `const FYND_SITE = '${api}';\nconst FYND_API = FYND_SITE;\nconst FYND_API_TIMEOUT_MS = 1500;\nconst FYND_AI_TIMEOUT_MS = 4000;\nconst FYND_CHART_WAIT_MS = 1500;\nconst FYND_RETAILER_HOSTS = { 'uniqlo-us': ['${new URL(api).host}'] };\n`);
  }
  return dir;
}
async function launch(dir) {
  const context = await chromium.launchPersistentContext('', { executablePath: CHROME, headless: true, args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`] });
  const page = await context.newPage();
  await page.goto('chrome://extensions');
  const id = await page.evaluate(() => new Promise((r) => chrome.management.getAll((all) => r((all.find((x) => x.name.startsWith('Fynd')) || {}).id))));
  await page.close();
  return { context, id };
}

/* ---------- the shopper's saved garments (invented) ---------- */
const FORM = { chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' };
function profileWith(garments, opts) {
  const p = Schema.empty();
  p.garments = {};
  Object.entries(garments).forEach(([type, measurements]) => {
    p.garments[type] = Object.assign(Schema.emptyGarment(type), { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'L', construction: 'set-in', measurements, ...(ALTERNATES[type] && !(opts && opts.noAlternates) && ALTERNATES[type](measurements) ? { alternates: ALTERNATES[type](measurements) } : {}), methods: Object.assign({ registry: 1 }, Object.fromEntries(Object.keys(FORM).filter((k) => measurements[k] != null).map((k) => [k, FORM[k]]))) } });
  });
  return p;
}
const HOODIE = { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 };
/* the hoodie's sleeve also measured from the centre back ("measure more"), as the fixture page's chart measures it: a
   chart read from a page never takes the shopper's answer for how its sleeves are attached, so a sleeve from the
   shoulder seam, or shoulders seam to seam, are never compared there */
/* the fixture page measures it 22 cm longer from the centre back than from the seam */
const ALTERNATES = { hoodies: (m) => (typeof m.sleeveLength === 'number' ? [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: m.sleeveLength + 22 }] : null) };
const TEE = { unit: 'in', chestWidth: 21.5, bodyLength: 29 };

(async () => {
  if (!chromium || !fs.existsSync(CHROME)) { console.log('Chromium could not launch here — skipping Fit panel browser tests.'); return; }
  const server = await serve();
  const port = server.address().port;
  const SHOP = `http://127.0.0.1:${port}`;
  const API = `http://localhost:${port}`;
  let ext;
  try { ext = await launch(copy(API, true)); } catch (err) { console.log(`Chromium could not launch here — skipping Fit panel browser tests. (${err.message})`); server.close(); return; }
  const { context, id } = ext;
  const EXT_ORIGIN = `chrome-extension://${id}`;
  assert.strictEqual(EXT_ORIGIN, require('../api/_cors').EXTENSION_ORIGINS[0], 'the copy has the shipped extension’s ID (the manifest key)');

  /* the panel's own requests: only ever to Fynd's API — and the product's own photo, as the page named it (photos) */
  const asked = [];
  const photos = [];
  const record = (r) => {
    const u = r.url();
    if (/^(chrome-extension|data|blob):/.test(u)) return;
    if (r.resourceType() === 'image') photos.push({ url: u, method: r.method(), referer: r.headers().referer || null });
    else asked.push(u);
  };
  /* every photo address a fixture page names (its og:image, or its Product image) */
  const NAMED = FIXTURES.flatMap((d) => fs.readdirSync(d).filter((n) => n.endsWith('.html')).map((n) => fs.readFileSync(path.join(d, n), 'utf8'))).join('\n');
  const photosAsNamed = () => photos.forEach((p) => {
    assert.ok(/^https:\/\//.test(p.url) && NAMED.includes(`"${p.url}"`), `a photo the page named: ${p.url}`);
    assert.deepStrictEqual([p.method, p.referer], ['GET', null], `fetched plainly, with no referrer: ${p.url}`);
  });
  async function open(file) {
    const shop = await context.newPage();
    await shop.goto(`${SHOP}/shop/${file}`);
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 420, height: 900 });
    panel.on('request', record);
    await panel.goto(`${EXT_ORIGIN}/sidepanel.html`);
    const tabId = await panel.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), shop.url());
    await panel.goto(`${EXT_ORIGIN}/sidepanel.html?tab=${tabId}`);
    return { shop, panel, close: async () => { await shop.close(); await panel.close(); } };
  }
  const view = (panel, v) => panel.waitForFunction((want) => document.body.dataset.view === want, v, { timeout: 8000 });
  /* what the shopper opens to reach a control the panel keeps behind a fold: the garments behind Change (the compact
     garment row), and Send to Find Fit in Settings & Store Access. Opened as their own press opens them, and only open */
  /* as the shopper's own Change press does (sidepanel.js): open, and theirs — so the panel never closes it for them */
  const showGarments = (panel) => panel.evaluate(() => { const d = document.getElementById('ref-choose'); if (!d) return; d.dataset.chosen = 'true'; d.open = true; });
  const showSettings = (panel) => panel.evaluate(() => { const d = document.getElementById('settings'); if (d && !d.open) d.open = true; });
  /* a control hidden by its own hidden attribute — never merely inside a closed fold */
  const shut = (panel, sel) => panel.$eval(sel, (n) => n.hidden);
  const text = (panel, sel) => panel.textContent(sel);
  const texts = (panel, sel) => panel.$$eval(sel, (ns) => ns.map((n) => n.textContent.trim()));
  /* a kind Fynd knows is a badge: its menu is opened by the shopper's Edit */
  const editKind = async (panel) => { await panel.click('#p-type-edit'); await panel.waitForSelector('#p-type', { state: 'visible' }); };

  /* signing in, as the site does: /api/auth sets the Fynd session cookie in this browser */
  let n = 0;
  async function signIn(garments, opts) {
    n += 1;
    const email = `shopper${n}.panel@example.test`;
    await context.clearCookies();
    const r = await context.request.post(`${API}/api/auth`, { data: { action: 'signup', name: 'Shopper', email, password: 'correct-horse-battery-staple', confirmPassword: 'correct-horse-battery-staple' }, headers: { 'x-forwarded-for': `203.0.113.${n + 10}` } });
    assert.strictEqual(r.status(), 200, 'signed up');
    const user = await users.byEmail(email);
    if (garments) await fitProfiles.save(user.id, profileWith(garments, opts));
    return user;
  }
  /* where the panel has got to on its own: one page once the chart is read, or the step it needs the shopper for */
  const SETTLED = ['product', 'measure', 'review', 'problem', 'results', 'error'];
  async function settle(panel) {
    await panel.waitForFunction((vs) => vs.includes(document.body.dataset.view), SETTLED, { timeout: 8000 });
    return panel.evaluate(() => document.body.dataset.view);
  }
  /* product → chart → the one page: the panel goes straight on where it can, the shopper does the rest */
  async function past(panel, v, button) {
    await panel.click(button);
    await panel.waitForFunction((was) => document.body.dataset.view !== was, v, { timeout: 8000 });
    return settle(panel);
  }
  async function toReview(panel) {
    let v = await settle(panel);
    if (v === 'product') v = await past(panel, v, '#confirm-product');
    if (v === 'measure') v = await past(panel, v, '#use-chart');
    assert.strictEqual(v, 'review');
  }
  /* the table chooser, wherever the panel stopped (a chart it read on its own is chosen again from there) */
  async function toMeasure(panel) {
    let v = await settle(panel);
    if (v === 'product') v = await past(panel, v, '#confirm-product');
    if (v === 'review') v = await past(panel, v, '#review-back');
    assert.strictEqual(v, 'measure');
  }
  /* the garment, then Compare — the one action; a profile garment by its kind */
  async function toResults(panel, type) {
    await view(panel, 'review');
    await showGarments(panel);
    await panel.waitForSelector('#references input[name="reference"]');
    if (type) await panel.check(`#references input[name="reference"][value="profile:${type}"]`);
    await panel.waitForFunction(() => !document.getElementById('compare').disabled, null, { timeout: 8000 });
    await panel.click('#compare');
  }

  section('a garment chart with every method stated (structured data, size variants)');

  await test('the product from its structured data: name, brand, kind, colour and each size with whether it’s on offer', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    /* its kind known and one garment chart open: straight to the one page, the product shown at its top */
    await view(panel, 'review');
    assert.strictEqual(await panel.isVisible('#v-product'), true);
    assert.strictEqual(await panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie');
    assert.strictEqual(await panel.inputValue('#p-brand'), 'Illustrative Outfitters');
    assert.strictEqual(await panel.inputValue('#p-type'), 'hoodies');
    const offered = await panel.$$eval('#p-sizes li', (ns) => ns.map((x) => [x.textContent, x.dataset.available]));
    assert.deepStrictEqual(offered, [['S', 'true'], ['M', 'true'], ['L', 'true'], ['XL', 'false']], JSON.stringify(offered));
    assert.match(await text(panel, '#p-meta'), /Colour: Heather Grey/);
    assert.match(await text(panel, '#product-found'), /name from the page’s product data/);
    /* one page: the product, its measurements and your garment together — no separate steps, no confirming what Fynd already read */
    assert.deepStrictEqual(await panel.evaluate(() => ['v-product', 'v-review', 'v-reference', 'v-measure'].map((id) => !document.getElementById(id).hidden)), [true, true, true, false]);
    assert.strictEqual(await panel.isHidden('#confirm-product'), true);
    assert.strictEqual(await panel.$('#steps'), null);
    await close();
  });

  await test('its chart: garment measurements, every method read from the headings, nothing to fix — one request compares every size, and the server’s decision is drawn as it is', async () => {
    await signIn({ hoodies: HOODIE });
    const before = hits.length;
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    assert.match(await text(panel, '#review-kind'), /measures the garment itself/);
    assert.strictEqual(await panel.isHidden('#review-confirm-row'), true);
    assert.strictEqual(await panel.inputValue('#review-unit'), 'cm');
    assert.deepStrictEqual(await panel.$$eval('select[data-role="method"]', (ns) => ns.map((s) => s.value)), [FORM.chestWidth, FORM.shoulderWidth, FORM.bodyLength, 'center-back-to-cuff']);
    assert.deepStrictEqual(await texts(panel, '#review-problems li'), []);
    assert.strictEqual(await panel.isDisabled('#compare'), false);
    /* read on its own and nothing to fix: the measurements stay folded, the summary says what was read */
    assert.strictEqual(await panel.evaluate(() => document.getElementById('review-details').open), false);
    assert.match(await text(panel, '#review-summary'), /^4 sizes · chest width, shoulder width, body length, sleeve length · in centimetres/);
    await toResults(panel);
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.deepStrictEqual(await panel.$$eval('#result-table tr[data-size]', (ns) => ns.map((r) => [r.dataset.size, r.dataset.pick || ''])), [['S', ''], ['M', ''], ['L', 'recommended'], ['XL', '']]);
    assert.ok(!/−0(?![.\d])/.test(await text(panel, '#result-table')), 'a difference that rounds to nothing reads 0, never −0');
    assert.match(await text(panel, '#result-reliability'), /^Reliability: medium — .*Fynd hasn’t checked them/);
    assert.match(await text(panel, '#result-source'), /read from shop\.example\.test and confirmed by you\. Not verified by Fynd\./);
    /* what reached Fynd: the saved garments once, the comparison once — with the session, from the extension */
    const mine = hits.slice(before);
    assert.deepStrictEqual(mine.map((h) => [h.method, h.path + h.search, h.status]).filter((h) => h[0] !== 'OPTIONS'), [['GET', '/api/fit-profile', 200], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    /* the browser's own Fynd session on both; Chrome sends Origin on the POST (a GET from an extension with host access carries none) */
    assert.ok(mine.filter((h) => h.method !== 'OPTIONS').every((h) => h.cookie), 'the browser’s own Fynd session cookie');
    assert.strictEqual(mine.find((h) => h.method === 'POST').origin, EXT_ORIGIN, 'from the extension’s origin, which the API allows');
    const sent = mine.find((h) => h.method === 'POST').body;
    assert.deepStrictEqual(Object.keys(sent).sort(), ['chart', 'referenceType']);
    assert.strictEqual(sent.referenceType, 'hoodies');
    assert.deepStrictEqual([sent.chart.measures, sent.chart.unit, sent.chart.type, sent.chart.sizes.length], ['finished-garment', 'cm', 'hoodies', 4]);
    assert.deepStrictEqual(sent.chart.sizes[2].provenance.chestWidth, { source: 'page-table', header: 'Chest (½)', corrected: false });
    assert.strictEqual(sent.chart.url, 'https://shop.example.test/products/heavyweight-hoodie', 'the canonical address, no tracking');
    await close();
  });

  await test('W2: the top-ranked size is outside a band, the next is inside every one — the panel recommends the next, says why, and still shows the ranking as the engine made it', async () => {
    /* beside this chart, L ranks first but is 4 cm (1.57 in) longer in the body than this garment — past the 1.5 in band;
       M ranks second (a near tie with L) and is inside every band. Fynd's real handler decides. */
    /* chest 57.5 (57 when the shoulders were compared too: they aren't now — the product doesn't say how its sleeves are attached) */
    await signIn({ hoodies: { unit: 'cm', chestWidth: 57.5, bodyLength: 64, shoulderWidth: 49.5, sleeveLength: 62.5 } });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    const before = hits.length;
    await toResults(panel);
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.strictEqual(await text(panel, '#result-size'), 'M');
    /* every size as ranked, the answer marked: L is still #1, M is the one recommended */
    const rows = await panel.$$eval('#result-table tr[data-size]', (ns) => ns.map((r) => [r.dataset.size, r.dataset.pick || '', r.lastElementChild.textContent]));
    assert.deepStrictEqual(rows, [['S', '', '#4'], ['M', 'recommended', '#2'], ['L', '', '#1'], ['XL', '', '#3']]);
    /* why: M meets the criteria; L ranks closer but is outside them */
    const said = (await texts(panel, '#result-messages p')).join(' ');
    assert.match(said, /^M is the closest size to your reference across chest, length and sleeves that meets Fynd’s comparison criteria\. L ranks closer overall, but differs from your reference by more than Fynd’s comparison accepts on at least one measurement\.$/);
    /* M's own confidence and caveats — never lowered for L, never about L */
    assert.match(await text(panel, '#result-reliability'), /^Reliability: medium — /);
    const caveats = await texts(panel, '#result-caveats li');
    assert.ok(caveats.some((x) => x.startsWith('M differs from your reference')) && !caveats.some((x) => /^L (differs|and)/.test(x)), JSON.stringify(caveats));
    /* one comparison request, as ever */
    assert.deepStrictEqual(hits.slice(before).filter((h) => h.method === 'POST').map((h) => h.path + h.search), ['/api/size-recommendation?compare=1&candidate=1']);
    await close();
  });

  await test('after a purchase: “Bought it?” keeps how it fit — on the fit profile’s own feedback, with this page’s product, the size bought and the saved garment compared', async () => {
    const user = await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await toResults(panel);
    await view(panel, 'results');
    const before = hits.length;
    /* closed, it asks nothing */
    assert.strictEqual(await panel.isVisible('#result-feedback summary'), true);
    assert.strictEqual(hits.length, before);
    await panel.click('#result-feedback summary');
    await panel.waitForSelector('#result-feedback form');
    /* the sizes compared, the one the decision chose first */
    assert.deepStrictEqual(await panel.$$eval('#result-feedback select option', (ns) => ns.map((o) => o.value)), ['S', 'M', 'L', 'XL']);
    assert.strictEqual(await panel.inputValue('#result-feedback select'), 'L');
    assert.deepStrictEqual(await texts(panel, '#result-feedback .fyf-choice'), ['Just right', 'Too tight', 'Too loose', 'Too short', 'Too long']);
    /* nothing chosen: said, nothing sent */
    await panel.click('#result-feedback .fyf-save');
    assert.match(await text(panel, '#result-feedback .fyf-status'), /Say how it fit/);
    /* just right and a problem exclude each other */
    await panel.check('#result-feedback input[value="just-right"]');
    await panel.check('#result-feedback input[value="too-narrow"]');
    assert.strictEqual(await panel.isChecked('#result-feedback input[value="just-right"]'), false);
    await panel.check('#result-feedback input[value="too-short"]');
    /* consent first: without the tick, nothing is kept */
    await panel.click('#result-feedback .fyf-save');
    assert.match(await text(panel, '#result-feedback .fyf-status'), /Tick “Keep my fit feedback/);
    assert.strictEqual(await fitFeedback.read(user.id).then((r) => r.entries.length), 0);
    await panel.check('#result-feedback .fyf-consent input');
    await panel.click('#result-feedback .fyf-save');
    await panel.waitForFunction(() => /Saved: how size L fit/.test(document.querySelector('#result-feedback .fyf-status').textContent));
    const kept = (await fitFeedback.read(user.id)).entries;
    assert.strictEqual(kept.length, 1);
    const e = kept[0];
    assert.deepStrictEqual([e.product.url, e.brand, e.product.name, e.category, e.sizeTried, e.recommendedSize, e.asExpected, e.issues.join(), e.referenceType],
      ['https://shop.example.test/products/heavyweight-hoodie', 'Illustrative Outfitters', 'Illustrative Heavyweight Hoodie', 'hoodies', 'L', 'L', false, 'too-narrow,too-short', 'hoodies']);
    assert.deepStrictEqual(e.reference && e.reference.measurements, HOODIE, 'the exact saved garment, copied on the server');
    /* what reached Fynd: the account (for the CSRF token), the feedback read, the consent and the entry — all with the session, from the extension */
    const mine = hits.slice(before).filter((h) => h.method !== 'OPTIONS');
    assert.deepStrictEqual(mine.map((h) => [h.method, h.path + h.search, h.body && h.body.action, h.status]),
      [['GET', '/api/account', null, 200], ['GET', '/api/fit-profile?part=feedback', null, 200], ['POST', '/api/fit-profile', 'feedback-consent', 200], ['POST', '/api/fit-profile', 'feedback-add', 200]]);
    assert.ok(mine.every((h) => h.cookie));
    /* told again for the same size: updated, not doubled */
    await panel.check('#result-feedback input[value="just-right"]');
    await panel.click('#result-feedback .fyf-save');
    await panel.waitForFunction(() => /Updated: how size L fit/.test(document.querySelector('#result-feedback .fyf-status').textContent));
    assert.strictEqual((await fitFeedback.read(user.id)).entries.length, 1);
    assert.strictEqual((await fitFeedback.read(user.id)).entries[0].asExpected, true);
    await close();
  });

  await test('after a purchase, signed out by then: “Bought it?” says to sign in on Fynd, and keeps nothing', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await toResults(panel);
    await view(panel, 'results');
    await context.clearCookies();
    await panel.click('#result-feedback summary');
    await panel.waitForSelector('#result-feedback .fyf-note a');
    assert.match(await text(panel, '#result-feedback'), /Sign in to Fynd to keep how it fit/);
    assert.match(await panel.getAttribute('#result-feedback .fyf-note a', 'href'), /\/account\.html$/);
    await close();
  });

  await test('a chart measuring length and sleeve from the centre back: too few in common with a garment measured from the shoulder — blocked before any comparison, the panel asks for exactly those two, saves them to the saved garment, and then compares', async () => {
    /* the garment measured only the form's way: no alternates yet */
    const user = await signIn({ hoodies: HOODIE }, { noAlternates: true });
    const before = hits.length;
    const { panel, close } = await open('centre-back-hoodie.html');
    await toReview(panel);
    assert.deepStrictEqual(await panel.$$eval('select[data-role="method"]', (ns) => ns.map((s) => s.value)), [FORM.chestWidth, FORM.shoulderWidth, 'center-back-to-hem', 'center-back-to-cuff']);
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-key="profile:hoodies"]');
    /* never a request that can't succeed: Compare stays off, and the panel says what is missing */
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    assert.strictEqual(await panel.getAttribute('#references li[data-key="profile:hoodies"]', 'data-eligible'), 'false');
    const missing = (await texts(panel, '#reference-problems li')).join(' | ');
    assert.match(missing, /at least three measurements taken the same way/);
    assert.match(missing, /Length: the chart measures it from the centre back of the neck to the hem/);
    assert.match(missing, /Sleeve: the chart measures it from the centre back of the neck to the cuff/);
    assert.match(missing, /Shoulders: .*seam to seam, from a seam, and how this product’s sleeves are attached isn’t known/);
    assert.strictEqual(hits.slice(before).filter((h) => h.method === 'POST' && h.path === '/api/size-recommendation').length, 0, 'nothing compared');
    /* measured here, the way the chart measures: only those two, saved to that garment on the profile */
    await showGarments(panel);
    await panel.click('#references li[data-key="profile:hoodies"] button[data-edit]');
    await panel.waitForSelector('#ref-editor:not([hidden])');
    assert.deepStrictEqual(await panel.$$eval('#ref-measures input', (ns) => ns.map((i) => i.dataset.dim)), ['bodyLength', 'sleeveLength']);
    assert.deepStrictEqual(await panel.$$eval('#ref-measures select', (ns) => ns.map((s) => s.value)), ['center-back-to-hem', 'center-back-to-cuff']);
    await panel.fill('#ref-m-bodyLength', '66');
    await panel.fill('#ref-m-sleeveLength', '300');
    await panel.click('#ref-save');
    /* out of its range: refused by the profile's own rules, nothing compared */
    await panel.waitForFunction(() => document.getElementById('ref-errors').textContent.length > 0, null, { timeout: 8000 });
    assert.match(await text(panel, '#ref-errors'), /Sleeve from the centre back should be/);
    await panel.fill('#ref-m-sleeveLength', '84');
    await panel.click('#ref-save');
    await panel.waitForFunction(() => document.getElementById('ref-editor').hidden && !document.getElementById('compare').disabled, null, { timeout: 8000 });
    assert.match(await text(panel, '#references li[data-key="profile:hoodies"] .fp-option-status'), /Compares with this chart on: chest, length, sleeve/);
    await panel.click('#compare');
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.match(await text(panel, '#result-more'), /Compared using your length from the centre back and sleeve from the centre back/);
    /* the saves went through the fit profile (the refused one too), then one comparison */
    const posts = hits.slice(before).filter((h) => h.method === 'POST').map((h) => [h.path + (h.search || ''), h.body && h.body.action, h.status]);
    assert.deepStrictEqual(posts, [['/api/fit-profile', 'alternates', 400], ['/api/fit-profile', 'alternates', 200], ['/api/size-recommendation?compare=1&candidate=1', undefined, 200]]);
    const stored = (await fitProfiles.read(user.id)).profile.garments.hoodies.anchor;
    assert.deepStrictEqual(stored.alternates, [{ dimension: 'bodyLength', method: 'center-back-to-hem', value: 66 }, { dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }]);
    assert.deepStrictEqual(stored.measurements, HOODIE, 'its own measurements as they were');
    await close();
  });

  await test('another product read in the same panel: what was chosen for the last one doesn’t carry over; the same one read again keeps it', async () => {
    const { shop, panel, close } = await open('variants-hoodie.html');
    await view(panel, 'review');
    /* the kind changed where the product is shown, on the one page: behind its badge's Edit */
    await editKind(panel);
    await panel.selectOption('#p-type', 'sweatshirts');
    await panel.click('#review-reread');
    await settle(panel);
    assert.strictEqual(await panel.inputValue('#p-type'), 'sweatshirts', 'the same product, read again');
    /* the shopper's correction kept, said as the badge — never put back to the kind the name says */
    assert.deepStrictEqual([await panel.isVisible('#p-type-badge'), await text(panel, '#p-type-badge-text'), await shut(panel, '#p-type')], [true, 'Sweatshirt', true]);
    await shop.goto(`${SHOP}/shop/html-only-tee.html`, { waitUntil: 'load' });
    await settle(panel);
    await panel.click('#review-reread');
    await panel.waitForFunction(() => document.getElementById('p-name').value === 'Illustrative Pocket Tee');
    assert.strictEqual(await panel.inputValue('#p-type'), 'tshirts', 'a new product: its own kind, from its own name');
    await close();
  });

  section('a page without structured data, with an ambiguous value');

  await test('the product from what the page shows; a range is flagged and blocks until corrected; a garment with too few comparable measurements is stopped before comparing, and says why', async () => {
    await signIn({ tshirts: TEE });
    const { panel, close } = await open('html-only-tee.html');
    await settle(panel);
    assert.strictEqual(await panel.inputValue('#p-name'), 'Illustrative Pocket Tee');
    assert.strictEqual(await panel.inputValue('#p-brand'), 'Illustrative Goods');
    assert.strictEqual(await panel.inputValue('#p-type'), 'tshirts');
    assert.deepStrictEqual(await panel.$$eval('#p-sizes li', (ns) => ns.map((x) => x.textContent)), ['S', 'M', 'L', 'XL']);
    await toReview(panel);
    assert.strictEqual(await panel.evaluate(() => document.getElementById('review-details').open), true, 'something to fix: the measurements are open');
    assert.strictEqual(await panel.inputValue('#review-unit'), 'in');
    assert.strictEqual(await panel.getAttribute('input[data-role="value"][data-row="2"][data-col="0"]', 'data-problem'), 'range');
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    const problems = (await texts(panel, '#review-problems li')).join(' | ');
    assert.match(problems, /aren’t single numbers \(sizes L\)/);
    assert.match(problems, /how the chart measures the body length/);
    await panel.fill('input[data-role="value"][data-row="2"][data-col="0"]', '21.5');
    assert.strictEqual(await panel.getAttribute('input[data-role="value"][data-row="2"][data-col="0"]', 'data-corrected'), 'true');
    await panel.selectOption('select[data-role="method"][data-col="1"]', 'not-stated');
    assert.deepStrictEqual(await texts(panel, '#review-problems li'), []);
    /* the chart read, but a chest and a length — one measured by a method the chart doesn't state — aren't three in common */
    const before = hits.length;
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-key="profile:tshirts"]');
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    const missing = (await texts(panel, '#reference-problems li')).join(' | ');
    /* a tee measured for chest and length only: two measurements, short of the three the engine needs */
    assert.match(missing, /This garment needs its own measurements, laid flat — at least three, chest included/);
    assert.match(missing, /Length: the chart doesn’t say how it’s measured/);
    assert.match(missing, /Shoulders: this chart doesn’t give it/);
    await panel.click('#compare', { force: true });
    assert.strictEqual(await settle(panel), 'review');
    assert.strictEqual(hits.slice(before).filter((h) => h.method === 'POST').length, 0, 'nothing compared');
    await close();
  });

  await test('a body chart is shown for what it is and can’t be chosen; the measurements can be entered by hand instead', async () => {
    const { panel, close } = await open('body-chart.html');
    await toMeasure(panel);
    assert.strictEqual(await panel.isDisabled('input[name="chart"]'), true);
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    assert.strictEqual(await text(panel, '#measure-text'), 'Illustrative Brand lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.');
    assert.strictEqual(await text(panel, '#charts .fp-kind'), 'Body measurements');
    await panel.click('#manual-entry');
    await view(panel, 'review');
    assert.strictEqual(await text(panel, '#review-title'), 'Enter the measurements');
    await close();
  });

  await test('a chart that doesn’t say what it measures: no box to confirm it as the garment’s, and nothing the shopper says makes it comparable — the panel says why', async () => {
    const { panel, close } = await open('unlabelled.html');
    await toReview(panel);
    const unknown = /The retailer’s chart does not specify whether these measurements describe the garment or the body\. Fynd will not guess, so this chart cannot be used for garment-to-garment comparison\./;
    assert.match(await text(panel, '#review-kind'), unknown);
    assert.strictEqual(await panel.isHidden('#review-confirm-row'), true, 'no confirmation is offered');
    /* the shopper answers everything else the panel asks */
    await panel.selectOption('select[data-role="method"][data-col="0"]', FORM.chestWidth);
    await panel.selectOption('select[data-role="method"][data-col="1"]', 'not-stated');
    if (!(await panel.inputValue('#review-unit'))) await panel.selectOption('#review-unit', 'in');
    /* even a box ticked by hand, past the hidden row, changes nothing */
    await panel.evaluate(() => { const c = document.getElementById('review-confirm'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
    const problems = await texts(panel, '#review-problems li');
    assert.ok(problems.some((t) => unknown.test(t)), problems.join(' | '));
    assert.ok(!problems.some((t) => /Confirm these are the garment’s own measurements/.test(t)));
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'never compared');
    await close();
  });

  await test('an “Item Size Chart” line just above the table, after a long description: the page’s claim is kept and the shopper confirms it; two units in one cell are never read as one number, and no method is filled in', async () => {
    const { panel, close } = await open('item-size-chart.html');
    await toReview(panel);
    assert.match(await text(panel, '#review-kind'), /Text near this table says it gives the garment’s own measurements; the chart itself doesn’t say\./);
    assert.strictEqual(await panel.isHidden('#review-confirm-row'), false, 'a claim the page makes is the shopper’s to confirm');
    const problems = (await texts(panel, '#review-problems li')).join(' | ');
    assert.match(problems, /Confirm these are the garment’s own measurements/);
    assert.match(problems, /Some values aren’t single numbers \(sizes S, M, L\)/);
    assert.match(problems, /Choose how the chart measures the chest width/);
    assert.ok(!/does not specify whether these measurements describe the garment or the body/.test(problems));
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    await close();
  });

  await test('two tables, each labelled by its own words: “Item Size Chart” speaks only for the first; a “Body measurements” heading opening a long block still speaks for the second — never crossing to the other table', async () => {
    const { panel, close } = await open('heading-blocks.html');
    await toMeasure(panel);
    const options = await panel.$$eval('#charts .fp-option', (ls) => ls.map((l) => [l.querySelector('.fp-option-detail').textContent.split(' · ')[1], l.querySelector('.fp-kind').dataset.kind, l.querySelector('input').disabled]));
    assert.deepStrictEqual(options, [['Chest Width, Length, Sleeve Length', 'finished-garment', false], ['Chest, Waist', 'body', true]]);
    await close();
  });

  await test('each table speaks only for itself: another section’s heading (over a picture) never labels a table; a heading in the table’s own section does, across a wrapper or a long paragraph; and a garment heading never reaches a second, unlabelled table', async () => {
    const Payload = require('../extension/vendor/fynd-payload.js');
    const page = await context.newPage();
    await page.goto(`${SHOP}/shop/sections.html`);
    const cases = await page.$$eval('table', (ts) => ts.map((t) => t.closest('article').dataset.case));
    const raw = await page.evaluate(`(function(){ ${fs.readFileSync(path.join(REPO, 'extension', 'collect.js'), 'utf8')}; return fyndCollect(); })()`);
    assert.strictEqual(raw.tables.length, cases.length, 'every table read');
    const got = raw.tables.map((t, i) => [cases[i], Payload.candidates({ tables: [t] }).list[0].chart.measures, /Item Size Chart/.test(t.before)]);
    assert.deepStrictEqual(got, [
      ['unrelated-section', 'not-stated', false],
      ['unrelated-section-garment-shaped', 'not-stated', false],
      ['unrelated-div-section-garment-shaped', 'not-stated', false],
      ['two-sections', 'finished-garment', true],
      ['two-sections', 'body', false],
      ['same-section-heading', 'finished-garment', false],
      ['long-paragraph-between', 'finished-garment', true],
      ['garment-heading-then-unlabelled-body-style', 'finished-garment', false],
      ['garment-heading-then-unlabelled-body-style', 'not-stated', false],
      ['software-directed', 'not-stated', false]
    ]);
    await page.close();
  });

  await test('a garment claim made only by text addressed to software: never the garment’s — no box to confirm it, a forced tick changes nothing, and nothing is compared', async () => {
    const { panel, close } = await open('software-claim.html');
    await toReview(panel);
    const unknown = /The retailer’s chart does not specify whether these measurements describe the garment or the body\. Fynd will not guess/;
    assert.match(await text(panel, '#review-kind'), unknown);
    assert.strictEqual(await panel.isHidden('#review-confirm-row'), true);
    await panel.evaluate(() => { const c = document.getElementById('review-confirm'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
    for (const sel of await panel.$$eval('select[data-role="method"]', (ss) => ss.map((s) => `select[data-role="method"][data-col="${s.dataset.col}"]`))) await panel.selectOption(sel, 'not-stated');
    if (!(await panel.inputValue('#review-unit'))) await panel.selectOption('#review-unit', 'in');
    const problems = await texts(panel, '#review-problems li');
    assert.ok(problems.some((t) => unknown.test(t)), problems.join(' | '));
    assert.ok(!problems.some((t) => /Confirm these are the garment’s own measurements/.test(t)));
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'never compared');
    await close();
  });

  await test('no chart and a kind Fynd can’t tell: the shopper chooses the kind, then enters each size by hand — sent as the shopper’s own', async () => {
    const user = await signIn(null);
    const p = profileWith({ tshirts: TEE });
    p.garments.tshirts.anchor.alternates = [{ dimension: 'shoulderWidth', method: 'broadest-part-of-shoulders', value: 19 }];
    await fitProfiles.save(user.id, p);
    const { panel, close } = await open('no-chart.html');
    await view(panel, 'product');
    assert.strictEqual(await panel.inputValue('#p-type'), '');
    await panel.click('#confirm-product');
    assert.match(await text(panel, '#product-error'), /Choose what kind of garment this is/);
    /* choosing the kind is the step: the panel goes on by itself, as "This is the product" would */
    await panel.selectOption('#p-type', 'tshirts');
    await view(panel, 'measure');
    assert.match(await text(panel, '#measure-text'), /^Fynd couldn’t identify an accessible size chart on this product page\./);
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    await panel.click('#manual-entry');
    await view(panel, 'review');
    assert.deepStrictEqual(await panel.$$eval('input[data-role="size"]', (ns) => ns.map((x) => x.value)), ['S', 'M', 'L']);
    await panel.check('#review-confirm');
    await panel.selectOption('#review-unit', 'in');
    await panel.fill('input[data-role="value"][data-row="2"][data-col="0"]', '21.5');
    await panel.fill('input[data-role="value"][data-row="2"][data-col="1"]', '19');
    await panel.fill('input[data-role="value"][data-row="2"][data-col="2"]', '29');
    for (const col of ['0', '1', '2', '3']) await panel.selectOption(`select[data-role="method"][data-col="${col}"]`, [FORM.chestWidth, 'broadest-part-of-shoulders', FORM.bodyLength, FORM.sleeveLength][Number(col)]);
    assert.deepStrictEqual(await texts(panel, '#review-problems li'), []);
    await panel.click('#review-add-size');
    await panel.fill('input[data-role="value"][data-row="3"][data-col="0"]', '23');
    assert.match((await texts(panel, '#review-problems li')).join(' | '), /Give every size with measurements its label/);
    await panel.fill('input[data-role="size"][data-row="3"]', 'XL');
    assert.deepStrictEqual(await texts(panel, '#review-problems li'), []);
    const before = hits.length;
    await toResults(panel, 'tshirts');
    await view(panel, 'results');
    const sent = hits.slice(before).find((h) => h.method === 'POST').body.chart;
    assert.deepStrictEqual(sent.sizes.map((s) => s.size), ['L', 'XL']);
    assert.ok(sent.sizes.every((s) => Object.values(s.provenance).every((p) => p.source === 'shopper')));
    assert.strictEqual(await text(panel, '#result-source'), 'Measurements: entered by you from the product’s chart. Your garment: from your Fynd fit profile.');
    await close();
  });

  await test('a page with no product: said so, with the choice to enter it by hand — never a product made up', async () => {
    const { panel, close } = await open('not-a-product.html');
    await view(panel, 'problem');
    assert.strictEqual(await text(panel, '#problem-title'), 'No product found on this page');
    assert.strictEqual(await panel.isHidden('#problem-manual'), false);
    await panel.click('#problem-manual');
    await view(panel, 'product');
    assert.strictEqual(await panel.inputValue('#p-name'), '');
    /* no https product page of its own: nothing to send either */
    assert.strictEqual(await shut(panel, '#review-findfit-row'), true);
    await close();
  });

  await test('pages that plainly aren’t one product — a collection page, a category whose only structured data is a list of nested Products (with og:type product and Product microdata tiles), an article carrying one Product, og:type product and product: tags, a ProductCollection, a page whose main entity is a list — no product found, nothing to send or confirm, never a product made from them', async () => {
    const kindOf = (page) => page.evaluate(`(function(){ ${fs.readFileSync(path.join(REPO, 'extension', 'collect.js'), 'utf8')}; return fyndCollect().pageKind; })()`);
    const want = {
      'name-only-category.html': { ogType: 'website', productMeta: false, microdata: false, microdataProducts: 0, ldTypes: ['CollectionPage'], ldProducts: 0, ldGroups: 0, mainTypes: [], mainProducts: 0 },
      'category-nested-products.html': { ogType: 'product', productMeta: false, microdata: true, microdataProducts: 2, ldTypes: ['ItemList'], ldProducts: 0, ldGroups: 0, mainTypes: [], mainProducts: 0 },
      'article-product-meta.html': { ogType: 'product', productMeta: true, microdata: false, microdataProducts: 0, ldTypes: ['BlogPosting', 'Product'], ldProducts: 1, ldGroups: 0, mainTypes: [], mainProducts: 0 },
      /* a ProductCollection is a list, not a product of the page's own (it is counted as none) */
      'product-collection.html': { ogType: 'website', productMeta: false, microdata: false, microdataProducts: 0, ldTypes: ['ProductCollection'], ldProducts: 0, ldGroups: 0, mainTypes: [], mainProducts: 0 },
      /* a list declared one level down, as the page's main entity */
      'category-main-entity.html': { ogType: 'product', productMeta: false, microdata: false, microdataProducts: 0, ldTypes: ['WebPage'], ldProducts: 0, ldGroups: 0, mainTypes: ['ItemList'], mainProducts: 0 }
    };
    for (const [file, kind] of Object.entries(want)) {
      const { shop, panel, close } = await open(file);
      await view(panel, 'problem');
      assert.strictEqual(await text(panel, '#problem-title'), 'No product found on this page', file);
      assert.strictEqual(await shut(panel, '#review-findfit-row'), true, `${file}: nothing to send`);
      assert.strictEqual(await shut(panel, '#review-findfit-confirm-row'), true, `${file}: nothing to confirm`);
      /* what the page says of itself, as collect.js reads it */
      assert.deepStrictEqual(await kindOf(shop), kind, file);
      await close();
    }
  });

  await test('a product page with one Product of its own, kept under a /category/ address: read as the product it is, sent without a tick — an address’s words never outweigh the page’s own product', async () => {
    const { shop, panel, close } = await open('product-category-path.html');
    await settle(panel);
    assert.notStrictEqual(await panel.evaluate(() => document.body.dataset.view), 'problem', 'read, not refused');
    assert.strictEqual(await panel.inputValue('#p-name'), 'Illustrative Loop-Back Hoodie');
    /* the one Send block, in Settings & Store Access (sidepanel.html #settings): the panel reads this product itself, so it isn't opened for it */
    assert.deepStrictEqual(await panel.evaluate(() => [document.getElementById('findfit').parentElement.id, document.getElementById('settings').contains(document.getElementById('findfit'))]), ['settings-findfit', true]);
    await showSettings(panel);
    assert.deepStrictEqual([await panel.isVisible('#review-findfit'), await shut(panel, '#review-findfit-confirm-row'), await panel.isDisabled('#review-findfit')], [true, true, false]);
    const kind = await shop.evaluate(`(function(){ ${fs.readFileSync(path.join(REPO, 'extension', 'collect.js'), 'utf8')}; return fyndCollect().pageKind; })()`);
    assert.deepStrictEqual([kind.ldTypes, kind.ldProducts], [['Product'], 1]);
    await close();
  });

  await test('a product page that names its product and says nothing of what kind of page it is: never sent on its own — Fynd says it can’t tell, Send waits for the shopper’s tick, and only then hands the product alone; a new read asks again', async () => {
    const P = require('../assets/fynd-payload.js');
    const { panel, close } = await open('title-only-product.html');
    await view(panel, 'problem');
    assert.strictEqual(await text(panel, '#problem-title'), 'Fynd can’t tell whether this page is one product');
    assert.match(await text(panel, '#problem-text'), /nothing on it says it is one specific product rather than a category, a search or an article/);
    assert.strictEqual(await panel.isHidden('#problem-manual'), false, 'hand entry still offered');
    /* the one Send block, in Settings & Store Access — opened by itself, as it is the way on for this page */
    assert.deepStrictEqual(await panel.evaluate(() => [document.getElementById('findfit').parentElement.id, document.getElementById('settings').open]), ['settings-findfit', true]);
    /* the confirmation, said plainly, with the page's own name for it; Send waits for it */
    await showSettings(panel);
    assert.strictEqual(await panel.isVisible('#review-findfit-confirm-row'), true);
    assert.strictEqual(await text(panel, '#review-findfit-confirm-note'), 'Fynd can’t independently confirm that this page represents one specific product: it may be a category, a search or an article. Tick the box only if it is the product you mean. Find Fit will still show it as read from the page, not verified by Fynd.');
    assert.strictEqual(await text(panel, '#review-findfit-confirm-label'), 'This page is one specific product: “Illustrative Ribbed Crew Sweatshirt”');
    assert.deepStrictEqual([await panel.isChecked('#review-findfit-confirm'), await panel.isDisabled('#review-findfit')], [false, true], 'nothing ticked, nothing to press');
    await panel.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      window.handedOn = [];
      chrome.tabs.create = (o) => { window.handedOn.push(o.url); return create(o); };
    });
    /* a press by script, past the disabled button: still nothing sent */
    await panel.evaluate(() => { const b = document.getElementById('review-findfit'); b.disabled = false; b.click(); b.disabled = true; });
    await panel.waitForTimeout(300);
    assert.deepStrictEqual(await panel.evaluate(() => window.handedOn), [], 'nothing sent unconfirmed');
    /* the shopper's tick: then, and only then, the product alone */
    await showSettings(panel);
    await panel.check('#review-findfit-confirm');
    assert.strictEqual(await panel.isDisabled('#review-findfit'), false);
    const before = asked.length;
    await showSettings(panel);
    const [opened] = await Promise.all([panel.context().waitForEvent('page'), panel.click('#review-findfit')]);
    await opened.close();
    const handed = await panel.evaluate(() => window.handedOn);
    assert.strictEqual(handed.length, 1, 'one tab, on one press');
    const m = /#fynd-chart=([A-Za-z0-9_-]+)$/.exec(handed[0]);
    const p = m && P.decode(m[1]).payload;
    assert.ok(p && !P.productOnly(p).error && P.importable(p).error === 'no-chart', 'a product-only transfer, no chart');
    assert.deepStrictEqual([p.chart, p.chartAbsent, p.page.url, p.product.name, p.product.imageUrl], [null, 'none-on-page', 'https://shop.example.test/products/ribbed-crew-sweatshirt', 'Illustrative Ribbed Crew Sweatshirt', 'https://img.shop.example.test/ribbed-crew.jpg']);
    assert.strictEqual(asked.length, before, 'the press itself asked nothing of any server');
    /* the confirmation's words, for a screen reader: on the box, and on Send while it waits */
    assert.deepStrictEqual([await panel.getAttribute('#review-findfit-confirm', 'aria-describedby'), await panel.getAttribute('#review-findfit', 'aria-describedby')], ['review-findfit-confirm-note', 'review-findfit-confirm-note']);
    /* several Find Fit tabs open (handoff.js, stood in for): the press is held for the shopper's choice of tab —
       and taking the tick back lets it go: neither choice can send it then */
    await panel.evaluate(() => {
      window.choseTab = [];
      FyndHandoff.send = async () => ({ how: 'ambiguous', choices: [4242, 4343] });
      FyndHandoff.sendTo = async (c, site, text, tabId) => { window.choseTab.push(['tab', tabId]); return { how: 'chosen', tabId }; };
      FyndHandoff.openNew = async () => { window.choseTab.push(['new']); return { how: 'new-tab', tabId: 1 }; };
    });
    await showSettings(panel);
    await panel.click('#review-findfit');
    await showSettings(panel);
    await panel.waitForSelector('#review-findfit-choose:not([hidden])');
    await showSettings(panel);
    await panel.uncheck('#review-findfit-confirm');
    assert.deepStrictEqual([await shut(panel, '#review-findfit-choose'), await panel.isDisabled('#review-findfit')], [true, true], 'the held transfer let go with the tick');
    /* pressed by script anyway, past the hidden choice */
    await panel.evaluate(() => { document.getElementById('review-findfit-choose').hidden = false; document.getElementById('review-findfit-last').click(); document.getElementById('review-findfit-new').click(); });
    await panel.waitForTimeout(300);
    assert.deepStrictEqual(await panel.evaluate(() => window.choseTab), [], 'nothing sent once the tick is taken back');
    /* ticked again: the shopper's choice of tab sends it, once */
    await panel.evaluate(() => { document.getElementById('review-findfit-choose').hidden = true; });
    await showSettings(panel);
    await panel.check('#review-findfit-confirm');
    await showSettings(panel);
    await panel.click('#review-findfit');
    await showSettings(panel);
    await panel.waitForSelector('#review-findfit-choose:not([hidden])');
    await showSettings(panel);
    await panel.click('#review-findfit-last');
    await panel.waitForFunction(() => window.choseTab.length === 1);
    assert.deepStrictEqual(await panel.evaluate(() => window.choseTab), [['tab', 4242]]);
    /* a new read of the page: the tick is let go, asked again */
    await panel.click('#problem-retry');
    await view(panel, 'problem');
    assert.deepStrictEqual([await panel.isChecked('#review-findfit-confirm'), await panel.isDisabled('#review-findfit')], [false, true], 'asked again');
    await close();
  });

  await test('a product page that says it is one (og:type product) and names its product and nothing else: its sizing can’t be read here, but Send to Find Fit hands the product alone at once, with why no chart came, nothing asked of any server', async () => {
    const P = require('../assets/fynd-payload.js');
    const { panel, close } = await open('name-only-product.html');
    await view(panel, 'problem');
    assert.strictEqual(await text(panel, '#problem-title'), 'Fynd can’t read this product’s sizing here');
    assert.strictEqual(await panel.isHidden('#problem-manual'), false, 'hand entry still offered');
    /* the one Send block, under this card */
    /* the one Send block, in Settings & Store Access — opened by itself, as it is the way on for this page */
    assert.deepStrictEqual(await panel.evaluate(() => [document.getElementById('findfit').parentElement.id, document.getElementById('settings').open]), ['settings-findfit', true]);
    await showSettings(panel);
    assert.strictEqual(await panel.isVisible('#review-findfit'), true);
    assert.match(await text(panel, '#review-findfit-note'), /^Sends this product as its page names it .* No size chart was found on this page, so none goes with it\./);
    /* the page says it is a product page (og:type product): nothing to confirm */
    assert.deepStrictEqual([await shut(panel, '#review-findfit-confirm-row'), await panel.isDisabled('#review-findfit')], [true, false]);
    await panel.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      window.handedOn = [];
      chrome.tabs.create = (o) => { window.handedOn.push(o.url); return create(o); };
    });
    const before = asked.length;
    await showSettings(panel);
    const [opened] = await Promise.all([panel.context().waitForEvent('page'), panel.click('#review-findfit')]);
    await opened.close();
    const handed = await panel.evaluate(() => window.handedOn);
    assert.strictEqual(handed.length, 1, 'one tab, on one press');
    const m = /#fynd-chart=([A-Za-z0-9_-]+)$/.exec(handed[0]);
    const p = m && P.decode(m[1]).payload;
    assert.ok(p && !P.productOnly(p).error, 'a product-only transfer');
    assert.deepStrictEqual([p.chart, p.chartAbsent, p.page.url, p.product.name, p.product.brand, p.product.imageUrl, p.retailer],
      [null, 'none-on-page', 'https://shop.example.test/products/loop-back-hoodie', 'Illustrative Loop-Back Hoodie', null, 'https://img.shop.example.test/loop-back-hoodie.jpg', 'Illustrative Shop']);
    assert.strictEqual(asked.length, before, 'the press itself asked nothing of any server');
    /* read again: the same card; and a page Fynd can read has the block back under the product */
    await panel.click('#problem-retry');
    await view(panel, 'problem');
    /* the one Send block, in Settings & Store Access — opened by itself, as it is the way on for this page */
    assert.deepStrictEqual(await panel.evaluate(() => [document.getElementById('findfit').parentElement.id, document.getElementById('settings').open]), ['settings-findfit', true]);
    await close();
    const { panel: next, close: closeNext } = await open('variants-hoodie.html');
    await settle(next);
    /* the one Send block stays in Settings & Store Access for a product the panel reads itself */
    assert.strictEqual(await next.evaluate(() => document.getElementById('findfit').parentElement.id), 'settings-findfit');
    await closeNext();
  });

  section('the shopper’s saved garments');

  await test('signed out: no account needed — the panel asks for a garment you own, keeps it in this browser only, and compares it on Fynd’s server; it is still there next time, and signing in adds the profile’s', async () => {
    await context.clearCookies();
    const before = hits.length;
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    /* nothing saved anywhere yet: the garment editor is open, and Compare is off */
    await panel.waitForSelector('#ref-editor:not([hidden])');
    assert.strictEqual(await panel.$$eval('input[name="reference"]', (ns) => ns.length), 0);
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    assert.match(await text(panel, '#reference-problems'), /Add a garment you own/);
    assert.match(await text(panel, '#reference-text'), /kept in this browser — no Fynd account needed/);
    assert.strictEqual(await panel.getAttribute('#reference-links a', 'href'), `${API}/account.html`);
    /* each measurement asked the way this chart takes it, where the guide allows it: the sleeve from the centre back */
    assert.deepStrictEqual(await panel.$$eval('#ref-measures select', (ns) => ns.map((x) => x.value)), [FORM.chestWidth, FORM.bodyLength, FORM.shoulderWidth, 'center-back-to-cuff']);
    assert.strictEqual(await panel.inputValue('#ref-type'), 'hoodies');
    /* the guide's own rules: a chest of 5 cm is refused, nothing kept */
    await panel.selectOption('#ref-unit', 'cm');
    await panel.fill('#ref-m-chestWidth', '5');
    await panel.click('#ref-save');
    await panel.waitForFunction(() => document.getElementById('ref-errors').textContent.length > 0);
    assert.match(await text(panel, '#ref-errors'), /Chest, flat should be between/);
    assert.deepStrictEqual(await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments')), {});
    await panel.fill('#ref-m-chestWidth', '58');
    await panel.fill('#ref-m-bodyLength', '68');
    await panel.fill('#ref-m-shoulderWidth', '50');
    await panel.fill('#ref-m-sleeveLength', '84');
    await panel.fill('#ref-brand', 'Owned Brand');
    await panel.click('#ref-save');
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-source="guest"]');
    const kept = (await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments'))).fyndGuestGarments.items[0].garment.anchor;
    assert.deepStrictEqual(kept.measurements, { unit: 'cm', chestWidth: 58, shoulderWidth: 50, sleeveLength: null, bodyLength: 68 });
    assert.deepStrictEqual(kept.alternates, [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }]);
    const label = await text(panel, '#references li[data-source="guest"]');
    assert.match(label, /Your own measurements, saved in this browser/);
    assert.match(label, /Compares with this chart on: chest, length, sleeve/);
    assert.ok(!/checked|verified/i.test(label), 'never called checked or verified');
    assert.strictEqual(await panel.isDisabled('#compare'), false);
    /* nothing about the garment reached Fynd yet: no profile write, no comparison */
    assert.strictEqual(hits.slice(before).filter((h) => h.method === 'POST').length, 0);
    await panel.click('#compare');
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.strictEqual(await text(panel, '#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.match(await text(panel, '#result-source'), /Your garment: measured by you, saved in this browser\./);
    assert.ok(!/verified by Fynd(?! )|checked by Fynd/.test((await text(panel, '#result-source')).replace('Not verified by Fynd', '')));
    /* the details behind a fold, the size first */
    assert.strictEqual(await panel.evaluate(() => document.getElementById('result-details').open), false);
    const mine = hits.slice(before).filter((h) => h.method === 'POST');
    assert.deepStrictEqual(mine.map((h) => h.path + h.search), ['/api/size-recommendation?compare=1&candidate=1'], 'one comparison, and no profile write');
    assert.deepStrictEqual(Object.keys(mine[0].body).sort(), ['chart', 'reference'], 'the garment sent with the one request it is used for');
    assert.strictEqual(mine[0].body.reference.type, 'hoodies');
    assert.strictEqual(mine[0].cookie, false, 'no Fynd session needed');
    await close();
    /* next time: still there, still in this browser only */
    const again = await open('variants-hoodie.html');
    await toReview(again.panel);
    await showGarments(again.panel);
    await again.panel.waitForSelector('#references li[data-source="guest"] input:checked');
    assert.strictEqual(await again.panel.isHidden('#ref-editor'), true);
    /* signing in on Fynd, then loading: the profile's garments are listed beside it */
    await signIn({ hoodies: HOODIE });
    assert.strictEqual(await text(again.panel, '#reference-retry'), 'Load my Fynd garments');
    await again.panel.click('#reference-retry');
    await showGarments(again.panel);
    await again.panel.waitForSelector('#references li[data-key="profile:hoodies"]');
    assert.match(await text(again.panel, '#references li[data-key="profile:hoodies"]'), /On your Fynd fit profile/);
    assert.match(await again.panel.$eval('#references input:checked', (r) => r.value), /^guest:g-/, 'the one chosen stays chosen');
    await again.close();
  });

  await test('a garment kept in this browser is edited and removed here: the unmeasured one is stopped before comparing, each value stays with the method beside it', async () => {
    await context.clearCookies();
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-source="guest"]');
    await showGarments(panel);
    await panel.click('#references li[data-source="guest"] button[data-edit]');
    await panel.waitForSelector('#ref-editor:not([hidden])');
    assert.strictEqual(await panel.inputValue('#ref-m-sleeveLength'), '84', 'the sleeve from the centre back, as saved');
    /* the sleeve's other way: its own value (none yet), the centre-back one kept for when it is chosen again */
    await panel.selectOption('#ref-w-sleeveLength', FORM.sleeveLength);
    assert.strictEqual(await panel.inputValue('#ref-m-sleeveLength'), '');
    await panel.fill('#ref-m-sleeveLength', '62');
    await panel.selectOption('#ref-w-sleeveLength', 'center-back-to-cuff');
    assert.strictEqual(await panel.inputValue('#ref-m-sleeveLength'), '84');
    /* take two measurements away: two left is too few — kept, but Compare stays off and says why */
    await panel.fill('#ref-m-bodyLength', '');
    await panel.fill('#ref-m-sleeveLength', '');
    await panel.click('#ref-save');
    await panel.waitForFunction(() => document.getElementById('ref-editor').hidden);
    const kept = (await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments'))).fyndGuestGarments.items[0].garment.anchor;
    assert.deepStrictEqual([kept.measurements.bodyLength, kept.measurements.sleeveLength, kept.alternates || []], [null, 62, []]);
    assert.strictEqual(await panel.getAttribute('#references li[data-source="guest"]', 'data-eligible'), 'false');
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    const missing = (await texts(panel, '#reference-problems li')).join(' | ');
    assert.match(missing, /this garment has 1 for this chart/);
    assert.match(missing, /Sleeve: the chart measures it from the centre back of the neck to the cuff/);
    const before = hits.length;
    await panel.click('#compare', { force: true });
    assert.strictEqual(await settle(panel), 'review');
    assert.strictEqual(hits.slice(before).filter((h) => h.method === 'POST').length, 0, 'nothing compared');
    /* its construction, kept as said; then removed from this browser */
    await showGarments(panel);
    await panel.click('#references li[data-source="guest"] button[data-edit]');
    await panel.selectOption('#ref-construction', 'raglan');
    await panel.fill('#ref-m-bodyLength', '68');
    await panel.click('#ref-save');
    await panel.waitForFunction(() => document.getElementById('ref-editor').hidden);
    assert.strictEqual((await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments'))).fyndGuestGarments.items[0].garment.anchor.construction, 'raglan');
    await showGarments(panel);
    await panel.click('#references li[data-source="guest"] button[data-edit]');
    await panel.click('#ref-delete');
    await panel.waitForFunction(() => !document.querySelector('#references li[data-source="guest"]'));
    assert.deepStrictEqual((await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments'))).fyndGuestGarments, { v: 2, items: [] });
    await close();
  });

  await test('a second hoodie saved in this browser is added beside the first, never in its place: both kept, both listed, still both after reopening; editing one leaves the other as it was', async () => {
    await context.clearCookies();
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    const add = async (brand, chest) => {
      /* Add a reference garment sits with the saved garments, behind Change */
      if (await panel.isHidden('#ref-editor')) { await showGarments(panel); await panel.click('#ref-add'); }
      await panel.waitForSelector('#ref-editor:not([hidden])');
      await panel.selectOption('#ref-unit', 'cm');
      await panel.fill('#ref-brand', brand);
      await panel.fill('#ref-m-chestWidth', chest);
      await panel.fill('#ref-m-bodyLength', '68');
      await panel.fill('#ref-m-shoulderWidth', '50');
      await panel.fill('#ref-m-sleeveLength', '84');
      await panel.click('#ref-save');
      await panel.waitForFunction(() => document.getElementById('ref-editor').hidden);
    };
    assert.strictEqual(await panel.$$eval('#references li[data-source="guest"]', (ns) => ns.length), 0, 'none kept yet');
    await add('First Brand', '58');
    await add('Second Brand', '61');
    const kept = (await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments'))).fyndGuestGarments;
    assert.strictEqual(kept.items.length, 2, 'two hoodies kept');
    assert.deepStrictEqual(kept.items.map((x) => [x.type, x.garment.anchor.brand, x.garment.anchor.measurements.chestWidth]), [['hoodies', 'First Brand', 58], ['hoodies', 'Second Brand', 61]]);
    assert.notStrictEqual(kept.items[0].id, kept.items[1].id);
    const listed = await texts(panel, '#references li[data-source="guest"] .fp-option-head');
    assert.deepStrictEqual(listed, ['First Brand hoodie', 'Second Brand hoodie']);
    assert.strictEqual(await panel.$eval('#references input:checked', (r) => r.value), `guest:${kept.items[1].id}`, 'the one just saved is chosen');
    /* editing the first: the second untouched */
    await showGarments(panel);
    await panel.click(`#references li[data-key="guest:${kept.items[0].id}"] button[data-edit]`);
    await panel.waitForSelector('#ref-editor:not([hidden])');
    assert.strictEqual(await panel.inputValue('#ref-brand'), 'First Brand');
    await panel.fill('#ref-m-chestWidth', '59');
    await panel.click('#ref-save');
    await panel.waitForFunction(() => document.getElementById('ref-editor').hidden);
    const after = (await panel.evaluate(() => chrome.storage.local.get('fyndGuestGarments'))).fyndGuestGarments.items;
    assert.deepStrictEqual(after.map((x) => [x.id, x.garment.anchor.measurements.chestWidth]), [[kept.items[0].id, 59], [kept.items[1].id, 61]]);
    await close();
    /* a new panel session: both still there, with the same ids */
    const again = await open('variants-hoodie.html');
    await toReview(again.panel);
    await again.panel.waitForFunction(() => document.querySelectorAll('#references li[data-source="guest"]').length === 2);
    assert.deepStrictEqual(await again.panel.$$eval('#references li[data-source="guest"]', (ns) => ns.map((n) => n.dataset.key)), after.map((x) => `guest:${x.id}`));
    /* tidy up for the tests after this one */
    await again.panel.evaluate(() => chrome.storage.local.remove('fyndGuestGarments'));
    await again.close();
  });

  await test('signed in with nothing saved: the garment editor is open here, and the link edits the profile on Fynd', async () => {
    await signIn(null);
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await panel.waitForFunction(() => /fit-profile\.html$/.test((document.querySelector('#reference-links a') || {}).href || ''));
    assert.strictEqual(await panel.getAttribute('#reference-links a', 'href'), `${API}/fit-profile.html`);
    assert.strictEqual(await panel.isHidden('#ref-editor'), false);
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    await close();
  });

  await test('a session that ends while the panel stays open: the next page read asks Fynd again — signed out is recognised and the profile’s garments are gone; ordinary redraws ask nothing', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-key="profile:hoodies"]');
    const asked = () => hits.filter((h) => h.method === 'GET' && h.path === '/api/fit-profile').length;
    /* redraws on the same page: the profile isn't asked for again */
    const once = asked();
    await panel.click('#review-details summary');
    await panel.selectOption('select[data-role="method"][data-col="0"]', 'garment-circumference');
    await panel.selectOption('select[data-role="method"][data-col="0"]', FORM.chestWidth);
    await editKind(panel);
    await panel.selectOption('#p-type', 'sweatshirts');
    await editKind(panel);
    await panel.selectOption('#p-type', 'hoodies');
    assert.strictEqual(asked(), once, 'no profile request on a redraw');
    /* signed out on Fynd, then the page read again in the same panel */
    await context.clearCookies();
    await panel.click('#review-reread');
    await toReview(panel);
    await panel.waitForFunction(() => /account\.html$/.test((document.querySelector('#reference-links a') || {}).href || ''), null, { timeout: 8000 });
    assert.strictEqual(asked(), once + 1, 'asked once for the fresh read');
    assert.strictEqual(await panel.$$eval('#references li[data-source="profile"]', (ns) => ns.length), 0, 'the profile’s garments are gone');
    assert.strictEqual(await text(panel, '#reference-retry'), 'Load my Fynd garments');
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    await close();
  });

  await test('several saved: the same kind is chosen first; a T-shirt, one family with a hoodie, is listed after it — choosable, its kind said, and compared by the same rules', async () => {
    await signIn({ hoodies: HOODIE, tshirts: TEE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await showGarments(panel);
    await panel.waitForSelector('input[name="reference"][value="profile:tshirts"]');
    assert.strictEqual(await panel.$eval('input[name="reference"]:checked', (r) => r.value), 'profile:hoodies', 'its own kind first');
    const tee = await panel.$eval('input[name="reference"][value="profile:tshirts"]', (r) => [r.disabled, r.closest('label').textContent, r.closest('li').dataset.compatible]);
    assert.deepStrictEqual([tee[0], tee[2]], [false, 'true'], 'a top for a top: choosable');
    assert.match(tee[1], /Owned Brand T-shirt, size L.*A T-shirt beside this hoodie: compared only on the measurements taken the same way\./);
    assert.ok(!/stand in|never compares/.test(tee[1]), tee[1]);
    assert.deepStrictEqual(await panel.$$eval('#references li', (ns) => ns.map((li) => li.dataset.key)), ['profile:hoodies', 'profile:tshirts'], 'its own kind first');
    assert.match(await panel.$eval('input[name="reference"][value="profile:hoodies"]', (r) => r.closest('label').textContent), /Owned Brand hoodie, size L.*On your Fynd fit profile.*Chest 58 cm/);
    await close();
  });

  section('when the comparison fails');

  async function failing(fault, expect) {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    faults.push(Object.assign({ path: '/api/size-recommendation', method: 'POST' }, fault));
    await toResults(panel);
    await view(panel, 'error');
    assert.strictEqual(await text(panel, '#error-title'), expect.title);
    if (expect.text) assert.match(await text(panel, '#error-text'), expect.text);
    if (expect.list) assert.deepStrictEqual(await texts(panel, '#error-list li'), expect.list);
    assert.strictEqual(await text(panel, '#error-retry'), expect.retry || 'Try again');
    assert.strictEqual(await panel.isHidden('#result-size'), true);
    return { panel, close };
  }

  await test('a server error: nothing compared, said so; trying again compares', async () => {
    const { panel, close } = await failing({ status: 500, body: { error: 'Could not work out a comparison.' } }, { title: 'Fynd couldn’t compare just now', text: /Nothing was compared/ });
    await panel.click('#error-retry');
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    await close();
  });

  await test('rate limited: says how long to wait, from the server’s Retry-After', async () => {
    const { close } = await failing({ status: 429, body: { error: 'Too many comparisons', reason: 'rate-limited' }, headers: { 'Retry-After': '120' } }, { title: 'Too many comparisons just now', text: /Try again in 2 min/ });
    await close();
  });

  await test('the session ended: sign in again, and choose the garment again', async () => {
    const { panel, close } = await failing({ status: 401, body: { error: 'Sign in', reason: 'sign-in-required' } }, { title: 'Sign in to Fynd', retry: 'Choose your garment again' });
    await panel.click('#error-retry');
    await view(panel, 'review');
    await showGarments(panel);
    await panel.waitForSelector('#references input[name="reference"]');
    await close();
  });

  await test('the server refuses the chart: its own messages, listed', async () => {
    const { close } = await failing({ status: 400, body: { error: 'This chart measures the body.', reason: 'body-measurements', errors: [{ field: 'measures', message: 'This chart measures the body.' }] } }, { title: 'Fynd couldn’t read these measurements', list: ['This chart measures the body.'] });
    await close();
  });

  await test('no answer in time: a timeout, nothing compared', async () => {
    const { close } = await failing({ status: 200, delayMs: 2500, body: {} }, { title: 'Fynd didn’t answer in time', text: /Nothing was compared/ });
    await close();
  });

  await test('the saved garments can’t load (5xx): said so, with try again', async () => {
    await signIn({ hoodies: HOODIE });
    faults.push({ path: '/api/fit-profile', method: 'GET', status: 503, body: {} });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await panel.waitForFunction(() => /profile’s garments couldn’t be loaded/.test(document.getElementById('reference-links').textContent));
    assert.strictEqual(await text(panel, '#reference-retry'), 'Try again');
    await panel.click('#reference-retry');
    await showGarments(panel);
    await panel.waitForSelector('input[name="reference"][value="profile:hoodies"]');
    await close();
  });

  section('the AI-assisted reading (Gemini scripted on this machine)');

  const aiHits = () => hits.filter((h) => h.path === '/api/size-recommendation' && h.search === '?parse=1' && h.method === 'POST');

  await test('a chart Fynd reads on its own takes the fast path: no AI request at all, and the review says it was read automatically', async () => {
    await signIn({ hoodies: HOODIE });
    const before = aiHits().length;
    const calls = gemini.calls;
    const { panel, close } = await open('ai/fast-path.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    assert.strictEqual(await text(panel, '#review-path'), 'Read automatically from the page.');
    assert.strictEqual(await panel.isHidden('#review-check'), true);
    assert.deepStrictEqual([aiHits().length - before, gemini.calls - calls], [0, 0]);
    await close();
  });

  await test('two heading rows: Fynd asks its AI; the suggestions come back with the page’s own words, and nothing goes on until the shopper confirms them', async () => {
    await signIn({ tshirts: { unit: 'in', chestWidth: 20.5, bodyLength: 28, sleeveLength: 8.25 } });
    gemini.mode = 'answer';
    gemini.model = aiCase('multi-row-header').model;
    const before = aiHits().length;
    const { panel, close } = await open('ai/multi-row-header.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    assert.strictEqual(aiHits().length - before, 1);
    const sent = aiHits().slice(-1)[0];
    assert.deepStrictEqual(Object.keys(sent.body).sort(), ['table', 'type']);
    assert.deepStrictEqual(sent.body.table.grid[1], ['', '½ width', 'HPS', 'from shoulder seam'], 'the second heading row is sent');
    assert.ok(sent.cookie && sent.origin === EXT_ORIGIN);
    assert.match(await text(panel, '#review-path'), /Fynd’s AI suggested how to read this chart/);
    const list = await texts(panel, '#review-check-list li');
    assert.ok(list.some((t) => /“Chest ½ width” → Chest width, flat, armpit to armpit \(the page says “Chest” and “½ width”\)/.test(t)), list.join(' | '));
    assert.deepStrictEqual(await panel.$$eval('select[data-role="method"]', (ns) => ns.map((x) => x.value)), ['flat-width-armpit-to-armpit', 'high-point-shoulder-to-hem', 'shoulder-seam-to-cuff']);
    assert.strictEqual(await panel.inputValue('#review-unit'), 'in');
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'not until confirmed');
    if (process.env.FYND_SHOTS) await panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'ai-review.png'), fullPage: true });
    assert.match((await texts(panel, '#review-problems li')).join(' '), /Check the reading Fynd’s AI suggested, then confirm it/);
    await panel.check('#review-check-confirm');
    assert.deepStrictEqual(await texts(panel, '#review-problems li'), []);
    /* the reading confirmed, but the chart's sleeve is from the shoulder seam, and a page never says how its sleeves are
       attached: chest and length are all it has in common with the garment — too few, so nothing is compared */
    const cmpBefore = hits.length;
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-key="profile:tshirts"]');
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    const missing = (await texts(panel, '#reference-problems li')).join(' | ');
    assert.match(missing, /this garment has 2 for this chart/);
    assert.match(missing, /Sleeve: the chart measures it from the shoulder seam to the cuff, from a seam/);
    await panel.click('#compare', { force: true });
    assert.strictEqual(await settle(panel), 'review');
    assert.strictEqual(hits.slice(cmpBefore).filter((h) => h.method === 'POST' && h.path === '/api/size-recommendation').length, 0, 'nothing compared');
    await close();
  });

  await test('a table Fynd can’t read on its own is offered as “Not read automatically”; the AI’s reading of it comes back for confirming, with what stays open', async () => {
    gemini.mode = 'answer';
    gemini.model = aiCase('unusual-labels').model;
    const { panel, close } = await open('ai/unusual-labels.html');
    await toMeasure(panel);
    assert.strictEqual(await text(panel, '#charts .fp-kind'), 'Not read automatically');
    await panel.click('#use-chart');
    await view(panel, 'review');
    const notes = (await texts(panel, '#review-check-notes li')).join(' | ');
    assert.match(notes, /“Back”/);
    assert.deepStrictEqual(await panel.$$eval('select[data-role="dim"]', (ns) => ns.map((x) => x.value)), ['chestWidth', 'bodyLength', 'sleeveLength']);
    assert.deepStrictEqual(await panel.$$eval('select[data-role="method"]', (ns) => ns.map((x) => x.value)), ['flat-width-armpit-to-armpit', '', '']);
    await close();
  });

  await test('merged headings: the collector lines a merged cell up with its columns before anything is sent', async () => {
    gemini.mode = 'answer';
    gemini.model = aiCase('merged-header').model;
    const { panel, close } = await open('ai/merged-header.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    assert.deepStrictEqual(aiHits().slice(-1)[0].body.table.grid[0], ['Size', 'Chest', 'Chest', 'Length']);
    assert.match(await text(panel, '#review-path'), /couldn’t find enough on the page/);
    await close();
  });

  await test('text on the page aimed at the AI: the shopper sees that Fynd ignored it, and nothing it asked for is taken', async () => {
    gemini.mode = 'answer';
    gemini.model = aiCase('prompt-injection').model;
    const { panel, close } = await open('ai/prompt-injection.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    assert.match((await texts(panel, '#review-check-notes li')).join(' | '), /addressed to software.*Fynd ignored it/);
    assert.strictEqual(await panel.inputValue('#review-unit'), '', 'no unit from the injected text');
    assert.strictEqual(await panel.$eval('select[data-role="method"][data-col="1"]', (x) => x.value), '');
    await close();
  });

  await test('the AI unavailable, failing or too slow: Fynd keeps its own reading for the shopper to correct, and says why — never a made-up one', async () => {
    const tryWith = async (setup, expect) => {
      setup();
      const { panel, close } = await open('ai/flat-vs-circumference.html');
      await toMeasure(panel);
      await panel.click('#use-chart');
      await view(panel, 'review');
      assert.match(await text(panel, '#review-path'), expect);
      /* what made Fynd ask is still unresolved: the shopper must check its own reading before going on */
      assert.match((await texts(panel, '#review-check-list li')).join(' '), /couldn’t read part of this chart reliably/);
      assert.match((await texts(panel, '#review-problems li')).join(' '), /Check what Fynd marked as uncertain/);
      /* Fynd's own reading, kept: the stated circumference, the unstated length left to choose */
      assert.deepStrictEqual(await panel.$$eval('select[data-role="method"]', (ns) => ns.map((x) => x.value)), ['garment-circumference', '']);
      await close();
    };
    const key = process.env.GEMINI_API_KEY;
    await tryWith(() => { delete process.env.GEMINI_API_KEY; }, /AI reading isn’t available right now\. Fynd kept its own reading/);
    process.env.GEMINI_API_KEY = key;
    await tryWith(() => { gemini.mode = 'fail'; }, /The AI reading failed\. Fynd kept its own reading/);
    await tryWith(() => { gemini.mode = 'answer'; gemini.model = Object.assign({}, aiCase('flat-vs-circumference').model, { verified: true }); }, /didn’t follow Fynd’s rules, so Fynd ignored it/);
    parseChart.settings.modelTimeoutMs = 50;
    await tryWith(() => { gemini.mode = 'hang'; }, /took too long/);
    parseChart.settings.modelTimeoutMs = 12000;
    await context.clearCookies();
    await tryWith(() => { gemini.mode = 'answer'; gemini.model = aiCase('flat-vs-circumference').model; }, /Sign in to Fynd to use its AI chart reading/);
  });

  await test('REGRESSION merged heading in a real page: a colspan heading is lined up with its columns, so “Length” shows its own values — even with no AI', async () => {
    const key = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('ai/merged-header.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    process.env.GEMINI_API_KEY = key;
    const lengthCol = await panel.$$eval('select[data-role="dim"]', (ns) => ns.find((x) => x.value === 'bodyLength').dataset.col);
    assert.deepStrictEqual(await panel.$$eval(`input[data-role="value"][data-col="${lengthCol}"]`, (ns) => ns.map((x) => x.value)), ['68', '70', '72'], 'never the circumference column’s 100, 106, 112');
    await close();
  });

  await test('REGRESSION injected unit in a real page: text near the table addressed to an AI fills in no unit — and the shopper is told it was ignored', async () => {
    const key = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const { panel, close } = await open('ai/prompt-injection.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    process.env.GEMINI_API_KEY = key;
    assert.strictEqual(await panel.inputValue('#review-unit'), '');
    assert.match((await texts(panel, '#review-check-notes li')).join(' '), /addressed to software/);
    await close();
  });

  await test('a unit stated only near the table, in plain words: filled in for the shopper to check, never silently — the next step waits for the check', async () => {
    gemini.mode = 'answer';
    gemini.model = aiCase('nearby-text-only').model;
    const { panel, close } = await open('ai/nearby-text-only.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    assert.strictEqual(await panel.inputValue('#review-unit'), '', 'the AI reading doesn’t fill it from nearby text');
    assert.match((await texts(panel, '#review-check-notes li')).join(' '), /Text near the table says “All measurements in centimetres\.”/);
    assert.strictEqual(await panel.$eval('select[data-role="method"][data-col="1"]', (x) => x.value), '');
    await close();
  });

  await test('the AI calls a table the page doesn’t describe the garment’s, with nothing on the page to show it: no note inviting the shopper to confirm it, no box to confirm it with, and it stays not stated', async () => {
    await signIn({ hoodies: HOODIE });
    gemini.mode = 'answer';
    /* a model that says "garment" with no evidence — as one obeying text planted for it would */
    gemini.model = Object.assign(JSON.parse(JSON.stringify(aiCase('nearby-text-only').model)), { tableKind: 'finished-garment', tableKindEvidence: null });
    const { panel, close } = await open('ai/nearby-text-only.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'review');
    assert.ok(aiHits().length >= 1, 'the AI reading was asked');
    assert.strictEqual(await text(panel, '#review-check-title'), 'Fynd’s AI suggests:', 'the AI’s reading is the one shown');
    const notes = (await texts(panel, '#review-check-notes li')).join(' | ');
    assert.ok(!/These may be the garment’s own measurements/.test(notes), notes);
    assert.match(await text(panel, '#review-kind'), /does not specify whether these measurements describe the garment or the body/);
    assert.strictEqual(await panel.isHidden('#review-confirm-row'), true);
    assert.ok((await texts(panel, '#review-problems li')).some((t) => /Fynd will not guess/.test(t)));
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    await close();
  });

  await test('while the AI reads, the shopper can review it themselves instead', async () => {
    await signIn({ hoodies: HOODIE });
    gemini.mode = 'hang';
    parseChart.settings.modelTimeoutMs = 3000;
    const { panel, close } = await open('ai/fractions-ranges.html');
    await toMeasure(panel);
    await panel.click('#use-chart');
    await view(panel, 'interpreting');
    assert.match(await text(panel, '#interpreting-text'), /how some measurements are taken is written outside the headings/);
    await panel.click('#interpreting-skip');
    await view(panel, 'review');
    assert.strictEqual(await text(panel, '#review-path'), 'Fynd’s own reading, without the AI. Check and correct it.');
    parseChart.settings.modelTimeoutMs = 12000;
    gemini.mode = 'answer';
    await close();
  });

  await test('a body chart is never sent for an AI reading', async () => {
    const before = aiHits().length;
    const { panel, close } = await open('ai/body-chart.html');
    await toMeasure(panel);
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    assert.strictEqual(aiHits().length, before);
    await close();
  });

  section('Compare in Find Fit, from the panel (fixture pages, not real retailers)');

  const Payload = require('../assets/fynd-payload.js');
  await test('a garment chart with every method stated: Send to Find Fit, and with no Find Fit tab open one press opens Find Fit with the page’s own chart in #fynd-chart= — as read, never the panel’s corrections — and says it was a new tab', async () => {
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await showSettings(panel);
    assert.strictEqual(await panel.isVisible('#review-findfit'), true);
    assert.strictEqual((await text(panel, '#review-findfit')).trim(), 'Send to Find Fit');
    assert.match(await text(panel, '#review-findfit-note'), /^Sends this product and its chart, as read from the page, to Find Fit — into the Find Fit tab you have open, or a new one — for you to check against the product page there before anything is compared\. Corrections made here aren’t carried over\. Nothing is saved\./);
    /* a correction in the panel stays in the panel */
    await panel.evaluate(() => { document.getElementById('review-details').open = true; });
    await panel.fill('input[data-role="value"][data-row="0"][data-col="0"]', '99');
    await panel.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      window.handedOn = [];
      chrome.tabs.create = (o) => { window.handedOn.push(o.url); return create(o); };
    });
    const before = asked.length;
    await showSettings(panel);
    const [opened] = await Promise.all([panel.context().waitForEvent('page'), panel.click('#review-findfit')]);
    await opened.close();
    const handed = await panel.evaluate(() => window.handedOn);
    assert.strictEqual(handed.length, 1, 'one tab, on one press');
    const u = new URL(handed[0]);
    assert.strictEqual(`${u.origin}${u.pathname}`, `${API}/index.html`);
    const m = /^#fynd-chart=([A-Za-z0-9_-]+)$/.exec(u.hash);
    assert.ok(m, handed[0].slice(0, 100));
    const p = Payload.decode(m[1]).payload;
    assert.ok(p && Payload.readyForFindFit(p), 'a chart Find Fit can set out');
    assert.strictEqual(p.page.url, 'https://shop.example.test/products/heavyweight-hoodie', 'the canonical page, without tracking');
    assert.strictEqual(p.chart.measures, 'finished-garment');
    assert.notStrictEqual(p.chart.rows[0].values[0], '99', 'the page’s own value, not the panel’s correction');
    assert.match(p.id, /^[A-Za-z0-9_-]{22}$/, 'its own transfer id');
    assert.strictEqual(asked.length, before, 'the press itself asked nothing of any server');
    /* no Find Fit tab was open here: said so, never that the shopper's session was kept */
    await panel.waitForFunction(() => /^No Find Fit tab was open, so Find Fit opened in a new tab\./.test(document.getElementById('review-findfit-status').textContent));
    await close();
  });

  await test('Use in Find Fit: a garment saved in this browser with its chest and two more goes to Find Fit as #fynd-garment= on its press — its measurements as saved, nothing asked of any server — and one Find Fit couldn’t use is never offered', async () => {
    await context.clearCookies();
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    const full = { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'M', measurements: Object.assign({}, HOODIE) } };
    const thin = { anchor: { brand: 'Thin', size: 'S', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68 } } };
    await panel.evaluate((items) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items } }), [{ id: 'g-full', type: 'hoodies', garment: full }, { id: 'g-thin', type: 'hoodies', garment: thin }]);
    await panel.click('#reference-retry');
    await panel.waitForFunction(() => document.querySelectorAll('#references li[data-source="guest"]').length === 2);
    assert.deepStrictEqual(await panel.$$eval('#references button[data-findfit]', (bs) => bs.map((b) => [b.dataset.findfit, b.textContent])), [['g-full', 'Use in Find Fit']], 'only the garment Find Fit could compare with');
    await panel.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      window.handedOn = [];
      chrome.tabs.create = (o) => { window.handedOn.push(o.url); return create(o); };
    });
    const before = asked.length;
    const storedBefore = await panel.evaluate(() => chrome.storage.local.get(null));
    await showGarments(panel);
    const [opened] = await Promise.all([panel.context().waitForEvent('page'), panel.click('#references button[data-findfit="g-full"]')]);
    await opened.close();
    const handed = await panel.evaluate(() => window.handedOn);
    assert.strictEqual(handed.length, 1, 'one tab, on one press');
    const u = new URL(handed[0]);
    assert.strictEqual(`${u.origin}${u.pathname}`, `${API}/index.html`);
    const m = /^#fynd-garment=([A-Za-z0-9_-]+)$/.exec(u.hash);
    assert.ok(m, handed[0].slice(0, 100));
    const got = Payload.decodeGarment(m[1]);
    assert.strictEqual(got.type, 'hoodies');
    assert.match(got.id, /^[A-Za-z0-9_-]{22}$/, 'its own transfer id');
    assert.strictEqual(got.garment.favorite, undefined, 'no favourite answer goes with it');
    const sent = got.garment.anchor;
    assert.deepStrictEqual(['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength', 'unit'].map((k) => sent.measurements[k]), [58, 68, 50, 62, 'cm'], 'its measurements as saved');
    assert.deepStrictEqual([sent.brand, sent.size], ['Owned Brand', 'M']);
    assert.strictEqual(asked.length, before, 'the press itself asked nothing of any server');
    await panel.waitForFunction(() => /^Find Fit opened in a new tab with it\. Choose “Use this garment” there to compare with it\.$/.test(document.getElementById('reference-findfit-status').textContent));
    /* the garment in this browser is as it was: its favourite answer and every other field kept, nothing written */
    assert.deepStrictEqual(await panel.evaluate(() => chrome.storage.local.get(null)), storedBefore, 'nothing stored or changed by the press');
    assert.strictEqual(storedBefore.fyndGuestGarments.items.find((x) => x.id === 'g-full').garment.favorite, 'perfect', 'kept in the extension, only left out of what is sent');
    await panel.evaluate(() => chrome.storage.local.remove('fyndGuestGarments'));
    await close();
  });

  await test('nothing to send without an https product page: a chart that doesn’t say what it measures, one with a value or method to fix, no chart, or measurements typed by hand, on a page with no https address of its own', async () => {
    for (const file of ['unlabelled.html', 'html-only-tee.html']) {
      const { panel, close } = await open(file);
      await toReview(panel);
      assert.strictEqual(await shut(panel, '#review-findfit-row'), true, file);
      assert.strictEqual(await shut(panel, '#review-findfit-note'), true, file);
      await close();
    }
    /* no chart on the page: the measurements typed by hand are never handed on */
    const { panel, close } = await open('no-chart.html');
    await view(panel, 'product');
    await panel.selectOption('#p-type', 'tshirts');
    await view(panel, 'measure');
    await panel.click('#manual-entry');
    await view(panel, 'review');
    assert.strictEqual(await shut(panel, '#review-findfit-row'), true, 'typed by hand');
    await close();
  });

  section('what the panel asks of the network');

  section('sharing a chart with Fynd (pending review)');

  await test('Share this chart with Fynd: exactly what is sent is shown first — the page’s chart as read, the shopper’s corrections apart — and nothing is sent until the box is ticked and Share pressed', async () => {
    await signIn();
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    assert.strictEqual(await panel.isVisible('#review-share'), true);
    await panel.evaluate(() => { document.getElementById('review-details').open = true; });
    await panel.fill('input[data-role="value"][data-row="0"][data-col="0"]', '99');
    const before = hits.length;
    await panel.click('#review-share');
    await view(panel, 'share');
    await panel.waitForFunction(() => !document.getElementById('share-consent-row').hidden && document.getElementById('share-signin').hidden, null, { timeout: 8000 });
    assert.strictEqual(await panel.isChecked('#share-consent'), false, 'not ticked for the shopper');
    assert.strictEqual(await panel.isDisabled('#share-send'), true);
    assert.match((await texts(panel, '#share-summary li')).join('\n'), /Page: https:\/\/shop\.example\.test\/products\/heavyweight-hoodie/);
    assert.notStrictEqual((await texts(panel, '#share-table tr:nth-child(2) td'))[0], '99', 'the page’s own value in the chart shown');
    assert.ok((await texts(panel, '#share-yours li')).some((t) => /^Corrected .*→ 99$/.test(t)), 'the correction listed apart');
    assert.ok(!hits.slice(before).some((h) => h.search === '?submit=1'), 'nothing sent on opening');
    await panel.check('#share-consent');
    assert.strictEqual(await panel.isDisabled('#share-send'), false);
    faults.push({ path: '/api/size-recommendation', method: 'POST', status: 201, body: { ok: true, submissionId: 'sub_' + 'a'.repeat(26), status: 'pending_review' } });
    await panel.click('#share-send');
    await view(panel, 'shared');
    assert.match(await text(panel, '#shared-text'), /A person at Fynd will check it against the brand’s own page\. Until then it isn’t used for anyone’s size\./);
    assert.strictEqual((await text(panel, '#shared-id')).trim(), 'Reference: sub_' + 'a'.repeat(26));
    const sent = hits.slice(before).filter((h) => h.search === '?submit=1');
    assert.strictEqual(sent.length, 1, 'one request, on the press');
    assert.deepStrictEqual(Object.keys(sent[0].body).sort(), ['payload', 'review']);
    assert.strictEqual(sent[0].body.payload.chart.measures, 'finished-garment');
    assert.notStrictEqual(sent[0].body.payload.chart.rows[0].values[0], '99', 'the page’s chart as read');
    assert.deepStrictEqual(sent[0].body.review.corrections, [{ row: 0, col: 0, value: '99' }], 'the correction apart');
    assert.ok(!JSON.stringify(sent[0].body).match(/submitterHmac|"status"|verification|approv/), 'no field only Fynd sets');
    assert.strictEqual(await panel.evaluate(() => new Promise((r) => chrome.storage.local.get(null, (all) => r(Object.keys(all).filter((k) => /share/i.test(k)))))).then((x) => x.length), 0, 'nothing about it kept in the browser');
    await close();
  });

  await test('Share signed out: says to sign in, and sends nothing', async () => {
    await context.clearCookies();
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    const before = hits.length;
    await panel.click('#review-share');
    await view(panel, 'share');
    await panel.waitForFunction(() => !document.getElementById('share-signin').hidden, null, { timeout: 8000 });
    assert.strictEqual(await panel.isVisible('#share-consent-row'), false);
    assert.strictEqual(await panel.isDisabled('#share-send'), true);
    assert.ok(!hits.slice(before).some((h) => h.search === '?submit=1'));
    await panel.click('#share-cancel');
    await view(panel, 'review');
    await close();
  });

  section('one toolbar press, one automatic comparison');

  /* A toolbar press as background.js makes one: kept in session memory with its own random id, then said to the
     panel. Chrome lets only a real click make one (test-fit-panel-real-chrome.js), so the worker of this test copy
     writes it, exactly as its own onClicked does. Every request is counted where Fynd's API receives it. */
  const compares = () => hits.filter((h) => h.method === 'POST' && h.path === '/api/size-recommendation' && h.search === '?compare=1&candidate=1');
  const worker = async () => context.serviceWorkers()[0] || context.waitForEvent('serviceworker');
  async function forgetPresses() { await (await worker()).evaluate(() => chrome.storage.session.remove(['fyndPressed', 'fyndPressUsed'])); }
  /* the window a press is made in is the pressed tab's, as Chrome gives it to onClicked (a tab that doesn't exist:
     the browser's first window); opts.windowId: a press made in another window */
  /* page: the key of the page a press on Fynd's on-page button was made on (background.js, as clothing-page.js keys it) */
  async function keepPress(tabId, at, windowId, page) {
    return (await worker()).evaluate(async ({ tabId, at, windowId, page }) => {
      const id = crypto.randomUUID();
      const w = windowId || (await chrome.tabs.get(tabId).then((t) => t.windowId, () => null)) || (await chrome.windows.getAll())[0].id;
      await chrome.storage.session.set({ fyndPressed: Object.assign({ tabId, windowId: w, at: at || Date.now(), id }, page ? { code: null, page } : {}) });
      return id;
    }, { tabId, at: at || null, windowId: windowId || null, page: page || null });
  }
  /* the message background.js sends every open panel for a press: its tab, its window and its id, as kept */
  async function say(tabId, pressId) {
    await (await worker()).evaluate(async ({ tabId, pressId }) => {
      const kept = (await chrome.storage.session.get('fyndPressed')).fyndPressed;
      const windowId = kept && kept.id === pressId ? kept.windowId : await chrome.tabs.get(tabId).then((t) => t.windowId, () => null);
      return chrome.runtime.sendMessage({ type: 'fynd:read', tabId, windowId, pressId }).catch(() => null);
    }, { tabId, pressId });
  }
  async function press(tabId, windowId) { const id = await keepPress(tabId, null, windowId); await say(tabId, id); return id; }
  /* a garment kept in this browser that this chart can compare: chest flat, length from the shoulder, sleeve from the centre back */
  const KEPT = { favorite: 'perfect', anchor: { brand: 'Kept Brand', size: 'M', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50 }, alternates: [{ dimension: 'sleeveLength', value: 84 }] } };
  const keepGuest = (panel, garment) => panel.evaluate((g) => (g ? window.FyndReferences.save(chrome.storage.local, 'hoodies', g) : chrome.storage.local.remove('fyndGuestGarments')), garment || null);
  /* the shop page, then the panel opened by a press on it (opts.noPress: opened on its own; opts.at: when the press was
     made; opts.pressTab: a press on another tab; opts.guest: a garment kept in this browser first; opts.page: a press
     made on Fynd's on-page button, on the page with this key) */
  async function openPressed(file, opts) {
    const o = opts || {};
    await forgetPresses();
    const shop = await context.newPage();
    /* opts.host: the page served under another host (API: taken for UNIQLO's in the test copy) */
    await shop.goto(`${o.host || SHOP}/shop/${file}`);
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 420, height: 900 });
    panel.on('request', record);
    await panel.goto(`${EXT_ORIGIN}/sidepanel.html`);
    await keepGuest(panel, o.guest);
    const tabId = await panel.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), shop.url());
    const pressId = o.noPress ? null : await keepPress(o.pressTab || tabId, o.at, null, o.page);
    /* opts.init: a script run in the panel before its own (to watch what it says as it reads) */
    if (o.init) await panel.addInitScript(o.init);
    await panel.goto(`${EXT_ORIGIN}/sidepanel.html?tab=${tabId}`);
    return { shop, panel, tabId, pressId, close: async () => { await keepGuest(panel, null).catch(() => {}); await shop.close(); await panel.close(); } };
  }
  /* settled where the shopper is needed, with the garments loaded, and a moment more for anything that would follow */
  async function quiet(panel) {
    await settle(panel);
    await panel.waitForFunction(() => document.body.dataset.view !== 'review' || document.getElementById('reference-links').childElementCount > 0 || !document.getElementById('ref-editor').hidden, null, { timeout: 8000 });
    await panel.waitForTimeout(900);
  }
  /* a new read of the page: the product's name is drawn again from it */
  async function readAgainBy(panel, fn) {
    await panel.evaluate(() => { document.getElementById('p-name').value = '(before this read)'; });
    await fn();
    await panel.waitForFunction(() => document.getElementById('p-name').value !== '(before this read)', null, { timeout: 8000 });
  }

  await test('one fresh press: the product read, its chart chosen and read on its own, the saved garment known — compared with no second press, one request, the size shown in the panel with the garment it was set beside', async () => {
    await signIn({ hoodies: HOODIE });
    const before = hits.length;
    const { panel, close } = await openPressed('variants-hoodie.html');
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    const mine = hits.slice(before).filter((h) => h.method !== 'OPTIONS');
    assert.deepStrictEqual(mine.map((h) => [h.method, h.path + h.search, h.status]), [['GET', '/api/fit-profile', 200], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    assert.deepStrictEqual(Object.keys(mine[1].body).sort(), ['chart', 'referenceType']);
    assert.deepStrictEqual([mine[1].body.referenceType, mine[1].body.chart.measures, mine[1].body.chart.sizes.length], ['hoodies', 'finished-garment', 4]);
    assert.ok(mine.every((h) => h.cookie), 'the browser’s own Fynd session, as for a press of Compare');
    assert.match(await text(panel, '#result-with'), /^Compared with your Owned Brand hoodie, size L, on your Fynd fit profile\. Fynd compared it automatically when you clicked Fynd, as nothing on this page’s chart needed your check\./);
    assert.strictEqual(await panel.getAttribute('#result-with', 'data-auto'), 'true');
    assert.match(await text(panel, '#result-source'), /Not verified by Fynd\./);
    await close();
  });

  await test('exactly once per press: a redraw, the same press said again, and the panel closed and opened again within the minute compare nothing more — a new press compares once more', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, tabId, pressId } = await openPressed('variants-hoodie.html');
    await view(panel, 'results');
    assert.strictEqual(compares().length - start, 1);
    /* redraws: the measurements and garment shown again */
    await panel.click('#result-measurements');
    await quiet(panel);
    assert.strictEqual(compares().length - start, 1, 'a redraw compares nothing');
    /* the same press, said a second time: the page read again, nothing compared */
    await readAgainBy(panel, () => say(tabId, pressId));
    await quiet(panel);
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'review');
    assert.strictEqual(compares().length - start, 1, 'the same press said again compares nothing');
    /* the panel closed and opened again on its own, the press still fresh: it reads the page, and compares nothing */
    await panel.close();
    const again = await context.newPage();
    await again.goto(`${EXT_ORIGIN}/sidepanel.html?tab=${tabId}`);
    await view(again, 'review');
    await quiet(again);
    assert.strictEqual(compares().length - start, 1, 'a panel reopened compares nothing for a press already used');
    /* a new press: one comparison more */
    await press(tabId);
    await view(again, 'results');
    await again.waitForTimeout(600);
    assert.strictEqual(compares().length - start, 2);
    assert.strictEqual(await text(again, '#result-size'), 'L');
    await again.close();
    await shop.close();
  });

  await test('a garment kept in this browser, signed out: compared on the press alone, its measurements sent once, inside that one request, and said so', async () => {
    await context.clearCookies();
    const before = hits.length;
    const { panel, close } = await openPressed('variants-hoodie.html', { guest: KEPT });
    await view(panel, 'results');
    const mine = hits.slice(before).filter((h) => h.method !== 'OPTIONS');
    assert.deepStrictEqual(mine.map((h) => [h.method, h.path + h.search, h.status]), [['GET', '/api/fit-profile', 401], ['POST', '/api/size-recommendation?compare=1&candidate=1', 200]]);
    assert.deepStrictEqual(Object.keys(mine[1].body).sort(), ['chart', 'reference']);
    assert.deepStrictEqual([mine[1].body.reference.type, mine[1].body.reference.garment.anchor.brand, mine[1].body.reference.garment.anchor.measurements.chestWidth], ['hoodies', 'Kept Brand', 58]);
    assert.match(await text(panel, '#result-with'), /^Compared with your Kept Brand hoodie, size M, saved in this browser: its measurements went to Fynd for this comparison only, and aren’t kept there\. Fynd compared it automatically/);
    await close();
  });

  await test('never without a fresh press for the tab read: the panel opened on its own, a press over a minute old, a press on another tab, and a read the shopper asks for in the panel each wait for Compare', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    for (const opts of [{ noPress: true }, { at: Date.now() - 61000 }, { pressTab: 987654 }]) {
      const { panel, close } = await openPressed('variants-hoodie.html', opts);
      await quiet(panel);
      assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'review', JSON.stringify(opts));
      assert.strictEqual(await panel.isDisabled('#compare'), false, 'Compare is the shopper’s to press');
      assert.strictEqual(compares().length - start, 0, JSON.stringify(opts));
      await close();
    }
    /* a press already used, then "Read the page again" in the panel: read, not compared */
    const { panel, close } = await openPressed('variants-hoodie.html');
    await view(panel, 'results');
    await panel.click('#result-measurements');
    await view(panel, 'review');
    await readAgainBy(panel, () => panel.click('#review-reread'));
    await quiet(panel);
    assert.strictEqual(compares().length - start, 1);
    /* and Compare, pressed, still compares: the manual way is unchanged */
    await panel.click('#compare');
    await view(panel, 'results');
    assert.strictEqual(compares().length - start, 2);
    assert.strictEqual(await panel.getAttribute('#result-with', 'data-auto'), 'false');
    assert.doesNotMatch(await text(panel, '#result-with'), /automatically/);
    await close();
  });

  await test('anything left to the shopper keeps Compare theirs: no garment, a garment too few measurements match, a body chart, no chart, two charts, a chart that doesn’t say what it measures, a method left unsaid or said only near the table, a value to fix, a table only the AI could read, a page that is no product or may not be one — pressed fresh, none sends a comparison', async () => {
    const start = compares().length;
    const cases = [
      ['variants-hoodie.html', 'no garment saved anywhere', null],
      ['variants-hoodie.html', 'a garment with too few measurements taken the chart’s way', { hoodies: HOODIE }, { noAlternates: true }],
      ['body-chart.html', 'a body chart', { hoodies: HOODIE, tshirts: TEE }],
      ['no-chart.html', 'no chart, and a kind Fynd can’t tell: the shopper chooses it, then enters measurements by hand', { hoodies: HOODIE, tshirts: TEE }],
      ['heading-blocks.html', 'two tables', { hoodies: HOODIE, tshirts: TEE }],
      ['software-claim.html', 'what it measures not stated', { hoodies: HOODIE, tshirts: TEE }],
      ['item-size-chart.html', 'a garment claim only in text near the table, and no method stated', { hoodies: HOODIE, tshirts: TEE }],
      ['garment-tee.html', 'a method read from text near the table, for the shopper to check', { hoodies: HOODIE, tshirts: TEE }],
      ['ai/multi-row-header.html', 'headings over two rows: only the AI-assisted reading, on the shopper’s choice', { hoodies: HOODIE, tshirts: TEE }],
      ['html-only-tee.html', 'a range to correct', { hoodies: HOODIE, tshirts: TEE }],
      ['unlabelled.html', 'a table only the AI-assisted reading could try', { hoodies: HOODIE, tshirts: TEE }],
      ['not-a-product.html', 'not a product', { hoodies: HOODIE, tshirts: TEE }],
      ['title-only-product.html', 'a page that may not be one product', { hoodies: HOODIE, tshirts: TEE }]
    ];
    const seen = [];
    for (const [file, why, garments, opts] of cases) {
      if (garments) await signIn(garments, opts); else await context.clearCookies();
      const calls = gemini.calls;
      const { panel, close } = await openPressed(file);
      await quiet(panel);
      const v = await panel.evaluate(() => document.body.dataset.view);
      seen.push([why, v]);
      assert.ok(!['results', 'comparing', 'error'].includes(v), `${why}: ${v}`);
      assert.strictEqual(compares().length - start, 0, `${why}: compared`);
      assert.strictEqual(gemini.calls, calls, `${why}: no AI asked`);
      /* on the one page, Compare stays, held by the review's own rules until the shopper has done what they say */
      if (v === 'review') assert.deepStrictEqual([await panel.isVisible('#compare'), await panel.isDisabled('#compare')], [true, true], `${why}: Compare stays, until the shopper acts`);
      if (file === 'garment-tee.html') assert.deepStrictEqual([v, await texts(panel, '#review-problems li')], ['review', ['Check what Fynd marked as uncertain against the chart, then confirm it.']]);
      await close();
    }
    assert.strictEqual(seen.length, cases.length);
  });

  await test('the garments still loading: nothing compared until Fynd has answered which are saved — and none when it couldn’t say', async () => {
    await context.clearCookies();
    const start = compares().length;
    /* signed out, answered late: the browser's own garment is compared, only after that answer */
    faults.push({ path: '/api/fit-profile', method: 'GET', status: 401, delayMs: 1200, body: { error: 'Sign in', reason: 'sign-in-required' } });
    let { panel, close } = await openPressed('variants-hoodie.html', { guest: KEPT });
    await view(panel, 'review');
    await panel.waitForTimeout(500);
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'review');
    assert.strictEqual(compares().length - start, 0, 'nothing while the profile is loading');
    await view(panel, 'results');
    assert.strictEqual(compares().length - start, 1);
    await close();
    /* the profile couldn't be read (5xx): which garment the shopper would choose isn't known, so Compare is theirs */
    faults.push({ path: '/api/fit-profile', method: 'GET', status: 503, body: {} });
    ({ panel, close } = await openPressed('variants-hoodie.html', { guest: KEPT }));
    await panel.waitForFunction(() => /profile’s garments couldn’t be loaded/.test(document.getElementById('reference-links').textContent), null, { timeout: 8000 });
    await quiet(panel);
    assert.strictEqual(compares().length - start, 1, 'no comparison when the profile couldn’t be read');
    assert.strictEqual(await panel.isDisabled('#compare'), false);
    await close();
  });

  await test('two presses in quick succession: only the newer read compares — one request', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    /* the first read's garments answered late, so the second press lands while it is still waiting */
    faults.push({ path: '/api/fit-profile', method: 'GET', status: 200, delayMs: 900, body: { profile: profileWith({ hoodies: HOODIE }) } });
    const { panel, tabId, close } = await openPressed('variants-hoodie.html');
    await view(panel, 'review');
    await press(tabId);
    await view(panel, 'results');
    await panel.waitForTimeout(1500);
    assert.strictEqual(compares().length - start, 1);
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'results');
    await close();
  });

  await test('the tab goes to another product while the first is still being read, and Fynd is pressed again: the first product is never compared, and the second (a body chart) isn’t either', async () => {
    await signIn({ hoodies: HOODIE, tshirts: TEE });
    const start = compares().length;
    faults.push({ path: '/api/fit-profile', method: 'GET', status: 200, delayMs: 1500, body: { profile: profileWith({ hoodies: HOODIE }) } });
    const { shop, panel, tabId, close } = await openPressed('variants-hoodie.html');
    await view(panel, 'review');
    await shop.goto(`${SHOP}/shop/body-chart.html`);
    await press(tabId);
    await view(panel, 'measure');
    /* past the first read's late answer: still the body chart, nothing compared */
    await panel.waitForTimeout(1800);
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'measure');
    assert.strictEqual(compares().length - start, 0);
    await close();
  });

  await test('an older comparison’s answer arriving after a newer press: dropped — the newer press’s result stays', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    /* the first comparison fails, late; the second, for a newer press, answers first */
    faults.push({ path: '/api/size-recommendation', method: 'POST', status: 500, delayMs: 1200, body: { error: 'late' } });
    const { panel, tabId, close } = await openPressed('variants-hoodie.html');
    await view(panel, 'comparing');
    await press(tabId);
    await view(panel, 'results');
    await panel.waitForTimeout(1600);
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'results', 'the late failure never replaces the newer result');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.strictEqual(compares().length - start, 2, 'one comparison per press');
    await close();
  });

  await test('no answer in time on the automatic comparison: the error, nothing compared; Try again sends one request, however often it is pressed', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    faults.push({ path: '/api/size-recommendation', method: 'POST', status: 200, delayMs: 2500, body: {} });
    const { panel, close } = await openPressed('variants-hoodie.html');
    await view(panel, 'error');
    assert.strictEqual(await text(panel, '#error-title'), 'Fynd didn’t answer in time');
    assert.match(await text(panel, '#error-text'), /Nothing was compared/);
    assert.strictEqual(compares().length - start, 1);
    await panel.evaluate(() => { const b = document.getElementById('error-retry'); b.click(); b.click(); b.click(); });
    await view(panel, 'results');
    await panel.waitForTimeout(800);
    assert.strictEqual(compares().length - start, 2, 'one retry, one request');
    assert.strictEqual(await panel.getAttribute('#result-with', 'data-auto'), 'false', 'the retry was the shopper’s');
    await close();
    await forgetPresses();
  });

  await test('two panels in two windows hear every press: only the panel of the window the press was made in reads it and compares — one request per press, none from the other window’s panel, and a press said again compares nothing more', async () => {
    await context.clearCookies();
    await forgetPresses();
    const start = compares().length;
    /* window 1: the shop's page and a panel */
    const shop = await context.newPage();
    await shop.goto(`${SHOP}/shop/variants-hoodie.html`);
    const one = await context.newPage();
    await one.goto(`${EXT_ORIGIN}/sidepanel.html`);
    await keepGuest(one, KEPT);
    const tabOf = (u) => one.evaluate((url) => chrome.tabs.query({}).then((ts) => { const t = ts.find((x) => x.url === url); return t ? [t.id, t.windowId] : null; }), u);
    const [tab1, w1] = await tabOf(shop.url());
    /* window 2: its own shop page and its own panel */
    const opened = context.waitForEvent('page');
    const w2 = await one.evaluate((url) => chrome.windows.create({ url, focused: false }).then((w) => w.id), `${SHOP}/shop/variants-hoodie.html?window=2`);
    const shop2 = await opened;
    await shop2.waitForLoadState('load');
    const openedPanel = context.waitForEvent('page');
    await one.evaluate(({ windowId, url }) => chrome.tabs.create({ windowId, url, active: false }), { windowId: w2, url: `${EXT_ORIGIN}/sidepanel.html` });
    const two = await openedPanel;
    await two.waitForLoadState('load');
    const [tab2] = await tabOf(shop2.url());
    assert.notStrictEqual(w1, w2);
    assert.deepStrictEqual(await Promise.all([one, two].map((p) => p.evaluate(() => chrome.windows.getCurrent().then((w) => w.id)))), [w1, w2], 'each panel names its own window');
    await Promise.all([one, two].map((p) => p.evaluate(() => { document.getElementById('p-name').value = '(not read)'; })));
    /* a press in window 1: window 1's panel compares; window 2's reads nothing */
    await press(tab1);
    await view(one, 'results');
    await one.waitForTimeout(1200);
    assert.strictEqual(compares().length - start, 1, 'one press, one request');
    assert.deepStrictEqual([await two.inputValue('#p-name'), await two.evaluate(() => document.body.dataset.view)], ['(not read)', 'start'], 'window 2’s panel never read the page');
    /* a press in window 2: window 2's panel compares; window 1's result stands untouched */
    await one.evaluate(() => { document.getElementById('result-size').textContent = '(window 1’s result)'; });
    const second = await press(tab2);
    await view(two, 'results');
    await two.waitForTimeout(1200);
    assert.strictEqual(compares().length - start, 2, 'one more press, one more request');
    assert.deepStrictEqual([await one.textContent('#result-size'), await one.evaluate(() => document.body.dataset.view)], ['(window 1’s result)', 'results'], 'window 1’s panel untouched');
    assert.strictEqual(await text(two, '#result-size'), 'L');
    /* window 2's press said again (both panels hear it): window 2's panel reads its page again and compares nothing; window 1's ignores it */
    await readAgainBy(two, () => say(tab2, second));
    await quiet(two);
    assert.strictEqual(compares().length - start, 2, 'the same press said again compares nothing');
    assert.strictEqual(await one.textContent('#result-size'), '(window 1’s result)');
    await keepGuest(one, null);
    await one.evaluate((windowId) => chrome.windows.remove(windowId), w2).catch(() => {});
    await one.close();
    await shop.close();
    await forgetPresses();
  });

  section('a product Fynd identifies but can’t compare yet: one clear next step, never a dead end');

  /* the panel's own words beside the chart list: whether a garment is there to compare with (drawGarmentStatus) */
  const garmentLine = async (panel, re) => {
    await panel.waitForFunction((src) => new RegExp(src).test(document.getElementById('measure-garment').textContent), re.source, { timeout: 8000 })
      .catch(async () => { throw new Error(`#measure-garment says “${await text(panel, '#measure-garment')}”, not ${re}`); });
  };

  await test('its chart behind a “Size guide” button with no size selector to tie it to the product: the panel names no control — the neutral instruction, to open the guide and Read again (a fresh click of Fynd compares by itself, too), with the saved garment shown ready — then, the guide opened on the page and Fynd clicked again, one comparison, size L, in the panel, no other tab', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const tabsBefore = context.pages().length;
    const { shop, panel, tabId, close } = await openPressed('guide-hoodie.html');
    await view(panel, 'measure');
    assert.strictEqual(await panel.inputValue('#p-name'), 'Illustrative Guide Hoodie');
    /* no size selector on this page: no control Fynd is sure is the product's (open-chart.js), so none is named */
    assert.match(await text(panel, '#measure-text'), /^Fynd couldn’t identify an accessible size chart on this product page\. If the page has one for this product, open it and show the garment’s own measurements \(not body sizes\), then click Read again\. Or enter the garment’s measurements by hand from its chart\.$/);
    await garmentLine(panel, /^Your garment: Owned Brand hoodie, size L, on your Fynd fit profile\. Once Fynd reads this product’s garment measurements, it compares them with this garment if at least three are taken the same way, chest included\.$/);
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    await panel.waitForTimeout(600);
    assert.strictEqual(compares().length - start, 0, 'no chart: nothing compared');
    /* the shopper does what it says: opens the guide on the page (Fynd opened nothing), then clicks Fynd */
    await shop.click('#open-guide');
    await press(tabId);
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.strictEqual(await panel.getAttribute('#result-with', 'data-auto'), 'true');
    await panel.waitForTimeout(800);
    assert.strictEqual(compares().length - start, 1, 'one click, one comparison');
    assert.strictEqual(compares().slice(-1)[0].body.chart.url, 'https://shop.example.test/products/guide-hoodie');
    assert.strictEqual(context.pages().length, tabsBefore + 2, 'only the shop’s page and the panel: no Fynd tab');
    await close();
  });

  await test('a shop Fynd knows (UNIQLO’s, mapped to this machine for the test) with only its body chart on the page: said for what it is, with that shop’s own instruction for its garment chart — and no comparison', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { panel, close } = await openPressed('body-chart.html', { host: API });
    await view(panel, 'measure');
    assert.match(await text(panel, '#measure-text'), /^This page’s chart measures the body each size is for, not the garment, so Fynd can’t compare it with your garment\. Open “Size guide” on the page and choose its Product Size tab, then click Read again\. Or enter the garment’s measurements by hand\.$/);
    assert.strictEqual(await panel.isDisabled('input[name="chart"]'), true, 'a body chart can’t be chosen');
    await garmentLine(panel, /^Your garment: Owned Brand hoodie, size L/);
    await panel.waitForTimeout(800);
    assert.strictEqual(compares().length - start, 0, 'a body chart is never compared');
    await close();
  });

  await test('no measured garment yet: a garment on the profile with too few measurements is named, with where to add them; none at all says what Fynd will ask for — and that one picked on Fynd’s website by name and size isn’t measured — beside the chart list and on the one page', async () => {
    /* signed in, the profile's hoodie with two measurements only */
    await signIn({ hoodies: { unit: 'cm', chestWidth: 58, bodyLength: 68 } });
    let { panel, close } = await openPressed('body-chart.html');
    await view(panel, 'measure');
    await garmentLine(panel, /^Your Owned Brand hoodie, size L doesn’t have enough measurements of its own yet — Fynd needs at least three, chest included\. Add them on your Fynd fit profile, or here once this product’s measurements are read\.$/);
    await close();
    /* signed out, nothing kept in this browser */
    await context.clearCookies();
    ({ panel, close } = await openPressed('body-chart.html'));
    await view(panel, 'measure');
    await garmentLine(panel, /^No hoodie of yours is saved with its measurements yet\. Once this product’s measurements are read, Fynd asks for one you own, measured laid flat — or sign in to Fynd to use your fit profile’s\. A garment chosen on Fynd’s website by its name and size alone isn’t measured, so it can’t be compared here\.$/);
    await close();
    /* and on the one page, where the garment is asked for */
    ({ panel, close } = await openPressed('variants-hoodie.html'));
    await view(panel, 'review');
    await panel.waitForSelector('#ref-editor:not([hidden])');
    assert.match(await text(panel, '#reference-text'), /kept in this browser — no Fynd account needed\. A garment chosen on Fynd’s website by its name and size alone isn’t measured, so it can’t be compared here\.$/);
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'no garment, no comparison');
    await close();
    await forgetPresses();
  });

  await test('every request the panel made went to Fynd’s API, and only to its endpoints — the anonymous counters carrying nothing but event names and two numbers', async () => {
    assert.ok(counted.length > 0, 'the panel counts its work');
    counted.forEach((h) => (h.body.events || []).forEach((e) => assert.deepStrictEqual(Object.keys(e).filter((k) => !['name', 'surface', 'value'].includes(k)), [])));
    assert.ok(counted.some((h) => h.body.events.some((e) => e.name === 'manual_inputs' && e.surface === 'extension')));
    assert.ok(asked.length > 0);
    const off = asked.filter((u) => !u.startsWith(`${API}/api/fit-profile`) && u !== `${API}/api/account` && !u.startsWith(`${API}/api/size-recommendation?compare=1&candidate=1`) && u !== `${API}/api/size-recommendation?parse=1` && u !== `${API}/api/size-recommendation?metrics=1` && u !== `${API}/api/size-recommendation?submit=1`);
    assert.deepStrictEqual(off, []);
    /* the one request that isn't Fynd's: the product's photo, exactly as its page named it, with no referrer */
    photosAsNamed();
    assert.ok(!hits.some((h) => h.path === '/api/size-recommendation' && h.method === 'GET'), 'never the catalogue lookup');
  });

  section('the default screen: four sections, everything else one click away (progressive disclosure)');

  /* what the shopper sees without opening anything: the visible direct children of the panel's main, by id */
  const shownSections = (panel) => panel.evaluate(() => [...document.querySelector('main').children].filter((n) => n.getClientRects().length && !n.hidden).map((n) => n.id));
  const noSideways = (panel) => panel.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const visibleWords = (panel) => panel.evaluate(() => document.querySelector('main').innerText);

  await test('the product in one compact summary: its name, its brand as a badge, its kind as an editable pill and the sizes its page gives — the name and brand fields, its code and page, and where each came from, folded in Product details', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    assert.strictEqual(await text(panel, '#p-title'), 'Illustrative Heavyweight Hoodie');
    assert.deepStrictEqual([await panel.isVisible('#p-brand-badge'), await text(panel, '#p-brand-badge')], [true, 'Illustrative Outfitters']);
    /* its kind known from its name: a static badge, the menu only behind Edit */
    assert.deepStrictEqual([await panel.isVisible('#p-type-badge'), await text(panel, '#p-type-badge-text'), await panel.isVisible('#p-type'), await panel.inputValue('#p-type')], [true, 'Hoodie', false, 'hoodies']);
    /* the sizes the page gives, and only those */
    assert.deepStrictEqual(await texts(panel, '#p-sizes li'), ['S', 'M', 'L', 'XL']);
    assert.strictEqual(await panel.isVisible('#p-sizes'), true);
    /* provenance and technical fields folded away: never on the default screen */
    assert.strictEqual(await panel.evaluate(() => document.getElementById('product-details').open), false);
    assert.deepStrictEqual([await panel.isVisible('#p-name'), await panel.isVisible('#p-meta'), await panel.isVisible('#product-found')], [false, false, false]);
    assert.match(await text(panel, '#product-found'), /name from the page’s product data/, 'still there, one click away');
    assert.ok(!/Read name from|product data|Code:|Page: shop/.test(await visibleWords(panel)), 'no developer wording on the default screen');
    /* the kind is still the shopper's to change, behind Edit */
    await editKind(panel);
    await panel.selectOption('#p-type', 'sweatshirts');
    assert.strictEqual(await panel.inputValue('#p-type'), 'sweatshirts');
    await editKind(panel);
    await panel.selectOption('#p-type', 'hoodies');
    /* the name corrected in Product details: the summary follows */
    await panel.click('#product-details > summary');
    await panel.fill('#p-name', 'Illustrative Heavyweight Hoodie (corrected)');
    assert.strictEqual(await text(panel, '#p-title'), 'Illustrative Heavyweight Hoodie (corrected)');
    await panel.fill('#p-name', 'Illustrative Heavyweight Hoodie');
    await panel.click('#product-details > summary');
    await close();
  });

  await test('a successful comparison: the recommended size right under the product, one line under it, the garment compared with in one row with Change, and the measurement breakdown folded until opened', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await toResults(panel);
    await view(panel, 'results');
    assert.deepStrictEqual(await shownSections(panel), ['v-product', 'v-baseline', 'v-results', 'settings']);
    if (process.env.FYND_SHOTS) await panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'panel-results.png'), fullPage: true });
    assert.deepStrictEqual([await text(panel, '#result-size-label'), await text(panel, '#result-size'), await panel.isVisible('#result-size')], ['Recommended size', 'L', true]);
    const [product, size] = await panel.evaluate(() => ['v-product', 'result-size'].map((id) => document.getElementById(id).getBoundingClientRect().top));
    assert.ok(product < size, 'the size under the product summary');
    /* the engine's own words, unchanged: one line of explanation */
    assert.strictEqual(await text(panel, '#result-title'), 'The size that meets Fynd’s comparison criteria');
    assert.ok((await texts(panel, '#result-messages p')).length >= 1);
    /* the garment: one row, in the baseline card under the product — the one it was compared with */
    /* the profile's garment as profileWith saves it: Owned Brand, size L */
    assert.deepStrictEqual([await text(panel, '#baseline-title'), await text(panel, '#ref-summary-text'), await text(panel, '#ref-change')], ['Comparing to', 'Owned Brand hoodie · Size L', 'Change']);
    assert.strictEqual(await panel.isVisible('#ref-choose'), false, 'no garment list beside a result: Change goes back to it');
    assert.deepStrictEqual([await panel.isVisible('#result-measurements'), await text(panel, '#result-measurements')], [true, 'Change the measurements or garment']);
    /* the breakdown: folded, then opened and closed again */
    assert.deepStrictEqual([await panel.evaluate(() => document.getElementById('result-details').open), await panel.isVisible('#result-table')], [false, false]);
    assert.strictEqual(await text(panel, '#result-details > summary'), 'Measurement breakdown');
    await panel.click('#result-details > summary');
    assert.deepStrictEqual([await panel.isVisible('#result-table'), await panel.isVisible('#result-with')], [true, true]);
    assert.deepStrictEqual(await panel.$$eval('#result-table tr[data-size]', (ns) => ns.map((r) => [r.dataset.size, r.dataset.pick || ''])), [['S', ''], ['M', ''], ['L', 'recommended'], ['XL', '']], 'the engine’s own ranking, unchanged');
    await panel.click('#result-details > summary');
    assert.strictEqual(await panel.isVisible('#result-table'), false);
    /* narrow: nothing wider than the panel */
    await panel.setViewportSize({ width: 320, height: 800 });
    assert.ok(await noSideways(panel), 'no sideways scroll at 320px');
    await panel.setViewportSize({ width: 420, height: 900 });
    /* Change the measurements or garment: the existing way back to them */
    await panel.click('#result-measurements');
    await view(panel, 'review');
    await close();
  });

  await test('the baseline card on the result: Change goes back to the measurements with the saved garments open, aria-expanded saying so — the same garment list, never a second one', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await toResults(panel);
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#ref-summary-text'), 'Owned Brand hoodie · Size L');
    await panel.click('#ref-change');
    await view(panel, 'review');
    assert.deepStrictEqual(await shownSections(panel), ['v-product', 'v-baseline', 'v-review', 'v-reference', 'settings']);
    assert.deepStrictEqual([await panel.isVisible('#references'), await panel.evaluate(() => document.getElementById('ref-choose').open), await panel.getAttribute('#ref-change', 'aria-expanded')], [true, true, 'true']);
    assert.strictEqual(await panel.evaluate(() => document.querySelectorAll('#references, #ref-choose, #ref-change').length), 3, 'one list, one fold, one Change');
    assert.match(await panel.$eval('#references', (n) => n.textContent), /Owned Brand hoodie, size L/);
    await close();
  });

  await test('the garment in one row: the one chosen, with Change opening the saved garments and closing them again; none chosen yet, “Choose reference garment” with the list and the editor open', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    await panel.waitForFunction(() => document.getElementById('ref-summary-text').textContent !== 'No garment chosen yet', null, { timeout: 8000 });
    assert.strictEqual(await text(panel, '#ref-summary-text'), 'Owned Brand hoodie · Size L');
    assert.deepStrictEqual([await text(panel, '#ref-change'), await panel.getAttribute('#ref-change', 'aria-expanded'), await panel.isVisible('#references')], ['Change', 'false', false]);
    /* the default screen in this state: the product, the garment it is compared with straight under it, its
       measurements, Compare, and Settings */
    assert.deepStrictEqual(await shownSections(panel), ['v-product', 'v-baseline', 'v-review', 'v-reference', 'settings']);
    assert.deepStrictEqual([await text(panel, '#baseline-title'), await panel.isVisible('#v-baseline')], ['Comparing to', true]);
    if (process.env.FYND_SHOTS) await panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'panel-review.png'), fullPage: true });
    assert.strictEqual(await panel.isVisible('#compare'), true, 'Compare in reach without opening anything');
    /* Change: the list, the fold and the button's aria-expanded say the same thing at once, opening and closing */
    const refState = () => panel.evaluate(() => [document.getElementById('ref-choose').open, document.getElementById('ref-change').getAttribute('aria-expanded')]);
    await panel.click('#ref-change');
    assert.deepStrictEqual([await panel.isVisible('#references'), ...(await refState())], [true, true, 'true']);
    await panel.click('#ref-change');
    assert.deepStrictEqual([await panel.isVisible('#references'), ...(await refState())], [false, false, 'false']);
    /* the fold's own summary, pressed or from the keyboard, keeps Change's aria-expanded in step too */
    await panel.click('#ref-choose-summary');
    await panel.waitForFunction(() => document.getElementById('ref-change').getAttribute('aria-expanded') === 'true', null, { timeout: 3000 });
    assert.deepStrictEqual([await panel.isVisible('#references'), ...(await refState())], [true, true, 'true']);
    await panel.focus('#ref-choose-summary');
    await panel.keyboard.press('Enter');
    await panel.waitForFunction(() => document.getElementById('ref-change').getAttribute('aria-expanded') === 'false', null, { timeout: 3000 });
    assert.deepStrictEqual([await panel.isVisible('#references'), ...(await refState())], [false, false, 'false']);
    await close();
    /* signed out, nothing saved: nothing to pretend — the list and the editor open */
    await context.clearCookies();
    await panel.evaluate(() => 0).catch(() => {});
    const blank = await open('variants-hoodie.html');
    await blank.panel.evaluate(() => chrome.storage.local.remove('fyndGuestGarments'));
    await blank.panel.reload();
    await toReview(blank.panel);
    await blank.panel.waitForSelector('#ref-editor:not([hidden])');
    assert.deepStrictEqual([await text(blank.panel, '#ref-summary-text'), await text(blank.panel, '#ref-change'), await blank.panel.evaluate(() => document.getElementById('ref-choose').open)], ['No garment chosen yet', 'Choose reference garment', true]);
    await blank.close();
  });

  await test('no chart Fynd can use yet: one next-step card under the product — the product’s size chart to open (no control named without a size selector to tie it to), Read again the one primary action, manual entry beside it; Read again reads the page again, and the chart then shows', async () => {
    await signIn({ hoodies: HOODIE });
    const { shop, panel, close } = await open('guide-hoodie.html');
    await view(panel, 'measure');
    assert.deepStrictEqual(await shownSections(panel), ['v-product', 'v-measure', 'settings']);
    if (process.env.FYND_SHOTS) await panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'panel-next-step.png'), fullPage: true });
    assert.deepStrictEqual([await panel.isVisible('#measure-eyebrow'), await text(panel, '#measure-eyebrow'), await text(panel, '#measure-title')], [true, 'Next step', 'Open the product’s size chart']);
    /* one primary action, the existing Read; manual entry beside it; no chart to choose */
    assert.deepStrictEqual(await panel.$$eval('#v-product .btn-primary, #v-measure .btn-primary', (bs) => bs.filter((b) => b.getClientRects().length).map((b) => [b.id, b.textContent])), [['measure-reread', 'Read again']]);
    assert.deepStrictEqual([await panel.isVisible('#manual-entry'), await text(panel, '#manual-entry'), await panel.isHidden('#use-chart')], [true, 'Enter measurements manually', true]);
    /* the instruction, as before: what to open on the page, and that a fresh click compares */
    assert.match(await text(panel, '#measure-text'), /^Fynd couldn’t identify an accessible size chart on this product page\. If the page has one for this product, open it and show the garment’s own measurements \(not body sizes\), then click Read again\. Or enter the garment’s measurements by hand from its chart\.$/);
    assert.ok(!/click Fynd|toolbar/i.test(await text(panel, '#v-measure')), 'the instruction names the card’s own action, never Fynd’s button');
    await panel.setViewportSize({ width: 320, height: 800 });
    assert.ok(await noSideways(panel), 'no sideways scroll at 320px');
    await panel.setViewportSize({ width: 420, height: 900 });
    /* the shopper opens the guide, then Read again: the existing read, and now the chart */
    await shop.click('#open-guide');
    await panel.click('#measure-reread');
    const v = await settle(panel);
    assert.ok(['review', 'measure'].includes(v), v);
    if (v === 'measure') assert.strictEqual(await panel.evaluate(() => document.getElementById('v-measure').dataset.next), 'false', 'a chart to choose now');
    else assert.strictEqual(await panel.isVisible('#v-review'), true);
    await close();
  });

  await test('Zara, a shop whose page Fynd knows: “Open Zara’s “Product measurements””, the instruction naming the card’s own action — “Click “Product measurements” under the size selector, then click Read again.” — Read again the one primary action, Enter measurements manually beside it, and never a word sending the shopper back to Fynd’s button', async () => {
    await signIn({ hoodies: HOODIE });
    /* an invented page (the size-guide fixture) answered at Zara's own product address: nothing reaches Zara */
    const ZARA = 'https://www.zara.com/us/en/illustrative-guide-hoodie-p00761350.html';
    const body = fs.readFileSync(path.join(__dirname, 'fixtures/extension-panel/guide-hoodie.html'), 'utf8');
    await context.route('https://www.zara.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body }));
    const shop = await context.newPage();
    await shop.goto(ZARA);
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 420, height: 900 });
    await panel.goto(`${EXT_ORIGIN}/sidepanel.html`);
    const tabId = await panel.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), shop.url());
    await panel.goto(`${EXT_ORIGIN}/sidepanel.html?tab=${tabId}`);
    await view(panel, 'measure');
    assert.deepStrictEqual([await text(panel, '#measure-eyebrow'), await text(panel, '#measure-title')], ['Next step', 'Open Zara’s “Product measurements”']);
    assert.strictEqual(await text(panel, '#measure-text'), 'No size chart found on this page. Click “Product measurements” under the size selector, then click Read again. Or enter the garment’s measurements by hand from its chart.');
    assert.deepStrictEqual(await panel.$$eval('#v-product .btn-primary, #v-measure .btn-primary', (bs) => bs.filter((b) => b.getClientRects().length).map((b) => [b.id, b.textContent])), [['measure-reread', 'Read again']]);
    assert.deepStrictEqual([await panel.isVisible('#manual-entry'), await text(panel, '#manual-entry')], [true, 'Enter measurements manually']);
    assert.ok(!/click Fynd|toolbar|Check Fit/i.test(await text(panel, '#v-measure')), 'nothing sends the shopper back to Fynd’s button');
    await context.unroute('https://www.zara.com/**');
    await shop.close();
    await panel.close();
  });

  await test('a shop whose note says its guide shows body measurements only (Nike’s, in retailers.js) is never taken at its word: at its product address, a page with no chart read says no “body sizes only” and names what to open; a page whose chart says it is the garment’s is read as the garment’s — what a chart lists comes from the chart, never the retailer’s name', async () => {
    await signIn({ hoodies: HOODIE, tshirts: TEE });
    /* invented pages answered at Nike-shaped product addresses: nothing reaches Nike */
    const PAGES = {
      'https://www.nike.com/t/illustrative-guide-hoodie-AbCdEf12/IL0001-010': fs.readFileSync(path.join(__dirname, 'fixtures/extension-panel/guide-hoodie.html'), 'utf8'),
      'https://www.nike.com/t/illustrative-garment-tee-AbCdEf13/IL0002-010': fs.readFileSync(path.join(__dirname, 'fixtures/fit-panel/garment-tee.html'), 'utf8')
    };
    await context.route('https://www.nike.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGES[route.request().url()] || '<!doctype html><title>none</title>' }));
    const NO_RETAILER_VERDICT = /body measurements only|body sizes on this page|Nike’s size guide/i;
    for (const [url, want] of Object.entries({ [Object.keys(PAGES)[0]]: 'none read', [Object.keys(PAGES)[1]]: 'garment' })) {
      const shop = await context.newPage();
      await shop.goto(url);
      const panel = await context.newPage();
      await panel.setViewportSize({ width: 420, height: 900 });
      await panel.goto(`${EXT_ORIGIN}/sidepanel.html`);
      const tabId = await panel.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), shop.url());
      await panel.goto(`${EXT_ORIGIN}/sidepanel.html?tab=${tabId}`);
      let v = await settle(panel);
      if (v === 'product') v = await past(panel, v, '#confirm-product');
      if (want === 'none read') {
        assert.strictEqual(v, 'measure', url);
        assert.match(await text(panel, '#measure-text'), /^(No size chart found on this page\.|Fynd couldn’t identify an accessible size chart on this product page\.)/, url);
        assert.ok(!NO_RETAILER_VERDICT.test(`${await text(panel, '#measure-title')} ${await text(panel, '#measure-text')}`), `${url}: ${await text(panel, '#measure-title')} — ${await text(panel, '#measure-text')}`);
      } else {
        if (v === 'review') v = await past(panel, v, '#review-back');
        assert.strictEqual(v, 'measure', url);
        assert.deepStrictEqual(await panel.$$eval('#charts .fp-kind', (ns) => ns.map((x) => x.dataset.kind)), ['finished-garment'], url);
        assert.ok(!NO_RETAILER_VERDICT.test(await text(panel, '#v-measure')), url);
      }
      await shop.close();
      await panel.close();
    }
    await context.unroute('https://www.nike.com/**');
  });

  await test('a body-size chart only (already on the page): the verdict at once — by the page’s brand, in place of any step to open a chart — Read again offered but never asked for, and Enter measurements manually opens the existing hand entry', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('body-chart.html');
    let v = await settle(panel);
    if (v === 'product') v = await past(panel, v, '#confirm-product');
    assert.strictEqual(v, 'measure');
    assert.deepStrictEqual([await panel.evaluate(() => document.getElementById('v-measure').dataset.next), await panel.getAttribute('#measure-reread', 'class')], ['true', 'btn btn-secondary']);
    assert.strictEqual(await text(panel, '#measure-title'), 'Body measurements only');
    assert.strictEqual(await text(panel, '#measure-text'), 'Illustrative Brand lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.');
    await panel.click('#manual-entry');
    await view(panel, 'review');
    assert.strictEqual(await panel.isVisible('#review-table'), true, 'the hand-entry table, open');
    await close();
  });

  await test('the product card: the page’s own photo beside the brand and name, with alt text and nothing to press; no photo, or one that doesn’t load, a plain tile — never a broken image; at 320px and 420px nothing wider than the panel', async () => {
    await signIn({ hoodies: HOODIE });
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    await context.route('https://img.shop.example.test/illustrative-heavyweight-hoodie.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await context.route('https://img.shop.example.test/illustrative-photo-not-found.png', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }));
    const photo = await open('photo-hoodie.html');
    await toReview(photo.panel);
    await photo.panel.waitForFunction(() => document.getElementById('p-thumb').dataset.photo === 'shown', null, { timeout: 8000 });
    assert.deepStrictEqual(await photo.panel.evaluate(() => { const i = document.getElementById('p-image'); return [i.getAttribute('src'), i.alt, i.naturalWidth > 0, i.referrerPolicy, Boolean(i.closest('a, button'))]; }),
      ['https://img.shop.example.test/illustrative-heavyweight-hoodie.png', 'Photo of Illustrative Heavyweight Hoodie', true, 'no-referrer', false]);
    assert.strictEqual(await photo.panel.isVisible('#p-image'), true);
    /* beside the brand and the name: the tile on the left, the words beside it, tops aligned */
    const [tile, title, brand] = await photo.panel.evaluate(() => ['p-thumb', 'p-title', 'p-brand-badge'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height }; }));
    assert.ok(tile.right <= title.left && tile.right <= brand.left, 'the photo on the left of the words');
    assert.ok(Math.abs(tile.top - brand.top) <= 4, 'its top in line with the brand');
    assert.ok(tile.width >= 48 && tile.width <= 80 && tile.height >= tile.width, 'in proportion: a small portrait tile');
    /* the brand, small and uppercase, as the page gave it */
    assert.deepStrictEqual([await text(photo.panel, '#p-brand-badge'), await photo.panel.$eval('#p-brand-badge', (n) => getComputedStyle(n).textTransform)], ['Illustrative Outfitters', 'uppercase']);
    if (process.env.FYND_SHOTS) await photo.panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'panel-product-card.png'), fullPage: true });
    for (const width of [320, 420]) {
      await photo.panel.setViewportSize({ width, height: 900 });
      assert.ok(await noSideways(photo.panel), `no sideways scroll at ${width}px`);
    }
    await photo.panel.setViewportSize({ width: 420, height: 900 });
    photosAsNamed();
    await photo.close();
    /* a photo the page names that doesn't load: the plain tile, never a broken image */
    const broken = await open('photo-missing-hoodie.html');
    await toReview(broken.panel);
    await broken.panel.waitForFunction(() => document.getElementById('p-thumb').dataset.photo === 'none', null, { timeout: 8000 });
    assert.deepStrictEqual([await broken.panel.isVisible('#p-image'), await broken.panel.isVisible('#p-thumb')], [false, true]);
    await broken.close();
    /* no photo on the page: the same plain tile, and nothing fetched for it */
    const before = photos.length;
    const none = await open('variants-hoodie.html');
    await toReview(none.panel);
    assert.deepStrictEqual([await none.panel.evaluate(() => [document.getElementById('p-thumb').dataset.photo, document.getElementById('p-image').hasAttribute('src')]), await none.panel.isVisible('#p-thumb'), await none.panel.isVisible('#p-image')], [['none', false], true, false]);
    assert.strictEqual(photos.length, before, 'nothing fetched');
    await none.close();
    await context.unroute('https://img.shop.example.test/illustrative-heavyweight-hoodie.png');
    await context.unroute('https://img.shop.example.test/illustrative-photo-not-found.png');
  });

  section('the product’s sizes as pills, and each size’s own comparison');

  /* the server's answer to the one comparison, stood in for by a fixed one (its shape is the engine's own) */
  const answerWith = (panel, answer) => panel.route('**/api/size-recommendation?compare=1*', (route) => (route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: { 'access-control-allow-origin': EXT_ORIGIN, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type, x-fynd-csrf', 'access-control-allow-methods': 'POST' } })
    : route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': EXT_ORIGIN, 'access-control-allow-credentials': 'true' }, body: JSON.stringify(answer) })));
  /* the size pills as drawn: each one's words, whether it is a button, pressed, marked Best Fit, on offer */
  const pills = (panel) => panel.$$eval('#p-sizes li', (ns) => ns.map((li) => {
    const b = li.querySelector('button');
    return { size: (li.querySelector('.fp-size-label') || li.querySelector('.fp-size-pill')).textContent, button: Boolean(b), pressed: b ? b.getAttribute('aria-pressed') : null, best: li.dataset.best === 'true' && Boolean(li.querySelector('.fp-size-best')), available: li.dataset.available };
  }));
  /* the chosen size's comparison, as the panel shows it */
  const detail = (panel) => panel.evaluate(() => {
    const box = document.getElementById('p-size-detail');
    if (box.hidden) return null;
    return {
      size: box.dataset.size,
      head: box.querySelector('.fp-size-detail-head').textContent,
      tag: (box.querySelector('.fp-size-detail-tag') || {}).textContent || null,
      dims: [...box.querySelectorAll('.fp-size-dim')].map((li) => ({ dim: li.dataset.dim, within: li.dataset.within, words: li.querySelector('.fp-size-dim-words').textContent, fit: (li.querySelector('.fp-size-dim-fit') || {}).textContent || null })),
      notes: [...box.querySelectorAll(':scope > .fp-small')].map((p) => p.textContent)
    };
  });

  await test('the sizes as compact pills: plain before Fynd’s comparison — no button, nothing pressable; on its OK result each size it compared is a button, its own size (L) chosen first and marked Best Fit; choosing M shows M’s own comparison exactly as the engine returned it, Best Fit stays on L, and nothing is asked of Fynd again', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    assert.strictEqual(await text(panel, '#p-sizes-label'), 'Sizes');
    assert.deepStrictEqual(await pills(panel), ['S', 'M', 'L', 'XL'].map((size) => ({ size, button: false, pressed: null, best: false, available: size === 'XL' ? 'false' : 'true' })));
    const inert = await panel.$$eval('#p-sizes-row, #p-sizes-row *', (ns) => ns.map((n) => ({ tag: n.tagName, tab: n.tabIndex, cursor: getComputedStyle(n).cursor })));
    assert.ok(inert.every((n) => !['BUTTON', 'A', 'INPUT', 'SELECT'].includes(n.tag) && n.tab < 0 && n.cursor !== 'pointer'), JSON.stringify(inert));
    assert.strictEqual(await shut(panel, '#p-size-detail'), true, 'no comparison to show yet');
    /* Fynd's comparison, as its own handler answers it */
    const answered = panel.waitForResponse((r) => /compare=1&candidate=1/.test(r.url()) && r.request().method() === 'POST');
    await toResults(panel);
    const data = await (await answered).json();
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    const engine = data.comparison;
    assert.deepStrictEqual([data.decision.outcome, data.decision.size], ['OK', 'L']);
    assert.deepStrictEqual(await pills(panel), ['S', 'M', 'L', 'XL'].map((size) => ({ size, button: true, pressed: String(size === 'L'), best: size === 'L', available: size === 'XL' ? 'false' : 'true' })));
    assert.strictEqual(await panel.isVisible('#p-recommended'), false, 'said on its pill, not again beside it');
    /* each size's own figures, from the engine's answer: its words for each difference, and whether it is within the engine's tolerance */
    const expected = (size) => {
      const row = engine.sizes.find((x) => x.size === size);
      return engine.dimensionsCompared.map((dim) => ({ dim, within: String(row.dimensions[dim].withinTolerance), words: row.dimensions[dim].words }));
    };
    const shownL = await detail(panel);
    assert.deepStrictEqual([shownL.size, shownL.tag], ['L', 'Best Fit']);
    assert.deepStrictEqual(shownL.dims.map(({ dim, within, words }) => ({ dim, within, words })), expected('L'));
    assert.ok(shownL.dims.every((x) => /^Within Fynd’s similar range · /.test(x.fit)), JSON.stringify(shownL.dims));
    assert.ok(shownL.notes.includes(`Ranked 1 of ${engine.sizes.filter((x) => typeof x.rank === 'number').length} by Fynd’s comparison.`), JSON.stringify(shownL.notes));
    /* another size chosen: its own comparison, at once — the engine's Best Fit where it was, and no request made */
    const [requests, comparisons] = [asked.length, compares().length];
    await panel.click('#p-sizes button[data-size="M"]');
    const shownM = await detail(panel);
    assert.deepStrictEqual([shownM.size, shownM.tag, shownM.head], ['M', null, 'Size M']);
    assert.deepStrictEqual(shownM.dims.map(({ dim, within, words }) => ({ dim, within, words })), expected('M'));
    const rowM = engine.sizes.find((x) => x.size === 'M');
    shownM.dims.forEach((x) => assert.strictEqual(x.fit.startsWith(rowM.dimensions[x.dim].withinTolerance ? 'Within Fynd’s similar range' : 'More than Fynd treats as similar'), true, x.dim));
    assert.ok(shownM.notes.includes(`Ranked ${rowM.rank} of ${engine.sizes.filter((x) => typeof x.rank === 'number').length} by Fynd’s comparison.`), JSON.stringify(shownM.notes));
    assert.deepStrictEqual((await pills(panel)).map((p) => [p.size, p.pressed, p.best]), [['S', 'false', false], ['M', 'true', false], ['L', 'false', true], ['XL', 'false', false]]);
    assert.deepStrictEqual([await text(panel, '#result-size'), await panel.$eval('#result-table tr[data-pick="recommended"]', (r) => r.dataset.size), await panel.$eval('#result-table tr[data-selected="true"]', (r) => r.dataset.size)], ['L', 'L', 'M'], 'the recommendation is the engine’s, whatever is chosen');
    assert.deepStrictEqual([asked.length, compares().length], [requests, comparisons], 'nothing asked again');
    /* a size not on offer on the page: still its real comparison, said as not on offer */
    await panel.click('#p-sizes button[data-size="XL"]');
    const shownXL = await detail(panel);
    assert.deepStrictEqual(shownXL.dims.map(({ dim, within, words }) => ({ dim, within, words })), expected('XL'));
    assert.ok(shownXL.notes.includes('Not on offer on the page.'));
    /* by keyboard, as any button */
    await panel.focus('#p-sizes button[data-size="S"]');
    await panel.keyboard.press('Enter');
    assert.strictEqual((await detail(panel)).size, 'S');
    if (process.env.FYND_SHOTS) await panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'panel-size-pills.png'), fullPage: true });
    /* a narrow side panel: the pills wrap and the chosen size's comparison fits, with no sideways scroll */
    await panel.setViewportSize({ width: 320, height: 800 });
    assert.ok(await noSideways(panel), 'no sideways scroll at 320px');
    await panel.setViewportSize({ width: 420, height: 900 });
    /* back at the measurements: plain pills again, no comparison standing */
    await panel.click('#result-measurements');
    await view(panel, 'review');
    assert.ok((await pills(panel)).every((p) => !p.button && !p.best));
    assert.strictEqual(await shut(panel, '#p-size-detail'), true);
    await close();
  });

  await test('no size the engine didn’t rank or compare gets a verdict: on NO_MATCH nothing is Best Fit and nothing is chosen for the shopper — the closest is said as not a recommendation; a size with a measurement missing says so, with no difference and no tolerance; a size the chart didn’t compare stays a plain pill', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('variants-hoodie.html');
    await toReview(panel);
    /* the server says no size meets its criteria (its answer, drawn as it is) */
    await answerWith(panel, { decision: { outcome: 'NO_MATCH', closest: 'M', messages: ['No size is close enough to your garment.'] }, comparison: { unit: 'cm', dimensionsCompared: [], sizes: ['S', 'M', 'L', 'XL'].map((size) => ({ size, dimensions: {} })) } });
    await toResults(panel);
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-title'), 'No size meets Fynd’s comparison criteria');
    assert.ok((await pills(panel)).every((p) => p.button && !p.best && p.pressed === 'false'), 'no Best Fit, nothing chosen');
    assert.deepStrictEqual([await shut(panel, '#p-size-detail'), await panel.isVisible('#p-recommended')], [true, false]);
    await panel.click('#p-sizes button[data-size="M"]');
    assert.deepStrictEqual(await detail(panel), { size: 'M', head: 'Size MClosest — not a recommendation', tag: 'Closest — not a recommendation', dims: [], notes: [] });
    await panel.click('#p-sizes button[data-size="S"]');
    assert.deepStrictEqual(await detail(panel), { size: 'S', head: 'Size S', tag: null, dims: [], notes: [] }, 'nothing said the engine didn’t say');
    await panel.unroute('**/api/size-recommendation?compare=1*');
    /* an OK answer where XL publishes no chest: XL shown as the engine left it — unranked, not compared on chest — and a size (XXL) only the chart gave, and L, the page's, missing from the comparison */
    const dims = { chestWidth: { compared: true, difference: 0, withinTolerance: true, words: 'Chest: the same as your reference', candidate: 58, reference: 58 }, bodyLength: { compared: true, difference: 1, withinTolerance: true, words: 'Body length: 1 cm longer', candidate: 69, reference: 68 } };
    await answerWith(panel, { decision: { outcome: 'OK', size: 'M' }, comparison: { unit: 'cm', summary: 'M is the closest to your reference across chest and body length.', dimensionsCompared: ['chestWidth', 'bodyLength'], sizes: [
      { size: 'S', rank: 2, dimensions: dims },
      { size: 'M', rank: 1, dimensions: dims },
      { size: 'XL', unranked: 'XL isn’t ranked: Illustrative Outfitters publishes no chest for it.', dimensions: { chestWidth: { compared: false, candidate: null, why: 'Illustrative Outfitters publishes no chest for XL' }, bodyLength: dims.bodyLength } },
      /* XXL: a difference the engine gave no tolerance flag for — its values shown, no word on whether it is similar */
      { size: 'XXL', rank: 3, dimensions: { chestWidth: dims.chestWidth, bodyLength: { compared: true, difference: 1, words: 'Body length: 1 cm longer', candidate: 69, reference: 68 } } }
    ] } });
    await panel.click('#result-measurements');
    await view(panel, 'review');
    await toResults(panel);
    await view(panel, 'results');
    assert.deepStrictEqual((await pills(panel)).map((p) => [p.size, p.button, p.best, p.pressed]), [['S', true, false, 'false'], ['M', true, true, 'true'], ['L', false, false, null], ['XL', true, false, 'false'], ['XXL', true, false, 'false']]);
    assert.strictEqual(await panel.$eval('#p-sizes li:nth-child(3)', (li) => [li.dataset.compared, li.querySelector('.fp-size-pill').title].join('|')), 'false|Not in the chart Fynd compared');
    await panel.click('#p-sizes button[data-size="XL"]');
    const xl = await detail(panel);
    assert.deepStrictEqual(xl.dims, [
      { dim: 'chestWidth', within: 'not-compared', words: 'Chest width: not compared — Illustrative Outfitters publishes no chest for XL', fit: null },
      { dim: 'bodyLength', within: 'true', words: 'Body length: 1 cm longer', fit: 'Within Fynd’s similar range · 69 vs your 68 cm' }
    ]);
    assert.deepStrictEqual(xl.notes, ['XL isn’t ranked: Illustrative Outfitters publishes no chest for it.', 'Not on offer on the page.']);
    assert.strictEqual(xl.tag, null);
    await panel.click('#p-sizes button[data-size="XXL"]');
    assert.deepStrictEqual((await detail(panel)).dims[1], { dim: 'bodyLength', within: 'unknown', words: 'Body length: 1 cm longer', fit: '69 vs your 68 cm' }, 'no tolerance word the engine didn’t give');
    await panel.unroute('**/api/size-recommendation?compare=1*');
    await close();
  });

  section('the kind, as a badge');

  await test('a kind Fynd knows from the product’s name: a static “Hoodie” badge with an Edit icon — no menu and no “Suggested from the product’s name” line; Edit alone opens the menu, a choice closes it back to the badge as the shopper’s, Escape closes it unchanged', async () => {
    const { panel, close } = await open('variants-hoodie.html');
    await view(panel, 'review');
    assert.deepStrictEqual([await panel.isVisible('#p-type-badge'), await text(panel, '#p-type-badge-text'), await panel.isVisible('#p-type'), await panel.isVisible('#p-type-edit')], [true, 'Hoodie', false, true]);
    assert.deepStrictEqual([await panel.getAttribute('#p-type-edit', 'aria-label'), await panel.getAttribute('#p-type-edit', 'aria-expanded')], ['Edit kind of garment: Hoodie', 'false']);
    assert.ok(!/Suggested from the product/.test(await panel.evaluate(() => document.body.innerText + document.documentElement.innerHTML)), 'the helper sentence is gone');
    await panel.click('#p-type-edit');
    assert.deepStrictEqual([await panel.isVisible('#p-type'), await panel.isVisible('#p-type-badge'), await panel.getAttribute('#p-type-edit', 'aria-expanded'), await panel.evaluate(() => document.activeElement.id)], [true, false, 'true', 'p-type']);
    await panel.keyboard.press('Escape');
    assert.deepStrictEqual([await panel.isVisible('#p-type'), await text(panel, '#p-type-badge-text'), await panel.evaluate(() => document.activeElement.id)], [false, 'Hoodie', 'p-type-edit']);
    await editKind(panel);
    await panel.selectOption('#p-type', 'sweatshirts');
    assert.deepStrictEqual([await panel.isVisible('#p-type'), await panel.isVisible('#p-type-badge'), await text(panel, '#p-type-badge-text')], [false, true, 'Sweatshirt']);
    await close();
  });

  await test('a kind Fynd can’t tell: the menu stays open, with why, for the shopper to choose; once chosen, it is the badge — and a kind Fynd doesn’t compare shows neither badge nor menu', async () => {
    const { panel, close } = await open('no-chart.html');
    await view(panel, 'product');
    assert.deepStrictEqual([await panel.isVisible('#p-type'), await panel.isVisible('#p-type-badge'), await panel.inputValue('#p-type')], [true, false, '']);
    assert.match(await text(panel, '#p-type-note'), /^The product’s name doesn’t say what kind of garment this is\./);
    assert.strictEqual(await panel.isVisible('#p-type-note'), true);
    await panel.selectOption('#p-type', 'tshirts');
    await view(panel, 'measure');
    assert.deepStrictEqual([await panel.isVisible('#p-type'), await panel.isVisible('#p-type-badge'), await text(panel, '#p-type-badge-text'), await panel.isVisible('#p-type-note')], [false, true, 'T-shirt', false]);
    await close();
  });

  section('the page’s own size chart, opened for a fresh press');

  /* what the panel says while it reads, kept as it is said (the reading card's words) */
  const WATCH = () => {
    window.fyndSaid = [];
    document.addEventListener('DOMContentLoaded', () => {
      const n = document.getElementById('reading-text');
      new MutationObserver(() => window.fyndSaid.push(n.textContent)).observe(n, { childList: true, characterData: true, subtree: true });
    });
  };
  /* what the shop page saw: every click on a button or link there, and how often its chart was opened */
  const shopSaw = (shop) => shop.evaluate(() => ({ clicks: window.__clicks.slice(), opened: window.__chartClicks, dialog: document.getElementById('chart-dialog').open, url: location.pathname + location.search }));

  await test('a fresh press on a page whose chart is only behind its “Size Chart” control (Ralph Lauren-style): “Opening size chart…”, the control clicked once — no size, Add to Bag or navigation control — the chart read when it renders, and compared on its own, with no Read again; sizes in apparel order', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, close } = await openPressed('chart-button-hoodie.html', { init: WATCH });
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.ok((await panel.evaluate(() => window.fyndSaid)).includes('Opening size chart…'), 'said while it opened');
    assert.deepStrictEqual(await shopSaw(shop), { clicks: ['Size Chart'], opened: 1, dialog: true, url: '/shop/chart-button-hoodie.html' });
    assert.strictEqual(compares().length - start, 1);
    /* the page's offers read XL, S, M, L: shown in apparel order */
    assert.deepStrictEqual((await pills(panel)).map((p) => p.size), ['S', 'M', 'L', 'XL']);
    await close();
  });

  await test('exactly once per press: the same press said again, Read again and a newer press compare or click nothing more on the same page; a page with no press, or read from the panel’s own button, is never clicked', async () => {
    await signIn({ hoodies: HOODIE });
    const { shop, panel, tabId, pressId, close } = await openPressed('chart-button-hoodie.html');
    await view(panel, 'results');
    assert.strictEqual((await shopSaw(shop)).opened, 1);
    await readAgainBy(panel, () => say(tabId, pressId));
    await quiet(panel);
    await panel.click('#review-reread');
    await quiet(panel);
    /* a newer press: the chart is now on the page, so there is nothing to open */
    await press(tabId);
    await quiet(panel);
    assert.deepStrictEqual(await shopSaw(shop).then((s) => [s.opened, s.clicks]), [1, ['Size Chart']]);
    await close();
    /* no press: the panel's own read, with ?tab= — the page's control left alone, and the shopper told what to open */
    const plain = await openPressed('chart-button-hoodie.html', { noPress: true });
    await view(plain.panel, 'measure');
    await plain.panel.waitForTimeout(600);
    assert.deepStrictEqual(await shopSaw(plain.shop).then((s) => [s.opened, s.clicks]), [0, []]);
    /* the product's own control named — never the site navigation's “Size Guide”, first on the page */
    assert.match(await text(plain.panel, '#measure-text'), /^No size chart found on this page\. This page has “Size Chart”: open it/);
    assert.strictEqual(await shut(plain.panel, '#measure-opened'), true);
    await plain.panel.click('#measure-reread');
    await view(plain.panel, 'measure');
    await plain.panel.waitForTimeout(400);
    assert.strictEqual((await shopSaw(plain.shop)).opened, 0, 'Read again opens nothing');
    await plain.close();
  });

  await test('a Body Size chart behind the control: opened and read, said as body measurements only — never offered or compared as the garment’s', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, close } = await openPressed('chart-button-hoodie.html?mode=body');
    await view(panel, 'measure');
    await panel.waitForTimeout(600);
    assert.strictEqual((await shopSaw(shop)).opened, 1);
    /* one message, about the chart Fynd opened and read — by the brand the page's product data names, never a claim about all its charts */
    assert.strictEqual(await text(panel, '#measure-text'), 'Illustrative House lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.');
    assert.deepStrictEqual([await text(panel, '#measure-title'), await shut(panel, '#measure-opened')], ['Body measurements only', true]);
    assert.ok(!/publishes|only body|never/i.test(await text(panel, '#measure-text')), 'nothing said about the brand’s other charts');
    assert.deepStrictEqual(await panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => [x.querySelector('.fp-kind').dataset.kind, x.querySelector('input').disabled])), [['body', true]]);
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    assert.strictEqual(compares().length - start, 0, 'nothing compared');
    await close();
  });

  await test('the control opens a dialog that never fills: a bounded wait, then said — nothing read, nothing compared, the control clicked once', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const began = Date.now();
    const { shop, panel, close } = await openPressed('chart-button-hoodie.html?mode=never');
    await view(panel, 'measure');
    assert.ok(Date.now() - began < 8000, 'the wait is bounded');
    assert.strictEqual(await text(panel, '#measure-opened'), 'Fynd opened the page’s “Size Chart”, but no chart appeared in time, so nothing was read from it.');
    assert.match(await text(panel, '#measure-text'), /^No size chart found on this page\./);
    await panel.waitForTimeout(600);
    assert.deepStrictEqual(await shopSaw(shop).then((s) => [s.opened, s.dialog]), [1, true]);
    assert.strictEqual(compares().length - start, 0);
    await close();
  });

  await test('the page moves to another product while its chart opens (its address, or its product): nothing read from it, nothing compared — said as the page having changed', async () => {
    await signIn({ hoodies: HOODIE });
    for (const mode of ['navigate', 'swap']) {
      const start = compares().length;
      const { shop, panel, close } = await openPressed(`chart-button-hoodie.html?mode=${mode}`);
      await view(panel, 'problem');
      assert.strictEqual(await text(panel, '#problem-title'), 'This page changed while Fynd opened its size chart', mode);
      await panel.waitForTimeout(600);
      assert.strictEqual((await shopSaw(shop)).opened, 1, mode);
      assert.strictEqual(compares().length - start, 0, mode);
      assert.strictEqual(await shut(panel, '#v-review'), true, mode);
      await close();
    }
  });

  await test('a control Fynd can’t be sure of is never clicked: two beside the sizes, a link to another page, a button that would send the Add to Bag form — and controls only in the site’s navigation or footer; each said honestly, or (no control) the usual instruction', async () => {
    await signIn({ hoodies: HOODIE });
    const SAID = {
      two: 'This page has more than one size-chart control, so Fynd didn’t open one itself.',
      link: 'Fynd didn’t open the page’s “Size Chart” itself: it would leave this page or send a form.',
      submit: 'Fynd didn’t open the page’s “Size Chart” itself: it would leave this page or send a form.',
      none: null
    };
    for (const [mode, said] of Object.entries(SAID)) {
      const start = compares().length;
      const { shop, panel, close } = await openPressed(`chart-button-hoodie.html?mode=${mode}`);
      await view(panel, 'measure');
      await panel.waitForTimeout(600);
      const saw = await shopSaw(shop);
      assert.deepStrictEqual([saw.opened, saw.clicks, saw.url], [0, [], `/shop/chart-button-hoodie.html?mode=${mode}`], mode);
      assert.strictEqual(said ? await text(panel, '#measure-opened') : await shut(panel, '#measure-opened'), said || true, mode);
      assert.strictEqual(compares().length - start, 0, mode);
      await close();
    }
  });

  await test('the next-step card names only the product’s own chart control: a page with a navigation “Size Guide” (first on the page), a footer “Size Chart” link and a product-level “Size Chart” beside the sizes names the product’s — clicking nothing; with only the navigation’s and the footer’s, the neutral instruction', async () => {
    const PRODUCT = /^No size chart found on this page\. This page has “Size Chart”: open it, show the garment’s own measurements/;
    for (const [mode, said, title] of [['garment', PRODUCT, 'Open the page’s “Size Chart”'], ['none', /^Fynd couldn’t identify an accessible size chart on this product page\. If the page has one for this product, open it and show the garment’s own measurements \(not body sizes\), then click Read again\. Or enter the garment’s measurements by hand from its chart\.$/, 'Open the product’s size chart']]) {
      const { shop, panel, close } = await openPressed(`chart-button-hoodie.html?mode=${mode}`, { noPress: true });
      await view(panel, 'measure');
      await panel.waitForTimeout(400);
      assert.match(await text(panel, '#measure-text'), said, mode);
      assert.ok(!/Size Guide/.test(await text(panel, '#v-measure')), `${mode}: the navigation’s control is never named`);
      assert.strictEqual(await text(panel, '#measure-title'), title, mode);
      assert.deepStrictEqual(await shopSaw(shop).then((s) => [s.opened, s.clicks, s.dialog]), [0, [], false], `${mode}: nothing clicked to find it`);
      await close();
    }
  });

  /* the variants page: its guide opened by a control of a different shape in each ?control=, its chart by ?chart= */
  const NOT_CLICKED = ['S', 'M', 'L', 'XL', 'add', 'buy-now', 'submit', 'Size Guide', 'Size Chart'];
  await test('any shape of product-level control beside the sizes is recognised and opened once — an icon named only by aria-label, aria-labelledby, a custom element with a button role, a button in an open shadow root, a selector and guide both in a web component, an icon named by what its aria-controls opens, an in-page link to a dialog — and the chart read and compared; no size, purchase, header or navigation control pressed', async () => {
    await signIn({ hoodies: HOODIE });
    for (const mode of ['aria', 'labelledby', 'custom', 'shadow', 'shadow-selector', 'controls', 'link']) {
      const start = compares().length;
      const { shop, panel, close } = await openPressed(`size-guide-variants.html?control=${mode}`);
      await view(panel, 'results');
      assert.strictEqual(await text(panel, '#result-size'), 'L', mode);
      const saw = await shop.evaluate(() => ({ clicks: window.__clicks.slice(), opened: window.__chartClicks }));
      assert.strictEqual(saw.opened, 1, `${mode}: opened once`);
      assert.strictEqual(saw.clicks.length, 1, `${mode}: one press — ${JSON.stringify(saw.clicks)}`);
      assert.ok(!saw.clicks.some((c) => NOT_CLICKED.includes(c)), `${mode}: ${JSON.stringify(saw.clicks)}`);
      assert.strictEqual(compares().length - start, 1, mode);
      await close();
    }
  });

  await test('controls Fynd can’t tie to this product are never pressed: a guide only inside a closed shadow root (no way in, none tried), only help links beside the sizes, and the product’s guide beside an unrelated product’s own sizes and guide (two equally plausible: no guess) — each honest, nothing compared', async () => {
    await signIn({ hoodies: HOODIE });
    const NEUTRAL_START = /^Fynd couldn’t identify an accessible size chart on this product page\./;
    for (const [mode, opened, neutral] of [['closed', null, true], ['help', null, true], ['unrelated', 'This page has more than one size-chart control, so Fynd didn’t open one itself.', false]]) {
      const start = compares().length;
      const { shop, panel, close } = await openPressed(`size-guide-variants.html?control=${mode}`);
      await view(panel, 'measure');
      await panel.waitForTimeout(600);
      assert.deepStrictEqual(await shop.evaluate(() => [window.__chartClicks, window.__clicks.slice()]), [0, []], mode);
      assert.strictEqual(opened ? await text(panel, '#measure-opened') : await shut(panel, '#measure-opened'), opened || true, mode);
      if (neutral) assert.match(await text(panel, '#measure-text'), NEUTRAL_START, mode);
      assert.ok(!/Size Guide/.test(await text(panel, '#v-measure')), `${mode}: the header’s, navigation’s or footer’s control is never named`);
      assert.ok(!/body measurements|body sizing/i.test(await text(panel, '#measure-text')), `${mode}: no claim about the brand’s sizing`);
      assert.strictEqual(compares().length - start, 0, mode);
      await close();
    }
  });

  await test('what the opened chart lists, by its own words: “Body Measurements”, or columns named “Body Chest” / “Body Waist”, are body — one message about the chart Fynd inspected, by the page’s own brand, nothing compared; a body and a garment chart in one guide each their own kind, only the garment’s ever compared; a chart that says neither is offered but never taken for the garment’s, and nothing is compared on its own', async () => {
    await signIn({ hoodies: HOODIE });
    for (const chart of ['body', 'bodycols']) {
      const start = compares().length;
      const { panel, close } = await openPressed(`size-guide-variants.html?control=aria&chart=${chart}`);
      await view(panel, 'measure');
      await panel.waitForTimeout(600);
      assert.strictEqual(await text(panel, '#measure-text'), 'Illustrative Atelier lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.', chart);
      assert.deepStrictEqual(await panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => [x.querySelector('.fp-kind').dataset.kind, x.querySelector('input').disabled])), [['body', true]], chart);
      assert.strictEqual(await panel.isHidden('#use-chart'), true, chart);
      assert.strictEqual(compares().length - start, 0, chart);
      await close();
    }
    /* both in one guide: the garment chart compared, never the body's */
    const start = compares().length;
    const both = await openPressed('size-guide-variants.html?control=aria&chart=both');
    /* settled, with the garments loaded and any comparison of its own made */
    await quiet(both.panel);
    let v = await both.panel.evaluate(() => document.body.dataset.view);
    if (v === 'results') {
      const sent = compares().slice(-1)[0].body.chart;
      assert.deepStrictEqual([sent.measures, sent.unit], ['finished-garment', 'cm']);
      v = await past(both.panel, v, '#result-measurements');
    }
    if (v === 'review') v = await past(both.panel, v, '#review-back');
    assert.strictEqual(v, 'measure');
    const kinds = await both.panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => [x.querySelector('.fp-kind').dataset.kind, x.querySelector('input').disabled]).sort());
    assert.deepStrictEqual(kinds, [['body', true], ['finished-garment', false]]);
    assert.ok(compares().slice(start).every((h) => h.body.chart.measures === 'finished-garment'), 'no body chart ever sent');
    await both.close();
    /* a chart that says neither: offered, with why, and left for the shopper — never compared on its own */
    const before = compares().length;
    const neither = await openPressed('size-guide-variants.html?control=aria&chart=neither');
    await quiet(neither.panel);
    let w = await neither.panel.evaluate(() => document.body.dataset.view);
    if (w === 'review') {
      assert.strictEqual(await text(neither.panel, '#review-kind'), 'The retailer’s chart does not specify whether these measurements describe the garment or the body. Fynd will not guess, so this chart cannot be used for garment-to-garment comparison.');
      w = await past(neither.panel, w, '#review-back');
    }
    assert.strictEqual(w, 'measure');
    assert.match(await text(neither.panel, '#measure-text'), /Its words don’t say whether it measures the garment or the body, so Fynd can’t verify what the measurements represent\.$/);
    assert.deepStrictEqual(await neither.panel.$$eval('#charts .fp-kind', (ns) => ns.map((x) => x.dataset.kind)), ['not-stated']);
    assert.strictEqual(compares().length - before, 0, 'nothing compared on its own');
    await neither.close();
  });

  /* the drawer page (size-chart-drawer.html): built as some shops build theirs, Ralph Lauren among them — its sizes a
     plain list of links each named “Select Size: …” (no group labelled “size”), its “Size Chart” a javascript:void(0)
     link in the “Size:” line above them, the chart drawn a moment later into a side drawer that is no dialog, each row
     holding both units with the one not chosen hidden cell by cell */
  const drawerSaw = (shop) => shop.evaluate(() => ({ clicks: window.__clicks.slice(), opened: window.__chartClicks, drawer: Boolean(document.getElementById('drawer')), url: location.pathname + location.search }));
  const DRAWER_VERDICT = 'Illustrative Maison lists body measurements rather than actual garment dimensions, so Fynd can’t verify a garment-to-garment size match here.';
  await test('a Ralph Lauren-style page (sizes a plain list of “Select Size: …” links, “Size Chart” a javascript:void(0) link beside them, the chart drawn into a side drawer that is no dialog): a fresh press says “Opening size chart…”, clicks “Size Chart” once — no size, Add to Bag, header or footer control — reads the drawer’s chart with no other action and compares it, every heading over its own column in the unit shown', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, close } = await openPressed('size-chart-drawer.html', { init: WATCH });
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.ok((await panel.evaluate(() => window.fyndSaid)).includes('Opening size chart…'), 'said while it opened');
    assert.deepStrictEqual(await drawerSaw(shop), { clicks: ['Size Chart'], opened: 1, drawer: true, url: '/shop/size-chart-drawer.html' });
    assert.strictEqual(compares().length - start, 1, 'one comparison, with no second press');
    /* the centimetres shown, each under its own heading — never the hidden inches beside them taken for the next column */
    const sent = compares().slice(-1)[0].body.chart;
    assert.deepStrictEqual([sent.measures, sent.unit], ['finished-garment', 'cm']);
    assert.deepStrictEqual(sent.sizes.map((s) => [s.size, s.measurements.chestWidth, s.measurements.shoulderWidth, s.measurements.bodyLength, s.measurements.sleeveLength]),
      [['S', 53, 45, 64, 81], ['M', 55.5, 47.5, 66, 82.5], ['L', 58, 50, 68, 84], ['XL', 60.5, 52.5, 70, 85.5]]);
    await close();
  });

  await test('the drawer holds a Body Size chart only: opened once and read, and at once the verdict — “Illustrative Maison lists body measurements rather than actual garment dimensions…” — in place of any “open the size chart” step, with Read again offered but never asked for; the chart never offered or compared as the garment’s', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, close } = await openPressed('size-chart-drawer.html?chart=body');
    await view(panel, 'measure');
    await panel.waitForTimeout(600);
    assert.strictEqual((await drawerSaw(shop)).opened, 1);
    assert.strictEqual(await text(panel, '#measure-text'), DRAWER_VERDICT);
    assert.deepStrictEqual([await text(panel, '#measure-title'), await shut(panel, '#measure-opened')], ['Body measurements only', true]);
    assert.ok(!/Open the product’s size chart|Open the page’s/.test(await text(panel, '#v-measure')), 'no step to open a chart already read');
    assert.deepStrictEqual([await panel.isVisible('#measure-reread'), await panel.getAttribute('#measure-reread', 'class')], [true, 'btn btn-secondary'], 'Read again there, never the step asked for');
    assert.deepStrictEqual(await panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => [x.querySelector('.fp-kind').dataset.kind, x.querySelector('input').disabled])), [['body', true]]);
    assert.strictEqual(await panel.isHidden('#use-chart'), true);
    assert.strictEqual(compares().length - start, 0, 'nothing compared');
    await close();
  });

  await test('the drawer laid out as such shops lay theirs (both tabs’ headings together above, the product’s hidden; the product table hidden, the body table shown below, apart from them): both tables read, in their own columns, neither said to be garment or body — so no verdict either way, nothing compared on its own, and Fynd says it can’t tell', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, close } = await openPressed('size-chart-drawer.html?chart=split');
    await quiet(panel);
    let v = await panel.evaluate(() => document.body.dataset.view);
    if (v === 'review') v = await past(panel, v, '#review-back');
    assert.strictEqual(v, 'measure');
    assert.strictEqual((await drawerSaw(shop)).opened, 1);
    assert.deepStrictEqual(await panel.$$eval('#charts .fp-kind', (ns) => ns.map((x) => x.dataset.kind)), ['not-stated', 'not-stated']);
    /* each table's own columns, as their headings name them: the hidden unit never read as a column of its own */
    assert.deepStrictEqual((await panel.$$eval('#charts .fp-option-detail', (ns) => ns.map((x) => x.textContent).filter((t) => /sizes ·/.test(t)))).sort(),
      ['4 sizes · Chest (½), Shoulder (seam to seam), Length (HPS), Sleeve (centre back) · unit not stated', '4 sizes · Chest, Waist, Hip · unit not stated']);
    assert.match(await text(panel, '#measure-text'), /Its words don’t say whether it measures the garment or the body, so Fynd can’t verify what the measurements represent\.$/);
    assert.ok(!/body measurements rather than|Body measurements only/.test(await text(panel, '#v-measure')), 'no verdict for a chart that doesn’t say');
    assert.strictEqual(compares().length - start, 0, 'nothing compared on its own');
    await close();
  });

  await test('on the drawer page, whatever can’t be opened safely fails safe: a second size-guide control beside the sizes (neither clicked), no control at all (the header’s and footer’s never clicked), a drawer that never draws its chart or draws it in a frame of its own (a bounded wait, said), and the page moving to another product or address while it opens — nothing read from it, nothing compared', async () => {
    await signIn({ hoodies: HOODIE });
    const TIMEOUT = 'Fynd opened the page’s “Size Chart”, but no chart appeared in time, so nothing was read from it.';
    for (const [mode, opened, said] of [['two', 0, 'This page has more than one size-chart control, so Fynd didn’t open one itself.'], ['none', 0, null], ['never', 1, TIMEOUT], ['frame', 1, TIMEOUT]]) {
      const start = compares().length;
      const began = Date.now();
      const { shop, panel, close } = await openPressed(`size-chart-drawer.html?chart=${mode}`);
      await view(panel, 'measure');
      assert.ok(Date.now() - began < 10000, `${mode}: the wait is bounded`);
      await panel.waitForTimeout(600);
      const saw = await drawerSaw(shop);
      assert.deepStrictEqual([saw.opened, saw.clicks, saw.url], [opened, opened ? ['Size Chart'] : [], `/shop/size-chart-drawer.html?chart=${mode}`], mode);
      assert.strictEqual(said ? await text(panel, '#measure-opened') : await shut(panel, '#measure-opened'), said || true, mode);
      /* two controls, or none: no control named — the neutral words; a control opened to no chart: named, as the one it opened */
      assert.match(await text(panel, '#measure-text'), ['two', 'none'].includes(mode) ? /^Fynd couldn’t identify an accessible size chart on this product page\./ : /^No size chart found on this page\. This page has “Size Chart”: open it/, mode);
      assert.ok(!/body measurements rather than/.test(await text(panel, '#v-measure')), `${mode}: no verdict without a chart read`);
      assert.strictEqual(compares().length - start, 0, mode);
      await close();
    }
    for (const mode of ['navigate', 'swap']) {
      const start = compares().length;
      const { shop, panel, close } = await openPressed(`size-chart-drawer.html?chart=${mode}`);
      await view(panel, 'problem');
      assert.strictEqual(await text(panel, '#problem-title'), 'This page changed while Fynd opened its size chart', mode);
      await panel.waitForTimeout(600);
      assert.strictEqual((await drawerSaw(shop)).opened, 1, mode);
      assert.strictEqual(await shut(panel, '#v-review'), true, mode);
      assert.strictEqual(compares().length - start, 0, mode);
      await close();
    }
  });

  await test('repeated Check Fit on the drawer page: the same press said again, Read again, and a newer press while the drawer is open click nothing more; with the drawer closed, a newer press opens it once more and reads the chart drawn now (a Body Size chart) — never the one read before, and nothing compared from it', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, tabId, pressId, close } = await openPressed('size-chart-drawer.html?chart=seq');
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.strictEqual(compares().length - start, 1);
    await readAgainBy(panel, () => say(tabId, pressId));
    await quiet(panel);
    await panel.click('#review-reread');
    await quiet(panel);
    await press(tabId);
    await quiet(panel);
    assert.deepStrictEqual(await drawerSaw(shop).then((s) => [s.opened, s.clicks]), [1, ['Size Chart']], 'clicked once while its chart was on the page');
    const compared = compares().length;
    /* the shopper closes the drawer: a newer press opens it again, once, and reads what it draws now */
    await shop.evaluate(() => window.__closeDrawer());
    await readAgainBy(panel, () => press(tabId));
    await view(panel, 'measure');
    await panel.waitForTimeout(600);
    assert.deepStrictEqual(await drawerSaw(shop).then((s) => [s.opened, s.clicks]), [2, ['Size Chart', 'Size Chart']], 'once for that press');
    assert.strictEqual(await text(panel, '#measure-text'), DRAWER_VERDICT, 'the chart drawn now, not the one read before');
    assert.deepStrictEqual(await panel.$$eval('#charts .fp-kind', (ns) => ns.map((x) => x.dataset.kind)), ['body']);
    assert.strictEqual(compares().length - compared, 0, 'nothing compared from it');
    await close();
  });

  /* the Zara-style page (product-measurements-drawer.html): no size listed until “Add” is pressed — the size selector a
     container the page’s own class names “size-selector”, holding only that button — its chart opened by a “Product
     Measurements” button in the actions below it, into a “Product dimensions” drawer (role="dialog") whose line “… The
     garment is measured flat” sits above a picture and a CM / IN switch marked by aria-current, the table in a section
     of its own with its sizes across the top under a “Zone” corner. ?control= the control’s shape, ?chart= the drawer’s */
  const pmSaw = (shop) => shop.evaluate(() => ({ clicks: window.__clicks.slice(), opened: window.__chartClicks, drawer: Boolean(document.getElementById('drawer')), url: location.pathname + location.search }));
  const reviewRows = (panel) => panel.$$eval('#review-table tbody tr', (trs) => trs.map((tr) => [tr.querySelector('th').textContent.trim(), ...Array.from(tr.querySelectorAll('td input')).map((i) => i.value)]));
  const PM_PATH = 'Fynd read this table from the page and kept every value it read. Some of how it is read needs your confirmation: check the points below.';
  /* the review of the Zara-style chart, as Fynd's own reading leaves it: each heading over its own values in the unit the
     switch has on, the garment claim (only in the drawer's header) and the length's and sleeve's methods the shopper's */
  async function pmReview(panel, start) {
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'review');
    assert.strictEqual(await text(panel, '#review-path'), PM_PATH);
    assert.ok(!/AI|can’t make out|layout/.test(await text(panel, '#review-path')), 'no AI reading claimed or blamed');
    assert.strictEqual(await panel.inputValue('#review-unit'), 'in');
    assert.deepStrictEqual(await reviewRows(panel), [['S', '21.3', '26', '24.4', '18.5'], ['M', '22', '26.8', '24.8', '19.3'], ['L', '22.8', '27.6', '25.2', '20.1'], ['XL', '23.6', '28.3', '25.6', '20.9']]);
    assert.deepStrictEqual(await panel.$$eval('#review-table thead .fp-col-head > span:first-child', (ns) => ns.map((n) => n.textContent)), ['Chest', 'Front length', 'Sleeve length', 'Back width']);
    assert.strictEqual(await text(panel, '#review-kind'), 'Text near this table says it gives the garment’s own measurements; the chart itself doesn’t say.');
    assert.strictEqual(await panel.isHidden('#review-confirm-row'), false);
    assert.strictEqual(await panel.isChecked('#review-confirm'), false, 'never confirmed for the shopper');
    const problems = (await texts(panel, '#review-problems li')).join(' | ');
    assert.match(problems, /Confirm these are the garment’s own measurements/);
    assert.match(problems, /Choose how the chart measures the body length/);
    assert.match(problems, /Choose how the chart measures the sleeve length/);
    assert.ok(!/does not specify whether these measurements describe the garment or the body/.test(problems));
    assert.ok(!(await texts(panel, '#review-check-list li')).some((t) => /couldn’t read part of this chart reliably/.test(t)), 'no AI fallback note');
    assert.strictEqual(await panel.isDisabled('#compare'), true, 'not compared before the shopper confirms');
    assert.strictEqual(compares().length - start, 0, 'nothing compared on its own');
  }
  await test('a Zara-style page (no size listed until “Add”; “Product Measurements” below the size selector; the chart in a “Product dimensions” drawer, sizes across the top under “Zone”, the unit on its own CM / IN switch): one fresh press says “Opening size chart…”, clicks “Product Measurements” once — never Add, a size, the header’s or footer’s controls — reads the chart and goes straight to its review with no Read again: every value kept under its own heading in inches, and the panel says Fynd read it and that some of it needs the shopper’s confirmation (the garment claim only in the drawer’s header, no method for the length or sleeve); nothing compared on its own, and Read again clicks nothing more', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const ai = aiHits().length;
    const { shop, panel, close } = await openPressed('product-measurements-drawer.html', { init: WATCH });
    await quiet(panel);
    assert.ok((await panel.evaluate(() => window.fyndSaid)).includes('Opening size chart…'), 'said while it opened');
    assert.deepStrictEqual(await pmSaw(shop), { clicks: ['Product Measurements'], opened: 1, drawer: true, url: '/shop/product-measurements-drawer.html' });
    await pmReview(panel, start);
    /* a layout the AI-assisted reading never takes (sizes across the top): the table's text is never sent */
    assert.strictEqual(aiHits().length - ai, 0, 'no AI request');
    /* once a press: reading the page again opens nothing more */
    await readAgainBy(panel, () => panel.click('#review-reread'));
    await quiet(panel);
    assert.deepStrictEqual(await pmSaw(shop).then((x) => [x.opened, x.clicks]), [1, ['Product Measurements']]);
    assert.strictEqual(compares().length - start, 0);
    await close();
  });

  await test('the Zara-style chart chosen again with “Use this chart”: the same review, the same words — Fynd’s own reading kept, the shopper’s confirmation still asked — never an AI reading said to fail on its layout, and no AI request', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const ai = aiHits().length;
    const { panel, close } = await openPressed('product-measurements-drawer.html');
    await quiet(panel);
    await past(panel, 'review', '#review-back');
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'measure');
    assert.deepStrictEqual(await panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => [x.querySelector('.fp-kind').dataset.kind, x.querySelector('.fp-option-detail').textContent, x.querySelector('input').disabled])),
      [['finished-garment', '4 sizes · Chest, Front length, Sleeve length, Back width · inches · in the open size guide', false]]);
    await past(panel, 'measure', '#use-chart');
    await quiet(panel);
    await pmReview(panel, start);
    assert.ok(!/AI/.test(await text(panel, '#v-review')), 'nothing in the review about an AI reading');
    assert.strictEqual(aiHits().length - ai, 0, 'no AI request');
    await close();
  });

  await test('the same page’s control in other shapes — “Garment measurements”, its words in nested spans in any case (“PRODUCT measurements”), an icon named only by aria-label “product measurements” — each opened once by a fresh press and its chart read, nothing else pressed', async () => {
    await signIn({ hoodies: HOODIE });
    for (const [mode, words] of [['garment', 'Garment measurements'], ['nested', 'PRODUCT measurements'], ['aria', 'product measurements']]) {
      const { shop, panel, close } = await openPressed(`product-measurements-drawer.html?control=${mode}`);
      await quiet(panel);
      assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'review', mode);
      assert.deepStrictEqual(await pmSaw(shop).then((x) => [x.opened, x.clicks]), [1, [words]], mode);
      assert.strictEqual((await reviewRows(panel)).length, 4, mode);
      assert.strictEqual(await text(panel, '#review-path'), PM_PATH, mode);
      await close();
    }
  });

  await test('the Zara-style drawer when its chart’s own caption and headings say everything (garment measurements, in cm, each method): one fresh press opens it, reads it and compares it on its own — no Read again, one comparison, every value under its own heading', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { shop, panel, close } = await openPressed('product-measurements-drawer.html?chart=own');
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.deepStrictEqual(await pmSaw(shop).then((x) => [x.opened, x.clicks]), [1, ['Product Measurements']]);
    assert.strictEqual(compares().length - start, 1, 'one comparison, with no second press');
    const sent = compares().slice(-1)[0].body.chart;
    assert.deepStrictEqual([sent.measures, sent.unit], ['finished-garment', 'cm']);
    assert.deepStrictEqual(sent.sizes.map((s) => [s.size, s.measurements.chestWidth, s.measurements.shoulderWidth, s.measurements.bodyLength, s.measurements.sleeveLength]),
      [['S', 53, 45, 64, 81], ['M', 55.5, 47.5, 66, 82.5], ['L', 58, 50, 68, 84], ['XL', 60.5, 52.5, 70, 85.5]]);
    await close();
  });

  await test('on the Zara-style page, whatever can’t be opened safely fails safe: two measurement controls beside the sizes (neither clicked), “Product Measurements” a link to another page (never followed), only unrelated measurements beside the sizes (the size chart’s words only in the description and the footer: nothing clicked), a drawer that never draws its chart or draws it in a frame of its own (clicked once, a bounded wait, said) — nothing compared', async () => {
    await signIn({ hoodies: HOODIE });
    const TIMEOUT = 'Fynd opened the page’s “Product Measurements”, but no chart appeared in time, so nothing was read from it.';
    for (const [q, opened, said] of [
      ['control=two', 0, 'This page has more than one size-chart control, so Fynd didn’t open one itself.'],
      ['control=away', 0, 'Fynd didn’t open the page’s “Product Measurements” itself: it would leave this page or send a form.'],
      ['control=unrelated', 0, null],
      ['chart=never', 1, TIMEOUT],
      ['chart=frame', 1, TIMEOUT]]) {
      const start = compares().length;
      const began = Date.now();
      const { shop, panel, close } = await openPressed(`product-measurements-drawer.html?${q}`);
      await view(panel, 'measure');
      assert.ok(Date.now() - began < 10000, `${q}: the wait is bounded`);
      await panel.waitForTimeout(600);
      const saw = await pmSaw(shop);
      assert.deepStrictEqual([saw.opened, saw.clicks, saw.url], [opened, opened ? ['Product Measurements'] : [], `/shop/product-measurements-drawer.html?${q}`], q);
      assert.strictEqual(said ? await text(panel, '#measure-opened') : await shut(panel, '#measure-opened'), said || true, q);
      if (q === 'control=unrelated') assert.match(await text(panel, '#measure-text'), /^Fynd couldn’t identify an accessible size chart on this product page\./, q);
      assert.ok(!/Garment measurements|Packaging measurements/.test(await text(panel, '#measure-title')), `${q}: no unrelated or footer control named as the step`);
      assert.strictEqual(compares().length - start, 0, q);
      await close();
    }
  });

  await test('the real-Chrome suite’s tee page (its “Size guide” built only when opened): a fresh press opens it once and reads both its tables — the product table offered, the body table never choosable', async () => {
    const { shop, panel, close } = await openPressed('real/tee.html');
    let v = await settle(panel);
    if (v === 'review') v = await past(panel, v, '#review-back');
    assert.strictEqual(v, 'measure');
    assert.strictEqual(await shop.evaluate(() => document.getElementById('guide').open), true);
    assert.strictEqual(await text(panel, '#measure-opened'), 'Fynd opened the page’s “Size guide” and read it.');
    const options = await panel.$$eval('#charts .fp-option', (ns) => ns.map((x) => ({ kind: x.querySelector('.fp-kind').dataset.kind, disabled: x.querySelector('input').disabled, checked: x.querySelector('input').checked })));
    assert.deepStrictEqual(options.map((o) => o.kind).sort(), ['body', 'finished-garment']);
    assert.ok(options.every((o) => (o.kind === 'body') === o.disabled), JSON.stringify(options));
    await close();
  });

  await test('a press of Fynd’s on-page button made on another page than the one now read (its page key not this page’s): the product is read and shown as ever, nothing compared on its own, Compare the shopper’s — a stale press bypasses nothing', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { panel, close } = await openPressed('variants-hoodie.html', { page: '00000000' });
    await quiet(panel);
    assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'review', 'read, not compared');
    assert.strictEqual(compares().length - start, 0, 'nothing compared for a press made on another page');
    assert.deepStrictEqual([await panel.isHidden('#confirm-product'), await panel.isVisible('#compare')], [true, true]);
    await close();
  });

  await test('Settings & Store Access: collapsed by default; on the first run, with auto-show off, opened by itself once — never again after, and opening it asks Chrome for nothing; it holds Send to Find Fit, UNIQLO’s button and auto-show', async () => {
    const { panel, close } = await open('variants-hoodie.html');
    await settle(panel);
    /* as on a first run: the UI-only mark cleared (the worker's fyndAutoShow is a separate key, never touched here) */
    await panel.evaluate(() => chrome.storage.local.remove('fyndSettingsShown'));
    await panel.evaluate(() => { window.fyndAsks = 0; const r = chrome.permissions.request; chrome.permissions.request = (...a) => { window.fyndAsks += 1; return r.apply(chrome.permissions, a); }; });
    await panel.reload();
    await settle(panel);
    await panel.waitForFunction(() => document.getElementById('settings').open, null, { timeout: 5000 });
    assert.strictEqual(await panel.evaluate(() => chrome.storage.local.get(['fyndSettingsShown', 'fyndAutoShow'])).then((x) => JSON.stringify(x)), JSON.stringify({ fyndSettingsShown: true }), 'the UI mark only');
    assert.strictEqual(await text(panel, '#settings-summary'), 'Settings & Store Access');
    assert.deepStrictEqual(await panel.evaluate(() => ['findfit', 'pagebutton', 'autoshow'].map((id) => document.getElementById('settings').contains(document.getElementById(id)))), [true, true, true]);
    assert.strictEqual(await panel.isVisible('#autoshow-toggle'), true);
    if (process.env.FYND_SHOTS) await panel.screenshot({ path: path.join(process.env.FYND_SHOTS, 'panel-settings-first-run.png'), fullPage: true });
    /* closed and opened by the shopper */
    await panel.click('#settings-summary');
    assert.strictEqual(await panel.isVisible('#autoshow-toggle'), false);
    await panel.click('#settings-summary');
    assert.strictEqual(await panel.isVisible('#autoshow-toggle'), true);
    /* the next time: collapsed, still off */
    await panel.reload();
    await settle(panel);
    await panel.waitForTimeout(600);
    assert.strictEqual(await panel.evaluate(() => document.getElementById('settings').open), false, 'never forced open again');
    assert.strictEqual(await panel.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] })), false, 'nothing asked for');
    await close();
  });

  section('garment families: footwear, bottoms and outerwear (fixture pages)');

  /* a pair of jeans kept in this browser, measured by the form's own lower-body methods (invented numbers) */
  const JEANS_KEPT = { favorite: 'perfect', anchor: { brand: 'Kept Denim', size: '32', measurements: { unit: 'in', waistWidth: 16, hipWidth: 21, inseam: 31 } } };
  const keepPair = (panel, type, garment) => panel.evaluate(({ type, garment }) => window.FyndReferences.save(chrome.storage.local, type, garment).then((r) => r.ok), { type, garment });
  const shown = (panel, sel) => panel.evaluate((q) => { const n = document.querySelector(q); return Boolean(n && n.getClientRects().length); }, sel);

  await test('footwear: one clean card — “Footwear isn’t supported — Fynd compares clothing measurements only.” — no kind menu, no chart, no manual measurements, no garment and no Compare; nothing reaches Fynd’s comparison', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { panel, close } = await open('footwear-sneakers.html');
    await view(panel, 'unsupported');
    assert.strictEqual(await text(panel, '#p-unsupported-title'), 'Footwear isn’t supported — Fynd compares clothing measurements only.');
    assert.strictEqual(await shut(panel, '#p-unsupported-text'), true);
    assert.strictEqual(await text(panel, '#p-kind-tag'), 'Footwear · Unsupported');
    for (const sel of ['#p-type', '#p-type-badge', '#manual-entry', '#compare', '#v-reference', '#v-measure', '#v-review', '#v-baseline']) assert.strictEqual(await shown(panel, sel), false, sel);
    /* locked: a kind forced through the hidden menu, the product form and a Compare forced on screen change nothing */
    await panel.evaluate(() => { const s = document.getElementById('p-type'); s.disabled = false; s.value = 'hoodies'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await panel.evaluate(() => { document.getElementById('p-type').value = 'jeans'; document.getElementById('product-form').requestSubmit(); });
    await panel.evaluate(() => { const r = document.getElementById('v-reference'); r.hidden = false; const b = document.getElementById('compare'); b.hidden = false; b.disabled = false; b.click(); });
    await panel.waitForTimeout(900);
    assert.deepStrictEqual([await panel.inputValue('#p-type'), await text(panel, '#p-unsupported-title'), await shown(panel, '#p-type-badge')], ['', 'Footwear isn’t supported — Fynd compares clothing measurements only.', false], 'still footwear, no kind held');
    assert.strictEqual(compares().length - start, 0, 'nothing compared');
    await close();
  });

  await test('jeans with only a hoodie saved: the chart read as a pair’s own measurements (waist, hips, inseam, front rise; a leg opening Fynd doesn’t compare left unread); the hoodie listed but never chosen, and the panel says a lower-body reference is needed — the editor opened for a pair, with a pair’s fields', async () => {
    await signIn({ hoodies: HOODIE });
    const start = compares().length;
    const { panel, close } = await open('jeans-garment.html');
    await view(panel, 'review');
    assert.strictEqual(await text(panel, '#p-type-badge-text'), 'Jeans');
    assert.deepStrictEqual(await panel.$$eval('select[data-role="dim"]', (ns) => ns.map((s) => s.value)), ['waistWidth', 'hipWidth', 'inseam', 'frontRise', '']);
    assert.deepStrictEqual(await panel.$$eval('select[data-role="method"]', (ns) => ns.map((s) => s.value)), ['flat-waistband-width', 'flat-hip-width', 'crotch-seam-to-hem', 'crotch-seam-to-front-waistband']);
    await panel.waitForSelector('#references li[data-key="profile:hoodies"]');
    assert.deepStrictEqual(await panel.$eval('#references li[data-key="profile:hoodies"]', (li) => [li.dataset.compatible, li.querySelector('input').disabled, li.querySelector('input').checked]), ['false', true, false]);
    assert.match(await text(panel, '#references li[data-key="profile:hoodies"] .fp-option-status'), /^Can’t be compared with jeans: it is a top/);
    assert.match(await panel.$$eval('#reference-problems li', (ns) => ns.map((n) => n.textContent).join(' ')), /^Comparing jeans needs a lower-body reference garment: add jeans, pants, sweatpants or shorts you own, measured laid flat\. A top can’t stand in for it\.$/);
    assert.strictEqual(await panel.isDisabled('#compare'), true);
    assert.strictEqual(await text(panel, '#ref-summary-text'), 'No lower-body reference garment yet');
    /* the editor, opened by itself for a pair: jeans, with a pair's fields, and no sleeves to ask about */
    await panel.waitForSelector('#ref-editor:not([hidden])');
    assert.strictEqual(await panel.inputValue('#ref-type'), 'jeans');
    assert.deepStrictEqual(await panel.$$eval('#ref-measures input', (ns) => ns.map((n) => n.dataset.dim)), ['waistWidth', 'hipWidth', 'inseam', 'frontRise', 'thighWidth', 'outseam']);
    assert.strictEqual(await shut(panel, '#ref-construction'), true);
    assert.strictEqual(compares().length - start, 0, 'nothing compared with the hoodie');
    await close();
  });

  await test('jeans beside a pair saved in this browser: listed first and chosen, the hoodie on the profile listed after and never chosen; compared on waist, hips and inseam — every size beside the pair in its real differences, and no size ranked, marked Best Fit or recommended, because no lower-body tolerance is set; the engine says which', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('jeans-garment.html');
    await view(panel, 'review');
    assert.strictEqual(await keepPair(panel, 'jeans', JEANS_KEPT), true);
    await panel.click('#review-reread');
    await view(panel, 'review');
    await showGarments(panel);
    await panel.waitForSelector('#references li[data-source="guest"]');
    const order = await panel.$$eval('#references li', (ns) => ns.map((li) => [li.dataset.source, li.dataset.compatible, li.querySelector('input').checked]));
    assert.deepStrictEqual(order, [['guest', 'true', true], ['profile', 'false', false]]);
    const answered = panel.waitForResponse((r) => /compare=1&candidate=1/.test(r.url()) && r.request().method() === 'POST');
    await panel.waitForFunction(() => !document.getElementById('compare').disabled, null, { timeout: 8000 });
    await panel.click('#compare');
    const data = await (await answered).json();
    await view(panel, 'results');
    const sent = compares().slice(-1)[0].body;
    assert.deepStrictEqual([sent.chart.type, sent.chart.measures, sent.reference.type, Object.keys(sent.chart.sizes[0].measurements).sort()], ['jeans', 'finished-garment', 'jeans', ['frontRise', 'hipWidth', 'inseam', 'waistWidth']]);
    assert.deepStrictEqual([data.decision.outcome, data.decision.reasons.map((r) => r.code), data.decision.reasons[0].dims], ['INSUFFICIENT_DATA', ['tolerance-not-established'], ['waistWidth', 'hipWidth', 'inseam']]);
    assert.ok(data.comparison.sizes.every((x) => x.score === null && x.rank === undefined), 'nothing ranked');
    assert.strictEqual(await text(panel, '#result-title'), 'Each size beside your garment — no size recommended yet');
    assert.deepStrictEqual([await shut(panel, '#result-size'), await shut(panel, '#p-recommended')], [true, true]);
    assert.ok((await pills(panel)).every((p) => p.button && !p.best && p.pressed === 'false'), 'no Best Fit, nothing chosen for the shopper');
    await panel.click('#p-sizes button[data-size="32"]');
    const d32 = await detail(panel);
    assert.deepStrictEqual(d32.dims.map((x) => [x.dim, x.words, x.within]), [['waistWidth', 'Waist: the same as your reference', 'unknown'], ['hipWidth', 'Hips: the same as your reference', 'unknown'], ['inseam', 'Inseam: 1 in longer', 'unknown']]);
    assert.ok(d32.dims.every((x) => !/similar/i.test(x.fit || '')), 'no tolerance word the engine didn’t give');
    assert.deepStrictEqual(d32.notes, [], 'no rank, no verdict');
    assert.deepStrictEqual(await panel.$$eval('#result-table tbody tr td:last-child', (ns) => ns.map((n) => n.textContent)), ['—', '—', '—']);
    await panel.setViewportSize({ width: 320, height: 800 });
    assert.ok(await noSideways(panel), 'no sideways scroll at 320px');
    await panel.setViewportSize({ width: 420, height: 900 });
    await keepPair(panel, 'jeans', null).catch(() => {});
    await panel.evaluate(() => chrome.storage.local.remove('fyndGuestGarments'));
    await close();
  });

  await test('a jacket beside the saved hoodie: compared garment to garment by the tops’ own rule and bands (outerwear may stand on any top), the size as the engine decides it, and one line on layering — words only, the same numbers as the hoodie’s own page', async () => {
    await signIn({ hoodies: HOODIE });
    const { panel, close } = await open('jacket-garment.html');
    await view(panel, 'review');
    assert.strictEqual(await text(panel, '#p-type-badge-text'), 'Outerwear');
    const answered = panel.waitForResponse((r) => /compare=1&candidate=1/.test(r.url()) && r.request().method() === 'POST');
    await toResults(panel);
    const data = await (await answered).json();
    await view(panel, 'results');
    assert.strictEqual(await text(panel, '#result-size'), 'L');
    assert.strictEqual(data.comparison.layering, 'Comparing a jacket against your hoodie baseline — allow extra room for layering.');
    assert.strictEqual(await text(panel, '#result-messages .fp-layering'), 'Comparing a jacket against your hoodie baseline — allow extra room for layering.');
    await close();
    /* the hoodie's own page, the same numbers: the same decision, scores and ranks — the note changed nothing — and no note */
    const hoodie = await open('variants-hoodie.html');
    await toReview(hoodie.panel);
    const answeredHoodie = hoodie.panel.waitForResponse((r) => /compare=1&candidate=1/.test(r.url()) && r.request().method() === 'POST');
    await toResults(hoodie.panel);
    const own = await (await answeredHoodie).json();
    await view(hoodie.panel, 'results');
    assert.deepStrictEqual([data.decision.outcome, data.decision.size], [own.decision.outcome, own.decision.size]);
    assert.deepStrictEqual(data.comparison.sizes.map((x) => [x.size, x.score, x.rank]), own.comparison.sizes.map((x) => [x.size, x.score, x.rank]));
    assert.strictEqual(own.comparison.layering, null);
    assert.strictEqual(await hoodie.panel.$('#result-messages .fp-layering'), null);
    await hoodie.close();
  });

  await context.close();

  section('the extension as shipped');

  await test('without a toolbar press, the panel reads nothing — it says to click Fynd, and keeps the technical detail', async () => {
    const shipped = await launch(copy(API, false));
    const shop = await shipped.context.newPage();
    await shop.goto(`${SHOP}/shop/variants-hoodie.html`);
    const panel = await shipped.context.newPage();
    await panel.goto(`chrome-extension://${shipped.id}/sidepanel.html`);
    const tabId = await panel.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u || !t.url) || {}).id))), shop.url());
    await panel.goto(`chrome-extension://${shipped.id}/sidepanel.html?tab=${tabId}`);
    await view(panel, 'problem');
    assert.strictEqual(await text(panel, '#problem-title'), 'Click Fynd to read this page');
    assert.match(await text(panel, '#problem-diag'), /"kind": "no-access"/);
    await shipped.context.close();
  });

  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})();
