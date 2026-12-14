#!/usr/bin/env node
/* =========================================================
   Fynd — a shopper-imported size chart on Find Fit, in a browser

   index.html in Chromium against Fynd's REAL /api/size-recommendation
   handler (the engine and decision, unchanged), offline. Two ways a
   shopper brings a chart Fynd doesn't hold:

     Paste Size Chart   copied from any shop's page and pasted — into its
                        own box, or anywhere on the page with the
                        clipboard's own table. A garment chart whose
                        headings state every method is compared at once,
                        as the shopper's own numbers (no tick, as with
                        hand entry), labelled "Shopper-imported chart —
                        pasted by you". A body chart, a chart that doesn't
                        say what it measures or how, or a unit at odds with
                        the chart's, is said so: nothing compared
     the extension      #fynd-chart=… as the Fynd extension opens Find Fit:
                        labelled "Shopper-imported chart — not verified by
                        Fynd", still compared only once the shopper ticks
                        that it matches the product page

   And the homepage, with no paste or extension row of its own (no
   "Compare any item" card, no "Paste a size chart" line): the same box
   opened by FindFitItem.openChartPaste or a card's paste; no card for a stored or
   body-guide record; a stored garment chart nobody has reviewed, opened
   by its link, is still held (never compared), with the paste as its way
   on. The whole journey: a chart pasted with no garment yet says what is
   next; the garment added, the existing engine decides — and a real
   recommendation, with its folded breakdown, only when it says OK.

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
const BODY_TSV = 'Body measurements (cm)\nSize\tChest\tWaist\nS\t88-92\t72-76\nM\t96-100\t80-84';
const UNSAID_TSV = 'Garment measurements (cm)\nSize\tChest\tLength\nS\t108\t68\nM\t114\t70';
/* a chart whose sleeve is measured from the centre back: comparable once the shopper's garment is measured the same way */
const GARMENT_CB = 'Garment measurements (laid flat, cm)\nSize\tChest width\tLength (from high point of shoulder)\tSleeve length (centre back)\nS\t54\t68\t82\nM\t57\t70\t84\nL\t60\t72\t86';
const NO_UNIT_TSV = 'Garment measurements (laid flat)\nSize\tChest width\tLength (from high point of shoulder)\nS\t54\t68\nM\t57\t70';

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
  /* this visit's garment, typed by hand the reference form's way */
  async function garment(page) {
    await page.waitForSelector('#ff-reference .ffr-form #ffr-manual-link');
    await page.click('#ffr-manual-link');
    await page.selectOption('#ffr-type', 'hoodies');
    await page.selectOption('#ffr-size', 'M');
    await page.check('input[name="ff-unit"][value="cm"]');
    for (const [k, v] of Object.entries({ chestWidth: 57, shoulderWidth: 50, bodyLength: 70, sleeveLength: 61 })) await page.fill(`#ffr-m-${k}`, String(v));
    await page.click('#ffr-use');
    await page.waitForSelector('.ff-ref--visit');
  }
  /* a paste into the chart box: the text the browser puts in, then the paste event with the clipboard's data */
  async function pasteInto(page, text, html) {
    if (await page.isHidden('#ffi-chart-paste')) await page.evaluate(() => window.FindFitItem.openChartPaste(true));
    await page.fill('#ffi-chart-text', text);
    await page.evaluate(([t, h]) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', t);
      if (h) dt.setData('text/html', h);
      document.getElementById('ffi-chart-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [text, html || null]);
  }
  const provenance = (page) => page.$eval('#ffi-found .ffi-provenance', (n) => [n.dataset.provenance, n.textContent]);

  try {
    console.log('\nPaste Size Chart: compared at once as the shopper’s own numbers');

    await test('the landing screen has no paste or extension row; the one paste box is still on the page, hidden, and opens focused with its unit choice', async () => {
      const page = await openPage();
      assert.deepStrictEqual(await page.$$('#ffh, #ffh-title, #ffh-ext, #ffi-tools, #ffi-chart-toggle, #ffi-ext-link'), [], 'no Compare any item card, no paste or extension row');
      assert.strictEqual(await page.isHidden('#ffi-chart-paste'), true);
      await page.evaluate(() => window.FindFitItem.openChartPaste(true));
      assert.strictEqual(await page.isVisible('#ffi-chart-paste'), true);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chart-text');
      assert.deepStrictEqual(await page.$$eval('#ffi-chart-unit option', (os) => os.map((o) => o.value)), ['', 'cm', 'in']);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a chart pasted with no garment yet: its card says what is next, and Add your garment goes to the existing garment step; nothing compared until a garment is there — then the engine decides, the line gone', async () => {
      const page = await openPage();
      await pasteInto(page, GARMENT_CB);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await provenance(page), ['paste', 'Shopper-imported chart — pasted by you, not verified by Fynd']);
      assert.strictEqual(await page.textContent('#ffi-next'), 'Next, add a garment you already own to compare it with. Add your garment');
      await page.selectOption('#ffi-type', 'hoodies');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'no garment, no comparison');
      assert.strictEqual(await page.$$eval('#fit-compare .fit-compare-recommended', (ns) => ns.length), 0);
      await page.click('#ffi-next .ffi-next-go');
      assert.strictEqual(await page.evaluate(() => Boolean(document.activeElement.closest('#ff-step-reference'))), true, 'focus in the garment step');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await garment(page);
      await answer;
      assert.strictEqual(await page.$('#ffi-next'), null, 'the next-step line goes once a garment is there');
      /* and comes back if that garment is let go */
      await page.evaluate(() => window.FindFitReference.forget());
      await page.waitForSelector('#ffi-next');
      assert.strictEqual(await page.textContent('#ffi-next'), 'Next, add a garment you already own to compare it with. Add your garment');
      assert.ok(await page.$eval('#ffi-next .ffi-next-go', (b) => b.getBoundingClientRect().height >= 44), 'a 44px target');
      assert.strictEqual(page.posted.length, 1);
      assert.ok(page.posted[0].chart.sizes.every((x) => Object.values(x.provenance).every((v) => v.source === 'shopper')), 'still the shopper’s own numbers');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the whole journey to a size: paste → garment → the engine says what is missing (no size, no breakdown) → measured the chart’s way → OK: one recommended size, its sentence, “Based on your pasted chart”, and the breakdown folded, opening by keyboard, its values the engine’s own', async () => {
      const page = await openPage();
      await pasteInto(page, GARMENT_CB);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      await page.selectOption('#ffi-type', 'hoodies');
      let answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await garment(page);
      let got = await (await answer).json();
      /* the typed garment's sleeve is seam-measured, the chart's centre-back; the seam-measured shoulder has no partner: too few to recommend */
      assert.strictEqual(got.decision.outcome, 'INSUFFICIENT_DATA', JSON.stringify(got.decision).slice(0, 300));
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.deepStrictEqual(await page.$$('#fit-compare .fit-compare-recommended, #fit-compare .ff-basis, #fit-compare .ff-explain, #fit-compare .ff-breakdown, #fit-compare .ff-how'), [], 'no size, no breakdown of a comparison that didn’t happen');
      /* the next useful action, the existing one: measure the sleeve the chart's way */
      await page.waitForSelector('#ff-measure-more:not([hidden]) #ff-more-sleeveLength');
      answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.fill('#ff-more-sleeveLength', '84');
      await page.click('#ff-measure-more .ff-more-save');
      got = await (await answer).json();
      assert.deepStrictEqual([got.decision.outcome, got.decision.size], ['OK', 'M'], JSON.stringify(got.decision).slice(0, 300));
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)), 'never verified');
      await page.waitForSelector('#fit-compare .fit-compare-recommended');
      assert.strictEqual((await page.textContent('#fit-compare .fit-compare-recommended')).trim(), `Recommended size: ${got.decision.size}`);
      assert.deepStrictEqual(await page.$$eval('#fit-compare .fit-compare-recommended', (ns) => ns.length), 1);
      /* the garment typed here has no name, so it is called by its size; the sentence is the engine's chest difference */
      assert.match(await page.textContent('#fit-compare .ff-explain'), /^Closest to your M\. Chest width (matches to within 0\.1 cm|differs by [+−][\d.]+ cm)\.$/);
      assert.strictEqual(await page.getAttribute('#fit-compare .ff-basis', 'data-basis'), 'shopper-paste');
      assert.ok(!/Fynd-reviewed/.test(await page.textContent('#fit-compare')));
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
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a garment chart pasted into its box: labelled a shopper-imported chart, no tick, one question (its kind), then compared at once by the engine — every value the shopper’s own, never verified', async () => {
      const page = await openPage();
      await pasteInto(page, GARMENT_TSV);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      /* a garment chart: the garment step is shown for it */
      await garment(page);
      assert.deepStrictEqual(await provenance(page), ['paste', 'Shopper-imported chart — pasted by you, not verified by Fynd']);
      assert.strictEqual(await page.textContent('#ffi-found .ffi-name'), 'Your pasted size chart');
      assert.match(await page.textContent('#ffi-found .ffi-status'), /^You pasted this chart, so Fynd compares it as your own numbers/);
      assert.strictEqual(await page.$('#ffi-confirm'), null, 'nothing to tick: the shopper supplied it');
      assert.ok(!/verified by Fynd(?! )|checked by Fynd|Fynd record/.test((await page.textContent('#ffi-found')).replace('not verified by Fynd', '')));
      /* its values, as pasted, open to see */
      assert.deepStrictEqual(await page.$$eval('#ffi-details tbody tr', (trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent))), [['S', '54', '68', '48'], ['M', '57', '70', '50'], ['L', '60', '72', '52']]);
      /* the kind of garment isn't in a pasted table: asked once, then the comparison runs by itself */
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'not before its kind is known');
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.selectOption('#ffi-type', 'hoodies');
      const got = await (await answer).json();
      assert.strictEqual(page.posted.length, 1);
      const sent = page.posted[0].chart;
      assert.deepStrictEqual([sent.measures, sent.unit, sent.url], ['finished-garment', 'cm', null]);
      assert.deepStrictEqual(sent.methods, { registry: sent.methods.registry, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'seam-to-seam' });
      assert.deepStrictEqual(sent.sizes.map((s) => [s.size, s.measurements]), [['S', { chestWidth: 54, bodyLength: 68, shoulderWidth: 48 }], ['M', { chestWidth: 57, bodyLength: 70, shoulderWidth: 50 }], ['L', { chestWidth: 60, bodyLength: 72, shoulderWidth: 52 }]]);
      assert.ok(sent.sizes.every((s) => Object.values(s.provenance).every((x) => x.source === 'shopper')), 'the shopper’s own numbers, never a page’s or a record’s');
      /* the server's answer: the shopper's candidate, decided by the existing rules alone */
      assert.strictEqual(got.comparison.productId, 'your-candidate');
      assert.ok(['OK', 'NO_MATCH', 'INSUFFICIENT_DATA'].includes(got.decision.outcome));
      const targets = got.decision.dimensions.filter((d) => d.target).map((d) => d.target.status);
      assert.ok(targets.length && targets.every((s) => s === 'shopper-entered'), JSON.stringify(targets));
      assert.ok(!/"verification":"verified"|"dataStatus":"verified"/.test(JSON.stringify(got)));
      await page.waitForSelector('#fit-compare:not([hidden]):not([data-verdict="loading"]) .fit-compare-title');
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.basis()), 'paste');
      /* this typed reference shares only chest and length with the paste: no size, so no provenance label or breakdown is drawn for one */
      if (got.decision.outcome === 'INSUFFICIENT_DATA') assert.deepStrictEqual(await page.$$('#fit-compare .ff-basis, #fit-compare .ff-explain, #fit-compare .ff-breakdown'), []);
      else assert.strictEqual(await page.getAttribute('#fit-compare .ff-basis', 'data-basis'), 'shopper-paste');
      assert.ok(!/Fynd-reviewed/.test(await page.textContent('#fit-compare')), 'a pasted chart is never called Fynd-reviewed');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a chart copied from a page and pasted anywhere outside a field: the clipboard’s own table is read (units in its cells), and it is compared the same way', async () => {
      const page = await openPage();
      await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
      await page.evaluate(([t, h]) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        dt.setData('text/html', h);
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, [GARMENT_HTML_TEXT, GARMENT_HTML]);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await provenance(page), ['paste', 'Shopper-imported chart — pasted by you, not verified by Fynd']);
      /* a garment chart: the garment step is shown for it */
      await garment(page);
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.selectOption('#ffi-type', 'hoodies');
      await answer;
      const sent = page.posted[0].chart;
      assert.deepStrictEqual([sent.unit, sent.sizes.map((s) => s.measurements)], ['cm', [{ chestWidth: 54, bodyLength: 68 }, { chestWidth: 57, bodyLength: 70 }, { chestWidth: 60, bodyLength: 72 }]]);
      /* a paste of anything else outside a field does nothing */
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('a pasted body chart stays a body chart; one that doesn’t say how it’s measured is said so, measurement by measurement; prose is no table — nothing compared, never ready', async () => {
      const page = await openPage();
      /* a garment chart first, and the shopper's garment beside it: the builder shown */
      await pasteInto(page, GARMENT_TSV);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      await garment(page);
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-reference').hidden, document.querySelector('.ff-action').hidden]), [false, false]);
      await pasteInto(page, BODY_TSV);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      /* one subtitle names the card (no brand on a pasted chart); no comparison builder for a body chart */
      assert.match(await page.textContent('#ffi-card-title'), /^Body-size guide · (ranges|values) describe body measurements, not finished-garment measurements\.$/);
      assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('ff-step-reference').hidden, document.querySelector('.ff-action').hidden]), [true, true]);
      assert.strictEqual(await page.$('#ffi-next'), null, 'a body chart is never offered a garment comparison');
      assert.deepStrictEqual(await provenance(page), ['paste', 'Shopper-imported chart — pasted by you, not verified by Fynd']);
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      await pasteInto(page, UNSAID_TSV);
      await page.waitForSelector('#ffi-found[data-state="incomplete"]');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-reason'), 'Fynd read the chart you pasted, but can’t compare it reliably:');
      assert.strictEqual(await page.$('#ffi-next'), null);
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)),
        ['The chart doesn’t say how “Chest” is measured.', 'The chart doesn’t say how “Length” is measured.']);
      assert.strictEqual(await page.evaluate(() => window.FindFitItem.ready()), false);
      await pasteInto(page, 'This hoodie runs large. Size down.');
      await page.waitForSelector('#ffi-chart-error.show');
      assert.match(await page.textContent('#ffi-chart-error'), /^Fynd couldn’t find a size table in what you pasted/);
      assert.strictEqual(await page.getAttribute('#ffi-chart-text', 'aria-invalid'), 'true');
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('the unit: a chart that gives none waits for the shopper’s word (never guessed); a word at odds with the chart’s own is refused', async () => {
      const page = await openPage();
      await pasteInto(page, NO_UNIT_TSV);
      await page.waitForSelector('#ffi-found[data-state="incomplete"]');
      assert.deepStrictEqual(await page.$$eval('#ffi-found .ffi-why li', (ls) => ls.map((l) => l.textContent)), ['The chart doesn’t say whether it is in centimetres or inches.']);
      await page.selectOption('#ffi-chart-unit', 'cm');
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.type()]), [false, null]);
      /* a chart in cm, the shopper's word inches: refused, the item left as it was */
      await page.click('#ffi-edit');
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ffi-chart-text', 'Edit goes back to the pasted chart');
      await page.fill('#ffi-chart-text', GARMENT_TSV);
      await page.selectOption('#ffi-chart-unit', 'in');
      await page.waitForSelector('#ffi-chart-error.show');
      assert.match(await page.textContent('#ffi-chart-error'), /^The chart itself gives a different unit/);
      assert.deepStrictEqual(page.posted, []);
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nThe homepage: no dead-end cards, nothing unapproved compared');

    const RECORDS = require('../api/_sizing/records');
    const openLink = async (page, url) => {
      if (await page.isHidden('#ffi-link')) await page.click('#ffi-paste-toggle');
      await page.fill('#ffi-link', url);
      await page.press('#ffi-link', 'Enter');
      await page.waitForSelector('#ffi-found:not([data-state="loading"])[data-state]');
    };

    await test('with nothing approved (today), no record card and no callout: the paste box closed at load, opened by a held card’s paste; a stored chart opened by its link is still held — never ticked, the paste box never filled with its numbers, never compared', async () => {
      const page = await openPage();
      await page.evaluate(() => window.FindFitQuickPicks.reload());
      assert.deepStrictEqual([await page.isHidden('#ffk'), await page.$$eval('[data-record-id]', (ns) => ns.length)], [true, 0], 'today nothing is approved, so no card at all');
      assert.strictEqual(await page.$('#ffk-empty, #ffk-paste'), null, 'no empty-state callout of its own');
      assert.strictEqual(await page.isHidden('#ffi-chart-paste'), true, 'closed at load');
      assert.strictEqual(await page.$('#ffi-chart-toggle'), null, 'no landing-screen toggle');
      /* a stored garment chart, by its link: held, its card's way on is the paste */
      await openLink(page, RECORDS.byId('zara-00761810-basic-heavyweight-hoodie-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]');
      assert.strictEqual(await page.textContent('#ffi-found .ffi-card-title'), 'Garment measurements stored · not yet reviewed');
      assert.strictEqual(await page.$('#ffi-confirm'), null);
      assert.strictEqual(await page.$('#ffi-next'), null, 'a held record is never offered a comparison');
      assert.deepStrictEqual(await page.evaluate(() => [window.FindFitItem.ready(), window.FindFitItem.source() == null]), [false, true]);
      assert.strictEqual(await page.textContent('#ffi-found .ffi-paste-chart'), 'Paste the retailer’s size chart');
      await page.click('#ffi-stored-chart-toggle');
      await page.click('#ffi-found .ffi-paste-chart');
      assert.deepStrictEqual([await page.evaluate(() => document.activeElement.id), await page.inputValue('#ffi-chart-text')], ['ffi-chart-text', ''], 'never prefilled with the stored numbers');
      /* a body-size guide, by its link: information only, no paste button of its own — the paste
         box is still opened from Paste a size chart, under the search */
      await page.click('#ffi-edit');
      await openLink(page, RECORDS.byId('carhartt-k121-loose-fit-midweight-hoodie-us').product.url);
      await page.waitForSelector('#ffi-found[data-state="body-only"]');
      assert.deepStrictEqual(await page.$$('#ffi-found .ffi-paste-chart, #ffi-found .ffi-by-hand'), []);
      await page.waitForTimeout(200);
      assert.deepStrictEqual(page.posted, [], 'nothing unapproved compared');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    await test('from a held record’s card, the retailer’s chart the shopper pastes follows the shopper-imported path: labelled pasted by you, every value the shopper’s own — never a fynd-record — and the server still refuses the stored copy', async () => {
      const page = await openPage();
      const z = RECORDS.byId('zara-00761350-basic-relaxed-fit-hoodie-us');
      await openLink(page, z.product.url);
      await page.waitForSelector('#ffi-found[data-state="incomplete"] .ffi-card[data-reason="not-reviewed"]');
      await page.click('#ffi-found .ffi-paste-chart');
      assert.strictEqual(await page.inputValue('#ffi-chart-text'), '');
      await pasteInto(page, GARMENT_TSV);
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      assert.deepStrictEqual(await provenance(page), ['paste', 'Shopper-imported chart — pasted by you, not verified by Fynd']);
      assert.strictEqual(await page.textContent('#ffi-found .ffi-name'), 'Your pasted size chart');
      /* a garment chart: the garment step is shown for it */
      await garment(page);
      const answer = page.waitForResponse((r) => /size-recommendation\?compare=1&candidate=1/.test(r.url()));
      await page.selectOption('#ffi-type', 'hoodies');
      await answer;
      assert.strictEqual(page.posted.length, 1);
      const sent = page.posted[0].chart;
      assert.deepStrictEqual(sent.sizes.map((s) => [s.size, s.measurements]), [['S', { chestWidth: 54, bodyLength: 68, shoulderWidth: 48 }], ['M', { chestWidth: 57, bodyLength: 70, shoulderWidth: 50 }], ['L', { chestWidth: 60, bodyLength: 72, shoulderWidth: 52 }]], 'the pasted chart, not the stored one');
      assert.ok(sent.sizes.every((s) => Object.values(s.provenance).every((x) => x.source === 'shopper')), JSON.stringify(sent.sizes[0].provenance));
      assert.ok(!/fynd-record/.test(JSON.stringify(sent)));
      /* the stored copy, sent as a chart to compare: refused by the server, as before */
      const g = z.charts.garment;
      const copy = { measures: 'finished-garment', type: 'hoodies', brand: z.brand, name: z.product.name, url: z.product.url, unit: z.units,
        methods: Object.assign({ registry: sent.methods.registry }, Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.dimensions[d].method]))),
        sizes: z.sizes.filter((s) => g.sizes[s]).map((s) => ({ size: s, measurements: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, g.sizes[s][d].value])),
          provenance: Object.fromEntries(Object.keys(g.dimensions).map((d) => [d, { source: 'fynd-record', header: d }])) })) };
      const refused = await page.evaluate((c) => window.Account.sizing.compareChart(c, { reference: { type: 'hoodies', garment: { favorite: 'perfect', anchor: { brand: null, size: null, measurements: { unit: 'cm', chestWidth: '57', bodyLength: '70' } } } } }), copy);
      assert.deepStrictEqual([refused.ok, refused.data.reason], [false, 'record-not-reviewed'], JSON.stringify(refused.data));
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });

    console.log('\nthe extension’s chart: a shopper-imported chart, ticked before it is compared');

    await test('a chart the Fynd extension read from the open page: labelled a shopper-imported chart, never a Fynd record; compared only after the tick, as the page’s table', async () => {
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
      progress('imported-chart rendering: start');
      await page.waitForSelector('#ffi-found[data-state="assisted"]');
      progress('imported-chart rendering: done');
      assert.deepStrictEqual(await provenance(page), ['extension', 'Shopper-imported chart — not verified by Fynd']);
      assert.ok(!/Fynd record|checked by Fynd|reviewed/.test(await page.textContent('#ffi-found')));
      /* the same next step as a paste: a garment first (the tick is asked as well) */
      assert.strictEqual(await page.isVisible('#ffi-next'), true);
      progress('reference garment setup: start');
      await garment(page);
      progress('reference garment setup: done');
      /* the garment card is drawn at once, but #ffi-next goes on fynd:reference-change, which
         find-fit-reference.js dispatches a task later: wait for it to go (failing at the context's
         8s default if it never does), never asserting on a live handle — a failing assert on one
         inspects Playwright's whole object graph and took the CI runner's memory (runs #256, #257) */
      const early = (await page.$('#ffi-next')) !== null;
      progress(`#ffi-next still present right after garment setup: ${early}`);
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
