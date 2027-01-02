#!/usr/bin/env node
/* =========================================================
   Fynd — the preliminary estimate from store charts nobody has checked
   (api/_sizing/preliminary.js, api/_sizing/size-check.js), and one size
   checked (`targetSize`), on POST /api/size-recommendation
   Offline, no key:
     node scripts/test-preliminary.js

   These tests prove:
     - approved records (in this process's memory only,
       fixtures/as-checked.js) answer exactly as before, with nothing added
     - unapproved ones never give a decision of OK; what their charts say is
       a separate object, labelled, and never called verified
     - what may be read: both records eligible, the exact product by its
       link, the exact size on its label, at least three measurements with
       the chest, the same methods; never crowdsourced, shopper-submitted or
       incomplete data, and never a body chart against a garment chart
     - targetSize gives the server's own figures for exactly that label
     - approvals, evidence and records are as committed, and no request or
       other code can reach unapproved data
   Real records, as they stand, unless a test says it edits a copy. The
   charts are Fynd's stored copies: nothing here checks them against a store.
   ========================================================= */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.AUTH_SECRET = 'preliminary-test-secret-of-sufficient-length';
global.fetch = async (url) => { throw new Error(`unexpected outbound request to ${url}`); };

const Schema = require('../assets/fit-profile-schema.js');
const sizingSchema = require('../api/_sizing/schema');
const sizing = require('../api/_sizing/records');
const engine = require('../api/_sizing/engine');
const methods = require('../api/_sizing/methods');
const decision = require('../api/_sizing/decision');
const estimates = require('../api/_sizing/estimate');
const preliminary = require('../api/_sizing/preliminary');
const sizeCheck = require('../api/_sizing/size-check');
const store = require('../api/_store');
const users = require('../api/_users');
const auth = require('../api/_auth');
const fitProfiles = require('../api/_fit-profile');
const endpoint = require('../api/size-recommendation');
const authEndpoint = require('../api/auth');
const { asChecked, UQ_PAIR } = require('./fixtures/as-checked');

const out = (text) => process.stdout.write(text);
['log', 'warn', 'error'].forEach((level) => {
  const original = console[level];
  console[level] = (...args) => { if (process.env.SHOW_LOGS) original(...args); };
});
let passed = 0;
const failures = [];
async function test(name, fn) {
  store.reset();
  try { await fn(); passed += 1; out(`  ok    ${name}\n`); } catch (err) {
    failures.push(name);
    out(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 8).join('\n        ')}\n`);
  }
}

const UQ_HOODIE = 'uniqlo-e475378-sweat-pullover-hoodie-us';
const UQ_SWEAT = 'uniqlo-e475377-sweatshirt-us';
const UQ_OVERSIZED = 'uniqlo-e471808-sweat-oversized-pullover-hoodie-us';
const UQ_TEE = 'uniqlo-e455365-supima-cotton-tshirt-us';
const NIKE = 'nike-fn3859-club-pullover-fleece-hoodie-us';
const NIKE_CREW = 'nike-fn3886-club-fleece-crew-us';
const CARHARTT = 'carhartt-k121-loose-fit-midweight-hoodie-us';
const ZARA = 'zara-00761350-basic-relaxed-fit-hoodie-us';
const ZARA_HEAVY = 'zara-00761810-basic-heavyweight-hoodie-us';
const LABEL = 'Based on unchecked store charts';
const STATUS = 'UNVERIFIED_PRELIMINARY';

const codes = (list) => (list || []).map((r) => r.code);
const clone = (v) => JSON.parse(JSON.stringify(v));
/* a garment owned, known by its product and label */
const owned = (id, size, extra) => {
  const r = sizing.byId(id);
  return Object.assign({ favorite: 'perfect', line: null, fitGoal: null, anchor: { brand: r.brand, size, product: { url: r.product.url } } }, extra || {});
};
/* the preliminary answer for two records, as the endpoint makes it */
function early(id, size, target, opts) {
  const o = opts || {};
  const type = o.type || sizing.byId(id).category;
  const t = sizing.byId(target);
  const garment = o.garment || owned(id, size);
  const answer = estimates.estimateFor(garment, type, t, id);
  return preliminary.preliminaryFor(garment, type, t, answer, { recordId: id, unit: o.unit, targetSize: sizeCheck.read(t, o.targetSize) });
}
/* the catalogue with some records edited (copies), for one callback */
function edited(changes, fn) {
  return sizing.withCollection(sizing.all().map((r) => {
    if (!changes[r.id]) return r;
    const copy = clone(r);
    changes[r.id](copy);
    return copy;
  }), fn);
}

/* ---------- requests ---------- */
function makeRes() {
  return {
    statusCode: 200, headers: {}, payload: null,
    setHeader(n, v) { this.headers[n.toLowerCase()] = v; },
    getHeader(n) { return this.headers[String(n).toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.payload = p; return this; },
    end() { return this; }
  };
}
async function call(handler, o) {
  const res = makeRes();
  const jar = o.jar || {};
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
  const csrf = jar.fynd_session ? { 'x-fynd-csrf': auth.csrfTokenFor(jar.fynd_session) } : {};
  await handler({ method: 'POST', url: o.url || '/api/x', query: o.query, body: o.body, headers: Object.assign({ host: 'fynd.test' }, cookie ? { cookie } : {}, csrf), socket: { remoteAddress: '203.0.113.21' }, on() { return this; } }, res);
  const next = Object.assign({}, jar);
  [].concat(res.getHeader('Set-Cookie') || []).forEach((line) => {
    const [pair] = String(line).split(';');
    const at = pair.indexOf('=');
    next[pair.slice(0, at).trim()] = decodeURIComponent(pair.slice(at + 1).trim());
  });
  return { status: res.statusCode, body: clone(res.payload), jar: next };
}
const post = (mode, product, body, query, jar) => call(endpoint, { query: Object.assign({ product, [mode]: '1' }, query || {}), url: `/api/size-recommendation?product=${product}&${mode}=1`, body, jar });
const reference = (id, size, extra) => ({ type: sizing.byId(id).category, garment: owned(id, size, extra) });

/* nothing in a preliminary answer may read as a verified one */
function neverVerified(p) {
  assert.strictEqual(p.verificationStatus, STATUS);
  assert.strictEqual(p.label, LABEL);
  assert.ok(p.disclaimer.startsWith('This isn’t a verified match.'), p.disclaimer);
  assert.ok(!('outcome' in p) && !('size' in p) && !('recommended' in p), 'no field a decision has');
  const all = JSON.stringify(p);
  assert.ok(!/"OK"/.test(all), 'never OK');
  assert.ok(!/Verified Fit Match|Verified Recommended|"VERIFIED"/.test(all));
  if (p.sizeCheck) assert.deepStrictEqual([p.sizeCheck.verificationStatus, p.sizeCheck.label], [STATUS, LABEL], 'the size check carries the same label');
}

(async () => {
  out('Preliminary estimate from unchecked store charts\n\n');

  /* ---------- verified answers, unchanged ---------- */

  await test('1  approved records: the same verified decisions, byte for byte, and no preliminary beside them', () => asChecked([...UQ_PAIR, NIKE, CARHARTT], async () => {
    /* garment against garment */
    const ref = { type: 'hoodies', garment: owned(UQ_HOODIE, 'M') };
    const profile = Object.assign(Schema.empty(), { garments: { hoodies: ref.garment } });
    const d = decision.decide(profile, sizing.byId(UQ_SWEAT), { via: 'compare' });
    const got = await post('compare', UQ_SWEAT, { reference: ref });
    assert.deepStrictEqual([got.status, got.body.decision.outcome, got.body.decision.size, got.body.resultType], [200, 'OK', d.size, 'garment-comparison']);
    assert.deepStrictEqual(Object.keys(got.body).sort(), ['comparison', 'decision', 'resultType']);
    /* a body-size estimate */
    const est = await post('estimate', CARHARTT, { reference: reference(NIKE, 'M'), ownedRecordId: NIKE });
    assert.deepStrictEqual(est.body, clone(estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE)));
    assert.strictEqual(est.body.decision.outcome, 'OK');
    assert.ok(!('preliminary' in est.body));
    assert.strictEqual(early(NIKE, 'M', CARHARTT), null);
  }));

  await test('1  a verified NO_MATCH, or a verified refusal of two approved records, is never answered with a preliminary size', () => asChecked([NIKE, CARHARTT, ZARA], () => {
    const a = estimates.estimateFor(owned(NIKE, 'S', { fitGoal: 'true-to-size' }), 'hoodies', sizing.byId(ZARA), NIKE);
    assert.strictEqual(a.decision.outcome, 'NO_MATCH');
    assert.strictEqual(preliminary.preliminaryFor(owned(NIKE, 'S'), 'hoodies', sizing.byId(ZARA), a, { recordId: NIKE }), null);
    /* even with a record unapproved, a decision of NO_MATCH or OK stands alone */
    ['NO_MATCH', 'OK'].forEach((outcome) => assert.strictEqual(preliminary.preliminaryFor(owned(UQ_OVERSIZED, 'M'), 'hoodies', sizing.byId(UQ_HOODIE), { decision: { outcome } }, {}), null, outcome));
    assert.strictEqual(early(ZARA, 'M', CARHARTT), null, 'refused for its missing body chart, not for approval');
  }));

  /* ---------- the preliminary answer ---------- */

  await test('2, 4  two unapproved records, both eligible: UNIQLO’s oversized hoodie M against its pullover hoodie gives a separate, labelled garment-to-garment estimate', () => {
    assert.deepStrictEqual(sizingSchema.APPROVALS, [], 'nothing is approved');
    const p = early(UQ_OVERSIZED, 'M', UQ_HOODIE);
    neverVerified(p);
    assert.deepStrictEqual([p.status, p.comparisonType, p.estimatedSize, p.closest], ['estimate', 'garment-to-garment', 'L', null]);
    assert.strictEqual(p.summary, 'UNIQLO Size L is the closest eligible chart comparison to your UNIQLO Sweat Oversized Pullover Hoodie, Size M.');
    assert.deepStrictEqual(p.dimensionsCompared, ['chestWidth', 'bodyLength', 'sleeveLength']);
    /* both products and both charts, by their own sources, said to be unchecked */
    [[p.reference, UQ_OVERSIZED, 'M'], [p.target, UQ_HOODIE, null]].forEach(([s, id, size]) => {
      const r = sizing.byId(id);
      assert.deepStrictEqual([s.id, s.url, s.size, s.verified, s.chart.measures, s.chart.source, s.chart.unit], [id, r.product.url, size, false, 'finished-garment', r.charts.garment.source, r.units]);
    });
    assert.ok(p.limitations.some((t) => /transcribed from UNIQLO’s official size guide/.test(t)), 'how the numbers reached Fynd');
    assert.ok(p.limitations.filter((t) => /Nobody has checked it since/.test(t)).length === 2);
  });

  await test('2  the ranking, the bands and the size are the existing engine’s and decision’s: the same size the same two records give once approved', () => {
    [[UQ_OVERSIZED, 'M', UQ_HOODIE], [UQ_OVERSIZED, 'S', UQ_SWEAT], [UQ_HOODIE, 'M', UQ_SWEAT], [UQ_HOODIE, 'L', UQ_OVERSIZED], [UQ_HOODIE, 'XXS', UQ_OVERSIZED], [UQ_HOODIE, '3XL', UQ_OVERSIZED]].forEach(([a, size, b]) => {
      const p = early(a, size, b);
      const d = asChecked([a, b], () => decision.decide(Object.assign(Schema.empty(), { garments: { [sizing.byId(a).category]: owned(a, size) } }), sizing.byId(b), { via: 'compare' }));
      const want = { OK: 'estimate', NO_MATCH: 'no-match' }[d.outcome];
      assert.deepStrictEqual([p.status, p.estimatedSize, p.closest], [want, d.size, d.closest], `${a} ${size} → ${b}`);
    });
  });

  await test('3  unapproved records never give an ordinary OK: the decision beside every preliminary answer is as it was, missing or INSUFFICIENT_DATA', async () => {
    let estimated = 0;
    for (const o of sizing.all()) {
      for (const t of sizing.all()) {
        store.reset();
        const size = o.sizes[Math.floor(o.sizes.length / 2)];
        const got = await post('estimate', t.id, { reference: reference(o.id, size), ownedRecordId: o.id });
        assert.strictEqual(got.status, 200);
        const at = `${o.id} → ${t.id}`;
        assert.ok(got.body.decision === null || got.body.decision.outcome === 'INSUFFICIENT_DATA', at);
        assert.deepStrictEqual({ estimate: got.body.estimate, decision: got.body.decision, recommendation: got.body.recommendation, resultType: got.body.resultType },
          clone(estimates.estimateFor(owned(o.id, size), o.category, t, o.id)), `${at}: the verified half is untouched`);
        neverVerified(got.body.preliminary);
        if (got.body.preliminary.estimatedSize) estimated += 1;
        const cmp = await post('compare', t.id, { reference: reference(o.id, size) });
        assert.deepStrictEqual([cmp.body.decision.outcome, cmp.body.decision.size], ['INSUFFICIENT_DATA', null], `${at}: compare=1 too`);
      }
    }
    assert.ok(estimated > 0, 'some pairs do give an estimate');
  });

  await test('3  isVerified, measurementStatus and the default engine are unchanged: an eligible record is still "unverified" and still refused', () => {
    sizing.all().forEach((r) => {
      assert.strictEqual(sizingSchema.isVerified(r), false);
      assert.strictEqual(sizingSchema.preliminaryRecord(r).eligible, true, r.id);
      Object.keys((r.charts.garment || { dimensions: {} }).dimensions).forEach((d) => assert.strictEqual(sizingSchema.measurementStatus(r, d), 'unverified'));
    });
    const profile = Object.assign(Schema.empty(), { garments: { hoodies: owned(UQ_HOODIE, 'M') } });
    assert.strictEqual(engine.compare(profile, sizing.byId(UQ_SWEAT)).missing[0].code, 'unverified-data');
    assert.strictEqual(engine.recommend(profile, sizing.byId(UQ_SWEAT)).missing[0].code, 'unverified-data');
  });

  await test('no size inside the limits: "no-match", the closest named only as explanation — and its sizes can still be checked', () => {
    const p = early(UQ_HOODIE, 'XXS', UQ_OVERSIZED);
    neverVerified(p);
    assert.deepStrictEqual([p.status, p.estimatedSize, p.alternative, p.closest, p.summary], ['no-match', null, null, 'XXS', null]);
    assert.deepStrictEqual(codes(p.reasons), ['measurement-outside-acceptable-range']);
    assert.deepStrictEqual([p.sizeCheck.size, p.sizeCheck.isEstimate, p.sizeCheck.meetsCriteria], ['XXS', false, false]);
    assert.deepStrictEqual(p.sizes, sizing.byId(UQ_OVERSIZED).sizes);
    assert.strictEqual(early(UQ_HOODIE, 'XXS', UQ_OVERSIZED, { targetSize: 'XS' }).sizeCheck.status, 'compared');
  });

  await test('one side approved, the other not: still preliminary, and says whose chart is unchecked', () => asChecked([UQ_HOODIE], () => {
    const p = early(UQ_OVERSIZED, 'M', UQ_HOODIE);
    neverVerified(p);
    assert.deepStrictEqual([p.status, p.reference.verified, p.target.verified], ['estimate', false, true]);
    assert.match(p.disclaimer, /for your garment yet/);
  }));

  /* ---------- eligibility ---------- */

  await test('4, 9  either record incomplete: no estimate — no unit, measurement type, method, method source or chart source, on either side', () => {
    const breaks = {
      unit: (r) => { delete r.units; },
      'measurement type': (r) => { delete r.charts.garment.measures; },
      method: (r) => { delete r.charts.garment.dimensions.chestWidth.method; },
      'method source': (r) => { delete r.charts.garment.dimensions.chestWidth.methodSource; },
      'chart source': (r) => { delete r.charts.garment.source; },
      'an unofficial source': (r) => { r.charts.garment.source = 'https://sizes.example.test/uniqlo'; }
    };
    Object.entries(breaks).forEach(([what, change]) => [UQ_OVERSIZED, UQ_HOODIE].forEach((id) => edited({ [id]: change }, () => {
      const p = early(UQ_OVERSIZED, 'M', UQ_HOODIE);
      neverVerified(p);
      assert.deepStrictEqual([p.status, p.estimatedSize, codes(p.reasons), p.dimensionsCompared, p.sizes], ['unavailable', null, ['ineligible-record'], [], []], `${what}, ${id}`);
      assert.deepStrictEqual(p.sizeCheck, null, what);
    })));
  });

  await test('9  a chest whose method the brand doesn’t state, or that a reviewer marked unverified, is never compared', () => {
    [(r) => { r.charts.garment.dimensions.chestWidth.method = 'not-stated'; delete r.charts.garment.dimensions.chestWidth.derivedCircumference; },
      (r) => { r.charts.garment.dimensions.chestWidth.status = 'unverified'; }].forEach((change) => [UQ_OVERSIZED, UQ_HOODIE].forEach((id) => edited({ [id]: change }, () => {
      const p = early(UQ_OVERSIZED, 'M', UQ_HOODIE);
      assert.deepStrictEqual([p.status, p.estimatedSize, codes(p.reasons)], ['unavailable', null, ['too-few-dimensions']], id);
      assert.ok(p.notCompared.some((x) => x.dim === 'chestWidth'));
    })));
  });

  await test('8  crowdsourced charts, crowdsourced measurements and charts captured from a shopper’s browser are never read', () => {
    const crowd = (r) => { Object.assign(r.charts.garment, { origin: 'crowdsourced', measuredBy: 'shoppers', measuredAt: '2026-10-01' }); };
    edited({ [UQ_HOODIE]: crowd }, () => assert.deepStrictEqual(codes(early(UQ_OVERSIZED, 'M', UQ_HOODIE).reasons), ['crowdsourced-data']));
    edited({ [UQ_OVERSIZED]: crowd }, () => assert.strictEqual(early(UQ_OVERSIZED, 'M', UQ_HOODIE).estimatedSize, null));
    edited({ [UQ_HOODIE]: (r) => { r.charts.garment.dimensions.chestWidth.status = 'crowdsourced'; } }, () => assert.strictEqual(early(UQ_OVERSIZED, 'M', UQ_HOODIE).estimatedSize, null));
    [UQ_OVERSIZED, UQ_HOODIE].forEach((id) => edited({ [id]: (r) => { r.capture = { how: 'browser-extension', by: 'a shopper', at: '2026-10-01' }; } }, () => {
      assert.deepStrictEqual(codes(early(UQ_OVERSIZED, 'M', UQ_HOODIE).reasons), ['ineligible-record'], id);
    }));
  });

  await test('8  a garment with the shopper’s own measurements gives none, and none of them is ever read', () => {
    const own = owned(UQ_OVERSIZED, 'M');
    own.anchor.measurements = { unit: 'in', chestWidth: 24, bodyLength: 28, sleeveLength: 25 };
    const p = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { garment: own });
    assert.deepStrictEqual([p.status, codes(p.reasons)], ['unavailable', ['measured-reference']]);
  });

  /* ---------- exact product, exact size ---------- */

  await test('5  the exact product by its own link, in exactly the size on its label; never a brand, a name or a near label', () => {
    const target = sizing.byId(UQ_HOODIE);
    const run = (garment, recordId) => preliminary.preliminaryFor(garment, 'hoodies', target, estimates.estimateFor(garment, 'hoodies', target, recordId), { recordId });
    const g = (anchor) => ({ favorite: 'perfect', anchor });
    assert.deepStrictEqual(codes(run(g({ brand: 'UNIQLO', size: 'M' })).reasons), ['no-product-link']);
    assert.deepStrictEqual(codes(run(g({ brand: 'UNIQLO', size: 'M', product: { name: 'Sweat Oversized Pullover Hoodie' } })).reasons), ['no-product-link'], 'a name alone');
    const other = run(g({ brand: 'UNIQLO', size: 'M', product: { url: 'https://www.uniqlo.com/us/en/products/E000001-000/00' } }));
    assert.deepStrictEqual([codes(other.reasons), other.reference], [['no-record'], null], 'another product of the brand');
    /* an id is used only beside that record's own link */
    assert.deepStrictEqual(codes(run(g({ brand: 'Nike', size: 'M', product: { url: 'https://www.nike.com/t/another-hoodie-abc123' } }), NIKE).reasons), ['no-record']);
    assert.deepStrictEqual(codes(early(UQ_OVERSIZED, 'M Tall', UQ_HOODIE).reasons), ['size-not-sold']);
    assert.deepStrictEqual(codes(early(UQ_OVERSIZED, null, UQ_HOODIE).reasons), ['size-not-given']);
    /* each size of the same garment is its own reference */
    const byLabel = sizing.byId(UQ_OVERSIZED).sizes.map((s) => [s, early(UQ_OVERSIZED, s, UQ_HOODIE).reference.size]);
    byLabel.forEach(([s, used]) => assert.strictEqual(used, s));
    assert.notStrictEqual(early(UQ_OVERSIZED, 'S', UQ_HOODIE).estimatedSize, early(UQ_OVERSIZED, 'L', UQ_HOODIE).estimatedSize);
  });

  await test('6, 7  at least three measurements taken the same way, the chest among them: Zara’s two hoodies share two, Zara and UNIQLO one — none compared', () => {
    const two = early(ZARA, 'M', ZARA_HEAVY);
    assert.deepStrictEqual([two.status, two.estimatedSize, codes(two.reasons)], ['unavailable', null, ['too-few-dimensions']]);
    /* its seam measurements stay out: nobody says how the sleeves are set, and it isn't assumed */
    assert.deepStrictEqual(two.notCompared.map((x) => x.dim).sort(), ['shoulderWidth', 'sleeveLength']);
    two.notCompared.forEach((x) => assert.match(x.why, /how the sleeves are set isn't stated/));
    const mixed = early(ZARA, 'M', UQ_HOODIE);
    assert.deepStrictEqual([mixed.status, codes(mixed.reasons)], ['unavailable', ['too-few-dimensions']]);
    assert.ok(mixed.notCompared.some((x) => x.dim === 'bodyLength' && x.code === 'method-mismatch'), 'a length from the shoulder is not one from the centre back');
    /* three without the chest is not enough */
    edited({ [UQ_HOODIE]: (r) => { delete r.charts.garment.dimensions.chestWidth; r.sizes.forEach((s) => { delete r.charts.garment.sizes[s].chestWidth; }); r.construction = { sleeve: 'set-in', source: 'TEST FIXTURE' }; r.charts.garment.dimensions.shoulderWidth.method = 'broadest-part-of-shoulders'; } }, () => {
      const p = early(UQ_OVERSIZED, 'M', UQ_HOODIE);
      assert.deepStrictEqual([p.status, p.estimatedSize], ['unavailable', null]);
    });
  });

  await test('5  a T-shirt beside a hoodie, garment to garment: one family — compared by the engine’s own rules and bands (a preliminary estimate, never verified); body chart beside body chart still only within the body-chart groups; a garment said to be another kind refused', () => {
    const tee = early(UQ_TEE, 'M', UQ_HOODIE);
    assert.ok(!codes(tee.reasons).includes('family-mismatch'), JSON.stringify(codes(tee.reasons)));
    assert.strictEqual(tee.comparisonType, 'garment-to-garment');
    neverVerified(tee);
    /* a T-shirt's body chart says nothing about a hoodie's: body estimates keep their groups */
    assert.deepStrictEqual(codes(early('nike-ih1121-premium-essentials-tshirt-us', 'M', NIKE).reasons), ['family-mismatch']);
    assert.deepStrictEqual(codes(early(UQ_OVERSIZED, 'M', UQ_HOODIE, { type: 'sweatshirts' }).reasons), ['type-mismatch']);
  });

  /* ---------- body charts ---------- */

  await test('10  a body chart and a garment chart are never subtracted, either way round: no size, no difference, no class', () => {
    const refused = (a, size, b) => {
      const p = early(a, size, b, { targetSize: 'M' });
      neverVerified(p);
      assert.deepStrictEqual([p.status, p.comparisonType, p.estimatedSize, codes(p.reasons), p.dimensionsCompared], ['unavailable', null, null, ['body-vs-garment'], []], `${a} → ${b}`);
      assert.deepStrictEqual([p.sizeCheck.status, p.sizeCheck.rows], ['unavailable', []]);
    };
    [[NIKE, 'M', ZARA], [CARHARTT, 'M', ZARA], [ZARA, 'M', NIKE], [ZARA, 'M', NIKE_CREW]].forEach(([a, size, b]) => refused(a, size, b));
    /* a saved garment with no published body chart is still refused: E471808 as it stood before its Body Size
       tab was recorded. Its garment chart — 24.75 in across at M — never stands in for a body range */
    edited({ [UQ_OVERSIZED]: (r) => { delete r.charts.body; } }, () => {
      refused(UQ_OVERSIZED, 'M', NIKE_CREW);
      refused(UQ_OVERSIZED, 'M', NIKE);
      refused(NIKE, 'M', UQ_OVERSIZED);
    });
  });

  await test('11  UNIQLO’s oversized hoodie (E471808) M → Nike’s Club crew (FN3886): each brand’s own published body chart, the closest size M, always preliminary; no garment figure is read, and E471808’s garment chart is as it was', async () => {
    const UQ_PAGE = 'https://www.uniqlo.com/us/en/products/E471808-000/00';
    const uq = sizing.byId(UQ_OVERSIZED);
    const nike = sizing.byId(NIKE_CREW);
    const p = early(UQ_OVERSIZED, 'M', NIKE_CREW);
    neverVerified(p);
    assert.deepStrictEqual([p.status, p.comparisonType, p.estimatedSize, p.reasons, p.dimensionsCompared], ['estimate', 'body-to-body-chart', 'M', [], ['chest']]);
    assert.deepStrictEqual([p.reference.id, p.reference.size, p.reference.verified, p.target.id, p.target.verified], [UQ_OVERSIZED, 'M', false, NIKE_CREW, false]);
    assert.deepStrictEqual([p.reference.chart.measures, p.target.chart.measures], ['body', 'body']);
    assert.deepStrictEqual([p.reference.chart.source, p.target.chart.source], [UQ_PAGE, 'https://www.nike.com/size-fit/gender-neutral-clothing-mens-based-alpha']);
    /* each side's own published range */
    assert.deepStrictEqual(uq.charts.body.sizes.M.chest, { min: 37.75, max: 41, text: '37 ¾ - 41' });
    assert.deepStrictEqual(nike.charts.body.sizes.M.chest, { min: 37.5, max: 41, text: '37.5 - 41' });
    /* no difference, class or verdict for any size: only where one range falls in the other */
    nike.sizes.forEach((s) => {
      const q = early(UQ_OVERSIZED, 'M', NIKE_CREW, { targetSize: s });
      neverVerified(q);
      const c = q.sizeCheck;
      assert.deepStrictEqual([q.estimatedSize, c.size, c.status, c.comparisonType, c.meetsCriteria, c.isEstimate], ['M', s, 'compared', 'body-to-body-chart', null, s === 'M']);
      assert.deepStrictEqual(c.rows.map((x) => [x.dim, x.reference, x.target, x.difference, x.fitClass, x.fitWords]), [['chest', '37 ¾ - 41', nike.charts.body.sizes[s].chest.text, null, null, null]]);
    });
    /* the garment chart has no say: without it, or with another chest in it, the answer is the same one */
    edited({ [UQ_OVERSIZED]: (r) => { delete r.charts.garment; } }, () => assert.deepStrictEqual(early(UQ_OVERSIZED, 'M', NIKE_CREW), p));
    edited({ [UQ_OVERSIZED]: (r) => { r.charts.garment.sizes.M.chestWidth = { value: 30, text: '30' }; } }, () => assert.deepStrictEqual(early(UQ_OVERSIZED, 'M', NIKE_CREW), p));
    /* through the endpoint: beside the verified answer, which is never OK */
    const got = await post('estimate', NIKE_CREW, { reference: reference(UQ_OVERSIZED, 'M'), ownedRecordId: UQ_OVERSIZED });
    assert.deepStrictEqual([got.status, got.body.preliminary], [200, clone(p)]);
    assert.ok(!got.body.decision || got.body.decision.outcome === 'INSUFFICIENT_DATA', JSON.stringify(got.body.decision));
    const compared = await post('compare', NIKE_CREW, { reference: reference(UQ_OVERSIZED, 'M') });
    assert.deepStrictEqual([compared.body.decision.outcome, compared.body.decision.size], ['INSUFFICIENT_DATA', null], 'never a garment comparison');
    /* E471808's body chart, every size as its Body Size tab gives it; its garment chart exactly as supplied */
    assert.deepStrictEqual([uq.charts.body.measures, uq.charts.body.source, uq.charts.body.dimensions.chest.kind, uq.charts.body.dimensions.chest.method, Object.keys(uq.charts.body.dimensions)], ['body', UQ_PAGE, 'range', 'body-circumference', ['chest']]);
    assert.deepStrictEqual(uq.sizes.map((s) => [s, uq.charts.body.sizes[s].chest.min, uq.charts.body.sizes[s].chest.max]),
      [['XXS', 30.75, 33], ['XS', 31.5, 34.75], ['S', 34.75, 37.75], ['M', 37.75, 41], ['L', 41, 44], ['XL', 44, 47.25], ['XXL', 47.25, 50.5], ['3XL', 50.5, 53.5]]);
    assert.deepStrictEqual(uq.sizes.map((s) => ['bodyLength', 'shoulderWidth', 'chestWidth', 'sleeveLength'].map((d) => uq.charts.garment.sizes[s][d].value)),
      [[25.25, 21.5, 21.25, 32.25], [26, 22, 22.5, 32.75], [27.25, 22.75, 23.5, 33.75], [28.25, 23.25, 24.75, 34.75], [29.5, 24, 26.5, 35.75], [30.25, 24.75, 28, 36.25], [30.5, 25.5, 29.25, 36.5], [31.25, 26.5, 30.75, 37]]);
    assert.deepStrictEqual([uq.charts.garment.measures, uq.charts.garment.dimensions.chestWidth.method, uq.verification.status], ['finished-garment', 'flat-width-armpit-to-armpit', 'unverified']);
  });

  await test('10, 11  a body range is read only against a body chart: where the item also publishes its garment, that is left out — no assumed room, no "tighter" or "looser"', () => {
    const r = sizing.byId(UQ_HOODIE);
    assert.ok(r.charts.garment && r.charts.body, 'publishes both');
    const p = early(NIKE, 'M', UQ_HOODIE);
    neverVerified(p);
    assert.deepStrictEqual([p.status, p.comparisonType, p.estimatedSize, p.reference.chart.measures, p.target.chart.measures], ['estimate', 'body-to-body-chart', 'M', 'body', 'body']);
    r.sizes.forEach((s) => {
      const c = early(NIKE, 'M', UQ_HOODIE, { targetSize: s }).sizeCheck;
      assert.deepStrictEqual([c.status, c.rows.length, c.rows[0].difference, c.rows[0].fitClass, c.meetsCriteria], ['compared', 1, null, null, null]);
      assert.deepStrictEqual([c.rows[0].reference, c.rows[0].target], ['37.5 - 41', r.charts.body.sizes[s].chest.text], 'each chart’s own published text');
    });
  });

  await test('11  a body-size estimate needs the owned product’s own body chart for that size: Nike M → Carhartt does, and without it there is none', () => {
    const p = early(NIKE, 'M', CARHARTT);
    const approved = asChecked([NIKE, CARHARTT], () => estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE).decision);
    assert.deepStrictEqual([p.status, p.estimatedSize], ['estimate', approved.size], 'the existing method’s own size');
    assert.match(p.summary, /Both charts describe the body each size is for, not the garment\.$/);
    edited({ [NIKE]: (r) => { delete r.charts.body.sizes.M; delete r.bodyGuide; } }, () => assert.deepStrictEqual(codes(early(NIKE, 'M', CARHARTT).reasons), ['size-not-in-chart']));
    /* beyond the chart: no match, never its end size as a suggestion */
    edited({ [NIKE]: (r) => { r.charts.body.sizes.M.chest = { min: 70, max: 74, text: '70 - 74' }; delete r.bodyGuide; } }, () => {
      const beyond = early(NIKE, 'M', CARHARTT);
      assert.deepStrictEqual([beyond.status, beyond.estimatedSize, beyond.closest, codes(beyond.reasons)], ['no-match', null, '4XL', ['outside-size-range']]);
    });
    /* the line the shopper named must be the chart's */
    assert.deepStrictEqual(codes(early(NIKE, 'M', CARHARTT, { garment: owned(NIKE, 'M', { line: 'women' }) }).reasons), ['line-mismatch']);
  });

  /* ---------- one size checked ---------- */

  await test('12  targetSize: each size’s own figures from the server — both values, the exact signed difference, unit, method and the engine’s class', async () => {
    const a = sizing.byId(UQ_OVERSIZED).charts.garment;
    const b = sizing.byId(UQ_HOODIE).charts.garment;
    for (const size of sizing.byId(UQ_HOODIE).sizes) {
      const got = await post('estimate', UQ_HOODIE, { reference: reference(UQ_OVERSIZED, 'M'), targetSize: size });
      const p = got.body.preliminary;
      neverVerified(p);
      assert.strictEqual(p.estimatedSize, 'L', 'checking a size never changes the estimate');
      const c = p.sizeCheck;
      assert.deepStrictEqual([c.size, c.status, c.isEstimate, c.rows.map((x) => x.dim)], [size, 'compared', size === 'L', ['chestWidth', 'bodyLength', 'sleeveLength']]);
      c.rows.forEach((x) => {
        const own = a.sizes.M[x.dim].value;
        const its = b.sizes[size][x.dim].value;
        assert.deepStrictEqual([x.reference, x.target, x.difference, x.unit, x.method], [own, its, Math.round((its - own) * 100) / 100, 'in', b.dimensions[x.dim].method], `${size} ${x.dim}`);
        assert.strictEqual(x.methodWords, methods.methodWords(x.dim, x.method));
      });
      assert.match(c.note, /isn’t a recommendation/);
      assert.ok(c.notCompared.some((x) => x.dim === 'shoulderWidth'));
    }
    const xl = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { targetSize: 'XL' }).sizeCheck;
    assert.deepStrictEqual(xl.rows.map((x) => [x.differenceWords, x.fitClass]), [['1.75 in wider', 'too-loose'], ['0.5 in longer', 'about-right'], ['1.5 in longer', 'slightly-long']]);
    assert.strictEqual(xl.meetsCriteria, false);
    const s = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { targetSize: 'S' }).sizeCheck;
    assert.deepStrictEqual(s.rows.map((x) => x.differenceWords), ['2.5 in narrower', '2.75 in shorter', '1 in shorter']);
    /* the classes are the engine's own for the same two garments */
    const fit = asChecked([UQ_OVERSIZED, UQ_HOODIE], () => engine.recommend(Object.assign(Schema.empty(), { garments: { hoodies: owned(UQ_OVERSIZED, 'M') } }), sizing.byId(UQ_HOODIE)).fitBySize.find((f) => f.size === 'XL'));
    xl.rows.forEach((x) => assert.strictEqual(x.fitClass, fit.dimensions[x.dim].class));
  });

  await test('12, 14  in centimetres when asked: the same size, the same classes, the differences converted by the server', () => {
    const inch = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { targetSize: 'XL' });
    const cm = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { targetSize: 'XL', unit: 'cm' });
    assert.strictEqual(cm.estimatedSize, inch.estimatedSize);
    cm.sizeCheck.rows.forEach((x, i) => {
      assert.strictEqual(x.unit, 'cm');
      assert.ok(Math.abs(x.difference - inch.sizeCheck.rows[i].difference * 2.54) < 0.011, x.dim);
      assert.strictEqual(x.fitClass, inch.sizeCheck.rows[i].fitClass);
    });
  });

  await test('12  targetSize on verified answers: the same figures, as `sizeCheck` beside an unchanged comparison or estimate', () => asChecked([UQ_HOODIE, UQ_SWEAT, NIKE, CARHARTT], async () => {
    const ref = { reference: reference(UQ_HOODIE, 'M') };
    const plain = (await post('compare', UQ_SWEAT, ref)).body;
    const { sizeCheck: c, ...rest } = (await post('compare', UQ_SWEAT, Object.assign({ targetSize: 'L' }, ref))).body;
    assert.deepStrictEqual(rest, plain, 'nothing else changes');
    const row = plain.comparison.sizes.find((s) => s.size === 'L');
    assert.deepStrictEqual([c.size, c.status, 'label' in c], ['L', 'compared', false]);
    c.rows.forEach((x) => assert.strictEqual(x.difference, row.dimensions[x.dim].difference));
    const est = (await post('estimate', CARHARTT, { reference: reference(NIKE, 'M'), ownedRecordId: NIKE, targetSize: 'L' })).body;
    assert.ok(!('preliminary' in est));
    assert.deepStrictEqual([est.decision.outcome, est.sizeCheck.size, est.sizeCheck.rows[0].target], ['OK', 'L', '44']);
  }));

  await test('13, 14  a size the product doesn’t have, anything that isn’t a label, and a Tall size from the body-size guide are three different answers; none is read as another size', async () => {
    const ask = (product, targetSize, id) => post('estimate', product, { reference: reference(id || UQ_OVERSIZED, 'M'), ownedRecordId: id, targetSize });
    for (const bad of ['XXXXL', 'm', ' M', 'L Tall', '2XL']) {
      const got = await ask(UQ_HOODIE, bad);
      assert.deepStrictEqual([got.status, got.body.reason, got.body.sizes], [400, 'unknown-target-size', sizing.byId(UQ_HOODIE).sizes], JSON.stringify(bad));
    }
    for (const bad of ['', '   ', 5, {}, ['M'], true, 'M'.repeat(41)]) {
      const got = await ask(UQ_HOODIE, bad);
      assert.deepStrictEqual([got.status, got.body.reason], [400, 'invalid-target-size'], JSON.stringify(bad));
    }
    const guide = sizing.byId(NIKE).bodyGuide.sizes;
    assert.ok(guide.includes('L Tall') && !sizing.byId(NIKE).sizes.includes('L Tall'));
    const tall = await ask(NIKE, 'L Tall', UQ_HOODIE);
    assert.strictEqual(tall.status, 200);
    const c = tall.body.preliminary.sizeCheck;
    assert.deepStrictEqual([c.size, c.status, codes(c.reasons), c.rows], ['L Tall', 'unavailable', ['size-not-in-compared-chart'], []]);
    assert.deepStrictEqual([tall.body.preliminary.status, tall.body.preliminary.estimatedSize, tall.body.preliminary.sizes.includes('L Tall')], ['estimate', 'M', false], 'the estimate stands, and Tall is never offered');
    assert.strictEqual((await post('compare', UQ_HOODIE, { reference: reference(UQ_OVERSIZED, 'M'), targetSize: 'XXXXL' })).body.reason, 'unknown-target-size');
    /* a size sold, but left out of the chart */
    edited({ [UQ_HOODIE]: (r) => { delete r.charts.garment.sizes.XL; } }, () => {
      const gone = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { targetSize: 'XL' }).sizeCheck;
      assert.deepStrictEqual([gone.size, gone.status, codes(gone.reasons)], ['XL', 'unavailable', ['size-not-measured']]);
    });
    /* one that publishes too little to be ranked: its figures, and no verdict */
    edited({ [UQ_HOODIE]: (r) => { delete r.charts.garment.sizes.XL.bodyLength; } }, () => {
      const thin = early(UQ_OVERSIZED, 'M', UQ_HOODIE, { targetSize: 'XL' }).sizeCheck;
      assert.deepStrictEqual([thin.status, thin.meetsCriteria, codes(thin.reasons), thin.rows.map((x) => x.dim)], ['compared', null, ['size-not-ranked'], ['chestWidth', 'sleeveLength']]);
    });
  });

  /* ---------- who may ask, and what they can't ask for ---------- */

  await test('4  a saved garment on the fit profile: the signed-in shopper’s own, by its exact link and size; signed out, 401', async () => {
    assert.strictEqual((await post('estimate', UQ_HOODIE, { referenceType: 'hoodies' })).status, 401);
    const { status, jar } = await call(authEndpoint, { body: { action: 'signup', name: 'Shopper', email: 'early@fynd.test', password: 'correct-horse-battery-staple', confirmPassword: 'correct-horse-battery-staple' } });
    assert.strictEqual(status, 200);
    const user = await users.byEmail('early@fynd.test');
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: owned(UQ_OVERSIZED, 'M') } });
    const got = await post('estimate', UQ_HOODIE, { referenceType: 'hoodies' }, null, jar);
    neverVerified(got.body.preliminary);
    assert.deepStrictEqual([got.body.preliminary.estimatedSize, got.body.preliminary.reference.id, got.body.preliminary.reference.size], ['L', UQ_OVERSIZED, 'M']);
  });

  await test('a garment saved on the fit profile, E471808 M → Nike FN3886, asked as Find Fit asks (its kind alone): men’s, unisex, not sure and unanswered all give Size M; women’s is refused; a line the profile doesn’t know is never saved', async () => {
    const { status, jar } = await call(authEndpoint, { body: { action: 'signup', name: 'Shopper', email: 'saved-line@fynd.test', password: 'correct-horse-battery-staple', confirmPassword: 'correct-horse-battery-staple' } });
    assert.strictEqual(status, 200);
    const user = await users.byEmail('saved-line@fynd.test');
    const { line: published, sizeScale } = sizing.byId(UQ_OVERSIZED);
    assert.deepStrictEqual([published, sizeScale], ['men', 'men']);
    for (const [line, read, from] of [['men', 'men', 'shopper'], [null, 'men', 'record'], ['not-sure', 'men', 'record'], ['unisex', 'unisex', 'shopper']]) {
      await fitProfiles.saveGuide(user.id, { garments: { hoodies: owned(UQ_OVERSIZED, 'M', { line }) } });
      assert.strictEqual((await fitProfiles.read(user.id)).profile.garments.hoodies.line, line, 'kept as the profile’s own id, never its label');
      const got = await post('estimate', NIKE_CREW, { referenceType: 'hoodies' }, null, jar);
      const p = got.body.preliminary;
      neverVerified(p);
      assert.deepStrictEqual([got.body.estimate.owned.line, got.body.estimate.owned.lineFrom, codes(got.body.estimate.reasons)], [read, from, ['unverified-data']], String(line));
      assert.deepStrictEqual([p.status, p.comparisonType, p.estimatedSize, p.reasons], ['estimate', 'body-to-body-chart', 'M', []], String(line));
    }
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: owned(UQ_OVERSIZED, 'M', { line: 'women' }) } });
    const women = (await post('estimate', NIKE_CREW, { referenceType: 'hoodies' }, null, jar)).body;
    assert.deepStrictEqual([women.preliminary.status, women.preliminary.estimatedSize, codes(women.preliminary.reasons), women.estimate.owned.line], ['unavailable', null, ['line-mismatch'], null]);
    /* the words shown for a line, or any other, are no line: refused when saved and when sent, never read as men's or women's */
    for (const line of ['men\'s', 'Men’s', 'mens', 'MEN', 'kids']) {
      assert.deepStrictEqual(Schema.normaliseGuide({ garments: { hoodies: owned(UQ_OVERSIZED, 'M', { line }) } }).errors.map((e) => e.field), ['garments.hoodies.line'], line);
      assert.strictEqual((await post('estimate', NIKE_CREW, { reference: reference(UQ_OVERSIZED, 'M', { line }) })).status, 400, line);
    }
    /* a product whose own line isn't known, owned by a shopper who didn't say: no line is made up */
    const unsaid = clone(sizing.byId(UQ_OVERSIZED));
    unsaid.line = null;
    [null, 'not-sure'].forEach((line) => {
      const e = estimates.eligibility(unsaid, owned(UQ_OVERSIZED, 'M', { line }), 'hoodies');
      assert.deepStrictEqual([e.line, e.lineFrom, codes(e.reasons).includes('line-unknown')], [null, null, true]);
    });
  });

  await test('the exact product by its link, whether or not its record id comes with it: none, or its own, gives the same answer; another product’s id never lends that product’s chart', () => {
    const to = (id, target, recordId) => {
      const t = sizing.byId(target);
      const g = owned(id, 'M');
      return preliminary.preliminaryFor(g, 'hoodies', t, estimates.estimateFor(g, 'hoodies', t, recordId), { recordId });
    };
    const bare = to(UQ_OVERSIZED, NIKE_CREW);
    assert.deepStrictEqual([bare.reference.id, bare.estimatedSize], [UQ_OVERSIZED, 'M']);
    assert.deepStrictEqual(to(UQ_OVERSIZED, NIKE_CREW, UQ_OVERSIZED), bare);
    /* E471808's link names its code: the link stands, the wrong id counts for nothing */
    assert.deepStrictEqual(to(UQ_OVERSIZED, NIKE_CREW, NIKE), bare);
    /* FN3859's link names no code: found because one record alone stores that very link — and not with another's id */
    assert.deepStrictEqual([to(NIKE, CARHARTT).reference.id, to(NIKE, CARHARTT).estimatedSize], [NIKE, to(NIKE, CARHARTT, NIKE).estimatedSize]);
    [NIKE_CREW, 'no-such-record', '', 5].forEach((id) => assert.deepStrictEqual([to(NIKE, CARHARTT, id).reference, codes(to(NIKE, CARHARTT, id).reasons)], [null, ['no-record']], String(id)));
    /* two records storing one link: neither is guessed */
    edited({ [CARHARTT]: (r) => { r.brand = 'Nike'; r.product.url = sizing.RECORDS.find((x) => x.id === NIKE).product.url; } }, () => assert.strictEqual(estimates.ownedRecord(sizing.byId(NIKE).product.url), null));
    /* another link of the brand is no record's */
    assert.strictEqual(estimates.ownedRecord('https://www.nike.com/t/some-other-hoodie-abc123'), null);
  });

  await test('no request can ask for unapproved data, or for a preliminary answer to be anything else', async () => {
    const flags = { includeUnverified: true, preliminary: true, bodyChartOnly: true, verified: true };
    const ref = { reference: reference(UQ_OVERSIZED, 'M') };
    const plain = (await post('estimate', UQ_HOODIE, ref)).body;
    assert.deepStrictEqual((await post('estimate', UQ_HOODIE, Object.assign({}, flags, ref), flags)).body, plain);
    const cmp = (await post('compare', UQ_HOODIE, Object.assign({}, flags, ref), flags)).body;
    assert.deepStrictEqual([cmp.decision.outcome, cmp.comparison.status, 'preliminary' in cmp], ['INSUFFICIENT_DATA', 'insufficient', false]);
  });

  await test('only api/_sizing/preliminary.js asks the engine for its preliminary mode', () => {
    const root = path.join(__dirname, '..');
    const scan = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
      ? (['node_modules', 'vendor'].includes(e.name) ? [] : scan(path.join(dir, e.name))) : [path.join(dir, e.name)]));
    const asks = ['api', 'assets', 'extension'].flatMap((d) => scan(path.join(root, d)))
      .filter((f) => /\.(js|html)$/.test(f) && /\b(preliminary|bodyChartOnly)\s*:\s*true/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f).replace(/\\/g, '/'));
    assert.deepStrictEqual(asks, ['api/_sizing/preliminary.js']);
  });

  await test('approvals and evidence are as committed: none, and nothing here added one', () => {
    const read = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'api', '_sizing', f), 'utf8'));
    assert.deepStrictEqual([read('approvals.json').approvals, sizingSchema.APPROVALS], [[], []]);
    assert.deepStrictEqual(read('evidence/manifest.json').artifacts, sizingSchema.MANIFEST);
  });

  out(`\n${passed} passed, ${failures.length} failed\n\n`);
  process.exit(failures.length ? 1 : 0);
})();
