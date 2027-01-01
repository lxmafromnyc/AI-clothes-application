#!/usr/bin/env node
/* =========================================================
   Fynd — the on-page "Check Fit with Fynd" button on UNIQLO, in Chromium

     node scripts/test-onpage-button.js

   The extension's own background.js and onpage.js in Playwright's headless
   Chromium. The pages are invented FIXTURES (scripts/fixtures/extension-panel/,
   scripts/fixtures/fit-panel/) answered by Playwright in place of
   https://www.uniqlo.com and https://www.zara.com, so the addresses are the
   real shops' and the content is not: nothing reaches either shop, and passing
   here says nothing about UNIQLO's real pages. Fynd's own handlers
   (/api/fit-profile, /api/size-recommendation) answer on this machine, and
   every comparison is counted where they receive it.

   Two launches:
     not allowed   the manifest as shipped: UNIQLO only an optional permission,
                   never given (Chrome's own prompt can't be answered here).
                   Nothing is registered and no button appears; the panel only
                   offers the button, beside a page it takes for UNIQLO's.
     allowed       a copy that holds the permission from install, standing in
                   for the shopper having allowed it: the worker registers the
                   button for UNIQLO; it appears once on a product page, never
                   elsewhere; a real click on it (Playwright's input is the
                   browser's own, trusted) opens the Fit panel for that tab, and
                   the panel reads that product and compares as on a toolbar
                   press.

   Granting and taking back the permission itself is test-extension's (the
   worker's wiring, Chrome stubbed): headless Chromium can't answer its prompt.

   The worker-restart race, in Chromium: what is real and what stands in.
     real      the extension's worker, panel and button script; Chrome's own
               permission change (chrome://extensions' API); the worker
               stopped by Chrome (DevTools' ServiceWorker.stopAllWorkers, as
               Chrome stops an idle one) and started again by the click; the
               click itself (Playwright's input, trusted); sidePanel.open in
               it; what the panel then shows; every request the panel makes,
               counted here (a read announces itself: candidate_started).
     stands in a page that missed being told access went: its button is put
               back by calling the button script's own on() in its own
               world (DevTools' Runtime.evaluate), since Chrome gives a test
               no way to make one tab miss a message; "back into view" is a
               visibilitychange event dispatched in the page (headless tabs
               don't change visibility); an earlier press, and the toolbar's
               press, are records written as background.js writes them, since
               no automation here can click the toolbar (the real toolbar
               click is test-fit-panel-real-chrome's, in CI).
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AUTH_SECRET = 'onpage-button-secret-of-sufficient-length';
delete process.env.ALLOWED_ORIGIN;
delete process.env.RESEND_API_KEY;
delete process.env.POSTMARK_SERVER_TOKEN;
const quiet = !process.env.SHOW_LOGS;
['log', 'warn', 'error'].forEach((level) => { const o = console[level]; console[level] = (...a) => { if (!quiet || (level === 'log' && /^(\s{2}(ok|FAIL)|\n|\d+ passed|Chromium)/.test(String(a[0])))) o(...a); }; });

const REPO = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); } catch (err) { chromium = null; }

const HANDLERS = {
  '/api/fit-profile': require('../api/fit-profile'),
  '/api/size-recommendation': require('../api/size-recommendation')
};

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}`); }
}
const section = (s) => console.log(`\n${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- this machine's Fynd API: every request counted where it is received ---------- */
const hits = [];
let holdNextCompare = 0;
/* the panel's anonymous counters: a read of a page announces itself (candidate_started) */
const metricHits = [];
function serve() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const handler = HANDLERS[u.pathname];
    if (!handler) { res.writeHead(404); return res.end(); }
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.fyndReply = payload; if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
    const raw = req.method === 'POST' ? await new Promise((r) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => r(d)); }) : '';
    if (raw) { try { req.body = JSON.parse(raw); } catch (err) { req.body = raw; } }
    req.query = Object.fromEntries(u.searchParams);
    const hit = { method: req.method, path: u.pathname + u.search, origin: req.headers.origin || null, body: req.body || null, status: null };
    if (u.search !== '?metrics=1' && req.method !== 'OPTIONS') hits.push(hit);
    /* the next comparison answered late (holdNextCompare): an earlier product's answer arriving after a newer click */
    if (holdNextCompare && req.method === 'POST' && u.search.includes('compare=1')) { const ms = holdNextCompare; holdNextCompare = 0; hit.held = ms; await sleep(ms); }
    if (u.search === '?metrics=1' && req.method === 'POST') metricHits.push(hit);
    try { await handler(req, res); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    if (!res.writableEnded) res.end();
    hit.status = res.statusCode;
    /* the handler's own answer, as sent: the panel's result is checked against it */
    hit.reply = res.fyndReply || null;
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const compares = () => hits.filter((h) => h.method === 'POST' && h.path === '/api/size-recommendation?compare=1&candidate=1');
const readsStarted = () => metricHits.filter((h) => JSON.stringify(h.body || '').includes('candidate_started')).length;

/* ---------- the shops' addresses, answered with invented fixture pages ---------- */
const FIXTURE = (rel) => fs.readFileSync(path.join(__dirname, 'fixtures', rel), 'utf8');
const PRODUCT = 'https://www.uniqlo.com/us/en/products/E475378-000/00';
const BODY_ONLY = 'https://www.uniqlo.com/us/en/products/E475377-000/00';
const CATEGORY = 'https://www.uniqlo.com/us/en/spl/men';
const OTHER_SHOP = 'https://www.zara.com/us/en/basic-relaxed-fit-hoodie-p00761350.html';
/* The live blocker's product: UNIQLO's own Size Guide drawer as CAPTURED (E471808's Product Size view, byte-checked by
   test-uniqlo-capture: the same headings as E491119's live table — Length (back), Shoulder width (seam to seam), Chest,
   Sleeve Length (center back) — and IN selected), under INVENTED structured data naming the live product, "Sweat
   Half-Zip Pullover". The drawer's values are E471808's, not E491119's; what is tested is the panel's way through. */
const HALF_ZIP = 'https://www.uniqlo.com/us/en/products/E491119-000/00';
const CAPTURED_DRAWER = (() => { const page = FIXTURE('fit-panel/shop/uniqlo-product-size-modal.html'); return page.slice(page.indexOf('<!-- captured drawer begins -->'), page.indexOf('<!-- captured drawer ends -->')); })();
const HALF_ZIP_LD = { '@context': 'https://schema.org', '@type': 'ProductGroup', name: 'Sweat Half-Zip Pullover', brand: { '@type': 'Brand', name: 'UNIQLO' }, productGroupID: 'E491119-000',
  hasVariant: ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL'].map((size) => ({ '@type': 'Product', size, sku: `491119-09-${size}`, offers: { '@type': 'Offer', availability: 'https://schema.org/InStock' } })) };
/* The live product "Cashmere Quarter-Zip Sweater" (E474146): UNIQLO's CAPTURED drawers again — its Product Size view
   (E471808's, as above) and its Body Size view (uniqlo-body-size-modal.html, byte-checked by test-uniqlo-capture) — under
   INVENTED structured data giving the live product's name and code. The values are E471808's, not E474146's. */
const CASHMERE = 'https://www.uniqlo.com/us/en/products/E474146-000/00';
const CASHMERE_BODY = 'https://www.uniqlo.com/us/en/products/E474146-000/01';
/* a name that names no kind, knit or otherwise (INVENTED page around the same captured drawer) */
const AMBIGUOUS = 'https://www.uniqlo.com/us/en/products/E499999-000/00';
const CAPTURED_BODY_DRAWER = (() => { const page = FIXTURE('fit-panel/shop/uniqlo-body-size-modal.html'); return page.slice(page.indexOf('<!-- captured drawer begins -->'), page.indexOf('<!-- captured drawer ends -->')); })();
const cashmerePage = (drawer) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Women Cashmere Quarter-Zip Sweater | UNIQLO US</title><script type="application/ld+json">${JSON.stringify(Object.assign({}, HALF_ZIP_LD, { name: 'Cashmere Quarter-Zip Sweater', productGroupID: 'E474146-000' }))}</script></head><body><main><!-- FIXTURE: invented page around a captured UNIQLO drawer --><h1>Cashmere Quarter-Zip Sweater</h1>${drawer}</main></body></html>`;
/* The live KAWS read (scripts/fixtures/extension-panel/uniqlo-e493507-live-collect.json: collect.js's output at
   https://www.uniqlo.com/us/en/products/E493507-000/00): its Product Size table set, cell for cell, in place of the table
   in UNIQLO's CAPTURED drawer above (the statement, the Product Size / Body Size switch and the CM / IN radios around it
   are that drawer's own), under structured data giving the live product's name and code. The page is a RECONSTRUCTION
   for the panel to read; the table's words are the live read's. */
const KAWS = 'https://www.uniqlo.com/us/en/products/E493507-000/00';
const KAWS_LIVE = JSON.parse(FIXTURE('extension-panel/uniqlo-e493507-live-collect.json')).product;
const kawsPage = () => {
  const t = KAWS_LIVE.tables.find((x) => x.rows.length > 2);
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const table = `<table class="size-chart"><tbody>${t.rows.map((row, i) => `<tr>${row.map((cell) => (i === 0 ? `<th>${esc(cell)}</th>` : `<td>${esc(cell)}</td>`)).join('')}</tr>`).join('')}</tbody></table>`;
  const drawer = CAPTURED_DRAWER.replace(/<table class="size-chart">[\s\S]*?<\/table>/, table);
  if (drawer === CAPTURED_DRAWER) throw new Error('the captured drawer has no size-chart table to replace');
  const ld = Object.assign({}, HALF_ZIP_LD, { name: KAWS_LIVE.product.name, productGroupID: KAWS_LIVE.product.code, hasVariant: KAWS_LIVE.product.sizes.map((size) => ({ '@type': 'Product', size, sku: `493507-07-${size}`, offers: { '@type': 'Offer', availability: 'https://schema.org/InStock' } })) });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${KAWS_LIVE.title}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><main><!-- FIXTURE: reconstructed page around a captured UNIQLO drawer, its table from the live E493507 read --><h1>${KAWS_LIVE.product.name}</h1>${drawer}</main></body></html>`;
};
/* The live E450544 read (scripts/fixtures/extension-panel/uniqlo-e450544-live-collect.json: collect.js's output at
   https://www.uniqlo.com/us/en/products/E450544-000/00, "Cashmere Turtleneck Sweater", 2026-12-30): its Product Size
   table — headed "Body length back" — set cell for cell in UNIQLO's CAPTURED drawer, as for KAWS above. A
   RECONSTRUCTION; the table's words are the live read's. */
const TURTLENECK = 'https://www.uniqlo.com/us/en/products/E450544-000/00';
const TURTLENECK_LIVE = JSON.parse(FIXTURE('extension-panel/uniqlo-e450544-live-collect.json')).product;
const turtleneckPage = () => {
  const t = TURTLENECK_LIVE.tables.find((x) => x.rows.length > 3);
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const table = `<table class="size-chart"><tbody>${t.rows.map((row, i) => `<tr>${row.map((cell) => (i === 0 ? `<th>${esc(cell)}</th>` : `<td>${esc(cell)}</td>`)).join('')}</tr>`).join('')}</tbody></table>`;
  const drawer = CAPTURED_DRAWER.replace(/<table class="size-chart">[\s\S]*?<\/table>/, table);
  const ld = Object.assign({}, HALF_ZIP_LD, { name: TURTLENECK_LIVE.product.name, productGroupID: TURTLENECK_LIVE.product.code, hasVariant: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'].map((size) => ({ '@type': 'Product', size, sku: `450544-03-${size}`, offers: { '@type': 'Offer', availability: 'https://schema.org/InStock' } })) });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${TURTLENECK_LIVE.title}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><main><!-- FIXTURE: reconstructed page around a captured UNIQLO drawer, its table from the live E450544 read --><h1>${TURTLENECK_LIVE.product.name}</h1>${drawer}</main></body></html>`;
};
/* a jacket and a pair of pants (INVENTED names and codes, around the same captured drawer) */
const PARKA = 'https://www.uniqlo.com/us/en/products/E499997-000/00';
const PANTS = 'https://www.uniqlo.com/us/en/products/E499996-000/00';
/* a coat, shorts (sweat shorts: "sweat" and still no sweatshirt) and a skirt (INVENTED, the same captured drawer) */
const COAT = 'https://www.uniqlo.com/us/en/products/E499995-000/00';
const SHORTS = 'https://www.uniqlo.com/us/en/products/E499994-000/00';
const SKIRT = 'https://www.uniqlo.com/us/en/products/E499993-000/00';
const PAGES = {
  [KAWS]: kawsPage(),
  [TURTLENECK]: turtleneckPage(),
  [PARKA]: cashmerePage(CAPTURED_DRAWER).split('Cashmere Quarter-Zip Sweater').join('Blocktech Hooded Parka').split('E474146-000').join('E499997-000'),
  [PANTS]: cashmerePage(CAPTURED_DRAWER).split('Cashmere Quarter-Zip Sweater').join('Smart Ankle Pants').split('E474146-000').join('E499996-000'),
  [COAT]: cashmerePage(CAPTURED_DRAWER).split('Cashmere Quarter-Zip Sweater').join('Wool Blend Chester Coat').split('E474146-000').join('E499995-000'),
  [SHORTS]: cashmerePage(CAPTURED_DRAWER).split('Cashmere Quarter-Zip Sweater').join('Sweat Shorts').split('E474146-000').join('E499994-000'),
  [SKIRT]: cashmerePage(CAPTURED_DRAWER).split('Cashmere Quarter-Zip Sweater').join('Pleated Skirt').split('E474146-000').join('E499993-000'),
  [CASHMERE]: cashmerePage(CAPTURED_DRAWER),
  [CASHMERE_BODY]: cashmerePage(CAPTURED_BODY_DRAWER),
  [AMBIGUOUS]: cashmerePage(CAPTURED_DRAWER).split('Cashmere Quarter-Zip Sweater').join('Half-Zip Pullover').split('E474146-000').join('E499999-000'),
  [HALF_ZIP]: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Unisex Sweat Half-Zip Pullover | UNIQLO US</title><script type="application/ld+json">${JSON.stringify(HALF_ZIP_LD)}</script></head><body><main><!-- FIXTURE: invented page around a captured UNIQLO drawer --><h1>Sweat Half-Zip Pullover</h1>${CAPTURED_DRAWER}</main></body></html>`,
  [PRODUCT]: FIXTURE('extension-panel/variants-hoodie.html'),
  [BODY_ONLY]: FIXTURE('fit-panel/body-chart.html'),
  [CATEGORY]: '<!doctype html><title>FIXTURE category</title><p>FIXTURE — invented for Fynd’s tests: a page that is no product.</p>',
  [OTHER_SHOP]: FIXTURE('extension-panel/variants-hoodie.html')
};
async function answerShops(context) {
  const page = (route) => {
    const u = new URL(route.request().url());
    const body = PAGES[`${u.origin}${u.pathname}`];
    return body ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body }) : route.fulfill({ status: 404, body: '' });
  };
  await context.route('https://www.uniqlo.com/**', page);
  await context.route('https://www.zara.com/**', page);
}

/* ---------- the extension: a copy talking to this machine's API ---------- */
function copy(api, allowed, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-onpage-'));
  fs.cpSync(path.join(REPO, 'extension'), dir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  /* this machine's Fynd; and, for "allowed" only, UNIQLO from install (the optional permission, given) */
  manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'].concat(allowed ? ['https://www.uniqlo.com/*'] : []);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  /* the panel takes this machine's pages for UNIQLO's, for its offer (retailers.js extraHosts) */
  /* opts.holdStartupCheck (the forced race only): a worker Chrome starts again looks at the permission 4 s late, so a
     click that starts it always arrives first, as on a slow start. Nothing else of the worker is changed. */
  if (opts && opts.holdStartupCheck) {
    const bgFile = path.join(dir, 'background.js');
    const bg = fs.readFileSync(bgFile, 'utf8');
    const held = bg.replace(/^syncPageButton\(\);(\r?)$/m, 'setTimeout(syncPageButton, 4000);$1');
    assert.notStrictEqual(held, bg, 'the worker’s own startup check found');
    fs.writeFileSync(bgFile, held);
  }
  fs.writeFileSync(path.join(dir, 'config.js'), `const FYND_SITE = '${api}';\nconst FYND_API = FYND_SITE;\nconst FYND_API_TIMEOUT_MS = 2000;\nconst FYND_RETAILER_HOSTS = { 'uniqlo-us': ['${new URL(api).host}'] };\n`);
  return dir;
}
async function launch(dir, extraArgs) {
  const debug = 9200 + Math.floor(Math.random() * 700);
  const context = await chromium.launchPersistentContext('', { executablePath: CHROME, headless: true, args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, `--remote-debugging-port=${debug}`].concat(extraArgs || []) });
  const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  return { context, sw, id: new URL(sw.url()).host, debug };
}
/* the side panel, once Chrome has opened it: Playwright sees it only through a new CDP connection */
async function sidePanel(debug, id) {
  for (let i = 0; i < 40; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json();
    if (targets.some((t) => t.url.startsWith(`chrome-extension://${id}/sidepanel.html`))) {
      const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`);
      const p = cdp.contexts()[0].pages().find((x) => x.url().startsWith(`chrome-extension://${id}/sidepanel.html`));
      if (p) return { panel: p, cdp };
    }
    await sleep(250);
  }
  return null;
}
const buttons = (page) => page.evaluate(() => document.querySelectorAll('#fynd-check-fit').length);
/* the shopper's hoodie, kept in this browser: test-fit-panel-browser's HOODIE, with its centre-back sleeve */
const HOODIE_KEPT = { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'L', construction: 'set-in', measurements: { unit: 'cm', chestWidth: 58, bodyLength: 68, shoulderWidth: 50, sleeveLength: 62 }, alternates: [{ dimension: 'sleeveLength', value: 84 }] } };

(async () => {
  if (!chromium || !fs.existsSync(CHROME)) { console.log('Chromium could not launch here — skipping on-page button tests.'); return; }
  const server = await serve();
  const API = `http://localhost:${server.address().port}`;

  section('not allowed on UNIQLO (the manifest as shipped: an optional permission, never given)');
  let off;
  try { off = await launch(copy(API, false)); } catch (err) { console.log(`Chromium could not launch here — skipping on-page button tests. (${err.message})`); server.close(); return; }
  await answerShops(off.context);

  await test('no permission: nothing registered, and no button on a UNIQLO product page', async () => {
    await sleep(500);
    assert.strictEqual(await off.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://www.uniqlo.com/*'] })), false);
    assert.deepStrictEqual(await off.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => x.id))), []);
    const page = await off.context.newPage();
    await page.goto(PRODUCT);
    await sleep(2500);
    assert.strictEqual(await buttons(page), 0);
    await page.close();
  });

  await test('the panel offers the button beside a page it takes for UNIQLO’s, says what Chrome will ask and why, and asks nothing until pressed', async () => {
    /* a page under the API's host, which this copy takes for UNIQLO's: read through ?tab= */
    const page = await off.context.newPage();
    await page.route(`${API}/shop-like`, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE('fit-panel/body-chart.html') }));
    await page.goto(`${API}/shop-like`);
    const panel = await off.context.newPage();
    await panel.goto(`chrome-extension://${off.id}/sidepanel.html`);
    const tabId = await panel.evaluate((u) => chrome.tabs.query({}).then((ts) => (ts.find((t) => t.url === u) || {}).id), page.url());
    await panel.goto(`chrome-extension://${off.id}/sidepanel.html?tab=${tabId}`);
    await panel.waitForFunction(() => !document.getElementById('pagebutton').hidden, null, { timeout: 8000 });
    assert.strictEqual(await panel.textContent('#pagebutton-toggle'), 'Add the button on UNIQLO');
    /* checked with Chrome as the panel opens: not granted, said in a small line beside the control */
    await panel.waitForFunction(() => document.getElementById('pagebutton-access').dataset.state !== 'checking', null, { timeout: 5000 });
    assert.deepStrictEqual([await panel.textContent('#pagebutton-access'), await panel.getAttribute('#pagebutton-access', 'data-state')], ['UNIQLO access: Not granted', 'absent']);
    assert.match(await panel.textContent('#pagebutton-text'), /Chrome will ask to let Fynd read and change pages on www\.uniqlo\.com: Fynd uses that only to show its button there, and reads a product only when you click it or Fynd’s toolbar button\. Nothing is added on any other site\./);
    assert.strictEqual(await off.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://www.uniqlo.com/*'] })), false, 'nothing asked for by showing it');
    await panel.close(); await page.close();
  });
  await off.context.close();

  section('allowed on UNIQLO (a copy holding the permission from install, standing in for the shopper’s yes)');
  const on = await launch(copy(API, true));
  await answerShops(on.context);
  const registered = () => on.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => ({ id: x.id, matches: x.matches, js: x.js, allFrames: x.allFrames }))));

  await test('the worker registers the button’s script for https://www.uniqlo.com/* alone, top frames only', async () => {
    let got = [];
    for (let i = 0; i < 20 && !got.length; i++) { got = await registered(); if (!got.length) await sleep(250); }
    assert.deepStrictEqual(got, [{ id: 'fynd-onpage-uniqlo', matches: ['https://www.uniqlo.com/*'], js: ['retailers.js', 'onpage.js'], allFrames: false }]);
  });

  let shop;
  await test('on a UNIQLO product page: exactly one button, still one when its script runs again; none on a UNIQLO page that is no product, nor on another shop', async () => {
    shop = await on.context.newPage();
    await shop.goto(PRODUCT);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    assert.strictEqual(await buttons(shop), 1);
    /* the script run twice more in the same page (as a second registration would) */
    const tabId = await on.sw.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === u).id), shop.url());
    for (let i = 0; i < 2; i++) await on.sw.evaluate((id) => chrome.scripting.executeScript({ target: { tabId: id }, files: ['onpage.js'] }), tabId);
    await sleep(300);
    assert.strictEqual(await buttons(shop), 1, 'never a second button');
    const category = await on.context.newPage();
    await category.goto(CATEGORY);
    await sleep(2500);
    assert.strictEqual(await buttons(category), 0, 'a UNIQLO page that is no product');
    await category.close();
    const other = await on.context.newPage();
    await other.goto(OTHER_SHOP);
    await sleep(2500);
    assert.strictEqual(await buttons(other), 0, 'another shop: nothing runs there');
    await other.close();
  });

  await test('UNIQLO’s own navigation between pages: gone off a product page, back on one — never two', async () => {
    await shop.evaluate(() => history.pushState({}, '', '/us/en/spl/men'));
    await shop.waitForFunction(() => !document.getElementById('fynd-check-fit'), null, { timeout: 4000 });
    await shop.evaluate(() => history.pushState({}, '', '/us/en/products/E475378-000/00'));
    await shop.waitForFunction(() => document.querySelectorAll('#fynd-check-fit').length === 1, null, { timeout: 4000 });
    await sleep(1200);
    assert.strictEqual(await buttons(shop), 1);
  });

  let side = null;
  await test('one real click on the button, another tab in front: the Fit panel opens for the button’s own tab, the press is that tab’s and window’s with its own id, and the panel reads that product and compares — one request, size L, in the panel', async () => {
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-onpage', type: 'hoodies', garment: g }] } }), HOODIE_KEPT);
    const tabs = await on.sw.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.map((t) => ({ id: t.id, windowId: t.windowId, url: t.url }))), shop.url());
    const mine = tabs.find((t) => t.url === shop.url());
    const front = await on.context.newPage();
    await front.goto('about:blank');
    await front.bringToFront();
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    side = await sidePanel(on.debug, on.id);
    assert.ok(side, 'the side panel opened');
    const kept = await on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => x.fyndPressed));
    assert.deepStrictEqual([Object.keys(kept).sort(), kept.tabId, kept.windowId, typeof kept.at, typeof kept.id, kept.code], [['at', 'code', 'id', 'tabId', 'windowId'], mine.id, mine.windowId, 'number', 'string', 'E475378-000']);
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results', null, { timeout: 15000 });
    assert.strictEqual(await side.panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie', 'the button’s product, not the tab in front');
    assert.strictEqual(await side.panel.textContent('#result-size'), 'L');
    assert.match(await side.panel.textContent('#result-with'), /^Compared with your Owned Brand hoodie, size L, saved in this browser.*Fynd compared it automatically when you clicked Fynd/);
    await sleep(1200);
    assert.strictEqual(compares().length - start, 1, 'one click, one comparison');
    assert.strictEqual(compares().slice(-1)[0].origin, `chrome-extension://${on.id}`);
    await front.close();
  });

  await test('a second click: one more comparison, never two; the same press said again compares nothing', async () => {
    assert.ok(side, 'the panel from the first click');
    const start = compares().length;
    const before = await on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => x.fyndPressed.id));
    await side.panel.evaluate(() => { document.getElementById('result-size').textContent = '(the last click’s result)'; });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 15000 });
    const kept = await on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => x.fyndPressed));
    assert.notStrictEqual(kept.id, before, 'its own press');
    await sleep(1200);
    assert.strictEqual(compares().length - start, 1);
    await on.sw.evaluate((k) => chrome.runtime.sendMessage({ type: 'fynd:read', tabId: k.tabId, windowId: k.windowId, pressId: k.id }).catch(() => null), kept);
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review', null, { timeout: 15000 });
    await sleep(1200);
    assert.strictEqual(compares().length - start, 1, 'the same press, delivered again, compares nothing');
  });

  await test('a UNIQLO product whose page gives body sizes only: the panel says so, and nothing is compared', async () => {
    assert.ok(side, 'the panel from the first click');
    const start = compares().length;
    await shop.goto(BODY_ONLY);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'measure', null, { timeout: 15000 });
    assert.match(await side.panel.textContent('#measure-text'), /^This page’s chart measures the body each size is for, not the garment, so Fynd can’t compare it with your garment\. Open “Size guide” on the page and choose its Product Size tab, then click Read again\./);
    assert.strictEqual(await side.panel.isDisabled('input[name="chart"]'), true);
    await sleep(1500);
    assert.strictEqual(compares().length - start, 0, 'a body chart is never compared');
    assert.strictEqual(await side.panel.isHidden('#pagebutton'), false, 'the button on: shown, so it can be turned off');
    assert.strictEqual(await side.panel.textContent('#pagebutton-toggle'), 'Turn off the button on UNIQLO');
    assert.deepStrictEqual([await side.panel.textContent('#pagebutton-access'), await side.panel.getAttribute('#pagebutton-access', 'data-state')], ['UNIQLO access: Granted', 'granted']);
  });

  /* ---------- the live blockers, on UNIQLO's captured drawer (see HALF_ZIP) ---------- */
  const reviewText = () => side.panel.evaluate(() => [...document.querySelectorAll('#review-problems li')].map((li) => li.textContent));
  await test('“Sweat Half-Zip Pullover”, one real click, a saved garment without the measurements this chart needs: read as a sweatshirt (no “Choose…”), the garment claim from the drawer’s statement and the chest inferred from the chart, so nothing is asked of the chart — the garment named with what it lacks, and nothing compared', async () => {
    assert.ok(side, 'the panel from the first click');
    /* the garment kept earlier: chest, length and sleeve by its own ways — no length or sleeve from the centre back */
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-onpage', type: 'hoodies', garment: g }] } }), HOODIE_KEPT);
    const start = compares().length;
    await shop.goto(HALF_ZIP);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review' && document.getElementById('p-name').value === 'Sweat Half-Zip Pullover', null, { timeout: 15000 });
    assert.strictEqual(await side.panel.inputValue('#p-type'), 'sweatshirts');
    /* known from its name: a static badge, its menu behind Edit, and no helper line */
    assert.deepStrictEqual([await side.panel.textContent('#p-type-badge-text'), await side.panel.isVisible('#p-type-badge'), await side.panel.isVisible('#p-type'), await side.panel.textContent('#p-type-note')], ['Sweatshirt', true, false, '']);
    assert.deepStrictEqual(await reviewText(), []);
    const note = await side.panel.textContent('#review-findfit-note');
    assert.match(note, /Fynd has read this page’s garment chart and compares it here, in this panel\. Only the product goes to Find Fit/);
    assert.ok(!/No chart goes with it|No size chart was found/.test(note), note);
    await side.panel.waitForFunction(() => /Owned Brand hoodie, size L/.test(document.getElementById('v-baseline').textContent), null, { timeout: 8000 });
    assert.match(await side.panel.textContent('#v-reference'), /Fynd needs at least three measurements taken the same way on both, chest included/);
    assert.strictEqual(await side.panel.isDisabled('#compare'), true);
    await sleep(1500);
    assert.strictEqual(compares().length - start, 0, 'nothing compared');
  });

  /* the shopper's own garment, measured as UNIQLO's chart measures (INVENTED numbers): chest laid flat, and length and sleeve from the centre back */
  const HALF_ZIP_REF = { favorite: 'perfect', anchor: { brand: 'Owned Brand', size: 'M', construction: 'set-in', measurements: { unit: 'in', chestWidth: 23.5, bodyLength: 26, shoulderWidth: 21, sleeveLength: 23 },
    alternates: [{ dimension: 'bodyLength', method: 'center-back-to-hem', value: 26.75 }, { dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 33 }] } };
  await test('THE ONE-CLICK FLOW — “Sweat Half-Zip Pullover”, a garment measured as the chart measures, one real click and nothing else: the Product Size chart read, finished-garment from the drawer’s statement, the chest laid flat by the chart’s own proportions, the garment eligible — one comparison, and the engine’s own size at the very top as the recommendation', async () => {
    assert.ok(side, 'the panel from the first click');
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-halfzip', type: 'sweatshirts', garment: g }] } }), HALF_ZIP_REF);
    await side.panel.evaluate(() => { document.getElementById('result-size').textContent = '(before)'; });
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent !== '(before)', null, { timeout: 20000 });
    await sleep(1200);
    assert.strictEqual(compares().length - start, 1, 'one comparison, made on the click alone');
    const sent = compares().slice(-1)[0];
    assert.strictEqual(sent.status, 200);
    assert.deepStrictEqual([sent.body.chart.unit, sent.body.chart.measures, sent.body.chart.methods.chestWidth], ['in', 'finished-garment', 'flat-width-armpit-to-armpit']);
    assert.ok(sent.reply && sent.reply.decision && sent.reply.decision.outcome === 'OK', JSON.stringify(sent.reply && sent.reply.decision));
    /* the engine's own size, first in the panel, labelled as the recommendation — never one the panel picked */
    assert.deepStrictEqual([await side.panel.textContent('#result-size-label'), await side.panel.textContent('#result-size')], ['Recommended size', sent.reply.decision.size]);
    const first = await side.panel.evaluate(() => [...document.getElementById('v-results').children].find((x) => x.getClientRects().length).id);
    assert.strictEqual(first, 'result-size-label');
    assert.match(await side.panel.textContent('#result-with'), /^Compared with your Owned Brand sweatshirt, size M, saved in this browser.*Fynd compared it automatically when you clicked Fynd/);
    /* the per-size table folded, opened from its summary */
    assert.deepStrictEqual([await side.panel.evaluate(() => document.getElementById('result-details').open), await side.panel.isVisible('#result-table')], [false, false]);
    await side.panel.click('#result-details > summary');
    assert.ok(await side.panel.isVisible('#result-table'));
  });

  await test('back at the measurements: the inferred chest is marked and explained once, and editable — “the chart doesn’t say” leaves the chest uncompared (Compare unavailable, no request) and takes the mark away; laid flat again, Compare is back; Send to Find Fit folded, opened from its summary by keyboard', async () => {
    assert.ok(side, 'the panel from the one click');
    await side.panel.click('#result-measurements');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review', null, { timeout: 5000 });
    /* the drawer's own statement: quoted, the box ticked and still the shopper's to untick */
    assert.strictEqual(await side.panel.textContent('#review-kind'), 'The page says, with this table: “The dimensions shown below are the actual measurements of the product.”');
    assert.ok(await side.panel.isChecked('#review-confirm') && await side.panel.isEnabled('#review-confirm'));
    if (!(await side.panel.evaluate(() => document.getElementById('review-details').open))) await side.panel.click('#review-details > summary');
    const chest = 'select[data-role="method"][data-col="2"]';
    assert.strictEqual(await side.panel.inputValue(chest), 'flat-width-armpit-to-armpit');
    assert.ok(await side.panel.isVisible('#review-inferred') && await side.panel.isVisible('[data-inferred-col="2"]'));
    assert.match(await side.panel.textContent('#review-inferred'), /^Inferred from this chart: at all \d+ sizes the chest is [\d.]+–[\d.]+ times the shoulder width\. Measured all the way around, a chest is about twice the garment’s width across, so this one is measured flat, armpit to armpit\.$/);
    const start = compares().length;
    await side.panel.selectOption(chest, 'not-stated');
    await side.panel.waitForFunction(() => document.getElementById('compare').disabled, null, { timeout: 5000 });
    assert.deepStrictEqual([await side.panel.isVisible('#review-inferred'), await side.panel.isVisible('[data-inferred-col="2"]')], [false, false], 'no longer what was inferred');
    await side.panel.click('#compare', { force: true });
    await sleep(800);
    assert.deepStrictEqual([compares().length - start, await side.panel.evaluate(() => document.body.dataset.view)], [0, 'review'], 'no recommendation without a chest compared');
    await side.panel.selectOption(chest, 'flat-width-armpit-to-armpit');
    await side.panel.waitForFunction(() => !document.getElementById('compare').disabled, null, { timeout: 5000 });
    assert.ok(await side.panel.isVisible('#review-inferred'));
    /* Send to Find Fit: folded away while the panel compares this chart itself, and opened from its summary by keyboard */
    assert.deepStrictEqual([await side.panel.evaluate(() => document.getElementById('findfit-fold').open), await side.panel.isVisible('#findfit-fold > summary'), await side.panel.isVisible('#review-findfit')], [false, true, false]);
    await side.panel.focus('#findfit-fold > summary');
    await side.panel.keyboard.press('Enter');
    await side.panel.waitForFunction(() => document.getElementById('findfit-fold').open, null, { timeout: 3000 });
    assert.ok(await side.panel.isVisible('#review-findfit') && await side.panel.isVisible('#review-findfit-note'));
  });

  await test('THE ONE-CLICK FLOW on the live KAWS capture (E493507’s Product Size table exactly as read at UNIQLO, in UNIQLO’s captured drawer), a test garment measured as the chart measures, one real click and nothing else: a sweatshirt by its name, finished-garment from UNIQLO’s statement, the chest laid flat — inferred, not said — one comparison of exactly the captured chart, and the server’s own size at the very top', async () => {
    assert.ok(side, 'the panel from the first click');
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-kaws', type: 'sweatshirts', garment: g }] } }), HALF_ZIP_REF);
    await shop.goto(KAWS);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await side.panel.evaluate(() => { document.getElementById('result-size').textContent = '(before)'; });
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent !== '(before)', null, { timeout: 20000 });
    await sleep(1200);
    assert.strictEqual(compares().length - start, 1, 'one comparison, on the click alone — no confirmation pressed');
    const sent = compares().slice(-1)[0];
    /* exactly the captured chart: every size and value as the live read gives them, through Fynd's own extractor */
    const live = KAWS_LIVE.tables.find((t) => t.rows.length > 2);
    const X = require('../extension/extract.js');
    const expected = X.startReview(X.charts(KAWS_LIVE).list[0], X.detectProduct(KAWS_LIVE), live);
    const chartSizes = sent.body.chart.sizes.map((sz) => [sz.size, sz.measurements.bodyLength, sz.measurements.shoulderWidth, sz.measurements.chestWidth, sz.measurements.sleeveLength]);
    assert.deepStrictEqual(chartSizes, expected.rows.map((row) => [row.size, ...expected.columns.map((col) => row.cells[col.index].value)]));
    assert.deepStrictEqual([sent.body.chart.type, sent.body.chart.unit, sent.body.chart.measures, sent.body.chart.methods.chestWidth, sent.body.chart.methods.shoulderWidth],
      ['sweatshirts', 'in', 'finished-garment', 'flat-width-armpit-to-armpit', 'seam-to-seam']);
    assert.strictEqual(sent.status, 200);
    const d = sent.reply && sent.reply.decision;
    assert.ok(d && d.outcome === 'OK', JSON.stringify(d));
    /* the server's own size, first in the panel, labelled as the recommendation */
    assert.deepStrictEqual([await side.panel.textContent('#result-size-label'), await side.panel.textContent('#result-size')], ['Recommended size', d.size]);
    assert.strictEqual(await side.panel.evaluate(() => [...document.getElementById('v-results').children].find((x) => x.getClientRects().length).id), 'result-size-label');
    console.log(`\n        (this run: the engine returned ${d.outcome}, size ${d.size}, for the test garment)`);
    /* back at the measurements: what was read, and how each part was established */
    await side.panel.click('#result-measurements');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review', null, { timeout: 5000 });
    assert.deepStrictEqual([await side.panel.inputValue('#p-name'), await side.panel.inputValue('#p-type')], ['KAWS UNIVERSE Sweatshirt', 'sweatshirts']);
    assert.strictEqual(await side.panel.textContent('#review-kind'), 'The page says, with this table: “The dimensions shown below are the actual measurements of the product.”');
    assert.strictEqual(await side.panel.isChecked('#review-confirm'), true);
    if (!(await side.panel.evaluate(() => document.getElementById('review-details').open))) await side.panel.click('#review-details > summary');
    const chest = 'select[data-role="method"][data-col="2"]';
    assert.strictEqual(await side.panel.inputValue(chest), 'flat-width-armpit-to-armpit');
    assert.ok(await side.panel.isVisible('[data-inferred-col="2"]'), 'marked inferred');
    assert.match(await side.panel.textContent('#review-inferred'), /^Inferred from this chart: at all 8 sizes the chest is 0\.98–1\.16 times the shoulder width\./);
    /* said by the page for the others, never "inferred" */
    assert.strictEqual(await side.panel.evaluate(() => document.querySelectorAll('[data-inferred-col]').length), 1);
    assert.ok((await side.panel.textContent('#review-table')).includes('The page says: seam to seam'));
  });

  /* ---------- the live product "Cashmere Quarter-Zip Sweater" (E474146), on UNIQLO's captured drawers (see CASHMERE) ---------- */
  const shown = (sel) => side.panel.isVisible(sel);
  const FYND_COMPARES = 'Fynd currently compares T-shirts, hoodies, and sweatshirts.';
  const BLOCKER = {
    knitwear: ['Knitwear isn’t supported yet', FYND_COMPARES],
    outerwear: ['Outerwear isn’t supported yet', FYND_COMPARES],
    bottoms: ['Bottoms aren’t supported yet', FYND_COMPARES]
  };
  const KIND_TAG = { knitwear: 'Knitwear · Unsupported', outerwear: 'Outerwear · Unsupported', bottoms: 'Bottoms · Unsupported' };
  /* the card's heading and its line, as shown */
  const blocker = () => side.panel.evaluate(() => ['p-unsupported-title', 'p-unsupported-text'].map((id) => document.getElementById(id).textContent));
  /* what the panel shows for a kind Fynd doesn't compare: one card under the product, said once; the measurements
     folded (open from their summary); no list of what the chart still needs, no garment, no Compare */
  async function compactBlocker(kind) {
    assert.ok(await shown('#p-unsupported'), 'the blocker shown');
    assert.deepStrictEqual(await blocker(), BLOCKER[kind]);
    /* the product's own kind, said where a kind Fynd compares would be its pill */
    assert.deepStrictEqual([await shown('#p-kind-tag'), await side.panel.textContent('#p-kind-tag')], [true, KIND_TAG[kind]]);
    /* in the first card, straight under the product: nothing but the product's own header and sizes before it */
    const first = await side.panel.evaluate(() => { const card = [...document.querySelectorAll('.fp-main > section')].find((x) => x.getClientRects().length); return [card.id, [...card.children].filter((x) => x.getClientRects().length && !x.classList.contains('sr-only')).map((x) => x.id || x.className).slice(0, 3)]; });
    assert.strictEqual(first[0], 'v-product');
    assert.ok(first[1].includes('p-unsupported') && first[1].indexOf('p-unsupported') <= 2 && first[1][0] === 'fp-prod-head', JSON.stringify(first));
    /* the blocker's own words (the Send to Find Fit note, when the shopper opens it, speaks of Find Fit, not of this panel) */
    const said = await side.panel.evaluate(() => (document.body.innerText.match(/Comparison unavailable|supported yet|isn’t compared|aren’t compared|compares nothing for it:/gi) || []).length);
    assert.strictEqual(said, 1, `said once, nowhere else: ${await side.panel.evaluate(() => (document.body.innerText.match(/.{0,80}(Comparison unavailable|supported yet|isn’t compared|aren’t compared|compares nothing for it:).{0,40}/gi) || []).join(' || '))}`);
    assert.deepStrictEqual([await side.panel.evaluate(() => document.getElementById('review-details').open), await shown('#review-table'), await shown('#review-details-summary')], [false, false, true], 'the measurements folded, their summary there');
    assert.strictEqual(await side.panel.textContent('#review-details-summary'), 'Measurements read from the page');
    assert.deepStrictEqual([await shown('#review-problems'), await shown('#v-reference'), await shown('#v-baseline'), await shown('#compare')], [false, false, false, false], 'nothing asked, no garment, no Compare');
    assert.strictEqual(await side.panel.inputValue('#p-type'), '', 'never made a hoodie, sweatshirt or T-shirt');
    /* no kind menu that would suggest choosing one makes it comparable */
    assert.deepStrictEqual([await shown('#p-type'), await shown('#p-type-pill'), await shown('#p-type-label'), await shown('#p-type-note')], [false, false, false, false], 'no kind menu offered');
    assert.ok(!/Choose kind/.test(await side.panel.evaluate(() => document.querySelector('main').innerText)), 'no “Choose kind…”');
    assert.strictEqual(await shown('#confirm-product'), false, 'no “This is the product”');
  }
  await test('“Cashmere Quarter-Zip Sweater”, one real click: knitwear by its name — one concise blocker at the top saying comparison is unavailable, the measurement table folded, nothing asked, no garment and no Compare; no comparison requested', async () => {
    assert.ok(side, 'the panel from the first click');
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-onpage', type: 'hoodies', garment: g }] } }), HOODIE_KEPT);
    const start = compares().length;
    await shop.goto(CASHMERE);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review' && document.getElementById('p-name').value === 'Cashmere Quarter-Zip Sweater', null, { timeout: 15000 });
    assert.match(await side.panel.textContent('#p-meta'), /Code: E474146-000/);
    await compactBlocker('knitwear');
    /* the measurements are there, opened from their summary: the page's own table, read, with how each is measured */
    await side.panel.click('#review-details-summary');
    assert.ok(await shown('#review-table') && await shown('select[data-role="method"][data-col="2"]'), 'opened: the table and its methods');
    assert.strictEqual(await side.panel.textContent('#review-text'), 'Fynd read these from the page. They aren’t compared: Fynd doesn’t compare this kind of garment yet.');
    /* the Send to Find Fit note never says the panel compares it, nor says the blocker again */
    const note = await side.panel.textContent('#review-findfit-note');
    assert.ok(!/compares it here|Comparison unavailable/.test(note), note);
    await sleep(800);
    assert.strictEqual(compares().length - start, 0);
  });

  await test('moving between the panel’s views keeps the chart and what the product is: “Choose another chart”, then “Use this chart”, is the same chart, still knitwear — the one blocker, folded, no garment', async () => {
    await side.panel.click('#review-back');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'measure', null, { timeout: 5000 });
    assert.deepStrictEqual(await blocker(), BLOCKER.knitwear, 'said in the chart list too');
    assert.strictEqual(await shown('#manual-entry'), false, 'no hand entry for a kind Fynd doesn’t compare');
    await side.panel.click('#use-chart');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review', null, { timeout: 5000 });
    await compactBlocker('knitwear');
  });

  await test('knitwear with a garment that could be compared (measured as the chart measures): still nothing compared — no Compare on screen, and a press of the hidden button, or the one-click press itself, sends no request', async () => {
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-halfzip', type: 'sweatshirts', garment: g }] } }), HALF_ZIP_REF);
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review' && document.getElementById('p-name').value === 'Cashmere Quarter-Zip Sweater', null, { timeout: 15000 });
    await sleep(1500);
    await compactBlocker('knitwear');
    await side.panel.evaluate(() => { const b = document.getElementById('compare'); b.disabled = false; b.click(); });
    await sleep(1500);
    assert.strictEqual(await side.panel.evaluate(() => document.body.dataset.view), 'review');
    assert.strictEqual(compares().length - start, 0, 'no comparison requested for knitwear');
  });

  await test('a jacket (“Blocktech Hooded Parka” — hooded, and still no hoodie), a coat, pants, shorts (“Sweat Shorts” — still no sweatshirt) and a skirt, each one real click: the same one blocker naming the kind, folded measurements, no Compare, nothing compared', async () => {
    const start = compares().length;
    for (const [url, name, kind] of [[PARKA, 'Blocktech Hooded Parka', 'outerwear'], [COAT, 'Wool Blend Chester Coat', 'outerwear'], [PANTS, 'Smart Ankle Pants', 'bottoms'], [SHORTS, 'Sweat Shorts', 'bottoms'], [SKIRT, 'Pleated Skirt', 'bottoms']]) {
      await shop.goto(url);
      await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
      await shop.click('#fynd-check-fit');
      await side.panel.waitForFunction((n) => document.body.dataset.view === 'review' && document.getElementById('p-name').value === n, name, { timeout: 15000 });
      await compactBlocker(kind);
      /* the hidden Compare forced on and pressed: still no request */
      await side.panel.evaluate(() => { const c = document.getElementById('compare'); c.disabled = false; c.click(); });
    }
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0, 'nothing compared for a jacket or pants');
  });

  /* ---------- a kind the product's name positively says Fynd doesn't compare: locked, whatever is chosen or forced ----------
     Every comparable garment kept in this browser, and the chart's one open question (the chest's method) answered, so
     the kind is the only thing left between a forced choice and a request: if the lock gave way, a comparison would go. */
  const ALL_KINDS_KEPT = ['sweatshirts', 'hoodies', 'tshirts'].map((type) => ({ id: `g-${type}`, type, garment: HALF_ZIP_REF }));
  async function tryToUnlock(kind) {
    /* the kind menu set as a shopper's choice would set it, though it isn't offered */
    await side.panel.evaluate((k) => { const s = document.getElementById('p-type'); s.value = k; s.dispatchEvent(new Event('change', { bubbles: true })); }, kind);
    await sleep(400);
    /* the chest's method said in the (folded) table */
    await side.panel.evaluate(() => { const c = [...document.querySelectorAll('#review-table select[data-role="method"]')].find((x) => /chest/i.test(x.getAttribute('aria-label') || '')); if (c) { c.value = 'flat-width-armpit-to-armpit'; c.dispatchEvent(new Event('change', { bubbles: true })); } });
    await sleep(400);
    /* the product form submitted with that kind ("This is the product"), then Compare forced on screen and pressed */
    await side.panel.evaluate((k) => { document.getElementById('p-type').value = k; document.getElementById('product-form').requestSubmit(); }, kind);
    await sleep(400);
    /* what the panel shows after the menu and the form, before this test forces anything on screen itself */
    const held = { blocker: await shown('#p-unsupported'), menu: await shown('#p-type'), type: await side.panel.inputValue('#p-type'), reference: await shown('#v-reference'), compare: await shown('#compare'), problems: await shown('#review-problems') };
    await side.panel.evaluate(() => { const r = document.getElementById('v-reference'); r.hidden = false; const b = document.getElementById('compare'); b.hidden = false; b.disabled = false; b.click(); });
    await sleep(1800);
    return held;
  }
  const LOCKED = [
    ['“Cashmere Turtleneck Sweater” (E450544, its live chart): Sweatshirt chosen', TURTLENECK, 'Cashmere Turtleneck Sweater', 'knitwear', 'sweatshirts'],
    ['a known jacket (“Blocktech Hooded Parka”): Hoodie chosen', PARKA, 'Blocktech Hooded Parka', 'outerwear', 'hoodies'],
    ['known pants (“Smart Ankle Pants”): T-shirt chosen', PANTS, 'Smart Ankle Pants', 'bottoms', 'tshirts']
  ];
  for (const [what, url, name, kind, forced] of LOCKED) {
    await test(`locked: ${what} — by the kind menu, the form and a forced Compare — can’t unlock comparison: the blocker stays, no garment or Compare, no kind menu offered, and no comparison request is sent`, async () => {
      await on.sw.evaluate((items) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items } }), ALL_KINDS_KEPT);
      await shop.goto(url);
      await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
      const start = compares().length;
      await shop.click('#fynd-check-fit');
      await side.panel.waitForFunction((n) => document.body.dataset.view === 'review' && document.getElementById('p-name').value === n, name, { timeout: 15000 });
      assert.deepStrictEqual(await blocker(), BLOCKER[kind]);
      const held = await tryToUnlock(forced);
      /* the bypass itself, checked first */
      assert.strictEqual(compares().length - start, 0, `no comparison request for ${kind} with ${forced} forced`);
      assert.deepStrictEqual([await side.panel.evaluate(() => document.body.dataset.view), await shown('#v-results')], ['review', false]);
      /* the menu and the form changed nothing: still locked, no kind held, nothing of the garment or Compare on screen */
      assert.deepStrictEqual(held, { blocker: true, menu: false, type: '', reference: false, compare: false, problems: false });
      /* redrawn as it stands: still locked, nothing of the forced kind kept */
      await shop.click('#fynd-check-fit');
      await side.panel.waitForFunction((n) => document.body.dataset.view === 'review' && document.getElementById('p-name').value === n, name, { timeout: 15000 });
      await sleep(1200);
      await compactBlocker(kind);
      assert.strictEqual(compares().length - start, 0);
    });
  }

  await test('ambiguous: a name that genuinely doesn’t say (“Half-Zip Pullover”) — the shopper is asked what kind it is, told they are identifying an unclear product, and choosing Sweatshirt goes straight on to the chart and the garment; no blocker', async () => {
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-onpage', type: 'hoodies', garment: g }] } }), HOODIE_KEPT);
    await shop.goto(AMBIGUOUS);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'product' && document.getElementById('p-name').value === 'Half-Zip Pullover', null, { timeout: 15000 });
    assert.strictEqual(await side.panel.textContent('#p-type-note'), 'The product’s name doesn’t say what kind of garment this is. If you know it is a hoodie, sweatshirt or T-shirt, choose which — Fynd still checks every measurement before it compares anything.');
    assert.deepStrictEqual([await shown('#p-type'), await shown('#p-type-label'), await shown('#v-review'), await shown('#p-unsupported')], [true, true, false, false]);
    await side.panel.selectOption('#p-type', 'sweatshirts');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review', null, { timeout: 8000 });
    assert.ok(await shown('#v-review') && await shown('#v-reference') && await shown('#compare'));
    assert.strictEqual(await shown('#p-unsupported'), false, 'no blocker for an unclear product the shopper identified');
  });

  await test('ambiguous, identified as a sweatshirt: every existing check still applies — a garment without the measurements this chart needs keeps Compare off and says what is missing (no request); a garment measured the same way compares once, as a sweatshirt, on the shopper’s own Compare (never on its own)', async () => {
    const start = compares().length;
    await side.panel.waitForFunction(() => /Owned Brand hoodie, size L/.test(document.getElementById('v-baseline').innerText), null, { timeout: 8000 });
    assert.match(await side.panel.textContent('#reference-problems'), /Fynd needs at least three measurements taken the same way on both, chest included/);
    assert.strictEqual(await side.panel.isDisabled('#compare'), true);
    await side.panel.click('#compare', { force: true });
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0, 'not eligible: nothing sent');
    /* a garment measured as the chart measures; the page read again keeps the kind the shopper chose */
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-halfzip', type: 'sweatshirts', garment: g }] } }), HALF_ZIP_REF);
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'review' && /Owned Brand sweatshirt(, size M| · Size M)/.test(document.getElementById('v-baseline').innerText), null, { timeout: 15000 });
    assert.strictEqual(await side.panel.inputValue('#p-type'), 'sweatshirts');
    await sleep(1500);
    assert.strictEqual(compares().length - start, 0, 'a kind the shopper chose is never compared on its own');
    await side.panel.waitForFunction(() => !document.getElementById('compare').disabled, null, { timeout: 8000 });
    await side.panel.click('#compare');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results', null, { timeout: 15000 });
    await sleep(800);
    assert.strictEqual(compares().length - start, 1, 'one comparison, on Compare');
    assert.strictEqual(compares().slice(-1)[0].body.chart.type, 'sweatshirts');
  });

  await test('UNIQLO’s Body Size view only (its captured drawer), under the knitwear product: knitwear’s one card straight away — no chart list, no chart to choose, no hand entry — and nothing is compared', async () => {
    const start = compares().length;
    await shop.goto(CASHMERE_BODY);
    await shop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.getElementById('p-name').value === 'Cashmere Quarter-Zip Sweater' && document.body.dataset.view === 'unsupported', null, { timeout: 15000 });
    assert.deepStrictEqual(await blocker(), BLOCKER.knitwear);
    assert.deepStrictEqual([await shown('#v-measure'), await shown('input[name="chart"]'), await shown('#manual-entry'), await shown('#v-review'), await shown('#confirm-product')], [false, false, false, false, false]);
    await sleep(1200);
    assert.strictEqual(compares().length - start, 0);
  });

  /* ---------- UNIQLO's own navigation between products, without a reload ----------
     What is real: the extension (worker, button script, panel), Chrome's history (pushState, replaceState, Back,
     Forward), Chrome's MessageSender, the clicks. What stands in: UNIQLO's React app — an INVENTED router in the page
     that, like UNIQLO's live pages (seen 2026-12-30 on E493507 → E493506 and E450544 → E474146, Back and Forward
     between them), changes the address first and redraws later, replacing <html>'s children wholesale; the pages it
     draws are the reconstructions above (E493507 and E450544 from their live reads). Not UNIQLO's own code. */
  section('UNIQLO’s own navigation between products, without a reload (pushState / replaceState / Back / Forward; an invented router redrawing the page as React does)');
  const SPA_PAGES = { [CATEGORY]: PAGES[CATEGORY], [KAWS]: PAGES[KAWS], [TURTLENECK]: PAGES[TURTLENECK] };
  const router = (page) => page.evaluate((pages) => {
    const keyOf = (href) => { const u = new URL(href, location.href); return u.origin + u.pathname; };
    const draw = (href, canonical) => {
      const doc = new DOMParser().parseFromString(pages[keyOf(href)] || '<title>404</title>', 'text/html');
      const canon = canonical === undefined ? keyOf(href) : canonical;
      if (canon && /\/products\//.test(canon)) { const l = doc.createElement('link'); l.rel = 'canonical'; l.href = canon; doc.head.append(l); }
      document.documentElement.replaceChildren(document.adoptNode(doc.head), document.adoptNode(doc.body));
      window.__spa.drawn = keyOf(href);
    };
    window.__spa = {
      drawn: keyOf(location.href),
      draw,
      go(href, o) {
        const opts = o || {};
        const from = window.__spa.drawn;
        history[opts.mode === 'replace' ? 'replaceState' : 'pushState']({ spa: true }, '', href);
        if (opts.never) return;
        const later = (ms, fn) => (ms ? setTimeout(fn, ms) : fn());
        /* the product drawn after `lag`, its canonical link still the last product's until `canonicalLag` */
        if (opts.canonicalLag) { later(opts.lag || 0, () => draw(href, from)); later(opts.canonicalLag, () => { document.querySelector('link[rel="canonical"]').href = keyOf(href); }); }
        else later(opts.lag || 0, () => draw(href));
      }
    };
    window.addEventListener('popstate', () => draw(location.href));
  }, SPA_PAGES);
  const spaGo = (href, opts) => shop.evaluate(([h, o]) => window.__spa.go(h, o), [href, opts || {}]);
  const drawn = (href) => shop.waitForFunction((h) => window.__spa && window.__spa.drawn === h && document.querySelectorAll('#fynd-check-fit').length === 1, href, { timeout: 5000 });
  const panelOn = (name, views) => side.panel.waitForFunction(([n, v]) => v.includes(document.body.dataset.view) && document.getElementById('p-name').value === n, [name, views || ['review', 'results']], { timeout: 20000 });
  const keptCode = () => on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => (x.fyndPressed ? x.fyndPressed.code : null)));
  /* what Chrome gives the worker with each press, recorded beside background.js's own listener (it changes nothing) */
  const senders = () => on.sw.evaluate(() => (globalThis.fyndTestSenders || []).slice());
  /* every product name the panel shows for `ms` after a click: a stale product, shown even for a moment, is caught */
  const namesShown = (ms) => side.panel.evaluate((t) => new Promise((done) => { const seen = new Set(); const end = Date.now() + t; (function look() { seen.add(document.getElementById('p-name').value); if (Date.now() < end) setTimeout(look, 25); else done([...seen]); }()); }), ms);
  const KAWS_NAME = 'KAWS UNIVERSE Sweatshirt';
  const TURTLE_NAME = 'Cashmere Turtleneck Sweater';

  await test('landed on a UNIQLO page that is no product (no button), then E493507 by UNIQLO’s own pushState and redraw: one button, and a real click opens the panel on E493507 and compares it once — Chrome’s sender.url still the page the document loaded at (the root cause, seen here), the click’s own address what counts', async () => {
    assert.ok(side, 'the panel from the first click');
    await on.sw.evaluate(() => { globalThis.fyndTestSenders = []; chrome.runtime.onMessage.addListener((m, s) => { if (m && m.type === 'fynd:page-press') globalThis.fyndTestSenders.push({ senderUrl: s.url, tabUrl: s.tab && s.tab.url, href: m.href }); }); });
    await on.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-kaws', type: 'sweatshirts', garment: g }] } }), HALF_ZIP_REF);
    await shop.goto(CATEGORY);
    await router(shop);
    await sleep(600);
    assert.strictEqual(await buttons(shop), 0, 'no button on a page that is no product');
    await spaGo(KAWS);
    await drawn(KAWS);
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    await panelOn(KAWS_NAME, ['results']);
    await sleep(1200);
    assert.strictEqual(compares().length - start, 1, 'one comparison, of this product');
    assert.deepStrictEqual(compares().slice(-1)[0].body.chart.sizes.map((s) => s.size), KAWS_LIVE.tables.find((t) => t.rows.length > 2).rows.slice(1).map((r) => r[0]), 'E493507’s chart');
    assert.strictEqual(await keptCode(), 'E493507-000');
    const [seen] = (await senders()).slice(-1);
    assert.deepStrictEqual(seen, { senderUrl: CATEGORY, tabUrl: KAWS, href: KAWS }, 'Chrome’s sender.url is the address the document loaded at; the tab’s and the click’s are the product’s');
  });

  await test('on to E450544 by replaceState and redraw, a real click: the panel reads E450544 “Cashmere Turtleneck Sweater” — its live “Body length back” the centre-back length, knitwear with the one blocker — and compares nothing; E493507’s result is gone', async () => {
    await spaGo(TURTLENECK, { mode: 'replace' });
    await drawn(TURTLENECK);
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    await panelOn(TURTLE_NAME, ['review']);
    assert.match(await side.panel.textContent('#p-meta'), /Code: E450544-000/);
    await compactBlocker('knitwear');
    const methods = await side.panel.evaluate(() => [...document.querySelectorAll('#review-table select[data-role="method"]')].map((s) => [s.getAttribute('aria-label'), s.value]));
    assert.ok(methods.some(([label, v]) => /body length/i.test(label) && v === 'center-back-to-hem'), JSON.stringify(methods));
    assert.strictEqual(await keptCode(), 'E450544-000');
    assert.strictEqual(await side.panel.isVisible('#v-results'), false);
    await sleep(1000);
    assert.strictEqual(compares().length - start, 0);
  });

  await test('pushState to E493507 again, then Back, Back, Forward, Forward: the button follows every step — one on each product, none on the category page — and each click reads the product shown at that moment', async () => {
    await spaGo(KAWS);
    await drawn(KAWS);
    let start = compares().length;
    await shop.click('#fynd-check-fit');
    await panelOn(KAWS_NAME, ['results']);
    assert.strictEqual(compares().length - start, 1);
    await shop.goBack();
    await drawn(TURTLENECK);
    await shop.click('#fynd-check-fit');
    await panelOn(TURTLE_NAME, ['review']);
    assert.strictEqual(await keptCode(), 'E450544-000');
    await shop.goBack();
    await shop.waitForFunction((h) => window.__spa.drawn === h, CATEGORY, { timeout: 5000 });
    await shop.waitForFunction(() => !document.getElementById('fynd-check-fit'), null, { timeout: 2000 });
    await shop.goForward();
    await drawn(TURTLENECK);
    await shop.goForward();
    await drawn(KAWS);
    assert.strictEqual(await buttons(shop), 1, 'never two');
    start = compares().length;
    await shop.click('#fynd-check-fit');
    await panelOn(KAWS_NAME, ['results']);
    await sleep(1000);
    assert.strictEqual(compares().length - start, 1);
    assert.deepStrictEqual((await senders()).map((x) => x.href), [KAWS, TURTLENECK, KAWS, TURTLENECK, KAWS], 'each click its own address');
    assert.ok((await senders()).every((x) => x.senderUrl === CATEGORY), 'sender.url never followed');
  });

  await test('the page’s redraw takes the button out — <html>’s children replaced, then <html> itself replaced: put back at once by the observer (no timer), exactly one; still one after a second injection of the script', async () => {
    await shop.evaluate(() => window.__spa.draw(location.href));
    await shop.waitForFunction(() => document.querySelectorAll('#fynd-check-fit').length === 1, null, { timeout: 400 });
    await shop.evaluate(() => { const html = document.createElement('html'); html.append(document.createElement('head'), document.createElement('body')); document.replaceChild(html, document.documentElement); window.__spa.draw(location.href); });
    await shop.waitForFunction(() => document.querySelectorAll('#fynd-check-fit').length === 1, null, { timeout: 400 });
    const tabId = await on.sw.evaluate(() => chrome.tabs.query({}).then((ts) => ts.find((t) => t.url && t.url.includes('E493507')).id));
    await on.sw.evaluate((id) => chrome.scripting.executeScript({ target: { tabId: id }, files: ['onpage.js'] }), tabId);
    await shop.evaluate(() => window.__spa.draw(location.href));
    await sleep(400);
    assert.strictEqual(await buttons(shop), 1);
    /* no timer on UNIQLO: nothing in the page changes, and the button is simply there. The script's only timers are the
       universal button's (looking again after a shop's move, its content debounce, one frame's wait to place it), each
       reached only in that mode; nothing polls at an interval */
    const src = fs.readFileSync(path.join(REPO, 'extension', 'onpage.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/setInterval/.test(src), 'no polling in onpage.js');
    assert.deepStrictEqual(src.match(/setTimeout|requestAnimationFrame/g), ['requestAnimationFrame', 'setTimeout', 'setTimeout'], 'the universal mode’s three, and no more');
    assert.match(src, /const placeSoon = \(\) => \{ if \(MODE === 'universal' && !placing\) placing = requestAnimationFrame\(/);
    assert.match(src, /function lookAgainSoon\(\) \{\s*if \(MODE !== 'universal' \|\| off\) return;\s*later\.forEach\(clearTimeout\);\s*later = \[400, 1200, 3000\]\.map\(\(ms\) => setTimeout\(/);
    assert.match(src, /const content = new MutationObserver\(\(\) => \{\s*if \(MODE !== 'universal' \|\| contentTimer\) return;\s*contentTimer = setTimeout\(/);
  });

  await test('a click while the page is still drawing — the address already E450544, the page still E493507’s for 0.9 s (its product data and canonical link): the panel waits for the page and reads E450544, never showing E493507 under it', async () => {
    await spaGo(TURTLENECK, { lag: 900 });
    await shop.waitForFunction(() => document.querySelectorAll('#fynd-check-fit').length === 1 && location.pathname.includes('E450544'), null, { timeout: 2000 });
    assert.strictEqual(await shop.evaluate(() => window.__spa.drawn), KAWS, 'still E493507’s page at the click');
    await side.panel.evaluate(() => { document.getElementById('p-name').value = '(before)'; });
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    const names = await namesShown(3500);
    await panelOn(TURTLE_NAME, ['review']);
    assert.ok(!names.includes(KAWS_NAME), `never E493507 after the click: ${JSON.stringify(names)}`);
    assert.match(await side.panel.textContent('#p-meta'), /Code: E450544-000/);
    assert.strictEqual(compares().length - start, 0);
  });

  await test('the product drawn but its canonical link still the last product’s for 1.1 s (as UNIQLO’s lags): the panel waits for that too, then reads E493507 and compares it once — never E450544’s link under it', async () => {
    await side.panel.evaluate(() => { document.getElementById('p-name').value = '(before)'; });
    await spaGo(KAWS, { lag: 150, canonicalLag: 1100 });
    await shop.waitForFunction(() => location.pathname.includes('E493507') && document.querySelectorAll('#fynd-check-fit').length === 1 && /E450544/.test((document.querySelector('link[rel="canonical"]') || {}).href || ''), null, { timeout: 2000 });
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    const names = await namesShown(3000);
    await panelOn(KAWS_NAME, ['results']);
    assert.ok(!names.includes(TURTLE_NAME), JSON.stringify(names));
    await sleep(800);
    assert.strictEqual(compares().length - start, 1);
  });

  await test('the page never catches up within the panel’s wait: said plainly — “This page is still changing to another product” — and nothing read, shown or compared; once it has, a click reads it', async () => {
    await spaGo(TURTLENECK, { never: true });
    await shop.waitForFunction(() => location.pathname.includes('E450544') && document.querySelectorAll('#fynd-check-fit').length === 1, null, { timeout: 2000 });
    const start = compares().length;
    await shop.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'problem', null, { timeout: 12000 });
    assert.strictEqual(await side.panel.textContent('#problem-title'), 'This page is still changing to another product');
    assert.match(await side.panel.textContent('#problem-text'), /compared nothing\. Wait until the product has finished loading, then click Fynd again\.$/);
    assert.strictEqual(compares().length - start, 0);
    await shop.evaluate(() => window.__spa.draw(location.href));
    await drawn(TURTLENECK);
    await shop.click('#fynd-check-fit');
    await panelOn(TURTLE_NAME, ['review']);
    assert.strictEqual(compares().length - start, 0);
  });

  await test('an earlier product’s answer arriving after a newer click: E493507 compared, its answer held 3 s; meanwhile UNIQLO’s own navigation to E450544 and a click — the panel shows E450544, and the late answer never replaces it', async () => {
    await spaGo(KAWS);
    await drawn(KAWS);
    const start = compares().length;
    holdNextCompare = 3000;
    await shop.click('#fynd-check-fit');
    for (let i = 0; i < 60 && compares().length === start; i++) await sleep(100);
    assert.strictEqual(compares().length - start, 1, 'E493507’s comparison sent, and held');
    assert.ok(compares().slice(-1)[0].held, 'held');
    await spaGo(TURTLENECK);
    await drawn(TURTLENECK);
    await shop.click('#fynd-check-fit');
    await panelOn(TURTLE_NAME, ['review']);
    await sleep(3500);
    assert.deepStrictEqual([await side.panel.evaluate(() => document.body.dataset.view), await side.panel.inputValue('#p-name'), await side.panel.isVisible('#v-results')], ['review', TURTLE_NAME, false], 'the late answer dropped');
    assert.strictEqual(compares().slice(-1)[0].status, 200, 'it did come back');
  });

  await test('product A then product B in quick succession — a click on E493507, UNIQLO’s own navigation to E450544 and a click there while the page is still E493507’s: the panel ends on E450544, never shows its result for E493507, and anything compared on the way was E493507’s own chart, never E450544’s', async () => {
    await spaGo(KAWS);
    await drawn(KAWS);
    const start = compares().length;
    await side.panel.evaluate(() => { document.getElementById('p-name').value = '(before)'; });
    await shop.click('#fynd-check-fit');
    await spaGo(TURTLENECK, { lag: 250 });
    await shop.click('#fynd-check-fit');
    await namesShown(4000);
    await panelOn(TURTLE_NAME, ['review']);
    await sleep(2500);
    assert.deepStrictEqual([await side.panel.evaluate(() => document.body.dataset.view), await side.panel.inputValue('#p-name'), await side.panel.isVisible('#v-results')], ['review', TURTLE_NAME, false]);
    assert.strictEqual(await keptCode(), 'E450544-000');
    const kawsSizes = KAWS_LIVE.tables.find((t) => t.rows.length > 2).rows.slice(1).map((r) => r[0]);
    const sent = compares().slice(start);
    assert.ok(sent.length <= 1, `at most E493507’s own comparison: ${sent.length}`);
    sent.forEach((h) => assert.deepStrictEqual([h.body.chart.type, h.body.chart.sizes.map((x) => x.size)], ['sweatshirts', kawsSizes], 'only E493507’s chart'));
  });

  await test('a press made on one product, read after the tab moved on to another (a press for E450544, as background.js keeps one, said to the panel while the tab shows E493507): the panel reads E493507 and compares nothing on its own; a click on E493507 itself does', async () => {
    await spaGo(KAWS);
    await drawn(KAWS);
    const tab = await on.sw.evaluate(() => chrome.tabs.query({}).then((ts) => ts.filter((t) => t.url && t.url.includes('E493507')).map((t) => ({ id: t.id, windowId: t.windowId }))[0]));
    const start = compares().length;
    await side.panel.evaluate(() => { document.getElementById('p-name').value = '(before)'; });
    await on.sw.evaluate((t) => { const p = { tabId: t.id, windowId: t.windowId, at: Date.now(), id: `stale-${Date.now()}`, code: 'E450544-000' }; return chrome.storage.session.set({ fyndPressed: p }).then(() => chrome.runtime.sendMessage({ type: 'fynd:read', tabId: t.id, windowId: t.windowId, pressId: p.id }).catch(() => null)); }, tab);
    await panelOn(KAWS_NAME, ['review', 'results']);
    await sleep(2000);
    assert.strictEqual(await side.panel.evaluate(() => document.body.dataset.view), 'review', 'shown, not compared');
    assert.strictEqual(compares().length - start, 0);
    await shop.click('#fynd-check-fit');
    await panelOn(KAWS_NAME, ['results']);
    await sleep(800);
    assert.strictEqual(compares().length - start, 1);
  });

  section('taken back, and given again — through Chrome’s own extensions page (real permission changes, not mocked)');

  /* chrome://extensions' own API (developerPrivate, what its "Site access" setting calls): "on specific sites" withholds
     every host, then this machine's are given back, so only UNIQLO's is taken away; addHostPermission gives it back */
  const ext = await on.context.newPage();
  await ext.goto('chrome://extensions');
  const dev = (fn, args) => ext.evaluate(({ fn, args }) => new Promise((res) => chrome.developerPrivate[fn](...args, () => res(chrome.runtime.lastError ? `error: ${chrome.runtime.lastError.message}` : 'ok'))), { fn, args });
  const has = (origin) => on.sw.evaluate((o) => chrome.permissions.contains({ origins: [o] }), origin);
  const pressedId = () => on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => (x.fyndPressed ? x.fyndPressed.id : null)));
  const until = async (fn, ms, what) => { const end = Date.now() + (ms || 6000); while (Date.now() < end) { if (await fn()) return; await sleep(200); } throw new Error(`never: ${what}`); };
  let shop2;
  let shop2Tab = null;
  let other;

  await test('two UNIQLO product tabs and another shop open; access to UNIQLO taken back: both buttons go without a reload, the script is unregistered, and a real click where a button was opens nothing and compares nothing', async () => {
    shop2 = await on.context.newPage();
    await shop2.goto(PRODUCT);
    await shop2.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    /* its tab, while Fynd may still see UNIQLO's addresses (taken back, Chrome hides them from Fynd) */
    shop2Tab = await on.sw.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.filter((t) => t.url === u).map((t) => ({ id: t.id, windowId: t.windowId })).pop()), shop2.url());
    other = await on.context.newPage();
    await other.goto(OTHER_SHOP);
    assert.deepStrictEqual([await buttons(shop), await buttons(shop2)], [1, 1]);
    const box = await shop2.locator('#fynd-check-fit').boundingBox();
    const pressBefore = await pressedId();
    const start = compares().length;
    assert.strictEqual(await dev('updateExtensionConfiguration', [{ extensionId: on.id, hostAccess: 'ON_SPECIFIC_SITES' }]), 'ok');
    for (const host of ['http://127.0.0.1/*', 'http://localhost/*']) assert.strictEqual(await dev('addHostPermission', [on.id, host]), 'ok');
    assert.deepStrictEqual([await has('https://www.uniqlo.com/*'), await has('http://localhost/*')], [false, true], 'only UNIQLO taken back');
    await until(async () => (await buttons(shop)) === 0 && (await buttons(shop2)) === 0, 6000, 'both buttons gone');
    await until(async () => (await registered()).length === 0, 6000, 'the script unregistered');
    /* the open panel's status follows Chrome's own word of it (permissions.onRemoved), without a reload */
    await until(async () => (await side.panel.textContent('#pagebutton-access')) === 'UNIQLO access: Not granted', 6000, 'the panel says not granted');
    assert.strictEqual(await side.panel.textContent('#pagebutton-toggle'), 'Add the button on UNIQLO');
    /* the shopper clicks where the button was */
    await shop2.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(1500);
    assert.strictEqual(await pressedId(), pressBefore, 'no press kept');
    assert.strictEqual(compares().length - start, 0, 'nothing compared');
    assert.deepStrictEqual([await buttons(shop), await buttons(shop2), await buttons(other)], [0, 0, 0], 'still gone; another shop never had one');
  });

  /* ---------- the worker-restart race (see the header: what is real, what stands in) ---------- */
  const targets = async (L) => (await fetch(`http://127.0.0.1:${L.debug}/json/list`)).json();
  const workerRunning = async (L) => (await targets(L)).some((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${L.id}/`));
  const panelOpen = async (L) => (await targets(L)).some((t) => t.url.startsWith(`chrome-extension://${L.id}/sidepanel.html`));
  /* Chrome stops the worker (DevTools' ServiceWorker.stopAllWorkers, from a page of the extension's own origin), as it
     stops an idle one; a mark left in it shows that a later worker is a new one */
  async function stopWorker(L) {
    await L.sw.evaluate(() => { self.fyndTestBefore = true; });
    const page = await L.context.newPage();
    await page.goto(`chrome-extension://${L.id}/icons/icon-16.png`);
    const cdp = await L.context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await until(async () => !(await workerRunning(L)), 6000, 'the worker stopped');
    await cdp.detach().catch(() => {});
    await page.close();
  }
  /* the worker Chrome started again: a new one, without the mark */
  async function restarted(L) {
    await until(async () => workerRunning(L), 6000, 'the worker started again');
    let fresh = null;
    await until(async () => {
      for (const w of L.context.serviceWorkers()) {
        const before = await Promise.race([w.evaluate(() => self.fyndTestBefore === true).catch(() => null), sleep(1000).then(() => null)]);
        if (before === false) { fresh = w; return true; }
      }
      return false;
    }, 6000, 'a new worker');
    L.sw = fresh;
  }
  /* a page that missed being told: its button put back by the button script's own on(), in the script's own world */
  async function leftBehind(L, page) {
    const cdp = await L.context.newCDPSession(page);
    const worlds = [];
    const own = (w) => w.auxData && w.auxData.type === 'isolated' && w.origin === `chrome-extension://${L.id}`;
    cdp.on('Runtime.executionContextCreated', (e) => worlds.push(e.context));
    await cdp.send('Runtime.enable');
    await until(async () => worlds.some(own), 4000, 'the button script’s world');
    await cdp.send('Runtime.evaluate', { expression: 'window.fyndOnPage.on()', contextId: worlds.find(own).id });
    await cdp.detach().catch(() => {});
    await page.waitForSelector('#fynd-check-fit', { timeout: 4000 });
  }
  const session = (L, key) => L.sw.evaluate((k) => chrome.storage.session.get(k).then((x) => (x[k] === undefined ? null : x[k])), key);
  const tabOf = (L, page) => L.sw.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.filter((t) => t.url === u).map((t) => ({ id: t.id, windowId: t.windowId })).pop() || null), page.url());
  /* a page under this machine's address, which Fynd may still read once UNIQLO is taken back */
  async function localShop(L, name) {
    const page = await L.context.newPage();
    const url = `${API.replace('localhost', '127.0.0.1')}/shop/${name}`;
    await page.route(url, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE('extension-panel/variants-hoodie.html') }));
    await page.goto(url);
    return page;
  }
  /* a toolbar press, as background.js records and says one (no automation here can click the toolbar) */
  const toolbarPress = (L, page) => L.sw.evaluate(async (u) => {
    const t = (await chrome.tabs.query({})).find((x) => x.url === u);
    const pressed = { tabId: t.id, windowId: t.windowId, at: Date.now(), id: crypto.randomUUID() };
    await chrome.storage.session.set({ fyndPressed: pressed });
    await chrome.runtime.sendMessage({ type: 'fynd:read', tabId: t.id, windowId: t.windowId, pressId: pressed.id }).catch(() => null);
  }, page.url());

  await test('worker restart, then the page back in view: a button left behind asks again, is told by the new worker that Fynd is no longer allowed, and goes — nothing kept', async () => {
    await leftBehind(on, shop2);
    const pressBefore = await pressedId();
    await stopWorker(on);
    /* back into view: the button script's own check, answered by whatever worker Chrome starts for it */
    await shop2.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(async () => (await buttons(shop2)) === 0, 6000, 'the button gone');
    await restarted(on);
    assert.strictEqual(await pressedId(), pressBefore, 'no press kept');
    assert.strictEqual(await has('https://www.uniqlo.com/*'), false);
  });

  await test('worker restart, then a real click on a button left behind, the worker as shipped: whichever comes first in the new worker — its own look at the permission or the click — no press is kept, nothing is read or compared, the button goes, and a panel opened by it says Fynd’s access is off', async () => {
    assert.ok(side, 'the panel from the first click');
    const viewBefore = await side.panel.evaluate(() => document.body.dataset.view);
    await leftBehind(on, shop2);
    const pressBefore = await pressedId();
    await stopWorker(on);
    const [startCompares, startReads] = [compares().length, readsStarted()];
    await shop2.click('#fynd-check-fit');
    await restarted(on);
    await until(async () => (await buttons(shop2)) === 0, 6000, 'the button gone');
    await sleep(2000);
    const view = await side.panel.evaluate(() => document.body.dataset.view);
    assert.ok(view === viewBefore || view === 'pageoff', `the panel left as it was, or saying access is off — not ${view}`);
    console.log(`\n        (this run: ${view === 'pageoff' ? 'the click came first: the panel opened and says access is off' : 'the new worker knew first: the click was refused, nothing opened'})`);
    assert.strictEqual(await pressedId(), pressBefore, 'no press kept');
    assert.strictEqual(readsStarted() - startReads, 0, 'no page read started');
    assert.strictEqual(compares().length - startCompares, 0, 'nothing compared');
  });

  await test('taken back, the toolbar’s way still works: a press (as background.js records one) on another page reads it and compares once in the same panel', async () => {
    assert.ok(side, 'the panel from the first click');
    const local = await on.context.newPage();
    const LOCAL = `${API.replace('localhost', '127.0.0.1')}/shop/hoodie`;
    await local.route(LOCAL, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE('extension-panel/variants-hoodie.html') }));
    await local.goto(LOCAL);
    const start = compares().length;
    await side.panel.evaluate(() => { document.getElementById('result-size').textContent = '(before)'; });
    await on.sw.evaluate(async (u) => {
      const t = (await chrome.tabs.query({})).find((x) => x.url === u);
      const pressed = { tabId: t.id, windowId: t.windowId, at: Date.now(), id: crypto.randomUUID() };
      await chrome.storage.session.set({ fyndPressed: pressed });
      await chrome.runtime.sendMessage({ type: 'fynd:read', tabId: t.id, windowId: t.windowId, pressId: pressed.id }).catch(() => null);
    }, local.url());
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 15000 });
    await sleep(1000);
    assert.strictEqual(compares().length - start, 1);
    await local.close();
  });

  await test('given again: registered once more, and exactly one button on every UNIQLO product tab still open — told where its script still ran, the script run where it never had (a tab opened while taken back) — never on another shop; a page’s own script can’t press it; a real click checks that product', async () => {
    const shop3 = await on.context.newPage();
    await shop3.goto(PRODUCT);
    await sleep(2000);
    assert.strictEqual(await buttons(shop3), 0, 'opened while taken back: no button');
    assert.strictEqual(await dev('addHostPermission', [on.id, 'https://www.uniqlo.com/*']), 'ok');
    assert.strictEqual(await has('https://www.uniqlo.com/*'), true);
    await until(async () => (await registered()).length === 1, 6000, 'registered again');
    await until(async () => (await side.panel.textContent('#pagebutton-access')) === 'UNIQLO access: Granted', 6000, 'the panel says granted (permissions.onAdded)');
    await until(async () => (await buttons(shop2)) === 1 && (await buttons(shop3)) === 1, 6000, 'the buttons back');
    await sleep(1500);
    assert.deepStrictEqual([await buttons(shop2), await buttons(shop3), await buttons(other)], [1, 1, 0], 'one each, none on another shop');
    /* the page's own script "clicking" Fynd's button: it can't reach into its closed shadow root, and a press is the shopper's click only */
    const pressBefore = await pressedId();
    await shop3.evaluate(() => { const h = document.getElementById('fynd-check-fit'); h.click(); h.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })); });
    await sleep(1200);
    assert.strictEqual(await pressedId(), pressBefore, 'no press from the page’s own script');
    const start = compares().length;
    await side.panel.evaluate(() => { document.getElementById('result-size').textContent = '(before)'; });
    await shop3.click('#fynd-check-fit');
    await side.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 15000 });
    const kept = await on.sw.evaluate(() => chrome.storage.session.get('fyndPressed').then((x) => x.fyndPressed));
    const tab3 = await on.sw.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.filter((t) => t.url === u).map((t) => t.id)), shop3.url());
    assert.ok(tab3.includes(kept.tabId), 'the press is the clicked tab’s');
    await sleep(1000);
    assert.strictEqual(compares().length - start, 1);
    await shop3.close(); await shop2.close(); await other.close(); await ext.close();
  });

  /* Chrome's permission API held, then made to fail, in the panel page itself (a STAND-IN for an API failure: Chrome
     gives no way to make it fail); each time asked again by the panel coming back into view (a visibilitychange event
     dispatched in the panel: a headless panel doesn't change visibility) */
  await test('the UNIQLO access status: “Checking access…” while Chrome is asked, Chrome’s answer when it comes (a late answer never over a newer one), “Unable to check access” when the API fails — asked again when the panel comes back into view, never asking Chrome for the permission itself', async () => {
    assert.ok(side, 'the panel from the first click');
    const before = await has('https://www.uniqlo.com/*');
    await side.panel.evaluate(() => {
      window.fyndRealContains = chrome.permissions.contains;
      window.fyndAsked = [];
      chrome.permissions.contains = (p) => new Promise((resolve, reject) => window.fyndAsked.push({ p, resolve, reject }));
      window.fyndRequested = 0;
      const request = chrome.permissions.request;
      chrome.permissions.request = (...a) => { window.fyndRequested += 1; return request.apply(chrome.permissions, a); };
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.deepStrictEqual([await side.panel.textContent('#pagebutton-access'), await side.panel.getAttribute('#pagebutton-access', 'data-state')], ['Checking access…', 'checking']);
    /* asked again before the first answer: the first, arriving late ("not granted"), is never drawn over the second */
    await side.panel.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    /* the UNIQLO button's own asks (the panel also asks about the universal button's permission: those answered as they come) */
    await side.panel.evaluate(() => {
      window.fyndUniqloAsks = () => window.fyndAsked.filter((a) => JSON.stringify(a.p.origins) === JSON.stringify(['https://www.uniqlo.com/*']));
      window.fyndAsked.filter((a) => !window.fyndUniqloAsks().includes(a)).forEach((a) => a.resolve(false));
      window.fyndUniqloAsks()[1].resolve(true);
    });
    await side.panel.waitForFunction(() => document.getElementById('pagebutton-access').dataset.state === 'granted', null, { timeout: 3000 });
    await side.panel.evaluate(() => { window.fyndUniqloAsks()[0].resolve(false); });
    await sleep(300);
    assert.strictEqual(await side.panel.textContent('#pagebutton-access'), 'UNIQLO access: Granted', 'the late answer is let go');
    /* the API fails */
    await side.panel.evaluate(() => { chrome.permissions.contains = () => Promise.reject(new Error('Chrome’s permission API failed (test stand-in)')); document.dispatchEvent(new Event('visibilitychange')); });
    await side.panel.waitForFunction(() => document.getElementById('pagebutton-access').dataset.state === 'error', null, { timeout: 3000 });
    assert.strictEqual(await side.panel.textContent('#pagebutton-access'), 'Unable to check access');
    /* Chrome's own API back: its real answer, asked again on coming into view */
    await side.panel.evaluate(() => { chrome.permissions.contains = window.fyndRealContains; document.dispatchEvent(new Event('visibilitychange')); });
    await side.panel.waitForFunction(() => document.getElementById('pagebutton-access').dataset.state !== 'checking' && document.getElementById('pagebutton-access').dataset.state !== 'error', null, { timeout: 3000 });
    assert.strictEqual(await side.panel.textContent('#pagebutton-access'), before ? 'UNIQLO access: Granted' : 'UNIQLO access: Not granted');
    assert.strictEqual(await side.panel.evaluate(() => window.fyndRequested), 0, 'Chrome is never asked for the permission by the status');
  });

  if (side) await side.cdp.close().catch(() => {});
  await on.context.close();

  section('the worker-restart race, forced: the click always reaches a worker that doesn’t yet know access was taken back (a copy whose restarted worker looks at the permission 4 s late)');
  const race = await launch(copy(API, true, { holdStartupCheck: true }));
  await answerShops(race.context);
  let raceSide = null;
  const raceShop = await race.context.newPage();
  const raceExt = await race.context.newPage();
  let raceTab = null;
  let raceEarlier = null;

  await test('set-up: allowed, a button on a UNIQLO product page, then access taken back through chrome://extensions and the button gone', async () => {
    await until(async () => (await race.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length === 1, 6000, 'registered');
    await raceShop.goto(PRODUCT);
    await raceShop.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    raceTab = await tabOf(race, raceShop);
    await race.sw.evaluate((g) => chrome.storage.local.set({ fyndGuestGarments: { v: 2, items: [{ id: 'g-race', type: 'hoodies', garment: g }] } }), HOODIE_KEPT);
    await raceExt.goto('chrome://extensions');
    const rdev = (fn, args) => raceExt.evaluate(({ fn, args }) => new Promise((res) => chrome.developerPrivate[fn](...args, () => res(chrome.runtime.lastError ? `error: ${chrome.runtime.lastError.message}` : 'ok'))), { fn, args });
    assert.strictEqual(await rdev('updateExtensionConfiguration', [{ extensionId: race.id, hostAccess: 'ON_SPECIFIC_SITES' }]), 'ok');
    for (const host of ['http://127.0.0.1/*', 'http://localhost/*']) assert.strictEqual(await rdev('addHostPermission', [race.id, host]), 'ok');
    assert.strictEqual(await race.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://www.uniqlo.com/*'] })), false);
    await until(async () => (await buttons(raceShop)) === 0, 6000, 'the button gone');
    assert.strictEqual(await panelOpen(race), false, 'no panel open yet');
  });

  await test('THE RACE, no panel open: a press kept a moment before, the worker stopped, a real click on a button left behind — the click starts a new worker that doesn’t know yet; the panel opens in the click and says Fynd’s access to UNIQLO is off; no press kept, nothing read or compared, the earlier press never picked up, the button gone', async () => {
    assert.ok(raceTab, 'the set-up');
    /* a press kept a moment before, unclaimed, in the same window, on a page Fynd may still read: a panel that took it would read and compare it */
    raceEarlier = await localShop(race, 'earlier');
    const early = await tabOf(race, raceEarlier);
    assert.strictEqual(early.windowId, raceTab.windowId, 'the same window: the panel would take it');
    const planted = { tabId: early.id, windowId: early.windowId, at: Date.now(), id: 'earlier-press' };
    await race.sw.evaluate((p) => chrome.storage.session.set({ fyndPressed: p }), planted);
    await leftBehind(race, raceShop);
    await stopWorker(race);
    const [startCompares, startReads] = [compares().length, readsStarted()];
    await raceShop.click('#fynd-check-fit');
    raceSide = await sidePanel(race.debug, race.id);
    assert.ok(raceSide, 'the panel opened, in the click (sidePanel.open before anything awaited, in a worker the click started)');
    await restarted(race);
    await raceSide.panel.waitForFunction(() => document.body.dataset.view === 'pageoff', null, { timeout: 8000 });
    assert.strictEqual(await raceSide.panel.textContent('#pageoff-title'), 'Fynd’s access to UNIQLO is off');
    assert.match(await raceSide.panel.textContent('#pageoff-text'), /Fynd hasn’t read this product and hasn’t compared anything\. To check it, click Fynd in Chrome’s toolbar/);
    assert.strictEqual(await raceSide.panel.isHidden('#v-reading'), true, 'no reading state');
    assert.strictEqual(await raceSide.panel.isHidden('#pagebutton'), false, 'the way to add the button back');
    assert.strictEqual(await raceSide.panel.textContent('#pagebutton-toggle'), 'Add the button on UNIQLO');
    await until(async () => (await buttons(raceShop)) === 0, 6000, 'the button gone');
    await sleep(2000);
    assert.strictEqual(await raceSide.panel.evaluate(() => document.body.dataset.view), 'pageoff', 'still: nothing came after');
    assert.deepStrictEqual(await session(race, 'fyndPressed'), planted, 'no press kept for the click');
    assert.notStrictEqual(await session(race, 'fyndPressUsed'), 'earlier-press', 'the earlier press never claimed');
    const mark = await session(race, 'fyndPagePress');
    assert.deepStrictEqual([Object.keys(mark).sort(), mark.tabId, mark.windowId], [['at', 'tabId', 'windowId'], raceTab.id, raceTab.windowId], 'the click marked: tab, window, time — no address');
    assert.strictEqual(readsStarted() - startReads, 0, 'no page read started');
    assert.strictEqual(compares().length - startCompares, 0, 'nothing compared');
  });

  await test('after it, the toolbar’s way (a press as background.js records one): the same panel reads that page and compares once', async () => {
    assert.ok(raceSide, 'the panel');
    const start = compares().length;
    await toolbarPress(race, raceEarlier);
    await raceSide.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 15000 });
    await sleep(1000);
    assert.strictEqual(compares().length - start, 1);
  });

  await test('THE RACE, panel open on a result: the worker stopped, a real click on a button left behind — the panel says Fynd’s access is off (the result set aside); no press kept, nothing read or compared; then the toolbar’s way compares again', async () => {
    assert.ok(raceSide, 'the panel');
    await leftBehind(race, raceShop);
    const pressBefore = (await session(race, 'fyndPressed')).id;
    await stopWorker(race);
    const [startCompares, startReads] = [compares().length, readsStarted()];
    await raceShop.click('#fynd-check-fit');
    await raceSide.panel.waitForFunction(() => document.body.dataset.view === 'pageoff', null, { timeout: 8000 });
    await restarted(race);
    await until(async () => (await buttons(raceShop)) === 0, 6000, 'the button gone');
    await sleep(1500);
    assert.strictEqual(await raceSide.panel.evaluate(() => document.body.dataset.view), 'pageoff');
    assert.strictEqual((await session(race, 'fyndPressed')).id, pressBefore, 'no press kept');
    assert.strictEqual(readsStarted() - startReads, 0, 'no page read started');
    assert.strictEqual(compares().length - startCompares, 0, 'nothing compared');
    await raceSide.panel.evaluate(() => { document.getElementById('result-size').textContent = '(before)'; });
    await toolbarPress(race, raceEarlier);
    await raceSide.panel.waitForFunction(() => document.body.dataset.view === 'results' && document.getElementById('result-size').textContent === 'L', null, { timeout: 15000 });
    await sleep(1000);
    assert.strictEqual(compares().length - startCompares, 1, 'the toolbar’s press compared once');
  });

  if (raceSide) await raceSide.cdp.close().catch(() => {});
  await race.context.close();

  section('reading the right tab: Fynd’s real toolbar action (DevTools Extensions.triggerAction, Chrome’s own onClicked and activeTab) and the on-page button’s real click');
  /* both launches: --enable-unsafe-extension-debugging, so DevTools may run the extension's toolbar action as a click would */
  const toolbarOf = async (L) => {
    const cdp = await L.context.browser().newBrowserCDPSession();
    return async (page) => {
      const tabs = (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos;
      const t = tabs.find((x) => x.url === page.url());
      assert.ok(t, `a tab target for ${page.url()}`);
      return cdp.send('Extensions.triggerAction', { id: L.id, targetId: t.targetId });
    };
  };
  const openPanel = async (L) => { const p = await sidePanel(L.debug, L.id); assert.ok(p, 'the panel opened'); return p; };
  const readFromExtension = (L, tabId) => L.sw.evaluate(async (id) => {
    try { const r = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => location.href }); return { ok: true, href: r[0].result }; }
    catch (err) { return { ok: false, name: err.name, message: err.message }; }
  }, tabId);
  const CANNOT = 'Cannot access contents of the page. Extension manifest must request permission to access the respective host.';

  /* G: Fynd holds https://www.uniqlo.com/* (a copy holding it from install, standing in for the shopper's yes) */
  const g = await launch(copy(API, true), ['--enable-unsafe-extension-debugging']);
  await answerShops(g.context);
  const gToolbar = await toolbarOf(g);
  let gSide = null;
  const gUq = await g.context.newPage();
  const gZara = await g.context.newPage();
  const gUq2 = await g.context.newPage();
  let gTabs = null;
  await test('granted: Chrome reports https://www.uniqlo.com/* held (permissions.contains, getAll) with scripting, and executeScript runs on the matching UNIQLO product tab', async () => {
    assert.strictEqual(await g.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://www.uniqlo.com/*'] })), true);
    const all = await g.sw.evaluate(() => chrome.permissions.getAll());
    assert.ok(all.origins.includes('https://www.uniqlo.com/*') && all.permissions.includes('scripting'), JSON.stringify(all));
    await until(async () => (await g.sw.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length === 1, 6000, 'registered');
    await gUq.goto(PRODUCT);
    await gUq.waitForSelector('#fynd-check-fit', { timeout: 8000 });
    await gZara.goto(OTHER_SHOP);
    await gUq2.goto(HALF_ZIP);
    /* Chrome hides the Zara tab's address from Fynd: it is the tab opened right after the UNIQLO one */
    const open = await g.sw.evaluate(() => chrome.tabs.query({}).then((ts) => ts.map((t) => ({ id: t.id, index: t.index, url: t.url || null }))));
    const uq = open.find((t) => t.url === PRODUCT);
    const zara = open.find((t) => t.index === uq.index + 1);
    assert.strictEqual(zara.url, null, 'the Zara tab’s address is hidden from Fynd');
    gTabs = { uq, zara, uq2: open.find((t) => t.url === HALF_ZIP) };
    assert.deepStrictEqual(await readFromExtension(g, gTabs.uq.id), { ok: true, href: PRODUCT });
  });

  await test('granted, the toolbar: Fynd’s own toolbar action on the UNIQLO tab opens the panel, keeps the press for that tab, and the panel reads that product', async () => {
    await gUq.bringToFront();
    await gToolbar(gUq);
    gSide = await openPanel(g);
    await gSide.panel.waitForFunction(() => ['review', 'results'].includes(document.body.dataset.view), null, { timeout: 15000 });
    assert.strictEqual(await gSide.panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie');
    assert.strictEqual((await session(g, 'fyndPressed')).tabId, gTabs.uq.id);
    /* the toolbar's press names the product it was made on, from the clicked tab's address as Chrome gives it */
    assert.strictEqual((await session(g, 'fyndPressed')).code, 'E475378-000');
  });

  await test('granted, the on-page button: a real click, another UNIQLO product in front — the panel reads the button’s own tab', async () => {
    await gSide.panel.evaluate(() => { document.getElementById('p-name').value = '(before)'; });
    await gUq2.bringToFront();
    await gUq.click('#fynd-check-fit');
    await gSide.panel.waitForFunction(() => document.getElementById('p-name').value === 'Illustrative Heavyweight Hoodie', null, { timeout: 15000 });
    assert.strictEqual((await session(g, 'fyndPressed')).tabId, gTabs.uq.id);
  });

  await test('another tab in front can’t take the product’s place: with Zara, then another UNIQLO product in front, “Read the page again” reads the tab the panel showed — no error, the same product', async () => {
    for (const front of [gZara, gUq2]) {
      await front.bringToFront();
      await gSide.panel.evaluate(() => { document.getElementById('p-name').value = '(before)'; });
      const again = await gSide.panel.evaluate(() => ['review-reread', 'result-reread', 'measure-reread', 'product-reread'].find((x) => { const b = document.getElementById(x); return b && b.offsetParent !== null; }));
      assert.ok(again, 'a read-again button on show');
      await gSide.panel.click(`#${again}`);
      await gSide.panel.waitForFunction(() => document.getElementById('p-name').value !== '(before)' || document.body.dataset.view === 'problem', null, { timeout: 15000 });
      assert.notStrictEqual(await gSide.panel.evaluate(() => document.body.dataset.view), 'problem', `${front.url()} in front`);
      assert.strictEqual(await gSide.panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie', `${front.url()} in front: still the product the panel showed`);
    }
  });

  await test('an origin Fynd was never given and never clicked on stays out of reach: executeScript on the Zara tab is refused with Chrome’s own words', async () => {
    assert.deepStrictEqual(await readFromExtension(g, gTabs.zara.id), { ok: false, name: 'Error', message: CANNOT });
  });
  if (gSide) await gSide.cdp.close().catch(() => {});
  await g.context.close();

  /* L: the extension as shipped, its site access set "On specific sites" with https://www.uniqlo.com/* added on
     chrome://extensions — what the shopper reported. Chrome lists the site there as allowed; its permissions API says
     Fynd doesn't hold it (an optional host isn't granted that way). Real Chrome state, nothing mocked. */
  const l = await launch(copy(API, false), ['--enable-unsafe-extension-debugging']);
  await answerShops(l.context);
  const lToolbar = await toolbarOf(l);
  let lSide = null;
  const lUq = await l.context.newPage();
  const lZara = await l.context.newPage();
  await test('UNIQLO added on chrome://extensions (“On specific sites”): the extensions page lists it as allowed, but Chrome’s permissions API says Fynd doesn’t hold it — so no button is registered, and executeScript on the UNIQLO tab without a click is refused with exactly the reported words', async () => {
    const ext = await l.context.newPage();
    await ext.goto('chrome://extensions');
    const dev = (fn, args) => ext.evaluate(({ fn, args }) => new Promise((res) => chrome.developerPrivate[fn](...args, () => res(chrome.runtime.lastError ? `error: ${chrome.runtime.lastError.message}` : 'ok'))), { fn, args });
    assert.strictEqual(await dev('updateExtensionConfiguration', [{ extensionId: l.id, hostAccess: 'ON_SPECIFIC_SITES' }]), 'ok');
    for (const host of ['http://127.0.0.1/*', 'http://localhost/*', 'https://www.uniqlo.com/*']) assert.strictEqual(await dev('addHostPermission', [l.id, host]), 'ok');
    const listed = await ext.evaluate((x) => new Promise((r) => chrome.developerPrivate.getExtensionInfo(x, (i) => r(i.permissions.runtimeHostPermissions.hosts.filter((h) => h.granted).map((h) => h.host)))), l.id);
    assert.ok(listed.includes('https://www.uniqlo.com/*'), `chrome://extensions lists it: ${JSON.stringify(listed)}`);
    await ext.close();
    assert.strictEqual(await l.sw.evaluate(() => chrome.permissions.contains({ origins: ['https://www.uniqlo.com/*'] })), false, 'Chrome’s permissions API');
    assert.ok(!(await l.sw.evaluate(() => chrome.permissions.getAll())).origins.includes('https://www.uniqlo.com/*'));
    await lUq.goto(PRODUCT);
    await lZara.goto(OTHER_SHOP);
    await sleep(2000);
    assert.strictEqual(await buttons(lUq), 0, 'no button: Fynd follows what Chrome’s permissions API says');
    const ids = await l.sw.evaluate(() => chrome.tabs.query({}).then((ts) => ts.sort((a, b) => a.index - b.index).map((t) => t.id)));
    /* Chrome hides the address of a tab Fynd may not read: the UNIQLO tab is the middle one of the three left (the first tab, UNIQLO, Zara) */
    const uqId = ids[ids.length - 2];
    assert.deepStrictEqual(await readFromExtension(l, uqId), { ok: false, name: 'Error', message: CANNOT });
  });

  await test('the same state, the toolbar: Chrome’s click grant (activeTab) still reads the UNIQLO product it was pressed on', async () => {
    await lUq.bringToFront();
    await lToolbar(lUq);
    lSide = await openPanel(l);
    await lSide.panel.waitForFunction(() => ['review', 'results'].includes(document.body.dataset.view), null, { timeout: 15000 });
    assert.strictEqual(await lSide.panel.inputValue('#p-name'), 'Illustrative Heavyweight Hoodie');
    /* with only the click's grant (no host permission), Chrome still gives onClicked the tab's address: the press names its product */
    assert.strictEqual((await session(l, 'fyndPressed')).code, 'E475378-000');
  });

  await test('a read Chrome refuses keeps what Chrome said: its name and exact message, the way it was asked, the tab, and the permission Chrome reports — never “[object Object]” — and the panel says UNIQLO’s access is what’s missing', async () => {
    /* the tab leaves UNIQLO and comes back: Chrome lets go of the click's grant on a new site */
    await lUq.goto(OTHER_SHOP);
    await lUq.goto(PRODUCT);
    const again = await lSide.panel.evaluate(() => ['review-reread', 'result-reread', 'measure-reread', 'product-reread'].find((x) => { const b = document.getElementById(x); return b && b.offsetParent !== null; }));
    await lSide.panel.click(`#${again}`);
    await lSide.panel.waitForFunction(() => document.body.dataset.view === 'problem', null, { timeout: 15000 });
    const diag = JSON.parse(await lSide.panel.textContent('#problem-diag'));
    assert.deepStrictEqual([diag.step, diag.name, diag.message], ['read the page', 'Error', CANNOT]);
    assert.ok(!JSON.stringify(diag).includes('[object Object]'));
    assert.deepStrictEqual([diag.extra.kind, diag.extra.how, diag.extra.url, diag.extra.lastReadUrl, diag.extra.uniqloPage, diag.extra.uniqloAllowed, diag.extra.scripting, diag.extra.pressedTab], ['no-access', 'retry', null, PRODUCT, true, false, true, true]);
    assert.strictEqual(typeof diag.extra.tabId, 'number');
    assert.strictEqual(await lSide.panel.textContent('#problem-title'), 'Chrome hasn’t given Fynd access to UNIQLO');
    assert.match(await lSide.panel.textContent('#problem-text'), /Click the Fynd button in Chrome’s toolbar on the product page to read it, or press “Add the button on UNIQLO” below/);
    assert.strictEqual(await lSide.panel.isHidden('#pagebutton'), false, 'the control to ask Chrome is there');
  });
  if (lSide) await lSide.cdp.close().catch(() => {});
  await l.context.close();

  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch((err) => { console.error(err); process.exit(1); });
