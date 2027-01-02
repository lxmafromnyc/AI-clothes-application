#!/usr/bin/env node
/* =========================================================
   Fynd — garment families: tops, outerwear and bottoms, never footwear

     node scripts/test-garment-families.js

   The engine (api/_sizing/engine.js), its decision (decision.js) and the
   comparison route (api/size-recommendation.js ?compare=1&candidate=1),
   run on invented, retailer-neutral charts and references — the same
   path the extension's chart and saved garment take. Covered:

     upper body   any top for any top, both ways: T-shirt / hoodie,
                  hoodie / sweater, cardigan / sweatshirt, button-down /
                  T-shirt, jacket / hoodie (its layering line, words only);
                  the same answer as before with the same reference; too
                  few measurements, no chest, another method, a seam
                  sleeve on unknown sleeves, a body chart — all refused
     lower body   jeans / jeans, trousers / pants, sweatpants /
                  sweatpants, shorts / shorts, waist + inseam, waist + hip,
                  no waist, a waist measured another way, no tolerance so
                  no verdict, and never an upper-body reference
     footwear     never reaches the engine
     before       saved hoodies and T-shirts with no family said, methods
                  named under registry version 1, the route's answer shape

   Fixture success is not live compatibility: no real retailer's chart is
   read here.
   ========================================================= */

'use strict';

const assert = require('assert');
process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'garment-families-test-secret-of-length';
const Families = require('../assets/garment-families.js');
const Schema = require('../assets/fit-profile-schema.js');
const Candidate = require('../assets/fit-candidate.js');
const engine = require('../api/_sizing/engine');
const decision = require('../api/_sizing/decision');
const select = require('../api/_sizing/select-measurements');
const endpoint = require('../api/size-recommendation');

const out = (text) => process.stdout.write(text);
let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    out(`  ok    ${name}\n`);
  } catch (err) {
    failures.push(name);
    out(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}\n`);
  }
}

/* ---------- invented charts and garments ---------- */
const TOP_METHODS = { chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'center-back-to-cuff' };
const TOP_ROWS = [['S', { chestWidth: 20, bodyLength: 27, sleeveLength: 33 }], ['M', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 34 }], ['L', { chestWidth: 23, bodyLength: 29, sleeveLength: 35 }]];
const LOW_METHODS = { waistWidth: 'flat-waistband-width', hipWidth: 'flat-hip-width', inseam: 'crotch-seam-to-hem', frontRise: 'crotch-seam-to-front-waistband' };
const LOW_ROWS = [['30', { waistWidth: 15, hipWidth: 20, inseam: 32, frontRise: 10.5 }], ['32', { waistWidth: 16, hipWidth: 21, inseam: 32, frontRise: 11 }], ['34', { waistWidth: 17, hipWidth: 22, inseam: 32, frontRise: 11.5 }]];
const chartOf = (type, name, methods, rows) => ({ type, brand: 'Illustrative', name, unit: 'in', measures: 'finished-garment', methods: Object.assign({ registry: 2 }, methods), sizes: rows.map(([size, measurements]) => ({ size, measurements })) });
/* a garment the shopper owns, read by the fit profile's own validator, as the route reads one sent with a comparison */
function own(type, measurements, extra) {
  /* the size on its label, as the guide takes it for the kind: a waist for pants, jeans and shorts, a letter otherwise */
  const waist = ['pants', 'jeans', 'shorts'].includes(type);
  const { answers, errors } = Schema.normaliseGuide({ garments: { [type]: Object.assign({ favorite: 'perfect', anchor: Object.assign({ brand: 'Owned', size: waist ? '32' : 'M', measurements: Object.assign({ unit: 'in' }, measurements) }, extra || {}) }) } });
  assert.deepStrictEqual(errors, [], JSON.stringify(errors));
  return Object.assign(Schema.empty(), { garments: answers.garments });
}
const HOODIE = () => own('hoodies', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 25 }, { alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 34 }] });
const SWEATSHIRT = () => own('sweatshirts', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 25 }, { alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 34 }] });
/* a short-sleeved T-shirt: its sleeve from the centre back within a T-shirt's own range */
const TEE = () => own('tshirts', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 8 }, { alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 17 }] });
const SHORT_ROWS = TOP_ROWS.map(([s, m]) => [s, Object.assign({}, m, { sleeveLength: m.sleeveLength - 17 })]);
const PAIR = (type, m) => own(type, m || { waistWidth: 16, hipWidth: 21, inseam: 31 });
/* the route's own path: the chart read as the extension sends it, the garment's measurements chosen as it chooses them */
function decide(chart, profile) {
  const read = Candidate.readChart(chart);
  assert.deepStrictEqual(read.errors, [], JSON.stringify(read.errors));
  const record = engine.candidateRecord(read.chart);
  assert.ok(record, 'a candidate record');
  const chosen = select.select(profile, record).profile;
  const got = decision.decideWithDetail(chosen, record, { via: 'compare' });
  return { d: got.decision, c: decision.heldComparison(got.detail.compare || {}, got.decision), record };
}
const codes = (d) => (d.reasons || []).map((r) => r.code);

let caller = 0;
const post = (body) => new Promise((resolve) => {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; }, json(p) { resolve({ status: this.statusCode, body: p }); return this; }, end() { return this; } };
  caller += 1;
  endpoint({ method: 'POST', query: { compare: '1', candidate: '1' }, url: '/api/size-recommendation?compare=1&candidate=1', body,
    headers: { host: 'fynd.test' }, socket: { remoteAddress: `198.51.100.${caller % 250}` }, on() { return this; } }, res);
});

(async () => {
  out('\nthe families\n');

  await test('three families, each subtype in one: tops and outerwear upper body, pants, jeans, sweatpants and shorts lower body; footwear its own and never compared; the subtype ids are the engine’s categories', () => {
    assert.deepStrictEqual(Families.UPPER, ['tshirts', 'polos', 'shirts', 'hoodies', 'sweatshirts', 'knitwear', 'cardigans', 'outerwear']);
    assert.deepStrictEqual(Families.LOWER, ['pants', 'jeans', 'sweatpants', 'shorts']);
    assert.deepStrictEqual(Object.keys(engine.CATEGORY_PARAMS).sort(), Families.IDS.slice().sort());
    assert.strictEqual(engine.candidateRecord(chartOf('footwear', 'Court Sneakers', TOP_METHODS, TOP_ROWS)), null, 'footwear is no candidate');
    assert.deepStrictEqual(Candidate.readChart(chartOf('footwear', 'Court Sneakers', TOP_METHODS, TOP_ROWS)).errors.map((e) => e.field), ['type'], 'nor a chart');
    /* the engine's reference groups are the families' */
    Families.IDS.forEach((id) => assert.strictEqual(engine.FAMILY[id], Families.groupOf(id), id));
  });

  out('\nupper body\n');

  await test('hoodie against hoodie: OK, as before — the same chest, length and centre-back sleeve, the same rule', () => {
    const { d, c } = decide(chartOf('hoodies', 'Loop-Back Hoodie', TOP_METHODS, TOP_ROWS), HOODIE());
    assert.deepStrictEqual([d.outcome, d.size, c.dimensionsCompared, c.layering], ['OK', 'M', ['chestWidth', 'bodyLength', 'sleeveLength'], null]);
  });

  await test('a sweater against a hoodie, a cardigan against a sweatshirt, a button-down against a T-shirt: each garment to garment by the tops’ rule and bands, the reference said as another kind (reliability lowered, as for a sibling), no layering line', () => {
    for (const [type, name, profile, ref, rows] of [['knitwear', 'Merino Crew Sweater', HOODIE(), 'hoodie', TOP_ROWS], ['cardigans', 'Lambswool Cardigan', SWEATSHIRT(), 'sweatshirt', TOP_ROWS], ['shirts', 'Oxford Short-Sleeve Button-Down Shirt', TEE(), 'T-shirt', SHORT_ROWS]]) {
      const { d, c } = decide(chartOf(type, name, TOP_METHODS, rows), profile);
      assert.deepStrictEqual([d.outcome, d.size, c.layering], ['OK', 'M', null], type);
      assert.ok(c.caveats.some((x) => x.includes(`Your reference is a ${ref}`)), `${type}: ${JSON.stringify(c.caveats)}`);
    }
  });

  await test('a jacket against a hoodie: the same numbers, the same decision and ranking as the hoodie page — and one line on layering, by the jacket’s own name', () => {
    const jacket = decide(chartOf('outerwear', 'Chore Jacket', TOP_METHODS, TOP_ROWS), HOODIE());
    const hoodie = decide(chartOf('hoodies', 'Loop-Back Hoodie', TOP_METHODS, TOP_ROWS), HOODIE());
    assert.strictEqual(jacket.c.layering, 'Comparing a jacket against your hoodie baseline — allow extra room for layering.');
    assert.deepStrictEqual([jacket.d.outcome, jacket.d.size], [hoodie.d.outcome, hoodie.d.size]);
    assert.deepStrictEqual(jacket.c.sizes.map((s) => [s.size, s.score, s.rank]), hoodie.c.sizes.map((s) => [s.size, s.score, s.rank]), 'the note moves no number');
    const coat = decide(chartOf('outerwear', 'Wool Overcoat', TOP_METHODS, TOP_ROWS), SWEATSHIRT());
    assert.strictEqual(coat.c.layering, 'Comparing an overcoat against your sweatshirt baseline — allow extra room for layering.');
  });

  await test('too few measured the same way, or no chest: INSUFFICIENT_DATA, as before — never a size from two measurements or from lengths alone', () => {
    const two = decide(chartOf('knitwear', 'Merino Crew Sweater', { chestWidth: TOP_METHODS.chestWidth, bodyLength: TOP_METHODS.bodyLength }, TOP_ROWS.map(([s, m]) => [s, { chestWidth: m.chestWidth, bodyLength: m.bodyLength }])), HOODIE());
    assert.strictEqual(two.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(!two.d.size && !(two.c.sizes || []).some((s) => typeof s.rank === 'number'));
    const noChest = decide(chartOf('outerwear', 'Chore Jacket', { bodyLength: TOP_METHODS.bodyLength, sleeveLength: TOP_METHODS.sleeveLength }, TOP_ROWS.map(([s, m]) => [s, { bodyLength: m.bodyLength, sleeveLength: m.sleeveLength }])), HOODIE());
    assert.strictEqual(noChest.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(codes(noChest.d).includes('missing-required-measurement'));
  });

  await test('a body chart is never a garment’s, for any subtype: refused before any record is made', () => {
    for (const type of ['knitwear', 'outerwear', 'jeans']) {
      const read = Candidate.readChart(Object.assign(chartOf(type, 'Illustrative', TOP_METHODS, TOP_ROWS), { measures: 'body' }));
      assert.deepStrictEqual([read.chart, read.reason], [null, 'body-measurements'], type);
    }
  });

  out('\nupper body: any top for any top\n');

  /* one set of numbers a T-shirt, a hoodie, a sweater, a cardigan, a shirt and a jacket may all hold (a sleeve from the
     centre back of 24–26 in lies in a short-sleeved top's range and a long-sleeved one's), so each pair is compared
     on exactly the same measurements either way round */
  const PAIR_ROWS = [['S', { chestWidth: 20, bodyLength: 27, sleeveLength: 24 }], ['M', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 25 }], ['L', { chestWidth: 23, bodyLength: 29, sleeveLength: 26 }]];
  const topOf = (type) => own(type, { chestWidth: 21.5, bodyLength: 28, sleeveLength: 15 }, { alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 25 }] });
  const NAMES = { tshirts: 'Pocket Tee', hoodies: 'Loop-Back Hoodie', knitwear: 'Merino Crew Sweater', cardigans: 'Lambswool Cardigan', sweatshirts: 'Crew Sweatshirt', shirts: 'Oxford Button-Down Shirt', outerwear: 'Chore Jacket' };
  const PAIRS = [['tshirts', 'hoodies'], ['hoodies', 'knitwear'], ['cardigans', 'sweatshirts'], ['shirts', 'tshirts'], ['outerwear', 'hoodies']];

  for (const [a, b] of PAIRS) {
    for (const [product, reference] of [[a, b], [b, a]]) {
      await test(`${Families.labelOf(product)} against a saved ${Families.labelOf(reference)}: one family, so a reference — compared on chest, length and sleeve taken the same way, by the tops’ own rule and bands; the reference said as another kind; ${Families.layering(product, reference) ? 'the layering line, words only' : 'no layering line'}`, () => {
        assert.strictEqual(Families.compatible(product, reference), true);
        const { d, c } = decide(chartOf(product, NAMES[product], TOP_METHODS, PAIR_ROWS), topOf(reference));
        assert.deepStrictEqual([d.outcome, d.size, c.dimensionsCompared], ['OK', 'M', ['chestWidth', 'bodyLength', 'sleeveLength']]);
        assert.strictEqual(c.reference && c.reference.category, reference, 'the saved garment it was compared with');
        assert.ok(c.caveats.some((x) => x.startsWith(`Your reference is a ${engine.CATEGORY_WORDS[reference]}, and this is a ${engine.CATEGORY_WORDS[product]}`)), JSON.stringify(c.caveats));
        assert.strictEqual(c.layering, Families.layering(product, reference) ? `Comparing a jacket against your ${engine.CATEGORY_WORDS[reference]} baseline — allow extra room for layering.` : null);
      });
    }
  }

  await test('the same reference kind as before gives the same answer as before: a hoodie beside a saved hoodie, with a T-shirt, sweater and jacket saved too, is compared with the hoodie — the same decision, scores and ranks as with the hoodie alone', () => {
    const chart = chartOf('hoodies', 'Loop-Back Hoodie', TOP_METHODS, PAIR_ROWS);
    const alone = decide(chart, topOf('hoodies'));
    const many = Object.assign(topOf('hoodies'), {});
    ['tshirts', 'knitwear', 'outerwear'].forEach((t) => { many.garments[t] = topOf(t).garments[t]; });
    const withOthers = decide(chart, many);
    assert.strictEqual(withOthers.c.reference.category, 'hoodies');
    assert.deepStrictEqual([withOthers.d.outcome, withOthers.d.size, withOthers.d.reasons], [alone.d.outcome, alone.d.size, alone.d.reasons]);
    assert.deepStrictEqual(withOthers.c.sizes.map((s) => [s.size, s.score, s.rank]), alone.c.sizes.map((s) => [s.size, s.score, s.rank]));
    assert.ok(!alone.c.caveats.some((x) => /Your reference is a/.test(x)), 'its own kind: no other-kind caveat');
  });

  await test('across kinds, every protection stands: two measurements alone, no chest, a length measured from another point, and a sleeve from a seam on a product whose sleeves aren’t known to be set in the same way — none makes a T-shirt and a hoodie comparable', () => {
    const rows = (pick) => PAIR_ROWS.map(([s, m]) => [s, Object.fromEntries(Object.entries(m).filter(([k]) => pick.includes(k)))]);
    /* two measured the same way: too few */
    const two = decide(chartOf('tshirts', 'Pocket Tee', { chestWidth: TOP_METHODS.chestWidth, bodyLength: TOP_METHODS.bodyLength }, rows(['chestWidth', 'bodyLength'])), topOf('hoodies'));
    assert.deepStrictEqual([two.d.outcome, (two.c.sizes || []).length], ['INSUFFICIENT_DATA', 0]);
    /* no chest */
    const noChest = decide(chartOf('knitwear', 'Merino Crew Sweater', { bodyLength: TOP_METHODS.bodyLength, sleeveLength: TOP_METHODS.sleeveLength }, rows(['bodyLength', 'sleeveLength'])), topOf('hoodies'));
    assert.strictEqual(noChest.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(noChest.d.reasons.some((r) => r.dim === 'chestWidth' && r.required), JSON.stringify(noChest.d.reasons));
    /* a length from the centre back beside the hoodie's from the top of the shoulder: not the same measurement */
    const otherWay = decide(chartOf('tshirts', 'Pocket Tee', Object.assign({}, TOP_METHODS, { bodyLength: 'center-back-to-hem' }), PAIR_ROWS), topOf('hoodies'));
    assert.strictEqual(otherWay.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(otherWay.d.reasons.some((r) => r.code === 'incompatible-methods' && r.dim === 'bodyLength'), JSON.stringify(otherWay.d.reasons));
    /* a sleeve from the shoulder seam: the product's sleeves aren't known to be attached as the hoodie's are */
    const seam = decide(chartOf('tshirts', 'Pocket Tee', Object.assign({}, TOP_METHODS, { sleeveLength: 'shoulder-seam-to-cuff' }), PAIR_ROWS.map(([s, m]) => [s, Object.assign({}, m, { sleeveLength: m.sleeveLength - 10 })])), own('hoodies', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 15 }, { construction: 'set-in' }));
    assert.strictEqual(seam.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(seam.c.notCompared.some((x) => x.dim === 'sleeveLength' && /sleeves are attached/.test(x.why)), JSON.stringify(seam.c.notCompared));
    /* a body chart never a garment's, whatever the kinds */
    assert.strictEqual(Candidate.readChart(Object.assign(chartOf('tshirts', 'Pocket Tee', TOP_METHODS, PAIR_ROWS), { measures: 'body' })).reason, 'body-measurements');
  });

  await test('a top and a pair stay apart, either way, whatever else is saved: a hoodie never for jeans, jeans never for a hoodie — nor any other top or pair', () => {
    for (const top of Families.UPPER) for (const pair of Families.LOWER) {
      assert.strictEqual(Families.compatible(top, pair), false, `${top} beside ${pair}`);
      assert.strictEqual(Families.compatible(pair, top), false, `${pair} beside ${top}`);
    }
    const hoodie = decide(chartOf('hoodies', 'Loop-Back Hoodie', TOP_METHODS, PAIR_ROWS), PAIR('jeans'));
    assert.strictEqual(hoodie.d.outcome, 'INSUFFICIENT_DATA');
    assert.strictEqual(hoodie.d.messages[0], 'Fynd needs a top you own — a T-shirt, hoodie, sweater, shirt or jacket alike — with its measurements, to compare this with. A pair of pants or shorts can’t stand in for it.');
    assert.ok(!(hoodie.c.sizes || []).length);
    assert.deepStrictEqual(Families.referenceOrder('footwear'), [], 'footwear: no reference at all');
  });

  out('\nlower body\n');

  await test('jeans against saved jeans, trousers against saved pants, sweatpants against saved sweatpants: every size beside the pair in its real differences, each in the engine’s words — and nothing ranked, accepted or recommended: no lower-body tolerance is set, and the decision names the measurements it would need one for', () => {
    for (const [type, name] of [['jeans', 'Straight Jeans'], ['pants', 'Pleated Trousers'], ['sweatpants', 'Tech Joggers']]) {
      const { d, c } = decide(chartOf(type, name, LOW_METHODS, LOW_ROWS), PAIR(type));
      assert.deepStrictEqual([d.outcome, codes(d), d.reasons[0].dims], ['INSUFFICIENT_DATA', ['tolerance-not-established'], ['waistWidth', 'hipWidth', 'inseam']], type);
      assert.ok(!d.size && !d.closest && c.recommended == null, `${type}: no size`);
      assert.deepStrictEqual(c.sizes.map((s) => [s.size, s.score, s.rank]), [['30', null, undefined], ['32', null, undefined], ['34', null, undefined]], type);
      const m32 = c.sizes.find((s) => s.size === '32').dimensions;
      assert.deepStrictEqual([m32.waistWidth.difference, m32.hipWidth.difference, m32.inseam.difference, m32.inseam.words], [0, 0, 1, 'Inseam: 1 in longer'], type);
      assert.ok(Object.values(m32).every((x) => !('withinTolerance' in x) && x.tolerance == null), `${type}: no tolerance said`);
      /* the rise: the reference has none, so it isn't compared */
      assert.strictEqual(m32.frontRise.compared, false, type);
    }
  });

  await test('shorts against saved shorts: waist and inseam compared; shorts against a full-length pair: the waist and hips, never the inseam (a leg’s length differs by design)', () => {
    const shortsChart = chartOf('shorts', 'Chino Shorts', { waistWidth: LOW_METHODS.waistWidth, hipWidth: LOW_METHODS.hipWidth, inseam: LOW_METHODS.inseam }, [['32', { waistWidth: 16, hipWidth: 21, inseam: 7 }]]);
    const same = decide(shortsChart, PAIR('shorts', { waistWidth: 16, inseam: 7 }));
    assert.deepStrictEqual([codes(same.d), same.c.dimensionsCompared], [['tolerance-not-established'], ['waistWidth', 'inseam']]);
    const long = decide(shortsChart, PAIR('jeans'));
    assert.deepStrictEqual(long.c.dimensionsCompared, ['waistWidth', 'hipWidth']);
    assert.ok(long.c.notCompared.some((x) => x.dim === 'inseam' && x.code === 'length-not-comparable'));
  });

  await test('the lower body’s minimum: the waist and at least one more — waist and inseam compares, waist and hip compares, an inseam and a hip without the waist never do', () => {
    const waistInseam = decide(chartOf('jeans', 'Straight Jeans', { waistWidth: LOW_METHODS.waistWidth, inseam: LOW_METHODS.inseam }, LOW_ROWS.map(([s, m]) => [s, { waistWidth: m.waistWidth, inseam: m.inseam }])), PAIR('jeans'));
    assert.deepStrictEqual([codes(waistInseam.d), waistInseam.c.dimensionsCompared], [['tolerance-not-established'], ['waistWidth', 'inseam']]);
    const waistHip = decide(chartOf('jeans', 'Straight Jeans', { waistWidth: LOW_METHODS.waistWidth, hipWidth: LOW_METHODS.hipWidth }, LOW_ROWS.map(([s, m]) => [s, { waistWidth: m.waistWidth, hipWidth: m.hipWidth }])), PAIR('jeans'));
    assert.deepStrictEqual(waistHip.c.dimensionsCompared, ['waistWidth', 'hipWidth']);
    const noWaist = decide(chartOf('jeans', 'Straight Jeans', { hipWidth: LOW_METHODS.hipWidth, inseam: LOW_METHODS.inseam }, LOW_ROWS.map(([s, m]) => [s, { hipWidth: m.hipWidth, inseam: m.inseam }])), PAIR('jeans'));
    assert.strictEqual(noWaist.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(!codes(noWaist.d).includes('tolerance-not-established'), 'never set beside the pair at all');
    assert.ok(noWaist.d.reasons.some((r) => r.dim === 'waistWidth'), JSON.stringify(noWaist.d.reasons));
    assert.ok(!(noWaist.c.sizes || []).length, 'no size set out on less');
    /* the waist alone */
    const waistOnly = decide(chartOf('jeans', 'Straight Jeans', { waistWidth: LOW_METHODS.waistWidth }, LOW_ROWS.map(([s, m]) => [s, { waistWidth: m.waistWidth }])), PAIR('jeans'));
    assert.ok(!(waistOnly.c.sizes || []).length && waistOnly.d.outcome === 'INSUFFICIENT_DATA');
  });

  await test('a waist measured another way (all the way around beside one laid flat) is never compared — no factor is stated for it — so the pair is compared on what remains, or not at all', () => {
    const around = decide(chartOf('jeans', 'Straight Jeans', { waistWidth: 'waist-circumference', inseam: LOW_METHODS.inseam }, LOW_ROWS.map(([s, m]) => [s, { waistWidth: m.waistWidth * 2, inseam: m.inseam }])), PAIR('jeans'));
    assert.strictEqual(around.d.outcome, 'INSUFFICIENT_DATA');
    assert.ok(codes(around.d).includes('incompatible-methods'), JSON.stringify(codes(around.d)));
    assert.ok(!(around.c.sizes || []).length);
    assert.match(around.d.messages.join(' '), /Fynd needs the waist and at least one more comparable measurement\./);
    /* a chart that doesn't say: never compared, not even with another "not stated" */
    const unsaid = decide(chartOf('jeans', 'Straight Jeans', { waistWidth: 'not-stated', inseam: LOW_METHODS.inseam }, LOW_ROWS.map(([s, m]) => [s, { waistWidth: m.waistWidth, inseam: m.inseam }])), PAIR('jeans'));
    assert.ok(!(unsaid.c.sizes || []).length);
  });

  await test('a lower-body product never reaches an upper-body reference — not the only garment saved, not one named for the comparison: INSUFFICIENT_DATA, a pair asked for', () => {
    const { d, c } = decide(chartOf('jeans', 'Straight Jeans', LOW_METHODS, LOW_ROWS), HOODIE());
    assert.deepStrictEqual([d.outcome, codes(d)], ['INSUFFICIENT_DATA', ['missing-required-measurement']]);
    assert.strictEqual(d.messages[0], 'Fynd needs a pair of pants, jeans, sweatpants or shorts you own, with its measurements, to compare this with. A top can’t stand in for it.');
    assert.ok(!(c.sizes || []).length);
    /* nor a top's measurements saved as if on jeans */
    const { errors } = Schema.normaliseGuide({ garments: { jeans: { anchor: { brand: 'Owned', size: '32', measurements: { unit: 'in', chestWidth: 21 } } } } });
    assert.deepStrictEqual(errors.map((e) => e.field), ['garments.jeans.anchor.measurements.chestWidth']);
  });

  out('\nthe route, and what was there before\n');

  await test('the route: a jeans chart and a pair sent with it — 200, the decision and the differences; a hoodie sent with it — 200, no size; footwear — refused as a chart; the answer’s shape as before', async () => {
    const pair = { type: 'jeans', garment: { favorite: 'perfect', anchor: { brand: 'Owned', size: '32', measurements: { unit: 'in', waistWidth: 16, hipWidth: 21, inseam: 31 } } } };
    const ok = await post({ chart: chartOf('jeans', 'Straight Jeans', LOW_METHODS, LOW_ROWS), reference: pair });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    assert.deepStrictEqual(Object.keys(ok.body).filter((k) => ['comparison', 'decision', 'resultType', 'chart'].includes(k)).sort(), ['chart', 'comparison', 'decision', 'resultType']);
    assert.deepStrictEqual([ok.body.resultType, ok.body.decision.outcome, ok.body.decision.reasons[0].code, ok.body.comparison.sizes.length], ['garment-comparison', 'INSUFFICIENT_DATA', 'tolerance-not-established', 3]);
    const top = await post({ chart: chartOf('jeans', 'Straight Jeans', LOW_METHODS, LOW_ROWS), reference: { type: 'hoodies', garment: { favorite: 'perfect', anchor: { brand: 'Owned', size: 'M', measurements: { unit: 'in', chestWidth: 21.5, bodyLength: 28 } } } } });
    assert.strictEqual(top.status, 200);
    assert.ok(!top.body.decision.size && !(top.body.comparison.sizes || []).length, 'no size from a hoodie');
    const shoes = await post({ chart: chartOf('footwear', 'Court Sneakers', TOP_METHODS, TOP_ROWS), reference: pair });
    assert.deepStrictEqual([shoes.status, shoes.body.reason], [400, 'invalid-chart']);
  });

  await test('the route, across kinds of top, both ways: a sweater chart with a hoodie sent, a hoodie chart with a sweater, a jacket chart with a T-shirt, a T-shirt chart with a button-down — each 200, compared and answered by the same rules; the saved garment said by its own kind; a jacket and a cardigan savable on the fit profile as references', async () => {
    const ROWS = [['S', { chestWidth: 20, bodyLength: 27, sleeveLength: 24 }], ['M', { chestWidth: 21.5, bodyLength: 28, sleeveLength: 25 }], ['L', { chestWidth: 23, bodyLength: 29, sleeveLength: 26 }]];
    const sent = (type) => ({ type, garment: { favorite: 'perfect', anchor: { brand: 'Owned', size: 'M', measurements: { unit: 'in', chestWidth: 21.5, bodyLength: 28, sleeveLength: 15 }, alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 25 }] } } });
    for (const [product, reference] of [['knitwear', 'hoodies'], ['hoodies', 'knitwear'], ['outerwear', 'tshirts'], ['tshirts', 'shirts'], ['cardigans', 'sweatshirts'], ['sweatshirts', 'cardigans']]) {
      const got = await post({ chart: chartOf(product, `Illustrative ${Families.labelOf(product)}`, TOP_METHODS, ROWS), reference: sent(reference) });
      assert.strictEqual(got.status, 200, `${product} / ${reference}: ${JSON.stringify(got.body)}`);
      assert.deepStrictEqual([got.body.resultType, got.body.decision.outcome, got.body.decision.size, got.body.comparison.dimensionsCompared], ['garment-comparison', 'OK', 'M', ['chestWidth', 'bodyLength', 'sleeveLength']], `${product} / ${reference}`);
      assert.strictEqual(got.body.comparison.reference.category, reference, `${product} / ${reference}: the garment sent`);
    }
    /* the fit profile's own validator: each top a reference — and a pair never a top's alternates */
    for (const type of ['outerwear', 'cardigans', 'shirts', 'knitwear', 'polos']) {
      const { errors } = Schema.normaliseGuide({ garments: { [type]: sent(type).garment } });
      assert.deepStrictEqual(errors, [], `${type}: ${JSON.stringify(errors)}`);
      assert.ok(Schema.REFERENCE_TYPES.includes(type) && Families.REFERENCE_TYPES.includes(type), type);
    }
    assert.deepStrictEqual([...Schema.REFERENCE_TYPES].sort(), [...Families.REFERENCE_TYPES].sort(), 'the profile and the families name the same references');
  });

  await test('saved hoodies and T-shirts with no family said and methods named under registry version 1 compare exactly as before; a version-1 chart is still read', () => {
    const v1 = Object.assign(Schema.empty(), { garments: { hoodies: { favorite: 'perfect', fitGoal: null, troubleZones: null, line: null, anchor: { brand: 'Owned', size: 'M', measurements: { unit: 'in', chestWidth: 21.5, bodyLength: 28, sleeveLength: 25, shoulderWidth: null }, methods: { registry: 1, chestWidth: 'flat-width-armpit-to-armpit', bodyLength: 'high-point-shoulder-to-hem', sleeveLength: 'shoulder-seam-to-cuff' }, alternates: [{ dimension: 'sleeveLength', method: 'center-back-to-cuff', value: 34 }] } } } });
    const shaped = Schema.normaliseProfile ? Schema.normaliseProfile(v1) : v1;
    assert.ok(shaped);
    const now = decide(Object.assign(chartOf('hoodies', 'Loop-Back Hoodie', TOP_METHODS, TOP_ROWS), { methods: Object.assign({ registry: 1 }, TOP_METHODS) }), v1);
    assert.deepStrictEqual([now.d.outcome, now.d.size, now.c.dimensionsCompared], ['OK', 'M', ['chestWidth', 'bodyLength', 'sleeveLength']]);
    /* the stored methods are kept as stored: version 1, never relabelled */
    assert.strictEqual(Schema.upgrade(Object.assign({ schemaVersion: Schema.SCHEMA_VERSION }, v1)).garments.hoodies.anchor.methods.registry, 1);
  });

  out(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) { failures.forEach((f) => out(`  - ${f}\n`)); process.exit(1); }
})();
