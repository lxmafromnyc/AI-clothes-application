#!/usr/bin/env node
/* =========================================================
   Fynd — a body-size estimate from the garment the shopper owns
   (api/_sizing/estimate.js, POST /api/size-recommendation?estimate=1)
   Offline, no key:
     node scripts/test-body-estimate.js

   The exact product owned, by its link, and the size on its label: its
   record's body chart gives a chest range, and the engine's existing
   body-chart / body-plus-ease methods (engine.recommend, held to the
   decision) estimate a size of the target from it. These tests prove:
     - production holds no approved record, so no estimate is made today
     - with records approved in this process's memory only
       (fixtures/as-checked.js), an estimate is the decision's own,
       labelled "body-estimate", low confidence, never a garment comparison
     - only the exact product owned is read, never another record of its brand
     - only the body chest counts: the guide's waist, hip and height don't
     - every refusal: no link, no record, unverified, no body chart, size,
       line, kind, family, a garment with measurements of its own
     - the garment comparison of the same garment is unchanged
     - the route: its inputs, sign-in, saved garments, pacing, and ?check=1
   ========================================================= */

'use strict';

const assert = require('assert');

process.env.AUTH_SECRET = 'body-estimate-test-secret-of-sufficient-length';
global.fetch = async (url) => { throw new Error(`unexpected outbound request to ${url}`); };

const Schema = require('../assets/fit-profile-schema.js');
const sizingSchema = require('../api/_sizing/schema');
const sizing = require('../api/_sizing/records');
const engine = require('../api/_sizing/engine');
const decision = require('../api/_sizing/decision');
const estimates = require('../api/_sizing/estimate');
const store = require('../api/_store');
const users = require('../api/_users');
const auth = require('../api/_auth');
const fitProfiles = require('../api/_fit-profile');
const recommendEndpoint = require('../api/size-recommendation');
const authEndpoint = require('../api/auth');
const { asChecked, approvedCopy } = require('./fixtures/as-checked');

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
    out(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 6).join('\n        ')}\n`);
  }
}

const NIKE = 'nike-fn3859-club-pullover-fleece-hoodie-us';
const NIKE_CREW = 'nike-fn3886-club-fleece-crew-us';
const NIKE_TEE = 'nike-ih1121-premium-essentials-tshirt-us';
const CARHARTT = 'carhartt-k121-loose-fit-midweight-hoodie-us';
const UQ_HOODIE = 'uniqlo-e475378-sweat-pullover-hoodie-us';
const ZARA = 'zara-00761350-basic-relaxed-fit-hoodie-us';
const APPROVED = [NIKE, NIKE_CREW, NIKE_TEE, CARHARTT, UQ_HOODIE, ZARA];
const { OK, INSUFFICIENT_DATA } = decision.OUTCOMES;

const urlOf = (id) => sizing.byId(id).product.url;
/* a garment the shopper owns, known by its product and label: one type's answers */
const owned = (id, size, extra) => Object.assign({ favorite: 'perfect', line: 'men', fitGoal: 'true-to-size', anchor: { brand: sizing.byId(id).brand, size, product: { url: urlOf(id) } } }, extra || {});
const codes = (list) => list.map((r) => r.code);
const qualifierCodes = (d) => d.qualifiers.map((q) => q.code);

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
function cookiesFrom(res, existing) {
  const jar = Object.assign({}, existing || {});
  [].concat(res.getHeader('Set-Cookie') || []).forEach((line) => {
    const [pair] = String(line).split(';');
    const at = pair.indexOf('=');
    const value = decodeURIComponent(pair.slice(at + 1).trim());
    if (value === '') delete jar[pair.slice(0, at).trim()];
    else jar[pair.slice(0, at).trim()] = value;
  });
  return jar;
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
async function call(endpoint, o) {
  const res = makeRes();
  const jar = o.jar || {};
  const csrf = jar.fynd_session ? { 'x-fynd-csrf': auth.csrfTokenFor(jar.fynd_session) } : {};
  const req = {
    method: o.method || 'POST', url: o.url || '/api/x', query: o.query, body: o.body,
    headers: Object.assign({ host: 'fynd.test' }, Object.keys(jar).length ? { cookie: cookieHeader(jar) } : {}, csrf),
    socket: { remoteAddress: '203.0.113.9' }, on() { return this; }
  };
  await endpoint(req, res);
  return { status: res.statusCode, body: res.payload, jar: cookiesFrom(res, jar) };
}
const estimateCall = (product, body, jar) => call(recommendEndpoint, { jar, query: { product, estimate: '1' }, url: `/api/size-recommendation?product=${product}&estimate=1`, body });
const checkCall = (body) => call(recommendEndpoint, { query: { check: '1' }, url: '/api/size-recommendation?check=1', body });
const PASSWORD = 'correct-horse-battery-staple';
async function signUp(email) {
  const { status, jar } = await call(authEndpoint, { body: { action: 'signup', name: 'Shopper', email, password: PASSWORD, confirmPassword: PASSWORD } });
  assert.strictEqual(status, 200, `sign-up answered ${status}`);
  return { jar, user: await users.byEmail(email) };
}

/* every estimate that gives a size is the decision's own, and an estimate */
function isEstimate(a) {
  assert.strictEqual(a.estimate.eligible, true);
  assert.strictEqual(a.decision.outcome, OK);
  assert.strictEqual(a.resultType, 'body-estimate');
  assert.strictEqual(a.decision.via, 'recommend');
  assert.ok(['body-to-body-chart', 'body-plus-assumed-room'].includes(a.decision.comparison), a.decision.comparison);
  assert.notStrictEqual(a.decision.method, 'reference-garment');
  assert.ok(qualifierCodes(a.decision).includes('evidence-from-size-label'), 'said to come from a size label');
  /* a chest from a label is never more than low confidence (engine: body.source "reference") */
  assert.strictEqual(a.decision.confidence, 'low');
  assert.strictEqual(a.recommendation.leading, a.decision.size, 'the recommendation names only the decision’s size');
}

(async () => {
  out('Body-size estimate from the garment owned\n\n');

  /* ---------- today ---------- */

  await test('production: no approval stands, so no record can stand for an estimate, and Nike → Carhartt is refused as unverified', () => {
    assert.deepStrictEqual(sizingSchema.APPROVALS, [], 'approvals.json is empty');
    sizing.all().forEach((r) => {
      const e = estimates.recordEligibility(r);
      assert.strictEqual(e.eligible, false, r.id);
      assert.ok(codes(e.reasons).includes('unverified-data'), r.id);
    });
    const a = estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE);
    assert.deepStrictEqual([a.estimate.eligible, codes(a.estimate.reasons), a.decision, a.resultType], [false, ['unverified-data'], null, null]);
  });

  /* ---------- an estimate ---------- */

  await test('Nike Club hoodie M owned → Carhartt K121 (body chart only): a body-chart estimate, low confidence, its chart ranges said to be estimated', () => asChecked(APPROVED, () => {
    const a = estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE);
    isEstimate(a);
    assert.deepStrictEqual([a.decision.method, a.decision.comparison], ['body-chart', 'body-to-body-chart']);
    assert.ok(qualifierCodes(a.decision).includes('estimated-chart-range'), 'Carhartt gives one value per size');
    assert.deepStrictEqual(a.estimate.owned, { id: NIKE, brand: 'Nike', name: sizing.byId(NIKE).product.name, category: 'hoodies', size: 'M', line: 'men', lineFrom: 'shopper' });
  }));

  await test('Nike Club hoodie M owned → UNIQLO hoodie (garment chart): body plus assumed room, the flat width doubled said as an estimate — never garment against garment', () => asChecked(APPROVED, () => {
    const a = estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(UQ_HOODIE), NIKE);
    isEstimate(a);
    assert.deepStrictEqual([a.decision.method, a.decision.comparison], ['body-plus-ease', 'body-plus-assumed-room']);
    assert.ok(qualifierCodes(a.decision).includes('estimated-conversion'));
    assert.deepStrictEqual(a.decision.dimensions, [], 'no garment dimension compared');
  }));

  await test('the estimate is the engine’s existing method, unchanged: the same decision as a size label read against that one record', () => asChecked(APPROVED, () => {
    [CARHARTT, UQ_HOODIE, ZARA].forEach((t) => {
      const target = sizing.byId(t);
      const a = estimates.estimateFor(owned(NIKE, 'L', { fitGoal: 'oversized' }), 'hoodies', target, NIKE);
      const label = Object.assign(Schema.empty(), { garments: { hoodies: { line: 'men', fitGoal: 'oversized', anchor: { brand: 'Nike', size: 'L' } } } });
      const direct = decision.decide(label, target, { via: 'recommend', records: [sizing.byId(NIKE)] });
      assert.deepStrictEqual(a.decision, direct, t);
    });
  }));

  await test('the decision’s own rules still refuse: no size when even the closest is too loose, or the label’s range is too wide to say', () => asChecked(APPROVED, () => {
    const zara = sizing.byId(ZARA);
    /* Nike S's body range plus the room a true-to-size fit wants misses Zara's relaxed S through the chest */
    const loose = estimates.estimateFor(owned(NIKE, 'S'), 'hoodies', zara, NIKE);
    assert.deepStrictEqual([loose.estimate.eligible, loose.decision.outcome, loose.decision.size, loose.decision.closest, loose.decision.reasons.map((r) => r.code), loose.resultType],
      [true, decision.OUTCOMES.NO_MATCH, null, 'S', ['chest-outside-acceptable-range'], 'body-estimate']);
    assert.strictEqual(loose.recommendation.leading, null, 'no leading size the decision didn’t give');
    /* Nike XL's range is too wide to say how Zara's leading size fits */
    const wide = estimates.estimateFor(owned(NIKE, 'XL'), 'hoodies', zara, NIKE);
    assert.deepStrictEqual([wide.decision.outcome, wide.decision.size, wide.decision.reasons.map((r) => r.code), wide.resultType], [INSUFFICIENT_DATA, null, ['reference-range-too-wide'], 'body-estimate']);
    assert.strictEqual(wide.recommendation.leading, null);
  }));

  /* ---------- only the exact product ---------- */

  await test('only the exact product owned is read: a Nike crew whose chart differs gives its own answer, where the brand-and-size lookup would read the Nike hoodie', () => {
    /* the crew's M moved up two sizes, as TEST FIXTURE data, approved in memory as edited */
    const crew = JSON.parse(JSON.stringify(sizing.byId(NIKE_CREW)));
    crew.charts.body.sizes.M.chest = { min: 44, max: 48.5, text: '44 - 48.5' };
    delete crew.bodyGuide;
    const edited = approvedCopy(crew);
    try {
      asChecked([NIKE, CARHARTT], () => {
        const collection = sizing.all().map((r) => (r.id === NIKE_CREW ? edited : r));
        sizing.withCollection(collection, () => {
          const fromCrew = estimates.estimateFor(owned(NIKE_CREW, 'M'), 'sweatshirts', sizing.byId(CARHARTT), NIKE_CREW);
          const fromHoodie = estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE);
          isEstimate(fromCrew);
          isEstimate(fromHoodie);
          assert.notStrictEqual(fromCrew.decision.size, fromHoodie.decision.size, 'the crew’s own chart, not the hoodie’s');
          /* the brand-and-size lookup, on the whole catalogue, takes the same-kind record: the hoodie */
          const label = Object.assign(Schema.empty(), { garments: { hoodies: { line: 'men', fitGoal: 'true-to-size', anchor: { brand: 'Nike', size: 'M' } } } });
          assert.strictEqual(decision.decide(label, sizing.byId(CARHARTT)).size, fromHoodie.decision.size);
        });
      });
    } finally { edited.release(); }
  });

  await test('a pick’s id is used only with that record’s own link: Nike’s hoodie link with the crew’s id, or another Nike link, finds nothing', () => asChecked(APPROVED, () => {
    assert.strictEqual(estimates.ownedRecord(urlOf(NIKE), NIKE_CREW), null, 'the hoodie’s link names no style code, and the id is another product’s');
    assert.strictEqual(estimates.ownedRecord('https://www.nike.com/t/some-other-hoodie-abc123', NIKE), null);
    assert.strictEqual(estimates.ownedRecord(urlOf(NIKE), NIKE).id, NIKE);
    assert.strictEqual(estimates.ownedRecord(urlOf(NIKE_CREW)).id, NIKE_CREW, 'the crew’s link names its code');
    const a = estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE_CREW);
    assert.deepStrictEqual([a.estimate.eligible, codes(a.estimate.reasons), a.estimate.owned], [false, ['no-record'], null]);
  }));

  /* ---------- only the body chest ---------- */

  await test('only the body chest counts: the same estimate with the brand’s whole guide (waist, hip, height) taken away', () => {
    const plain = JSON.parse(JSON.stringify(sizing.byId(NIKE)));
    assert.ok(plain.bodyGuide.rows.some((r) => ['waist', 'hip', 'height'].includes(r.dim)), 'the guide publishes more than the chest');
    delete plain.bodyGuide;
    const without = approvedCopy(plain);
    try {
      asChecked([NIKE, CARHARTT, UQ_HOODIE], () => {
        const withGuide = [CARHARTT, UQ_HOODIE].map((t) => estimates.estimateFor(owned(NIKE, 'L'), 'hoodies', sizing.byId(t), NIKE).decision);
        sizing.withCollection(sizing.all().map((r) => (r.id === NIKE ? without : r)), () => {
          const noGuide = [CARHARTT, UQ_HOODIE].map((t) => estimates.estimateFor(owned(NIKE, 'L'), 'hoodies', sizing.byId(t), NIKE).decision);
          assert.deepStrictEqual(noGuide, withGuide);
        });
      });
    } finally { without.release(); }
    assert.deepStrictEqual(Object.keys(sizingSchema.BODY_DIMENSIONS || { chest: 1 }), ['chest']);
  });

  /* ---------- refusals ---------- */

  await test('each refusal says why, with no decision: no link, no record, no body chart, size, line, kind, family, a measured garment', () => asChecked(APPROVED, () => {
    const carhartt = sizing.byId(CARHARTT);
    const no = (garment, type, target, id) => {
      const a = estimates.estimateFor(garment, type, target || carhartt, id);
      assert.strictEqual(a.estimate.eligible, false);
      assert.deepStrictEqual([a.decision, a.recommendation, a.resultType], [null, null, null]);
      a.estimate.reasons.forEach((r) => assert.strictEqual(r.message, estimates.REASONS[r.code]));
      return codes(a.estimate.reasons);
    };
    assert.deepStrictEqual(no({ line: 'men', anchor: { brand: 'Nike', size: 'M' } }, 'hoodies'), ['no-product-link']);
    assert.deepStrictEqual(no({ line: 'men', anchor: { brand: 'Nike', size: 'M', product: { url: 'https://www.nike.com/t/unknown-hoodie-zz9999' } } }, 'hoodies'), ['no-record']);
    assert.deepStrictEqual(no(owned(ZARA, 'M'), 'hoodies'), ['no-body-chart'], 'Zara publishes garment measurements, no body chart');
    assert.deepStrictEqual(no(owned(NIKE, null), 'hoodies', null, NIKE), ['size-not-given']);
    assert.deepStrictEqual(no(owned(NIKE, '9XL'), 'hoodies', null, NIKE), ['size-not-sold']);
    assert.deepStrictEqual(no(owned(NIKE, 'M', { line: 'women' }), 'hoodies', null, NIKE), ['line-mismatch']);
    assert.deepStrictEqual(no(owned(NIKE, 'M'), 'sweatshirts', null, NIKE), ['type-mismatch']);
    assert.deepStrictEqual(no(owned(NIKE_TEE, 'M'), 'tshirts', null, NIKE_TEE), ['family-mismatch'], 'a T-shirt’s size says nothing about a hoodie’s');
    const measured = owned(NIKE, 'M');
    measured.anchor.measurements = { unit: 'in', chestWidth: 22, bodyLength: 27, sleeveLength: 25, shoulderWidth: null };
    assert.deepStrictEqual(no(measured, 'hoodies', null, NIKE), ['measured-reference'], 'measured: compared garment to garment instead');
  }));

  await test('the line: "not sure" or none takes the record’s own, said so; unisex reads as the record’s men’s scale', () => asChecked(APPROVED, () => {
    const carhartt = sizing.byId(CARHARTT);
    [{ line: 'not-sure' }, { line: null }].forEach((extra) => {
      const a = estimates.estimateFor(owned(NIKE, 'M', extra), 'hoodies', carhartt, NIKE);
      isEstimate(a);
      assert.deepStrictEqual([a.estimate.owned.line, a.estimate.owned.lineFrom], ['men', 'record']);
    });
    const unisex = estimates.estimateFor(owned(NIKE, 'M', { line: 'unisex' }), 'hoodies', carhartt, NIKE);
    assert.deepStrictEqual([unisex.estimate.owned.line, unisex.estimate.owned.lineFrom], ['unisex', 'shopper']);
  }));

  await test('an unverified target: the decision refuses it first, whatever the owned record holds', () => asChecked([NIKE], () => {
    const a = estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE);
    assert.strictEqual(a.estimate.eligible, true);
    assert.deepStrictEqual([a.decision.outcome, a.decision.reasons.map((r) => r.code), a.resultType], [INSUFFICIENT_DATA, ['unverified-data'], null]);
  }));

  await test('a size the owned chart gives no body chest for, and a kind Fynd doesn’t size, are refused', () => {
    /* TEST FIXTURE: the Nike chart with its XXS row taken out, approved as edited, in memory */
    const gap = JSON.parse(JSON.stringify(sizing.byId(NIKE)));
    delete gap.charts.body.sizes.XXS;
    delete gap.bodyGuide;
    const edited = approvedCopy(gap);
    try {
      asChecked([CARHARTT], () => sizing.withCollection(sizing.all().map((r) => (r.id === NIKE ? edited : r)), () => {
        const a = estimates.estimateFor(owned(NIKE, 'XXS'), 'hoodies', sizing.byId(CARHARTT), NIKE);
        assert.deepStrictEqual([a.estimate.eligible, codes(a.estimate.reasons), a.decision], [false, ['size-not-in-chart'], null]);
      }));
    } finally { edited.release(); }
    const jeans = Object.assign({}, sizing.byId(NIKE), { category: 'jeans' });
    assert.ok(codes(estimates.recordEligibility(jeans).reasons).includes('category-not-covered'));
  });

  await test('no production code asks the engine or the decision for unverified data', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const scan = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
      ? (['node_modules', 'vendor'].includes(e.name) ? [] : scan(path.join(dir, e.name))) : [path.join(dir, e.name)]));
    const found = ['api', 'assets', 'extension'].flatMap((d) => scan(path.join(root, d)))
      .filter((f) => /\.(js|html)$/.test(f) && /includeUnverified\s*:\s*true/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f).replace(/\\/g, '/'));
    assert.deepStrictEqual(found, []);
  });

  /* ---------- the garment comparison is untouched ---------- */

  await test('the same garment, compared garment to garment, still abstains: a label and a body chart are no reference garment', () => asChecked(APPROVED, () => {
    const profile = Object.assign(Schema.empty(), { garments: { hoodies: owned(NIKE, 'M') } });
    const d = decision.decide(profile, sizing.byId(UQ_HOODIE), { via: 'compare' });
    assert.strictEqual(d.outcome, INSUFFICIENT_DATA);
    assert.strictEqual(d.comparison, 'garment-to-garment');
    assert.strictEqual(engine.compare(profile, sizing.byId(UQ_HOODIE)).missing[0].code, 'no-reference-measurements');
    /* and the estimate's own profile holds no garment: no product, no measurements */
    const p = estimates.estimateProfile(sizing.byId(NIKE), owned(NIKE, 'M'), 'M', 'men', 'hoodies');
    assert.deepStrictEqual(p.garments.hoodies.anchor, { brand: 'Nike', size: 'M' });
  }));

  /* ---------- the route ---------- */

  await test('POST ?estimate=1 with the garment sent: the helper’s answer; bad and unknown products, and a bad reference, refused', () => asChecked(APPROVED, async () => {
    const reference = { type: 'hoodies', garment: owned(NIKE, 'M') };
    const got = await estimateCall(CARHARTT, { reference, ownedRecordId: NIKE });
    assert.strictEqual(got.status, 200);
    isEstimate(got.body);
    assert.deepStrictEqual(got.body, JSON.parse(JSON.stringify(estimates.estimateFor(owned(NIKE, 'M'), 'hoodies', sizing.byId(CARHARTT), NIKE))));
    assert.deepStrictEqual([(await estimateCall('NOT AN ID', { reference })).status, (await estimateCall('nike-nothing-us', { reference })).status], [400, 404]);
    const bad = await estimateCall(CARHARTT, { reference: { type: 'jeans', garment: {} } });
    assert.deepStrictEqual([bad.status, bad.body.reason], [400, 'invalid-reference']);
    /* not eligible: 200, said why, no decision */
    const plain = await estimateCall(CARHARTT, { reference: { type: 'hoodies', garment: owned(ZARA, 'M') } });
    assert.deepStrictEqual([plain.status, plain.body.estimate.eligible, codes(plain.body.estimate.reasons), plain.body.decision, plain.body.resultType], [200, false, ['no-body-chart'], null, null]);
  }));

  await test('POST ?estimate=1 with no garment sent: signed out 401; signed in, the saved garment — by referenceType, or the one Find Fit would use', () => asChecked(APPROVED, async () => {
    const out401 = await estimateCall(CARHARTT, {});
    assert.deepStrictEqual([out401.status, out401.body.reason], [401, 'sign-in-required']);
    const { jar, user } = await signUp('estimate@fynd.test');
    const none = await estimateCall(CARHARTT, {}, jar);
    assert.deepStrictEqual([none.status, none.body.reason], [404, 'reference-not-found']);
    await fitProfiles.saveGuide(user.id, { garments: { hoodies: owned(NIKE, 'M') } });
    /* a saved garment keeps its link (no id): FN3859's link names no style code, but one record alone stores that very link */
    const saved = await estimateCall(CARHARTT, {}, jar);
    isEstimate(saved.body);
    assert.strictEqual(saved.body.estimate.owned.id, NIKE);
    const wrong = await estimateCall(CARHARTT, { referenceType: 'hoodies', ownedRecordId: NIKE_CREW }, jar);
    assert.deepStrictEqual([wrong.status, codes(wrong.body.estimate.reasons)], [200, ['no-record']], 'another product’s id is never passed over');
    const byId = await estimateCall(CARHARTT, { referenceType: 'hoodies', ownedRecordId: NIKE }, jar);
    isEstimate(byId.body);
    await fitProfiles.saveGuide(user.id, { garments: { sweatshirts: owned(NIKE_CREW, 'M') } });
    const crew = await estimateCall(CARHARTT, { referenceType: 'sweatshirts' }, jar);
    isEstimate(crew.body);
    assert.strictEqual(crew.body.estimate.owned.id, NIKE_CREW, 'by its own link');
    const missing = await estimateCall(CARHARTT, { referenceType: 'tshirts' }, jar);
    assert.strictEqual(missing.status, 404);
  }));

  await test('POST ?estimate=1 is paced with the other comparisons: past the limit, 429 with Retry-After', async () => {
    const reference = { type: 'hoodies', garment: owned(NIKE, 'M') };
    let last = null;
    for (let i = 0; i < 61; i += 1) last = await estimateCall(CARHARTT, { reference });
    assert.strictEqual(last.status, 429);
    assert.strictEqual(last.body.reason, 'rate-limited');
  });

  await test('?check=1 says whether the product checked could stand for an estimate — never making it comparable', async () => {
    const today = (await checkCall({ target: { url: urlOf(NIKE), recordId: NIKE } })).body.check;
    assert.deepStrictEqual([today.target.status, today.comparable, today.estimate.eligible, codes(today.estimate.reasons)], ['record', false, false, ['unverified-data']]);
    await asChecked(APPROVED, async () => {
      const nike = (await checkCall({ target: { url: urlOf(NIKE), recordId: NIKE } })).body.check;
      assert.deepStrictEqual([nike.comparable, nike.estimate.eligible, nike.estimate.line], [false, true, 'men']);
      assert.deepStrictEqual(nike.estimate.sizes, sizing.byId(NIKE).sizes.filter((s) => engine.bodyRange(sizing.byId(NIKE), s)));
      const zara = (await checkCall({ target: { url: urlOf(ZARA) } })).body.check;
      assert.deepStrictEqual([zara.estimate.eligible, codes(zara.estimate.reasons)], [false, ['no-body-chart']]);
    });
    const shop = (await checkCall({ target: { url: 'https://shop.example.test/products/tee' } })).body.check;
    assert.strictEqual(shop.estimate, null, 'no record, nothing to say');
  });

  out(`\n${passed} passed, ${failures.length} failed\n\n`);
  process.exit(failures.length ? 1 : 0);
})();
