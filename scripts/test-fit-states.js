#!/usr/bin/env node
/* =========================================================
   Fynd — Find Fit's comparison states, drawn by the real renderer

     node scripts/test-fit-states.js

   Loads assets/size-chart.js and assets/fit-compare.js into a page with
   nothing else on it, and hands FitCompare.show() — in Find Fit's
   verdict layout — charts built by the server's own code
   (api/_sizing/chart.js fromRecord, fromPage, fromOfficial) and answers
   from the real size engine (api/_sizing/engine.js compare()):

     unsupported      no checked garment measurements for the item
     body-only        only the body each size is cut for
     methods          measurements that can't be matched to the
                      reference, or whose method isn't stated
     closest-mismatch the closest size, missing every tolerance: never
                      called a recommendation
     recommended      an "ok" answer, as before

   and then answers that don't hold together, which must draw no size
   and no figure. Every check is on what the shopper sees and can do:
   the heading, the explanation, which actions are offered, the
   differences and their units, and that nothing from a previous answer
   is left behind.

   Test data: UNIQLO's live records (pending review; marked checked in
   memory where a test needs a checked one) and the ILLUSTRATIVE Everlane
   fixture (scripts/fixtures/cross-brand.js: stand-in numbers, never
   Everlane's). Nothing here touches production records.
   ========================================================= */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const REPO = path.join(__dirname, '..');
const CHROME = process.env.CHROME_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

let chromium;
try {
  chromium = require(process.env.PLAYWRIGHT_PATH || '/opt/node22/lib/node_modules/playwright').chromium;
} catch (err) {
  console.log('Playwright is not available here — skipping Find Fit state tests.');
  process.exit(0);
}

const Schema = require('../assets/fit-profile-schema.js');
const sizing = require('../api/_sizing/records');
const engine = require('../api/_sizing/engine');
const decision = require('../api/_sizing/decision');
const chartOf = require('../api/_sizing/chart');
const official = require('../api/_sizing/official-charts');
const { asChecked, approvedCopy, UQ_PAIR } = require('./fixtures/as-checked');
const X = require('./fixtures/cross-brand');

const IF_STATED = { chestWidth: 'garment-circumference', bodyLength: 'center-back-to-hem', shoulderWidth: 'seam-to-seam', sleeveLength: 'shoulder-seam-to-cuff' };
const clone = (v) => JSON.parse(JSON.stringify(v));

/* ---------- the charts and answers, from the server's own code ---------- */

const reference = (kind, anchor) => {
  const p = Schema.empty();
  p.garments[kind] = Object.assign(Schema.emptyGarment(kind), { favorite: 'perfect', line: 'men', anchor });
  return p;
};
const uniqloRef = (size) => reference('sweatshirts', { brand: 'UNIQLO', size, product: { name: null, url: 'https://www.uniqlo.com/us/en/products/E475377-000/00' } });
const everlane = (sizes, methods) => X.asCheckedCopy(X.everlaneRecord(X.everlanePublished(Object.assign({}, X.EVERLANE_PUBLISHED, { sizes })), methods));
const base = X.EVERLANE_PUBLISHED.sizes;

const C = {};
/* each answer's decision, as the server sends it beside the comparison
   (api/size-recommendation.js: decision.decide, via "compare", the same
   profile, record and unit) — the only authority for a size */
const D = new Map();
const both = (profile, record, opts) => {
  const c = clone(engine.compare(profile, record, opts));
  D.set(c, clone(decision.decide(profile, record, Object.assign({ via: 'compare' }, opts || {}))));
  return c;
};
/* UNIQLO doesn't say how its sleeves are attached: the approved copies state set-in as TEST FIXTURE data */
asChecked(UQ_PAIR, () => X.withFixtureBrand(() => {
  const hoodie = sizing.byId(X.UQ_HOODIE);
  C.checkedChart = clone(chartOf.fromRecord(hoodie));
  /* UNIQLO S beside UNIQLO's hoodie: every difference a real zero */
  C.ok = both(uniqloRef('S'), hoodie);
  C.okCm = both(uniqloRef('S'), hoodie, { unit: 'cm' });
  C.closest = both(uniqloRef('M'), everlane(base, IF_STATED));
  C.closestCm = both(uniqloRef('M'), everlane(base, IF_STATED), { unit: 'cm' });
  /* M's length 1¼ in longer than the reference: past its 1 in tolerance (a trade-off), inside the
     engine's 1½ in "slightly long" band — a recommendation with a trade-off. (Everlane's published
     M, 3 in longer, is beyond that band: "too long", which the decision refuses.) */
  C.tradeoff = both(uniqloRef('M'), everlane(Object.assign({}, base, { S: Object.assign({}, base.S, { chest_circumference: '43' }), M: Object.assign({}, base.M, { body_length: '28' }) }), IF_STATED));
  C.methods = both(uniqloRef('M'), everlane(base));
  const bodyOnly = clone(hoodie);
  delete bodyOnly.charts.garment;
  /* changed after its approval, so approved again as changed (in memory only) */
  C.bodyAnswer = both(uniqloRef('M'), approvedCopy(bodyOnly));
  C.noReference = both(Schema.empty(), hoodie);
}), { construction: 'set-in' });
/* W2: a chart whose top-ranked size (L) is 4 cm long in the body — past the 1½ in band — and whose
   second (M) is inside every band: the answer as the route builds it (decision.decideWithDetail, the
   comparison it rests on held to it — api/size-recommendation.js comparedAnswer) */
{
  /* a chart read from a page is a catalogue candidate: it never takes the shopper's answer for how its sleeves are attached,
     so both garments measure the sleeve from the centre back and the shoulders across their broadest part (the bands are
     per dimension, whatever the method) — nothing depends on construction */
  const FORM = { chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', shoulderWidth: 'broadest-part-of-shoulders', sleeveLength: 'center-back-to-cuff' };
  const rows = { S: [53, 45, 64, 59], M: [55.5, 47.5, 66, 60.5], L: [58, 50, 68, 62], XL: [60.5, 52.5, 70, 63.5] };
  const chart = engine.candidateRecord({ type: 'hoodies', brand: 'Illustrative Outfitters', name: 'Illustrative Heavyweight Hoodie', unit: 'cm', methods: Object.assign({ registry: 1 }, FORM),
    sizes: Object.entries(rows).map(([size, [chestWidth, shoulderWidth, bodyLength, sleeveLength]]) => ({ size, measurements: { chestWidth, shoulderWidth, bodyLength, sleeveLength } })) });
  const mine = Schema.empty();
  mine.garments.hoodies = Object.assign(Schema.emptyGarment('hoodies'), { favorite: 'perfect', anchor: { brand: null, size: null, measurements: { unit: 'cm', chestWidth: 57, bodyLength: 64, shoulderWidth: 49.5, sleeveLength: 62.5 }, methods: Object.assign({ registry: 1 }, FORM) } });
  const { decision: d, detail } = decision.decideWithDetail(mine, chart, { via: 'compare' });
  C.picked = clone(decision.heldComparison(detail.compare, d));
  D.set(C.picked, clone(d));
}
/* production state: UNIQLO pending review */
C.unverifiedChart = clone(chartOf.fromRecord(sizing.byId(X.UQ_HOODIE)));
C.unverifiedAnswer = both(uniqloRef('M'), sizing.byId(X.UQ_HOODIE));
C.noRecord = both(uniqloRef('M'), null);
/* a page's own table that doesn't say what it measures */
C.notStatedChart = clone(chartOf.fromPage('<html><head><title>Tee</title></head><body><h1>Tee</h1><table><tr><th>Size</th><th>Chest</th><th>Length</th></tr><tr><td>S</td><td>20</td><td>27</td></tr><tr><td>M</td><td>21</td><td>28</td></tr></table></body></html>', { url: 'https://shop.example.test/p/tee', market: 'US' }));
/* UNIQLO's general body chart, as the fallback for a page that couldn't be read */
const general = official.CHARTS[0];
C.bodyChart = clone(chartOf.fromOfficial({ chart: general, product: general.products[0] }, { url: general.products[0].url }, { status: 'unavailable', reason: 'timeout' }));

/* the shapes these tests rest on, so a change to the engine's answers fails here first */
assert.deepStrictEqual([C.ok.status, C.ok.recommended, C.ok.tradeoffs.length], ['ok', 'S', 0]);
assert.deepStrictEqual([C.closest.status, C.closest.withheld, C.closest.closest], ['partial', 'outside-tolerance', 'S']);
assert.deepStrictEqual([C.tradeoff.status, C.tradeoff.recommended, C.tradeoff.tradeoffs.map((t) => t.dim)], ['ok', 'M', ['bodyLength']]);
assert.deepStrictEqual([C.methods.status, C.methods.missing[0].code], ['insufficient', 'nothing-comparable']);
assert.deepStrictEqual([D.get(C.picked).outcome, D.get(C.picked).size, C.picked.recommended, C.picked.closest, C.picked.sizes.find((s) => s.size === 'L').rank], ['OK', 'M', 'M', 'L', 1]);
assert.deepStrictEqual([C.bodyAnswer.status, C.bodyAnswer.missing[0].code], ['insufficient', 'body-chart-only']);
assert.deepStrictEqual([C.noReference.missing[0].code, C.unverifiedAnswer.missing[0].code, C.noRecord.missing[0].code], ['no-reference', 'unverified-data', 'no-record']);
assert.deepStrictEqual([C.checkedChart.comparable, C.unverifiedChart.comparable, C.unverifiedChart.verification], [true, false, 'unverified']);
assert.deepStrictEqual([C.notStatedChart.comparable, C.notStatedChart.charts.map((c) => c.measures)], [false, ['not-stated']]);
assert.deepStrictEqual([C.bodyChart.comparable, C.bodyChart.charts.map((c) => c.measures)], [false, ['body']]);

/* ---------- a page with only the renderer on it ---------- */

const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/assets/styles.css"></head><body>
<main class="ff"><section class="container"><div class="fit-result-card"><div class="fit-compare ff-verdict" id="fit-compare" aria-live="polite" hidden></div>
<details class="ff-chart" id="fit-chart-details"><summary>Size chart and source</summary><p>chart</p></details></div>
<button class="fit-brand-choice" type="button">UNIQLO</button></section></main>
<script>
  /* the shopper's session, as Account gives it — answers set by each test */
  window.__answer = null;
  window.__browsed = 0;
  document.addEventListener('DOMContentLoaded', () => document.querySelector('.fit-brand-choice').addEventListener('click', () => { window.__browsed += 1; }));
  window.Account = { state: () => ({ signedIn: window.__signedIn !== false }), load: async () => {}, sizing: {
    compare: async () => window.__answer,
    compareWith: async (productId, reference) => { window.__sent = { productId, reference }; return window.__answer; }
  } };
</script>
<script src="/assets/size-chart.js"></script>
<script src="/assets/fit-compare.js"></script>
</body></html>`;

const TYPES = { '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/harness.html') { res.setHeader('Content-Type', 'text/html'); return res.end(HARNESS); }
  const f = path.join(REPO, url.pathname);
  if (!f.startsWith(path.join(REPO, 'assets')) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', TYPES[path.extname(f)] || 'application/octet-stream');
  return res.end(fs.readFileSync(f));
});

let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL  ${name}\n        ${err && err.message ? err.message.split('\n').slice(0, 14).join('\n        ') : err}`); }
}

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  } catch (err) {
    console.log('Chromium could not launch here — skipping Find Fit state tests.');
    server.close();
    process.exit(0);
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(8000);
  await context.route((u) => !String(u).startsWith(origin), (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${origin}/harness.html`);

  /* draw one answer, as Find Fit does: the chart, then the engine's
     comparison as the server would send it ({ ok, data: { comparison } }) */
  const show = (chart, got, opts) => page.evaluate(async ({ chart, got, signedIn }) => {
    window.__answer = got;
    window.__signedIn = signedIn;
    await window.FitCompare.show(chart, document.getElementById('fit-compare'), null, { verdict: true });
  }, { chart, got: got === undefined ? null : got, signedIn: !(opts && opts.signedOut) });
  /* the comparison and its decision, as the server sends them; a test that
     changes a comparison says which decision goes with it */
  const scaleOf = (c, size) => {
    const row = c.sizes.find((x) => x.size === size);
    return c.dimensionsCompared.filter((d) => row.dimensions[d] && row.dimensions[d].compared).map((d) => {
      const x = row.dimensions[d];
      const nothing = c.unit === 'cm' ? Math.abs(x.difference) < 0.05 : Math.round(Math.abs(x.difference) * 4) === 0;
      return [d, nothing ? 'same' : x.difference > 0 ? 'more' : 'less', String(x.withinTolerance === true)];
    });
  };
  const answer = (comparison, given) => ({ ok: true, status: 200, data: { comparison, decision: given !== undefined ? given : D.get(comparison) } });
  /* what the shopper sees: heading, text, actions, and the state named */
  const seen = () => page.evaluate(() => {
    const box = document.getElementById('fit-compare');
    return {
      verdict: box.dataset.verdict || null,
      hidden: box.hidden,
      heading: box.querySelector('.fit-compare-title') ? box.querySelector('.fit-compare-title').textContent : null,
      text: box.textContent,
      links: [...box.querySelectorAll('a')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') })),
      buttons: box.querySelectorAll('button').length,
      recommended: box.querySelectorAll('.fit-compare-recommended').length,
      closest: box.querySelector('.fit-compare-closest') ? box.querySelector('.fit-compare-closest').textContent : null,
      tradeoffs: [...box.querySelectorAll('.fit-compare-tradeoffs li')].map((li) => ({ dim: li.dataset.dim, difference: Number(li.dataset.difference), text: li.textContent })),
      notCompared: [...box.querySelectorAll('.fit-compare-not-compared li')].map((li) => ({ dim: li.dataset.dim, text: li.textContent })),
      differences: [...box.querySelectorAll('.fit-compare-differences tbody tr')].map((tr) => ({ dim: tr.dataset.dim, value: Number(tr.children[1].dataset.difference), shown: tr.children[1].textContent })),
      scale: [...box.querySelectorAll('.ff-scale-row')].map((l) => [l.dataset.dim, l.dataset.direction, l.dataset.similar]),
      skipped: [...box.querySelectorAll('.ff-scale-skip')].map((l) => [l.dataset.dim, l.dataset.status, l.textContent]),
      drawing: [...box.querySelectorAll('.ff-garment-line')].map((l) => [l.dataset.dim, l.getAttribute('data-status')]),
      caption: (box.querySelector('.ff-garment-caption') || {}).textContent || null,
      sources: box.querySelector('.ff-sources') ? box.querySelector('.ff-sources').textContent : null,
      elements: box.querySelectorAll('*').length
    };
  });
  /* never a size called recommended, and no figure */
  const noSize = (s) => {
    assert.strictEqual(s.recommended, 0, 'no recommended size');
    assert.ok(!/Recommended size/i.test(s.text), s.text);
    assert.strictEqual(s.differences.length, 0, 'no differences');
    assert.strictEqual(s.scale.length, 0, 'no fit scale');
  };

  console.log('\nnothing to compare: the four reasons, each with only its own action');

  await test('unsupported — a Fynd record not yet checked: says so, what would change it, and offers no fit-profile action (the profile can\'t change it)', async () => {
    await show(C.unverifiedChart);
    const s = await seen();
    assert.strictEqual(s.verdict, 'unsupported');
    assert.strictEqual(s.heading, 'Fynd can’t compare this item yet');
    assert.match(s.text, /haven’t been checked against the brand yet/);
    assert.match(s.text, /What would change that: a person checking this chart/);
    assert.deepStrictEqual([s.links, s.buttons], [[], 0], 'no action offered');
    noSize(s);
  });

  await test('unsupported — the engine refuses an unchecked product, or has no record: the same state, its own reason, no action', async () => {
    for (const c of [C.unverifiedAnswer, C.noRecord]) {
      await show(C.checkedChart, answer(c));
      const s = await seen();
      assert.strictEqual(s.verdict, 'unsupported', c.missing[0].code);
      assert.strictEqual(s.heading, 'Fynd can’t compare this item yet');
      assert.ok(s.text.includes(c.missing[0].message), 'the engine\'s own reason');
      assert.deepStrictEqual(s.links, []);
      noSize(s);
    }
  });

  await test('body-only — a general body chart (fallback) and a record with no garment chart: the body, not the garment, said in so many words; view the chart, or try another product', async () => {
    const BODY = ['This chart measures the body, not the finished garment.', 'Fynd cannot directly compare these measurements with your reference garment. No size recommendation is available from this chart alone.'];
    for (const [chart, got] of [[C.bodyChart, undefined], [C.checkedChart, answer(C.bodyAnswer)]]) {
      await show(chart, got);
      const s = await seen();
      assert.deepStrictEqual([s.verdict, s.heading], ['body-only', BODY[0]]);
      assert.ok(s.text.includes(BODY[1]), s.text);
      assert.strictEqual(s.text.split(BODY[0]).length - 1, 1, 'said once, not twice');
      assert.ok(!/verified|checked against/i.test(s.text.replace(BODY.join(''), '')), 'no claim that anything was checked');
      assert.deepStrictEqual(await page.$$eval('#fit-compare button', (bs) => bs.map((b) => b.textContent)), ['View the chart', 'Try a product with garment measurements']);
      noSize(s);
      /* the actions do what they say */
      await page.evaluate(() => { document.getElementById('fit-chart-details').open = false; });
      await page.click('#fit-compare .fit-compare-view-chart');
      assert.strictEqual(await page.$eval('#fit-chart-details', (d) => d.open), true);
      const before = await page.evaluate(() => window.__browsed);
      await page.click('#fit-compare .fit-compare-browse');
      assert.strictEqual(await page.evaluate(() => window.__browsed), before + 1, 'the brand browser opened');
    }
  });

  await test('too few measured the same way: no size, no difference, each measurement\'s reason — and the profile offered only when the reference is what\'s missing', async () => {
    const few = clone(C.methods);
    few.missing = [{ code: 'too-few-dimensions', message: 'Only chest and shoulders are measured the same way on your reference and this product. Fynd compares sizes only on at least three of chest, length, shoulders and sleeves, the chest among them, so it sets none side by side here.' }];
    few.dimensionsShared = ['chestWidth', 'shoulderWidth'];
    few.notCompared = [{ dim: 'bodyLength', code: 'method-mismatch', why: 'measured differently — UNIQLO\'s from the centre back, yours from the top of the shoulder' }, { dim: 'sleeveLength', code: 'target-missing', why: 'UNIQLO doesn\'t publish it' }];
    few.next = [];
    await show(C.checkedChart, answer(few, D.get(C.methods)));
    let s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['too-few', 'Too few measurements in common to compare']);
    assert.deepStrictEqual(s.notCompared.map((x) => x.dim), ['bodyLength', 'sleeveLength']);
    assert.deepStrictEqual(s.links, [], 'nothing the shopper\'s profile could change');
    noSize(s);
    few.next = ['Add the measurements your reference is missing, laid flat, as Fynd shows.'];
    await show(C.checkedChart, answer(few, D.get(C.methods)));
    s = await seen();
    assert.deepStrictEqual(s.links.map((l) => l.href), ['fit-profile.html?from=find-fit']);
  });

  await test('methods — a page table that doesn\'t say what it measures: unknown method, said; no action', async () => {
    await show(C.notStatedChart);
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['methods', 'These measurements can’t be matched to your reference']);
    assert.match(s.text, /doesn’t say whether these measure the body or the garment, or how each was taken/);
    assert.deepStrictEqual(s.links, []);
    noSize(s);
  });

  await test('methods — the engine finds nothing measured the same way: each measurement and why, and the one action that can help (the reference\'s measurements)', async () => {
    await show(C.checkedChart, answer(C.methods));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['methods', 'These measurements can’t be matched to your reference']);
    assert.deepStrictEqual(s.notCompared.map((x) => x.dim), ['chestWidth', 'bodyLength', 'sleeveLength', 'shoulderWidth']);
    assert.ok(s.notCompared.every((x) => /Everlane doesn't say how its/.test(x.text)), JSON.stringify(s.notCompared));
    assert.deepStrictEqual(s.links, [{ text: 'Check your reference’s measurements', href: 'fit-profile.html?from=find-fit' }]);
    noSize(s);
  });

  await test('no reference saved: the engine\'s reason and the one action that fixes it', async () => {
    await show(C.checkedChart, answer(C.noReference));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['needs-reference', 'Add a garment that fits to compare']);
    assert.match(s.text, /Save a hoodie that fits you well/);
    assert.deepStrictEqual(s.links, [{ text: 'Describe a garment that fits', href: '#ff-step-reference' }], 'on Find Fit, the form beside the item');
    noSize(s);
  });

  console.log('\na closest size, and a recommendation');

  await test('closest-mismatch — the closest size is named, never recommended; why, each miss with its tolerance, and the signed differences in inches', async () => {
    await show(C.checkedChart, answer(C.closest));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['closest-mismatch', 'No size matches your reference']);
    assert.strictEqual(s.recommended, 0);
    assert.ok(!/Recommended size/i.test(s.text));
    assert.match(s.closest, /^Closest size:\s*S\s*— not a recommendation$/);
    assert.deepStrictEqual(s.tradeoffs.map((t) => [t.dim, t.difference]), C.closest.tradeoffs.map((t) => [t.dim, t.difference]), 'the engine\'s own misses');
    s.tradeoffs.forEach((t) => assert.match(t.text, /— Fynd treats up to [\d¼½¾]+ in as similar$/));
    const row = C.closest.sizes.find((x) => x.size === 'S');
    assert.deepStrictEqual(s.differences.map((d) => [d.dim, d.value]), C.closest.dimensionsCompared.map((d) => [d, row.dimensions[d].difference]));
    assert.deepStrictEqual(s.differences.map((d) => d.shown), ['−2.5 in', '+1.8 in', '−1.0 in']);
    assert.deepStrictEqual(s.links.map((l) => l.href), ['compare.html'], 'only the way to see every size');
  });

  await test('closest-mismatch in centimetres: differences and tolerances in cm, the engine\'s own conversions', async () => {
    await show(C.checkedChart, answer(C.closestCm));
    const s = await seen();
    assert.strictEqual(s.verdict, 'closest-mismatch');
    assert.ok(s.tradeoffs.every((t) => / cm as similar$/.test(t.text) && / cm (narrower|longer|wider|shorter) /.test(t.text)), JSON.stringify(s.tradeoffs));
    assert.deepStrictEqual(s.differences.map((d) => d.value), C.closestCm.tradeoffs.map((t) => t.difference));
    assert.ok(s.differences.every((d) => / cm$/.test(d.shown)));
  });

  await test('recommended, with a trade-off: the size, the length it misses named — and the scale agreeing', async () => {
    await show(C.checkedChart, answer(C.tradeoff));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading, s.recommended], ['recommended', 'Compared with your reference', 1]);
    /* approved records on both sides: named a verified match */
    assert.match(s.text, /Verified Fit Match\s*Verified Recommended Size:\s*M/);
    assert.deepStrictEqual(s.tradeoffs.map((t) => t.dim), ['bodyLength']);
    /* each row is the engine's own figure as data: its direction is the sign
       of the difference (in the unit shown), "similar" its tolerance flag */
    assert.deepStrictEqual(s.scale, scaleOf(C.tradeoff, 'M'));
    assert.deepStrictEqual(s.scale.map(([d]) => d), ['chestWidth', 'bodyLength', 'shoulderWidth']);
    assert.ok(s.scale.find(([d]) => d === 'bodyLength')[2] === 'false', 'the length it misses is not called similar');
  });

  await test('W2: the top-ranked size outside a band, the next inside every one — Find Fit recommends the next, says why the first was passed over, and draws the recommended size\'s own figures', async () => {
    await show(C.checkedChart, answer(C.picked));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading, s.recommended, s.closest], ['recommended', 'Compared with your reference', 1, null]);
    assert.match(s.text, /Recommended size:\s*M/);
    assert.ok(!/Recommended size:\s*L/i.test(s.text), 'never the passed-over size');
    /* why, in the shopper's words: M meets the criteria; L ranks closer but is outside them */
    assert.ok(s.text.includes('M is the closest size to your reference across chest, length, shoulders and sleeves that meets Fynd’s comparison criteria. L ranks closer overall, but differs from your reference by more than Fynd’s comparison accepts on at least one measurement.'), s.text);
    /* M's own trade-offs and figures, never L's */
    assert.match(s.text, /Where size M still differs/);
    assert.deepStrictEqual(s.tradeoffs.map((t) => t.dim), C.picked.tradeoffs.map((t) => t.dim));
    assert.ok(C.picked.tradeoffs.every((t) => t.size === 'M'));
    assert.deepStrictEqual(s.scale, scaleOf(C.picked, 'M'));
  });

  /* the default view (the size, one sentence, the provenance label) and the breakdown folded under "How Fynd calculated this" */
  const surface = () => page.evaluate(() => {
    const box = document.getElementById('fit-compare');
    const q = (sel) => box.querySelector(sel);
    return {
      explain: q('.ff-explain') ? q('.ff-explain').textContent : null,
      diffs: [...box.querySelectorAll('.ff-diffs li')].map((li) => [li.dataset.dim, li.querySelector('.ff-diffs-name').textContent, li.querySelector('.ff-diffs-value').textContent]),
      basis: q('.ff-basis') ? [q('.ff-basis').dataset.basis, q('.ff-basis').textContent] : null,
      summary: q('.ff-how > summary') ? q('.ff-how > summary').textContent : null,
      open: q('.ff-how') ? q('.ff-how').open : null,
      inHow: q('.ff-breakdown') ? Boolean(q('.ff-breakdown').closest('.ff-how')) : null,
      breakdown: [...box.querySelectorAll('.ff-breakdown tbody tr')].map((tr) => [tr.dataset.dim, ...[...tr.children].slice(1).map((c) => c.textContent), Number(tr.children[3].dataset.difference)]),
      count: q('.ff-breakdown-count') ? q('.ff-breakdown-count').textContent : null,
      visible: [...box.children].filter((n) => n.checkVisibility()).map((n) => n.className.split(' ')[0] || n.tagName.toLowerCase())
    };
  });
  const showAnswer = (got, basis) => page.evaluate(({ got, basis }) => window.FitCompare.showAnswer(got, document.getElementById('fit-compare'), { basis }), { got, basis });
  const sign = (v, unit) => { const t = Math.round(v * 10) / 10; return t === 0 ? `0.0 ${unit}` : `${t > 0 ? '+' : '\u2212'}${Math.abs(t).toFixed(1)} ${unit}`; };

  await test('a reviewed record\'s recommendation: the size, one sentence from the engine\'s chest difference, "Fynd-reviewed" only because the server says verified — the breakdown collapsed, only the compared dimensions', async () => {
    await show(C.checkedChart, answer(C.tradeoff));
    const f = await surface();
    assert.strictEqual(C.tradeoff.dataStatus, 'verified');
    /* both sides approved records — the exact product owned, and the item: "Based on verified garment measurements" */
    assert.strictEqual(C.tradeoff.reference.source, 'product');
    assert.deepStrictEqual(f.basis, ['verified-garments', 'Based on verified garment measurements']);
    /* a garment the shopper measured at home, beside the same verified item: never called verified */
    const homeMeasured = Object.assign(clone(C.tradeoff), { reference: Object.assign(clone(C.tradeoff.reference), { source: 'measured' }) });
    await showAnswer(answer(homeMeasured, D.get(C.tradeoff)), null);
    assert.deepStrictEqual((await surface()).basis, ['reviewed-record', 'Fynd-reviewed garment measurements']);
    assert.ok(!/Verified Fit Match|Verified Recommended Size/.test(await page.textContent('#fit-compare')));
    assert.match(await page.textContent('#fit-compare .fit-compare-recommended'), /^Recommended size: M$/);
    await show(C.checkedChart, answer(C.tradeoff));
    const row = C.tradeoff.sizes.find((x) => x.size === 'M');
    const chestName = row.dimensions.chestWidth.measurement && row.dimensions.chestWidth.measurement.method === 'garment-circumference' ? 'Chest circumference' : 'Chest width';
    const est = row.dimensions.chestWidth.estimated ? ' (estimated)' : '';
    assert.strictEqual(C.tradeoff.reference.source, 'product');
    /* one short sentence naming the garment it was set beside; the signed differences in view under it, the engine's own */
    assert.strictEqual(f.explain, `Closest to your UNIQLO ${C.tradeoff.reference.product.name}.`);
    const NAMES = { chestWidth: 'Chest', bodyLength: 'Length', shoulderWidth: 'Shoulders', sleeveLength: 'Sleeves' };
    const shown = Object.keys(NAMES).filter((d) => row.dimensions[d] && row.dimensions[d].compared && typeof row.dimensions[d].difference === 'number' && C.tradeoff.dimensionsCompared.includes(d));
    assert.deepStrictEqual(f.diffs, shown.map((d) => [d, NAMES[d], `${sign(row.dimensions[d].difference, 'in')}${row.dimensions[d].estimated ? ' (estimated)' : ''}`]));
    assert.ok(chestName && est === (row.dimensions.chestWidth.estimated ? ' (estimated)' : ''));
    assert.deepStrictEqual([f.summary, f.open, f.inHow], ['How Fynd calculated this', false, true]);
    /* the default view: heading, size, sentence, label, why it isn't perfect folded — then the disclosure and every size */
    assert.deepStrictEqual(f.visible, ['fit-compare-title', 'ff-verified-tag', 'fit-compare-recommended', 'ff-explain', 'ff-diffs', 'ff-basis', 'ff-how', 'p']);
    /* only what the engine compared for M; sleeves (not compared) never appear, as zero or otherwise */
    const compared = C.tradeoff.dimensionsCompared.filter((d) => row.dimensions[d] && row.dimensions[d].compared);
    assert.deepStrictEqual(f.breakdown.map((r) => r[0]), compared);
    assert.ok(!f.breakdown.some((r) => r[0] === 'sleeveLength'));
    f.breakdown.forEach(([d, , , shown, raw]) => { assert.strictEqual(raw, row.dimensions[d].difference); assert.strictEqual(shown, `${sign(row.dimensions[d].difference, 'in')}${row.dimensions[d].estimated ? ' (estimated)' : ''}`); });
    const nEst = compared.filter((d) => row.dimensions[d].estimated).length;
    assert.strictEqual(f.count, `${compared.length} measurements compared, in inches: ${nEst ? `${nEst} estimated by the engine from a different measuring method, the rest measured the same way on both garments` : 'each measured the same way on both garments'}.`);
    assert.ok(!/ease|Regular fit|Relaxed fit|Slim fit/i.test(await page.textContent('#fit-compare')), 'no fit description or ease invented');
  });

  await test('an estimated chest is said to be estimated, in the sentence and the count; a reference without a product is named by its brand and size', async () => {
    const est = clone(C.picked);
    const size = D.get(C.picked).size;
    const row = est.sizes.find((x) => x.size === size);
    row.dimensions.chestWidth.estimated = 'a circumference halved';
    est.reference = { source: 'measured', brand: 'Acme', size: 'M', measurements: {} };
    await showAnswer(answer(est, D.get(C.picked)), null);
    const f = await surface();
    assert.strictEqual(f.explain, 'Closest to your Acme M.');
    assert.match(f.diffs.find((x) => x[0] === 'chestWidth')[2], /^([+\u2212]\d+\.\d cm|0\.0 cm) \(estimated\)$/);
    assert.match(f.count, /: 1 estimated by the engine from a different measuring method, the rest measured the same way on both garments\.$/);
    assert.ok(f.breakdown.find((r) => r[0] === 'chestWidth')[3].endsWith('(estimated)'));
  });

  await test('provenance is the server\'s, never upgraded: a pasted chart is "your pasted chart" only when the engine holds its numbers as the shopper\'s own', async () => {
    const picked = clone(C.picked);
    assert.deepStrictEqual([picked.dataStatus, picked.enteredFrom], ['shopper-entered', 'shopper']);
    await showAnswer(answer(picked, D.get(C.picked)), 'paste');
    let f = await surface();
    assert.deepStrictEqual(f.basis, ['shopper-paste', 'Based on your pasted chart — shopper-provided chart, not independently verified']);
    assert.ok(!/Fynd-reviewed|checked against the brand/.test(await page.textContent('#fit-compare')));
    assert.strictEqual(f.open, false);
    await showAnswer(answer(picked, D.get(C.picked)), null);
    assert.deepStrictEqual((await surface()).basis, ['shopper-entered', 'Based on measurements you entered — not independently verified']);
    /* "paste" from the page never relabels numbers the engine has from a page, a Fynd copy, or an unchecked record */
    const page2 = Object.assign(clone(C.picked), { enteredFrom: 'page' });
    await showAnswer(answer(page2, D.get(C.picked)), 'paste');
    assert.strictEqual((await surface()).basis[0], 'page-confirmed');
    const fynd = Object.assign(clone(C.picked), { enteredFrom: 'fynd-record' });
    await showAnswer(answer(fynd, D.get(C.picked)), 'paste');
    assert.strictEqual((await surface()).basis[0], 'unverified');
    const unchecked = Object.assign(clone(C.picked), { dataStatus: 'unverified', enteredFrom: null });
    await showAnswer(answer(unchecked, D.get(C.picked)), 'paste');
    f = await surface();
    assert.deepStrictEqual(f.basis, ['unverified', 'Not verified by Fynd']);
    /* a "paste" basis never makes a verified label, and "verified" is never claimed without the server's word */
    const claimed = Object.assign(clone(C.picked), { dataStatus: 'shopper-entered', enteredFrom: 'shopper' });
    await showAnswer(answer(claimed, D.get(C.picked)), 'reviewed-record');
    assert.strictEqual((await surface()).basis[0], 'shopper-entered');
  });

  await test('no size, no sentence: a closest size and an answer without enough evidence say no "Closest to", and nothing calculated for a size it didn\'t give', async () => {
    await show(C.checkedChart, answer(C.closest));
    let f = await surface();
    assert.strictEqual(f.explain, null, 'a closest size is never explained as a match');
    assert.strictEqual(C.closest.reference.source, 'product');
    assert.deepStrictEqual(f.basis, ['verified-garments', 'Based on verified garment measurements']);
    /* why it isn't recommended, and what it misses, stay in view */
    assert.ok(f.visible.includes('fit-compare-closest') && f.visible.includes('fit-compare-tradeoffs'), JSON.stringify(f.visible));
    assert.ok(!/Recommended size/i.test(await page.textContent('#fit-compare')));
    await show(C.checkedChart, answer(C.methods));
    f = await surface();
    assert.deepStrictEqual([f.explain, f.basis, f.breakdown], [null, null, []]);
  });

  await test('an "ok" answer with every difference a real zero: "0.0 in", "the same", all similar — and the sources as the record says', async () => {
    await show(C.checkedChart, answer(C.ok));
    let s = await seen();
    assert.deepStrictEqual([s.verdict, s.recommended, s.tradeoffs.length, s.closest], ['recommended', 1, 0, null]);
    assert.deepStrictEqual(s.differences.map((d) => [d.value, d.shown]), [[0, '0.0 in'], [0, '0.0 in'], [0, '0.0 in'], [0, '0.0 in']]);
    assert.ok(s.scale.length === 4 && s.scale.every(([, dir, similar]) => dir === 'same' && similar === 'true'), JSON.stringify(s.scale));
    assert.match(s.text, /chest width the same as your reference/);
    /* the record's own origin: UNIQLO's published table, checked (in memory, for this test) */
    assert.strictEqual(s.sources, 'Sources: UNIQLO’s published finished-garment measurements for this item, checked against the brand’s page; your reference’s published measurements (UNIQLO).');
    await show(C.checkedChart, answer(C.okCm));
    s = await seen();
    assert.deepStrictEqual(s.differences.map((d) => d.shown), ['0.0 cm', '0.0 cm', '0.0 cm', '0.0 cm']);
  });

  await test('the sources follow each measurement\'s recorded origin: measured from the garment is said only where the record says so, and nothing claims a check that didn\'t happen', async () => {
    const hand = clone(C.ok);
    hand.sizes.forEach((r) => Object.values(r.dimensions).forEach((x) => { if (x.measurement) x.measurement.source.origin = 'physical-measurement'; }));
    await show(C.checkedChart, answer(hand, D.get(C.ok)));
    let s = await seen();
    assert.match(s.sources, /^Sources: UNIQLO’s finished-garment measurements taken from the garment itself for this item, checked against its sources;/);
    const unchecked = Object.assign(clone(C.ok), { dataStatus: 'unverified' });
    await show(C.checkedChart, answer(unchecked, D.get(C.ok)));
    s = await seen();
    assert.match(s.sources, /, not yet checked;/);
    assert.ok(!/checked against the brand/.test(s.sources));
  });

  console.log('\nthe decision decides what is shown');

  await test('the server\'s decision is the only authority: a comparison saying "ok, S" with a NO_MATCH decision shows S as closest, never recommended', async () => {
    const noMatch = Object.assign(clone(D.get(C.ok)), { outcome: 'NO_MATCH', size: null, alternative: null, confidence: null, closest: 'S',
      reasons: [{ code: 'chest-outside-acceptable-range', size: 'S', differenceAroundIn: 7.9, acceptableWithinIn: 3 }],
      messages: ['Even the closest size, size S, would be much roomier through the chest than the garment you compared it with, so Fynd isn’t suggesting a size for this product.'] });
    assert.deepStrictEqual([C.ok.status, C.ok.recommended], ['ok', 'S'], 'the engine alone would have said S');
    await show(C.checkedChart, answer(C.ok, noMatch));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading, s.recommended, s.closest], ['closest-mismatch', 'No size matches your reference', 0, 'Closest size: S — not a recommendation']);
    assert.ok(!/Recommended size/i.test(s.text), s.text);
    assert.match(s.text, /would be much roomier through the chest than the garment you compared it with/);
  });

  await test('an INSUFFICIENT_DATA decision beside an "ok" comparison draws no size at all, in the decision\'s words', async () => {
    const insufficient = Object.assign(clone(D.get(C.ok)), { outcome: 'INSUFFICIENT_DATA', size: null, alternative: null, confidence: null, closest: null,
      reasons: [{ code: 'conflicting-references' }], messages: ['Your chest measurement and the sizes you said fit you point to different sizes. Check them on your fit profile, and Fynd can suggest a size once they agree.'] });
    await show(C.checkedChart, answer(C.ok, insufficient));
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.recommended, s.closest], ['no-recommendation', 0, null]);
    assert.match(s.text, /point to different sizes/);
    noSize(s);
  });

  await test('the size shown is the decision\'s, even where the engine\'s comparison named another', async () => {
    const otherSize = Object.assign(clone(D.get(C.ok)), { size: 'M' });
    assert.ok(C.ok.sizes.some((x) => x.size === 'M'));
    await show(C.checkedChart, answer(C.ok, otherSize));
    const s = await seen();
    assert.strictEqual(s.verdict, 'recommended');
    assert.match(s.text, /Verified Recommended Size:\s*M/);
  });

  await test('NO_MATCH or INSUFFICIENT_DATA with no words of its own, beside an "ok, S" comparison: nothing from the engine names a size — not its summary, its alternative or its reliability', async () => {
    assert.ok(C.ok.summary && /\bS\b/.test(C.ok.summary), 'the engine’s own summary names S');
    const bare = { closest: null, size: null, alternative: null, confidence: null, messages: [] };
    for (const [outcome, extra, verdict] of [['NO_MATCH', { closest: 'S', reasons: [{ code: 'chest-outside-acceptable-range', size: 'S' }] }, 'closest-mismatch'], ['INSUFFICIENT_DATA', { reasons: [{ code: 'conflicting-references' }] }, 'no-recommendation']]) {
      await show(C.checkedChart, answer(C.ok, Object.assign(clone(D.get(C.ok)), bare, { outcome }, extra)));
      const s = await seen();
      assert.strictEqual(s.verdict, verdict, outcome);
      assert.strictEqual(s.recommended, 0, outcome);
      assert.ok(!/Recommended size/i.test(s.text), `${outcome}: ${s.text}`);
      assert.ok(!s.text.includes(C.ok.summary), `${outcome}: the engine’s summary is never the reason`);
      assert.ok(!/Reliability/.test(s.text), `${outcome}: no reliability without a recommendation`);
      assert.ok(!/\(or [A-Z0-9]+\)|alternative/i.test(s.text), `${outcome}: no alternative size`);
      assert.match(s.text, /No size is recommended for this item\./, outcome);
      if (outcome === 'NO_MATCH') assert.strictEqual(s.closest, 'Closest size: S — not a recommendation');
      else noSize(s);
    }
  });

  await test('an OK decision naming a size the comparison doesn’t hold, or an outcome Fynd doesn’t know, draws no size — only that it couldn’t be worked out', async () => {
    for (const given of [Object.assign(clone(D.get(C.ok)), { size: 'XXXXL' }), Object.assign(clone(D.get(C.ok)), { outcome: 'MAYBE' }), Object.assign(clone(D.get(C.ok)), { outcome: 'OK', size: null })]) {
      await show(C.checkedChart, answer(C.ok, given));
      const s = await seen();
      assert.strictEqual(s.verdict, 'error', JSON.stringify([given.outcome, given.size]));
      noSize(s);
      assert.strictEqual(s.closest, null);
    }
  });

  console.log('\nthe garments, laid flat — never a body');

  await test('the comparison is drawn as garments: compared measurements marked on a flat top, the rest dashed with the decision\'s own reason, and a caption that it is not a fit on the body', async () => {
    await show(C.checkedChart, answer(C.tradeoff));
    const s = await seen();
    const dims = D.get(C.tradeoff).dimensions;
    /* every measurement is drawn; only the compared ones solid */
    assert.deepStrictEqual(s.drawing.map(([d]) => d), ['chestWidth', 'bodyLength', 'shoulderWidth', 'sleeveLength']);
    const compared = C.tradeoff.dimensionsCompared;
    s.drawing.forEach(([d, status]) => assert.strictEqual(status === 'compared', compared.includes(d), `${d}: ${status}`));
    /* each one not compared says why, in the decision's words, with its status */
    const notCompared = dims.filter((x) => !compared.includes(x.dim));
    assert.ok(notCompared.length >= 1, 'the fixture leaves a measurement out');
    assert.deepStrictEqual(s.skipped.map(([d, status]) => [d, status]), notCompared.map((x) => [x.dim, x.status]));
    s.skipped.forEach(([d, , text]) => assert.ok(text.includes(dims.find((x) => x.dim === d).message), text));
    assert.match(s.caption, /not how either fits your body/);
    assert.match(s.caption, /don’t guarantee the same fit/);
    /* garment words only: narrower or wider, shorter or longer — never tighter or roomier */
    assert.ok(!/Tighter|Roomier/.test(s.text), 'no on-body words');
    assert.ok(/Narrower|Wider|Shorter|Longer|The same/.test(s.text));
  });

  console.log('\nchanging the answer, and answers that don\'t hold together');

  await test('each new answer replaces the last whole: no trade-off, closest size, list or action from before is left', async () => {
    await show(C.checkedChart, answer(C.closest));
    await show(C.checkedChart, answer(C.methods));
    let s = await seen();
    assert.strictEqual(s.verdict, 'methods');
    assert.deepStrictEqual([s.closest, s.tradeoffs.length, s.differences.length], [null, 0, 0]);
    await show(C.unverifiedChart);
    s = await seen();
    assert.strictEqual(s.verdict, 'unsupported');
    assert.deepStrictEqual([s.notCompared.length, s.links.length], [0, 0], 'the previous list and action are gone');
    await show(C.checkedChart, answer(C.ok));
    s = await seen();
    assert.deepStrictEqual([s.verdict, s.recommended, s.notCompared.length], ['recommended', 1, 0]);
    assert.ok(!/Fynd can’t compare/.test(s.text));
    await show(C.checkedChart, answer(C.closest));
    s = await seen();
    assert.deepStrictEqual([s.verdict, s.recommended], ['closest-mismatch', 0], 'the recommendation from before is gone');
  });

  await test('malformed answers draw no size and no figure, only that it couldn\'t be worked out — and the page throws nothing', async () => {
    const broken = [
      null,
      { ok: false, status: 500, data: null },
      answer(null),
      answer('ok'),
      answer({ status: 'ok' }),
      answer({ status: 'wonderful', recommended: 'M' }),
      answer(Object.assign(clone(C.ok), { recommended: 'XXXXL' }), D.get(C.ok)),
      answer(Object.assign(clone(C.ok), { recommended: { size: 'M' } }), D.get(C.ok)),
      answer(Object.assign(clone(C.ok), { unit: 'ft' }), D.get(C.ok)),
      answer(Object.assign(clone(C.ok), { sizes: null }), D.get(C.ok)),
      answer(Object.assign(clone(C.ok), { sizes: [null] }), D.get(C.ok)),
      answer(Object.assign(clone(C.ok), { reference: null }), D.get(C.ok)),
      answer(Object.assign(clone(C.closest), { tradeoffs: 'chest' }), D.get(C.closest)),
      answer(Object.assign(clone(C.closest), { closest: 7 }), D.get(C.closest)),
      answer(Object.assign(clone(C.ok), { summary: undefined }), D.get(C.ok)),
      /* the decision is the authority: none, or one that doesn't hold together, draws no size */
      answer(clone(C.ok), null),
      answer(clone(C.ok), { outcome: 'GREAT', size: 'S' }),
      answer(clone(C.ok), Object.assign(clone(D.get(C.ok)), { size: 'XXXXL' })),
      answer(clone(C.ok), Object.assign(clone(D.get(C.ok)), { size: null })),
      answer(clone(C.closest), Object.assign(clone(D.get(C.closest)), { closest: null }))
    ];
    for (const got of broken) {
      await show(C.checkedChart, got);
      const s = await seen();
      assert.strictEqual(s.verdict, 'error', JSON.stringify(got).slice(0, 120));
      assert.match(s.text, /couldn’t be worked out just now, so no size is shown/);
      noSize(s);
      assert.strictEqual(s.closest, null);
    }
    assert.deepStrictEqual(errors, []);
  });

  await test('partly malformed parts are left out, not drawn wrong: an unknown dimension, a missing difference, a trade-off without words', async () => {
    const odd = clone(C.closest);
    odd.dimensionsCompared = odd.dimensionsCompared.concat(['waist']);
    odd.sizes.find((r) => r.size === 'S').dimensions.shoulderWidth.difference = undefined;
    odd.tradeoffs = odd.tradeoffs.concat([{ dim: 'waist', difference: 2, words: 'Waist: 2 in wider' }, { dim: 'chestWidth', difference: 'a lot' }, null]);
    odd.notCompared = [{ dim: 'chestWidth' }, null];
    await show(C.checkedChart, answer(odd, D.get(C.closest)));
    const s = await seen();
    assert.strictEqual(s.verdict, 'closest-mismatch');
    assert.deepStrictEqual(s.differences.map((d) => d.dim), ['chestWidth', 'bodyLength'], 'no row for a missing difference or an unknown dimension');
    assert.deepStrictEqual(s.tradeoffs.map((t) => t.dim), ['chestWidth', 'bodyLength', 'shoulderWidth'], 'only the engine\'s well-formed misses');
    assert.ok(!/NaN|undefined|null/.test(s.text), s.text);
    assert.deepStrictEqual(errors, []);
  });

  await test('a trade-off section appears only with a trade-off it can draw: none at all, or only malformed ones, leave no empty box', async () => {
    for (const tradeoffs of [[], [{ dim: 'chestWidth', difference: 'a lot' }, { dim: 'waist', difference: 2, words: 'Waist: 2 in wider' }, null]]) {
      await show(C.checkedChart, answer(Object.assign(clone(C.tradeoff), { tradeoffs }), D.get(C.tradeoff)));
      const box = await page.evaluate(() => ({ boxes: document.querySelectorAll('#fit-compare .fit-compare-tradeoffs').length, items: document.querySelectorAll('#fit-compare .fit-compare-tradeoffs li').length, verdict: document.getElementById('fit-compare').dataset.verdict }));
      assert.deepStrictEqual(box, { boxes: 0, items: 0, verdict: 'recommended' }, JSON.stringify(tradeoffs));
    }
    await show(C.checkedChart, answer(C.tradeoff));
    const shown = await page.evaluate(() => [...document.querySelectorAll('#fit-compare .fit-compare-tradeoffs')].map((b) => b.querySelectorAll('li').length));
    assert.deepStrictEqual(shown, [1], 'one box, with its one trade-off');
  });

  await test('engine text and names are drawn as text, never markup: a brand, a size and a reason carrying HTML run nothing', async () => {
    const hostile = clone(C.closest);
    const payload = '<img src=x onerror="window.__pwned=1">';
    hostile.product.brand = payload;
    hostile.reference.product.brand = payload;
    hostile.summary = `${payload} summary`;
    hostile.tradeoffs[0].words = `Chest: ${payload}`;
    await show(C.checkedChart, answer(hostile, D.get(C.closest)));
    let s = await seen();
    assert.strictEqual(s.verdict, 'closest-mismatch');
    assert.ok(s.text.includes(payload), 'shown as the text it is');
    const methods = clone(C.methods);
    methods.missing[0].message = payload;
    methods.notCompared[0].why = payload;
    methods.next = ['<a href="javascript:alert(1)">fix</a>'];
    await show(C.checkedChart, answer(methods, D.get(C.methods)));
    s = await seen();
    const markup = await page.evaluate(() => ({ imgs: document.querySelectorAll('#fit-compare img').length, pwned: window.__pwned || null, hrefs: [...document.querySelectorAll('#fit-compare a')].map((a) => a.getAttribute('href')) }));
    assert.deepStrictEqual(markup, { imgs: 0, pwned: null, hrefs: ['fit-profile.html?from=find-fit'] }, 'only the renderer\'s own local link');
    assert.deepStrictEqual(errors, []);
  });

  console.log('\nkeyboard and signed-out');

  await test('the keyboard reaches the actions and opens the differences', async () => {
    await show(C.checkedChart, answer(C.closest));
    /* the working-out is folded under the size: opened by keyboard, then the differences inside it */
    await page.focus('#fit-compare .ff-how > summary');
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.$eval('#fit-compare .ff-how', (d) => d.open), true);
    await page.keyboard.press('Tab');
    assert.strictEqual(await page.evaluate(() => document.activeElement && document.activeElement.matches('#fit-compare .fit-compare-differences > summary')), true, 'the next stop is the differences');
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.$eval('#fit-compare .fit-compare-differences', (d) => d.open), true);
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement && document.getElementById('fit-compare').contains(document.activeElement) && document.activeElement.tagName === 'A'), 'the next stop is a link inside the result');
  });

  await test('signed out with a checked chart: no comparison asked for, and the one way to start', async () => {
    await show(C.checkedChart, answer(C.ok), { signedOut: true });
    const s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['sign-in', 'Add a garment that fits to compare']);
    assert.deepStrictEqual(s.links, [{ text: 'Describe a garment that fits', href: '#ff-step-reference' }], 'the form on the page, no account needed');
    noSize(s);
  });

  await test('a garment described on Find Fit and not saved: compared with it (sent to compareWith, signed in or not) — and with only a brand and size, the gap said plainly', async () => {
    const reference = { type: 'hoodies', garment: { favorite: 'perfect', line: null, anchor: { brand: 'Carhartt', size: 'L' } } };
    const drawWith = (got, signedOut) => page.evaluate(async ({ chart, got, reference, signedIn }) => {
      window.__answer = got;
      window.__signedIn = signedIn;
      window.__sent = null;
      await window.FitCompare.show(chart, document.getElementById('fit-compare'), null, { verdict: true, reference });
      return window.__sent;
    }, { chart: C.checkedChart, got, reference, signedIn: !signedOut });
    const sent = await drawWith(answer(C.ok), true);
    assert.deepStrictEqual(sent, { productId: C.checkedChart.productId, reference }, 'the garment went to compareWith, signed out');
    let s = await seen();
    assert.deepStrictEqual([s.verdict, s.recommended], ['recommended', 1]);
    const noRef = clone(C.noReference);
    await drawWith(answer(noRef, D.get(C.noReference)), false);
    s = await seen();
    assert.deepStrictEqual([s.verdict, s.heading], ['needs-measurements', 'Fynd needs this garment’s measurements']);
    assert.match(s.text, /Fynd compares measurements, not size labels/);
    assert.ok(!/Save a hoodie/.test(s.text), 'not told to save what they just described');
    assert.deepStrictEqual(s.links, [{ text: 'Add its measurements', href: '#ff-step-reference' }]);
    noSize(s);
  });

  console.log('\nthe "View sizing chart" dialog (SizeChart.render): a record’s whole body-size guide');

  await test('IH1121, FN3859 and K121, as the API answers them: the dialog draws each record’s whole guide — every row and size the brand publishes, as published, the guide’s own page named as the source — still body measurements, pending review, the chest’s method only; a body chart with no guide is drawn exactly as before', async () => {
    const IDS = ['nike-ih1121-premium-essentials-tshirt-us', 'nike-fn3859-club-pullover-fleece-hoodie-us', 'carhartt-k121-loose-fit-midweight-hoodie-us'];
    const answers = IDS.map((id) => chartOf.fromRecord(sizing.byId(id), null));
    /* a record with a body chart and no guide: its own chart, drawn as before (the guide taken off changes nothing) */
    const plainRecord = sizing.all().find((r) => r.charts.body && !r.bodyGuide);
    const plain = chartOf.fromRecord(plainRecord, null);
    const drawn = await page.evaluate(({ answers, plain }) => {
      const read = (chart) => {
        const box = document.createElement('div');
        window.SizeChart.render(chart, chart.source.url, { linked: true }).forEach((n) => box.append(n));
        const body = [...box.querySelectorAll('.size-chart-table')].find((t) => /Body/.test(t.querySelector('.size-chart-name').textContent));
        const q = (sel) => (body.querySelector(sel) ? body.querySelector(sel).textContent : null);
        return {
          name: q('.size-chart-name'), kind: q('.size-chart-kind'), unit: q('.size-chart-unit'), method: q('.size-chart-method'), gaps: q('.size-chart-gaps'),
          head: [...body.querySelectorAll('thead th')].map((t) => t.textContent),
          rows: [...body.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((x) => x.textContent)),
          sources: [...box.querySelectorAll('a')].map((a) => [a.closest('p,li,div') ? a.closest('p,li,div').firstChild.textContent : '', a.getAttribute('href')]).filter((x) => /Chart from/.test(x[0])).map((x) => x[1]),
          /* the product page named as the source, with the date the record says it was read */
          page: [...box.querySelectorAll('a')].filter((a) => /^Source: /.test(a.parentNode.firstChild.textContent)).map((a) => [a.getAttribute('href'), a.parentNode.textContent.replace(/^.*· read /, '')]),
          badges: [...box.querySelectorAll('.size-chart-pending')].map((b) => b.textContent),
          text: box.textContent,
          html: box.innerHTML
        };
      };
      const noGuide = JSON.parse(JSON.stringify(plain));
      noGuide.charts.forEach((c) => { delete c.guide; });
      return { guides: answers.map(read), plain: read(plain).html, plainNoGuide: read(noGuide).html };
    }, { answers, plain });
    IDS.forEach((id, n) => {
      const r = sizing.byId(id);
      const g = r.bodyGuide;
      const d = drawn.guides[n];
      /* the guide's rows as columns, its sizes down, each cell as published ('' drawn as —) */
      assert.deepStrictEqual(d.head, ['Size'].concat(g.rows.map((x) => x.heading)), id);
      assert.deepStrictEqual(d.rows, g.sizes.map((s, i) => [s].concat(g.rows.map((x) => x.values[i] || '—'))), id);
      /* still a body chart, pending review, in the units the brand publishes */
      assert.strictEqual(d.name, 'Body measurementsReference only', id);
      /* "Reference only", never the internal "Pending review"; the record itself still unverified */
      assert.deepStrictEqual(d.badges, ['Reference only'], id);
      assert.ok(!/Pending review/.test(d.text), id);
      assert.deepStrictEqual([r.verification.status, answers[n].verification, answers[n].comparable], ['unverified', 'unverified', false], id);
      /* the product page and the date the record says it was read, as stored: no newer date claimed */
      assert.deepStrictEqual(d.page, [[r.product.url, r.retrievedAt]], id);
      assert.match(d.kind, /^Body measurements — the body each size fits, not the garment/, id);
      assert.strictEqual(d.unit, r.brand === 'Nike' ? 'Units: inches and centimetres, as published' : 'Units: inches, as published', id);
      /* the chest keeps its method; no other column is given one */
      const chestHeads = g.rows.filter((x) => x.dim === 'chest').map((x) => x.heading);
      assert.strictEqual(d.method, `How it’s measured — ${chestHeads.map((h) => `${h}: around the body`).join(' · ')}`, id);
      assert.deepStrictEqual(d.sources, [g.source], `${id}: the guide’s own page named as the chart’s source`);
    });
    /* the cells the IH1121 complaint was about: waist, hip and height, in Nike's own inches and centimetres; no XXS row */
    const ih = drawn.guides[0];
    const row = (size) => ih.rows.find((x) => x[0] === size);
    assert.deepStrictEqual(ih.head, ['Size', 'Chest (in)', 'Chest (cm)', 'Waist (in)', 'Waist (cm)', 'Hip (in)', 'Hip (cm)', 'Height (in)', 'Height (cm)']);
    assert.deepStrictEqual(row('XL'), ['XL', '44 - 48.5', '112 - 124', '38 - 43', '97 - 109', '44 - 47', '112 - 120', '5\'7" - 6\'0"', '170 - 183']);
    assert.ok(row('4XL Tall') && !row('XXS'));
    /* Carhartt: single values and fractions as written, the numeric size a column of its own */
    const k = drawn.guides[2];
    assert.deepStrictEqual(k.rows.find((x) => x[0] === 'L'), ['L', '38', '44', '38½', '42¾']);
    /* Nike's Tall columns publish no equivalent size: said once, drawn as — */
    assert.strictEqual(drawn.guides[1].gaps, 'Not published for every size: Men\'s Equivalent Size, Women\'s Equivalent Size (shown as —).');
    assert.strictEqual(drawn.plain, drawn.plainNoGuide, `${plainRecord.id}: a body chart with no guide is drawn as before`);
  });

  await test('one unverified answer with both kinds (UNIQLO E475378): its body chart says “Reference only”, its finished-garment chart keeps “Pending review” — never called reference only, never comparable', async () => {
    const id = 'uniqlo-e475378-sweat-pullover-hoodie-us';
    const answer = chartOf.fromRecord(sizing.byId(id), null);
    assert.deepStrictEqual([answer.verification, answer.comparable], ['unverified', false]);
    const names = await page.evaluate((a) => {
      const box = document.createElement('div');
      window.SizeChart.render(a, a.source.url, { linked: true }).forEach((n) => box.append(n));
      return [...box.querySelectorAll('.size-chart-name')].map((n) => n.textContent);
    }, answer);
    assert.deepStrictEqual(names, ['Finished-garment measurementsPending review', 'Body measurementsReference only']);
  });

  await test('a guide reaches only the drawing: SizeChart.render leaves the answer it was given untouched — the body chart’s chest-only columns, rows and dims, as the engine reads them', async () => {
    const answer = chartOf.fromRecord(sizing.byId('nike-fn3859-club-pullover-fleece-hoodie-us'), null);
    const after = await page.evaluate((a) => { const copy = JSON.parse(JSON.stringify(a)); window.SizeChart.render(copy, copy.source.url, { linked: true }); return copy; }, answer);
    assert.deepStrictEqual(after, JSON.parse(JSON.stringify(answer)));
    assert.deepStrictEqual([after.charts[0].columns, after.charts[0].dims, after.comparable], [['Chest/Bust (in)'], ['chest'], false]);
  });

  console.log('\nlookup dates, in the viewer\'s own time zone');

  await test('a lookup at 03:30 UTC on the 25th reads as the 24th in Los Angeles and the 25th in Tokyo — the zone named; a record\'s calendar date stays as written', async () => {
    const moment = '2026-10-25T03:30:00.000Z';
    const inZone = async (timezoneId) => {
      const ctx = await browser.newContext({ timezoneId });
      await ctx.route((u) => !String(u).startsWith(origin), (route) => route.abort());
      const p = await ctx.newPage();
      await p.goto(`${origin}/harness.html`);
      const out = await p.evaluate(({ moment, chart }) => {
        const text = (nodes) => nodes.map((n) => n.textContent).join(' ');
        return {
          moment: window.SizeChart.dateOf(moment),
          recorded: window.SizeChart.dateOf('2026-10-10'),
          junk: [window.SizeChart.dateOf('yesterday'), window.SizeChart.dateOf(''), window.SizeChart.dateOf(null), window.SizeChart.dateOf('2026-13-45T99:99')],
          drawn: text(window.SizeChart.render(chart, chart.source.url, { linked: true }))
        };
      }, { moment, chart: Object.assign(clone(C.unverifiedChart), { productSize: { status: 'not-retrieved', reason: 'no-answer', checkedAt: moment, guides: false } }) });
      await ctx.close();
      return out;
    };
    const la = await inZone('America/Los_Angeles');
    assert.strictEqual(la.moment, 'Oct 24, 2026, PDT', 'still the 24th in Los Angeles');
    assert.match(la.drawn, /looked for Oct 24, 2026, PDT/);
    const tokyo = await inZone('Asia/Tokyo');
    assert.strictEqual(tokyo.moment, 'Oct 25, 2026, GMT+9');
    const utc = await inZone('UTC');
    assert.strictEqual(utc.moment, 'Oct 25, 2026, UTC');
    for (const z of [la, tokyo, utc]) {
      assert.strictEqual(z.recorded, '2026-10-10', 'a recorded calendar date is never shifted');
      assert.deepStrictEqual(z.junk, ['', '', '', ''], 'nothing that isn\'t a date is shown as one');
    }
    /* the day before a boundary, either side of it */
    const edge = await (async () => {
      const ctx = await browser.newContext({ timezoneId: 'America/New_York' });
      const p = await ctx.newPage();
      await p.goto(`${origin}/harness.html`);
      const r = await p.evaluate(() => [window.SizeChart.dateOf('2026-11-01T03:59:59.000Z'), window.SizeChart.dateOf('2026-11-01T04:00:00.000Z')]);
      await ctx.close();
      return r;
    })();
    assert.deepStrictEqual(edge, ['Oct 31, 2026, EDT', 'Nov 1, 2026, EDT'], 'midnight in New York, to the second');
  });

  console.log('\na preliminary answer: its one badge, its sources, the same product, and its figures as sent');

  /* the server's own preliminary answer for a garment owned in one size and an item */
  const early = (ownedId, size, targetId, fitGoal) => {
    const o = sizing.byId(ownedId);
    const garment = { favorite: 'perfect', line: null, fitGoal: fitGoal || null, anchor: { brand: o.brand, size, product: { url: o.product.url } } };
    const t = sizing.byId(targetId);
    return clone(require('../api/_sizing/preliminary').preliminaryFor(garment, o.category, t, require('../api/_sizing/estimate').estimateFor(garment, o.category, t, ownedId), { recordId: ownedId }));
  };
  const OVERSIZED = 'uniqlo-e471808-sweat-oversized-pullover-hoodie-us';
  const HOODIE = 'uniqlo-e475378-sweat-pullover-hoodie-us';
  const drawEarly = (p) => page.evaluate((given) => {
    const box = document.getElementById('fit-compare');
    box.replaceChildren();
    const drew = window.FitCompare.showPreliminary(given, box, {});
    const all = (s) => [...box.querySelectorAll(s)].map((n) => n.textContent);
    const rows = [...box.querySelectorAll('.ff-size-table tbody tr')];
    const badge = box.querySelector('.ff-prelim-label');
    return { drew, compared: window.FitCompare.hasBreakdown(given), verdict: box.dataset.verdict, title: all('.fit-compare-title')[0], badges: all('.ff-prelim-label'),
      status: badge ? badge.dataset.verificationStatus : null, source: all('.ff-prelim-source')[0] || null,
      links: [...box.querySelectorAll('.ff-prelim-source a')].map((a) => a.getAttribute('href')), limits: all('.ff-prelim-limits li'), review: all('.ff-prelim-review li'), explain: all('.ff-explain'),
      differences: rows.map((tr) => tr.children[3].textContent), fits: rows.map((tr) => (tr.children[4] ? tr.children[4].textContent : null)), text: box.textContent };
  }, p);

  await test('the badge says official brand guides only of charts whose source is whole, the details which are unreviewed, from each side’s own record — and without one, the server’s label and disclaimer, naming no source', async () => {
    const two = early(OVERSIZED, 'M', HOODIE);
    const a = await drawEarly(two);
    assert.deepStrictEqual([a.drew, a.badges, a.status], ['preliminary', ['Official Brand Size Guides'], 'UNVERIFIED_PRELIMINARY']);
    assert.deepStrictEqual(a.links, [two.reference.chart.source, two.target.chart.source]);
    const checked = clone(two);
    checked.reference.verified = true;
    const half = await drawEarly(checked);
    assert.deepStrictEqual([half.badges, half.review.pop()], [['Official Brand Size Guides'], 'Fynd hasn’t reviewed one of these size charts yet, so this is a preliminary comparison, not a verified result.']);
    /* the words rest on the source, never on a name alone */
    for (const spoil of [(p) => { p.target.chart.provenance = null; }, (p) => { p.target.chart.source = 'http://example.com/chart'; }, (p) => { p.reference.chart = null; }]) {
      const p = clone(two);
      spoil(p);
      const s = await drawEarly(p);
      assert.deepStrictEqual([s.badges, s.source, s.links, s.review], [[p.label], null, [], [p.disclaimer]]);
      assert.doesNotMatch(s.badges[0], /published|official/i);
    }
  });

  await test('"official" is said only of the guides’ source, on the badge, and where a chart’s own provenance says it; no chart is called live data, verified or checked', async () => {
    const transcribed = await drawEarly(early(OVERSIZED, 'M', HOODIE));
    const official = transcribed.review.filter((t) => /official/i.test(t));
    assert.strictEqual(official.length, 1, 'the one transcribed from the official size guide');
    assert.match(official[0], /^UNIQLO Sweat Oversized Pullover Hoodie: size chart transcribed from /);
    assert.doesNotMatch([transcribed.title, ...transcribed.explain, transcribed.source].join(' '), /official|\blive\b/i);
    assert.doesNotMatch([transcribed.title, ...transcribed.explain, ...transcribed.badges].join(' '), /verified|checked|approved|recommended/i);
    const copied = await drawEarly(early(HOODIE, 'M', 'uniqlo-e475377-sweatshirt-us'));
    assert.doesNotMatch(copied.text.replace('Official Brand Size Guides', ''), /official|\blive\b/i);
  });

  await test('the garment sentence names only the measurements the server compared, in the size matched — and gives way to the server’s summary when a size ranked closer was passed over, or a measurement isn’t one it knows', async () => {
    const p = early(OVERSIZED, 'M', HOODIE);
    const said = async (change) => { const x = clone(p); change(x); return (await drawEarly(x)).explain; };
    const line = (dims) => [`UNIQLO Size ${p.estimatedSize} is the closest chart match to your saved UNIQLO Size M across ${dims} measurements.`];
    assert.deepStrictEqual(await said(() => {}), line('chest, length, and sleeve'));
    assert.deepStrictEqual(await said((x) => { x.dimensionsCompared = ['chestWidth', 'bodyLength', 'sleeveLength', 'shoulderWidth']; }), line('chest, length, shoulder, and sleeve'));
    const closer = `${p.summary} XL ranks closer overall, but differs too much on at least one measurement.`;
    for (const change of [(x) => { x.qualifiers = [{ code: 'closer-size-outside-limits', size: 'XL' }]; x.summary = closer; }]) assert.deepStrictEqual(await said(change), [closer]);
    for (const change of [(x) => { x.dimensionsCompared = []; }, (x) => { x.dimensionsCompared = ['chestWidth', 'hemWidth', 'bodyLength']; }, (x) => { x.reference.size = null; }, (x) => { x.target.brand = null; }]) assert.deepStrictEqual(await said(change), [p.summary]);
  });

  await test('every body-chart match Fynd’s records can give, with and without a fit the shopper said they like: an overlap, a closeness or a best match is claimed only where the published numbers bear it out', async () => {
    const nums = (t) => { const v = t.replace(/(\d+)?\s*([¼½¾])/g, (m, w, f) => String(Number(w || 0) + { '¼': 0.25, '½': 0.5, '¾': 0.75 }[f])).match(/\d+(\.\d+)?/g).map(Number); return [v[0], v[v.length - 1]]; };
    const mid = ([lo, hi]) => (lo + hi) / 2;
    const bodies = sizing.all().filter((r) => r.charts.body);
    const seen = {};
    const wrong = [];
    for (const goal of [null, 'slim', 'true-to-size', 'oversized']) {
      const answers = bodies.flatMap((o) => o.sizes.flatMap((s) => bodies.filter((t) => t.id !== o.id).map((t) => early(o.id, s, t.id, goal)))).filter((p) => p && p.status === 'estimate' && p.comparisonType === 'body-to-body-chart');
      assert.ok(answers.length > 100);
      const drawn = await page.evaluate((list) => list.map((p) => {
        const box = document.createElement('div');
        window.FitCompare.showPreliminary(p, box, {});
        return [box.querySelector('.ff-hero-label').textContent, box.querySelector('.ff-explain').textContent];
      }), answers);
      answers.forEach((p, i) => {
        const [label, said] = drawn[i];
        const chart = sizing.byId(p.target.id).charts.body.sizes;
        const mine = nums(p.sizeCheck.rows[0].reference);
        const its = nums(p.sizeCheck.rows[0].target);
        const kind = /overlap/.test(said) ? 'overlap' : /are close/.test(said) ? 'close' : /^Both charts give/.test(said) ? 'same' : /fit you like/.test(said) ? 'preference' : said === p.summary ? 'summary' : 'other';
        seen[`${goal ? 'goal' : 'none'}:${kind}`] = (seen[`${goal ? 'goal' : 'none'}:${kind}`] || 0) + 1;
        /* no other size's published middle is nearer than this one's, by more than the half step a single value stands for */
        const gap = (t) => Math.abs(mid(nums(t)) - mid(mine));
        const nearest = Math.min(...Object.values(chart).filter((x) => x.chest).map((x) => gap(x.chest.text)));
        const holds = { overlap: mine[0] <= its[1] && its[0] <= mine[1] && mine[0] !== mine[1] && its[0] !== its[1], close: gap(p.sizeCheck.rows[0].target) <= 2.5,
          same: mine[0] === its[0] && mine[1] === its[1], preference: goal !== null, summary: gap(p.sizeCheck.rows[0].target) <= nearest + 0.01, other: false }[kind];
        if (!holds || (kind === 'preference') !== (label === 'Chart Match for the Fit You Like') || (kind !== 'preference' && label !== 'Best Chart Match')) wrong.push([goal, p.reference.id, p.reference.size, p.target.id, p.estimatedSize, label, said]);
      });
    }
    assert.deepStrictEqual(wrong, []);
    ['none:overlap', 'none:close', 'none:same', 'none:summary', 'goal:overlap', 'goal:preference'].forEach((k) => assert.ok(seen[k] > 0, `${k} ${JSON.stringify(seen)}`));
    assert.ok(!seen['none:preference'] && !seen['goal:summary'], JSON.stringify(seen));
  });

  await test('the item’s finished-garment chart under a body-chart result: only that very record’s, every value as published; an unlisted size marks no row; a saved fit’s size isn’t called the best match; no chart, another record’s or a garment comparison leaves the card as it was', async () => {
    const chartOf = (id) => clone(require('../api/_sizing/chart').fromRecord(sizing.byId(id)));
    const draw = (p, chart, press) => page.evaluate(([given, c, size]) => {
      const box = document.createElement('div');
      window.FitCompare.showPreliminary(given, box, { chart: c, check: async () => ({ error: 'not now' }) });
      const plain = document.createElement('div');
      window.FitCompare.showPreliminary(given, plain, {});
      if (size) box.querySelector(`.ff-size-pill[data-size="${size}"]`).click();
      const s = box.querySelector('.ff-garment');
      const same = box.innerHTML === plain.innerHTML;
      if (!s) return { garment: null, same };
      const label = (tr) => tr.firstElementChild.firstChild.textContent;
      const trs = [...s.querySelectorAll('tbody tr')];
      const note = box.querySelector('.ff-garment-note');
      return { garment: trs.map((tr) => [label(tr), ...[...tr.querySelectorAll('td')].map((td) => td.textContent)]), same, meta: s.querySelector('.size-chart-meta').textContent,
        marked: trs.filter((tr) => tr.classList.contains('is-estimated')).map(label), tags: trs.map((tr) => [label(tr), tr.querySelector('.ff-row-tag')]).filter(([, t]) => !t.hidden).map(([l, t]) => [l, t.textContent]),
        note: [note.textContent, note.classList.contains('sr-only')], label: box.querySelector('.ff-hero-label').textContent, size: box.querySelector('.ff-hero-size').textContent,
        review: [...box.querySelectorAll('.ff-prelim-review li')].map((n) => n.textContent), links: [...box.querySelectorAll('.ff-prelim-review a')].map((a) => a.getAttribute('href')), tables: box.querySelectorAll('[data-measures="finished-garment"]').length };
    }, [p, chart, press || null]);
    const CREW = 'nike-fn3886-club-fleece-crew-us';
    const p = early(CREW, 'M', HOODIE);
    const chart = chartOf(HOODIE);
    const whole = chart.charts[0].rows.map((r) => [r.size, ...r.values]);
    const a = await draw(p, chart);
    assert.deepStrictEqual([a.garment, a.meta, a.marked, a.tags, a.tables], [whole, 'Published by UNIQLO · Inches', ['M'], [['M', 'Best match']], 1]);
    /* the figures in it reach nothing: with others in their place, the match and every body figure are the same */
    const odd = clone(chart);
    odd.charts[0].rows.forEach((r) => { r.values = r.values.map(() => '99'); });
    const b = await draw(p, odd);
    assert.deepStrictEqual([b.size, b.label, b.marked], [a.size, a.label, a.marked]);
    /* sizes the garment chart doesn't list: none marked, no neighbour, said plainly — pressed, or the match itself */
    const short = clone(chart);
    short.charts[0].rows = short.charts[0].rows.filter((r) => !['M', 'XXL'].includes(r.size));
    const gone = (size) => [`Size ${size} isn’t listed in this item’s finished-garment chart, so its measurements aren’t shown.`, false];
    const noM = await draw(p, short);
    assert.deepStrictEqual([noM.marked, noM.tags, noM.note, noM.size], [[], [], gone('M'), 'Size M']);
    const noXxl = await draw(p, short, 'XXL');
    assert.deepStrictEqual([noXxl.marked, noXxl.tags, noXxl.note], [[], [], gone('XXL')]);
    const l = await draw(p, short, 'L');
    assert.deepStrictEqual([l.marked, l.tags], [['L'], [['L', 'Selected']]]);
    /* a size the shopper's saved fit chose */
    const liked = early(CREW, 'M', HOODIE, 'oversized');
    const f = await draw(liked, chart);
    assert.deepStrictEqual([f.label, f.tags], ['Chart Match for the Fit You Like', [[liked.estimatedSize, 'Chart match']]]);
    /* its review, and its own page where the match's links lead elsewhere */
    const OPEN = 'The finished-garment measurements are shown as published. Fynd hasn’t checked them yet.';
    const over = await draw(early(CREW, 'M', OVERSIZED), chartOf(OVERSIZED));
    const overG = sizing.byId(OVERSIZED).charts.garment;
    assert.ok(a.review.includes(OPEN) && over.review.includes(OPEN));
    assert.ok(over.links.includes(overG.source), JSON.stringify(over.links));
    const checked = clone(chart);
    checked.charts.forEach((c) => { c.verification = 'verified'; });
    const ok = await draw(p, checked);
    assert.deepStrictEqual([ok.review.includes(OPEN), ok.meta], [false, 'Published by UNIQLO · Inches']);
    /* no such chart, one of another product (same brand), a page's or a general guide's table, an empty one, or two garment charts compared: as before */
    const spoil = (change) => { const c = clone(chart); change(c); return c; };
    const none = [[p, null], [p, chartOf(OVERSIZED)], [p, spoil((c) => { c.from = 'live-page'; })], [p, spoil((c) => { c.charts[0].origin = 'official-general'; })], [p, spoil((c) => { c.charts.shift(); })],
      [p, spoil((c) => { c.charts[0].rows.forEach((r) => { r.values = r.values.map(() => ''); }); })], [early(HOODIE, 'M', CREW), chartOf(CREW)], [early(OVERSIZED, 'M', HOODIE), chart]];
    for (const [q, c] of none) assert.deepStrictEqual(await draw(q, c), { garment: null, same: true });
  });

  await test('two products that share their brand’s one guide: one guide on the badge, and no sentence setting a size against itself', async () => {
    const p = early('nike-fn3859-club-pullover-fleece-hoodie-us', 'M', 'nike-fn3886-club-fleece-crew-us');
    assert.strictEqual(p.reference.chart.source, p.target.chart.source);
    const s = await drawEarly(p);
    assert.deepStrictEqual([s.badges, s.explain], [['Official Brand Size Guide'], ['Both charts give Nike Size M the same body chest: 37.5–41 in.']]);
    assert.match(s.review.pop(), /^Fynd hasn’t reviewed this size chart yet/);
  });

  await test('a body range the server didn’t place gets a dash, never a match; a side without a brand or size gets no half sentence', async () => {
    const p = early('nike-fn3886-club-fleece-crew-us', 'M', HOODIE);
    const at = async (change) => { const x = clone(p); change(x.sizeCheck.rows[0], x); const s = await drawEarly(x); return [s.differences, /chart puts your/.test(s.text)]; };
    assert.deepStrictEqual(await at(() => {}), [['Range match'], false]);
    assert.deepStrictEqual(await at((r) => { r.position = 'above'; }), [['Above range'], true]);
    assert.deepStrictEqual(await at((r) => { r.position = 'below'; }), [['Below range'], true]);
    for (const v of [null, undefined, 'near', '']) assert.deepStrictEqual(await at((r) => { r.position = v; }), [['—'], false]);
    assert.deepStrictEqual(await at((r, x) => { r.position = 'above'; x.reference.brand = null; }), [['Above range'], false]);
  });

  await test('the same product is known by its record id alone: another product with the same brand, name and link is still another product', async () => {
    const same = early(HOODIE, 'M', HOODIE);
    const s = await drawEarly(same);
    assert.deepStrictEqual([s.verdict, s.title, s.differences], ['preliminary-same-product', 'You already own this exact product in Size M.', []]);
    const twin = clone(same);
    twin.target = Object.assign(clone(same.reference), { id: `${same.reference.id}-2`, size: null });
    const t = await drawEarly(twin);
    assert.deepStrictEqual([t.verdict, t.title], ['preliminary', 'Best Chart Match Size M']);
    assert.doesNotMatch(t.text, /already own|Same product/);
  });

  await test('the differences and fit words as the server sent them: signed, "Exact match" only for two equal published values, no fit word where it gave none', async () => {
    const p = early(OVERSIZED, 'M', HOODIE);
    const row = (reference, target, difference, more) => Object.assign(clone(p.sizeCheck.rows[0]), { reference, target, difference }, more);
    p.sizeCheck.rows = [row(24, 25.75, 1.75, { fitWords: 'words of the server’s' }), row(29, 27.75, -1.25), row(20, 20, 0), row(20, 20.004, 0), row(20, 20, 0, { estimated: 'taken as twice the flat width' }), row(20, 21, 1, { fitClass: null, fitWords: null })];
    const s = await drawEarly(p);
    assert.deepStrictEqual(s.differences, ['+1.75 in', '−1.25 in', 'Exact match', '0 in', '0 in (estimated)', '+1 in']);
    assert.deepStrictEqual([s.fits[0], s.fits[5]], ['words of the server’s', '—']);
  });

  await test('a comparison is counted only when the server set that size’s figures beside the garment', async () => {
    const p = early(OVERSIZED, 'M', HOODIE);
    assert.strictEqual((await drawEarly(p)).compared, true);
    for (const check of [null, Object.assign({}, p.sizeCheck, { rows: [] }), Object.assign({}, p.sizeCheck, { status: 'unavailable' })]) {
      assert.strictEqual((await drawEarly(Object.assign({}, p, { sizeCheck: check }))).compared, false);
    }
    const none = early('nike-fn3859-club-pullover-fleece-hoodie-us', 'M', 'zara-00761810-basic-heavyweight-hoodie-us');
    const s = await drawEarly(none);
    assert.deepStrictEqual([none.status, s.drew, s.compared], ['unavailable', null, false], 'a body chart against a garment chart');
    assert.deepStrictEqual(errors, []);
  });

  await browser.close();
  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed\n`);
  process.exit(failures.length ? 1 : 0);
})();
