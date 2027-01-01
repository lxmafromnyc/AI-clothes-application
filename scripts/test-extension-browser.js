#!/usr/bin/env node
/* =========================================================
   Fynd — the browser extension, loaded in Chromium

     node scripts/test-extension-browser.js

   The unpacked extension (extension/) runs in Playwright's Chromium
   against fixture pages served from this machine
   (scripts/fixtures/extension/ — invented pages, each labelled as such;
   none is a real retailer's), and hands its charts to the real Find Fit
   page, served from this repository.

   Chrome grants activeTab only when a person presses the toolbar
   button, which a test can't do. So the suite loads a copy of the
   extension whose manifest also allows this machine's pages
   (http://127.0.0.1/*), opens its popup in a tab with ?tab=<id>, and
   presses "Check sizing with Fynd" there; everything after the grant —
   the collector, the popup, the payload, Find Fit — is the code as
   shipped. A second launch loads the extension exactly as shipped and
   shows that, without a press, it can read nothing.

   Nothing here reaches the network: Find Fit's sizing endpoint is
   answered in-process by api/_sizing/chart.js with a transport that
   refuses every shop.
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const REPO = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures/extension');
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); } catch (err) { chromium = null; }

process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'extension-test-secret-of-sufficient-length';
const charts = require('../api/_sizing/chart');
/* Find Fit's own calls about Fynd's records — the records list its search reads, a product's
   check, a comparison, the anonymous counters — answered by the real endpoint, in this process
   (so a test's in-memory approvals, fixtures/as-checked.js, are the ones it sees) */
const sizingHandler = require('../api/size-recommendation');
const { asChecked, UQ_PAIR } = require('./fixtures/as-checked');
const OWN_CALLS = ['records', 'check', 'compare', 'product', 'estimate', 'metrics', 'detail'];
charts.setTransport(async () => { throw new Error('unreachable'); });

let passed = 0;
const failures = [];
const out = (s) => process.stdout.write(s);
/* Send to Find Fit lives in the Fit panel's Settings & Store Access (sidepanel.html #settings): opened as the shopper opens it */
const showSettings = (panel) => panel.evaluate(() => { const d = document.getElementById('settings'); if (d && !d.open) d.open = true; });
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    out(`  ok    ${name}\n`);
  } catch (err) {
    failures.push(name);
    out(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 6).join('\n        ')}\n`);
  }
}
const section = (name) => out(`\n${name}\n`);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const apiAsked = [];
function serve() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/size-recommendation') {
      /* Find Fit's wardrobe anchors load on every visit too — Fynd's own
         records, nothing about the shopper or the product: the real
         records' answer, and not counted as a lookup */
      if (u.searchParams.has('anchors')) {
        const records = require('../api/_sizing/records');
        const anchors = records.RECORDS.map(records.summary).filter((r) => r.comparable).map(({ id, brand, name, category, line, region, sizes, url }) => ({ id, brand, name, category, line, region, sizes, url }));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ anchors }));
      }
      /* Find Fit's brand menu and product list load on every visit:
         answered by the real brand modules, and not counted as lookups */
      if (u.searchParams.has('brands') || (u.searchParams.has('brand') && !u.searchParams.has('item') && !u.searchParams.has('detail'))) {
        const brands = require('../api/_sizing/brands');
        const brand = brands.get(u.searchParams.get('brand'));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(u.searchParams.has('brands') ? { brands: brands.list(), planned: brands.PLANNED } : { brand: { id: brand.id, name: brand.name, coverage: brand.coverage }, products: brand.products() }));
      }
      if (OWN_CALLS.some((k) => u.searchParams.has(k))) {
        req.query = Object.fromEntries(u.searchParams);
        res.status = (code) => { res.statusCode = code; return res; };
        res.json = (payload) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
        try { await sizingHandler(req, res); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
        return undefined;
      }
      apiAsked.push(u.search);
      const chart = await charts.chartFor(u.searchParams.get('chart'), { noCache: true });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ chart }));
    }
    if (u.pathname.startsWith('/api/')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"not here"}'); }
    const base = u.pathname.startsWith('/fixtures/') ? FIXTURES : REPO;
    const rel = u.pathname.startsWith('/fixtures/') ? u.pathname.slice('/fixtures/'.length) : u.pathname.slice(1) || 'index.html';
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    return fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* the extension as shipped, plus this machine's pages, pointed at this
   machine's Find Fit */
function testCopy(site) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynd-ext-'));
  fs.cpSync(path.join(REPO, 'extension'), dir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'config.js'), `const FYND_SITE = '${site}';\n`);
  return dir;
}

async function launch(extDir) {
  const context = await chromium.launchPersistentContext('', {
    executablePath: CHROME,
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
  });
  const page = await context.newPage();
  await page.goto('chrome://extensions');
  const id = await page.evaluate(() => new Promise((r) => chrome.management.getAll((all) => r((all.find((x) => x.name.startsWith('Fynd')) || {}).id))));
  await page.close();
  return { context, id };
}

(async () => {
  if (!chromium || !fs.existsSync(CHROME)) {
    console.log('Chromium could not launch here — skipping extension browser tests.');
    return;
  }
  const server = await serve();
  const site = `http://127.0.0.1:${server.address().port}`;
  const extDir = testCopy(site);
  let ext;
  try {
    ext = await launch(extDir);
  } catch (err) {
    console.log(`Chromium could not launch here — skipping extension browser tests. (${err.message})`);
    server.close();
    return;
  }
  const { context, id } = ext;

  /* a fixture in one tab, the popup in another, aimed at the first */
  async function check(fixture, expect) {
    const shop = await context.newPage();
    await shop.goto(fixture.startsWith('chrome') || fixture.startsWith('about') ? fixture : `${site}/fixtures/${fixture}`);
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 600 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    const target = shop.url();
    const tabId = await popup.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u || t.pendingUrl === u) || {}).id))), target);
    await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
    assert.strictEqual(await popup.textContent('#check'), 'Check sizing with Fynd');
    await popup.click('#check');
    await popup.waitForFunction((states) => states.includes(document.body.dataset.state), expect || ['result', 'choose', 'problem']);
    return { shop, popup };
  }
  const visible = (popup) => popup.innerText('#result');

  section('reading a product page in the browser (fixture pages, not real retailers)');

  await test('one clear table: the chart as published, its unit and type, from this page, unverified', async () => {
    const { shop, popup } = await check('one-table.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result');
    assert.strictEqual(await popup.textContent('#result-title'), 'Illustrative Brand · Illustrative Garment Tee');
    assert.strictEqual(await popup.getAttribute('#result-product a', 'href'), `${site}/products/garment-tee`, 'the canonical page, without tracking');
    assert.strictEqual(await popup.textContent('#result .size-chart-name'), 'Finished-garment measurements');
    assert.match(await popup.textContent('#result .size-chart-unit'), /centimetres, as published/);
    const rows = await popup.$$eval('#result tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
    assert.deepStrictEqual(rows, [['S', '51', '70'], ['M', '54', '72'], ['L', '57', '74']]);
    assert.strictEqual(await popup.textContent('#result .size-chart-caveat'), 'Read from the product page open in your browser. Not checked by Fynd.');
    const facts = await popup.$$eval('#result-body > .size-chart-facts > *', (ns) => ns.map((n) => n.textContent));
    assert.deepStrictEqual(facts, ['Fit, as the page says', 'Relaxed']);
    await popup.click('#result .size-chart-details summary');
    const details = await popup.innerText('#result .size-chart-details');
    assert.match(details, /Finished-garment measurements are available for chest width and body length only\./);
    assert.match(details, /Not verified — read automatically just now/);
    assert.strictEqual(await popup.isHidden('#other'), true, 'one table: nothing to choose');
    await shop.close();
    await popup.close();
  });

  await test('several tables, one of them a size chart: that one, and only that one', async () => {
    const { shop, popup } = await check('multi-table.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result');
    assert.strictEqual(await popup.textContent('#result .size-chart-name'), 'Body measurements');
    assert.deepStrictEqual(await popup.$$eval('#result thead th', (ns) => ns.map((n) => n.textContent)), ['Size', 'Chest (in)', 'Waist (in)']);
    assert.ok(!/Region|Wash/.test(await visible(popup)));
    await popup.click('#result .size-chart-details summary');
    assert.match(await popup.innerText('#result .size-chart-details'), /This is a body-size chart, not the physical dimensions of the garment\./);
    await shop.close();
    await popup.close();
  });

  await test('a size guide the shopper opened in a dialog: read from there, labelled as the retailer’s size guide — the hidden table ignored', async () => {
    const { shop, popup } = await check('modal-guide.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result');
    assert.strictEqual(await popup.textContent('#result .size-chart-kind'), 'Body measurements — the body each size fits, not the garment');
    assert.match(await popup.textContent('#result .size-chart-unit'), /inches, as published/);
    const rows = await popup.$$eval('#result tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
    assert.deepStrictEqual(rows[1], ['M', '37 ¾ - 41', '31 - 34']);
    assert.strictEqual(await popup.textContent('#result .size-chart-caveat'), 'Read from the retailer’s size guide open in your browser — possibly a general chart. Not checked by Fynd.');
    assert.strictEqual(await popup.isVisible('#other'), true, 'the hidden table can still be chosen');
    await shop.close();
    await popup.close();
  });

  await test('no unit and no word for what it measures: shown, marked unknown, never guessed', async () => {
    const { shop, popup } = await check('ambiguous.html');
    assert.strictEqual(await popup.textContent('#result .size-chart-name'), 'Measurements');
    assert.match(await popup.textContent('#result .size-chart-kind'), /^Not stated/);
    assert.match(await popup.textContent('#result .size-chart-unit'), /not stated — check the source/);
    await popup.click('#result .size-chart-details summary');
    assert.match(await popup.innerText('#result .size-chart-details'), /The table’s measurement type could not be established from the page\./);
    await shop.close();
    await popup.close();
  });

  await test('two size charts in view: the shopper chooses; nothing is picked for them', async () => {
    const { shop, popup } = await check('two-charts.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'choose');
    const choices = await popup.$$eval('.pop-choice-name', (ns) => ns.map((n) => n.textContent));
    assert.deepStrictEqual(choices, ['Jacket — garment measurements (cm)', 'Pants — garment measurements (cm)']);
    await popup.click('.pop-choice >> nth=1');
    await popup.waitForFunction(() => document.body.dataset.state === 'result');
    assert.deepStrictEqual(await popup.$$eval('#result thead th', (ns) => ns.map((n) => n.textContent)), ['Size', 'Waist width', 'Inseam']);
    await popup.click('#other-button');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'choose');
    await shop.close();
    await popup.close();
  });

  await test('a body chart and a product-size chart on one page: each labelled by its own heading — the body one never speaks for the garment one', async () => {
    const { shop, popup } = await check('body-and-product.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'choose');
    await popup.click('.pop-choice >> nth=0');
    await popup.waitForFunction(() => document.body.dataset.state === 'result');
    const first = await popup.textContent('#result .size-chart-name');
    await popup.click('#other-button');
    await popup.click('.pop-choice >> nth=1');
    await popup.waitForFunction(() => document.body.dataset.state === 'result');
    const second = await popup.textContent('#result .size-chart-name');
    assert.deepStrictEqual([first, second].sort(), ['Body measurements', 'Finished-garment measurements']);
    const garmentHead = second === 'Finished-garment measurements' ? 1 : 0;
    await popup.click('#other-button');
    await popup.click(`.pop-choice >> nth=${garmentHead}`);
    await popup.waitForFunction(() => document.body.dataset.state === 'result');
    assert.deepStrictEqual(await popup.$$eval('#result thead th', (ns) => ns.map((n) => n.textContent)), ['Size', 'Body length', 'Body width', 'Sleeve length']);
    await shop.close();
    await popup.close();
  });

  await test('a tabbed size guide open on Body Size: its Product Size tab is the chart, each table named by its own tab', async () => {
    const { shop, popup } = await check('tabbed-guide.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result', 'no question asked: the garment tab of the open guide');
    assert.strictEqual(await popup.textContent('#result .size-chart-name'), 'Finished-garment measurements');
    assert.match(await popup.textContent('#result .size-chart-unit'), /inches, as published/);
    assert.deepStrictEqual(await popup.$$eval('#result thead th', (ns) => ns.map((n) => n.textContent)), ['Size', 'Length (back)', 'Shoulder width (seam to seam)', 'Chest', 'Sleeve Length (center back)']);
    assert.deepStrictEqual(await popup.$$eval('#result tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), [['S', '26', '21', '23', '33'], ['M', '27', '22', '24', '34'], ['L', '28', '23', '25', '35']]);
    /* the body tab is still there to choose, saying what it measures */
    await popup.click('#other-button');
    const choices = await popup.$$eval('.pop-choice', (bs) => bs.map((b) => b.innerText.replace(/\s+/g, ' ')));
    assert.strictEqual(choices.length, 2);
    assert.match(choices[0], /^Product Size Garment measurements · 3 sizes/);
    assert.match(choices[1], /^Body Size Body measurements · 3 sizes · Chest · in the open size guide/);
    await shop.close();
    await popup.close();
  });

  await test('a guide that draws only the chosen tab: on Body Size the popup says the garment’s own aren’t there; the shopper picks Product Size, checks again, inspects it, and hands Find Fit only that chart', async () => {
    const { shop, popup } = await check('one-tab-at-a-time.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result');
    assert.strictEqual(await popup.textContent('#result .size-chart-name'), 'Body measurements');
    assert.strictEqual(await popup.textContent('#result .size-chart-missing'), 'Product measurements: none in the table read from your browser. If the retailer’s size guide has a Product Size tab, open it and check again.');
    await popup.close();
    /* the shopper chooses Product Size on the retailer's own page; Fynd clicks nothing */
    await shop.click('#tab-product');
    const again = await context.newPage();
    await again.goto(`chrome-extension://${id}/popup.html`);
    const tabId = await again.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), shop.url());
    await again.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
    await again.click('#check');
    await again.waitForFunction(() => document.body.dataset.state === 'result');
    /* what was read, to inspect before handing it on: the garment's own table, its tab's words, its units and methods */
    assert.strictEqual(await again.textContent('#result .size-chart-name'), 'Finished-garment measurements');
    assert.strictEqual(await again.$$eval('#result .size-chart-missing', (ns) => ns.length), 0);
    assert.deepStrictEqual(await again.$$eval('#result thead th', (ns) => ns.map((n) => n.textContent)), ['Size', 'Length (back)', 'Shoulder width', 'Chest', 'Sleeve length (center back)']);
    assert.deepStrictEqual(await again.$$eval('#result tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))),
      [['S', '27', '22 1/2', '23 1/2', '33 1/2'], ['M', '28', '23', '24 1/2', '34 1/2'], ['L', '29 1/2', '24', '26', '35 1/2']]);
    assert.match(await again.textContent('#result .size-chart-unit'), /inches, as published/);
    assert.match(await again.textContent('#result .size-chart-method'), /^How it’s measured, in the page’s words — Sleeve length \(center back\): center back$/);
    assert.strictEqual(await again.getAttribute('#result-product a', 'href'), 'https://shop.example.test/products/FIX-HOOD-8/00', 'tied to the product’s canonical page');
    /* (handing the chart to Find Fit is deferred with the extension's other changes: Find Fit now takes its item by hand) */
    await shop.close();
    await again.close();
  });

  await test('sizes but no measurements: labels only, said plainly', async () => {
    const { shop, popup } = await check('labels-only.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-result'), 'labels-only');
    assert.match(await visible(popup), /Sizes listed: XS, S, M, L, XL — the page gives no measurements\./);
    assert.strictEqual(await popup.$$eval('#result table', (ns) => ns.length), 0);
    await shop.close();
    await popup.close();
  });

  await test('a size-guide link that isn’t open: asks the shopper to open it and check again; no chart', async () => {
    const { shop, popup } = await check('guide-closed.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-result'), 'unavailable');
    assert.strictEqual(await popup.textContent('#result .size-chart-status'), 'No sizing chart found on this page');
    assert.match(await popup.textContent('#result .size-chart-note'), /Open the retailer’s size guide on the page, then check again\./);
    /* nothing handed to Find Fit: no button that would do nothing, and what to do instead */
    assert.strictEqual(await popup.$('#open-fynd'), null);
    assert.match(await popup.textContent('#open-note'), /^This page shows no measurements to compare\. Find Fit needs a size’s finished-garment measurements, entered by hand from the product’s chart\.$/);
    await shop.close();
    await popup.close();
  });

  await test('a chart drawn from <div>s with ARIA table roles (role="table", "row", "columnheader", "rowheader", "cell"): read like a <table>, every heading and value as the page has it', async () => {
    /* scripts/fixtures/fit-panel/shop/grid-tee.html, served from the repository root */
    const { shop, popup } = await check('../scripts/fixtures/fit-panel/shop/grid-tee.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result');
    /* what collect.js read: the fixture's own rows, in order, its aria-labelledby heading as the caption */
    const collected = await popup.evaluate(async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: fyndCollect }))[0].result,
      Number(new URL(popup.url()).searchParams.get('tab')));
    const GRID = [
      ['Size', 'Chest width (flat)', 'Front length (from high point of shoulder)', 'Shoulder width (seam to seam)'],
      ['S', '49', '69', '44'], ['M', '52', '71', '46'], ['L', '56', '73', '48'], ['XL', '60', '75', '50']];
    assert.strictEqual(collected.tables.length, 1);
    const t = collected.tables[0];
    assert.deepStrictEqual(t.grid, GRID);
    assert.deepStrictEqual(t.rows, GRID);
    assert.deepStrictEqual([t.caption, t.heading, t.visible, t.inDialog, t.unitSwitch], ['Product measurements (cm)', 'Product measurements (cm)', true, false, null]);
    assert.match(t.before, /Product measurements \(cm\) Measured flat, the garment itself\.$/);
    /* the popup's parser (vendor/fynd-payload.js on vendor/sizing-tables.js): one confident garment chart, in cm */
    const found = await popup.evaluate((raw) => FyndPayload.candidates(raw), collected);
    assert.strictEqual(found.confident, true);
    assert.strictEqual(found.list.length, 1);
    const ROWS = [{ size: 'S', values: ['49', '69', '44'] }, { size: 'M', values: ['52', '71', '46'] }, { size: 'L', values: ['56', '73', '48'] }, { size: 'XL', values: ['60', '75', '50'] }];
    assert.deepStrictEqual(found.list[0].chart, {
      measures: 'finished-garment', title: 'Product measurements (cm)', unit: 'cm',
      columns: GRID[0].slice(1), rows: ROWS,
      methods: ['laid flat (said of the whole table)', 'high point of shoulder', 'seam to seam'] });
    /* the panel's reading (extension/extract.js) of the same collection: each column's measurement and the method its words state */
    const X = require('../extension/extract.js');
    const read = X.charts(collected);
    assert.deepStrictEqual([read.confident, read.list.length, read.unread.length], [true, 1, 0]);
    assert.deepStrictEqual(X.planColumns(read.list[0]).map((c) => [c.header, c.dim, c.method]), [
      ['Chest width (flat)', 'chestWidth', 'flat-width-armpit-to-armpit'],
      ['Front length (from high point of shoulder)', 'bodyLength', 'high-point-shoulder-to-hem'],
      ['Shoulder width (seam to seam)', 'shoulderWidth', 'seam-to-seam']]);
    const review = X.startReview(read.list[0], X.detectProduct(collected), t);
    assert.deepStrictEqual(review.rows.map((r) => [r.size, review.columns.map((c) => r.cells[c.index].value)]),
      [['S', [49, 69, 44]], ['M', [52, 71, 46]], ['L', [56, 73, 48]], ['XL', [60, 75, 50]]]);
    /* what the shopper sees: the same headings and values, as published, not checked by Fynd */
    assert.strictEqual(await popup.textContent('#result .size-chart-name'), 'Finished-garment measurements');
    assert.match(await popup.textContent('#result .size-chart-unit'), /centimetres, as published/);
    assert.deepStrictEqual(await popup.$$eval('#result thead th', (ns) => ns.map((n) => n.textContent)), GRID[0]);
    assert.deepStrictEqual(await popup.$$eval('#result tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), GRID.slice(1));
    assert.strictEqual(await popup.textContent('#result .size-chart-caveat'), 'Read from the product page open in your browser. Not checked by Fynd.');
    await shop.close();
    await popup.close();
  });

  await test('a chart drawn without a table, beside a table that isn’t a size chart: nothing extracted, and why', async () => {
    const { shop, popup } = await check('unsupported.html');
    assert.strictEqual(await popup.getAttribute('body', 'data-result'), 'unavailable');
    assert.strictEqual(await popup.textContent('#result .size-chart-note'), 'The product page doesn’t include a sizing chart Fynd can read.');
    assert.match(await popup.textContent('#result .size-chart-hint'), /If the retailer has a size guide button, open it on the page, then check again\./);
    assert.strictEqual(await popup.$$eval('#result table', (ns) => ns.length), 0);
    await shop.close();
    await popup.close();
  });

  await test('malformed page: broken JSON-LD, a table with a form field, markup and junk in cells — no field read, nothing run, only real rows kept', async () => {
    let dialogs = 0;
    context.on('page', (p) => p.on('dialog', (d) => { dialogs += 1; d.dismiss(); }));
    const { shop, popup } = await check('malformed.html');
    shop.on('dialog', (d) => { dialogs += 1; d.dismiss(); });
    popup.on('dialog', (d) => { dialogs += 1; d.dismiss(); });
    const collected = await popup.evaluate(async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: fyndCollect }))[0].result,
      Number(new URL(popup.url()).searchParams.get('tab')));
    const all = JSON.stringify(collected);
    assert.ok(!/hunter2|4111111111111111|typed-secret/.test(all), 'no field value or typed text is read');
    assert.strictEqual(collected.tables.length, 1, 'the table holding a field is skipped');
    assert.strictEqual(collected.product.name, 'Illustrative Vest', 'broken JSON-LD is passed over');
    const rows = await popup.$$eval('#result tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
    assert.deepStrictEqual(rows, [['S', '36'], ['M', '38']], 'the row with no number and the notes column are left out');
    assert.strictEqual(await popup.$$eval('#result img, #result script', (ns) => ns.length), 0);
    assert.strictEqual(dialogs, 0, 'nothing from the page ran');
    await shop.close();
    await popup.close();
  });

  await test('a page the extension may not read: says so, safely', async () => {
    for (const where of ['chrome://version/', 'about:blank']) {
      const { shop, popup } = await check(where, ['problem']);
      assert.strictEqual(await popup.textContent('#problem-title'), 'Fynd can’t read this page');
      assert.match(await popup.textContent('#problem-text'), /web pages|Chrome doesn’t let extensions read this page/);
      await shop.close();
      await popup.close();
    }
  });

  section('Compare in Find Fit: one handover, only of a garment chart Find Fit can set out (fixture pages, not real retailers)');

  const Payload = require('../assets/fynd-payload.js');
  const collectIn = (popup) => popup.evaluate(async (tabId) => (await chrome.scripting.executeScript({ target: { tabId }, func: fyndCollect }))[0].result,
    Number(new URL(popup.url()).searchParams.get('tab')));
  const IMG = 'https://img.shop.example.test/harbour-fleece-hoodie/front.jpg';
  const LD_IMG = 'https://img.shop.example.test/harbour-fleece-hoodie/ld.jpg';
  const PRODUCT = 'https://shop.example.test/products/harbour-fleece-hoodie';

  await test('the product as the page names it: title, brand, code, SKU, its canonical https address without tracking, and its og:image — https only, else its Product image, else none', async () => {
    const { shop, popup } = await check('handoff-hoodie.html');
    const got = await collectIn(popup);
    assert.deepStrictEqual([got.product.name, got.product.brand, got.product.code, got.product.sku, got.product.imageUrl, got.product.from.image],
      ['Harbour Fleece Hoodie', 'Illustrative Brand', 'IB-HFH-24', 'IB-HFH-24-NVY-M', IMG, 'meta']);
    assert.strictEqual(Payload.pageUrl(got.canonical), PRODUCT);
    /* an http og:image is never taken: the Product's own https image instead */
    await shop.evaluate(() => document.querySelector('meta[property="og:image"]').setAttribute('content', 'http://img.shop.example.test/harbour-fleece-hoodie/front.jpg'));
    const http = await collectIn(popup);
    assert.deepStrictEqual([http.product.imageUrl, http.product.from.image], [LD_IMG, 'json-ld']);
    /* neither https: no image at all, nothing made up */
    await shop.evaluate(() => { const s = document.querySelector('script[type="application/ld+json"]'); const d = JSON.parse(s.textContent); d.image = 'http://img.shop.example.test/x.jpg'; s.textContent = JSON.stringify(d); });
    assert.strictEqual((await collectIn(popup)).product.imageUrl, null);
    await shop.close();
    await popup.close();
  });

  await test('a garment chart with every method stated: Compare in Find Fit, and a press opens Find Fit with exactly that chart in #fynd-chart= — nothing else from the page; the garment owned found by search (UNIQLO pair checked in memory), the chart compared only after the tick, by the server\'s decision', () => asChecked(UQ_PAIR, async () => {
    const { shop, popup } = await check('handoff-hoodie.html');
    let opened = null;
    try {
      assert.strictEqual(await popup.getAttribute('body', 'data-state'), 'result');
      assert.strictEqual(await popup.isVisible('#open-findfit'), true);
      assert.strictEqual((await popup.textContent('#open-findfit')).trim(), 'Compare in Find Fit');
      assert.match(await popup.textContent('#open-note'), /for you to check against the product page before anything is compared\. Nothing is saved\./);
      /* the address the press hands Chrome (recorded, then opened as asked) */
      await popup.evaluate(() => {
        const create = chrome.tabs.create.bind(chrome.tabs);
        window.handedOn = [];
        chrome.tabs.create = (o) => { window.handedOn.push(o.url); return create(o); };
      });
      [opened] = await Promise.all([context.waitForEvent('page'), popup.click('#open-findfit')]);
      const handed = await popup.evaluate(() => window.handedOn);
      assert.strictEqual(handed.length, 1, 'one tab, on one press');
      const u = new URL(handed[0]);
      assert.strictEqual(`${u.origin}${u.pathname}`, `${site}/index.html`, 'Find Fit, on the configured site');
      assert.strictEqual(u.search, '');
      const m = /^#fynd-chart=([A-Za-z0-9_-]+)$/.exec(u.hash);
      assert.ok(m, handed[0].slice(0, 120));
      /* the real Find Fit opened it: the fragment gone from its address at once, the chart kept as the
         item being considered — never the garment owned. Step 2 waits for that garment, nothing compared */
      const compares = [];
      opened.on('request', (r) => { if (/[?&]compare=1/.test(r.url())) compares.push({ url: r.url(), body: r.postDataJSON() }); });
      await opened.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
      assert.strictEqual(new URL(opened.url()).hash, '');
      assert.deepStrictEqual(await opened.evaluate(() => [document.getElementById('ff-step-target').hidden, document.getElementById('ff-next').disabled, window.FindFitReference.current(), window.FindFitItem.state()]), [true, true, null, 'assisted'], 'the imported chart: the item, held in step 2 — no garment of the shopper’s');
      /* step 1 has no measurement form: the garment owned is found by search, its label size pressed, then Use */
      assert.deepStrictEqual(await matched(opened, '#ffr-manual-link, #ffr-manual, input[data-measure], input[name="ff-unit"], #ffi-chart-paste:not([hidden]), #ff-manual'), [], 'no measurement form');
      await opened.waitForSelector('#ffr-search');
      await opened.fill('#ffr-search', 'uniqlo sweatshirt');
      await opened.waitForSelector('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
      await opened.click('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
      await opened.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await opened.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      await opened.waitForSelector('#ffr-held:not([hidden]):not([data-status="checking"])', { state: 'attached' });
      assert.strictEqual(await opened.getAttribute('#ffr-held', 'data-status'), 'checked', 'the server says Fynd holds checked measurements for it (in this test\'s memory only)');
      assert.deepStrictEqual(compares, [], 'nothing compared before the garment is used');
      for (let i = 0; i < 50; i += 1) {
        await opened.click('#ffr-use');
        const waiting = await opened.evaluate(() => { const n = document.getElementById('ffr-use-note'); return Boolean(n && !n.hidden && /still checking/.test(n.textContent)); });
        if (!waiting) break;
        await opened.waitForTimeout(100);
      }
      await opened.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      /* Use opens step 2 by itself, naming the garment */
      await opened.waitForSelector('#ff-step-target:not([hidden])');
      assert.match(await opened.textContent('#ff-against-text'), /^Selected reference garment: UNIQLO .+ · Size M$/);
      /* step 2 open: the imported chart, as it came — its name, provenance and numbers, the tick still asked */
      await opened.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.strictEqual(await opened.textContent('#ffi-head .ffi-provenance'), 'Shopper-imported chart — not verified by Fynd');
      assert.strictEqual(await opened.textContent('#ffi-head .ffi-name'), 'Harbour Fleece Hoodie');
      assert.deepStrictEqual(await opened.$$eval('#ffi-details tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), [['S', '54', '68', '60'], ['M', '57', '70', '61'], ['L', '60', '72', '62']]);
      assert.strictEqual(await opened.isChecked('#ffi-confirm'), false, 'confirmed only by the shopper');
      assert.strictEqual(await opened.evaluate(() => window.FindFitItem.ready()), false, 'not ready until the shopper ticks');
      /* the garment owned is the exact product picked, by its label size — never the chart */
      const owned = await opened.evaluate(() => window.FindFitReference.current().garment.anchor);
      assert.deepStrictEqual([owned.brand, owned.size, owned.product.url, owned.measurements], ['UNIQLO', 'M', 'https://www.uniqlo.com/us/en/products/E475377-000/00', undefined]);
      await opened.waitForTimeout(300);
      assert.deepStrictEqual(compares, [], 'nothing compared because a chart was imported');
      /* the tick: compared once, on the server — the imported chart as the item, the garment by its product and size */
      const answered = opened.waitForResponse((r) => /[?&]compare=1/.test(r.url())).then((r) => r.json());
      await opened.check('#ffi-confirm');
      const answer = await answered;
      await opened.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.strictEqual(compares.length, 1, 'compared once');
      assert.match(compares[0].url, /[?&]candidate=1/);
      assert.deepStrictEqual(compares[0].body.chart.sizes.map((x) => x.size), ['S', 'M', 'L'], 'the imported chart, every size');
      assert.deepStrictEqual([compares[0].body.reference.garment.anchor.size, compares[0].body.reference.garment.anchor.measurements], ['M', undefined], 'no chart value in the garment owned');
      /* the server's decision alone: the fixture chart measures the length and sleeve from the shoulder, UNIQLO's
         record from the centre back — too few in common, INSUFFICIENT_DATA — so no size: the neutral line only */
      assert.deepStrictEqual([answer.decision.outcome, answer.decision.size], ['INSUFFICIENT_DATA', null]);
      assert.strictEqual(await opened.getAttribute('#fit-compare', 'data-verdict'), 'estimate-unavailable');
      assert.strictEqual(await opened.textContent('#fit-compare .fit-compare-title'), 'No automatic size match yet');
      assert.strictEqual(await opened.$$eval('#fit-compare .fit-compare-recommended, #fit-compare .ff-estimate-title, #fit-compare .fit-compare-closest', (ns) => ns.length), 0, 'no size made up');
      const read = Payload.decode(m[1]);
      assert.ok(read.payload, read.error);
      const p = read.payload;
      assert.deepStrictEqual(Object.keys(p).sort(), ['chart', 'fit', 'guide', 'kind', 'page', 'product', 'readAt', 'retailer', 'sizes', 'v']);
      assert.deepStrictEqual(p.product, { name: 'Harbour Fleece Hoodie', brand: 'Illustrative Brand', code: 'IB-HFH-24', sku: 'IB-HFH-24-NVY-M', imageUrl: IMG });
      assert.deepStrictEqual(p.page, { url: PRODUCT, title: 'Harbour Fleece Hoodie | Illustrative Shop' });
      assert.deepStrictEqual(p.chart, {
        where: 'product-page', measures: 'finished-garment', unit: 'cm', title: 'Garment measurements (cm)',
        columns: ['Chest width (flat)', 'Length (from high point of shoulder)', 'Sleeve length (from shoulder seam)'],
        rows: [{ size: 'S', values: ['54', '68', '60'] }, { size: 'M', values: ['57', '70', '61'] }, { size: 'L', values: ['60', '72', '62'] }],
        methods: ['laid flat (said of the whole table)', 'high point of shoulder', 'from shoulder seam'],
        caption: 'Garment measurements (cm)' });
      assert.deepStrictEqual(Payload.nearbyOnly(p.chart), [], 'the chart itself says garment, its unit and every method');
      assert.strictEqual(Payload.readyForFindFit(p), true);
      /* no page HTML, scripts, cookies or form values travel with it */
      assert.ok(!/<|script|cookie|FIXTURE/i.test(JSON.stringify(p)));
    } finally {
      /* closed even when an assertion fails, so no later test finds this tab instead of its own */
      for (const tab of [opened, shop, popup]) if (tab) await tab.close().catch(() => {});
    }
  }));

  await test('no Compare in Find Fit for a body chart, a chart missing a stated method, a label only text near the table gives, a shop’s home page or an http product page — and none for a page without that chart (Check again forgets it)', async () => {
    const { shop, popup } = await check('handoff-hoodie.html');
    assert.strictEqual(await popup.isVisible('#open-findfit'), true);
    const again = async (change) => {
      await shop.evaluate(change);
      /* the last result is no answer: wait for this read's own */
      await popup.evaluate(() => { document.body.dataset.state = 'stale'; });
      await popup.click('#again');
      await popup.waitForFunction(() => document.body.dataset.state === 'result');
      return popup.isVisible('#open-findfit');
    };
    /* a method no longer stated: Find Fit couldn't set it out without guessing */
    assert.strictEqual(await again(() => { document.querySelector('th:nth-child(4)').textContent = 'Sleeve length'; }), false, 'a method not stated');
    await shop.reload();
    assert.strictEqual(await again(() => { document.querySelector('link[rel="canonical"]').setAttribute('href', 'https://shop.example.test/'); }), false, 'a home page');
    await shop.reload();
    assert.strictEqual(await again(() => { document.querySelector('link[rel="canonical"]').setAttribute('href', 'http://shop.example.test/products/harbour-fleece-hoodie'); }), false, 'http');
    await shop.reload();
    assert.strictEqual(await again(() => { document.querySelector('caption').textContent = 'Body measurements (cm)'; document.querySelector('p:not(.fixture-banner)').textContent = 'Measure your body.'; }), false, 'a body chart');
    await shop.reload();
    /* "garment" and the unit said only by a heading above the table, not by the chart itself */
    assert.strictEqual(await again(() => { const c = document.querySelector('caption'); document.querySelector('h2').textContent = c.textContent; c.remove(); }), false, 'only text near the table');
    await shop.close();
    await popup.close();
    /* invented pages already in the suite: a body chart, and a garment chart on an http page */
    for (const page of ['multi-table.html', 'one-table.html']) {
      const other = await check(page);
      assert.strictEqual(await other.popup.isVisible('#open-findfit'), false, page);
      assert.match(await other.popup.textContent('#open-note'), /enter its finished-garment measurements|no measurements to compare/, page);
      await other.shop.close();
      await other.popup.close();
    }
  });






  section('Send to Find Fit: into the Find Fit tab already open (fixture pages, not real retailers)');

  /* the Fit panel, aimed at a tab (?tab=, as the toolbar press would), settled on the product */
  async function panelFor(shopPage) {
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 420, height: 900 });
    await panel.goto(`chrome-extension://${id}/sidepanel.html`);
    const tabId = await panel.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), shopPage.url());
    assert.ok(tabId, 'the product’s tab');
    await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
    await panel.waitForFunction(() => ['product', 'measure', 'review', 'problem'].includes(document.body.dataset.view));
    /* every address the panel hands Chrome to open or send to, recorded (then done as asked) */
    await panel.evaluate(() => {
      window.sent = [];
      const update = chrome.tabs.update.bind(chrome.tabs);
      const create = chrome.tabs.create.bind(chrome.tabs);
      chrome.tabs.update = (tid, o) => { window.sent.push({ via: 'update', tabId: tid, url: o.url }); return update(tid, o); };
      chrome.tabs.create = (o) => { window.sent.push({ via: 'create', url: o.url }); return create(o); };
    });
    return panel;
  }
  /* the two answers for the Find Fit tab already open: found by the tabs that opened the shop, or — where Chrome
     has let that go, as it does once tabs are opened and switched — among Find Fit's own open tabs */
  const SENT_TO_OPEN = ['Sent to the Find Fit tab you opened this shop from.', 'Sent to the Find Fit tab you have open.'];
  async function press(panel, said) {
    await showSettings(panel);
    await panel.click('#review-findfit');
    /* settled: anything but the moment it is sending */
    await panel.waitForFunction(() => { const t = document.getElementById('review-findfit-status').textContent; return t && t !== 'Sending to Find Fit…'; });
    const got = await panel.textContent('#review-findfit-status');
    if (Array.isArray(said)) assert.ok(said.includes(got), got); else assert.strictEqual(got, said);
  }
  const tabIdOf = (extPage, page) => extPage.evaluate((u) => new Promise((r) => chrome.tabs.query({}, (tabs) => r((tabs.find((t) => t.url === u) || {}).id))), page.url());
  const lookups = (url) => apiAsked.filter((s) => new URLSearchParams(s).get('chart') === url).length;
  /* invented: a store's page of links to this machine's fixture shops, each opened in a new tab (UNIQLO's store, as Open UNIQLO opens it) */
  const SHOPPING = (links) => `<!doctype html><meta charset="utf-8"><title>FIXTURE search results</title><p>FIXTURE — not Google’s page.</p>${links.map((l) => `<a target="_blank" rel="noopener noreferrer" href="${l}">${l}</a>`).join('<br>')}`;
  const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const VISIT = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: null, size: 'M', measurements: { unit: 'cm', chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 } } } };

  await test('the whole flow, no chart on the page: Find Fit step 2 → Open UNIQLO → the shop’s page → Send to Find Fit → the same Find Fit tab, not reloaded — its garment kept for the visit still there, the product as its page names it, labelled read from the page, the honest no-chart card; a second product replaces it, a transfer is never taken twice, and nothing is compared', async () => {
    /* nothing leaves this machine: UNIQLO's store (Open UNIQLO's destination) and the shops' photos answered here, anything else refused */
    const outside = async (route) => {
      const u = route.request().url();
      if (u === 'https://www.uniqlo.com/us/en/') return route.fulfill({ status: 200, contentType: 'text/html', body: SHOPPING([`${site}/fixtures/send-no-chart.html`, `${site}/fixtures/send-no-image.html`, `${site}/fixtures/send-body-chart.html`]).replace('FIXTURE — not Google’s page.', 'FIXTURE — not UNIQLO’s page: it stands in for the store Open UNIQLO opens.') });
      if (u.startsWith('https://img.shop.example.test/')) return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
      return route.abort();
    };
    const notHere = (u) => !String(u).startsWith(site) && !/^(chrome|chrome-extension|data|blob|about):/.test(String(u));
    await context.route(notHere, outside);
    const pages = [];
    try {
      /* Find Fit, with a query of its own, and a garment kept for this visit only (the tab's sessionStorage) */
      const ff = await context.newPage();
      pages.push(ff);
      await ff.goto(`${site}/index.html?from=e2e`);
      await ff.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), VISIT);
      await ff.reload();
      await ff.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      if (await ff.isHidden('#ff-step-target')) await ff.click('#ff-next');
      await ff.waitForSelector('#ffl-go', { state: 'visible' });
      /* this page, as it is now: anything that reloaded it would lose this */
      await ff.evaluate(() => { window.__sameDocument = 'yes'; window.__hashchanges = 0; window.addEventListener('hashchange', () => { window.__hashchanges += 1; }); });
      const navigations = [];
      ff.on('framenavigated', (f) => { if (f === ff.mainFrame()) navigations.push(f.url()); });
      const compares = [];
      ff.on('request', (r) => { if (/[?&](compare|estimate)=1/.test(r.url())) compares.push(r.url()); });

      /* step 2: Open UNIQLO, UNIQLO's official US store in a new tab (a stand-in page here, holding a link to a fixture shop) */
      const [shopping] = await Promise.all([context.waitForEvent('page'), ff.click('#ffl-go')]);
      pages.push(shopping);
      await shopping.waitForLoadState('domcontentloaded');
      assert.strictEqual(shopping.url(), 'https://www.uniqlo.com/us/en/');
      /* a result opened in a new tab from there: the shop's own page, with no size chart in it */
      const [shop] = await Promise.all([context.waitForEvent('page'), shopping.click(`a[href="${site}/fixtures/send-no-chart.html"]`)]);
      pages.push(shop);
      await shop.waitForLoadState('domcontentloaded');

      /* the panel: the product read, no chart found — and Send to Find Fit offered for the product alone */
      const panel = await panelFor(shop);
      pages.push(panel);
      assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'measure');
      assert.match(await panel.textContent('#measure-text'), /^Fynd couldn’t identify an accessible size chart on this product page\./);
      await showSettings(panel);
      assert.strictEqual(await panel.isVisible('#review-findfit'), true);
      assert.strictEqual((await panel.textContent('#review-findfit')).trim(), 'Send to Find Fit');
      assert.match(await panel.textContent('#review-findfit-note'), /^Sends this product as its page names it — its name, brand, photo and link — to Find Fit: into the Find Fit tab you have open, or a new one\. No size chart was found on this page, so none goes with it\. Nothing is compared until Find Fit has a chart it can use\./);
      assert.deepStrictEqual(await panel.evaluate(() => window.sent), [], 'nothing sent before the press');
      const URL1 = 'https://shop.example.test/products/tech-fleece-full-zip-hoodie';
      await press(panel, 'Sent to the Find Fit tab you opened this shop from.');
      const sent = await panel.evaluate(() => window.sent);
      const ffTab = sent[0] && sent[0].tabId;
      assert.deepStrictEqual(sent.map((s) => s.via), ['update'], 'the open tab updated: no new tab');
      assert.strictEqual(ffTab, await tabIdOf(panel, ff), 'Find Fit’s own tab, the one step 2 was searched in');
      const addr = new URL(sent[0].url);
      assert.deepStrictEqual([addr.origin + addr.pathname, addr.search], [`${site}/index.html`, '?from=e2e'], 'the same page and query: only the fragment changed');
      const p1 = Payload.decode(/^#fynd-chart=([A-Za-z0-9_-]+)$/.exec(addr.hash)[1]).payload;
      assert.deepStrictEqual([p1.chart, p1.page.url, p1.product.name, p1.product.brand, p1.product.imageUrl, p1.retailer, p1.sizes], [null, URL1, 'Tech Fleece Full-Zip Hoodie', 'Illustrative Brand', 'https://img.shop.example.test/tech-fleece/front.jpg', 'Illustrative Shop', ['S', 'M', 'L', 'XL']]);
      assert.match(p1.id, /^[A-Za-z0-9_-]{22}$/);

      /* Find Fit, as it was — the same document, its garment for the visit still kept — now holding the product */
      await ff.waitForFunction((u) => { const a = document.querySelector('#ffi-head .ffi-store'); return a && a.href === u && document.querySelector('#ffi-found[data-state="unavailable"] .ffi-card'); }, URL1);
      assert.deepStrictEqual(await ff.evaluate(() => [window.__sameDocument, window.__hashchanges, location.search, location.hash]), ['yes', 1, '?from=e2e', ''], 'no reload: one hashchange, the fragment taken out of the address');
      assert.ok(navigations.every((u) => !/^https?:/.test(u) || new URL(u).pathname === '/index.html'), JSON.stringify(navigations));
      assert.strictEqual(await ff.evaluate(() => JSON.parse(sessionStorage.getItem('fynd:find-fit:reference')).garment.anchor.size), 'M', 'the visit’s garment kept');
      assert.strictEqual(await ff.isVisible('#ff-reference .ff-ref--visit'), true);
      assert.strictEqual(await ff.isHidden('#ff-step-target'), false, 'step 2 still open');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-name'), 'Tech Fleece Full-Zip Hoodie', 'the page’s own name, never one made from its address');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-brand'), 'Illustrative Brand');
      assert.match(await ff.textContent('#ffi-head .ffi-meta'), /at Illustrative Shop/);
      assert.strictEqual(await ff.getAttribute('#ffi-head img', 'src'), 'https://img.shop.example.test/tech-fleece/front.jpg');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-provenance'), 'Read from the product page in your browser — not verified by Fynd');
      assert.strictEqual(await ff.textContent('#ffi-card-title'), 'No size chart came with this product');
      /* the page's size guide is behind a button it hadn't pressed: the payload says so (chartAbsent) */
      assert.strictEqual(await ff.textContent('#ffi-found .ffi-card-reason'), 'The Fynd extension read this product from its page in your browser. The page has a size guide that wasn’t open when it was read: open the size guide on the product page, then press the Fynd icon again.');
      assert.strictEqual(await ff.getAttribute('#ffi-found .ffi-open', 'href'), URL1, 'the product’s own page');
      assert.deepStrictEqual(await ff.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => b.textContent)), ['Paste its size chart'], 'the existing fallback, first: every shopper can paste');
      assert.deepStrictEqual(await matched(ff, '#ffi-found .ffi-card-hint, #ffi-confirm'), [], 'never “tap the Fynd icon” as if nothing was tried, nothing to tick');
      assert.strictEqual(lookups(URL1), 1, 'its link looked up once');
      assert.strictEqual(await ff.evaluate(() => window.FindFitItem.ready()), false, 'nothing to compare');

      /* the same transfer again (sent twice, say): let go — nothing looked up, nothing said */
      await panel.evaluate(([tid, url]) => chrome.tabs.update(tid, { url }), [ffTab, sent[0].url]);
      await ff.waitForFunction(() => window.__hashchanges === 2 && location.hash === '');
      await ff.waitForTimeout(300);
      assert.deepStrictEqual([lookups(URL1), await ff.$('#ffi-import-error')], [1, null]);

      /* a second product from the same results, no photo: it replaces the first, in the same tab, unreloaded */
      const [shop2] = await Promise.all([context.waitForEvent('page'), shopping.click(`a[href="${site}/fixtures/send-no-image.html"]`)]);
      pages.push(shop2);
      await shop2.waitForLoadState('domcontentloaded');
      const panel2 = await panelFor(shop2);
      pages.push(panel2);
      await press(panel2, 'Sent to the Find Fit tab you opened this shop from.');
      const URL2 = 'https://shop.example.test/products/harbour-zip-hoodie';
      await ff.waitForFunction((u) => { const a = document.querySelector('#ffi-head .ffi-store'); return a && a.href === u && document.querySelector('#ffi-found[data-state="unavailable"] .ffi-card'); }, URL2);
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-name'), 'Harbour Zip Hoodie');
      assert.deepStrictEqual(await matched(ff, '#ffi-head img'), [], 'no photo on the page: none made up');
      assert.deepStrictEqual([lookups(URL1), lookups(URL2), await ff.evaluate(() => window.__sameDocument)], [1, 1, 'yes']);
      /* the first transfer, arriving late: never over the newer product */
      await panel.evaluate(([tid, url]) => chrome.tabs.update(tid, { url }), [ffTab, sent[0].url]);
      await ff.waitForFunction(() => window.__hashchanges === 4 && location.hash === '');
      await ff.waitForTimeout(300);
      assert.deepStrictEqual([await ff.textContent('#ffi-head .ffi-name'), lookups(URL1)], ['Harbour Zip Hoodie', 1]);

      /* two transfers put into the tab at once: each taken, in order (event.newURL) — the newer one the item,
         the older one's lookup asked and then let go, never one lost under the other */
      const rapid = (slug, name) => { const p = Payload.build({ url: `https://shop.example.test/products/${slug}`, canonical: null, title: `${name} | Illustrative Shop`, retailer: 'Illustrative Shop', product: { name, brand: 'Illustrative Brand', sizes: [] }, tables: [], guides: [] }, null); p.id = `Rapid_${slug}_transfer_01`; return Payload.encode(p); };
      const base = sent[0].url.split('#')[0];
      await panel.evaluate(([tid, x, y]) => Promise.all([chrome.tabs.update(tid, { url: x }), chrome.tabs.update(tid, { url: y })]), [ffTab, `${base}#fynd-chart=${rapid('rapid-a', 'Rapid A Hoodie')}`, `${base}#fynd-chart=${rapid('rapid-b', 'Rapid B Hoodie')}`]);
      await ff.waitForFunction(() => { const n = document.querySelector('#ffi-head .ffi-name'); return n && n.textContent === 'Rapid B Hoodie' && document.querySelector('#ffi-found[data-state="unavailable"] .ffi-card'); });
      await ff.waitForTimeout(400);
      assert.deepStrictEqual([lookups('https://shop.example.test/products/rapid-a'), lookups('https://shop.example.test/products/rapid-b'), await ff.textContent('#ffi-head .ffi-name'), await ff.evaluate(() => location.hash)], [1, 1, 'Rapid B Hoodie', ''], 'both taken, the newer one kept');

      /* a page whose only chart is a body chart: the product goes alone — the body chart never as the garment's */
      const [shop3] = await Promise.all([context.waitForEvent('page'), shopping.click(`a[href="${site}/fixtures/send-body-chart.html"]`)]);
      pages.push(shop3);
      await shop3.waitForLoadState('domcontentloaded');
      const panel3 = await panelFor(shop3);
      pages.push(panel3);
      assert.match(await panel3.textContent('#review-findfit-note'), /No chart goes with it: this page’s chart measures the body, not the garment\./);
      await press(panel3, 'Sent to the Find Fit tab you opened this shop from.');
      const p3 = Payload.decode(/#fynd-chart=([A-Za-z0-9_-]+)$/.exec((await panel3.evaluate(() => window.sent))[0].url)[1]).payload;
      assert.strictEqual(p3.chart, null, 'the body chart is not sent');
      await ff.waitForFunction(() => document.querySelector('#ffi-head .ffi-name') && document.querySelector('#ffi-head .ffi-name').textContent === 'Crew Neck Sweatshirt');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-provenance'), 'Read from the product page in your browser — not verified by Fynd');

      /* the live receiver refuses what isn't a product: said once, in place of any earlier — and a valid one clears it */
      await ff.evaluate(() => { location.hash = '#fynd-chart=junk'; });
      await ff.waitForSelector('#ffi-import-error');
      await ff.evaluate((n) => { location.hash = `#fynd-chart=${'A'.repeat(n)}`; }, Payload.MAX_ENCODED + 1);
      await ff.waitForFunction(() => location.hash === '');
      assert.deepStrictEqual(await matched(ff, '#ffi-import-error'), ['p#ffi-import-error.form-error.show.ffi-import-error'], 'said once');
      assert.match(await ff.textContent('#ffi-import-error'), /^The chart from the Fynd extension couldn’t be read/);
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-name'), 'Crew Neck Sweatshirt', 'the product in hand kept');
      await press(panel2, 'Sent to the Find Fit tab you opened this shop from.');
      await ff.waitForFunction(() => document.querySelector('#ffi-head .ffi-name').textContent === 'Harbour Zip Hoodie' && !document.getElementById('ffi-import-error'));

      assert.deepStrictEqual(compares, [], 'nothing compared: no product here carried measurements');
      assert.strictEqual(await ff.evaluate(() => window.__sameDocument), 'yes', 'never reloaded');
      /* a reload (Back to Find Fit from the fit profile, say) keeps the item in hand for the visit, as it was —
         never imported again from a fragment (each was taken out of the address), never looked up again */
      await ff.reload();
      await ff.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      await ff.waitForTimeout(500);
      assert.deepStrictEqual([await ff.evaluate(() => window.FindFitItem.state()), await ff.$('#ffi-import-error'), lookups(URL2), await ff.evaluate(() => location.hash)], ['unavailable', null, 2, ''], 'the item kept, nothing imported or looked up again (the one more lookup is the last press, before the reload)');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-name'), 'Harbour Zip Hoodie', 'the same product, as its page named it');
      assert.deepStrictEqual(compares, [], 'and still nothing compared');
    } finally {
      for (const p of pages) await p.close().catch(() => {});
      await context.unroute(notHere, outside);
    }
  });

  await test('a chart Find Fit can set out, from a shop tab nothing opened: sent to the Find Fit tab already open — the existing chart import, labelled shopper-imported, waiting for the shopper’s tick, nothing compared before it', async () => {
    const outside = (route) => (route.request().url().startsWith('https://img.shop.example.test/') ? route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }) : route.abort());
    const notHere = (u) => !String(u).startsWith(site) && !/^(chrome|chrome-extension|data|blob|about):/.test(String(u));
    await context.route(notHere, outside);
    const pages = [];
    try {
      const ff = await context.newPage();
      pages.push(ff);
      await ff.goto(`${site}/`);
      await ff.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), VISIT);
      await ff.reload();
      await ff.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      if (await ff.isHidden('#ff-step-target')) await ff.click('#ff-next');
      await ff.waitForSelector('#ffl-go', { state: 'visible' });
      await ff.evaluate(() => { window.__sameDocument = 'yes'; });
      const compares = [];
      ff.on('request', (r) => { if (/[?&](compare|estimate)=1/.test(r.url())) compares.push(r.url()); });
      /* the shop opened on its own, with no opener (tabs.create names none): Find Fit found among Fynd's own open tabs */
      const helper = await context.newPage();
      pages.push(helper);
      await helper.goto(`chrome-extension://${id}/sidepanel.html`);
      const [shop] = await Promise.all([context.waitForEvent('page'), helper.evaluate((u) => chrome.tabs.create({ url: u }), `${site}/fixtures/handoff-hoodie.html`)]);
      pages.push(shop);
      await shop.waitForLoadState('domcontentloaded');
      assert.strictEqual(await helper.evaluate(async (u) => { const t = (await chrome.tabs.query({})).find((x) => x.url === u); return t.openerTabId === undefined ? null : t.openerTabId; }, shop.url()), null, 'no opener');
      const panel = await panelFor(shop);
      pages.push(panel);
      if (await panel.evaluate(() => document.body.dataset.view) === 'product') { await panel.click('#confirm-product'); }
      await panel.waitForFunction(() => ['measure', 'review'].includes(document.body.dataset.view));
      if (await panel.evaluate(() => document.body.dataset.view) === 'measure') await panel.click('#use-chart');
      await panel.waitForFunction(() => document.body.dataset.view === 'review');
      assert.match(await panel.textContent('#review-findfit-note'), /^Sends this product and its chart, as read from the page, to Find Fit/);
      assert.strictEqual(await panel.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1/*' })).filter((t) => /^\/(index\.html)?$/.test(new URL(t.url).pathname)).length), 1, 'one Find Fit tab open');
      await press(panel, 'Sent to the Find Fit tab you have open.');
      const sent = await panel.evaluate(() => window.sent);
      assert.deepStrictEqual(sent.map((s) => s.via), ['update']);
      assert.strictEqual(sent[0].tabId, await tabIdOf(panel, ff), 'the Find Fit tab already open');
      assert.strictEqual(new URL(sent[0].url).pathname, '/', 'Find Fit at the site’s root: kept at the root');
      const p = Payload.decode(/#fynd-chart=([A-Za-z0-9_-]+)$/.exec(sent[0].url)[1]).payload;
      assert.ok(Payload.readyForFindFit(p), 'the chart goes with it');
      await ff.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.strictEqual(await ff.evaluate(() => window.__sameDocument), 'yes', 'not reloaded');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-provenance'), 'Shopper-imported chart — not verified by Fynd');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-name'), 'Harbour Fleece Hoodie');
      assert.deepStrictEqual(await ff.$$eval('#ffi-details tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), [['S', '54', '68', '60'], ['M', '57', '70', '61'], ['L', '60', '72', '62']]);
      assert.strictEqual(await ff.isChecked('#ffi-confirm'), false, 'confirmed only by the shopper');
      assert.strictEqual(await ff.evaluate(() => window.FindFitItem.ready()), false, 'not ready until the shopper ticks');
      await ff.waitForTimeout(300);
      assert.deepStrictEqual(compares, [], 'nothing compared before the tick');
      assert.strictEqual(lookups('https://shop.example.test/products/harbour-fleece-hoodie'), 0, 'a chart sent is the item: no lookup of its own');
    } finally {
      for (const pg of pages) await pg.close().catch(() => {});
      await context.unroute(notHere, outside);
    }
  });

  /* a garment measured by the shopper, with its sleeve also from the centre back (the Fit Profile's own other method) */
  const VISIT_CB = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: null, size: 'M', measurements: { unit: 'cm', chestWidth: 58, shoulderWidth: 50, bodyLength: 68, sleeveLength: 62 }, alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 84 }] } } };
  const METHODS_BY_SHOPPER = 'Measurement methods selected by you from the retailer’s information. Not independently verified by Fynd.';

  await test('a product chart that doesn’t say how it is measured, sent before step 1 is done: said waiting in step 1; no method chosen for the shopper; nothing compared until they answer; “The guide doesn’t say” leaves that measurement out (too few: no size); their own answers give a size, said to be theirs — never Fynd’s verification', async () => {
    const outside = (route) => route.abort();
    const notHere = (u) => !String(u).startsWith(site) && !/^(chrome|chrome-extension|data|blob|about):/.test(String(u));
    await context.route(notHere, outside);
    const pages = [];
    try {
      const ff = await context.newPage();
      pages.push(ff);
      await ff.goto(`${site}/`);
      /* no garment at all yet: nothing kept on this device by an earlier test (cleared once the page has
         settled, so its own restoring of a kept garment can't write it back) */
      await ff.waitForSelector('#ff-reference');
      await ff.waitForTimeout(600);
      await ff.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
      await ff.reload();
      await ff.waitForSelector('#ff-reference');
      await ff.waitForTimeout(600);
      assert.strictEqual(await ff.evaluate(() => JSON.stringify(window.FindFitReference.choice())), 'null', 'step 1: no garment');
      const compares = [];
      ff.on('request', (r) => { if (/[?&](compare|estimate)=1/.test(r.url())) compares.push({ url: r.url(), body: r.postDataJSON() }); });
      const helper = await context.newPage();
      pages.push(helper);
      await helper.goto(`chrome-extension://${id}/sidepanel.html`);
      const [shop] = await Promise.all([context.waitForEvent('page'), helper.evaluate((u) => chrome.tabs.create({ url: u }), `${site}/fixtures/send-methods-unstated.html`)]);
      pages.push(shop);
      await shop.waitForLoadState('domcontentloaded');
      const panel = await panelFor(shop);
      pages.push(panel);
      if (await panel.evaluate(() => document.body.dataset.view) === 'product') await panel.click('#confirm-product');
      await panel.waitForFunction(() => ['measure', 'review'].includes(document.body.dataset.view));
      if (await panel.evaluate(() => document.body.dataset.view) === 'measure') await panel.click('#use-chart');
      await panel.waitForFunction(() => document.body.dataset.view === 'review');
      /* the chart goes, with how its columns are measured left for the shopper to say */
      assert.match(await panel.textContent('#review-findfit-note'), /^Sends this product and its chart, as read from the page, to Find Fit/);
      assert.match(await panel.textContent('#review-findfit-note'), /The chart doesn’t say how some measurements are taken: Find Fit asks you what the retailer’s own size guide says, and leaves out any it doesn’t say\./);
      await press(panel, SENT_TO_OPEN);
      const p = Payload.decode(/#fynd-chart=([A-Za-z0-9_-]+)$/.exec((await panel.evaluate(() => window.sent))[0].url)[1]).payload;
      assert.deepStrictEqual([Payload.confirmableInFindFit(p), Payload.readyForFindFit(p)], [true, false]);
      assert.deepStrictEqual(Payload.ownMethods(p.chart), [null, null, null], 'nothing read from the headings Chest, Length, Sleeve');

      /* step 1 isn't done: the item waits, said where the shopper is */
      await ff.waitForFunction(() => window.FindFitItem.state() === 'incomplete');
      assert.strictEqual(await ff.isHidden('#ff-step-target'), true, 'step 2 still closed');
      assert.strictEqual(await ff.isVisible('#ff-item-waiting'), true);
      assert.match(await ff.textContent('#ff-item-waiting'), /^The item you brought from Illustrative Shop is waiting in step 2\. Choose your garment above, then press Next to compare it\.$/);
      assert.strictEqual(await ff.evaluate(() => window.FindFitItem.methodsWanted()), true);

      /* a measured garment kept for the visit (the page reloads with it): the item is still there, as it was */
      await ff.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), VISIT_CB);
      await ff.reload();
      await ff.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      await ff.waitForFunction(() => window.FindFitItem.state() === 'incomplete');
      assert.match(await ff.textContent('#ff-item-waiting'), /Press Next to compare it with your garment\.$/);
      await ff.click('#ff-next');
      await ff.waitForSelector('#ff-step-target:not([hidden])');
      assert.strictEqual(await ff.isHidden('#ff-item-waiting'), true, 'said only while step 2 is closed');
      assert.strictEqual(await ff.textContent('#ffi-card-title'), 'How is this chart measured?');
      assert.strictEqual(await ff.textContent('#ffi-head .ffi-name'), 'Plain Loop Hoodie', 'the product kept with its chart');
      /* one row per column, nothing chosen for the shopper, "The guide doesn't say" always offered */
      assert.deepStrictEqual(await ff.$$eval('#ffi-methods select', (ss) => ss.map((x) => [x.dataset.dim, x.value])), [['chestWidth', ''], ['bodyLength', ''], ['sleeveLength', '']]);
      for (const dim of ['chestWidth', 'bodyLength', 'sleeveLength']) {
        const options = await ff.$$eval(`#ffi-method-${dim} option`, (os) => os.map((o) => o.textContent));
        assert.strictEqual(options[0], 'Choose…');
        assert.ok(options.includes('The guide doesn’t say'), dim);
      }
      assert.strictEqual(await ff.isDisabled('#ffi-methods-use'), true, 'nothing to use until every column is answered');
      await ff.waitForTimeout(300);
      assert.deepStrictEqual(compares, [], 'nothing compared, nothing asked');
      assert.strictEqual(await ff.isVisible('#fit-compare'), false, 'no result while the shopper answers');

      /* the sleeve's method not in the guide: left out — two measurements alike is too few, so no size */
      await ff.selectOption('#ffi-method-chestWidth', 'flat-width-armpit-to-armpit');
      await ff.selectOption('#ffi-method-bodyLength', 'high-point-shoulder-to-hem');
      await ff.selectOption('#ffi-method-sleeveLength', 'not-stated');
      await ff.click('#ffi-methods-use');
      await ff.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.strictEqual(await ff.textContent('#ffi-found .ffi-methods-by'), `${METHODS_BY_SHOPPER} Change`);
      assert.strictEqual(await ff.isChecked('#ffi-confirm'), false, 'a page’s chart is still the shopper’s to tick');
      await ff.waitForTimeout(300);
      assert.deepStrictEqual(compares, [], 'nothing compared before the tick');
      await ff.check('#ffi-confirm');
      await ff.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])', { timeout: 15000 });
      assert.strictEqual(compares.length, 1);
      assert.deepStrictEqual(compares[0].body.chart.methods, { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'not-stated' });
      assert.strictEqual(await ff.$('#fit-compare .fit-compare-recommended'), null, 'no size from two measurements');
      assert.strictEqual(await ff.textContent('#fit-compare [data-basis="shopper-methods"]'), METHODS_BY_SHOPPER);

      /* Change: the shopper's own answers shown again, the sleeve now as the guide gives it — a size, said to rest on their answers */
      await ff.click('#ffi-found .ffi-methods-change');
      await ff.waitForSelector('#ffi-methods');
      assert.deepStrictEqual(await ff.$$eval('#ffi-methods select', (ss) => ss.map((x) => x.value)), ['flat-width-armpit-to-armpit', 'high-point-shoulder-to-hem', 'not-stated'], 'their own answers, nothing else');
      await ff.selectOption('#ffi-method-sleeveLength', 'center-back-to-cuff');
      await ff.click('#ffi-methods-use');
      await ff.waitForFunction(() => document.getElementById('fit-compare').dataset.verdict === 'recommended', null, { timeout: 15000 });
      assert.match(await ff.textContent('#fit-compare .fit-compare-recommended'), /Recommended size: M/);
      assert.match(await ff.textContent('#fit-compare'), /Reliability: medium/, 'the existing limit for imported data');
      assert.strictEqual(compares.length, 2, 'compared again with the new answers');
      assert.deepStrictEqual(compares[1].body.chart.methods, { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'center-back-to-cuff' });
      assert.strictEqual(await ff.getAttribute('#fit-compare .ff-basis:not(.ff-basis-methods)', 'data-basis'), 'page-confirmed', 'the product page’s chart, confirmed by the shopper — not verified by Fynd');
      assert.strictEqual(await ff.textContent('#fit-compare [data-basis="shopper-methods"]'), METHODS_BY_SHOPPER);
      assert.doesNotMatch(await ff.textContent('#fit-compare'), /(?<!not |independently )verified by Fynd|Fynd-reviewed|checked by Fynd/i, 'never called Fynd’s');
    } finally {
      for (const pg of pages) await pg.close().catch(() => {});
      await context.unroute(notHere, outside);
    }
  });

  await test('the chart list, before Use chart: one chart Find Fit could take goes with the product; with more than one, none is chosen for the shopper — the product goes alone, said why there', async () => {
    const outside = (route) => route.abort();
    const notHere = (u) => !String(u).startsWith(site) && !/^(chrome|chrome-extension|data|blob|about):/.test(String(u));
    await context.route(notHere, outside);
    const pages = [];
    try {
      const ff = await context.newPage();
      pages.push(ff);
      await ff.goto(`${site}/`);
      await ff.evaluate((v) => sessionStorage.setItem('fynd:find-fit:reference', JSON.stringify(v)), VISIT_CB);
      await ff.reload();
      await ff.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
      const helper = await context.newPage();
      pages.push(helper);
      await helper.goto(`chrome-extension://${id}/sidepanel.html`);
      const onList = async (fixture) => {
        const [shop] = await Promise.all([context.waitForEvent('page'), helper.evaluate((u) => chrome.tabs.create({ url: u }), `${site}/fixtures/${fixture}`)]);
        pages.push(shop);
        await shop.waitForLoadState('domcontentloaded');
        const panel = await panelFor(shop);
        pages.push(panel);
        if (await panel.evaluate(() => document.body.dataset.view) === 'product') await panel.click('#confirm-product');
        await panel.waitForFunction(() => ['measure', 'review'].includes(document.body.dataset.view));
        assert.strictEqual(await panel.evaluate(() => document.body.dataset.view), 'measure', `${fixture}: the chart list, nothing chosen yet`);
        return panel;
      };
      /* a body chart beside one product chart: only the product chart could go — it goes */
      const one = await onList('send-garment-and-body.html');
      assert.match(await one.textContent('#review-findfit-note'), /^Sends this product and its chart, as read from the page, to Find Fit/);
      await press(one, SENT_TO_OPEN);
      const p1 = Payload.decode(/#fynd-chart=([A-Za-z0-9_-]+)$/.exec((await one.evaluate(() => window.sent))[0].url)[1]).payload;
      assert.ok(p1.chart, 'the one chart Find Fit could take');
      assert.strictEqual(p1.chart.measures, 'finished-garment', 'never the body chart');
      assert.strictEqual(Payload.confirmableInFindFit(p1), true);
      await ff.waitForFunction(() => document.querySelector('#ffi-head .ffi-name') && document.querySelector('#ffi-head .ffi-name').textContent === 'Duo Chart Hoodie');
      /* two product charts: neither chosen for the shopper */
      const two = await onList('send-two-garment-charts.html');
      assert.match(await two.textContent('#review-findfit-note'), /No chart goes with it: this page has more than one chart Find Fit could use — choose one and press Use chart to send it with the product\./);
      await press(two, SENT_TO_OPEN);
      const p2 = Payload.decode(/#fynd-chart=([A-Za-z0-9_-]+)$/.exec((await two.evaluate(() => window.sent))[0].url)[1]).payload;
      assert.deepStrictEqual([p2.chart, p2.chartAbsent], [null, 'several-charts']);
      await ff.waitForFunction(() => document.querySelector('#ffi-head .ffi-name') && document.querySelector('#ffi-head .ffi-name').textContent === 'Twin Fit Hoodie' && document.querySelector('#ffi-found .ffi-card-reason'));
      assert.match(await ff.textContent('#ffi-found .ffi-card-reason'), /found more than one size chart on this product’s page, and Fynd doesn’t choose between them for you/);
      assert.strictEqual(await ff.evaluate(() => window.FindFitItem.ready()), false, 'nothing to compare');
    } finally {
      for (const pg of pages) await pg.close().catch(() => {});
      await context.unroute(notHere, outside);
    }
  });

  await test('two Find Fit tabs open and a shop tab nothing traces to either: nothing is sent until the shopper chooses — the Find Fit tab used last (only that one gets it), or a new tab', async () => {
    const notHere = (u) => !String(u).startsWith(site) && !/^(chrome|chrome-extension|data|blob|about):/.test(String(u));
    const abort = (route) => route.abort();
    await context.route(notHere, abort);
    const pages = [];
    try {
      const ffA = await context.newPage();
      pages.push(ffA);
      await ffA.goto(`${site}/index.html?session=a`);
      const ffB = await context.newPage();
      pages.push(ffB);
      await ffB.goto(`${site}/index.html?session=b`);
      for (const p of [ffA, ffB]) await p.waitForSelector('#ffl', { state: 'attached' });
      /* A used last */
      await ffA.bringToFront();
      await ffA.waitForTimeout(200);
      const helper = await context.newPage();
      pages.push(helper);
      await helper.goto(`chrome-extension://${id}/sidepanel.html`);
      const [shop] = await Promise.all([context.waitForEvent('page'), helper.evaluate((u) => chrome.tabs.create({ url: u }), `${site}/fixtures/send-no-chart.html`)]);
      pages.push(shop);
      await shop.waitForLoadState('domcontentloaded');
      const panel = await panelFor(shop);
      pages.push(panel);
      await showSettings(panel);
      await panel.click('#review-findfit');
      await panel.waitForFunction(() => !document.getElementById('review-findfit-choose').hidden);
      assert.strictEqual(await panel.textContent('#review-findfit-status'), 'You have 2 Find Fit tabs open, and Fynd can’t tell which one you came from. Nothing has been sent: choose where it goes.');
      assert.deepStrictEqual(await panel.evaluate(() => window.sent), [], 'nothing sent: no guess');
      await showSettings(panel);
      await panel.click('#review-findfit-last');
      await panel.waitForFunction(() => document.getElementById('review-findfit-status').textContent === 'Sent to the Find Fit tab you chose.');
      const sent = await panel.evaluate(() => window.sent);
      assert.deepStrictEqual([sent.length, sent[0].via, sent[0].tabId, new URL(sent[0].url).search], [1, 'update', await tabIdOf(panel, ffA), '?session=a']);
      await ffA.waitForFunction(() => { const n = document.querySelector('#ffi-head .ffi-name'); return n && n.textContent === 'Tech Fleece Full-Zip Hoodie'; });
      await ffB.waitForTimeout(300);
      assert.strictEqual(await ffB.evaluate(() => window.FindFitItem.state()), 'none', 'the other session untouched');
      assert.strictEqual(await panel.isHidden('#review-findfit-choose'), true);
      /* again, and this time a new tab */
      await showSettings(panel);
      await panel.click('#review-findfit');
      await panel.waitForFunction(() => !document.getElementById('review-findfit-choose').hidden);
      await showSettings(panel);
      const [fresh] = await Promise.all([context.waitForEvent('page'), panel.click('#review-findfit-new')]);
      pages.push(fresh);
      await panel.waitForFunction(() => document.getElementById('review-findfit-status').textContent === 'Opened Find Fit in a new tab.');
      await fresh.waitForFunction(() => { const n = document.querySelector('#ffi-head .ffi-name'); return n && n.textContent === 'Tech Fleece Full-Zip Hoodie'; });
      assert.deepStrictEqual((await panel.evaluate(() => window.sent)).map((x) => x.via), ['update', 'create']);
      assert.strictEqual(await ffB.evaluate(() => window.FindFitItem.state()), 'none', 'still untouched');
    } finally {
      for (const p of pages) await p.close().catch(() => {});
      await context.unroute(notHere, abort);
    }
  });

  await context.close();

  section('the extension exactly as shipped');

  await test('without a press on its toolbar button, the shipped extension can read no page at all', async () => {
    const shipped = await launch(path.join(REPO, 'extension'));
    try {
      const shop = await shipped.context.newPage();
      await shop.goto(`${site}/fixtures/one-table.html`);
      const popup = await shipped.context.newPage();
      await popup.goto(`chrome-extension://${shipped.id}/popup.html`);
      const tabId = await popup.evaluate(() => new Promise((r) => chrome.tabs.query({}, (tabs) => r(tabs.map((t) => t.id)))));
      for (const t of tabId) {
        await popup.goto(`chrome-extension://${shipped.id}/popup.html?tab=${t}`);
        await popup.click('#check');
        await popup.waitForFunction(() => document.body.dataset.state === 'problem');
        assert.strictEqual(await popup.textContent('#problem-title'), 'Fynd can’t read this page');
      }
    } finally {
      await shipped.context.close();
    }
  });

  server.close();
  fs.rmSync(extDir, { recursive: true, force: true });
  out(`\n${passed} passed, ${failures.length} failed\n`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });

/* what a selector matches, described as tag#id.class: a failed assertion on this prints a short list,
   where one on Playwright's element handles inspects the whole browser connection and can exhaust the heap */
function matched(page, selector) {
  return page.$$eval(selector, (ns) => ns.map((n) => n.tagName.toLowerCase() + (n.id ? `#${n.id}` : '')
    + (typeof n.className === 'string' && n.className.trim() ? `.${n.className.trim().split(/\s+/).join('.')}` : '')));
}
