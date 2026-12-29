#!/usr/bin/env node
/* =========================================================
   Fynd — a shopper-imported size chart on Find Fit, in a browser

   index.html in Chromium against Fynd's REAL /api/size-recommendation
   handler (the engine and decision, unchanged), offline. Find Fit has no
   measurement form in either step. Its one paste box, Paste Size Chart,
   is step 2's: shut until a card whose page couldn't be read, or Use this
   item anyway, opens it; a chart pasted there is the shopper's own
   numbers, never verified, and only the engine says a size. A chart
   pasted anywhere else on the page, outside a field, is never taken in
   (a product link pasted the same way still is). The other way a shopper
   brings a chart Fynd doesn't hold:

     the extension      #fynd-chart=… as the Fynd extension opens Find Fit:
                        consumed from the address, held as the item (never
                        the garment owned), labelled "Shopper-imported
                        chart — not verified by Fynd", and compared only
                        once the shopper ticks that it matches the product
                        page. A body chart, a chart that doesn't say how it
                        measures, or one with no unit, is said so: never
                        ready, nothing compared

   The garment owned comes from step 1's search (UNIQLO's sweatshirt, its
   label size, Use this garment). Where a comparison needs Fynd's checked
   measurements for it, the test approves the UNIQLO pair in its own
   memory only (fixtures/as-checked.js) — never on disk. The whole
   journey: the chart handed over, the garment used, the tick, and the
   existing engine decides — a recommended size, with its folded
   breakdown, only when it says OK. And the homepage: no card for a
   stored or body-guide record; a stored garment chart nobody has
   reviewed, opened by its link, is still held (never compared, no paste
   or hand entry in its place), and the server refuses its stored copy.

   Fixture charts only (an invented product): no retailer was read, and
   the browser can reach only this server.

   Usage: node scripts/test-chart-import-browser.js
   ========================================================= */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.join(__dirname, '..');
const PORT = 8983;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium';
process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'chart-import-browser-secret-of-sufficient-length';

const chart = require('../api/_sizing/chart');
/* the chart reader never fetches a page here */
chart.setTransport(async () => { throw Object.assign(new Error('offline'), { name: 'AbortError' }); });
const sizingHandler = require('../api/size-recommendation');
const Payload = require('../assets/fynd-payload.js');
/* in-memory approvals for a test's own duration (never on disk): fixtures/as-checked.js */
const { asChecked, UQ_PAIR } = require('./fixtures/as-checked');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const quietly = async (fn) => {
  const saved = [console.warn, console.error];
  console.warn = () => {};
  console.error = () => {};
  try { return await fn(); } finally { [console.warn, console.error] = saved; }
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  if (url.pathname === '/api/size-recommendation') {
    req.query = Object.fromEntries(url.searchParams);
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return res; };
    try { await quietly(() => sizingHandler(req, res)); } catch (err) { if (!res.writableEnded) { res.statusCode = 500; res.end('{}'); } }
    return undefined;
  }
  if (url.pathname.startsWith('/api/')) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    return res.end('{"error":"not here"}');
  }
  const file = path.join(REPO, url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''));
  if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  return res.end(fs.readFileSync(file));
});

/* Diagnostics only (no assertion depends on them): a progress marker, written
   straight to fd 1 so it is out before the next step starts even if the run is
   killed mid-step, with this process's own RSS at that moment. */
function progress(step) {
  let rss = 'n/a';
  try { rss = `${Math.round(process.memoryUsage().rss / (1024 * 1024))} MB`; } catch (err) { rss = 'n/a'; }
  try { fs.writeSync(1, `  [progress ${new Date().toISOString()}] ${step} (suite RSS ${rss})\n`); } catch (err) { /* stdout gone */ }
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${err && err.message ? String(err.message).slice(0, 1500) : err}\n        ${err && err.stack ? err.stack.split('\n').find((l) => /test-chart-import/.test(l)) : ''}`);
  }
}

/* invented charts, as a browser copies a table */
const GARMENT_TSV = 'Garment measurements (laid flat, cm)\nSize\tChest width\tLength (from high point of shoulder)\tShoulder width (seam to seam)\nS\t54\t68\t48\nM\t57\t70\t50\nL\t60\t72\t52';
const GARMENT_HTML = '<meta charset="utf-8"><h4>Garment measurements (laid flat)</h4><table><thead><tr><th>Size</th><th>Chest width</th><th>Length (from high point of shoulder)</th></tr></thead>'
  + '<tbody><tr><td>S</td><td>54 cm</td><td>68 cm</td></tr><tr><td>M</td><td>57 cm</td><td>70 cm</td></tr><tr><td>L</td><td>60 cm</td><td>72 cm</td></tr></tbody></table>';
const GARMENT_HTML_TEXT = 'Garment measurements (laid flat)\nSize\tChest width\tLength (from high point of shoulder)\nS\t54 cm\t68 cm\nM\t57 cm\t70 cm\nL\t60 cm\t72 cm';
/* a chart whose sleeve is measured from the centre back: comparable once the shopper's garment is measured the same way */
const GARMENT_CB = 'Garment measurements (laid flat, cm)\nSize\tChest width\tLength (from high point of shoulder)\tSleeve length (centre back)\nS\t54\t68\t82\nM\t57\t70\t84\nL\t60\t72\t86';

(async () => {
  let chromium;
  try { chromium = require(process.env.PLAYWRIGHT_PATH || 'playwright').chromium; } catch (err) {
    console.log('Playwright is not available here — skipping the browser tests.');
    console.log('\n0 passed, 1 failed');
    process.exitCode = 1;
    return;
  }
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: fs.existsSync(CHROME) ? CHROME : undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  } catch (err) {
    console.log('Chromium could not launch here — skipping the browser tests.');
    console.log('\n0 passed, 1 failed');
    process.exitCode = 1;
    server.close();
    return;
  }

  async function openPage(at) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    context.setDefaultTimeout(8000);
    await context.route((u) => !String(u).startsWith(ORIGIN), (route) => route.abort());
    const page = await context.newPage();
    page.errors = [];
    page.on('pageerror', (err) => page.errors.push(err && err.message));
    page.posted = [];
    page.on('request', (r) => { if (/size-recommendation\?compare=1/.test(r.url())) page.posted.push(r.postDataJSON()); });
    await page.goto(`${ORIGIN}/${at || 'index.html'}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ffq-input', { state: 'attached' });
    return page;
  }
  /* Step 1, as a shopper does it now: the garment owned found in Fynd's own records (UNIQLO's
     sweatshirt), the size on its label pressed, then Use this garment — step 2 opens by itself.
     Find Fit has no measurement form: nothing is typed. A garment kept earlier in the visit and
     waiting behind Next is moved on by Next, pressed only while it is on screen. */
  async function garment(page) {
    if (!(await page.$('#ff-reference .ff-ref--visit'))) {
      await page.waitForSelector('#ffr-search');
      await page.fill('#ffr-search', 'uniqlo sweatshirt');
      await page.waitForSelector('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
      await page.click('#ffr-suggest .ff-suggest-option[data-code="E475377-000"]');
      await page.waitForSelector('#ffr-pick[data-status="ready"] .ffr-size-pill[data-size="M"]');
      await page.click('#ffr-pick .ffr-size-pill[data-size="M"]');
      /* Use waits while Fynd's check of the product is on its way: pressed again until it is taken */
      for (let i = 0; i < 50; i += 1) {
        await page.click('#ffr-use');
        const waiting = await page.evaluate(() => { const n = document.getElementById('ffr-use-note'); return Boolean(n && !n.hidden && /still checking/.test(n.textContent)); });
        if (!waiting) break;
        await page.waitForTimeout(100);
      }
      await page.waitForSelector('#ff-reference[data-visit="set"] .ff-ref--visit');
    }
    const state = await (await page.waitForFunction(() => {
      if (!document.getElementById('ff-step-target').hidden) return 'open';
      const next = document.getElementById('ff-next');
      const bar = document.getElementById('ff-next-step');
      return next && !next.disabled && bar && !bar.hidden && next.offsetParent ? 'next' : false;
    })).jsonValue();
    if (state === 'next') await page.click('#ff-next', { timeout: 3000 }).catch(async (err) => { if (await page.isHidden('#ff-step-target')) throw err; });
    await page.waitForSelector('#ff-step-target:not([hidden])');
  }
  /* a paste anywhere on the page outside a field, with the clipboard's own data */
  async function pasteAnywhere(page, text, html) {
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await page.evaluate(([t, h]) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', t);
      if (h) dt.setData('text/html', h);
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [text, html || null]);
  }
  /* everything Find Fit no longer has in either step: a paste-box toggle row, a unit choice outside the
     paste box, the item's or the garment's hand entry, a measurement field, the request to measure
     more, and a card's hand-entry button */
  const NO_FORM = '#ffi-chart-toggle, #ff-manual, #ffc-form, #ffr-manual, #ffr-manual-link, input[data-measure], input[name="ff-unit"], #ff-measure-more, #ffi-found .ffi-by-hand';
  /* the Paste Size Chart box, step 2's: shut, and no card button that opens it */
  const pasteShut = (page) => page.evaluate(() => [document.getElementById('ffi-chart-paste').hidden, document.querySelectorAll('#ffi-found .ffi-paste-chart').length]);
  /* a chart as the Fynd extension hands it over (#fynd-chart=…), read from an invented shop's page */
  const SHOP = 'https://shop.example.test/products/harbour-fleece-hoodie';
  const fromExtension = (rows, caption) => Payload.encode(Payload.build({
    url: SHOP, canonical: SHOP, title: 'Harbour Fleece Hoodie | Illustrative Shop', retailer: 'Illustrative Shop',
    product: { name: 'Harbour Fleece Hoodie', brand: 'Illustrative Brand', sizes: rows.slice(1).map((r) => r[0]) },
    tables: [{ rows, caption, before: '', visible: true }]
  }, 0));
  const provenance = (page) => page.$eval('#ffi-head .ffi-provenance', (n) => [n.dataset.provenance, n.textContent]);
  const neutral = async (page) => {
    await page.waitForSelector('#fit-compare[data-verdict="estimate-unavailable"]:not([hidden])');
    return [await page.textContent('#fit-compare .fit-compare-title'),
      await page.$$eval('#fit-compare .fit-compare-recommended, #fit-compare .ff-estimate-title, #fit-compare .fit-compare-closest, #fit-compare .ff-breakdown', (ns) => ns.length)];
  };
  const UNAVAILABLE_SAID = 'No automatic size match yet';

  try {
    console.log('\nPaste Size Chart: step 2 only, shut until asked for; a chart pasted elsewhere is never taken in');

    await test('the landing screen has no paste or extension row; the Paste Size Chart box is step 2’s and shut — FindFitItem.openChartPaste opens it, its field focused', async () => {
      const page = await openPage();
      assert.deepStrictEqual(await matched(page, '#ffh, #ffh-title, #ffh-ext, #ffi-tools, #ffi-chart-toggle, #ffi-ext-link'), [], 'no Compare any item card, no paste or extension row');
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no measurement form in step 1');
      assert.strictEqual(await page.evaluate(() => Boolean(document.getElementById('ffi-chart-paste').closest('#ff-step-target')) && !document.getElementById('ffi-chart-paste').closest('#ff-step-reference')), true, 'the box is step 2’s');
      await garment(page);
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'none in step 2 either');
      assert.deepStrictEqual(await pasteShut(page), [true, 0]);
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      assert.deepStrictEqual([await page.isVisible('#ffi-chart-text'), await page.evaluate(() => document.activeElement && document.activeElement.id)], [true, 'ffi-chart-text']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a chart pasted after the garment (step 1 by search, then Use): never taken in as the item — nothing read, nothing asked, nothing compared; the garment let go, step 2 closes — still nothing compared', async () => {
      const page = await openPage();
      await garment(page);
      const before = await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.ready()]);
      assert.deepStrictEqual(before, ['none', false]);
      await pasteAnywhere(page, GARMENT_CB);
      await pasteAnywhere(page, GARMENT_TSV);
      await page.waitForTimeout(300);
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.ready()]), before, 'no item from a pasted chart');
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no form opened for it');
      assert.deepStrictEqual(await pasteShut(page), [true, 0], 'and the paste box stays shut');
      assert.strictEqual(await page.isHidden('#fit-result'), true);
      /* the garment let go: back to step 1 */
      await page.click('#ff-ref-manage'); await page.click('#ff-reference .ff-ref-remove');
      await page.waitForFunction(() => document.getElementById('ff-step-target').hidden && document.getElementById('fit-result').hidden);
      assert.strictEqual(await page.isDisabled('#ff-next'), true);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the whole journey to a size, from the extension (UNIQLO pair checked in memory): chart handed over → the garment owned found and used → the tick → OK: one recommended size, its sentence, the product page’s chart confirmed by the shopper (never verified), and the breakdown folded, opening by keyboard, its values the engine’s own', () => asChecked(UQ_PAIR, async () => {
      /* an invented shop's chart measured UNIQLO's way (length and sleeve from the centre back), in inches */
      const rows = [['Size', 'Chest width', 'Body length (from centre back)', 'Sleeve length (from centre back)'],
        ['S', '22.25', '25.5', '33.75'], ['M', '23.5', '26.75', '34.75'], ['L', '25', '28', '35.75']];
      const page = await openPage(`index.html#fynd-chart=${fromExtension(rows, 'Garment measurements (laid flat, inches)')}`);
      await page.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
      await garment(page);
      /* the garment owned: a product Fynd holds checked measurements for (in this test’s memory only), so it can be the reference */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitReference.usable().ok, window.FindFitReference.current().garment.anchor.size]), [true, 'M']);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'nothing compared before the tick');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.check('#ffi-confirm');
      const got = await (await answer).json();
      assert.deepStrictEqual([got.decision.outcome, got.decision.size], ['OK', 'M'], JSON.stringify(got.decision).slice(0, 300));
      assert.strictEqual(got.comparison.productId, 'your-candidate');
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)), 'never verified');
      await page.waitForSelector('#fit-compare .fit-compare-recommended');
      assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Recommended size: ${got.decision.size}`);
      assert.deepStrictEqual(await page.$$eval('#fit-compare .fit-compare-recommended', (ns) => ns.length), 1);
      assert.match(await page.textContent('#fit-compare .ff-explain'), /^Closest to your .+\.$/);
      /* the size's signed differences in view, the engine's own: the chest always among them */
      assert.match(await page.textContent('#fit-compare .ff-diffs li[data-dim="chestWidth"]'), /^Chest(0\.0|[+−][\d.]+) in$/);
      assert.deepStrictEqual([await page.getAttribute('#fit-compare .ff-basis', 'data-basis'), await page.textContent('#fit-compare .ff-basis')], ['page-confirmed', 'Based on the product page’s chart, confirmed by you — not verified by Fynd']);
      assert.ok(!/Fynd-reviewed|verified garment measurements/.test(await page.textContent('#fit-compare')));
      /* folded, then opened by keyboard: only the dimensions the engine compared, each difference its own */
      assert.strictEqual(await page.$eval('#fit-compare details.ff-how', (d) => d.open), false);
      assert.strictEqual(await page.isVisible('#fit-compare .ff-breakdown'), false);
      await page.focus('#fit-compare details.ff-how > summary');
      await page.keyboard.press('Enter');
      assert.strictEqual(await page.isVisible('#fit-compare .ff-breakdown'), true);
      const row = got.comparison.sizes.find((x) => x.size === got.decision.size);
      const compared = Object.keys(row.dimensions).filter((d) => row.dimensions[d].compared);
      assert.ok(compared.length >= 3 && compared.includes('chestWidth'), JSON.stringify(compared));
      const shown = await page.$$eval('#fit-compare .ff-breakdown tbody tr', (trs) => trs.map((tr) => [tr.dataset.dim, tr.querySelector('[data-difference]').dataset.difference]));
      assert.deepStrictEqual(shown, compared.map((d) => [d, String(row.dimensions[d].difference)]));
      await page.keyboard.press('Space');
      assert.strictEqual(await page.$eval('#fit-compare details.ff-how', (d) => d.open), false, 'closes again');
      assert.strictEqual(page.posted.length, 1, 'compared once');
      assert.deepStrictEqual([page.posted[0].reference.garment.anchor.size, page.posted[0].reference.garment.anchor.measurements], ['M', undefined], 'the garment by its product and label size: no chart value in it');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('a garment chart the extension read: labelled a shopper-imported chart, its values as read, the tick asked; then compared by the engine — every value the page’s table, never verified, and no size unless the decision is OK', () => asChecked(UQ_PAIR, async () => {
      const rows = [['Size', 'Chest width (flat)', 'Length (from high point of shoulder)', 'Shoulder width (seam to seam)'], ['S', '54', '68', '48'], ['M', '57', '70', '50'], ['L', '60', '72', '52']];
      const page = await openPage(`index.html#fynd-chart=${fromExtension(rows, 'Garment measurements (cm)')}`);
      await page.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
      await garment(page);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await provenance(page), ['extension', 'Shopper-imported chart — not verified by Fynd']);
      assert.strictEqual(await page.textContent('#ffi-head .ffi-name'), 'Harbour Fleece Hoodie');
      assert.ok(!/checked by Fynd|Fynd record/.test((await page.textContent('#ffi-found')).replace('not verified by Fynd', '')));
      assert.deepStrictEqual(await page.$$eval('#ffi-details tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), [['S', '54', '68', '48'], ['M', '57', '70', '50'], ['L', '60', '72', '52']]);
      assert.strictEqual(await page.isChecked('#ffi-confirm'), false, 'confirmed only by the shopper');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'nothing compared before the tick');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.check('#ffi-confirm');
      const got = await (await answer).json();
      assert.strictEqual(page.posted.length, 1);
      const sent = page.posted[0].chart;
      assert.deepStrictEqual([sent.measures, sent.unit, sent.url], ['finished-garment', 'cm', SHOP]);
      assert.deepStrictEqual(sent.methods, { registry: sent.methods.registry, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam' });
      assert.deepStrictEqual(sent.sizes.map((s) => [s.size, s.measurements]), [['S', { chestWidth: 54, bodyLength: 68, shoulderWidth: 48 }], ['M', { chestWidth: 57, bodyLength: 70, shoulderWidth: 50 }], ['L', { chestWidth: 60, bodyLength: 72, shoulderWidth: 52 }]]);
      assert.ok(sent.sizes.every((s) => Object.values(s.provenance).every((x) => x.source === 'page-table')), 'the page’s table, never a record’s');
      /* the server's answer: the shopper's candidate, decided by the existing rules alone — UNIQLO measures
         the length from the centre back, so only the chest is shared: INSUFFICIENT_DATA, no size */
      assert.strictEqual(got.comparison.productId, 'your-candidate');
      assert.strictEqual(got.decision.outcome, 'INSUFFICIENT_DATA', JSON.stringify(got.decision).slice(0, 300));
      const targets = got.decision.dimensions.filter((d) => d.target).map((d) => d.target.status);
      assert.ok(targets.length && targets.every((s) => s === 'shopper-entered'), JSON.stringify(targets));
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)));
      assert.deepStrictEqual(await neutral(page), [UNAVAILABLE_SAID, 0]);
      assert.ok(!/Fynd-reviewed/.test(await page.textContent('#fit-compare')), 'an imported chart is never called Fynd-reviewed');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    await test('a chart copied from a page and pasted anywhere outside a field: not read — no item, no form, nothing compared; a product link pasted the same way is still looked up', async () => {
      const page = await openPage();
      await garment(page);
      await pasteAnywhere(page, GARMENT_HTML_TEXT, GARMENT_HTML);
      await page.waitForTimeout(300);
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.ready()]), ['none', false], 'the clipboard’s table is not taken in');
      assert.deepStrictEqual(await matched(page, NO_FORM), []);
      assert.deepStrictEqual(await pasteShut(page), [true, 0]);
      assert.deepStrictEqual(page.posted, []);
      /* a link, pasted the same way: looked up as the item */
      await pasteAnywhere(page, SHOP);
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
      assert.strictEqual(await page.inputValue('#ffi-link'), SHOP);
      assert.notStrictEqual(await page.evaluate(() => window.FindFitItem.state()), 'none');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'a page Fynd can’t read: nothing compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a body chart the extension hands over stays a body chart; one that doesn’t say how it’s measured is said so, measurement by measurement — never ready, nothing compared, no chart value in the garment', async () => {
      /* a body chart */
      let page = await openPage(`index.html#fynd-chart=${fromExtension([['Size', 'Chest', 'Waist'], ['S', '88-92', '72-76'], ['M', '96-100', '80-84']], 'Body measurements (cm)')}`);
      await page.waitForSelector('#ffi-found[data-state="body-only"]', { state: 'attached' });
      await garment(page);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-target').hidden, document.querySelector('.ff-action').hidden]), [false, true], 'step 2 stays, the Compare area goes');
      assert.deepStrictEqual(await matched(page, '#ffi-next, #ffi-confirm'), [], 'a body chart is never offered a garment comparison');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      assert.strictEqual(await page.evaluate(() => window.FindFitReference.current().garment.anchor.measurements), undefined, 'no body value made a garment measurement');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
      /* a garment chart that doesn't say how it measures */
      page = await openPage(`index.html#fynd-chart=${fromExtension([['Size', 'Chest', 'Length'], ['S', '108', '68'], ['M', '114', '70']], 'Garment measurements (cm)')}`);
      await page.waitForSelector('#ffi-found[data-state="incomplete"]', { state: 'attached' });
      await garment(page);
      await page.waitForSelector('#ffi-found[data-state="incomplete"]');
      /* its own words say it is the garment's, in cm: how each is measured is the shopper's to say from the
         retailer's guide, one row each — nothing chosen for them, nothing compared before they answer */
      assert.deepStrictEqual(await page.$$eval('#ffi-methods select', (ss) => ss.map((x) => [x.dataset.dim, x.value])), [['chestWidth', ''], ['bodyLength', '']]);
      assert.strictEqual(await page.isDisabled('#ffi-methods-use'), true);
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)), []);
      assert.deepStrictEqual(await matched(page, '#ffi-next, #ffi-confirm'), []);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no form to fill in what it doesn’t say');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the unit: a chart that gives none is never guessed — said so, never ready, and there is no unit to choose on the page; nothing compared', async () => {
      const page = await openPage(`index.html#fynd-chart=${fromExtension([['Size', 'Chest width', 'Length (from high point of shoulder)'], ['S', '54', '68'], ['M', '57', '70']], 'Garment measurements (laid flat)')}`);
      await page.waitForSelector('#ffi-found[data-state]:not([data-state="loading"])', { state: 'attached' });
      await garment(page);
      await page.waitForSelector('#ffi-found[data-state="incomplete"]');
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)), ['The chart doesn’t say whether it is in centimetres or inches.']);
      /* its kind read from the product's own name; its unit never guessed */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.type()]), [false, 'hoodies']);
      assert.deepStrictEqual(await matched(page, 'input[name="ff-unit"], #ffi-confirm'), [], 'no unit to choose, nothing to tick');
      assert.strictEqual(await page.isVisible('#ffi-chart-unit'), false, 'the paste box’s own unit stays shut away with it');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a link Fynd can’t read: its card’s quiet paste line opens Paste Size Chart; the retailer’s chart pasted there is the shopper’s own (UNIQLO pair checked in memory) — compared by the engine as “your-candidate”, never verified, and said to be their pasted chart', () => asChecked(UQ_PAIR, async () => {
      const page = await openPage();
      await garment(page);
      if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', SHOP);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-paste-chart', (bs) => bs.map((b) => b.textContent)), ['Paste its size chart']);
      assert.deepStrictEqual(page.posted, [], 'nothing compared for a page Fynd couldn’t read');
      await page.click('#ffi-found .ffi-paste-chart');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chart-text');
      /* measured UNIQLO's way (length and sleeve from the centre back), in inches, as copied from the page */
      const answers = [];
      page.on('response', (r) => { if (/size-recommendation\?compare=1&candidate=1/.test(r.url())) answers.push(r); });
      await page.fill('#ffi-chart-text', 'Garment measurements (laid flat, inches)\nSize\tChest width\tBody length (from centre back)\tSleeve length (from centre back)\nS\t22.25\t25.5\t33.75\nM\t23.5\t26.75\t34.75\nL\t25\t28\t35.75');
      await page.click('#ffi-chart-go');
      await page.waitForFunction(() => window.FindFitItem.basis() === 'paste');
      /* a pasted table doesn't say its kind, and this link names no product: asked, never guessed */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.type(), window.FindFitItem.ready()]), [null, false]);
      assert.deepStrictEqual(page.posted, [], 'nothing compared before the kind is said');
      await page.selectOption('#ffi-type', 'hoodies');
      await page.waitForTimeout(300);
      if (!page.posted.length && await page.isEnabled('#ff-submit')) await page.click('#ff-submit');
      for (let i = 0; i < 80 && !answers.length; i += 1) await page.waitForTimeout(100);
      assert.strictEqual(answers.length, 1, 'compared once');
      const got = await answers[0].json();
      assert.deepStrictEqual([got.decision.outcome, got.decision.size, got.comparison.productId], ['OK', 'M', 'your-candidate'], JSON.stringify(got.decision).slice(0, 300));
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)), 'never verified');
      const sent = page.posted[0].chart;
      /* the shopper's numbers alone: the link stays on the card, never sent to tie the chart to anything */
      assert.deepStrictEqual([sent.measures, sent.unit, sent.url == null], ['finished-garment', 'in', true]);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.product().url), SHOP, 'the card keeps the link the shopper gave');
      assert.ok(sent.sizes.every((x) => Object.values(x.provenance).every((p) => p.source === 'shopper')), JSON.stringify(sent.sizes[0].provenance));
      await page.waitForSelector('#fit-compare .fit-compare-recommended');
      assert.deepStrictEqual([await page.getAttribute('#fit-compare .ff-basis', 'data-basis'), await page.textContent('#fit-compare .ff-basis')],
        ['shopper-paste', 'Based on your pasted chart — shopper-provided chart, not independently verified']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    }));

    console.log('\nThe homepage: no dead-end cards, nothing unapproved compared');

    const RECORDS = require('../api/_sizing/records');
    const openLink = async (page, url) => {
      await garment(page);
      if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', url);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
    };

    await test('with nothing approved (today), no record card, no callout and the paste box shut: a stored chart opened by its link is still held — never ticked, no paste or hand entry in its place, never compared; a body guide is information only', async () => {
      const page = await openPage();
      await page.evaluate(() => window.FindFitQuickPicks.reload());
      assert.deepStrictEqual([await page.isHidden('#ffk'), await page.$$eval('[data-record-id]', (ns) => ns.length)], [true, 0], 'today nothing is approved, so no card at all');
      assert.strictEqual(await page.$('#ffk-empty, #ffk-paste'), null, 'no empty-state callout of its own');
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no measurement form');
      assert.deepStrictEqual(await pasteShut(page), [true, 0], 'the paste box shut');
      /* a stored garment chart, by its link: held */
      await openLink(page, RECORDS.byId('zara-00761810-basic-heavyweight-hoodie-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Zara’s published size chart');
      /* its published values in view at once, marked not yet checked by Fynd — and nothing worked out from them */
      assert.strictEqual(await page.isHidden('#ffi-stored-chart'), false);
      assert.ok((await page.$$eval('#ffi-stored-chart .size-chart-pending', (ns) => ns.map((n) => n.textContent))).includes('Not yet checked by Fynd'));
      assert.strictEqual(await page.$('#ffi-confirm'), null);
      assert.strictEqual(await page.$('#ffi-next'), null, 'a held record is never offered a comparison');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no hand entry offered in its place');
      assert.deepStrictEqual(await pasteShut(page), [true, 0], 'nor a paste: Fynd’s own unreviewed numbers never come back as the shopper’s');
      /* a body-size guide, by its link: information only */
      await page.click('#ffi-edit');
      await openLink(page, RECORDS.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      assert.deepStrictEqual(await matched(page, '#ffi-found .ffi-paste-chart, #ffi-found .ffi-by-hand'), []);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'nothing unapproved compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a held record’s card offers no paste of the retailer’s chart; the stored copy, sent to the server as a chart anyway, is refused — never compared as a Fynd record', async () => {
      const page = await openPage();
      const z = RECORDS.byId('zara-00761350-basic-relaxed-fit-hoodie-us');
      await openLink(page, z.product.url);
      await page.waitForSelector('#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]');
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no hand entry');
      assert.deepStrictEqual(await pasteShut(page), [true, 0], 'no paste box');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'nothing compared');
      /* the stored copy, sent as a chart to compare: refused by the server, as before */
      const g = z.charts.garment;
      const copy = { measures: 'finished-garment', type: 'hoodies', brand: z.brand, name: z.product.name, url: z.product.url, unit: z.units,
        methods: Object.assign({ registry: require('../api/_sizing/methods').REGISTRY_VERSION }, Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method]))),
        sizes: z.sizes.filter((s) => g.sizes[s]).map((s) => ({ size: s, measurements: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.sizes[s][d].value])),
          provenance: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, { source: 'fynd-record', header: d }])) })) };
      const refused = await page.evaluate((c) => window.Account.sizing.compareChart(c, { reference: { type: 'hoodies', garment: { favorite: 'perfect', anchor: { brand: null, size: null, measurements: { unit: 'cm', chestWidth: '57', bodyLength: '70' } } } } }), copy);
      assert.deepStrictEqual([refused.ok, refused.data.reason], [false, 'record-not-reviewed'], JSON.stringify(refused.data));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nthe extension’s chart: a shopper-imported chart, ticked before it is compared');

    await test('a chart the Fynd extension read from the open page: labelled a shopper-imported chart, never a Fynd record; compared only after the tick, as the page’s table (the garment owned found by search, UNIQLO pair checked in memory)', () => asChecked(UQ_PAIR, async () => {
      const raw = {
        url: 'https://shop.example.test/products/harbour-fleece-hoodie', canonical: 'https://shop.example.test/products/harbour-fleece-hoodie', title: 'Harbour Fleece Hoodie | Illustrative Shop', retailer: 'Illustrative Shop',
        product: { name: 'Harbour Fleece Hoodie', brand: 'Illustrative Brand', sizes: ['S', 'M', 'L'] },
        tables: [{ rows: [['Size', 'Chest width (flat)', 'Length (from high point of shoulder)', 'Shoulder width (seam to seam)'], ['S', '54', '68', '48'], ['M', '57', '70', '50'], ['L', '60', '72', '52']], caption: 'Garment measurements (cm)', before: '', visible: true }]
      };
      progress('payload creation: start');
      const encoded = Payload.encode(Payload.build(raw, 0));
      progress(`payload creation: done (${encoded.length} chars)`);
      progress('browser page opening: start');
      const page = await openPage(`index.html#fynd-chart=${encoded}`);
      progress('browser page opening: done');
      /* read at once, held in step 2 until the garment is found and used */
      await page.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
      assert.strictEqual(await page.isHidden('#ff-step-target'), true, 'step 2 waits for the garment');
      progress('reference garment setup: start');
      await garment(page);
      progress('reference garment setup: done');
      progress('imported-chart rendering: start');
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      progress('imported-chart rendering: done');
      assert.deepStrictEqual(await provenance(page), ['extension', 'Shopper-imported chart — not verified by Fynd']);
      assert.ok(!/Fynd record|checked by Fynd|reviewed/.test(await page.textContent('#ffi-found')));
      /* the garment already there: no "add your garment" line, and the tick is still asked */
      await page.waitForSelector('#ffi-next', { state: 'detached' });
      await page.waitForTimeout(300);
      assert.deepStrictEqual(page.posted, [], 'nothing compared before the tick');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      progress('confirmation checkbox: start');
      await page.check('#ffi-confirm');
      progress('confirmation checkbox: done');
      progress('comparison response: waiting');
      const got = await (await answer).json();
      progress('comparison response: received');
      assert.ok(page.posted[0].chart.sizes.every((s) => Object.values(s.provenance).every((x) => x.source === 'page-table')));
      assert.strictEqual(got.comparison.productId, 'your-candidate');
      const targets = got.decision.dimensions.filter((d) => d.target).map((d) => d.target.status);
      assert.ok(targets.every((s) => s === 'shopper-entered'), JSON.stringify(targets));
      assert.deepStrictEqual(page.errors, []);
      progress('context cleanup: start');
      await page.context().close();
      progress('context cleanup: done');
    }));

    console.log('\na garment kept by its label (today: nothing approved): a chart brought in is never compared, and the ways to a measured garment are said');

    /* the one line said in place of a size, beside a garment kept by its label in this visit */
    const LABEL_ONLY_SAID = 'This item’s chart can only be compared with your garment’s own measurements, and a size on a label isn’t one. A chart from another shop needs your garment’s chest, its length, and its sleeve from the centre back or its shoulders at the broadest point. Save your garment with them on your fit profile (under “Measured another way”), or measure it in the Fynd extension. This item stays here meanwhile.';
    /* every comparison or estimate the page asks of the server */
    const sizingAsks = (page) => {
      const asked = [];
      page.on('request', (r) => { if (r.method() === 'POST' && /size-recommendation\?.*(compare|estimate)=1/.test(r.url())) asked.push(r.url().replace(/^.*\?/, '')); });
      return asked;
    };
    const whySaid = (page) => page.$eval('#fit-compare .ff-unavailable-why', (n) => n.textContent).catch(() => null);
    /* the garment found by search and kept by its label alone: no measurement, no approved record behind it */
    const labelKept = (page) => page.evaluate(() => [window.FindFitReference.usable().ok, Boolean(window.FindFitReference.labelReference()), window.FindFitReference.describe().measured]);

    await test('journey A — a garment kept by its label, then a chart pasted for a link Fynd can’t read: the chart is ready as the shopper’s own, yet nothing is compared or estimated; the extension and the fit profile are named as the ways to a measured garment', async () => {
      const page = await openPage();
      const asked = sizingAsks(page);
      await garment(page);
      assert.deepStrictEqual(await labelKept(page), [false, true, false], 'kept by its label, never a reference garment');
      if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', SHOP);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found[data-state="unavailable"] .ffi-card');
      await page.click('#ffi-found .ffi-paste-chart');
      await page.fill('#ffi-chart-text', GARMENT_TSV);
      await page.click('#ffi-chart-go');
      await page.waitForFunction(() => window.FindFitItem.basis() === 'paste');
      await page.selectOption('#ffi-type', 'hoodies');
      /* the shopper's own numbers: nothing to tick, ready to compare */
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.state(), window.FindFitItem.ready()]), ['assisted', true]);
      for (let i = 0; i < 40 && (await whySaid(page)) !== LABEL_ONLY_SAID; i += 1) {
        if (i === 10 && await page.isEnabled('#ff-submit')) await page.click('#ff-submit');
        await page.waitForTimeout(100);
      }
      assert.deepStrictEqual(await neutral(page), [UNAVAILABLE_SAID, 0]);
      assert.strictEqual(await whySaid(page), LABEL_ONLY_SAID);
      assert.deepStrictEqual(asked, [], 'no comparison and no estimate asked: a label is not a measurement');
      assert.deepStrictEqual(await matched(page, NO_FORM), [], 'no measurement form put in its place');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('journey D1 — a garment kept by its label, then a chart from the extension (#fynd-chart=…): before and after the tick, nothing is compared or estimated, and the same ways on are said', async () => {
      const rows = [['Size', 'Chest width (flat)', 'Length (from high point of shoulder)', 'Shoulder width (seam to seam)'], ['S', '54', '68', '48'], ['M', '57', '70', '50'], ['L', '60', '72', '52']];
      const page = await openPage(`index.html#fynd-chart=${fromExtension(rows, 'Garment measurements (cm)')}`);
      const asked = sizingAsks(page);
      await page.waitForSelector('#ffi-found[data-state="assisted"]', { state: 'attached' });
      await garment(page);
      assert.deepStrictEqual(await labelKept(page), [false, true, false], 'kept by its label, never a reference garment');
      await page.waitForFunction((said) => { const n = document.querySelector('#fit-compare .ff-unavailable-why'); return Boolean(n && n.textContent === said); }, LABEL_ONLY_SAID);
      await page.check('#ffi-confirm');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), true, 'ticked: the chart is ready as the shopper’s confirmed numbers');
      await page.waitForTimeout(400);
      assert.deepStrictEqual(await neutral(page), [UNAVAILABLE_SAID, 0]);
      assert.strictEqual(await whySaid(page), LABEL_ONLY_SAID);
      assert.deepStrictEqual(asked, [], 'no comparison and no estimate asked, before or after the tick');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });
  } finally {
    progress('browser cleanup: start');
    await browser.close();
    progress('browser cleanup: done');
    server.close();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
})();

/* what a selector matches, described as tag#id.class: a failed assertion on this prints a short list,
   where one on Playwright's element handles inspects the whole browser connection and can exhaust the heap */
function matched(page, selector) {
  return page.$$eval(selector, (ns) => ns.map((n) => n.tagName.toLowerCase() + (n.id ? `#${n.id}` : '')
    + (typeof n.className === 'string' && n.className.trim() ? `.${n.className.trim().split(/\s+/).join('.')}` : '')));
}
