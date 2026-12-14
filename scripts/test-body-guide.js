#!/usr/bin/env node
/* =========================================================
   Fynd — the five records' whole body-size guides (api/_sizing/body-guide.js)

   Nike FN3859 and FN3886 carry Nike's Gender Neutral (Men's Based) chart,
   Nike IH1121 its Men's Tops chart, Carhartt K121 and K124 Carhartt's
   Men's Body Measurement Chart — each as published, for display only.
   What is asserted: the exact source values and sources; each guide its
   own chart, never mixed; Carhartt's single values kept single, fractions
   as written; the chest agreeing with the record's body chart; sizes the
   product isn't sold in left out; the validator refusing what breaks a
   rule; and the guide never reaching the engine, a comparison or a
   verification. Fixture-free: the records themselves. Offline.

   Usage: node scripts/test-body-guide.js
   ========================================================= */

'use strict';

const assert = require('assert');
const records = require('../api/_sizing/records');
const guide = require('../api/_sizing/body-guide');
const chart = require('../api/_sizing/chart');
const schema = require('../api/_sizing/schema');
const APPROVALS = require('../api/_sizing/approvals.json').approvals;

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ok    ${name}`); } catch (err) { failed += 1; console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 6).join('\n        ')}`); }
}

const FN3859 = 'nike-fn3859-club-pullover-fleece-hoodie-us';
const FN3886 = 'nike-fn3886-club-fleece-crew-us';
const IH1121 = 'nike-ih1121-premium-essentials-tshirt-us';
const K121 = 'carhartt-k121-loose-fit-midweight-hoodie-us';
const K124 = 'carhartt-k124-loose-fit-midweight-crewneck-us';
const FIVE = [FN3859, FN3886, IH1121, K121, K124];
const GN_URL = 'https://www.nike.com/size-fit/gender-neutral-clothing-mens-based-alpha';
const MT_URL = 'https://www.nike.com/size-fit/mens_tops_alpha';
const CH_URL = 'https://www.carhartt.com/men-size-guide';
const NIKE_COLS = ['XXS', 'XS', 'S', 'S Tall', 'M', 'M Tall', 'L', 'L Tall', 'XL', 'XL Tall', 'XXL', 'XXL Tall', '3XL', '3XL Tall', '4XL', '4XL Tall'];
const byId = (id) => records.byId(id);
const rowOf = (id, heading) => byId(id).bodyGuide.rows.find((r) => r.heading === heading);
const clone = (v) => JSON.parse(JSON.stringify(v));

console.log('\nThe five records’ body-size guides');

test('all five load with their guide, no problem reported; no other record has one', () => {
  assert.deepStrictEqual(records.problems, []);
  FIVE.forEach((id) => assert.ok(byId(id) && byId(id).bodyGuide, id));
  assert.deepStrictEqual(records.all().filter((r) => r.bodyGuide).map((r) => r.id).sort(), FIVE.slice().sort());
  FIVE.forEach((id) => assert.deepStrictEqual(guide.validate(byId(id)), [], id));
});

test('each stays unverified and unapproved: status "unverified", checkedBy and checkedAt null, no approval, never comparable', () => {
  FIVE.forEach((id) => {
    const r = byId(id);
    assert.deepStrictEqual(r.verification, { status: 'unverified', checkedBy: null, checkedAt: null }, id);
    assert.strictEqual(schema.isVerified(r), false, id);
    assert.ok(!APPROVALS.some((a) => a.recordId === id || a.id === id), id);
    const answer = chart.fromRecord(r, null);
    assert.deepStrictEqual([answer.comparable, answer.verification], [false, 'unverified'], id);
    /* still a body chart only: no garment chart, nothing measured on the garment added */
    assert.strictEqual(r.charts.garment, undefined, id);
    assert.deepStrictEqual(answer.charts.map((c) => c.measures), ['body'], id);
  });
});

test('FN3859 and FN3886: Nike’s Gender Neutral (Men’s Based) chart, its exact URL and title, every regular and Tall column, Men’s and Women’s equivalent sizes, Chest/Bust, Waist and Hip in Nike’s own inches and centimetres', () => {
  [FN3859, FN3886].forEach((id) => {
    const g = byId(id).bodyGuide;
    assert.deepStrictEqual([g.title, g.source, g.retrievedAt], ["Gender Neutral (Men's Based) Size Chart", GN_URL, '2026-12-13'], id);
    assert.deepStrictEqual(g.sizes, NIKE_COLS, id);
    assert.deepStrictEqual(g.rows.map((r) => [r.heading, r.kind, r.dim || null, r.unit || null]), [
      ["Men's Equivalent Size", 'size-equivalent', null, null],
      ["Women's Equivalent Size", 'size-equivalent', null, null],
      ['Chest/Bust (in)', 'measurement', 'chest', 'in'],
      ['Chest/Bust (cm)', 'measurement', 'chest', 'cm'],
      ['Waist (in)', 'measurement', 'waist', 'in'],
      ['Waist (cm)', 'measurement', 'waist', 'cm'],
      ['Hip (in)', 'measurement', 'hip', 'in'],
      ['Hip (cm)', 'measurement', 'hip', 'cm']], id);
  });
  /* the published cells themselves */
  assert.deepStrictEqual(rowOf(FN3859, 'Waist (in)').values, ['22.5 - 25.5', '25.5 - 29', '29 - 32', '29 - 32', '32 - 35', '32 - 35', '35 - 38', '35 - 38', '38 - 43', '38 - 43', '43 - 47.5', '43 - 47.5', '47.5 - 52.5', '47.5 - 52.5', '52.5 - 57', '52.5 - 57']);
  assert.deepStrictEqual(rowOf(FN3859, 'Hip (cm)').values, ['72 - 80', '80 - 88', '88 - 96', '88 - 96', '96 - 104', '96 - 104', '104 - 112', '104 - 112', '112 - 120', '112 - 120', '120 - 128', '120 - 128', '128 - 136', '128 - 136', '136 - 148', '136 - 148']);
  assert.deepStrictEqual(rowOf(FN3859, "Women's Equivalent Size").values, ['XS', 'S', 'M', '', 'L', '', 'XL', '', 'XXL', '', '3XL', '', '4XL', '', '5XL', ''], 'Tall columns publish no equivalent: left empty');
  /* Nike's centimetres are its own, not a conversion: 44 - 48.5 in is published as 112 - 124 cm */
  const xl = NIKE_COLS.indexOf('XL');
  assert.deepStrictEqual([rowOf(FN3859, 'Chest/Bust (in)').values[xl], rowOf(FN3859, 'Chest/Bust (cm)').values[xl]], ['44 - 48.5', '112 - 124']);
  assert.deepStrictEqual(byId(FN3886).bodyGuide, byId(FN3859).bodyGuide, 'the same linked chart');
});

test('IH1121: Nike’s Men’s Tops chart, its own URL and title — Chest, Waist, Hip and Height, in and cm; its XXS column left out (the product starts at XS) and the product’s sizes unchanged; never the Gender Neutral chart', () => {
  const r = byId(IH1121);
  const g = r.bodyGuide;
  assert.deepStrictEqual([g.title, g.source], ["Men's Tops & Tees Size Chart", MT_URL]);
  assert.deepStrictEqual(r.sizes, ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL']);
  assert.deepStrictEqual(g.sizes, NIKE_COLS.filter((c) => c !== 'XXS'));
  assert.deepStrictEqual(g.rows.map((x) => x.heading), ['Chest (in)', 'Chest (cm)', 'Waist (in)', 'Waist (cm)', 'Hip (in)', 'Hip (cm)', 'Height (in)', 'Height (cm)']);
  assert.ok(!g.rows.some((x) => /Equivalent/.test(x.heading)), 'no row from the Gender Neutral chart');
  assert.deepStrictEqual(rowOf(IH1121, 'Height (in)').values.slice(0, 3), ['5\'7" - 6\'0"', '5\'7" - 6\'0"', '6\'0" - 6\'5"']);
  assert.deepStrictEqual(rowOf(IH1121, 'Height (cm)').values.slice(0, 3), ['170 - 183', '170 - 183', '183 - 196']);
  assert.strictEqual(rowOf(IH1121, 'Chest (in)').values[0], '31.5 - 35');
  assert.ok(!JSON.stringify(g).includes('28.1'), 'the guide’s XXS chest (28.1 - 31.5 in) is not shown for a product not sold in XXS');
  assert.ok(r.notes.some((n) => /XXS/.test(n) && /left out/.test(n)), 'the record says why');
});

test('K121 and K124: Carhartt’s Men’s Body Measurement Chart, XS to 4XL — chest, waist and low hip as single values in inches, fractions as written; each size’s numeric size kept apart as a size, never a measurement', () => {
  [K121, K124].forEach((id) => {
    const g = byId(id).bodyGuide;
    assert.deepStrictEqual([g.title, g.source], ["Men's Body Measurement Chart", CH_URL], id);
    assert.deepStrictEqual(g.sizes, ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'], id);
    assert.deepStrictEqual(g.rows.map((x) => [x.heading, x.kind, x.dim || null, x.unit || null, x.values]), [
      ['Numeric size', 'size-equivalent', null, null, ['26', '30', '34', '38', '42', '46', '50', '54']],
      ['Chest (in)', 'measurement', 'chest', 'in', ['32', '36', '40', '44', '48', '52', '56', '60']],
      ['Waist (in)', 'measurement', 'waist', 'in', ['26½', '30½', '34½', '38½', '42½', '46½', '50½', '54½']],
      ['Low hip (in)', 'measurement', 'hip', 'in', ['31½', '35½', '39½', '42¾', '46', '49¼', '52½', '55¾']]], id);
    /* single values: no range anywhere; inches only (Carhartt publishes no centimetres) */
    g.rows.forEach((x) => x.values.forEach((v) => assert.ok(!/-|–/.test(v), `${id} ${x.heading} ${v}`)));
    assert.ok(!g.rows.some((x) => x.unit === 'cm'), id);
  });
  assert.deepStrictEqual(byId(K124).bodyGuide, byId(K121).bodyGuide);
});

test('every guide’s chest, in the record’s unit, is the record’s own body chest, cell for cell — the existing chest values unchanged', () => {
  FIVE.forEach((id) => {
    const r = byId(id);
    const g = r.bodyGuide;
    const row = g.rows.find((x) => x.dim === 'chest' && x.unit === r.units);
    r.sizes.forEach((s) => assert.strictEqual(row.values[g.sizes.indexOf(s)], r.charts.body.sizes[s].chest.text, `${id} ${s}`));
    assert.deepStrictEqual(Object.keys(r.charts.body.dimensions), ['chest'], `${id}: the body chart still holds the chest alone`);
  });
});

test('the payload: the body chart’s columns, rows and dims are the chest alone, as before; the guide rides beside them, its sizes as rows and its rows as columns, unit "both" where the brand publishes both', () => {
  FIVE.forEach((id) => {
    const r = byId(id);
    const body = chart.fromRecord(r, null).charts[0];
    assert.deepStrictEqual(body.dims, ['chest'], id);
    assert.deepStrictEqual(body.columns, [r.charts.body.dimensions.chest.label], id);
    assert.deepStrictEqual(body.rows.map((x) => x.size), r.sizes, id);
    const g = body.guide;
    assert.deepStrictEqual(g.columns, r.bodyGuide.rows.map((x) => x.heading), id);
    assert.deepStrictEqual(g.rows.map((x) => x.size), r.bodyGuide.sizes, id);
    g.rows.forEach((x, i) => assert.deepStrictEqual(x.values, r.bodyGuide.rows.map((y) => y.values[i]), `${id} ${x.size}`));
    assert.deepStrictEqual(g.dims, r.bodyGuide.rows.map((x) => (x.kind === 'measurement' ? x.dim : null)), id);
    assert.strictEqual(g.unit, id.startsWith('nike') ? 'both' : 'in', id);
    assert.deepStrictEqual([g.source.url, g.title], [r.bodyGuide.source, r.bodyGuide.title], id);
  });
  /* a record with no guide gets none */
  const plain = records.all().find((r) => !r.bodyGuide && r.charts.body);
  assert.strictEqual(chart.fromRecord(plain, null).charts.find((c) => c.measures === 'body').guide, undefined);
});

console.log('\nThe validator');

const refuse = (mutate, pattern, id = IH1121) => {
  const r = clone(byId(id));
  mutate(r);
  const errors = guide.validate(r);
  assert.ok(errors.some((e) => pattern.test(e)), `${pattern}: ${JSON.stringify(errors)}`);
  assert.strictEqual(guide.toChart(r), null, 'a guide that breaks a rule is never drawn');
};
test('a size the product isn’t sold in, a Tall column for a product with no Tall, or a size twice is refused', () => {
  refuse((r) => { r.bodyGuide.sizes[0] = 'XXS'; }, /XXS is not a size this product is sold in/);
  refuse((r) => { r.lengthOptions = ['regular']; }, /S Tall is not a size this product is sold in/);
  refuse((r) => { r.bodyGuide.sizes[1] = 'XS'; }, /each once/);
});
test('a chest that disagrees with the record’s, or a record size with no column, is refused', () => {
  refuse((r) => { r.bodyGuide.rows[0].values[0] = '31 - 35'; }, /chest XS: “31 - 35” disagrees with the record’s “31.5 - 35”/);
  refuse((r) => { r.bodyGuide.rows[1].values[0] = '33'; }, /chest XS: “33” disagrees with the record’s “32”/, K121);
  refuse((r) => { r.bodyGuide.sizes = r.bodyGuide.sizes.slice(1); r.bodyGuide.rows.forEach((x) => x.values.shift()); }, /XS has a body chest in the record but no column/);
});
test('a measurement without its unit in its heading, with an unknown dimension or no number; a size equivalent with a unit; values that don’t line up with the sizes — refused', () => {
  refuse((r) => { r.bodyGuide.rows[2].heading = 'Waist'; }, /says its unit, \(in\)/);
  refuse((r) => { r.bodyGuide.rows[2].dim = 'shoulder'; }, /dim:/);
  refuse((r) => { r.bodyGuide.rows[2].values[0] = 'small'; }, /a measurement has a number in it/);
  refuse((r) => { r.bodyGuide.rows[0].unit = 'in'; }, /a size equivalent has no unit/, K121);
  refuse((r) => { r.bodyGuide.rows[0].heading = 'Numeric size (in)'; }, /a size equivalent names no unit/, K121);
  refuse((r) => { r.bodyGuide.rows[3].values.pop(); }, /one text per size/);
  refuse((r) => { r.bodyGuide.rows[3].kind = 'garment'; }, /kind:/);
});
test('a source off the brand’s own site, or no date, is refused', () => {
  refuse((r) => { r.bodyGuide.source = 'https://example.com/nike-size-chart'; }, /brand’s own site/);
  refuse((r) => { r.bodyGuide.retrievedAt = 'December'; }, /retrievedAt/);
});

console.log('\nThe real API path: GET /api/size-recommendation?chart=<IH1121’s own Nike link>');

/* the handler itself, as a browser calls it: no fixture answer, the link resolved to its record by
   checkUrl and recordFor (the style code in the link), nothing fetched from Nike */
async function testAsync(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok    ${name}`); } catch (err) { failed += 1; console.log(`  FAIL  ${name}\n        ${String(err && err.stack || err).split('\n').slice(0, 6).join('\n        ')}`); }
}
(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'body-guide-test-secret-of-sufficient-length';
  const endpoint = require('../api/size-recommendation');
  const fetched = [];
  chart.setTransport(async (...args) => { fetched.push(String(args[0] && (args[0].url || args[0]))); throw Object.assign(new Error('offline'), { name: 'AbortError' }); });
  const get = async (link) => {
    const res = {
      statusCode: 200, headers: {}, payload: null,
      setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, getHeader(n) { return this.headers[String(n).toLowerCase()]; },
      status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, end() { return this; }
    };
    await endpoint({ method: 'GET', url: `/api/size-recommendation?chart=${encodeURIComponent(link)}`, query: { chart: link }, headers: { host: 'fynd.test' }, socket: { remoteAddress: '203.0.113.41' }, on() { return this; } }, res);
    return res;
  };
  const IH_URL = byId(IH1121).product.url;

  await testAsync('IH1121’s stored Nike link, exactly: the handler resolves it to IH1121 and answers its body chart with the whole Men’s Tops guide — Chest, Waist, Hip and Height in Nike’s own in and cm, XS to 4XL and Tall, no XXS — and fetches nothing', async () => {
    assert.strictEqual(IH_URL, 'https://www.nike.com/t/sportswear-premium-essentials-mens-t-shirt-KvYyYtT6/IH1121-491');
    /* the resolution itself, on its own: the link's style code names the record */
    assert.strictEqual((chart.recordFor(chart.checkUrl(IH_URL)) || {}).id, IH1121);
    const res = await get(IH_URL);
    assert.strictEqual(res.statusCode, 200);
    const answer = res.payload.chart;
    assert.deepStrictEqual([answer.status, answer.from, answer.productId, answer.comparable, answer.verification], ['ok', 'fynd-record', IH1121, false, 'unverified']);
    const body = answer.charts.find((c) => c.measures === 'body');
    assert.ok(body && body.guide, 'a body chart with its guide');
    assert.deepStrictEqual(answer.charts.map((c) => c.measures), ['body'], 'no garment chart');
    /* the chest-only chart the engine reads, unchanged beside it */
    assert.deepStrictEqual([body.columns, body.dims], [['Chest (in)'], ['chest']]);
    const g = body.guide;
    assert.deepStrictEqual([g.title, g.unit, g.source.url], ["Men's Tops & Tees Size Chart", 'both', MT_URL]);
    assert.deepStrictEqual(g.columns, ['Chest (in)', 'Chest (cm)', 'Waist (in)', 'Waist (cm)', 'Hip (in)', 'Hip (cm)', 'Height (in)', 'Height (cm)']);
    assert.deepStrictEqual(g.rows.map((r) => r.size), ['XS', 'S', 'S Tall', 'M', 'M Tall', 'L', 'L Tall', 'XL', 'XL Tall', 'XXL', 'XXL Tall', '3XL', '3XL Tall', '4XL', '4XL Tall']);
    assert.ok(!g.rows.some((r) => r.size === 'XXS'), 'sold from XS');
    const at = (size, heading) => g.rows.find((r) => r.size === size).values[g.columns.indexOf(heading)];
    assert.deepStrictEqual([at('XL', 'Chest (in)'), at('XL', 'Chest (cm)'), at('M', 'Waist (in)'), at('M', 'Waist (cm)'), at('4XL', 'Hip (in)'), at('4XL', 'Hip (cm)'), at('L Tall', 'Height (in)'), at('L Tall', 'Height (cm)')],
      ['44 - 48.5', '112 - 124', '32 - 35', '81 - 89', '53.5 - 58.5', '136 - 148', '6\'0" - 6\'5"', '183 - 196'], 'Nike’s own values, in each unit');
    /* exactly what the record's guide says, through the whole path */
    assert.deepStrictEqual(g, JSON.parse(JSON.stringify(guide.toChart(byId(IH1121)))));
    assert.deepStrictEqual(fetched, [], 'nothing fetched from Nike');
  });

  await testAsync('the same style code on Nike’s UK site never borrows the US record’s guide: a record answers only its own market', async () => {
    const other = await get('https://www.nike.com/gb/t/sportswear-premium-essentials-mens-t-shirt-KvYyYtT6/IH1121-491');
    assert.notStrictEqual(other.payload.chart.productId, IH1121, 'a UK page is not the US record');
    assert.deepStrictEqual(fetched, [], 'nothing fetched from Nike');
  });

  chart.setTransport(null);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
